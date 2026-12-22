//! Tauri commands for the native stems engine (src/native_ai_engine.rs).
use crate::native_ai_engine::{engine, threads, LoadedModel, NativeInfo};
use crate::uploads::{request_bytes, Uploads};
use tauri::{Manager, State};

pub use engine::Engine;

fn header<'a>(request: &'a tauri::ipc::Request<'_>, name: &str) -> Option<&'a str> {
    request.headers().get(name).and_then(|v| v.to_str().ok())
}

#[tauri::command]
pub fn native_ai_info() -> NativeInfo {
    NativeInfo { available: engine::AVAILABLE, accelerator: engine::ACCELERATOR, threads: threads() }
}

#[tauri::command]
pub async fn native_ai_load(
    app: tauri::AppHandle,
    request: tauri::ipc::Request<'_>,
    state: State<'_, Engine>,
    uploads: State<'_, Uploads>,
) -> Result<LoadedModel, String> {
    let bytes = request_bytes(&request, &uploads)?;
    let accelerated = header(&request, "x-accelerated") == Some("1");
    let cache_dir = app
        .path()
        .app_cache_dir()
        .ok()
        .map(|dir| dir.join("coreml"))
        .and_then(|dir| std::fs::create_dir_all(&dir).ok().map(|_| dir.to_string_lossy().to_string()));
    let engine = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || engine.load(bytes, accelerated, cache_dir))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn native_ai_run(
    request: tauri::ipc::Request<'_>,
    state: State<'_, Engine>,
    uploads: State<'_, Uploads>,
) -> Result<tauri::ipc::Response, String> {
    let id: u32 = header(&request, "x-session").and_then(|v| v.parse().ok()).ok_or("cabeçalho x-session ausente")?;
    let body = request_bytes(&request, &uploads)?;
    let engine = state.inner().clone();
    let out = tauri::async_runtime::spawn_blocking(move || engine.run(id, &body))
        .await
        .map_err(|e| e.to_string())??;
    Ok(tauri::ipc::Response::new(out))
}

#[tauri::command]
pub fn native_ai_free(id: u32, state: State<'_, Engine>) {
    state.free(id);
}
