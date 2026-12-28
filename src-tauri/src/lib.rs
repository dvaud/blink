//! Blink's app shell: tray, windows and OS adapters around the platform-independent
//! `blink-core` scheduler.

mod commands;
mod engine;
mod persist;
mod platform;
mod shortcuts;
mod surfaces;
mod tray;
mod updater;

use blink_core::Scheduler;
use tauri::{Manager, RunEvent};
use tauri_plugin_log::{RotationStrategy, Target, TargetKind, TimezoneStrategy};

/// Panics go to Blink.log as well as to the terminal, which a tester never sees. The ticker and
/// the dispatcher carry on after one (`engine::survive`), so the log is where it shows.
fn log_panics() {
    let print = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        log::error!("panic: {info}");
        print(info);
    }));
}

pub fn run() {
    log_panics();
    let builder = tauri::Builder::default();
    // macOS may end a page's web process (memory pressure, a crash). Nothing loads it again by
    // itself, and a hidden overlay would then stay blank for good: reload it. (A reloaded
    // settings page ends any shortcut recording it left on: `ui/src/settings/main.tsx`.)
    #[cfg(target_os = "macos")]
    let builder = builder.on_web_content_process_terminate(|webview| {
        log::error!("the web process of {} ended; reloading", webview.label());
        if let Err(err) = webview.reload() {
            log::error!("could not reload {}: {err}", webview.label());
        }
    });
    // The keys of a Mac app's menu while a Blink window has the keyboard: Settings (⌘,), Quit
    // (⌘Q), Edit for the settings window's fields, and no Hide or Close Window that would reach a
    // break screen (`tray::app_menu`).
    #[cfg(target_os = "macos")]
    let builder = builder.menu(tray::app_menu);
    builder
        // A second launch just opens the settings of the running instance: the way in while the
        // tray icon is turned off (on macOS that is `RunEvent::Reopen`, below).
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            let app = app.clone();
            std::thread::spawn(move || surfaces::open_settings(&app));
        }))
        // Logs go to the terminal and to Blink.log in the OS log folder (see README, "Help"),
        // where users on Windows and macOS can find them. The pages log here too (ui/src/lib/log.ts).
        .plugin(
            tauri_plugin_log::Builder::new()
                .targets([
                    Target::new(TargetKind::Stdout),
                    Target::new(TargetKind::LogDir {
                        file_name: Some("Blink".into()),
                    }),
                ])
                .level(if cfg!(debug_assertions) {
                    log::LevelFilter::Debug
                } else {
                    log::LevelFilter::Info
                })
                // Keep dependencies quiet unless something goes wrong.
                .level_for("tao", log::LevelFilter::Warn)
                .level_for("wry", log::LevelFilter::Warn)
                .timezone_strategy(TimezoneStrategy::UseLocal)
                .max_file_size(2_000_000)
                // The full log is kept (`Blink_<date>.log`) until the next one is full: with
                // `KeepOne` a tester's log could lose everything it said a minute ago.
                .rotation_strategy(RotationStrategy::KeepSome(1))
                .build(),
        )
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(shortcuts::plugin())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            commands::get_settings,
            commands::save_settings,
            commands::get_overview,
            commands::get_history,
            commands::open_apps,
            commands::current_phase,
            commands::take_break,
            commands::skip_break,
            commands::snooze_break,
            commands::pause,
            commands::pause_until_tomorrow,
            commands::resume,
            commands::test_blink,
            commands::play_tour_effect,
            commands::tour_cue,
            commands::set_tour_open,
            commands::set_tour_chrome,
            commands::surface_info,
            commands::surface_show,
            commands::surface_show_open,
            commands::surface_take,
            commands::surface_hide,
            commands::surface_alive,
            commands::record_shortcut,
            commands::check_for_updates,
            commands::install_update,
            commands::quit,
        ])
        .setup(|app| {
            // A menu bar app: no Dock icon.
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);

            let handle = app.handle().clone();
            log::info!(
                "Blink {} starting on {}",
                app.package_info().version,
                std::env::consts::OS
            );
            let (settings, first_run) = persist::load_settings(&handle);
            if first_run {
                // Written now, so the welcome is shown once even if nothing is changed: without a
                // file, every start would count as the first.
                if let Err(err) = persist::save_settings(&handle, &settings) {
                    log::warn!("could not write the first settings file: {err}");
                }
            }
            // What a tester's log needs first: which reminders this run can show, and when.
            log::info!(
                "reminders: style {:?}, over fullscreen apps {:?}, during calls {:?}",
                settings.style,
                settings.smart_pause.fullscreen,
                settings.smart_pause.calls
            );
            log::info!("work hours: {}", settings.work_hours.describe());
            log::info!("excluded apps: {}", commands::describe_excluded(&settings));
            let stats = persist::load_stats(&handle);
            // Continue the timers and a pause from the last run; time switched off is time away.
            let scheduler = match persist::load_state(&handle) {
                Some(state) => {
                    let now = engine::now_ms();
                    log::info!(
                        "restored timers saved {} s ago",
                        now.saturating_sub(state.saved_at) / 1000
                    );
                    Scheduler::restore(settings, state, now)
                }
                None => Scheduler::new(settings),
            };
            let shortcuts = scheduler.settings().shortcuts.clone();
            app.manage(surfaces::Surfaces::default());
            app.manage(surfaces::Welcome::new(first_run));
            app.manage(surfaces::Tour::default());
            app.manage(shortcuts::Registered::default());
            engine::start(&handle, scheduler, stats);
            updater::start(&handle);
            // Registering waits for the event loop, which starts after setup.
            std::thread::spawn({
                let handle = handle.clone();
                move || {
                    shortcuts::apply(&handle, &shortcuts);
                }
            });

            tray::create(&handle)?;
            // The nudge overlays are built by the ticker, when a reminder they draw comes near.
            if first_run {
                let handle = handle.clone();
                std::thread::spawn(move || surfaces::open_settings(&handle));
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
            RunEvent::Exit => engine::save(app),
            // Clicking Blink in the Dock (shown while settings is open) brings settings back,
            // also when its window was minimised. So does opening Blink again (Spotlight, the
            // Applications folder): the only way in while the menu bar icon is turned off.
            #[cfg(target_os = "macos")]
            RunEvent::Reopen { .. } => {
                let app = app.clone();
                std::thread::spawn(move || surfaces::open_settings(&app));
            }
            _ => {}
        });
}
