//! Read-only access to the bundled university registry (`data/registry.sqlite`).
//!
//! The webview never sees the 11 MB ROR JSON: `scripts/build-registry-db.ts`
//! writes the database at build time, and this module answers the handful of
//! index lookups the matcher issues (`RegistryPort` in `src/core/ports.ts`),
//! one prepared SELECT each. The file is opened lazily on the first query, on
//! an async command thread — never on the UI thread at startup.

use std::path::PathBuf;
use std::sync::Mutex;

use rusqlite::{Connection, OpenFlags, Row};
use serde::Serialize;
use tauri::{AppHandle, Manager, State};

const RECORD_COLUMNS: &str = "i.ror_id, i.name, i.aliases, i.acronyms, i.domains, i.country_code, \
i.country_name, i.continent, i.city, i.lat, i.lng, i.website";
/// Same row without the fields only a finished result needs (city, geo, continent).
const CANDIDATE_COLUMNS: &str = "i.ror_id, i.name, i.aliases, i.acronyms, i.domains, \
i.country_code, i.country_name, i.website";

#[derive(Debug, Serialize)]
pub struct RegistryRecord {
    ror_id: String,
    name: String,
    aliases: Vec<String>,
    acronyms: Vec<String>,
    domains: Vec<String>,
    country_code: String,
    country_name: String,
    continent: Option<String>,
    city: Option<String>,
    lat: Option<f64>,
    lng: Option<f64>,
    website: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct RegistryCandidate {
    ror_id: String,
    name: String,
    aliases: Vec<String>,
    acronyms: Vec<String>,
    domains: Vec<String>,
    country_code: String,
    country_name: String,
    website: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct RegistryEntry {
    reason: String,
    record: RegistryRecord,
}

fn json_array(text: &str) -> Vec<String> {
    serde_json::from_str(text).unwrap_or_default()
}

fn record_from_row(row: &Row<'_>) -> rusqlite::Result<RegistryRecord> {
    Ok(RegistryRecord {
        ror_id: row.get(0)?,
        name: row.get(1)?,
        aliases: json_array(&row.get::<_, String>(2)?),
        acronyms: json_array(&row.get::<_, String>(3)?),
        domains: json_array(&row.get::<_, String>(4)?),
        country_code: row.get(5)?,
        country_name: row.get(6)?,
        continent: row.get(7)?,
        city: row.get(8)?,
        lat: row.get(9)?,
        lng: row.get(10)?,
        website: row.get(11)?,
    })
}

fn candidate_from_row(row: &Row<'_>) -> rusqlite::Result<RegistryCandidate> {
    Ok(RegistryCandidate {
        ror_id: row.get(0)?,
        name: row.get(1)?,
        aliases: json_array(&row.get::<_, String>(2)?),
        acronyms: json_array(&row.get::<_, String>(3)?),
        domains: json_array(&row.get::<_, String>(4)?),
        country_code: row.get(5)?,
        country_name: row.get(6)?,
        website: row.get(7)?,
    })
}

/// Where the database lives: the bundled resource first, then the repository
/// copy so `tauri dev` and `cargo test` work from a checkout.
fn registry_path<R: tauri::Runtime>(app: Option<&AppHandle<R>>) -> Result<PathBuf, String> {
    if let Some(app) = app {
        if let Ok(dir) = app.path().resource_dir() {
            for candidate in [dir.join("registry.sqlite"), dir.join("data").join("registry.sqlite")] {
                if candidate.is_file() {
                    return Ok(candidate);
                }
            }
        }
    }
    let dev = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("data")
        .join("registry.sqlite");
    if dev.is_file() {
        return Ok(dev);
    }
    Err("data/registry.sqlite is missing; run `bun run scripts/build-registry-db.ts`.".into())
}

/// One connection, opened on first use. Queries are read-only and short.
#[derive(Default)]
pub struct RegistryState {
    conn: Mutex<Option<Connection>>,
}

impl RegistryState {
    fn with_conn<R: tauri::Runtime, T>(
        &self,
        app: Option<&AppHandle<R>>,
        query: impl FnOnce(&Connection) -> Result<T, String>,
    ) -> Result<T, String> {
        let mut guard = self
            .conn
            .lock()
            .map_err(|_| "registry connection lock is poisoned".to_string())?;
        if guard.is_none() {
            let path = registry_path(app)?;
            let conn = Connection::open_with_flags(
                &path,
                OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
            )
            .map_err(|error| format!("could not open {}: {error}", path.display()))?;
            conn.execute_batch(
                "PRAGMA mmap_size = 268435456; PRAGMA cache_size = -32768; PRAGMA query_only = ON;",
            )
            .map_err(|error| error.to_string())?;
            *guard = Some(conn);
        }
        let conn = guard.as_ref().expect("connection was opened above");
        query(conn)
    }
}

fn placeholder_list(count: usize) -> String {
    std::iter::repeat("?").take(count).collect::<Vec<_>>().join(",")
}

// The registry commands take `AppHandle<R>` instead of the default `AppHandle` (= Wry) for the
// same reason as `store::db_*`: the mock-runtime IPC tests register them too.

#[tauri::command]
pub async fn registry_size<R: tauri::Runtime>(
    app: AppHandle<R>,
    state: State<'_, RegistryState>,
) -> Result<i64, String> {
    state.with_conn(Some(&app), |conn| {
        conn.query_row("SELECT COUNT(*) FROM institution", [], |row| row.get(0))
            .map_err(|error| error.to_string())
    })
}

#[tauri::command]
pub async fn registry_by_ror_id<R: tauri::Runtime>(
    app: AppHandle<R>,
    state: State<'_, RegistryState>,
    ror_id: String,
) -> Result<Option<RegistryRecord>, String> {
    state.with_conn(Some(&app), |conn| {
        let mut statement = conn
            .prepare_cached(&format!(
                "SELECT {RECORD_COLUMNS} FROM institution i WHERE i.ror_id = ?1"
            ))
            .map_err(|error| error.to_string())?;
        statement
            .query_row([ror_id], record_from_row)
            .map(Some)
            .or_else(|error| match error {
                rusqlite::Error::QueryReturnedNoRows => Ok(None),
                other => Err(other.to_string()),
            })
    })
}

#[tauri::command]
pub async fn registry_name_entries<R: tauri::Runtime>(
    app: AppHandle<R>,
    state: State<'_, RegistryState>,
    key: String,
    full: bool,
) -> Result<Vec<RegistryEntry>, String> {
    let column = if full { "kind_full" } else { "kind_norm" };
    state.with_conn(Some(&app), |conn| {
        let mut statement = conn
            .prepare_cached(&format!(
                "SELECT {RECORD_COLUMNS}, k.{column} AS kind FROM name_key k \
                 JOIN institution i ON i.id = k.inst \
                 WHERE k.key = ?1 AND k.{column} IS NOT NULL ORDER BY k.inst"
            ))
            .map_err(|error| error.to_string())?;
        let rows = statement
            .query_map([key], |row| {
                let reason = match row.get::<_, i64>(12)? {
                    1 => "alias",
                    2 => "acronym",
                    _ => "name",
                };
                Ok(RegistryEntry {
                    reason: reason.to_string(),
                    record: record_from_row(row)?,
                })
            })
            .map_err(|error| error.to_string())?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|error| error.to_string())
    })
}

#[tauri::command]
pub async fn registry_domain_records<R: tauri::Runtime>(
    app: AppHandle<R>,
    state: State<'_, RegistryState>,
    candidates: Vec<String>,
) -> Result<Vec<RegistryCandidate>, String> {
    if candidates.is_empty() {
        return Ok(Vec::new());
    }
    state.with_conn(Some(&app), |conn| {
        let mut statement = conn
            .prepare_cached(&format!(
                "SELECT {CANDIDATE_COLUMNS} FROM institution i \
                 WHERE i.id IN (SELECT inst FROM domain_key WHERE candidate IN ({})) \
                 ORDER BY i.id",
                placeholder_list(candidates.len())
            ))
            .map_err(|error| error.to_string())?;
        let rows = statement
            .query_map(rusqlite::params_from_iter(candidates.iter()), candidate_from_row)
            .map_err(|error| error.to_string())?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|error| error.to_string())
    })
}

#[tauri::command]
pub async fn registry_token_records<R: tauri::Runtime>(
    app: AppHandle<R>,
    state: State<'_, RegistryState>,
    tokens: Vec<String>,
) -> Result<Vec<RegistryCandidate>, String> {
    if tokens.is_empty() {
        return Ok(Vec::new());
    }
    state.with_conn(Some(&app), |conn| {
        let mut statement = conn
            .prepare_cached(&format!(
                "SELECT {CANDIDATE_COLUMNS} FROM institution i \
                 WHERE i.id IN (SELECT inst FROM token_key WHERE token IN ({})) \
                 ORDER BY i.id",
                placeholder_list(tokens.len())
            ))
            .map_err(|error| error.to_string())?;
        let rows = statement
            .query_map(rusqlite::params_from_iter(tokens.iter()), candidate_from_row)
            .map_err(|error| error.to_string())?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|error| error.to_string())
    })
}

#[tauri::command]
pub async fn registry_country_records<R: tauri::Runtime>(
    app: AppHandle<R>,
    state: State<'_, RegistryState>,
    code: String,
) -> Result<Vec<RegistryCandidate>, String> {
    state.with_conn(Some(&app), |conn| {
        let mut statement = conn
            .prepare_cached(&format!(
                "SELECT {CANDIDATE_COLUMNS} FROM institution i WHERE i.country_code = ?1 \
                 ORDER BY i.id"
            ))
            .map_err(|error| error.to_string())?;
        let rows = statement
            .query_map([code], candidate_from_row)
            .map_err(|error| error.to_string())?;
        rows.collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|error| error.to_string())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dev_state() -> RegistryState {
        RegistryState::default()
    }

    #[test]
    fn opens_the_bundled_registry_and_answers_the_matcher_queries() {
        let state = dev_state();
        let started = std::time::Instant::now();
        let size = state
            .with_conn(None::<&AppHandle<tauri::Wry>>, |conn| {
                conn.query_row("SELECT COUNT(*) FROM institution", [], |row| row.get::<_, i64>(0))
                    .map_err(|error| error.to_string())
            })
            .expect("registry opens");
        let open_ms = started.elapsed().as_secs_f64() * 1000.0;
        assert!(size > 30_000, "expected the full registry, got {size}");

        let by_id = state
            .with_conn(None::<&AppHandle<tauri::Wry>>, |conn| {
                let mut statement = conn
                    .prepare_cached(&format!(
                        "SELECT {RECORD_COLUMNS} FROM institution i WHERE i.ror_id = ?1"
                    ))
                    .map_err(|error| error.to_string())?;
                statement
                    .query_row(["https://ror.org/00003ef66"], record_from_row)
                    .map_err(|error| error.to_string())
            })
            .expect("the record for https://ror.org/00003ef66 is bundled");
        assert_eq!(by_id.name, "All India Institute of Ayurveda, New Delhi");

        let entries = state
            .with_conn(None::<&AppHandle<tauri::Wry>>, |conn| {
                let mut statement = conn
                    .prepare_cached(&format!(
                        "SELECT {RECORD_COLUMNS}, k.kind_norm AS kind FROM name_key k \
                         JOIN institution i ON i.id = k.inst \
                         WHERE k.key = ?1 AND k.kind_norm IS NOT NULL ORDER BY k.inst"
                    ))
                    .map_err(|error| error.to_string())?;
                let rows = statement
                    .query_map(["barcelona"], |row| Ok(record_from_row(row)?.ror_id))
                    .map_err(|error| error.to_string())?;
                rows.collect::<rusqlite::Result<Vec<_>>>()
                    .map_err(|error| error.to_string())
            })
            .expect("name lookup works");
        assert!(!entries.is_empty());
        println!("open+first query {open_ms:.2} ms, {size} records, {} barcelona rows", entries.len());
    }
}
