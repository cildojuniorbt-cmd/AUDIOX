//! Native ONNX Runtime engine for the stems model, used by the installed apps.
//!
//! The web app runs the same model through onnxruntime-web, on one CPU thread or WebGPU. Inside the installed app the
//! JavaScript side (@audio/neural-separate) keeps doing the audio pre/post-processing and only hands each model run to
//! this module, which uses every CPU core plus the platform accelerator: DirectML on Windows, CoreML (GPU and Neural
//! Engine) on Apple Silicon Macs and iPhones and NNAPI on 64-bit Android. Phones default to the CPU: accelerators
//! there are opt-in, because drivers vary and compiling the model for them costs memory. Other targets report `available: false` and the app
//! stays on the browser engine.
//!
//! This file has no Tauri dependency so it can be tested on its own (see .github/workflows/ci.yml).
//!
//! Wire format (binary IPC, no JSON for tensor data):
//!   request/response body = [u32 LE meta length][meta JSON][f32 LE tensor data, in the order listed in meta]

use serde::{Deserialize, Serialize};

#[derive(Serialize)]
pub struct NativeInfo {
    pub available: bool,
    pub accelerator: &'static str,
    pub threads: usize,
}

#[derive(Serialize, Deserialize)]
pub struct TensorMeta {
    pub name: String,
    pub dims: Vec<i64>,
}

#[derive(Serialize)]
pub struct LoadedModel {
    pub id: u32,
    pub inputs: Vec<String>,
    pub outputs: Vec<String>,
    pub accelerator: String,
}

pub fn threads() -> usize {
    let cores = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4);
    if cfg!(any(target_os = "android", target_os = "ios")) {
        // Phones mix fast and slow cores; a run waits for its slowest thread, so use about as many as the fast ones.
        (cores / 2).clamp(2, 4)
    } else {
        cores.clamp(1, 8)
    }
}

pub fn split_body(body: &[u8]) -> Result<(Vec<TensorMeta>, &[u8]), String> {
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

pub fn join_body(meta: &[TensorMeta], data: &[Vec<f32>]) -> Result<Vec<u8>, String> {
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
    all(any(target_os = "android", target_os = "ios"), target_arch = "aarch64"),
    audiox_native_test
))]
pub mod engine {
    use super::*;
    use ort::session::{builder::GraphOptimizationLevel, Session};
    use ort::value::Tensor;
    use std::collections::HashMap;
    use std::sync::atomic::{AtomicU32, Ordering};
    use std::sync::{Arc, Mutex};

    pub const AVAILABLE: bool = true;

    #[cfg(target_os = "windows")]
    pub const ACCELERATOR: &str = "DirectML";
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    pub const ACCELERATOR: &str = "CoreML";
    #[cfg(target_os = "android")]
    pub const ACCELERATOR: &str = "NNAPI";
    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "ios", target_os = "android")))]
    pub const ACCELERATOR: &str = "CPU";

    #[derive(Default, Clone)]
    pub struct Engine {
        sessions: Arc<Mutex<HashMap<u32, Arc<Mutex<Session>>>>>,
        next: Arc<AtomicU32>,
    }

    fn providers(cache_dir: Option<String>) -> Vec<ort::ep::ExecutionProviderDispatch> {
        let _ = &cache_dir;
        #[cfg(target_os = "windows")]
        return vec![ort::ep::DirectML::default().build()];
        #[cfg(any(target_os = "macos", target_os = "ios"))]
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
        #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "ios", target_os = "android")))]
        return Vec::new();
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
        pub fn load(&self, bytes: Vec<u8>, accelerated: bool, cache_dir: Option<String>) -> Result<LoadedModel, String> {
            // With an accelerator that rejects the model, the CPU is still several times faster than the browser.
            let attempt = if accelerated { build_session(&bytes, true, cache_dir).ok() } else { None };
            let (session, accelerator) = match attempt {
                Some(session) => (session, format!("{ACCELERATOR} + CPU")),
                None => (build_session(&bytes, false, None)?, "CPU".to_string()),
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
    all(any(target_os = "android", target_os = "ios"), target_arch = "aarch64"),
    audiox_native_test
)))]
pub mod engine {
    use super::*;
    pub const AVAILABLE: bool = false;
    pub const ACCELERATOR: &str = "none";

    #[derive(Default, Clone)]
    pub struct Engine;

    impl Engine {
        pub fn load(&self, _bytes: Vec<u8>, _accelerated: bool, _cache_dir: Option<String>) -> Result<LoadedModel, String> {
            Err("motor nativo indisponível nesta plataforma".into())
        }
        pub fn run(&self, _id: u32, _body: &[u8]) -> Result<Vec<u8>, String> {
            let _ = (split_body, join_body);
            Err("motor nativo indisponível nesta plataforma".into())
        }
        pub fn free(&self, _id: u32) {}
    }
}

