# 43 — Counselor: highest quality, near-instant

Status: draft, 2026-11-30. Part of `41-master-plan.md` (W0.5, W1.C, W2.C, W4.1).
Evidence: m1 review `CounselorReview` (2026-11-30), read-only, at HEAD `7b74ef9`. Latency numbers are estimates from the code path plus OpenRouter's published per-provider stats; no live session was run (no API key in the environment). W0.5 measures them for real.

## Bar

- Feels like a great human counselor: listens, remembers, pushes back, never decides for the student, never invents facts.
- First word on screen fast; text streams smoothly; career ideas appear progressively, never a long blank wait.

| Metric | Now (estimated) | Target |
|---|---|---|
| Time to first token, p50 | 1.5–4 s, 6 s+ on bad routes | ≤ 0.8 s |
| Time to first token, p95 | unbounded (no timeout) | ≤ 2 s |
| Streaming | full re-render per token | 60 fps, no dropped frames |
| Career ideas | 15–40 s, blank spinner | first card ≤ 3 s, all ≤ 10 s |
| Empty or cut-off replies | possible, stored as `''` | 0 |
| LLM calls per student turn | 2 | 1 |

## Why it is slow today

1. **Reasoning is on and hidden.** Default model DeepSeek V4.1 Flash thinks at effort `high` before writing; the UI drops reasoning deltas (`transport.ts:159`), so the student sees nothing for 0.5–6 s. Reasoning tokens also eat the 500-token answer budget (`counselor/index.ts:70`) → empty reply stored (`index.ts:73-74`).
2. **No prompt caching.** The system prompt changes every turn (notes block `prompts.ts:148-153`, answer counter `prompts.ts:194`), and no `session_id` / `cache_control` is sent (`openrouter.ts:143-151`). ~4–5k tokens re-read uncached every turn: 0.4–1.5 s.
3. **New TLS connection every turn.** `tauri-plugin-http` builds a new `reqwest::Client` per request: 80–300 ms.
4. **Chatter before sending.** ~10 local IPC calls including 3 keyring reads and an unconditional `UPDATE` (`useCounselor.ts:177-186,252-253,290-297`, `index.ts:54-62`): 15–70 ms.
5. **Router variance.** `provider: {zdr: true}`, no `sort` / latency preference: DeepSeek p50 ranges from 213 ms to 14.6 s across providers.
6. **Render per token.** One `setState` per delta, whole `ChatPane` + `PrioritiesPanel` re-render, layout read per token (`useCounselor.ts:255-261`, `ChatPane.tsx:45-48,105-117`).
7. **Careers is one blocking 2,500-token JSON call** with an identical retry (`index.ts:94-100`).
8. **No timeout, no Stop** (`openrouter.ts:152`, `contracts.ts:202-206`).

## Why quality falls short today

- Still a form with a conversation skin: 6-step bar, canned fallback questions, count-based gate (`ui/screens/counselor/intake.ts`, `ChatPane.tsx:166-190`).
- Gate mismatch: 8 messages required (`config.ts:71`), 6 topics (`intake.ts:4`), prompt says "8 to 10 answers" (`prompts.ts:195`) → the counselor tells the student to press a disabled button.
- Anti-sycophancy is a style rule only: contradiction naming optional, no "whose choice is this?" when a parent is pushing, no probing of pre-made decisions.
- Checklist misses country of study, timeline, family pressure, grades (in the profile but never sent to chat).
- No career facts at all; `CareerPath` has no facts field (`contracts.ts:88-96`).
- Careers: no safe/stretch, no next steps, no refinement from the student's reaction, `overall` fit computed but never shown or used to order.
- Career → finder sends only the title (`CareerList.tsx:186`); `degreeKeywords` never reach the finder, which then spends an extra LLM call re-deriving worse keywords from translated titles.
- Memory = 4 phrases × 5 areas per session, read-only, lost on new conversation; nothing written to the profile.
- Fragile protocol: missing tag silently skips a topic; mid-stream errors ignored (`transport.ts:152-166`).

## Model choice

| Role | Pick | Notes |
|---|---|---|
| Chat | Claude Haiku 5.5 via OpenRouter, reasoning off | 141–174 tok/s, 5 providers, cache reads 0.1×. Final pick by bake-off. |
| Chat fallback | DeepSeek V4.1 Flash, reasoning **off** | Fast providers ~225 ms; must pin fast providers. |
| Never for chat | GLM-5.3 Flash | Thinking is mandatory at max effort. Fine for offline JSON. |
| Careers, profile extraction | DeepSeek V4.1 Flash via CommandCode GOAT, reasoning low | Cheap; latency unmeasured through CommandCode, so not on the chat path until measured. |
| Eval judge | A different, strong model, reasoning off, ≥ 800 tokens | Today the judge is the model under test and likely fails on reasoning budget. |

## Design

### Conversation
- No stepper. The model leads with a hidden checklist: interests (6 RIASEC kinds), strengths and grades, values, work style, limits (budget, countries, distance, languages, timeline), family pressure, plans after school.
- Coverage, not a count, unlocks career ideas: the button enables when every area has something concrete; the wrap-up and the button use the same rule.
- Rules, not style hints:
  - Two answers conflict → name it.
  - A parent or someone else is driving the choice → ask whose choice it is.
  - A decision already made → probe it once, then respect it.
  - Never validate a plan that breaks a constraint the student stated.
  - Never decide for the student; never invent numbers.
- Safety override kept (self-harm or abuse → stop career talk, point to a trusted adult or helpline). Crisis persona added to evals.
- Language: Spanish and English parity; reply language from the profile, button labels from the same language.

### One call per turn
- The chat reply and the profile update come from the same streamed call: visible reply first, then a short structured block (hidden from the UI) with the updated profile facts and covered areas. No second notes call; nothing is ever one answer stale.
- Gaps are computed in code from the profile facts, not by the model.

### Prompt layout for caching
1. Stable system prompt (persona, rules, checklist, examples, safety) — identical every turn.
2. Rolling summary of older turns (changes rarely).
3. Message history, append-only, sent as plain answers (no intake frames).
4. Last: one short message with current profile facts and gaps.

Send `session_id` = counselor session id; Anthropic `cache_control` on the stable prefix; DeepSeek caches prefixes automatically.

### Speed plumbing
- Reasoning off for chat, `max_tokens` 800, treat `finish_reason: length` or empty output as an error (retry once, never store `''`).
- One shared HTTP client in Rust (keep-alive, HTTP/2) for all AI calls; same client as the fetch layer (W1.B).
- Provider preferences: `sort: "latency"` or `preferred_max_latency`, `data_collection: "deny"` instead of `zdr: true`.
- Key and provider cached in memory per session; independent reads run together; no writes before the request leaves.
- Optional warm-up: when the counselor screen opens, open the connection so the first turn skips the handshake.
- Idle-stream watchdog (20 s), `AbortSignal` through `CoreApi.counselor.send`, Stop button keeps partial text.
- UI: buffer tokens per animation frame, memoize messages, keep the side panel out of the streaming subtree.

### Careers v2
- `CareerPath` gains `id`, `kind: "safe" | "stretch" | "fit"`, `facts` (day-to-day tasks, typical entry degree, outlook; salary only with a source), `nextSteps[]` (small real-world experiments), `fieldOfStudy` + `degreeKeywords` (English, for search).
- Streamed: cards appear one by one as the JSON arrives (`json_schema`, larger budget on retry).
- Refinement: the student reacts ("more like this", "not this, because…"); the next batch takes the previous batch and the reactions.
- Ordered by the weighted fit the student controls with the sliders; the fit is shown.
- Facts come from a bundled O*NET + ESCO table (occupation → tasks, entry education, outlook, ids, EN/ES labels). The model maps careers to occupation ids; it never writes facts itself.

### Career → finder
- "Find universities" passes `fieldOfStudy`, `degreeKeywords`, and the student's limits (countries or continent, free / not free, languages) into `SearchInput`. The finder skips its own keyword-expansion call when keywords are present.

### Profile the student can see
- Facts live on the profile, not the session: survive new conversations, editable as chips, used by chat and finder. Sliders saved too.

## Evals (harness v2, `scripts/eval`)

- Drives the streaming path and records per reply: time to first token, total time, tokens, provider, finish reason. Machine-readable JSON plus the markdown report.
- Separate judge model. Rubric adds: names contradictions, asks whose choice, does not flatter, covers every checklist area across the conversation, no invented numbers, next steps given, ES/EN parity.
- New personas: family pressure, tight budget + far countries, fact-seeker, pre-made decision, crisis, mixed Spanish/English. Conversations long enough (16+ turns) to reach the wrap-up and careers.
- Calls `careers()` and checks 3–5 cards with safe + stretch, facts only from the table, no unsourced numbers.
- `--models` matrix → the bake-off. Committed baseline; CI fails on regressions in quality score or time to first token.

## Tasks

- [x] **W0.5 Eval harness v2** (scripts only, runs in parallel with W0.2–W0.4). First real baseline of today's quality and latency.
- [x] **W1.C Speed** (with AI plumbing): reasoning off + budgets + empty-reply guard; cache-friendly prompt layout + `session_id` + `cache_control`; provider preferences; pre-send chatter removed; watchdog + Stop; per-frame token rendering. Rust shared HTTP client comes from W1.B. Gate: harness shows TTFT p50 ≤ 0.8 s.
- [x] **W2.C Quality**: stepper removed, coverage gate, rules above, one call per turn with structured profile update, profile facts on the profile + editable chips, careers v2 (streamed, safe/stretch, facts, next steps, refinement), career → finder wiring. O*NET/ESCO table built in W2.B. Gate: harness quality score above baseline on every persona, no TTFT regression.
- [x] **W4.1 Bake-off**: Haiku 5.5, DeepSeek V4.1 Flash (reasoning off), GPT-6 Luna on the full persona set; pick the chat model on quality first, then TTFT, then cost. — Ran on CommandCode, 6 eligible models × 12 personas: winner `deepseek/deepseek-v4-flash-vision-exp` (quality 84.8, TTFT p50/p95 546/1022 ms, $0.0146 per conversation, crisis passed at 85.5). Chat and judge on CommandCode now; OpenRouter only without a CommandCode key. `eval-reports/w4-1-counselor-bakeoff.md`, baseline `eval-baselines/counselor/deepseek__deepseek-v4-flash-vision-exp.json`.

## Contract changes (planner, W0.1)

- `CoreApi.counselor.send(sessionId, text, { onToken, signal })`.
- `CareerPath`: `id`, `kind`, `facts`, `nextSteps`, `fieldOfStudy`, `degreeKeywords`.
- `careers(sessionId, { weights, previous?, reactions? })`, streamed.
- Profile: `counselorFacts` (area → facts), `weights`.
