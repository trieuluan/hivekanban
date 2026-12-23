use tauri::Manager;

fn main() {
    tauri::Builder::default()
        .activate_ignoring_other_apps(false)
        .setup(|app| {
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            let window = app.get_webview_window("main").unwrap();
            let ptr = window.ns_window()?.cast::<objc2_app_kit::NSWindow>();
            // SAFETY: setup runs on the main thread and the Tauri window owns this NSWindow.
            unsafe { (&*ptr).orderBack(None) };
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("Tauri probe failed");
}
