//! Native ONNX Runtime engine for the stems model, used by the installed apps.
//!
//! The web app runs the same model through onnxruntime-web, on one CPU thread or WebGPU. Inside the installed app the
//! JavaScript side (@audio/neural-separate) keeps doing the audio pre/post-processing and only hands each model run to
//! this module, which uses every CPU core plus the platform accelerator: DirectML on Windows, CoreML (GPU and Neural
//! Engine) on Apple Silicon Macs and NNAPI on 64-bit Android. Other targets report `available: false` and the app
//! stays on the browser engine.
//!
//! Wire format (binary IPC, no JSON for tensor data):
//!   request/response body = [u32 LE meta length][meta JSON][f32 LE tensor data, in the order listed in meta]

use serde::{Deserialize, Serialize};

#[derive(Serialize)]
pub struct NativeInfo {
    available: bool,
    accelerator: &'static str,
    threads: usize,
}

#[derive(Serialize, Deserialize)]
struct TensorMeta {
    name: String,
    dims: Vec<i64>,
}

#[derive(Serialize)]
pub struct LoadedModel {
    id: u32,
    inputs: Vec<String>,
    outputs: Vec<String>,
    accelerator: String,
}

fn threads() -> usize {
    std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4).clamp(1, 8)
}

fn split_body(body: &[u8]) -> Result<(Vec<TensorMeta>, &[u8]), String> {
    if body.len() < 4 {
        return Err("corpo da requisição vazio".into());
    }
    let meta_len = u32::from_le_bytes([body[0], body[1], body[2], body[3]]) as usize;
    if body.len() < 4 + meta_len {
        return Err("cabeçalho da requisição incompleto".into());
    }
    let meta: Vec<TensorMeta> = serde_json::from_slice(&body[4..4 + meta_len]).map_err(|e| e.to_string())?;
    Ok((meta, &body[4 + meta_len..]))
}

fn join_body(meta: &[TensorMeta], data: &[Vec<f32>]) -> Result<Vec<u8>, String> {
    let meta_json = serde_json::to_vec(meta).map_err(|e| e.to_string())?;
    let total: usize = data.iter().map(|d| d.len() * 4).sum();
    let mut out = Vec::with_capacity(4 + meta_json.len() + total);
    out.extend_from_slice(&(meta_json.len() as u32).to_le_bytes());
    out.extend_from_slice(&meta_json);
    for tensor in data {
        for value in tensor {
            out.extend_from_slice(&value.to_le_bytes());
        }
    }
    Ok(out)
}

#[cfg(any(
    all(target_os = "windows", target_arch = "x86_64"),
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "android", target_arch = "aarch64")
))]
mod engine {
    use super::*;
    use ort::session::{builder::GraphOptimizationLevel, Session};
    use ort::value::Tensor;
    use std::collections::HashMap;
    use std::sync::atomic::{AtomicU32, Ordering};
    use std::sync::{Arc, Mutex};

    pub const AVAILABLE: bool = true;

    #[cfg(target_os = "windows")]
    pub const ACCELERATOR: &str = "DirectML";
    #[cfg(target_os = "macos")]
    pub const ACCELERATOR: &str = "CoreML";
    #[cfg(target_os = "android")]
    pub const ACCELERATOR: &str = "NNAPI";

    #[derive(Default, Clone)]
    pub struct Engine {
        sessions: Arc<Mutex<HashMap<u32, Arc<Mutex<Session>>>>>,
        next: Arc<AtomicU32>,
    }

    fn providers(cache_dir: Option<String>) -> Vec<ort::ep::ExecutionProviderDispatch> {
        let _ = &cache_dir;
        #[cfg(target_os = "windows")]
        return vec![ort::ep::DirectML::default().build()];
        #[cfg(target_os = "macos")]
        {
            let mut coreml = ort::ep::CoreML::default()
                .with_model_format(ort::ep::coreml::ModelFormat::MLProgram)
                .with_compute_units(ort::ep::coreml::ComputeUnits::All);
            if let Some(dir) = cache_dir {
                coreml = coreml.with_model_cache_dir(dir);
            }
            return vec![coreml.build()];
        }
        #[cfg(target_os = "android")]
        return vec![ort::ep::NNAPI::default().build()];
    }

    fn build_session(bytes: &[u8], accelerated: bool, cache_dir: Option<String>) -> Result<Session, String> {
        let mut builder = Session::builder()
            .map_err(|e| e.to_string())?
            .with_optimization_level(GraphOptimizationLevel::Level3)
            .map_err(|e| e.to_string())?
            .with_intra_threads(threads())
            .map_err(|e| e.to_string())?;
        if accelerated {
            builder = builder.with_execution_providers(providers(cache_dir)).map_err(|e| e.to_string())?;
        }
        builder.commit_from_memory(bytes).map_err(|e| e.to_string())
    }

    impl Engine {
        pub fn load(&self, bytes: Vec<u8>, cache_dir: Option<String>) -> Result<LoadedModel, String> {
            // Accelerator first; if it rejects the model, CPU with all cores is still several times the browser.
            let (session, accelerator) = match build_session(&bytes, true, cache_dir) {
                Ok(session) => (session, format!("{ACCELERATOR} + CPU")),
                Err(_) => (build_session(&bytes, false, None)?, "CPU".to_string()),
            };
            let inputs = session.inputs().iter().map(|i| i.name().to_string()).collect();
            let outputs = session.outputs().iter().map(|o| o.name().to_string()).collect();
            let id = self.next.fetch_add(1, Ordering::Relaxed) + 1;
            self.sessions.lock().map_err(|e| e.to_string())?.insert(id, Arc::new(Mutex::new(session)));
            Ok(LoadedModel { id, inputs, outputs, accelerator })
        }

        pub fn run(&self, id: u32, body: &[u8]) -> Result<Vec<u8>, String> {
            let session = self
                .sessions
                .lock()
                .map_err(|e| e.to_string())?
                .get(&id)
                .cloned()
                .ok_or("sessão do modelo não encontrada")?;
            let (meta, mut data) = split_body(body)?;
            let mut feeds: Vec<(String, ort::value::DynValue)> = Vec::with_capacity(meta.len());
            for tensor in &meta {
                let count: usize = tensor.dims.iter().map(|d| (*d).max(0) as usize).product();
                if data.len() < count * 4 {
                    return Err(format!("dados insuficientes para o tensor {}", tensor.name));
                }
                let values: Vec<f32> = data[..count * 4]
                    .chunks_exact(4)
                    .map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]]))
                    .collect();
                data = &data[count * 4..];
                let value = Tensor::<f32>::from_array((tensor.dims.clone(), values)).map_err(|e| e.to_string())?;
                feeds.push((tensor.name.clone(), value.into_dyn()));
            }
            let mut session = session.lock().map_err(|e| e.to_string())?;
            let outputs = session.run(feeds).map_err(|e| e.to_string())?;
            let mut out_meta = Vec::new();
            let mut out_data = Vec::new();
            for (name, value) in &outputs {
                let (shape, values) = value.try_extract_tensor::<f32>().map_err(|e| e.to_string())?;
                out_meta.push(TensorMeta { name: name.to_string(), dims: shape.to_vec() });
                out_data.push(values.to_vec());
            }
            join_body(&out_meta, &out_data)
        }

        pub fn free(&self, id: u32) {
            if let Ok(mut sessions) = self.sessions.lock() {
                sessions.remove(&id);
            }
        }
    }
}

#[cfg(not(any(
    all(target_os = "windows", target_arch = "x86_64"),
    all(target_os = "macos", target_arch = "aarch64"),
    all(target_os = "android", target_arch = "aarch64")
)))]
mod engine {
    use super::*;
    pub const AVAILABLE: bool = false;
    pub const ACCELERATOR: &str = "none";

    #[derive(Default, Clone)]
    pub struct Engine;

    impl Engine {
        pub fn load(&self, _bytes: Vec<u8>, _cache_dir: Option<String>) -> Result<LoadedModel, String> {
            Err("motor nativo indisponível nesta plataforma".into())
        }
        pub fn run(&self, _id: u32, _body: &[u8]) -> Result<Vec<u8>, String> {
            let _ = (split_body, join_body);
            Err("motor nativo indisponível nesta plataforma".into())
        }
        pub fn free(&self, _id: u32) {}
    }
}

pub use engine::Engine;

fn body_bytes(request: &tauri::ipc::Request<'_>) -> Result<Vec<u8>, String> {
    match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) => Ok(bytes.clone()),
        _ => Err("esperava dados binários".into()),
    }
}

#[tauri::command]
pub fn native_ai_info() -> NativeInfo {
    NativeInfo { available: engine::AVAILABLE, accelerator: engine::ACCELERATOR, threads: threads() }
}

#[tauri::command]
pub async fn native_ai_load(
    app: tauri::AppHandle,
    request: tauri::ipc::Request<'_>,
    state: tauri::State<'_, Engine>,
) -> Result<LoadedModel, String> {
    use tauri::Manager;
    let bytes = body_bytes(&request)?;
    let cache_dir = app
        .path()
        .app_cache_dir()
        .ok()
        .map(|dir| dir.join("coreml"))
        .and_then(|dir| std::fs::create_dir_all(&dir).ok().map(|_| dir.to_string_lossy().to_string()));
    let engine = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || engine.load(bytes, cache_dir))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn native_ai_run(
    request: tauri::ipc::Request<'_>,
    state: tauri::State<'_, Engine>,
) -> Result<tauri::ipc::Response, String> {
    let id: u32 = request
        .headers()
        .get("x-session")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse().ok())
        .ok_or("cabeçalho x-session ausente")?;
    let body = body_bytes(&request)?;
    let engine = state.inner().clone();
    let out = tauri::async_runtime::spawn_blocking(move || engine.run(id, &body))
        .await
        .map_err(|e| e.to_string())??;
    Ok(tauri::ipc::Response::new(out))
}

#[tauri::command]
pub fn native_ai_free(id: u32, state: tauri::State<'_, Engine>) {
    state.free(id);
}
