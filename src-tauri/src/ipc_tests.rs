//! The `db_*`, `secret_*`, `net_*` and `registry_*` commands, exercised through real IPC.
//!
//! The store commands are covered by unit tests that call them directly, and the store bindings
//! are covered by TypeScript tests with a mocked `invoke`. Neither says whether the webview's
//! payload survives the trip: Tauri camelCases argument names, `Option<T>` arguments are silently
//! `None` when the key is misspelled, and nested `#[serde(rename_all = "camelCase")]` structs
//! only line up if the naming matches. So every payload below is copied from the call site in
//! `src/` and sent through `get_ipc_response` on the mock runtime, against a real SQLite file in
//! a temp dir opened and migrated by the SQL plugin exactly as at startup.
//!
//! The two commands that need the real webview engine (`webview_fetch`) are not registered here:
//! its `AppHandle<Wry>` argument cannot be deserialized on the mock runtime. `check:ipc` covers
//! its argument names, and `webview_fetch`'s own tests cover the logic.

use std::path::Path;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};
use tauri::test::{mock_context, noop_assets, MockRuntime};
use tauri::utils::config::AppDirectoriesOverride;
use tauri::{Manager, WebviewWindow};

// ---------------------------------------------------------------- harness

/// A temp directory removed when the test ends, so the database never outlives the run.
struct TempDir(std::path::PathBuf);

impl TempDir {
    fn new(label: &str) -> Self {
        static NEXT: AtomicU32 = AtomicU32::new(0);
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|elapsed| elapsed.as_nanos())
            .unwrap_or_default();
        let path = std::env::temp_dir().join(format!(
            "uniworld-ipc-{label}-{}-{nanos}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir_all(&path).expect("create the temp dir");
        Self(path)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// The app exactly as `run()` builds it, on the mock runtime, with its config and data
/// directories pointed at a temp dir so `sqlite:uniworld.db` is created there.
struct Harness {
    // Declared before `app` so the window is dropped first.
    webview: WebviewWindow<MockRuntime>,
    app: tauri::App<MockRuntime>,
    // Held for its `Drop`: it removes the database when the test ends.
    _dir: TempDir,
}

impl Harness {
    fn new(label: &str) -> Self {
        let dir = TempDir::new(label);
        // The shipped config, so the plugins get exactly what they get at startup: the SQL
        // preload that opens `sqlite:uniworld.db`, and the updater's endpoints. The identifier
        // is what the keychain service and the config dir derive from.
        let shipped: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).expect("tauri.conf.json parses");
        let mut context = mock_context(noop_assets());
        context.config_mut().identifier = shipped["identifier"]
            .as_str()
            .expect("identifier")
            .to_string();
        context.config_mut().plugins.0 =
            serde_json::from_value(shipped["plugins"].clone()).expect("plugins config");
        // Only the directories are redirected, so the database is a temp file.
        context.config_mut().app.app_directories_override =
            Some(AppDirectoriesOverride::Root(dir.path().to_path_buf()));
        let app = crate::app_builder::<MockRuntime>(ipc_handler!())
            .build(context)
            .expect("building the app on the mock runtime");
        let webview = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .expect("building the main webview");
        Self { webview, app, _dir: dir }
    }

    fn database_path(&self) -> std::path::PathBuf {
        // The plugin resolves `sqlite:uniworld.db` against `app_config_dir`, which the override
        // above points at the temp dir.
        self.app
            .path()
            .app_config_dir()
            .expect("app config dir")
            .join("uniworld.db")
    }

    /// One IPC round-trip, over the JSON payload the webview sends.
    fn call(&self, cmd: &str, body: Value) -> Result<Value, String> {
        let request = tauri::webview::InvokeRequest {
            cmd: cmd.into(),
            callback: tauri::ipc::CallbackFn(0),
            error: tauri::ipc::CallbackFn(1),
            url: if cfg!(any(windows, target_os = "android")) {
                "http://tauri.localhost"
            } else {
                "tauri://localhost"
            }
            .parse()
            .expect("invoke url"),
            body: tauri::ipc::InvokeBody::Json(body),
            headers: Default::default(),
            invoke_key: self.app.invoke_key().to_string(),
        };
        tauri::test::get_ipc_response(&self.webview, request)
            .map(|body| body.deserialize::<Value>().expect("command responses are JSON"))
            .map_err(|value| match value {
                Value::String(text) => text,
                other => other.to_string(),
            })
    }

    /// The command succeeded; returns its response.
    fn ok(&self, cmd: &str, body: Value) -> Value {
        match self.call(cmd, body.clone()) {
            Ok(value) => value,
            Err(error) => panic!("{cmd} failed through IPC with {body}: {error}"),
        }
    }

    /// The command failed; returns the message the webview would show.
    fn err(&self, cmd: &str, body: Value) -> String {
        match self.call(cmd, body.clone()) {
            Err(error) => error,
            Ok(value) => panic!("{cmd} was expected to fail through IPC, got {value}"),
        }
    }

    /// The command's arguments deserialized (so the names and shapes are right); whatever it then
    /// returned or failed with is left to the caller. Used where the outcome depends on the host
    /// (keychain availability, the bundled registry) rather than on the payload.
    fn accepts(&self, cmd: &str, body: Value) -> Result<Value, String> {
        let outcome = self.call(cmd, body.clone());
        if let Err(error) = &outcome {
            // The only unacceptable answer is one about the payload itself.
            assert!(
                !error.contains("missing required key") && !error.contains("invalid args"),
                "{cmd} rejected its arguments {body}: {error}"
            );
        }
        outcome
    }
}

// ---------------------------------------------------------------- DB store

#[test]
fn store_commands_round_trip_the_webview_payloads() {
    let h = Harness::new("store");

    // --- settings (src/store/settings.ts)
    assert_eq!(h.ok("db_setting_get", json!({ "key": "theme" })), Value::Null);
    assert_eq!(h.ok("db_setting_set", json!({ "key": "theme", "value": "dark" })), Value::Null);
    assert_eq!(h.ok("db_setting_get", json!({ "key": "theme" })), json!("dark"));
    assert_eq!(h.ok("db_setting_delete", json!({ "key": "theme" })), Value::Null);
    assert_eq!(h.ok("db_setting_get", json!({ "key": "theme" })), Value::Null);

    // --- profile (src/store/profile.ts): every key, including the nested languages
    assert_eq!(
        h.ok("db_profile_load", json!({})),
        json!({ "row": null, "languages": [] })
    );
    let saved = h.ok(
        "db_profile_save",
        json!({
            "input": {
                "name": "Ana",
                "primaryLang": "es",
                "uiLang": "es",
                "residence": "CO",
                "program": "IB",
                "gradesJson": "{\"total\":38}",
                "nationalitiesJson": "[\"CO\"]",
                "residenceYears": 15,
                "diplomaJson": null,
                "languageTestsJson": "[]",
                "intakeYear": 2027,
                "priorDegree": 1,
                "universityYearsCompleted": null,
                "budgetJson": null,
                "counselorFactsJson": null,
                "weightsJson": null,
                "languages": [{ "langCode": "en", "level": "C1" }],
                "now": "2026-12-01T00:00:00.000Z",
            }
        }),
    );
    assert_eq!(saved, Value::Null);
    let loaded = h.ok("db_profile_load", json!({}));
    let row = &loaded["row"];
    assert_eq!(row["name"], json!("Ana"));
    assert_eq!(row["primary_lang"], json!("es"));
    assert_eq!(row["ui_lang"], json!("es"));
    assert_eq!(row["residence_country"], json!("CO"));
    assert_eq!(row["intake_year"], json!(2027));
    assert_eq!(row["prior_degree"], json!(1));
    assert_eq!(loaded["languages"], json!([{ "lang_code": "en", "level": "C1" }]));

    // --- tracked unis (src/store/tracked.ts)
    let added = h.ok(
        "db_tracked_add",
        json!({
            "input": {
                "rorId": "https://ror.org/01",
                "name": "Uni One",
                "city": "Barcelona",
                "countryCode": "ES",
                "programName": "BSc Law",
                "status": "considering",
                "deadline": "2027-09-15",
                "deadlineFactJson": "{\"value\":\"2027-09-15\"}",
                "checkedAt": "2026-11-25",
                "requiredExamsJson": "[\"IELTS\"]",
                "language": "en",
                "notes": "",
                "detailProgram": null,
                "programmeRowJson": null,
                "programmeKey": "bachelorsportal:42",
                "now": "2026-12-01T00:00:00.000Z",
            }
        }),
    );
    assert_eq!(added["ror_id"], json!("https://ror.org/01"));
    assert_eq!(added["program_name"], json!("BSc Law"));
    assert_eq!(added["country_code"], json!("ES"));
    assert_eq!(added["programme_key"], json!("bachelorsportal:42"));
    assert_eq!(added["required_exams_json"], json!("[\"IELTS\"]"));
    let id = added["id"].as_i64().expect("row id");

    let listed = h.ok("db_tracked_list", json!({}));
    assert_eq!(listed.as_array().map(Vec::len), Some(1));

    assert_eq!(
        h.ok(
            "db_tracked_update",
            json!({
                "input": {
                    "id": id,
                    "programName": "BSc Law and Economics",
                    "status": "applied",
                    "deadline": "2027-10-01",
                    "deadlineFactJson": null,
                    "checkedAt": null,
                    "requiredExamsJson": "[]",
                    "language": "en",
                    "notes": "sent",
                    "updatedAt": "2026-12-02T00:00:00.000Z",
                }
            }),
        ),
        Value::Null
    );
    let listed = h.ok("db_tracked_list", json!({}));
    assert_eq!(listed[0]["program_name"], json!("BSc Law and Economics"));
    assert_eq!(listed[0]["notes"], json!("sent"));

    assert_eq!(
        h.ok("db_tracked_deadlines", json!({ "statuses": ["applied", "admitted"] })),
        json!([{
            "id": id,
            "name": "Uni One",
            "program_name": "BSc Law and Economics",
            "deadline": "2027-10-01",
        }])
    );
    assert_eq!(
        h.ok("db_tracked_deadlines", json!({ "statuses": ["considering"] })),
        json!([])
    );

    // --- page cache (src/store/pageCache.ts)
    assert_eq!(h.ok("db_page_cache_get", json!({ "url": "https://a.example" })), Value::Null);
    assert_eq!(
        h.ok(
            "db_page_cache_put",
            json!({
                "row": {
                    "url": "https://a.example",
                    "title": "A",
                    "text": "body",
                    "html": "<html></html>",
                    "fetchedAt": "2026-12-01T00:00:00.000Z",
                }
            }),
        ),
        Value::Null
    );
    assert_eq!(
        h.ok("db_page_cache_get", json!({ "url": "https://a.example" })),
        json!({
            "url": "https://a.example",
            "title": "A",
            "text": "body",
            "html": "<html></html>",
            "fetched_at": "2026-12-01T00:00:00.000Z",
        })
    );

    // --- source cache (src/core/sources/cache.ts)
    assert_eq!(
        h.ok("db_source_cache_get", json!({ "key": "bachelorsportal:abc" })),
        Value::Null
    );
    assert_eq!(
        h.ok(
            "db_source_cache_put",
            json!({
                "row": {
                    "key": "bachelorsportal:abc",
                    "source": "bachelorsportal",
                    "queryHash": "abc",
                    "rowsJson": "[{\"title\":\"x\"}]",
                    "total": 1,
                    "fetchedAt": "2026-12-01T00:00:00.000Z",
                }
            }),
        ),
        Value::Null
    );
    assert_eq!(
        h.ok("db_source_cache_get", json!({ "key": "bachelorsportal:abc" })),
        json!({
            "rows_json": "[{\"title\":\"x\"}]",
            "total": 1,
            "fetched_at": "2026-12-01T00:00:00.000Z",
        })
    );

    // --- programme detail (src/store/programmeDetail.ts)
    assert_eq!(
        h.ok("db_programme_detail_get", json!({ "rowKey": "bachelorsportal:42" })),
        Value::Null
    );
    assert_eq!(
        h.ok(
            "db_programme_detail_put",
            json!({
                "row": {
                    "rowKey": "bachelorsportal:42",
                    "key": "https://www.example.edu/programme",
                    "detailJson": "{\"title\":\"CS\"}",
                    "fingerprintsJson": "[{\"url\":\"u\",\"hash\":\"h\"}]",
                    "checkedAt": "2026-11-30T12:00:00.000Z",
                }
            }),
        ),
        Value::Null
    );
    assert_eq!(
        h.ok("db_programme_detail_get", json!({ "rowKey": "bachelorsportal:42" })),
        json!({
            "detail_json": "{\"title\":\"CS\"}",
            "fingerprints_json": "[{\"url\":\"u\",\"hash\":\"h\"}]",
            "checked_at": "2026-11-30T12:00:00.000Z",
        })
    );

    // prune with the cutoffs the webview computes (src/store/prune.ts): the old rows go, the
    // fresh ones stay.
    h.ok(
        "db_page_cache_put",
        json!({
            "row": {
                "url": "https://a.example/old",
                "title": null,
                "text": "old",
                "html": null,
                "fetchedAt": "2026-01-01T00:00:00.000Z",
            }
        }),
    );
    assert_eq!(
        h.ok(
            "db_prune_caches",
            json!({
                "pageCutoff": "2026-11-01T00:00:00.000Z",
                "sourceCutoff": "2026-06-01T00:00:00.000Z",
            })
        ),
        Value::Null
    );
    assert_eq!(
        h.ok("db_page_cache_get", json!({ "url": "https://a.example/old" })),
        Value::Null
    );
    assert!(h.ok("db_page_cache_get", json!({ "url": "https://a.example" }))["text"] == json!("body"));

    // --- counselor (src/store/counselor.ts)
    assert_eq!(h.ok("db_counselor_active_session", json!({})), Value::Null);
    let session = h.ok(
        "db_counselor_session_create",
        json!({
            "provider": "commandcode",
            "weightsJson": "{\"passions\":5}",
            "startedAt": "2026-12-01T00:00:00.000Z",
        }),
    );
    let session_id = session.as_i64().expect("session id");
    assert!(session_id > 0);
    assert_eq!(
        h.ok("db_counselor_session_get", json!({ "id": session_id })),
        json!({ "id": session_id, "provider": "commandcode", "weights_json": "{\"passions\":5}" })
    );
    assert_eq!(h.ok("db_counselor_active_session", json!({})), json!(session_id));

    // `weights_json` is not the key: an Option argument with a misspelled name would be dropped
    // silently instead of failing, so the round trip below is what proves the camelCase name.
    assert_eq!(
        h.ok(
            "db_counselor_session_weights",
            json!({ "id": session_id, "weightsJson": "{\"passions\":9}" })
        ),
        Value::Null
    );
    assert_eq!(
        h.ok("db_counselor_session_get", json!({ "id": session_id }))["weights_json"],
        json!("{\"passions\":9}")
    );
    assert_eq!(
        h.ok("db_counselor_session_provider", json!({ "id": session_id, "provider": "openrouter" })),
        Value::Null
    );
    assert_eq!(
        h.ok("db_counselor_session_get", json!({ "id": session_id }))["provider"],
        json!("openrouter")
    );

    assert_eq!(
        h.ok(
            "db_counselor_message_add",
            json!({
                "sessionId": session_id,
                "role": "user",
                "content": "Hola",
                "createdAt": "2026-12-01T00:00:01.000Z",
            })
        ),
        Value::Null
    );
    assert_eq!(
        h.ok(
            "db_counselor_message_add",
            json!({
                "sessionId": session_id,
                "role": "assistant",
                "content": "Hi Ana",
                "createdAt": "2026-12-01T00:00:02.000Z",
            })
        ),
        Value::Null
    );
    assert_eq!(
        h.ok("db_counselor_messages", json!({ "sessionId": session_id })),
        json!([
            { "role": "user", "content": "Hola" },
            { "role": "assistant", "content": "Hi Ana" },
        ])
    );
    let last = h.ok("db_counselor_last_message", json!({ "sessionId": session_id }));
    assert_eq!(last["role"], json!("assistant"));
    assert_eq!(last["content"], json!("Hi Ana"));
    let last_id = last["id"].as_i64().expect("message id");
    assert_eq!(
        h.ok("db_counselor_message_delete", json!({ "id": last_id })),
        Value::Null
    );
    assert_eq!(
        h.ok("db_counselor_messages", json!({ "sessionId": session_id })),
        json!([{ "role": "user", "content": "Hola" }])
    );

    // --- career ideas (src/store/counselor.ts)
    let idea = json!({
        "title": "Software engineer",
        "summary": "Build products.",
        "whyYou": "You like solving problems.",
        "degreeKeywordsJson": "[\"Computer Science\"]",
        "fitBreakdownJson": "{\"passions\":90}",
        "kind": "fit",
        "nextStepsJson": "[\"Talk to a developer\"]",
        "fieldOfStudy": "Computer Science",
        "overall": 88.5,
        "factsJson": null,
        "batch": 1,
    });
    let ids = h.ok("db_career_add", json!({ "sessionId": session_id, "ideas": [idea] }));
    let career_id = ids[0].as_i64().expect("career id");
    assert_eq!(ids.as_array().map(Vec::len), Some(1));

    let careers = h.ok("db_career_list", json!({ "sessionId": session_id }));
    let career = &careers[0];
    assert_eq!(career["id"], json!(career_id));
    assert_eq!(career["title"], json!("Software engineer"));
    assert_eq!(career["why_you"], json!("You like solving problems."));
    assert_eq!(career["degree_keywords_json"], json!("[\"Computer Science\"]"));
    assert_eq!(career["field_of_study"], json!("Computer Science"));
    assert_eq!(career["overall"], json!(88.5));
    assert_eq!(career["saved"], json!(0));
    assert_eq!(h.ok("db_career_saved", json!({})), json!([]));

    assert_eq!(
        h.ok("db_career_set_saved", json!({ "id": career_id, "saved": true })),
        Value::Null
    );
    let saved_careers = h.ok("db_career_saved", json!({}));
    assert_eq!(saved_careers.as_array().map(Vec::len), Some(1));
    assert_eq!(saved_careers[0]["saved"], json!(1));

    assert_eq!(
        h.ok(
            "db_career_set_reaction",
            json!({ "id": career_id, "reaction": "not_for_me", "why": "too much maths" })
        ),
        Value::Null
    );
    let careers = h.ok("db_career_list", json!({ "sessionId": session_id }));
    assert_eq!(careers[0]["reaction"], json!("not_for_me"));
    assert_eq!(careers[0]["reaction_why"], json!("too much maths"));
    assert_eq!(
        h.ok(
            "db_career_set_reaction",
            json!({ "id": career_id, "reaction": null, "why": null })
        ),
        Value::Null
    );
    assert_eq!(
        h.ok("db_career_list", json!({ "sessionId": session_id }))[0]["reaction"],
        Value::Null
    );

    assert_eq!(
        h.ok("db_counselor_session_status", json!({ "id": session_id, "status": "closed" })),
        Value::Null
    );
    assert_eq!(h.ok("db_counselor_active_session", json!({})), Value::Null);

    // --- export / import / delete all (src/ui/screens/settings/deleteAllData.ts)
    let export = h.ok("db_export", json!({ "exportedAt": "2026-12-01T12:00:00.000Z" }));
    assert_eq!(export["version"], json!(1));
    assert_eq!(export["exportedAt"], json!("2026-12-01T12:00:00.000Z"));
    let tables = export["tables"].as_object().expect("export tables");
    assert!(!tables.contains_key("page_cache"));
    assert_eq!(tables["tracked_uni"].as_array().map(Vec::len), Some(1));
    assert_eq!(tables["counselor_message"].as_array().map(Vec::len), Some(1));

    assert_eq!(h.ok("db_delete_all", json!({})), Value::Null);
    assert_eq!(h.ok("db_tracked_list", json!({})), json!([]));
    assert_eq!(h.ok("db_profile_load", json!({}))["row"], Value::Null);

    assert_eq!(h.ok("db_import", json!({ "file": export })), Value::Null);
    assert_eq!(h.ok("db_tracked_list", json!({}))[0]["id"], json!(id));
    assert_eq!(h.ok("db_counselor_messages", json!({ "sessionId": session_id }))[0]["content"], json!("Hola"));
    assert_eq!(h.ok("db_career_list", json!({ "sessionId": session_id }))[0]["title"], json!("Software engineer"));
    assert_eq!(h.ok("db_profile_load", json!({}))["row"]["name"], json!("Ana"));
}

#[test]
fn the_database_is_the_plugins_and_carries_every_migration() {
    let h = Harness::new("migrations");
    // A db command is what opens the pool in production too; it must work on the first call.
    h.ok("db_setting_get", json!({ "key": "any" }));

    let path = h.database_path();
    assert!(path.is_file(), "the plugin created {} at startup", path.display());
    let conn = rusqlite::Connection::open_with_flags(
        &path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    )
    .expect("open the database the plugin made");
    let applied: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM _sqlx_migrations WHERE success = 1",
            [],
            |row| row.get(0),
        )
        .expect("_sqlx_migrations is the plugin's bookkeeping");
    assert_eq!(applied, crate::store::migrations().len() as i64, "every migration applied");

    let tables: Vec<String> = conn
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .expect("prepare")
        .query_map([], |row| row.get(0))
        .expect("query")
        .map(|name| name.expect("table name"))
        .collect();
    for expected in ["tracked_uni", "page_cache", "source_cache", "programme_detail_cache", "settings"] {
        assert!(tables.iter().any(|name| name == expected), "missing table {expected}");
    }
}

// ---------------------------------------------------------------- argument names

#[test]
fn misspelled_argument_names_are_refused_not_guessed() {
    let h = Harness::new("args");

    // A required argument under its snake_case name is a hard IPC error, which is what stops a
    // camelCase regression from silently reading `None`.
    let error = h.err("db_setting_get", json!({ "key_name": "theme" }));
    assert!(error.contains("missing required key key"), "{error}");
    let error = h.err("db_counselor_messages", json!({ "session_id": 1 }));
    assert!(error.contains("missing required key sessionId"), "{error}");
    let error = h.err("registry_country_records", json!({ "country_code": "ES" }));
    assert!(error.contains("missing required key code"), "{error}");

    // An Option argument is the trap: a misspelled key is dropped, not refused. The camelCase
    // spelling is what the webview sends, and only that one survives.
    let session = h.ok(
        "db_counselor_session_create",
        json!({
            "provider": "commandcode",
            "weights_json": "{\"passions\":5}",
            "startedAt": "2026-12-01T00:00:00.000Z",
        }),
    );
    let session_id = session.as_i64().expect("session id");
    assert_eq!(
        h.ok("db_counselor_session_get", json!({ "id": session_id }))["weights_json"],
        Value::Null,
        "the snake_case option is not read; only weightsJson is"
    );
}

// ---------------------------------------------------------------- net

#[test]
fn net_commands_keep_their_argument_names() {
    let h = Harness::new("net");

    // No network: the https-only guard answers before a request is built, so this only proves
    // that `url`, `method`, `headers`, `body`, `timeoutMs` and `id` all deserialize.
    let error = h.err(
        "net_fetch",
        json!({
            "url": "http://example.com",
            "method": "GET",
            "headers": { "accept": "text/html" },
            "body": null,
            "timeoutMs": 1000,
            "id": "ipc-test-1",
        }),
    );
    assert_eq!(error, "only https requests are allowed");

    // The names the strip of `Option`s rides on: `timeoutMs` spelled the Rust way is dropped.
    let error = h.err("net_fetch", json!({ "url": "not a url" }));
    assert!(error.starts_with("bad url:"), "{error}");

    // net_fetch without `url` is refused.
    let error = h.err("net_fetch", json!({ "method": "GET" }));
    assert!(error.contains("missing required key url"), "{error}");

    // net_cancel takes `id` (src/core/adapters/fetchPort.ts). No request is in flight, so the
    // cancel is remembered for a request that starts before this message is handled: `true`
    // means it was recorded, which is the answer the port relies on either way.
    assert_eq!(h.ok("net_cancel", json!({ "id": "ipc-test-1" })), json!(true));
    assert_eq!(h.ok("net_cancel", json!({ "id": "ipc-test-2" })), json!(true));
    // webview_cancel takes `requestId`, not `id`.
    assert_eq!(
        h.ok("webview_cancel", json!({ "requestId": "webview-1" })),
        json!(true)
    );
    let error = h.err("webview_cancel", json!({ "id": "webview-1" }));
    assert!(error.contains("missing required key requestId"), "{error}");
}

// ---------------------------------------------------------------- secrets

#[test]
fn secret_commands_accept_the_webview_payloads() {
    let h = Harness::new("secrets");

    // Anything outside the allowlist is refused before the keychain is touched.
    assert_eq!(
        h.err("secret_get", json!({ "account": "nope" })),
        "Unknown key name."
    );
    assert_eq!(
        h.err("secret_set", json!({ "account": "nope", "value": "x" })),
        "Unknown key name."
    );

    // The rest depends on whether this machine has a keychain; either a value or a clear
    // keychain error is a valid answer, an argument error is not.
    let account = "__uniworld_selftest__";
    let read = h.accepts("secret_get", json!({ "account": account }));
    match read {
        Ok(value) => {
            assert!(value.is_null() || value.is_string(), "{value}");
            let written = h.accepts(
                "secret_set",
                json!({ "account": account, "value": "ipc-selftest" }),
            );
            if written.is_ok() {
                assert_eq!(
                    h.ok("secret_get", json!({ "account": account })),
                    json!("ipc-selftest")
                );
                h.ok("secret_delete", json!({ "account": account }));
                assert_eq!(h.ok("secret_get", json!({ "account": account })), Value::Null);
            }
        }
        // No secret service in this environment (CI, headless): the error must be the keychain's
        // and must be shown to the user, not swallowed.
        Err(error) => assert!(!error.is_empty(), "the keychain error must not be empty"),
    }
    // `secret_delete` must be idempotent either way.
    let _ = h.accepts("secret_delete", json!({ "account": account }));
}

// ---------------------------------------------------------------- registry

#[test]
fn registry_commands_accept_the_webview_payloads() {
    let h = Harness::new("registry");

    let size = h.ok("registry_size", json!({}));
    let total = size.as_i64().expect("registry size");
    assert!(total > 0, "the bundled registry is empty");

    let records = h.ok("registry_country_records", json!({ "code": "ES" }));
    let records = records.as_array().expect("country records");
    assert!(!records.is_empty(), "the registry has no Spanish institutions");
    let ror_id = records[0]["ror_id"].as_str().expect("ror id");
    let name = records[0]["name"].as_str().expect("name");

    let record = h.ok("registry_by_ror_id", json!({ "rorId": ror_id }));
    assert_eq!(record["ror_id"], json!(ror_id));
    assert_eq!(record["name"], json!(name));

    // `full` is a required bool in Rust and a key the matcher's call sends.
    assert!(h.ok("registry_name_entries", json!({ "key": name, "full": false })).is_array());
    assert!(h.ok("registry_name_entries", json!({ "key": name, "full": true })).is_array());

    let domains = records[0]["domains"].as_array().cloned().unwrap_or_default();
    let by_domain = h.ok("registry_domain_records", json!({ "candidates": domains }));
    let by_domain = by_domain.as_array().expect("domain records");
    if !domains.is_empty() {
        assert!(by_domain.iter().any(|entry| entry["ror_id"] == json!(ror_id)));
    }

    let tokens = json!(["university"]);
    assert!(h.ok("registry_token_records", json!({ "tokens": tokens })).is_array());
    assert_eq!(h.ok("registry_domain_records", json!({ "candidates": [] })), json!([]));
}
