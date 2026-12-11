mod native_ai;
mod native_ai_engine;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .manage(native_ai::Engine::default())
        .invoke_handler(tauri::generate_handler![
            native_ai::native_ai_info,
            native_ai::native_ai_load,
            native_ai::native_ai_run,
            native_ai::native_ai_free
        ])
        .run(tauri::generate_context!())
        .expect("error while running AUDIOX");
}