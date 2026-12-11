//! Tauri commands for the native stems engine (src/native_ai_engine.rs).
use crate::native_ai_engine::{engine, threads, LoadedModel, NativeInfo};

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
