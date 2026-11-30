# W2.B — Registry in SQLite behind Rust (P4)

Before: `src/core/app.ts` fetched `data/universities-*.json` and built
`RorStore`'s indexes on the UI thread on the first search (1.45–1.66 s freeze,
~75–91 MB heap in the plan; 2.04 s / 154 MB measured here in bun).

After: the app ships `data/registry.sqlite` and asks Rust for the handful of
index lookups the matcher needs. No JSON is fetched, parsed or indexed in the
webview, and Vite no longer emits the 11 MB of split JSON assets.

## What was built

| Piece | File |
| --- | --- |
| Build-time row/schema description (pure) | `src/core/grounding/registryBuild.ts` |
| Database writer + bun:sqlite port (tests, CLI, bench) | `src/core/adapters/bunRegistry.ts` |
| Build CLI (`--input`, `--out`); also called by `build-ror` | `scripts/build-registry-db.ts` |
| Read-only Rust access + six commands | `src-tauri/src/registry.rs` |
| `RegistryPort` (async) | `src/core/ports.ts` |
| Tauri port | `src/core/adapters/tauriRegistry.ts` |
| Matcher over the port (same rules, now async) | `src/core/grounding/rorStore.ts` |
| Bench / audit | `scripts/bench-registry.ts` |
| Generated data (committed) | `data/registry.sqlite` |

`data/universities.json` stays as the ROR build output and is the input of
`build-registry-db`; `bun run scripts/build-ror.ts` now writes the database at
the end of its run, so the two can never drift. The per-continent split files
and `universities.meta.json` are still written by `build-ror` (same
`splitByContinent`, same test) but nothing fetches them any more.

## The database

31,392 records (every record in `universities.json`, deduped by normalized ROR
id first-wins — the old `fromParts` rule; the JSON has no duplicates today).
Keys are the ones `RorStore` used to build in memory, computed once at build
time, so a lookup is one indexed SELECT and nothing is normalized per query:

- `institution` — `ror_id` (unique), name, aliases/acronyms/domains (JSON
  arrays, byte-identical to the input), country code/name, continent, city,
  lat/lng, website. `id` is the JSON record order, so `ORDER BY id` preserves
  the insertion order the in-memory lists had.
- `name_key(key, inst, kind_norm, kind_full)` — 129,979 rows. `key` is
  `normalizedName()` for names/aliases and `normalizeText()` for acronyms
  (`kind_norm`, 84,555 rows) and `normalizeText()` for the full-name step
  (`kind_full`, 87,553 rows). One row carries both when the two keys coincide
  (acronyms, short names) but each keeps its own reason, because a record can
  reach one key through its name and through its acronym.
- `token_key(token, inst)` — 177,920 rows, `nameTokens()` of name + aliases +
  acronyms; the fuzzy candidate pool.
- `domain_key(candidate, inst)` — 51,092 rows, the registrable candidate of each
  domain and of the website host. The matcher queries both the host and its
  registrable form, so indexing only the registrable form returns the same set
  at half the rows (checked for all 45,184 hosts in the data).
- `institution_fts` — FTS5 (external content over `institution`, unicode61 +
  remove_diacritics 2) on name/aliases/acronyms, for name search
  (`MATCH 'barcelona'` 0.6 ms warm over 15 rows, `münchen` matches 20 rows,
  i.e. diacritics fold). No runtime command uses it yet; it is the index the
  suggestion work will read.
- `institution_country` index on `country_code` for the country fallback.

### Size

| | bytes |
| --- | --- |
| `data/universities.json` (input) | 10.66 MB |
| `data/registry.sqlite` | **19.41 MB** (182 % of the JSON) |

`dbstat` breakdown: `institution` 7.21 MB, `name_key` 4.85 MB, `token_key`
2.88 MB, `institution_fts` 2.24 MB, `sqlite_autoindex_institution_1` (the unique
`ror_id`) 1.01 MB, `domain_key` 0.90 MB, `institution_country` 0.30 MB.

The ≤ JSON target was **not** met, and the remaining gap is the point of the
file: the JSON carries no index, while the matcher needs three postings lists
(exact key, full key, token) plus a name index — the same structures the old
code built at startup, which is what cost 1.97 s and ~154 MB. Dropping any of
them would change matching semantics; the earlier merge of the name/full-key
tables and the registrable-only domain index already took the file from 22.2 MB
to 19.4 MB. What the app ships net: −11.17 MB of split JSON assets (no
`universities-*.json` in `dist/assets`) + 19.41 MB of database = +8.2 MB, in
exchange for moving ~2 s of blocking work and ~154 MB of heap out of the
webview.

## Matching semantics — unchanged

The rules in `rorStore.ts` are untouched (order: domain → full name → name →
fuzzy; `chooseEntry` country filtering and ambiguity; `domainScore` and
`pickDomainRecord`; `nameSimilarity` threshold and margin). Only the index
lookups moved: they are awaited from the port instead of read from `Map`s.
Pools now come back as `RegistryCandidate` (no city/geo/continent); the winning
record is hydrated with one `byRorId` (0.04 ms).

Evidence:

- Parity harness against the previous implementation (`git show HEAD:` version
  of `rorStore.ts`, loaded over the same 31,392 records) over **37,580
  comparisons**: 600 records × {name, name+country, lowercase name, alias+country,
  acronym, domain URL} plus all 31,392 `byRorId` results compared field by field
  (name, city, lat, website, country, continent, aliases, acronyms, domains),
  plus 3,126 adversarial cases (name of one record with the country of another,
  truncated names, one-letter mangled names, shared domains behind a subdomain,
  aliases as queries). **0 mismatches** on
  record/reason/score.
- It also caught one real subtlety while building: merging the normalized and
  full key rows with a single `kind` column is wrong (the same record can reach
  the same key through its name and its acronym, with different reasons), which
  is why `name_key` keeps `kind_norm` and `kind_full` separately.
- The existing registry tests are the spec and pass with the sqlite port:
  `rorMatcher.test.ts` (28 name cases + domain cases), `rorStore.test.ts`
  (split-load dedupe, written-file round trip), and the finder tests
  (`verify`, `pipeline`, `opencodeSearch`, `detail*`) unchanged in meaning —
  only `await` and the port-backed construction.

## Measurements (browser-free, `bun run scripts/bench-registry.ts`)

bun 1.4.5, this machine, warm page cache, 200 representative candidates
(real names + country, aliases, domain URLs, acronyms, near-miss names):

| | before (JSON + in-memory index) | after |
| --- | --- | --- |
| work before the first result | `JSON.parse` 71–92 ms + index build 1,972–2,095 ms = **2.04–2.19 s** | **2.1–2.8 ms** (open + first `match`) |
| heap retained after load | 154 MB (pre-change, same 31,392 records) | nothing retained; heap returns to its pre-query level (`Bun.gc`; growth over 200 matches is garbage, not a registry) |

Query latency over the port calls `match` issues for those 200 candidates
(377 queries, bun:sqlite; one representative run, run-to-run spread ~10 %):

| query | p50 | p95 | max |
| --- | --- | --- | --- |
| all port queries | 0.057 ms | **1.21 ms** | 10.4 ms |
| `byRorId` | 0.043 | 0.098 | 0.25 |
| `nameEntries` | 0.032 | 0.082 | 0.19 |
| `fullNameEntries` | 0.059 | 0.178 | 0.58 |
| `domainRecords` | 0.117 | 2.85 | 5.71 |
| `tokenRecords` | 0.251 | 9.25 | 10.4 |

Fat tail, measured separately (all of it is the *pool size*, the same work the
in-memory store did):

- `countryRecords` (fuzzy fallback when no name token exists anywhere):
  US 4,443 rows 11.7 ms, CN 3,254 rows 11.9 ms, IN 2,348 rows 7.6 ms.
- `tokenRecords` for a token shared by thousands of names: `technology` 2,136
  rows 6.7 ms, `state` 1,776 rows 5.9 ms, `national` 1,146 rows 5.3 ms.
- End-to-end `match` p50 0.14 ms, p95 42.8 ms — the tail is
  `nameSimilarity` over those pools (typo candidates), not the registry: the
  previous in-memory implementation measured **p95 167.9 ms** on the same typo
  queries, so the database is not a regression there, and the fuzzy fallback is
  only reached by names that miss both exact lookups.

Rust side (`cargo test registry:: -- --nocapture`, same machine):
**open + first query 6.09 ms** over all 31,392 records, well inside the 50 ms
budget. `cargo check` passes;
`rusqlite 0.32` reuses the `libsqlite3-sys 0.30.1` that `tauri-plugin-sql`
already links, so the binary still contains one SQLite.

## Runtime wiring

- `src-tauri/src/registry.rs`: one `RegistryState` (a `Mutex<Option<Connection>>`)
  opened lazily on the first query with `SQLITE_OPEN_READ_ONLY`,
  `mmap_size=256 MB`, `cache_size=-32 MB`, `query_only=ON`. Commands are
  `async fn` (off the main thread) and use `prepare_cached`. The path is the
  bundled `registry.sqlite` resource, falling back to `<repo>/data/registry.sqlite`
  so `tauri dev` and `cargo test` work from a checkout.
- Six commands, exactly the operations the code uses:
  `registry_size`, `registry_by_ror_id`, `registry_name_entries(key, full)`,
  `registry_domain_records(candidates)`, `registry_token_records(tokens)`,
  `registry_country_records(code)`. No ACL entries are needed (app commands,
  not plugin commands).
- `src-tauri/tauri.conf.json` bundles the database as the `registry.sqlite`
  resource.
- `src/core/app.ts` no longer imports `universities.meta.json` nor globs the
  split files: `initialize()` creates the SQL handle and a
  `RorStore(new TauriRegistryStore())`, which does no I/O until the first query.
- `scripts/search.ts` opens `data/registry.sqlite` through bun:sqlite
  (`Loaded 31392 universities from data/registry.sqlite`).

## Checks

- `bun test` — 494 pass, 0 fail.
- `bun run typecheck` — clean.
- `bun run build` — clean; `dist/assets` contains no `universities-*.json`.
- `cargo check` — clean.
- `bun run search "Law" FR` — loads the registry, then stops at the expected
  missing-AI-key error.
- `bun run scripts/bench-registry.ts` — the numbers above.

## Not verified

- Latency through the Tauri IPC boundary in a running window: the ticket asks
  for browser-free measurement, so the adapter is type-checked and the Rust
  command is exercised by `cargo test`; the per-query IPC overhead (one JSON
  round trip per lookup, ~6 per `match`) was not measured in the app. Payloads
  are small (full rows only for `byRorId`/name hits; pool queries return the
  lean candidate fields).
- The bundled resource path in a real installed bundle (no `tauri build`
  artifact here); the dev/repo fallback is exercised by `cargo test`.
