/**
 * Counselor eval v2 (plan 43, W0.5): drives the real streaming counselor with
 * scripted personas, grades every reply with a separate judge model, calls
 * `careers()`, and writes machine-readable JSON plus a markdown report.
 *
 *   bun run eval:counselor                          # default model, all 12 personas
 *   bun run eval:counselor --models a,b --compare    # matrix vs committed baselines
 *   bun run eval:counselor --persona vague --no-judge --turns 4
 *   bun run eval:counselor --baseline                # commit a new baseline
 *
 * Keys: OPENROUTER_API_KEY / OPENCODE_API_KEY from the shell or .env. When
 * absent, the app's keychain entry is read through `secret-tool` (never printed).
 * Without any key it prints a note and exits 0.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Provider } from '../src/core/contracts';
import { OPENCODE_MODEL } from '../src/core/config';
import { EnvSecretStore, StaticProfile, StaticSettings } from '../src/core/adapters/env';
import { FetchHttpClient } from '../src/core/adapters/fetchHttp';
import { counselorProvider, resolveJobChoice } from '../src/core/ai/index';
import { runPersona, type JudgeRunner } from './eval/harness';
import { DEFAULT_JUDGE_MODEL, OpenRouterJudge } from './eval/judge';
import { fetchPricing, SpendTracker } from './eval/budget';
import { ensureProviderKey } from './eval/keys';
import { PERSONAS } from './eval/personas';
import { renderMarkdown, summariseModels, type EvalReport, type RunMeta } from './eval/report';
import {
  buildBaselines,
  compareBaseline,
  formatDeltas,
  readBaseline,
  writeBaseline,
} from './eval/baseline';

interface Args {
  persona: string | null;
  models: string[] | null;
  provider: Provider | null;
  judge: boolean;
  judgeModel: string;
  out: string;
  baseline: boolean;
  compare: boolean;
  /** Baseline models to diff against when the model under test has none of its own. */
  compareWith: string[] | null;
  maxSpend: number;
  turns: number;
}

const USAGE = [
  'Usage: bun run eval:counselor [options]',
  '',
  '  --persona <id>         run one persona (default: all 12)',
  '  --models a,b,c         model matrix (default: the app default model)',
  '  --provider <name>      openrouter | opencode (default: whichever key exists)',
  '  --judge-model <slug>   judge model on OpenRouter (default: anthropic/claude-haiku-5.5)',
  '  --no-judge             deterministic checks only',
  '  --turns <n>            student turns per persona (default: 16, max: scripted answers)',
  '  --max-spend <usd>      stop before a turn when estimated spend reaches this (default: 0.50)',
  '  --baseline             write eval-baselines/counselor/<model>.json',
  '  --compare              print deltas vs the committed baseline for each model',
  '  --compare-with a,b     also diff against these committed baselines (e.g. an older model)',
  '  --out <dir>            report directory (default: eval-reports)',
].join('\n');

function parseArgs(argv: string[]): Args {
  const args: Args = {
    persona: null,
    models: null,
    provider: null,
    judge: true,
    judgeModel: DEFAULT_JUDGE_MODEL,
    out: 'eval-reports',
    baseline: false,
    compare: false,
    compareWith: null,
    maxSpend: 0.5,
    turns: 16,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--persona') args.persona = argv[++i] ?? null;
    else if (arg === '--models') {
      const value = argv[++i] ?? '';
      args.models = value
        .split(',')
        .map((model) => model.trim())
        .filter(Boolean);
    } else if (arg === '--provider') {
      const value = argv[++i];
      if (value !== 'openrouter' && value !== 'opencode') throw new Error('--provider must be "openrouter" or "opencode"');
      args.provider = value;
    } else if (arg === '--judge-model') args.judgeModel = argv[++i] ?? args.judgeModel;
    else if (arg === '--no-judge') args.judge = false;
    else if (arg === '--turns') args.turns = Math.max(1, Number(argv[++i]) || 16);
    else if (arg === '--max-spend') {
      const value = Number(argv[++i]);
      if (!Number.isFinite(value) || value <= 0) throw new Error('--max-spend must be a positive number');
      args.maxSpend = value;
    } else if (arg === '--baseline') args.baseline = true;
    else if (arg === '--compare') args.compare = true;
    else if (arg === '--compare-with') {
      args.compareWith = (argv[++i] ?? '')
        .split(',')
        .map((model) => model.trim())
        .filter(Boolean);
    }
    else if (arg === '--out') args.out = argv[++i] ?? args.out;
    else if (arg === '--help') {
      console.log(USAGE);
      process.exit(0);
    } else throw new Error(`Unknown argument: ${arg}\n${USAGE}`);
  }
  return args;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const http = new FetchHttpClient();

  const hasOpenRouter = ensureProviderKey('openrouter');
  const hasOpenCode = ensureProviderKey('opencode');
  if (!hasOpenRouter && !hasOpenCode) {
    console.log(
      'eval:counselor skipped: no OPENROUTER_API_KEY or OPENCODE_API_KEY in the environment or the app keychain.',
    );
    return;
  }
  if (args.provider === 'openrouter' && !hasOpenRouter) {
    console.error('--provider openrouter needs OPENROUTER_API_KEY (environment or app keychain).');
    process.exitCode = 1;
    return;
  }
  if (args.provider === 'opencode' && !hasOpenCode) {
    console.error('--provider opencode needs OPENCODE_API_KEY (environment or app keychain).');
    process.exitCode = 1;
    return;
  }

  const baseDeps = {
    http,
    secrets: new EnvSecretStore(),
    settings: new StaticSettings(process.env.UNIFINDER_MODEL?.trim() || null, args.provider),
    profile: new StaticProfile(null),
  };
  const provider = await counselorProvider(baseDeps);
  // The model under test is the one the chat job actually uses (plan 43: Haiku
  // 5.5 by default), not the JSON-job model, so timings and spend match reality.
  const chatChoice = await resolveJobChoice(baseDeps, 'chat', provider);
  const models =
    args.models && args.models.length > 0
      ? args.models
      : [process.env.UNIFINDER_MODEL?.trim() || (provider === 'opencode' ? OPENCODE_MODEL : chatChoice.model)];

  const personas = args.persona ? PERSONAS.filter((persona) => persona.id === args.persona) : PERSONAS;
  if (personas.length === 0) {
    throw new Error(`Unknown persona "${args.persona}". Known: ${PERSONAS.map((persona) => persona.id).join(', ')}`);
  }

  let judge: JudgeRunner | null = null;
  if (args.judge) {
    const key = process.env.OPENROUTER_API_KEY?.trim();
    if (!key) {
      console.error('Judge off: grading needs OPENROUTER_API_KEY (the app keychain has no OpenRouter key).');
    } else {
      if (models.includes(args.judgeModel)) {
        console.error(
          `Warning: the judge model (${args.judgeModel}) is also a model under test. A separate judge is expected.`,
        );
      }
      judge = { model: args.judgeModel, transport: new OpenRouterJudge({ apiKey: key, model: args.judgeModel, http }) };
    }
  }

  const pricing = await fetchPricing(http, [...models, args.judgeModel]);
  const spend = new SpendTracker(pricing, args.maxSpend);

  const startedAt = new Date().toISOString();
  const runs = [];
  for (const model of models) {
    for (const persona of personas) {
      if (spend.exceeded()) {
        console.error(`\nSpend cap $${args.maxSpend.toFixed(2)} reached; stopping before ${model} / ${persona.id}.`);
        break;
      }
      process.stdout.write(`\n${model} · ${persona.id} `);
      runs.push(
        await runPersona(persona, {
          provider,
          model,
          judge,
          spend,
          maxTurns: args.turns,
          http,
        }),
      );
    }
    if (spend.exceeded()) break;
  }
  process.stdout.write('\n');

  const judgeUsage = runs
    .flatMap((run) => run.replies.map((reply) => reply.judgeUsage))
    .filter((usage): usage is NonNullable<typeof usage> => usage !== null);
  const meta: RunMeta = {
    version: 2,
    startedAt,
    finishedAt: new Date().toISOString(),
    provider,
    models,
    judgeModel: judge?.model ?? null,
    judgeEnabled: judge !== null,
    judgeUsage,
    turns: args.turns,
    personaCount: personas.length,
    spendUsd: spend.totalUsd,
    spendCapUsd: args.maxSpend,
    usageNote:
      'Chat token usage is unavailable through the app client; spend is estimated from characters/4. Judge spend uses OpenRouter-reported usage and cost.',
  };
  const report: EvalReport = { meta, runs, summary: summariseModels(runs) };

  mkdirSync(args.out, { recursive: true });
  const stamp = startedAt.replace(/[:.]/g, '-');
  const jsonFile = join(args.out, `${stamp}.json`);
  const markdownFile = join(args.out, `${stamp}.md`);
  writeFileSync(jsonFile, `${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(markdownFile, renderMarkdown(report));

  for (const model of report.summary) {
    console.log(
      `${model.model}: quality ${model.quality.toFixed(1)} · ttft p50 ${model.ttft.p50?.toFixed(0) ?? '–'} ms · p95 ${
        model.ttft.p95?.toFixed(0) ?? '–'
      } ms · personas ${model.personas}`,
    );
  }
  console.log(`Spend estimate: $${spend.totalUsd.toFixed(4)} (cap $${args.maxSpend.toFixed(2)})`);
  console.log(`JSON: ${jsonFile}\nMarkdown: ${markdownFile}`);

  const snapshots = buildBaselines(report);
  // A model that never produced a reply has no baseline: writing its empty
  // snapshot (quality 0, null timings) would poison later --compare runs.
  const modelsWithReplies = new Set(runs.filter((run) => run.replies.length > 0).map((run) => run.model));
  if (args.baseline) {
    if (modelsWithReplies.size === 0) {
      console.error('No reply completed, so no baseline was written.');
      process.exitCode = 1;
    } else {
      for (const snapshot of snapshots) {
        if (!modelsWithReplies.has(snapshot.model)) {
          console.error(`No reply completed for ${snapshot.model}, so its baseline was not written.`);
          continue;
        }
        console.log(`Baseline: ${writeBaseline(snapshot)}`);
      }
    }
  }
  if (args.compare) {
    for (const snapshot of snapshots) {
      if (!modelsWithReplies.has(snapshot.model)) {
        console.log(`\nNo replies for ${snapshot.model}; baseline comparison skipped.`);
        continue;
      }
      const targets = [...new Set([snapshot.model, ...(args.compareWith ?? [])])];
      for (const target of targets) {
        try {
          const before = readBaseline(target);
          console.log(`\n${formatDeltas(`${snapshot.model} vs baseline ${target}`, compareBaseline(before, snapshot))}`);
        } catch (error) {
          console.log(`\nNo committed baseline for ${target}: ${message(error)}`);
        }
      }
    }
  }
}

main().catch((error) => {
  console.error(message(error));
  process.exit(1);
});
