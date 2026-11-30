# UniWorld — rules for agents

Tauri v2 desktop app: Rust in `src-tauri/`, React + TypeScript in `src/`, Bun for scripts and tests.
Product spec: `PRODUCT.md`. Visual system: `DESIGN.md`. Current plan: `.plans/41-master-plan.md` (+ `43-counselor.md`, `44-programme-detail.md`, `42-contracts.md`).

## Roles

- **Planner** owns `src/core/contracts.ts`, the plans, and every AI prompt the product depends on; reviews and merges.
- **Builders** work in their own git worktree on their own branch and edit only the files their task lists. Need a file outside the list or a contract change? Stop and report; do not work around it.
- **Checkers** did not write the code; they compare the diff with the task spec and run the task's checks.

## Product rules

- The AI never invents universities, programmes, or numbers. Facts come from fetched pages, listing sources, or the cited rules table.
- Every fact shown is Verified (quote from fetched page text + link + date), Not published (official link), or Conflicting (all values with quotes). The official university page wins.
- Quotes are validated against fetched page text only, never against model output.
- Detail work runs only for programmes the student opens. Leaving a page cancels its work.
- Speed is a feature: every task has measurable targets (see the plans). UI work needs screenshots and frame-time numbers.

## Checks

- `bun test <files>` for the code you touched; `bun test` (whole suite, ~4 s) before reporting done.
- `bun run typecheck` (core) and `bun run build` (UI, `tsc && vite build`) when UI files change.
- `bun run check:i18n` when strings change: every key in `en`, `es`, `vi`.
- `cargo check --manifest-path src-tauri/Cargo.toml` when Rust changes.
- Run the app on Linux: `WEBKIT_DISABLE_DMABUF_RENDERER=1 bun run tauri dev`.

## Conventions

- No speculative abstractions, no unrelated refactors, no dead code left behind.
- Never print, log, or commit secrets. API keys live in the OS keychain (`secret_get`/`secret_set`).
- Network politeness: ≤ 1 request per 2 s per host for scraping; respect robots.txt; credit every source in the UI.
- Commit on your branch with a clear message; report what changed, check results with numbers, and open problems. If blocked, report precisely what you tried instead of looping.
