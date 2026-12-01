//! Typed store commands (plan W4.3 / risk X2).
//!
//! The webview no longer talks to the SQL plugin: every statement the app needs lives in this
//! module behind a `db_*` command, the webview passes typed arguments and never SQL text, and
//! all values are bound as parameters. `capabilities/default.json` therefore grants no `sql:*`
//! permission, so a script injected into the webview cannot run its own SQL.
//!
//! The connection pool is the one the SQL plugin opened for `sqlite:uniworld.db` (tauri.conf.json
//! `plugins.sql.preload`) and migrated at startup, so the database file and its migration
//! bookkeeping are unchanged. sqlx opens every connection with foreign keys on and a 5 s busy
//! timeout; the one setting it leaves to us, the file-wide WAL journal, is applied on first use.
//!
//! Request payloads use `camelCase` (the webview's own spelling); responses are row shapes in
//! `snake_case`, exactly the column names the TypeScript stores already read.

use std::sync::atomic::{AtomicBool, Ordering};

use serde::{Deserialize, Serialize};
use serde_json::{Map as JsonMap, Value as JsonValue};
use sqlx::query::Query;
use sqlx::sqlite::{SqliteArguments, SqliteRow};
use sqlx::{Column, Row, Sqlite, SqlitePool, TypeInfo, ValueRef};
use tauri::{AppHandle, Manager};

/// The one database the app uses, as preloaded in tauri.conf.json.
pub(crate) const DB_URL: &str = "sqlite:uniworld.db";

fn err(error: impl std::fmt::Display) -> String {
    error.to_string()
}

/// The pool the SQL plugin opened at startup. Desktop-only state: the plugin owns the lifetime.
async fn pool<R: tauri::Runtime>(app: &AppHandle<R>) -> Result<SqlitePool, String> {
    let instances = app.state::<tauri_plugin_sql::DbInstances>();
    let pools = instances.0.read().await;
    let pool = match pools.get(DB_URL) {
        Some(tauri_plugin_sql::DbPool::Sqlite(pool)) => pool.clone(),
        _ => return Err("The local database is not open.".into()),
    };
    drop(pools);
    ensure_wal(&pool).await;
    Ok(pool)
}

/// The webview client used to open its handle with `journal_mode = WAL`, which is a property of
/// the file and therefore only needs setting once per database. sqlx already opens every
/// connection with `foreign_keys = ON` and a 5 s busy timeout and never overrides the journal
/// mode, so WAL is the only setting left; a fresh install would otherwise use the rollback
/// journal. A failure is logged (once) and never blocks a query, as before.
static WAL_APPLIED: AtomicBool = AtomicBool::new(false);

async fn ensure_wal(pool: &SqlitePool) {
    if WAL_APPLIED.swap(true, Ordering::Relaxed) {
        return;
    }
    if let Err(error) = sqlx::query("PRAGMA journal_mode = WAL").execute(pool).await {
        eprintln!("PRAGMA journal_mode failed: {error}");
    }
}

/// The migrations the SQL plugin applies to `sqlite:uniworld.db` at startup. The files are the
/// source of truth: their names and contents are what sqlx records in `_sqlx_migrations`.
pub fn migrations() -> Vec<tauri_plugin_sql::Migration> {
    use tauri_plugin_sql::{Migration, MigrationKind};
    let up = |version, description, sql| Migration {
        version,
        description,
        sql,
        kind: MigrationKind::Up,
    };
    vec![
        up(1, "init", include_str!("../../src/db/migrations/001_init.sql")),
        up(
            2,
            "tracked_names",
            include_str!("../../src/db/migrations/002_tracked_names.sql"),
        ),
        up(
            3,
            "tracked_detail_program",
            include_str!("../../src/db/migrations/003_tracked_detail_program.sql"),
        ),
        up(
            4,
            "page_cache",
            include_str!("../../src/db/migrations/004_page_cache.sql"),
        ),
        up(
            5,
            "page_cache_html",
            include_str!("../../src/db/migrations/005_page_cache_html.sql"),
        ),
        up(
            6,
            "counselor_notes",
            include_str!("../../src/db/migrations/006_counselor_notes.sql"),
        ),
        up(
            7,
            "tracked_facts",
            include_str!("../../src/db/migrations/007_tracked_facts.sql"),
        ),
        up(
            8,
            "db_tuning",
            include_str!("../../src/db/migrations/008_db_tuning.sql"),
        ),
        up(
            9,
            "source_cache",
            include_str!("../../src/db/migrations/009_source_cache.sql"),
        ),
        up(
            10,
            "counselor_v2",
            include_str!("../../src/db/migrations/010_counselor_v2.sql"),
        ),
        up(
            11,
            "programme_detail",
            include_str!("../../src/db/migrations/011_programme_detail.sql"),
        ),
        up(
            12,
            "tracked_programme",
            include_str!("../../src/db/migrations/012_tracked_programme.sql"),
        ),
        up(
            13,
            "nationalities",
            include_str!("../../src/db/migrations/013_nationalities.sql"),
        ),
    ]
}

// ---------------------------------------------------------------- row shapes

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct ProfileRow {
    pub name: String,
    pub primary_lang: String,
    pub ui_lang: String,
    pub residence_country: Option<String>,
    pub program: String,
    pub grades_json: Option<String>,
    pub nationalities_json: Option<String>,
    pub residence_years: Option<i64>,
    pub diploma_json: Option<String>,
    pub language_tests_json: Option<String>,
    pub intake_year: Option<i64>,
    pub prior_degree: Option<i64>,
    pub university_years_completed: Option<i64>,
    pub budget_json: Option<String>,
    pub counselor_facts_json: Option<String>,
    pub weights_json: Option<String>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct LanguageRow {
    pub lang_code: String,
    pub level: String,
}

#[derive(Debug, Serialize)]
pub struct ProfileDto {
    pub row: Option<ProfileRow>,
    pub languages: Vec<LanguageRow>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct TrackedRow {
    pub id: i64,
    pub ror_id: String,
    pub name: Option<String>,
    pub city: Option<String>,
    pub country_code: Option<String>,
    pub program_name: String,
    pub detail_program: Option<String>,
    pub status: String,
    pub deadline: Option<String>,
    pub deadline_fact_json: Option<String>,
    pub checked_at: Option<String>,
    pub required_exams_json: Option<String>,
    pub language: Option<String>,
    pub notes: Option<String>,
    pub added_at: String,
    pub updated_at: String,
    pub programme_row_json: Option<String>,
    pub programme_key: Option<String>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct DeadlineRow {
    pub id: i64,
    pub name: Option<String>,
    pub program_name: String,
    pub deadline: String,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct PageRow {
    pub url: String,
    pub title: Option<String>,
    pub text: String,
    pub html: Option<String>,
    pub fetched_at: String,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct SourceRow {
    pub rows_json: String,
    pub total: i64,
    pub fetched_at: String,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct ProgrammeDetailRow {
    pub detail_json: String,
    pub fingerprints_json: String,
    pub checked_at: String,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct SessionRow {
    pub id: i64,
    pub provider: String,
    pub weights_json: Option<String>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct MessageRow {
    pub role: String,
    pub content: String,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct LastMessageRow {
    pub id: i64,
    pub role: String,
    pub content: String,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct CareerRow {
    pub id: i64,
    pub title: String,
    pub summary: String,
    pub why_you: String,
    pub degree_keywords_json: String,
    pub fit_breakdown_json: String,
    pub saved: i64,
    pub kind: Option<String>,
    pub next_steps_json: Option<String>,
    pub field_of_study: Option<String>,
    pub overall: Option<f64>,
    pub facts_json: Option<String>,
    pub batch: Option<i64>,
    pub reaction: Option<String>,
    pub reaction_why: Option<String>,
}

// ---------------------------------------------------------------- request payloads

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LangPair {
    pub lang_code: String,
    pub level: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileInput {
    pub name: String,
    pub primary_lang: String,
    pub ui_lang: String,
    pub residence: Option<String>,
    pub program: String,
    pub grades_json: Option<String>,
    pub nationalities_json: Option<String>,
    pub residence_years: Option<i64>,
    pub diploma_json: Option<String>,
    pub language_tests_json: Option<String>,
    pub intake_year: Option<i64>,
    pub prior_degree: Option<i64>,
    pub university_years_completed: Option<i64>,
    pub budget_json: Option<String>,
    pub counselor_facts_json: Option<String>,
    pub weights_json: Option<String>,
    pub languages: Vec<LangPair>,
    /// `updated_at`; also the `created_at` of a first save, as before.
    pub now: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackedAddInput {
    pub ror_id: String,
    pub name: String,
    pub city: Option<String>,
    pub country_code: Option<String>,
    pub program_name: String,
    pub status: String,
    pub deadline: Option<String>,
    pub deadline_fact_json: Option<String>,
    pub checked_at: Option<String>,
    pub required_exams_json: String,
    pub language: Option<String>,
    pub notes: String,
    pub detail_program: Option<String>,
    pub programme_row_json: Option<String>,
    pub programme_key: Option<String>,
    /// `added_at` and `updated_at` of the new row.
    pub now: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrackedUpdateInput {
    pub id: i64,
    pub program_name: String,
    pub status: String,
    pub deadline: Option<String>,
    pub deadline_fact_json: Option<String>,
    pub checked_at: Option<String>,
    pub required_exams_json: String,
    pub language: Option<String>,
    pub notes: String,
    pub updated_at: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageInput {
    pub url: String,
    pub title: Option<String>,
    pub text: String,
    pub html: Option<String>,
    pub fetched_at: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceInput {
    pub key: String,
    pub source: String,
    pub query_hash: String,
    pub rows_json: String,
    pub total: i64,
    pub fetched_at: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProgrammeDetailInput {
    pub row_key: String,
    pub key: String,
    pub detail_json: String,
    pub fingerprints_json: String,
    pub checked_at: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CareerInput {
    pub title: String,
    pub summary: String,
    pub why_you: String,
    pub degree_keywords_json: String,
    pub fit_breakdown_json: String,
    pub kind: String,
    pub next_steps_json: String,
    pub field_of_study: String,
    pub overall: f64,
    pub facts_json: Option<String>,
    pub batch: i64,
}

// ---------------------------------------------------------------- operations

const PROFILE_SELECT: &str = "SELECT name, primary_lang, ui_lang, residence_country, program, \
     grades_json, nationalities_json, residence_years, diploma_json, language_tests_json, \
     intake_year, prior_degree, university_years_completed, budget_json, counselor_facts_json, \
     weights_json FROM profile WHERE id = 1";

const PROFILE_UPSERT: &str = "INSERT INTO profile (
         id, name, primary_lang, ui_lang, residence_country, program, grades_json,
         nationalities_json, residence_years, diploma_json, language_tests_json, intake_year,
         prior_degree, university_years_completed, budget_json, counselor_facts_json, weights_json,
         created_at, updated_at
       )
       VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         name = excluded.name,
         primary_lang = excluded.primary_lang,
         ui_lang = excluded.ui_lang,
         residence_country = excluded.residence_country,
         program = excluded.program,
         grades_json = excluded.grades_json,
         nationalities_json = excluded.nationalities_json,
         residence_years = excluded.residence_years,
         diploma_json = excluded.diploma_json,
         language_tests_json = excluded.language_tests_json,
         intake_year = excluded.intake_year,
         prior_degree = excluded.prior_degree,
         university_years_completed = excluded.university_years_completed,
         budget_json = excluded.budget_json,
         counselor_facts_json = excluded.counselor_facts_json,
         weights_json = excluded.weights_json,
         updated_at = excluded.updated_at";

const TRACKED_COLUMNS: &str = "id, ror_id, name, city, country_code, program_name, \
     detail_program, status, deadline, deadline_fact_json, checked_at, required_exams_json, \
     language, notes, added_at, updated_at, programme_row_json, programme_key";

// `overall` sits in an INTEGER-affinity column but a fit score can arrive as a fraction, so a
// whole score is stored as INTEGER and a decimal as REAL: read it as REAL so both decode.
const CAREER_COLUMNS: &str = "id, title, summary, why_you, degree_keywords_json, \
     fit_breakdown_json, saved, kind, next_steps_json, field_of_study, \
     CAST(overall AS REAL) AS overall, facts_json, batch, reaction, reaction_why";

pub async fn setting_get(pool: &SqlitePool, key: &str) -> Result<Option<String>, String> {
    let row: Option<(Option<String>,)> = sqlx::query_as("SELECT value FROM settings WHERE key = ?")
        .bind(key)
        .fetch_optional(pool)
        .await
        .map_err(err)?;
    Ok(row.and_then(|(value,)| value))
}

pub async fn setting_set(pool: &SqlitePool, key: &str, value: &str) -> Result<(), String> {
    sqlx::query(
        "INSERT INTO settings (key, value) VALUES (?, ?) \
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
    .bind(key)
    .bind(value)
    .execute(pool)
    .await
    .map_err(err)?;
    Ok(())
}

pub async fn setting_delete(pool: &SqlitePool, key: &str) -> Result<(), String> {
    sqlx::query("DELETE FROM settings WHERE key = ?")
        .bind(key)
        .execute(pool)
        .await
        .map_err(err)?;
    Ok(())
}

pub async fn profile_load(pool: &SqlitePool) -> Result<ProfileDto, String> {
    let row = sqlx::query_as::<_, ProfileRow>(PROFILE_SELECT)
        .fetch_optional(pool)
        .await
        .map_err(err)?;
    if row.is_none() {
        return Ok(ProfileDto {
            row,
            languages: Vec::new(),
        });
    }
    let languages = sqlx::query_as::<_, LanguageRow>(
        "SELECT lang_code, level FROM profile_language ORDER BY lang_code",
    )
    .fetch_all(pool)
    .await
    .map_err(err)?;
    Ok(ProfileDto { row, languages })
}

pub async fn profile_save(pool: &SqlitePool, input: &ProfileInput) -> Result<(), String> {
    let mut tx = pool.begin().await.map_err(err)?;
    sqlx::query(PROFILE_UPSERT)
        .bind(&input.name)
        .bind(&input.primary_lang)
        .bind(&input.ui_lang)
        .bind(&input.residence)
        .bind(&input.program)
        .bind(&input.grades_json)
        .bind(&input.nationalities_json)
        .bind(input.residence_years)
        .bind(&input.diploma_json)
        .bind(&input.language_tests_json)
        .bind(input.intake_year)
        .bind(input.prior_degree)
        .bind(input.university_years_completed)
        .bind(&input.budget_json)
        .bind(&input.counselor_facts_json)
        .bind(&input.weights_json)
        .bind(&input.now)
        .bind(&input.now)
        .execute(&mut *tx)
        .await
        .map_err(err)?;
    // `lang_code` is the primary key: one row per code, written all at once.
    sqlx::query("DELETE FROM profile_language")
        .execute(&mut *tx)
        .await
        .map_err(err)?;
    for language in &input.languages {
        sqlx::query("INSERT INTO profile_language (lang_code, level) VALUES (?, ?)")
            .bind(&language.lang_code)
            .bind(&language.level)
            .execute(&mut *tx)
            .await
            .map_err(err)?;
    }
    tx.commit().await.map_err(err)?;
    Ok(())
}

pub async fn tracked_list(pool: &SqlitePool) -> Result<Vec<TrackedRow>, String> {
    sqlx::query_as::<_, TrackedRow>(&format!(
        "SELECT {TRACKED_COLUMNS} FROM tracked_uni ORDER BY id"
    ))
    .fetch_all(pool)
    .await
    .map_err(err)
}

pub async fn tracked_add(
    pool: &SqlitePool,
    input: &TrackedAddInput,
) -> Result<Option<TrackedRow>, String> {
    sqlx::query(
        "INSERT INTO tracked_uni (ror_id, name, city, country_code, program_name, status, \
         deadline, deadline_fact_json, checked_at, required_exams_json, language, notes, \
         added_at, updated_at, detail_program, programme_row_json, programme_key) \
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&input.ror_id)
    .bind(&input.name)
    .bind(&input.city)
    .bind(&input.country_code)
    .bind(&input.program_name)
    .bind(&input.status)
    .bind(&input.deadline)
    .bind(&input.deadline_fact_json)
    .bind(&input.checked_at)
    .bind(&input.required_exams_json)
    .bind(&input.language)
    .bind(&input.notes)
    .bind(&input.now)
    .bind(&input.now)
    .bind(&input.detail_program)
    .bind(&input.programme_row_json)
    .bind(&input.programme_key)
    .execute(pool)
    .await
    .map_err(err)?;
    sqlx::query_as::<_, TrackedRow>(&format!(
        "SELECT {TRACKED_COLUMNS} FROM tracked_uni \
         WHERE ror_id = ? AND lower(program_name) = lower(?) ORDER BY id DESC LIMIT 1"
    ))
    .bind(&input.ror_id)
    .bind(&input.program_name)
    .fetch_optional(pool)
    .await
    .map_err(err)
}

pub async fn tracked_update(pool: &SqlitePool, input: &TrackedUpdateInput) -> Result<(), String> {
    sqlx::query(
        "UPDATE tracked_uni SET program_name = ?, status = ?, deadline = ?, \
         deadline_fact_json = ?, checked_at = ?, required_exams_json = ?, language = ?, \
         notes = ?, updated_at = ? WHERE id = ?",
    )
    .bind(&input.program_name)
    .bind(&input.status)
    .bind(&input.deadline)
    .bind(&input.deadline_fact_json)
    .bind(&input.checked_at)
    .bind(&input.required_exams_json)
    .bind(&input.language)
    .bind(&input.notes)
    .bind(&input.updated_at)
    .bind(input.id)
    .execute(pool)
    .await
    .map_err(err)?;
    Ok(())
}

pub async fn tracked_delete(pool: &SqlitePool, id: i64) -> Result<(), String> {
    sqlx::query("DELETE FROM tracked_uni WHERE id = ?")
        .bind(id)
        .execute(pool)
        .await
        .map_err(err)?;
    Ok(())
}

pub async fn tracked_deadlines(
    pool: &SqlitePool,
    statuses: &[String],
) -> Result<Vec<DeadlineRow>, String> {
    if statuses.is_empty() {
        return Ok(Vec::new());
    }
    let placeholders = vec!["?"; statuses.len()].join(", ");
    let sql = format!(
        "SELECT id, name, program_name, deadline FROM tracked_uni \
         WHERE deadline IS NOT NULL AND status IN ({placeholders})"
    );
    let mut query = sqlx::query_as::<_, DeadlineRow>(&sql);
    for status in statuses {
        query = query.bind(status);
    }
    query.fetch_all(pool).await.map_err(err)
}

pub async fn page_cache_get(pool: &SqlitePool, url: &str) -> Result<Option<PageRow>, String> {
    sqlx::query_as::<_, PageRow>(
        "SELECT url, title, text, html, fetched_at FROM page_cache WHERE url = ? LIMIT 1",
    )
    .bind(url)
    .fetch_optional(pool)
    .await
    .map_err(err)
}

pub async fn page_cache_put(pool: &SqlitePool, row: &PageInput) -> Result<(), String> {
    sqlx::query(
        "INSERT OR REPLACE INTO page_cache (url, title, text, html, fetched_at) \
         VALUES (?, ?, ?, ?, ?)",
    )
    .bind(&row.url)
    .bind(&row.title)
    .bind(&row.text)
    .bind(&row.html)
    .bind(&row.fetched_at)
    .execute(pool)
    .await
    .map_err(err)?;
    Ok(())
}

pub async fn source_cache_get(pool: &SqlitePool, key: &str) -> Result<Option<SourceRow>, String> {
    sqlx::query_as::<_, SourceRow>(
        "SELECT rows_json, total, fetched_at FROM source_cache WHERE key = ?",
    )
    .bind(key)
    .fetch_optional(pool)
    .await
    .map_err(err)
}

pub async fn source_cache_put(pool: &SqlitePool, row: &SourceInput) -> Result<(), String> {
    sqlx::query(
        "INSERT INTO source_cache (key, source, query_hash, rows_json, total, fetched_at) \
         VALUES (?, ?, ?, ?, ?, ?) \
         ON CONFLICT(key) DO UPDATE SET \
           rows_json = excluded.rows_json, \
           total = excluded.total, \
           fetched_at = excluded.fetched_at",
    )
    .bind(&row.key)
    .bind(&row.source)
    .bind(&row.query_hash)
    .bind(&row.rows_json)
    .bind(row.total)
    .bind(&row.fetched_at)
    .execute(pool)
    .await
    .map_err(err)?;
    Ok(())
}

pub async fn prune_caches(
    pool: &SqlitePool,
    page_cutoff: &str,
    source_cutoff: &str,
) -> Result<(), String> {
    let mut tx = pool.begin().await.map_err(err)?;
    sqlx::query("DELETE FROM page_cache WHERE fetched_at < ?")
        .bind(page_cutoff)
        .execute(&mut *tx)
        .await
        .map_err(err)?;
    sqlx::query("DELETE FROM source_cache WHERE fetched_at < ?")
        .bind(source_cutoff)
        .execute(&mut *tx)
        .await
        .map_err(err)?;
    tx.commit().await.map_err(err)?;
    Ok(())
}

pub async fn programme_detail_get(
    pool: &SqlitePool,
    row_key: &str,
) -> Result<Option<ProgrammeDetailRow>, String> {
    sqlx::query_as::<_, ProgrammeDetailRow>(
        "SELECT detail_json, fingerprints_json, checked_at FROM programme_detail_cache \
         WHERE row_key = ? LIMIT 1",
    )
    .bind(row_key)
    .fetch_optional(pool)
    .await
    .map_err(err)
}

pub async fn programme_detail_put(
    pool: &SqlitePool,
    row: &ProgrammeDetailInput,
) -> Result<(), String> {
    sqlx::query(
        "INSERT OR REPLACE INTO programme_detail_cache \
         (row_key, key, detail_json, fingerprints_json, checked_at) VALUES (?, ?, ?, ?, ?)",
    )
    .bind(&row.row_key)
    .bind(&row.key)
    .bind(&row.detail_json)
    .bind(&row.fingerprints_json)
    .bind(&row.checked_at)
    .execute(pool)
    .await
    .map_err(err)?;
    Ok(())
}

pub async fn session_create(
    pool: &SqlitePool,
    provider: &str,
    weights_json: Option<&str>,
    started_at: &str,
) -> Result<i64, String> {
    let result = sqlx::query(
        "INSERT INTO counselor_session (started_at, provider, weights_json, status) \
         VALUES (?, ?, ?, 'active')",
    )
    .bind(started_at)
    .bind(provider)
    .bind(weights_json)
    .execute(pool)
    .await
    .map_err(err)?;
    Ok(result.last_insert_rowid())
}

pub async fn session_get(pool: &SqlitePool, id: i64) -> Result<Option<SessionRow>, String> {
    sqlx::query_as::<_, SessionRow>(
        "SELECT id, provider, weights_json FROM counselor_session WHERE id = ? LIMIT 1",
    )
    .bind(id)
    .fetch_optional(pool)
    .await
    .map_err(err)
}

pub async fn session_set_weights(
    pool: &SqlitePool,
    id: i64,
    weights_json: Option<&str>,
) -> Result<(), String> {
    sqlx::query("UPDATE counselor_session SET weights_json = ? WHERE id = ?")
        .bind(weights_json)
        .bind(id)
        .execute(pool)
        .await
        .map_err(err)?;
    Ok(())
}

pub async fn session_set_provider(
    pool: &SqlitePool,
    id: i64,
    provider: &str,
) -> Result<(), String> {
    sqlx::query("UPDATE counselor_session SET provider = ? WHERE id = ?")
        .bind(provider)
        .bind(id)
        .execute(pool)
        .await
        .map_err(err)?;
    Ok(())
}

pub async fn session_set_status(pool: &SqlitePool, id: i64, status: &str) -> Result<(), String> {
    sqlx::query("UPDATE counselor_session SET status = ? WHERE id = ?")
        .bind(status)
        .bind(id)
        .execute(pool)
        .await
        .map_err(err)?;
    Ok(())
}

pub async fn active_session(pool: &SqlitePool) -> Result<Option<i64>, String> {
    let row: Option<(i64,)> = sqlx::query_as(
        "SELECT id FROM counselor_session WHERE status = 'active' ORDER BY id DESC LIMIT 1",
    )
    .fetch_optional(pool)
    .await
    .map_err(err)?;
    Ok(row.map(|(id,)| id))
}

pub async fn message_add(
    pool: &SqlitePool,
    session_id: i64,
    role: &str,
    content: &str,
    created_at: &str,
) -> Result<(), String> {
    sqlx::query(
        "INSERT INTO counselor_message (session_id, role, content, created_at) VALUES (?, ?, ?, ?)",
    )
    .bind(session_id)
    .bind(role)
    .bind(content)
    .bind(created_at)
    .execute(pool)
    .await
    .map_err(err)?;
    Ok(())
}

pub async fn messages(pool: &SqlitePool, session_id: i64) -> Result<Vec<MessageRow>, String> {
    sqlx::query_as::<_, MessageRow>(
        "SELECT role, content FROM counselor_message WHERE session_id = ? ORDER BY id ASC",
    )
    .bind(session_id)
    .fetch_all(pool)
    .await
    .map_err(err)
}

pub async fn last_message(
    pool: &SqlitePool,
    session_id: i64,
) -> Result<Option<LastMessageRow>, String> {
    sqlx::query_as::<_, LastMessageRow>(
        "SELECT id, role, content FROM counselor_message WHERE session_id = ? \
         ORDER BY id DESC LIMIT 1",
    )
    .bind(session_id)
    .fetch_optional(pool)
    .await
    .map_err(err)
}

pub async fn message_delete(pool: &SqlitePool, id: i64) -> Result<(), String> {
    sqlx::query("DELETE FROM counselor_message WHERE id = ?")
        .bind(id)
        .execute(pool)
        .await
        .map_err(err)?;
    Ok(())
}

pub async fn career_add(
    pool: &SqlitePool,
    session_id: i64,
    ideas: &[CareerInput],
) -> Result<Vec<i64>, String> {
    let mut tx = pool.begin().await.map_err(err)?;
    let mut ids = Vec::with_capacity(ideas.len());
    for idea in ideas {
        let result = sqlx::query(
            "INSERT INTO career_path (session_id, title, summary, why_you, degree_keywords_json, \
             fit_breakdown_json, saved, kind, next_steps_json, field_of_study, overall, facts_json, \
             batch) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)",
        )
        .bind(session_id)
        .bind(&idea.title)
        .bind(&idea.summary)
        .bind(&idea.why_you)
        .bind(&idea.degree_keywords_json)
        .bind(&idea.fit_breakdown_json)
        .bind(&idea.kind)
        .bind(&idea.next_steps_json)
        .bind(&idea.field_of_study)
        .bind(idea.overall)
        .bind(&idea.facts_json)
        .bind(idea.batch)
        .execute(&mut *tx)
        .await
        .map_err(err)?;
        ids.push(result.last_insert_rowid());
    }
    tx.commit().await.map_err(err)?;
    Ok(ids)
}

pub async fn career_list(pool: &SqlitePool, session_id: i64) -> Result<Vec<CareerRow>, String> {
    sqlx::query_as::<_, CareerRow>(&format!(
        "SELECT {CAREER_COLUMNS} FROM career_path WHERE session_id = ? ORDER BY id ASC"
    ))
    .bind(session_id)
    .fetch_all(pool)
    .await
    .map_err(err)
}

pub async fn career_saved(pool: &SqlitePool) -> Result<Vec<CareerRow>, String> {
    sqlx::query_as::<_, CareerRow>(&format!(
        "SELECT {CAREER_COLUMNS} FROM career_path WHERE saved = 1 ORDER BY id DESC"
    ))
    .fetch_all(pool)
    .await
    .map_err(err)
}

pub async fn career_set_saved(pool: &SqlitePool, id: i64, saved: bool) -> Result<(), String> {
    sqlx::query("UPDATE career_path SET saved = ? WHERE id = ?")
        .bind(if saved { 1i64 } else { 0i64 })
        .bind(id)
        .execute(pool)
        .await
        .map_err(err)?;
    Ok(())
}

pub async fn career_set_reaction(
    pool: &SqlitePool,
    id: i64,
    reaction: Option<&str>,
    why: Option<&str>,
) -> Result<(), String> {
    sqlx::query("UPDATE career_path SET reaction = ?, reaction_why = ? WHERE id = ?")
        .bind(reaction)
        .bind(why)
        .bind(id)
        .execute(pool)
        .await
        .map_err(err)?;
    Ok(())
}

// ---------------------------------------------------------------- export / import

/// Tables an export carries, in the order an import writes them. Cache tables are excluded on
/// purpose: they are rebuilt from the network and are not the student's record.
const EXPORT_TABLES: &[&str] = &[
    "profile",
    "profile_language",
    "tracked_uni",
    "uni_search",
    "uni_detail_cache",
    "counselor_session",
    "counselor_message",
    "career_path",
    "settings",
];

/// Every table `db_delete_all` clears, children first so foreign keys never block a delete.
const ALL_TABLES: &[&str] = &[
    "counselor_message",
    "career_path",
    "counselor_session",
    "uni_search",
    "uni_detail_cache",
    "source_cache",
    "programme_detail_cache",
    "tracked_uni",
    "profile_language",
    "profile",
    "settings",
];

/// The only columns an import may write, per table. Table and column names are interpolated into
/// SQL, so anything outside these lists is refused before a single row is touched.
fn allowed_columns(table: &str) -> Option<&'static [&'static str]> {
    Some(match table {
        "profile" => &[
            "id",
            "name",
            "primary_lang",
            "ui_lang",
            "residence_country",
            "program",
            "grades_json",
            "created_at",
            "updated_at",
            "counselor_facts_json",
            "weights_json",
            "nationalities_json",
            "residence_years",
            "diploma_json",
            "language_tests_json",
            "intake_year",
            "prior_degree",
            "university_years_completed",
            "budget_json",
        ],
        "profile_language" => &["lang_code", "level"],
        "counselor_session" => &[
            "id",
            "started_at",
            "provider",
            "weights_json",
            "status",
            "notes_json",
        ],
        "counselor_message" => &["id", "session_id", "role", "content", "created_at"],
        "career_path" => &[
            "id",
            "session_id",
            "title",
            "summary",
            "why_you",
            "degree_keywords_json",
            "fit_breakdown_json",
            "saved",
            "kind",
            "next_steps_json",
            "field_of_study",
            "overall",
            "facts_json",
            "batch",
            "reaction",
            "reaction_why",
        ],
        "uni_search" => &[
            "id",
            "careers_json",
            "scope_json",
            "filters_json",
            "created_at",
            "results_json",
            "rejected_count",
        ],
        "uni_detail_cache" => &["ror_id", "program_key", "detail_json", "checked_at"],
        "tracked_uni" => &[
            "id",
            "ror_id",
            "name",
            "city",
            "program_name",
            "detail_program",
            "status",
            "deadline",
            "required_exams_json",
            "language",
            "country_code",
            "notes",
            "added_at",
            "updated_at",
            "deadline_fact_json",
            "checked_at",
            "programme_row_json",
            "programme_key",
        ],
        "settings" => &["key", "value"],
        _ => return None,
    })
}

/// One SQLite row as a JSON object, so an export carries values typed as they are stored.
fn row_to_json(row: &SqliteRow) -> JsonValue {
    let mut object = JsonMap::new();
    for (index, column) in row.columns().iter().enumerate() {
        let null = row
            .try_get_raw(index)
            .map(|raw| raw.is_null())
            .unwrap_or(true);
        let value = if null {
            JsonValue::Null
        } else {
            match column.type_info().name() {
                "INTEGER" => row
                    .try_get::<i64, _>(index)
                    .map(JsonValue::from)
                    .unwrap_or(JsonValue::Null),
                "REAL" => row
                    .try_get::<f64, _>(index)
                    .map(JsonValue::from)
                    .unwrap_or(JsonValue::Null),
                "BLOB" => row
                    .try_get::<Vec<u8>, _>(index)
                    .map(JsonValue::from)
                    .unwrap_or(JsonValue::Null),
                _ => row
                    .try_get::<String, _>(index)
                    .map(JsonValue::from)
                    .unwrap_or(JsonValue::Null),
            }
        };
        object.insert(column.name().to_string(), value);
    }
    JsonValue::Object(object)
}

pub async fn export_all(pool: &SqlitePool, exported_at: &str) -> Result<JsonValue, String> {
    let mut tables = JsonMap::new();
    for table in EXPORT_TABLES {
        let rows = sqlx::query(&format!("SELECT * FROM {table}"))
            .fetch_all(pool)
            .await
            .map_err(err)?;
        let rows: Vec<JsonValue> = rows.iter().map(row_to_json).collect();
        tables.insert((*table).to_string(), JsonValue::Array(rows));
    }
    Ok(JsonValue::Object(JsonMap::from_iter([
        ("version".to_string(), JsonValue::from(1)),
        (
            "exportedAt".to_string(),
            JsonValue::String(exported_at.to_string()),
        ),
        ("tables".to_string(), JsonValue::Object(tables)),
    ])))
}

/// Validates an import file and returns its tables. Nothing is written until the whole file has
/// passed, so a bad row never leaves the database half-imported.
fn validate_import(file: &JsonValue) -> Result<JsonMap<String, JsonValue>, String> {
    let object = file
        .as_object()
        .ok_or_else(|| "Not a UniWorld export.".to_string())?;
    if object.get("version") != Some(&JsonValue::from(1)) {
        return Err("Unsupported export version.".into());
    }
    let tables = object
        .get("tables")
        .and_then(JsonValue::as_object)
        .ok_or_else(|| "No tables in export.".to_string())?;
    for (table, rows) in tables {
        let columns =
            allowed_columns(table).ok_or_else(|| format!("Unknown table {table} in export."))?;
        let rows = rows
            .as_array()
            .ok_or_else(|| format!("Table {table} is not a row list."))?;
        for row in rows {
            let row = row
                .as_object()
                .ok_or_else(|| format!("Table {table} has a bad row."))?;
            for column in row.keys() {
                if !columns.contains(&column.as_str()) {
                    return Err(format!("Unknown column {column} in table {table}."));
                }
            }
        }
    }
    Ok(tables.clone())
}

/// Binds one exported JSON value as a SQL parameter: `null` stays NULL, numbers keep their kind,
/// strings stay strings and anything else is stored as its JSON text.
fn bind_value<'q>(query: Query<'q, Sqlite, SqliteArguments<'q>>, value: &JsonValue) -> Query<'q, Sqlite, SqliteArguments<'q>> {
    match value {
        JsonValue::Null => query.bind(None::<String>),
        JsonValue::Bool(flag) => query.bind(if *flag { 1i64 } else { 0i64 }),
        JsonValue::Number(number) => match number.as_i64() {
            Some(integer) => query.bind(integer),
            None => query.bind(number.as_f64().unwrap_or_default()),
        },
        JsonValue::String(text) => query.bind(text.clone()),
        other => query.bind(other.to_string()),
    }
}

pub async fn import_all(pool: &SqlitePool, file: &JsonValue) -> Result<(), String> {
    let tables = validate_import(file)?;
    let mut tx = pool.begin().await.map_err(err)?;
    for table in EXPORT_TABLES {
        let rows = match tables.get(*table).and_then(JsonValue::as_array) {
            Some(rows) => rows,
            None => continue,
        };
        sqlx::query(&format!("DELETE FROM {table}"))
            .execute(&mut *tx)
            .await
            .map_err(err)?;
        for (index, row) in rows.iter().enumerate() {
            let row = row.as_object().expect("validated above");
            if row.is_empty() {
                continue;
            }
            let columns: Vec<&str> = row.keys().map(String::as_str).collect();
            let placeholders = vec!["?"; columns.len()].join(", ");
            let sql = format!(
                "INSERT INTO {table} ({}) VALUES ({placeholders})",
                columns.join(", ")
            );
            let mut query = sqlx::query(&sql);
            for column in &columns {
                query = bind_value(query, &row[*column]);
            }
            query
                .execute(&mut *tx)
                .await
                .map_err(|error| format!("Table {table} row {}: {error}", index + 1))?;
        }
    }
    tx.commit().await.map_err(err)?;
    Ok(())
}

pub async fn delete_all(pool: &SqlitePool) -> Result<(), String> {
    let mut tx = pool.begin().await.map_err(err)?;
    for table in ALL_TABLES {
        sqlx::query(&format!("DELETE FROM {table}"))
            .execute(&mut *tx)
            .await
            .map_err(err)?;
    }
    tx.commit().await.map_err(err)?;
    Ok(())
}

// ---------------------------------------------------------------- commands

// Every command takes `AppHandle<R>` instead of the default `AppHandle` (= Wry) so the same list
// also builds on `tauri::test::MockRuntime`; that is what lets `ipc_tests` send the webview's
// real payloads through IPC.

#[tauri::command]
pub async fn db_setting_get<R: tauri::Runtime>(
    app: AppHandle<R>,
    key: String,
) -> Result<Option<String>, String> {
    setting_get(&pool(&app).await?, &key).await
}

#[tauri::command]
pub async fn db_setting_set<R: tauri::Runtime>(
    app: AppHandle<R>,
    key: String,
    value: String,
) -> Result<(), String> {
    setting_set(&pool(&app).await?, &key, &value).await
}

#[tauri::command]
pub async fn db_setting_delete<R: tauri::Runtime>(
    app: AppHandle<R>,
    key: String,
) -> Result<(), String> {
    setting_delete(&pool(&app).await?, &key).await
}

#[tauri::command]
pub async fn db_profile_load<R: tauri::Runtime>(app: AppHandle<R>) -> Result<ProfileDto, String> {
    profile_load(&pool(&app).await?).await
}

#[tauri::command]
pub async fn db_profile_save<R: tauri::Runtime>(
    app: AppHandle<R>,
    input: ProfileInput,
) -> Result<(), String> {
    profile_save(&pool(&app).await?, &input).await
}

#[tauri::command]
pub async fn db_tracked_list<R: tauri::Runtime>(
    app: AppHandle<R>,
) -> Result<Vec<TrackedRow>, String> {
    tracked_list(&pool(&app).await?).await
}

#[tauri::command]
pub async fn db_tracked_add<R: tauri::Runtime>(
    app: AppHandle<R>,
    input: TrackedAddInput,
) -> Result<Option<TrackedRow>, String> {
    tracked_add(&pool(&app).await?, &input).await
}

#[tauri::command]
pub async fn db_tracked_update<R: tauri::Runtime>(
    app: AppHandle<R>,
    input: TrackedUpdateInput,
) -> Result<(), String> {
    tracked_update(&pool(&app).await?, &input).await
}

#[tauri::command]
pub async fn db_tracked_delete<R: tauri::Runtime>(
    app: AppHandle<R>,
    id: i64,
) -> Result<(), String> {
    tracked_delete(&pool(&app).await?, id).await
}

#[tauri::command]
pub async fn db_tracked_deadlines<R: tauri::Runtime>(
    app: AppHandle<R>,
    statuses: Vec<String>,
) -> Result<Vec<DeadlineRow>, String> {
    tracked_deadlines(&pool(&app).await?, &statuses).await
}

#[tauri::command]
pub async fn db_page_cache_get<R: tauri::Runtime>(
    app: AppHandle<R>,
    url: String,
) -> Result<Option<PageRow>, String> {
    page_cache_get(&pool(&app).await?, &url).await
}

#[tauri::command]
pub async fn db_page_cache_put<R: tauri::Runtime>(
    app: AppHandle<R>,
    row: PageInput,
) -> Result<(), String> {
    page_cache_put(&pool(&app).await?, &row).await
}

#[tauri::command]
pub async fn db_source_cache_get<R: tauri::Runtime>(
    app: AppHandle<R>,
    key: String,
) -> Result<Option<SourceRow>, String> {
    source_cache_get(&pool(&app).await?, &key).await
}

#[tauri::command]
pub async fn db_source_cache_put<R: tauri::Runtime>(
    app: AppHandle<R>,
    row: SourceInput,
) -> Result<(), String> {
    source_cache_put(&pool(&app).await?, &row).await
}

#[tauri::command]
pub async fn db_prune_caches<R: tauri::Runtime>(
    app: AppHandle<R>,
    page_cutoff: String,
    source_cutoff: String,
) -> Result<(), String> {
    prune_caches(&pool(&app).await?, &page_cutoff, &source_cutoff).await
}

#[tauri::command]
pub async fn db_programme_detail_get<R: tauri::Runtime>(
    app: AppHandle<R>,
    row_key: String,
) -> Result<Option<ProgrammeDetailRow>, String> {
    programme_detail_get(&pool(&app).await?, &row_key).await
}

#[tauri::command]
pub async fn db_programme_detail_put<R: tauri::Runtime>(
    app: AppHandle<R>,
    row: ProgrammeDetailInput,
) -> Result<(), String> {
    programme_detail_put(&pool(&app).await?, &row).await
}

#[tauri::command]
pub async fn db_counselor_session_create<R: tauri::Runtime>(
    app: AppHandle<R>,
    provider: String,
    weights_json: Option<String>,
    started_at: String,
) -> Result<i64, String> {
    session_create(
        &pool(&app).await?,
        &provider,
        weights_json.as_deref(),
        &started_at,
    )
    .await
}

#[tauri::command]
pub async fn db_counselor_session_get<R: tauri::Runtime>(
    app: AppHandle<R>,
    id: i64,
) -> Result<Option<SessionRow>, String> {
    session_get(&pool(&app).await?, id).await
}

#[tauri::command]
pub async fn db_counselor_session_weights<R: tauri::Runtime>(
    app: AppHandle<R>,
    id: i64,
    weights_json: Option<String>,
) -> Result<(), String> {
    session_set_weights(&pool(&app).await?, id, weights_json.as_deref()).await
}

#[tauri::command]
pub async fn db_counselor_session_provider<R: tauri::Runtime>(
    app: AppHandle<R>,
    id: i64,
    provider: String,
) -> Result<(), String> {
    session_set_provider(&pool(&app).await?, id, &provider).await
}

#[tauri::command]
pub async fn db_counselor_session_status<R: tauri::Runtime>(
    app: AppHandle<R>,
    id: i64,
    status: String,
) -> Result<(), String> {
    session_set_status(&pool(&app).await?, id, &status).await
}

#[tauri::command]
pub async fn db_counselor_active_session<R: tauri::Runtime>(
    app: AppHandle<R>,
) -> Result<Option<i64>, String> {
    active_session(&pool(&app).await?).await
}

#[tauri::command]
pub async fn db_counselor_message_add<R: tauri::Runtime>(
    app: AppHandle<R>,
    session_id: i64,
    role: String,
    content: String,
    created_at: String,
) -> Result<(), String> {
    message_add(
        &pool(&app).await?,
        session_id,
        &role,
        &content,
        &created_at,
    )
    .await
}

#[tauri::command]
pub async fn db_counselor_messages<R: tauri::Runtime>(
    app: AppHandle<R>,
    session_id: i64,
) -> Result<Vec<MessageRow>, String> {
    messages(&pool(&app).await?, session_id).await
}

#[tauri::command]
pub async fn db_counselor_last_message<R: tauri::Runtime>(
    app: AppHandle<R>,
    session_id: i64,
) -> Result<Option<LastMessageRow>, String> {
    last_message(&pool(&app).await?, session_id).await
}

#[tauri::command]
pub async fn db_counselor_message_delete<R: tauri::Runtime>(
    app: AppHandle<R>,
    id: i64,
) -> Result<(), String> {
    message_delete(&pool(&app).await?, id).await
}

#[tauri::command]
pub async fn db_career_add<R: tauri::Runtime>(
    app: AppHandle<R>,
    session_id: i64,
    ideas: Vec<CareerInput>,
) -> Result<Vec<i64>, String> {
    career_add(&pool(&app).await?, session_id, &ideas).await
}

#[tauri::command]
pub async fn db_career_list<R: tauri::Runtime>(
    app: AppHandle<R>,
    session_id: i64,
) -> Result<Vec<CareerRow>, String> {
    career_list(&pool(&app).await?, session_id).await
}

#[tauri::command]
pub async fn db_career_saved<R: tauri::Runtime>(
    app: AppHandle<R>,
) -> Result<Vec<CareerRow>, String> {
    career_saved(&pool(&app).await?).await
}

#[tauri::command]
pub async fn db_career_set_saved<R: tauri::Runtime>(
    app: AppHandle<R>,
    id: i64,
    saved: bool,
) -> Result<(), String> {
    career_set_saved(&pool(&app).await?, id, saved).await
}

#[tauri::command]
pub async fn db_career_set_reaction<R: tauri::Runtime>(
    app: AppHandle<R>,
    id: i64,
    reaction: Option<String>,
    why: Option<String>,
) -> Result<(), String> {
    career_set_reaction(
        &pool(&app).await?,
        id,
        reaction.as_deref(),
        why.as_deref(),
    )
    .await
}

#[tauri::command]
pub async fn db_export<R: tauri::Runtime>(
    app: AppHandle<R>,
    exported_at: String,
) -> Result<JsonValue, String> {
    export_all(&pool(&app).await?, &exported_at).await
}

#[tauri::command]
pub async fn db_import<R: tauri::Runtime>(
    app: AppHandle<R>,
    file: JsonValue,
) -> Result<(), String> {
    import_all(&pool(&app).await?, &file).await
}

#[tauri::command]
pub async fn db_delete_all<R: tauri::Runtime>(app: AppHandle<R>) -> Result<(), String> {
    delete_all(&pool(&app).await?).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use sqlx::sqlite::SqlitePoolOptions;
    use std::future::Future;

    /// A fresh in-memory database with every real migration applied, in order.
    async fn db() -> SqlitePool {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .expect("in-memory sqlite");
        for migration in migrations() {
            sqlx::raw_sql(migration.sql)
                .execute(&pool)
                .await
                .unwrap_or_else(|error| panic!("migration {} {}: {error}", migration.version, migration.description));
        }
        pool
    }

    fn block_on<F: Future>(future: F) -> F::Output {
        tauri::async_runtime::block_on(future)
    }

    #[test]
    fn every_migration_applies_to_a_fresh_database() {
        block_on(async {
            let pool = db().await;
            let tables: Vec<(String,)> =
                sqlx::query_as("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
                    .fetch_all(&pool)
                    .await
                    .unwrap();
            let names: Vec<&str> = tables.iter().map(|(name,)| name.as_str()).collect();
            for expected in [
                "career_path",
                "counselor_message",
                "counselor_session",
                "page_cache",
                "profile",
                "profile_language",
                "programme_detail_cache",
                "settings",
                "source_cache",
                "tracked_uni",
                "uni_detail_cache",
                "uni_search",
            ] {
                assert!(names.contains(&expected), "missing table {expected}");
            }
            // sqlx opens every connection with foreign keys on: the child tables cascade.
            let (foreign_keys,): (i64,) = sqlx::query_as("PRAGMA foreign_keys")
                .fetch_one(&pool)
                .await
                .unwrap();
            assert_eq!(foreign_keys, 1);
            // Migration 013 dropped the old single-citizenship column.
            let columns: Vec<(String,)> =
                sqlx::query_as("SELECT name FROM pragma_table_info('profile')")
                    .fetch_all(&pool)
                    .await
                    .unwrap();
            assert!(!columns.iter().any(|(name,)| name == "citizenship_country"));
        });
    }

    #[test]
    fn settings_round_trip() {
        block_on(async {
            let pool = db().await;
            assert_eq!(setting_get(&pool, "model").await.unwrap(), None);
            setting_set(&pool, "model", "claude").await.unwrap();
            assert_eq!(
                setting_get(&pool, "model").await.unwrap().as_deref(),
                Some("claude")
            );
            setting_set(&pool, "model", "gpt").await.unwrap();
            assert_eq!(
                setting_get(&pool, "model").await.unwrap().as_deref(),
                Some("gpt")
            );
            setting_delete(&pool, "model").await.unwrap();
            assert_eq!(setting_get(&pool, "model").await.unwrap(), None);
        });
    }

    #[test]
    fn profile_saves_and_loads_with_languages() {
        block_on(async {
            let pool = db().await;
            let empty = profile_load(&pool).await.unwrap();
            assert!(empty.row.is_none());
            assert!(empty.languages.is_empty());

            let input = ProfileInput {
                name: "Ana".into(),
                primary_lang: "es".into(),
                ui_lang: "es".into(),
                residence: Some("CO".into()),
                program: "IB".into(),
                grades_json: Some("{\"total\":38}".into()),
                nationalities_json: Some("[\"CO\"]".into()),
                residence_years: Some(15),
                diploma_json: None,
                language_tests_json: Some("[]".into()),
                intake_year: Some(2027),
                prior_degree: Some(0),
                university_years_completed: None,
                budget_json: None,
                counselor_facts_json: None,
                weights_json: None,
                languages: vec![
                    LangPair {
                        lang_code: "es".into(),
                        level: "native".into(),
                    },
                    LangPair {
                        lang_code: "en".into(),
                        level: "C1".into(),
                    },
                ],
                now: "2026-11-01T00:00:00.000Z".into(),
            };
            profile_save(&pool, &input).await.unwrap();
            let loaded = profile_load(&pool).await.unwrap();
            let row = loaded.row.expect("profile row");
            assert_eq!(row.name, "Ana");
            assert_eq!(row.ui_lang, "es");
            assert_eq!(row.nationalities_json.as_deref(), Some("[\"CO\"]"));
            assert_eq!(row.intake_year, Some(2027));
            assert_eq!(row.prior_degree, Some(0));
            let codes: Vec<&str> = loaded
                .languages
                .iter()
                .map(|language| language.lang_code.as_str())
                .collect();
            assert_eq!(codes, ["en", "es"]);

            // A second save replaces the languages instead of duplicating them.
            profile_save(
                &pool,
                &ProfileInput {
                    languages: vec![LangPair {
                        lang_code: "vi".into(),
                        level: "A2".into(),
                    }],
                    weights_json: Some("{\"passions\":5}".into()),
                    name: "Ana María".into(),
                    ..input
                },
            )
            .await
            .unwrap();
            let loaded = profile_load(&pool).await.unwrap();
            assert_eq!(loaded.languages.len(), 1);
            assert_eq!(loaded.languages[0].lang_code, "vi");
            assert_eq!(loaded.row.expect("row").name, "Ana María");
        });
    }

    #[test]
    fn tracked_round_trip_and_deadlines() {
        block_on(async {
            let pool = db().await;
            let added = tracked_add(
                &pool,
                &TrackedAddInput {
                    ror_id: "https://ror.org/01".into(),
                    name: "Uni One".into(),
                    city: Some("Barcelona".into()),
                    country_code: Some("ES".into()),
                    program_name: "BSc Law".into(),
                    status: "considering".into(),
                    deadline: Some("2027-09-15".into()),
                    deadline_fact_json: Some("{\"value\":\"x\"}".into()),
                    checked_at: Some("2026-11-25".into()),
                    required_exams_json: "[]".into(),
                    language: None,
                    notes: "".into(),
                    detail_program: None,
                    programme_row_json: None,
                    programme_key: Some("bachelorsportal:42".into()),
                    now: "2026-11-01T00:00:00.000Z".into(),
                },
            )
            .await
            .unwrap()
            .expect("inserted row");
            assert_eq!(added.program_name, "BSc Law");
            assert_eq!(added.notes.as_deref(), Some(""));
            assert_eq!(added.programme_key.as_deref(), Some("bachelorsportal:42"));

            // The read-back matches the program name case-insensitively.
            let second = tracked_add(
                &pool,
                &TrackedAddInput {
                    ror_id: "https://ror.org/01".into(),
                    name: "Uni One".into(),
                    city: None,
                    country_code: None,
                    program_name: "bsc law".into(),
                    status: "applied".into(),
                    deadline: Some("2027-10-01".into()),
                    deadline_fact_json: None,
                    checked_at: None,
                    required_exams_json: "[]".into(),
                    language: None,
                    notes: "".into(),
                    detail_program: None,
                    programme_row_json: None,
                    programme_key: None,
                    now: "2026-11-02T00:00:00.000Z".into(),
                },
            )
            .await
            .unwrap()
            .expect("row found by lower(program_name)");
            assert_eq!(second.id, added.id + 1);
            assert_eq!(second.status, "applied");

            let list = tracked_list(&pool).await.unwrap();
            assert_eq!(list.len(), 2);

            tracked_update(
                &pool,
                &TrackedUpdateInput {
                    id: added.id,
                    program_name: "BSc Law and Economics".into(),
                    status: "applied".into(),
                    deadline: None,
                    deadline_fact_json: None,
                    checked_at: None,
                    required_exams_json: "[\"IELTS\"]".into(),
                    language: Some("en".into()),
                    notes: "sent".into(),
                    updated_at: "2026-11-03T00:00:00.000Z".into(),
                },
            )
            .await
            .unwrap();
            let updated = tracked_list(&pool)
                .await
                .unwrap()
                .into_iter()
                .find(|row| row.id == added.id)
                .expect("row");
            assert_eq!(updated.program_name, "BSc Law and Economics");
            assert_eq!(updated.deadline, None);
            assert_eq!(updated.notes.as_deref(), Some("sent"));

            let deadlines = tracked_deadlines(&pool, &["applied".to_string()])
                .await
                .unwrap();
            assert_eq!(deadlines.len(), 1);
            assert_eq!(deadlines[0].id, second.id);
            assert_eq!(deadlines[0].program_name, "bsc law");
            assert_eq!(deadlines[0].deadline, "2027-10-01");
            assert!(
                tracked_deadlines(&pool, &["admitted".to_string()])
                    .await
                    .unwrap()
                    .is_empty()
            );
            assert!(tracked_deadlines(&pool, &[]).await.unwrap().is_empty());

            tracked_delete(&pool, added.id).await.unwrap();
            assert_eq!(tracked_list(&pool).await.unwrap().len(), 1);
        });
    }

    #[test]
    fn caches_store_read_and_prune() {
        block_on(async {
            let pool = db().await;
            assert!(page_cache_get(&pool, "https://a.example").await.unwrap().is_none());

            page_cache_put(
                &pool,
                &PageInput {
                    url: "https://a.example/old".into(),
                    title: Some("Old".into()),
                    text: "old".into(),
                    html: Some("<html>old</html>".into()),
                    fetched_at: "2026-11-01T00:00:00.000Z".into(),
                },
            )
            .await
            .unwrap();
            page_cache_put(
                &pool,
                &PageInput {
                    url: "https://a.example/fresh".into(),
                    title: None,
                    text: "fresh".into(),
                    html: None,
                    fetched_at: "2026-11-24T00:00:00.000Z".into(),
                },
            )
            .await
            .unwrap();
            let page = page_cache_get(&pool, "https://a.example/old")
                .await
                .unwrap()
                .expect("page");
            assert_eq!(page.title.as_deref(), Some("Old"));
            assert_eq!(page.html.as_deref(), Some("<html>old</html>"));

            // Re-putting the same url replaces the row instead of failing on the primary key.
            page_cache_put(
                &pool,
                &PageInput {
                    url: "https://a.example/old".into(),
                    title: Some("New".into()),
                    text: "new".into(),
                    html: None,
                    fetched_at: "2026-11-25T00:00:00.000Z".into(),
                },
            )
            .await
            .unwrap();
            assert_eq!(
                page_cache_get(&pool, "https://a.example/old")
                    .await
                    .unwrap()
                    .expect("page")
                    .title
                    .as_deref(),
                Some("New")
            );

            source_cache_put(
                &pool,
                &SourceInput {
                    key: "bachelorsportal:old".into(),
                    source: "bachelorsportal".into(),
                    query_hash: "old".into(),
                    rows_json: "[]".into(),
                    total: 0,
                    fetched_at: "2026-11-01T00:00:00.000Z".into(),
                },
            )
            .await
            .unwrap();
            source_cache_put(
                &pool,
                &SourceInput {
                    key: "bachelorsportal:fresh".into(),
                    source: "bachelorsportal".into(),
                    query_hash: "fresh".into(),
                    rows_json: "[]".into(),
                    total: 3,
                    fetched_at: "2026-11-24T00:00:00.000Z".into(),
                },
            )
            .await
            .unwrap();
            // Same key again: an upsert, not a duplicate.
            source_cache_put(
                &pool,
                &SourceInput {
                    key: "bachelorsportal:fresh".into(),
                    source: "bachelorsportal".into(),
                    query_hash: "fresh".into(),
                    rows_json: "[{\"title\":\"x\"}]".into(),
                    total: 1,
                    fetched_at: "2026-11-24T00:00:00.000Z".into(),
                },
            )
            .await
            .unwrap();
            let source = source_cache_get(&pool, "bachelorsportal:fresh")
                .await
                .unwrap()
                .expect("listing");
            assert_eq!(source.total, 1);
            assert_eq!(source.rows_json, "[{\"title\":\"x\"}]");

            prune_caches(
                &pool,
                "2026-11-20T00:00:00.000Z",
                "2026-11-20T00:00:00.000Z",
            )
            .await
            .unwrap();
            let pages: Vec<(String,)> = sqlx::query_as("SELECT url FROM page_cache ORDER BY url")
                .fetch_all(&pool)
                .await
                .unwrap();
            assert_eq!(
                pages.into_iter().map(|(url,)| url).collect::<Vec<_>>(),
                ["https://a.example/fresh", "https://a.example/old"]
            );
            assert!(
                source_cache_get(&pool, "bachelorsportal:old")
                    .await
                    .unwrap()
                    .is_none()
            );
        });
    }

    #[test]
    fn programme_detail_round_trip() {
        block_on(async {
            let pool = db().await;
            assert!(
                programme_detail_get(&pool, "bachelorsportal:42")
                    .await
                    .unwrap()
                    .is_none()
            );
            programme_detail_put(
                &pool,
                &ProgrammeDetailInput {
                    row_key: "bachelorsportal:42".into(),
                    key: "https://www.example.edu/programme".into(),
                    detail_json: "{\"title\":\"CS\"}".into(),
                    fingerprints_json: "[{\"url\":\"u\",\"hash\":\"h\"}]".into(),
                    checked_at: "2026-11-30T12:00:00.000Z".into(),
                },
            )
            .await
            .unwrap();
            let row = programme_detail_get(&pool, "bachelorsportal:42")
                .await
                .unwrap()
                .expect("detail");
            assert_eq!(row.detail_json, "{\"title\":\"CS\"}");
            assert_eq!(row.fingerprints_json, "[{\"url\":\"u\",\"hash\":\"h\"}]");
            assert_eq!(row.checked_at, "2026-11-30T12:00:00.000Z");
        });
    }

    #[test]
    fn counselor_sessions_messages_and_careers() {
        block_on(async {
            let pool = db().await;
            assert_eq!(active_session(&pool).await.unwrap(), None);

            let session = session_create(
                &pool,
                "openrouter",
                Some("{\"passions\":5,\"strengths\":5,\"goals\":5,\"earning\":5}"),
                "2026-11-01T00:00:00.000Z",
            )
            .await
            .unwrap();
            assert!(session > 0);
            assert_eq!(active_session(&pool).await.unwrap(), Some(session));

            let loaded = session_get(&pool, session).await.unwrap().expect("session");
            assert_eq!(loaded.provider, "openrouter");
            assert!(loaded.weights_json.is_some());

            session_set_weights(&pool, session, Some("{\"passions\":9}"))
                .await
                .unwrap();
            session_set_provider(&pool, session, "commandcode")
                .await
                .unwrap();
            let loaded = session_get(&pool, session).await.unwrap().expect("session");
            assert_eq!(loaded.provider, "commandcode");
            assert_eq!(loaded.weights_json.as_deref(), Some("{\"passions\":9}"));

            message_add(&pool, session, "user", "Hello", "2026-11-01T00:00:01.000Z")
                .await
                .unwrap();
            message_add(
                &pool,
                session,
                "assistant",
                "Hi Ana",
                "2026-11-01T00:00:02.000Z",
            )
            .await
            .unwrap();
            let stored = messages(&pool, session).await.unwrap();
            assert_eq!(stored.len(), 2);
            assert_eq!(stored[0].role, "user");
            assert_eq!(stored[1].content, "Hi Ana");
            let last = last_message(&pool, session).await.unwrap().expect("message");
            assert_eq!(last.content, "Hi Ana");
            message_delete(&pool, last.id).await.unwrap();
            assert_eq!(messages(&pool, session).await.unwrap().len(), 1);

            let ideas = vec![
                CareerInput {
                    title: "Software engineer".into(),
                    summary: "Build products.".into(),
                    why_you: "You like solving problems.".into(),
                    degree_keywords_json: "[\"Computer Science\"]".into(),
                    fit_breakdown_json: "{\"passions\":90}".into(),
                    kind: "fit".into(),
                    next_steps_json: "[\"Talk to a developer\"]".into(),
                    field_of_study: "Computer Science".into(),
                    overall: 88.0,
                    facts_json: None,
                    batch: 1,
                },
                CareerInput {
                    title: "Data analyst".into(),
                    summary: "Read numbers.".into(),
                    why_you: "Patterns.".into(),
                    degree_keywords_json: "[]".into(),
                    fit_breakdown_json: "{}".into(),
                    kind: "safe".into(),
                    next_steps_json: "[]".into(),
                    field_of_study: "Statistics".into(),
                    overall: 71.5,
                    facts_json: Some("[]".into()),
                    batch: 1,
                },
            ];
            let ids = career_add(&pool, session, &ideas).await.unwrap();
            assert_eq!(ids.len(), 2);
            assert!(ids[0] > 0 && ids[1] > ids[0]);

            let listed = career_list(&pool, session).await.unwrap();
            assert_eq!(listed.len(), 2);
            assert_eq!(listed[0].title, "Software engineer");
            assert_eq!(listed[0].saved, 0);
            assert_eq!(listed[0].overall, Some(88.0));
            assert_eq!(listed[1].overall, Some(71.5));
            assert!(career_saved(&pool).await.unwrap().is_empty());

            career_set_saved(&pool, ids[0], true).await.unwrap();
            let saved = career_saved(&pool).await.unwrap();
            assert_eq!(saved.len(), 1);
            assert_eq!(saved[0].id, ids[0]);

            career_set_reaction(&pool, ids[0], Some("not_for_me"), Some("too much maths"))
                .await
                .unwrap();
            let listed = career_list(&pool, session).await.unwrap();
            assert_eq!(listed[0].reaction.as_deref(), Some("not_for_me"));
            assert_eq!(listed[0].reaction_why.as_deref(), Some("too much maths"));
            career_set_reaction(&pool, ids[0], None, None)
                .await
                .unwrap();
            let listed = career_list(&pool, session).await.unwrap();
            assert_eq!(listed[0].reaction, None);
            assert_eq!(listed[0].reaction_why, None);

            session_set_status(&pool, session, "closed").await.unwrap();
            assert_eq!(active_session(&pool).await.unwrap(), None);
        });
    }

    #[test]
    fn export_import_and_delete_all() {
        block_on(async {
            let pool = db().await;
            setting_set(&pool, "model", "claude").await.unwrap();
            let session = session_create(&pool, "openrouter", None, "2026-11-01T00:00:00.000Z")
                .await
                .unwrap();
            message_add(&pool, session, "user", "Hello", "2026-11-01T00:00:01.000Z")
                .await
                .unwrap();
            let ids = career_add(
                &pool,
                session,
                &[CareerInput {
                    title: "Engineer".into(),
                    summary: "s".into(),
                    why_you: "w".into(),
                    degree_keywords_json: "[]".into(),
                    fit_breakdown_json: "{}".into(),
                    kind: "fit".into(),
                    next_steps_json: "[]".into(),
                    field_of_study: "CS".into(),
                    overall: 80.0,
                    facts_json: None,
                    batch: 1,
                }],
            )
            .await
            .unwrap();
            career_set_saved(&pool, ids[0], true).await.unwrap();
            page_cache_put(
                &pool,
                &PageInput {
                    url: "https://a.example".into(),
                    title: None,
                    text: "t".into(),
                    html: None,
                    fetched_at: "2026-11-01T00:00:00.000Z".into(),
                },
            )
            .await
            .unwrap();
            programme_detail_put(
                &pool,
                &ProgrammeDetailInput {
                    row_key: "bachelorsportal:42".into(),
                    key: "k".into(),
                    detail_json: "{}".into(),
                    fingerprints_json: "[]".into(),
                    checked_at: "2026-11-01T00:00:00.000Z".into(),
                },
            )
            .await
            .unwrap();

            let export = export_all(&pool, "2026-12-01T00:00:00.000Z")
                .await
                .unwrap();
            assert_eq!(export["version"], json!(1));
            assert_eq!(export["exportedAt"], json!("2026-12-01T00:00:00.000Z"));
            let tables = export["tables"].as_object().expect("tables");
            assert_eq!(tables["settings"].as_array().unwrap().len(), 1);
            assert_eq!(tables["counselor_message"].as_array().unwrap().len(), 1);
            assert_eq!(tables["career_path"].as_array().unwrap().len(), 1);
            // Cache tables never travel with an export.
            assert!(!tables.contains_key("page_cache"));
            assert!(!tables.contains_key("source_cache"));

            source_cache_put(
                &pool,
                &SourceInput {
                    key: "bachelorsportal:x".into(),
                    source: "bachelorsportal".into(),
                    query_hash: "x".into(),
                    rows_json: "[]".into(),
                    total: 0,
                    fetched_at: "2026-11-01T00:00:00.000Z".into(),
                },
            )
            .await
            .unwrap();

            delete_all(&pool).await.unwrap();
            assert_eq!(setting_get(&pool, "model").await.unwrap(), None);
            assert!(messages(&pool, session).await.unwrap().is_empty());
            assert!(career_list(&pool, session).await.unwrap().is_empty());
            assert!(programme_detail_get(&pool, "bachelorsportal:42").await.unwrap().is_none());
            assert!(
                source_cache_get(&pool, "bachelorsportal:x")
                    .await
                    .unwrap()
                    .is_none()
            );

            import_all(&pool, &export).await.unwrap();
            assert_eq!(
                setting_get(&pool, "model").await.unwrap().as_deref(),
                Some("claude")
            );
            let stored = messages(&pool, session).await.unwrap();
            assert_eq!(stored.len(), 1);
            assert_eq!(stored[0].content, "Hello");
            let careers = career_list(&pool, session).await.unwrap();
            assert_eq!(careers.len(), 1);
            assert_eq!(careers[0].title, "Engineer");
            assert_eq!(careers[0].saved, 1);
            assert_eq!(careers[0].overall, Some(80.0));
            // The import wrote the profile too, with its column list intact.
            assert!(profile_load(&pool).await.unwrap().row.is_none());
        });
    }

    #[test]
    fn import_rejects_unknown_tables_and_columns_without_writing() {
        block_on(async {
            let pool = db().await;
            setting_set(&pool, "model", "claude").await.unwrap();

            let unknown_table = json!({"version": 1, "tables": {"nope": []}});
            let error = import_all(&pool, &unknown_table).await.unwrap_err();
            assert_eq!(error, "Unknown table nope in export.");

            let unknown_column = json!({"version": 1, "tables": {"settings": [{"key": "a", "value": "b", "extra": 1}]}});
            let error = import_all(&pool, &unknown_column).await.unwrap_err();
            assert_eq!(error, "Unknown column extra in table settings.");

            let bad_version = json!({"version": 2, "tables": {}});
            assert_eq!(
                import_all(&pool, &bad_version).await.unwrap_err(),
                "Unsupported export version."
            );
            assert_eq!(
                import_all(&pool, &json!({"version": 1})).await.unwrap_err(),
                "No tables in export."
            );
            assert_eq!(
                import_all(&pool, &json!({"version": 1, "tables": {"settings": {}}}))
                    .await
                    .unwrap_err(),
                "Table settings is not a row list."
            );

            // Nothing above touched the stored row.
            assert_eq!(
                setting_get(&pool, "model").await.unwrap().as_deref(),
                Some("claude")
            );
        });
    }
}
