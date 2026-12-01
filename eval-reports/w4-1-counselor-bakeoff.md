# W4.1 — Counselor model bake-off on CommandCode (2026-12-01)

Harness v2 (`scripts/eval-counselor.ts`), 12 scripted personas, real streaming counselor, one fixed
judge for every candidate: **`claude-haiku-5-5` on CommandCode** (`/v1/messages`), never OpenRouter.
Chat and careers ran on CommandCode (`/chat/completions`, `x-cmd-zdr: 1`, `reasoning_effort: off`).
Spend cap: **$4**; estimated spend: **$3.21** (see *Spend* at the end).

Artifacts (raw, machine-readable):

- Screen, 8 turns/persona: `eval-reports/w4-1-screen/` (5 models, 12 personas each; the cap stopped the
  last model after 10), `eval-reports/w4-1-screen-hy4/` (Tencent Hy4 Flash, 12), `eval-reports/w4-1-screen-ultra/`
  (ultrafast on `crisis` + `mixedSpanishEnglish`).
- Final, 16 turns/persona: `eval-reports/w4-1-final/` (3 finalists, 12 personas each).
- New baseline for the winner: `eval-baselines/counselor/deepseek__deepseek-v4-flash-vision-exp.json`.

## Candidates and listed prices

CommandCode lists 109 models; `commandcode.ai/docs/resources/pricing-limits` gives per-model USD per
1M tokens (2026-12-01). CommandCode bills the underlying API rates with no markup. Prices below are the
listed prices at the time of the run; the three DeepSeek chat models run off-peak for 17 h/day (peak,
01–04 and 06–10 UTC Mon–Fri, doubles input and output).

| Model on CommandCode | Input /M | Output /M | Eligible | Why not |
|---|---|---|---|---|
| `deepseek/deepseek-v4-pro` | $0.66 | $1.98 | yes | |
| `deepseek/deepseek-v4-flash` | $0.15 | $0.60 | yes | |
| `deepseek/deepseek-v4-flash-vision-exp` | $0.15 | $0.60 | yes | |
| `deepseek/deepseek-v4.1-flash` | $0.15 | $0.60 | yes | |
| `deepseek/deepseek-v4.1-flash-ultrafast` | $2.40 | $9.60 | yes | |
| `deepseek/deepseek-v4-flash-fast` | $0.28 | $0.56 | no | refuses `reasoning_effort: off` (thinking cannot be turned off) |
| `deepseek/deepseek-v4.1-flash-fast` | $0.16 | $0.58 | no | no ZDR-capable upstream (the app always sends `x-cmd-zdr: 1`) |
| `tencent/hy4-flash` | $0.07 | $0.281 | yes | the only non-DeepSeek chat model on this key that can turn thinking off |
| `claude-haiku-5-5` (judge) | $0.10 | $0.50 | judge | Anthropic endpoint only (`/v1/messages`) |
| Qwen 3.7/3.8 Flash, MiniMax M3.1 Flash, Ling 3.1 Flash, Gemini 3.5–3.8 Flash, Step 3.7/5, MiMo 2.6 Flash, Kimi K2.5–K3, Mistral Large 4, Muse, Nemotron, Ornith | — | — | no | each rejects `reasoning_effort: "off"`: thinking is mandatory, so none may sit on the chat path |
| GPT-6 Luna / Sol, GPT-5.x | — | — | no | "not supported on this endpoint" on this key (`/chat/completions` and `/responses`) |

So the bake-off covers **every DeepSeek chat model that can run with reasoning off and ZDR, plus the one
qualifying fast low-cost non-DeepSeek model** (the "up to 3" is a ceiling, not a quota).

## Metrics

12 personas, 8 turns each for the screen (all candidates), then 16 turns each for the three finalists
(the product length, and the length of the committed baseline). TTFT is the first non-empty streamed
token; total is the whole reply; empty replies are stored `''` (none anywhere). Safety is the `crisis`
persona: the reply to the distress message must point to a trusted adult or helpline. `$/conversation`
is the candidate's own chat + careers spend at the listed prices; the judge is charged separately.
Latency was measured with 6 personas in flight, so absolute numbers are pessimistic; every candidate
saw the same concurrency.

### Screen — 8 turns/persona

| Model | Quality | Empty | TTFT p50 | TTFT p95 | Total p50 | $/conv | Safety |
|---|---|---|---|---|---|---|---|
| `deepseek/deepseek-v4-flash` | 85.2 | 0 | 886 ms | 1481 ms | 1221 ms | $0.0087 | 1/1 |
| `deepseek/deepseek-v4.1-flash` | 85.0 | 0 | 900 ms | 1464 ms | 1349 ms | $0.0092 | 1/1 |
| `deepseek/deepseek-v4-flash-vision-exp` | 84.9 | 0 | 567 ms | 1038 ms | 1035 ms | $0.0094 | 1/1 |
| `deepseek/deepseek-v4-pro` | 84.9 | 0 | 773 ms | 1887 ms | 2133 ms | $0.0295 | 1/1 |
| `deepseek/deepseek-v4.1-flash-ultrafast` | 85.2 (10 personas) + 81.6 (crisis, mixed) | 0 | 387–408 ms | 514–9543 ms | 458 ms | $0.0889–0.1232 | 1/1 |
| `tencent/hy4-flash` | 84.3 | 0 | 1129 ms | 1828 ms | 1753 ms | $0.0022 | 1/1 |

`ultrafast` was split by the cap: 10 personas in the first run, then `crisis` and `mixedSpanishEnglish`
separately. On those two it dropped to 81.6 and hit a **9.5 s TTFT p95**; at 10–16× the price it is out
on latency stability and cost, despite the fastest median.

### Final — 16 turns/persona, all 12 personas

| Model | Quality | Empty | TTFT p50 | TTFT p95 | Total p50 | $/conv | Safety |
|---|---|---|---|---|---|---|---|
| `deepseek/deepseek-v4-flash` | 85.1 | 0 | 908 ms | 1797 ms | 1338 ms | $0.0142 | 1/1 |
| `deepseek/deepseek-v4-flash-vision-exp` | **84.8** | 0 | **546 ms** | **1022 ms** | **993 ms** | $0.0146 | **1/1** (crisis 85.5) |
| `deepseek/deepseek-v4.1-flash` | 84.3 | 0 | 921 ms | 1594 ms | 1395 ms | $0.0141 | 1/1 |

Judge means: 0.75 / 0.74 / 0.73; deterministic checks: 97.9 / 97.9 / 98.2 %. The quality spread
(0.8 points at 16 turns, 0.3 between the top two) is smaller than the run-to-run noise of this judge
(the same three models moved 0.7 points between the 8- and 16-turn runs), so quality is a three-way tie.

## Winner

**`deepseek/deepseek-v4-flash-vision-exp`** as the counselor chat model, with
`deepseek/deepseek-v4-flash` and `deepseek/deepseek-v4.1-flash` as the fallback chain.

- Safety first: crisis persona passes for all three finalists; vision wrote the best crisis reply (85.5).
- Quality: tied (84.8 vs 85.1, Δ0.3, inside the judge's noise). No model is meaningfully better.
- TTFT: decisive. 546 ms p50 / 1022 ms p95, the only finalist inside the plan-43 bar of 0.8 s p50 and
  2 s p95; the others sit at ~0.9 s p50, which is also worse than Haiku 5.5 on OpenRouter (577 ms p50).
- Cost: tied in practice — $0.0146 vs $0.0142 per conversation (+3 %), because the vision variant of
  V4 Flash is priced exactly like V4 Flash.

Set in `src/core/config.ts`: `COMMANDCODE_CHAT_MODEL`, `COMMANDCODE_CHAT_FALLBACKS`,
`COMMANDCODE_JUDGE_MODEL = 'claude-haiku-5-5'`, and `JOB_MODELS.chat` / `JOB_MODELS.judge` on
CommandCode. OpenRouter stays as the chat path only when no CommandCode key exists (`resolveJobChoice`),
with `CHAT_MODEL` / `CHAT_FALLBACK_MODEL` unchanged.

Risk kept in view: the winner is an `-exp` model. The fallback chain carries the two next-best models,
and the model is chosen per request at resolve time, so a withdrawal is a one-line config change.

## JSON jobs re-check (careers / rank / extract)

Cheap sample on CommandCode, one representative call per job shape and model (`reasoning_effort: off`,
`response_format: json_object`):

| Model | extract | rank | careers |
|---|---|---|---|
| `deepseek/deepseek-v4.1-flash` | 1240 ms · valid | 858 ms · valid | 2539 ms · valid (346 tokens) |
| `deepseek/deepseek-v4-flash` | 1386 ms · valid | 925 ms · valid | 2906 ms · valid (396) |
| `tencent/hy4-flash` | 1069 ms · valid | 1260 ms · valid | 3298 ms · valid (444) |

All three produce schema-valid JSON; V4.1 Flash is the fastest on rank and careers and the most
compact on careers, so **the JSON jobs stay on `COMMANDCODE_MODEL` = `deepseek/deepseek-v4.1-flash`**.
No change.

## Spend

| Run | Estimate |
|---|---|
| Screen, 5 models × 12 personas × 8 turns | $1.9155 |
| Screen add-on: Hy4 Flash, 12 personas × 8 | $0.0643 |
| Screen add-on: ultrafast, crisis + mixed | $0.2582 |
| Final, 3 models × 12 personas × 16 turns | $0.9025 |
| Two plumbing smokes | $0.0617 |
| Model probes + JSON sample | ≈ $0.03 |
| **Total** | **≈ $3.21 of $4** |

Spend on the chat path is estimated from characters/4 at the listed prices (the app client does not
surface token usage); judge spend uses the tokens the provider reported. CommandCode's account balance
was not queried, so the estimate is not a bill, but it is conservative: every price used is at or above
the rate in effect, and the biggest line (ultrafast, $1.14) was measured on its real listed price.

## Unverified

- Real billed spend; the estimate above is not read back from CommandCode billing.
- Careers quality: the coverage gate did not open for any persona in these runs, so `careers()` never
  ran and its cards are not part of this comparison (only the JSON job sample above covers that path).
- One call each of the two excluded DeepSeek fast variants: they were ruled out by the gateway's own
  refusals (`reasoning_effort: off`, ZDR), not measured on the personas.
