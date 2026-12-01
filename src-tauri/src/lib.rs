use keyring::Entry;
use tauri::{Builder, Runtime};

mod net;
mod registry;
mod store;
mod webview_fetch;

const KEYCHAIN_SERVICE: &str = "com.uniworld.app";

/// The only keychain entries the app may touch. Anything else is refused, so a script in the
/// webview cannot read other entries under the same service.
fn is_allowed_account(account: &str) -> bool {
    matches!(account, "openrouter" | "opencode" | "commandcode") || (cfg!(test) && account == "__uniworld_selftest__")
}

fn entry(account: &str) -> Result<Entry, String> {
    if !is_allowed_account(account) {
        return Err("Unknown key name.".into());
    }
    Entry::new(KEYCHAIN_SERVICE, account).map_err(|e| e.to_string())
}

/// Returns `Ok(None)` when no secret is stored for `account`.
#[tauri::command]
fn secret_get(account: String) -> Result<Option<String>, String> {
    match entry(&account)?.get_password() {
        Ok(value) => Ok(Some(value)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
fn secret_set(account: String, value: String) -> Result<(), String> {
    entry(&account)?.set_password(&value).map_err(|e| e.to_string())
}

/// Missing entries are not an error.
#[tauri::command]
fn secret_delete(account: String) -> Result<(), String> {
    match entry(&account)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

/// The IPC surface, in one list, so `run()` and the IPC tests cannot drift apart.
///
/// `$extra` is the escape hatch for a command the mock runtime cannot carry: `webview_fetch`
/// takes an `AppHandle<Wry>` because it drives a real hidden webview window, so `run()` passes it
/// in and the tests register the list without it. Its argument names are still checked against
/// the webview's call by `check:ipc`, and its logic has its own unit tests.
macro_rules! ipc_handler {
    ($($extra:path,)*) => {
        tauri::generate_handler![
            $($extra,)*
            crate::secret_get,
            crate::secret_set,
            crate::secret_delete,
            crate::net::net_fetch,
            crate::net::net_stream,
            crate::net::net_cancel,
            crate::webview_fetch::webview_cancel,
            crate::registry::registry_size,
            crate::registry::registry_by_ror_id,
            crate::registry::registry_name_entries,
            crate::registry::registry_domain_records,
            crate::registry::registry_token_records,
            crate::registry::registry_country_records,
            crate::store::db_setting_get,
            crate::store::db_setting_set,
            crate::store::db_setting_delete,
            crate::store::db_profile_load,
            crate::store::db_profile_save,
            crate::store::db_tracked_list,
            crate::store::db_tracked_add,
            crate::store::db_tracked_update,
            crate::store::db_tracked_delete,
            crate::store::db_tracked_deadlines,
            crate::store::db_page_cache_get,
            crate::store::db_page_cache_put,
            crate::store::db_source_cache_get,
            crate::store::db_source_cache_put,
            crate::store::db_prune_caches,
            crate::store::db_programme_detail_get,
            crate::store::db_programme_detail_put,
            crate::store::db_counselor_session_create,
            crate::store::db_counselor_session_get,
            crate::store::db_counselor_session_weights,
            crate::store::db_counselor_session_provider,
            crate::store::db_counselor_session_status,
            crate::store::db_counselor_active_session,
            crate::store::db_counselor_message_add,
            crate::store::db_counselor_messages,
            crate::store::db_counselor_last_message,
            crate::store::db_counselor_message_delete,
            crate::store::db_career_add,
            crate::store::db_career_list,
            crate::store::db_career_saved,
            crate::store::db_career_set_saved,
            crate::store::db_career_set_reaction,
            crate::store::db_export,
            crate::store::db_import,
            crate::store::db_delete_all,
        ]
    };
}

/// Whether the dev-only W0.2 spike should run. Debug builds only: `maybe_spawn_spike` is a no-op
/// in release, so a stray env var there would otherwise clear every window and leave an invisible,
/// unusable app.
fn spike_enabled() -> bool {
    cfg!(debug_assertions)
        && std::env::var("UNIWORLD_SPIKE").map(|v| !v.is_empty() && v != "0").unwrap_or(false)
}

/// The whole application: managed state, plugins, the SQL pool and its migrations, and the
/// handler it is given. `run()` builds it on the real runtime; `ipc_tests` build the same thing
/// on the mock runtime, so what the tests exercise through IPC is what ships.
pub(crate) fn app_builder<R: Runtime>(
    handler: impl Fn(tauri::ipc::Invoke<R>) -> bool + Send + Sync + 'static,
) -> Builder<R> {
    Builder::<R>::new()
        .manage(webview_fetch::HiddenBrowser::default())
        .manage(net::NetState::default())
        .manage(registry::RegistryState::default())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        // Kept for the pool and the migrations only: tauri.conf.json `plugins.sql.preload`
        // opens `sqlite:uniworld.db` and applies them at startup, then `store::db_*` runs every
        // query in Rust. The webview has no `sql:*` permission (capabilities/default.json), so
        // it can reach neither the plugin nor arbitrary SQL.
        .plugin(
            tauri_plugin_sql::Builder::default()
                .add_migrations(store::DB_URL, store::migrations())
                .build(),
        )
        .invoke_handler(handler)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // The context is mutable so the dev-only W0.2 spike can run without the config windows
    // (which would try to load the dev server and flash on screen).
    let mut context = tauri::generate_context!();
    let spike = spike_enabled();
    if spike {
        context.config_mut().app.windows.clear();
    }

    let mut builder = app_builder::<tauri::Wry>(ipc_handler!(webview_fetch::webview_fetch,));
    // The spike drives a real hidden webview, so it is installed here and not in `app_builder`,
    // which the mock-runtime IPC tests also use.
    if spike {
        builder = builder.setup(|app| {
            webview_fetch::maybe_spawn_spike(app.handle());
            Ok(())
        });
    }
    builder.run(context).expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    // A headless runner has no secret service, so `secret_set` fails there; `ipc_tests` covers the
    // same commands through IPC and accepts either a stored value or the keychain's error.
    #[ignore = "needs a desktop secret service"]
    fn keychain_roundtrip() {
        let account = "__uniworld_selftest__";
        secret_delete(account.into()).unwrap();
        assert_eq!(secret_get(account.into()).unwrap(), None);
        secret_set(account.into(), "selftest-value".into()).unwrap();
        assert_eq!(
            secret_get(account.into()).unwrap(),
            Some("selftest-value".into())
        );
        secret_delete(account.into()).unwrap();
        assert_eq!(secret_get(account.into()).unwrap(), None);
    }
}

#[cfg(test)]
mod ipc_tests;
