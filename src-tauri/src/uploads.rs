//! Binary data from the interface to Rust, and saving files through the system dialog.
//!
//! Desktop and iOS receive raw bytes in the IPC request body. Android's WebView cannot expose a request body, so there
//! the interface first sends the bytes as base64 pieces (`upload_chunk`) and then names the upload in `x-upload`.
use base64::Engine as _;
use std::collections::HashMap;
use std::io::Write;
use std::sync::Mutex;
use tauri::State;

#[derive(Default)]
pub struct Uploads(Mutex<HashMap<String, Vec<u8>>>);

impl Uploads {
    fn take(&self, id: &str) -> Result<Vec<u8>, String> {
        self.0.lock().map_err(|e| e.to_string())?.remove(id).ok_or_else(|| "envio não encontrado".to_string())
    }
}

#[tauri::command]
pub async fn upload_chunk(id: String, data: String, uploads: State<'_, Uploads>) -> Result<(), String> {
    let bytes = base64::engine::general_purpose::STANDARD.decode(data).map_err(|e| e.to_string())?;
    uploads.0.lock().map_err(|e| e.to_string())?.entry(id).or_default().extend_from_slice(&bytes);
    Ok(())
}

#[tauri::command]
pub fn upload_discard(id: String, uploads: State<'_, Uploads>) {
    let _ = uploads.take(&id);
}

pub fn request_bytes(request: &tauri::ipc::Request<'_>, uploads: &Uploads) -> Result<Vec<u8>, String> {
    if let Some(id) = request.headers().get("x-upload").and_then(|v| v.to_str().ok()) {
        return uploads.take(id);
    }
    match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) => Ok(bytes.clone()),
        _ => Err("BINARY_BODY_UNSUPPORTED".into()),
    }
}

/// Asks where to save and writes the file. Returns false when the person cancels.
#[tauri::command]
pub async fn save_file(
    app: tauri::AppHandle,
    request: tauri::ipc::Request<'_>,
    uploads: State<'_, Uploads>,
) -> Result<bool, String> {
    use tauri_plugin_dialog::DialogExt;
    use tauri_plugin_fs::{FsExt, OpenOptions};

    let name = request
        .headers()
        .get("x-file-name")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| base64::engine::general_purpose::STANDARD.decode(v).ok())
        .and_then(|v| String::from_utf8(v).ok())
        .ok_or("nome do arquivo ausente")?;
    let bytes = request_bytes(&request, &uploads)?;
    tauri::async_runtime::spawn_blocking(move || {
        let Some(path) = app.dialog().file().set_file_name(&name).blocking_save_file() else {
            return Ok(false);
        };
        let mut options = OpenOptions::new();
        options.write(true).create(true).truncate(true);
        let mut file = app.fs().open(path.clone(), options).map_err(|e| e.to_string())?;
        file.write_all(&bytes).and_then(|_| file.flush()).map_err(|e| e.to_string())?;
        drop(file);
        #[cfg(target_os = "ios")]
        {
            let _ = app.fs().stop_accessing_security_scoped_resource(path);
            // The iOS dialog leaves an empty placeholder with this name in the app's own Documents folder.
            use tauri::Manager;
            if let Ok(dir) = app.path().document_dir() {
                let placeholder = dir.join(&name);
                if placeholder.metadata().map(|m| m.len() == 0).unwrap_or(false) {
                    let _ = std::fs::remove_file(placeholder);
                }
            }
        }
        Ok(true)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Reports a line of the automated device test (see .github/workflows/mobile-smoke.yml); does nothing in regular builds.
#[tauri::command]
pub fn selftest_log(app: tauri::AppHandle, line: String) {
    use tauri::Manager;
    if option_env!("VITE_SELFTEST").is_none() {
        return;
    }
    println!("AUDIOX-SELFTEST {line}");
    // iOS sends stdout to the system log, so the simulator test reads this file instead.
    if let Ok(dir) = app.path().app_cache_dir() {
        let _ = std::fs::create_dir_all(&dir);
        if let Ok(mut file) = std::fs::OpenOptions::new().create(true).append(true).open(dir.join("selftest.txt")) {
            let _ = writeln!(file, "AUDIOX-SELFTEST {line}");
        }
    }
}
