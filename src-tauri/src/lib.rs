use keyring::Entry;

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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // The context is mutable so the dev-only W0.2 spike can run without the config windows
    // (which would try to load the dev server and flash on screen).
    let mut context = tauri::generate_context!();
    // Debug builds only: `maybe_spawn_spike` is a no-op in release, so a stray env var there
    // would otherwise clear every window and leave an invisible, unusable app.
    let spike = cfg!(debug_assertions)
        && std::env::var("UNIWORLD_SPIKE").map(|v| !v.is_empty() && v != "0").unwrap_or(false);
    if spike {
        context.config_mut().app.windows.clear();
    }

    tauri::Builder::default()
        .manage(webview_fetch::HiddenBrowser::default())
        .manage(net::NetState::default())
        .manage(registry::RegistryState::default())
        .setup(move |app| {
            if spike {
                webview_fetch::maybe_spawn_spike(app.handle());
            }
            Ok(())
        })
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
        .invoke_handler(tauri::generate_handler![
            secret_get,
            secret_set,
            secret_delete,
            net::net_fetch,
            net::net_stream,
            net::net_cancel,
            webview_fetch::webview_fetch,
            webview_fetch::webview_cancel,
            registry::registry_size,
            registry::registry_by_ror_id,
            registry::registry_name_entries,
            registry::registry_domain_records,
            registry::registry_token_records,
            registry::registry_country_records,
            store::db_setting_get,
            store::db_setting_set,
            store::db_setting_delete,
            store::db_profile_load,
            store::db_profile_save,
            store::db_tracked_list,
            store::db_tracked_add,
            store::db_tracked_update,
            store::db_tracked_delete,
            store::db_tracked_deadlines,
            store::db_page_cache_get,
            store::db_page_cache_put,
            store::db_source_cache_get,
            store::db_source_cache_put,
            store::db_prune_caches,
            store::db_programme_detail_get,
            store::db_programme_detail_put,
            store::db_counselor_session_create,
            store::db_counselor_session_get,
            store::db_counselor_session_weights,
            store::db_counselor_session_provider,
            store::db_counselor_session_status,
            store::db_counselor_active_session,
            store::db_counselor_message_add,
            store::db_counselor_messages,
            store::db_counselor_last_message,
            store::db_counselor_message_delete,
            store::db_career_add,
            store::db_career_list,
            store::db_career_saved,
            store::db_career_set_saved,
            store::db_career_set_reaction,
            store::db_export,
            store::db_import,
            store::db_delete_all,
        ])
        .run(context)
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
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
