use keyring::Entry;
use tauri_plugin_sql::{Migration, MigrationKind};

mod net;
mod registry;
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
    let migrations = vec![Migration {
        version: 1,
        description: "init",
        sql: include_str!("../../src/db/migrations/001_init.sql"),
        kind: MigrationKind::Up,
    }, Migration {
        version: 2,
        description: "tracked_names",
        sql: include_str!("../../src/db/migrations/002_tracked_names.sql"),
        kind: MigrationKind::Up,
    }, Migration {
        version: 3,
        description: "tracked_detail_program",
        sql: include_str!("../../src/db/migrations/003_tracked_detail_program.sql"),
        kind: MigrationKind::Up,
    }, Migration {
        version: 4,
        description: "page_cache",
        sql: include_str!("../../src/db/migrations/004_page_cache.sql"),
        kind: MigrationKind::Up,
    }, Migration {
        version: 5,
        description: "page_cache_html",
        sql: include_str!("../../src/db/migrations/005_page_cache_html.sql"),
        kind: MigrationKind::Up,
    }, Migration {
        version: 6,
        description: "counselor_notes",
        sql: include_str!("../../src/db/migrations/006_counselor_notes.sql"),
        kind: MigrationKind::Up,
    }, Migration {
        version: 7,
        description: "tracked_facts",
        sql: include_str!("../../src/db/migrations/007_tracked_facts.sql"),
        kind: MigrationKind::Up,
    }, Migration {
        version: 8,
        description: "db_tuning",
        sql: include_str!("../../src/db/migrations/008_db_tuning.sql"),
        kind: MigrationKind::Up,
    }, Migration {
        version: 9,
        description: "source_cache",
        sql: include_str!("../../src/db/migrations/009_source_cache.sql"),
        kind: MigrationKind::Up,
    }, Migration {
        version: 10,
        description: "counselor_v2",
        sql: include_str!("../../src/db/migrations/010_counselor_v2.sql"),
        kind: MigrationKind::Up,
    }, Migration {
        version: 11,
        description: "programme_detail",
        sql: include_str!("../../src/db/migrations/011_programme_detail.sql"),
        kind: MigrationKind::Up,
    }, Migration {
        version: 12,
        description: "tracked_programme",
        sql: include_str!("../../src/db/migrations/012_tracked_programme.sql"),
        kind: MigrationKind::Up,
    }, Migration {
        version: 13,
        description: "nationalities",
        sql: include_str!("../../src/db/migrations/013_nationalities.sql"),
        kind: MigrationKind::Up,
    }];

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
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(
            tauri_plugin_sql::Builder::default()
                .add_migrations("sqlite:uniworld.db", migrations)
                .build(),
        )
        // NOTE: `sql:allow-execute`/`sql:allow-select` are still granted to the webview in
        // capabilities/default.json because every store calls the plugin directly. Trimming
        // them requires migrating those calls into Rust commands (like the secret_ ones) first.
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
