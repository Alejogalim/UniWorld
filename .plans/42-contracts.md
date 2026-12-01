# 42 — Contracts (W0.1)

All shared types live in `src/core/contracts.ts`. Only the planner edits it. Added 2026-11-30, all additive (nothing existing changed behaviour; `bun run typecheck` and `tsc` pass).

| Section | Types | Wired in | Replaces |
|---|---|---|---|
| Profile additions | `nationalities`, `residenceYears`, `diploma` (`Diploma`, `DiplomaKind`), `languageTests` (`LanguageTest`), `intakeYear`, `priorDegree`, `budget`, `counselorFacts`, `weights`, `ProfileField` | W2.D (rules), W2.C (counselor) | `citizenship` → `nationalities` (W2.D migrates) |
| Counselor v2 | `CounselorArea`, `CounselorFacts`, `CareerFacts`, `CareerIdea`, `CareerReaction` | W2.C | `CounselorNotes`, `CounselorNoteArea`, `CareerPath`, `updateNotes` |
| AI jobs | `AiJob`, `ModelChoice` | W1.C | single `settings.model` |
| Checked facts | `FactStatus`, `SourceKind`, `Money`, `FactSource`, `CheckedFact<T>` | W3.B | `Fact<T>` |
| Sources | `SourceId`, `ProgrammeRow`, `ProgrammeQuery`, `FetchResult`, `FetchPort`, `SourceAdapter` | W1.B, W2.B, W3.A | AI-first candidate generation |
| Country rules | `FeeStatus`, `RecognitionClass`, `RuleCitation`, `RuleVerdict<T>`, `RouteDeadline`, `CountryRulesResult` | W2.D | — |
| Detail v2 | `ProgrammeDetail`, `Verdict`, `PersonalVerdict`, `DetailEvent` | W3.B | `UniDetail`, `finder.detail` |
| API options | `counselor.send(…, opts?: { signal })`, `finder.programme(…, opts?: { refresh, signal })` | W1.C (send), W0.3 (detail) | — |

Status 2026-12-01: everything above exists at HEAD and is wired (W1–W3 merged); the new API methods landed as `finder.search(input, onEvent, { refresh, signal })` and `finder.programme(row, onEvent, { refresh, signal })`, and the old detail/search methods are gone. No stale items in this file.

## Decisions

- `Money.currency` is stored as published (BP shows geo-localized currencies); conversion, if ever shown, is labelled as an estimate.
- `ProgrammeRow` data is always "Data from <source>", never `verified`; only official pages produce `verified`.
- `CheckedFact.quote` must be an excerpt of fetched page text, never model output.
- `ProgrammeDetail` is diploma-neutral and shared across students; personal output is only `PersonalVerdict` + `CountryRulesResult`, computed on device.
- New API methods (`finder.detailV2`, `finder.searchV2` or replacements) are added by the planner when W3 starts, with the old ones removed in the same wave. — Done (W3): they landed as `finder.search` and `finder.programme`; the old methods are gone.

## Change process

Builder needs a change → reports it with the reason → planner edits `contracts.ts`, updates this table, and tells every affected task.
