//! Blink's app shell: tray, windows and OS adapters around the platform-independent
//! `blink-core` scheduler.

mod commands;
mod engine;
mod persist;
mod platform;
mod surfaces;
mod tray;

use blink_core::Scheduler;
use tauri::{Manager, RunEvent};

pub fn run() {
    tauri::Builder::default()
        // A second launch just opens the settings of the running instance.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            surfaces::open_settings(app)
        }))
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .invoke_handler(tauri::generate_handler![
            commands::get_settings,
            commands::save_settings,
            commands::get_overview,
            commands::current_phase,
            commands::take_break,
            commands::skip_break,
            commands::snooze_break,
            commands::pause,
            commands::resume,
            commands::test_blink,
            commands::surface_info,
            commands::surface_show,
            commands::surface_hide,
        ])
        .setup(|app| {
            // A menu bar app: no Dock icon.
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);

            let handle = app.handle().clone();
            let (settings, first_run) = persist::load_settings(&handle);
            let stats = persist::load_stats(&handle);
            app.manage(surfaces::Surfaces::default());
            app.manage(engine::Shared::new(Scheduler::new(settings), stats));

            tray::create(&handle)?;
            surfaces::ensure_nudges(&handle);
            engine::start(handle.clone());
            if first_run {
                surfaces::open_settings(&handle);
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("failed to start Blink")
        .run(|app, event| match event {
            // Closing the settings window must not quit a tray app; only "Quit Blink" does.
            RunEvent::ExitRequested {
                api, code: None, ..
            } => api.prevent_exit(),
            RunEvent::Exit => engine::save_stats(app),
            _ => {}
        });
}
