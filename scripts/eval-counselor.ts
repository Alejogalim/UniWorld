/**
 * Counselor eval v2 (plan 43, W0.5; bake-off W4.1): drives the real streaming
 * counselor with scripted personas, grades every reply with one fixed judge
 * model on CommandCode, calls `careers()`, and writes machine-readable JSON plus
 * a markdown report.
 *
 *   bun run eval:counselor                          # default model, all 12 personas
 *   bun run eval:counselor --models a,b --compare    # matrix vs committed baselines
 *   bun run eval:counselor --persona vague --no-judge --turns 4
 *   bun run eval:counselor --provider commandcode --concurrency 5
 *   bun run eval:counselor --baseline                # commit a new baseline
 *
 * Keys: OPENROUTER_API_KEY / OPENCODE_API_KEY / COMMANDCODE_API_KEY from the
 * shell or .env. When absent, the app's keychain entry is read through
 * `secret-tool` (never printed). Without any key it prints a note and exits 0.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Provider } from '../src/core/contracts';
import { COMMANDCODE_JUDGE_MODEL, OPENCODE_MODEL } from '../src/core/config';
import { StaticProfile } from '../src/core/adapters/env';
import { FetchHttpClient } from '../src/core/adapters/fetchHttp';
import { resolveJobChoice } from '../src/core/ai/index';
import { pinModel, runPersona, type JudgeRunner } from './eval/harness';
import { CommandCodeJudge, OpenRouterJudge } from './eval/judge';
import {
  COMMANDCODE_FALLBACK_PRICING,
  FALLBACK_PRICING,
  commandCodePricing,
  fetchPricing,
  SpendTracker,
  type Pricing,
} from './eval/budget';
import { ensureProviderKey, EvalSecrets } from './eval/keys';
import { PERSONAS } from './eval/personas';
import { renderMarkdown, summariseModels, type EvalReport, type PersonaRun, type RunMeta } from './eval/report';
import {
  buildBaselines,
  compareBaseline,
  formatDeltas,
  readBaseline,
  writeBaseline,
} from './eval/baseline';

interface Args {
  persona: string | null;
  personas: string[] | null;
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
  concurrency: number;
}

const PROVIDERS: readonly Provider[] = ['openrouter', 'opencode', 'commandcode'];

const USAGE = [
  'Usage: bun run eval:counselor [options]',
  '',
  '  --persona <id>         run one persona (default: all 12)',
  '  --personas a,b,c       run these personas',
  '  --models a,b,c         model matrix (default: the app chat model for the provider)',
  '  --provider <name>      openrouter | opencode | commandcode (default: commandcode when its key exists)',
  `  --judge-model <slug>   judge model on CommandCode (default: ${COMMANDCODE_JUDGE_MODEL})`,
  '  --no-judge             deterministic checks only',
  '  --turns <n>            student turns per persona (default: 16, max: scripted answers)',
  '  --concurrency <n>      personas in flight at once (default: 4)',
  '  --max-spend <usd>      stop starting work when estimated spend reaches this (default: 0.50)',
  '  --baseline             write eval-baselines/counselor/<model>.json',
  '  --compare              print deltas vs the committed baseline for each model',
  '  --compare-with a,b     also diff against these committed baselines (e.g. an older model)',
  '  --out <dir>            report directory (default: eval-reports)',
].join('\n');

function parseArgs(argv: string[]): Args {
  const args: Args = {
    persona: null,
    personas: null,
    models: null,
    provider: null,
    judge: true,
    judgeModel: COMMANDCODE_JUDGE_MODEL,
    out: 'eval-reports',
    baseline: false,
    compare: false,
    compareWith: null,
    maxSpend: 0.5,
    turns: 16,
    concurrency: 4,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--persona') args.persona = argv[++i] ?? null;
    else if (arg === '--personas') {
      args.personas = (argv[++i] ?? '')
        .split(',')
        .map((id) => id.trim())
        .filter(Boolean);
    } else if (arg === '--models') {
      const value = argv[++i] ?? '';
      args.models = value
        .split(',')
        .map((model) => model.trim())
        .filter(Boolean);
    } else if (arg === '--provider') {
      const value = argv[++i];
      if (!PROVIDERS.includes(value as Provider)) throw new Error('--provider must be "openrouter", "opencode" or "commandcode"');
      args.provider = value as Provider;
    } else if (arg === '--judge-model') args.judgeModel = argv[++i] ?? args.judgeModel;
    else if (arg === '--no-judge') args.judge = false;
    else if (arg === '--turns') args.turns = Math.max(1, Number(argv[++i]) || 16);
    else if (arg === '--concurrency') args.concurrency = Math.max(1, Number(argv[++i]) || 4);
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

  const available: Record<Provider, boolean> = {
    openrouter: ensureProviderKey('openrouter'),
    opencode: ensureProviderKey('opencode'),
    commandcode: ensureProviderKey('commandcode'),
  };
  if (!available.openrouter && !available.opencode && !available.commandcode) {
    console.log(
      'eval:counselor skipped: no OPENROUTER_API_KEY, OPENCODE_API_KEY or COMMANDCODE_API_KEY in the environment or the app keychain.',
    );
    return;
  }
  const provider: Provider =
    args.provider ??
    (available.commandcode ? 'commandcode' : available.openrouter ? 'openrouter' : 'opencode');
  if (!available[provider]) {
    console.error(
      `--provider ${provider} needs ${
        provider === 'commandcode'
          ? 'COMMANDCODE_API_KEY'
          : provider === 'opencode'
            ? 'OPENCODE_API_KEY'
            : 'OPENROUTER_API_KEY'
      } (environment or app keychain).`,
    );
    process.exitCode = 1;
    return;
  }

  const baseDeps = {
    http,
    secrets: new EvalSecrets(),
    settings: {
      getModel: async (forProvider: Provider = 'openrouter') =>
        forProvider === provider ? process.env.UNIFINDER_MODEL?.trim() || null : null,
      getDefaultProvider: async () => provider,
    },
    profile: new StaticProfile(null),
  };
  // The model under test is the one the chat job actually uses for this provider.
  const chatChoice = await resolveJobChoice(baseDeps, 'chat', provider);
  const models =
    args.models && args.models.length > 0
      ? args.models
      : [process.env.UNIFINDER_MODEL?.trim() || (provider === 'opencode' ? OPENCODE_MODEL : chatChoice.model)];

  const wanted = args.personas ?? (args.persona ? [args.persona] : null);
  const personas = wanted ? PERSONAS.filter((persona) => wanted.includes(persona.id)) : PERSONAS;
  if (personas.length === 0) {
    throw new Error(`Unknown persona "${wanted?.join(',')}". Known: ${PERSONAS.map((persona) => persona.id).join(', ')}`);
  }

  let judge: JudgeRunner | null = null;
  if (args.judge) {
    const commandCodeKey = process.env.COMMANDCODE_API_KEY?.trim();
    const openRouterKey = process.env.OPENROUTER_API_KEY?.trim();
    if (models.includes(args.judgeModel)) {
      console.error(
        `Warning: the judge model (${args.judgeModel}) is also a model under test. A separate judge is expected.`,
      );
    }
    if (commandCodeKey) {
      // Plan W4.1: every candidate is graded on CommandCode by the same judge.
      judge = {
        model: args.judgeModel,
        transport: new CommandCodeJudge({ apiKey: commandCodeKey, model: args.judgeModel, http }),
      };
    } else if (openRouterKey) {
      console.error('Warning: no CommandCode key, so the judge runs on OpenRouter.');
      judge = {
        model: args.judgeModel,
        transport: new OpenRouterJudge({ apiKey: openRouterKey, model: args.judgeModel, http }),
      };
    } else {
      console.error('Judge off: grading needs a CommandCode or OpenRouter key.');
    }
  }

  const pricing: Record<string, Pricing> =
    provider === 'commandcode'
      ? commandCodePricing([...models, args.judgeModel])
      : { ...(await fetchPricing(http, models)), ...commandCodePricing([args.judgeModel]) };
  const spend = new SpendTracker(
    pricing,
    args.maxSpend,
    provider === 'commandcode' ? COMMANDCODE_FALLBACK_PRICING : FALLBACK_PRICING,
  );

  // One task per (model, persona); a small pool keeps the run wall-clock short
  // without hammering the gateway.
  const startedAt = new Date().toISOString();
  const queue = models.flatMap((model) => personas.map((persona) => ({ model, persona })));
  const runs: PersonaRun[] = [];
  const worker = async (): Promise<void> => {
    for (;;) {
      if (spend.exceeded()) return;
      const task = queue.shift();
      if (!task) return;
      process.stdout.write(`\n${task.model} · ${task.persona.id} `);
      runs.push(
        await runPersona(task.persona, {
          provider,
          model: task.model,
          judge,
          spend,
          maxTurns: args.turns,
          http: pinModel(http, task.model),
        }),
      );
    }
  };
  await Promise.all(Array.from({ length: Math.min(args.concurrency, queue.length) }, worker));
  process.stdout.write('\n');

  // Report in matrix order, not completion order.
  const order = (model: string, personaId: string) =>
    models.indexOf(model) * PERSONAS.length + PERSONAS.findIndex((persona) => persona.id === personaId);
  runs.sort((a, b) => order(a.model, a.personaId) - order(b.model, b.personaId));

  const judgeUsage = runs
    .flatMap((run) => run.replies.map((reply) => reply.judgeUsage))
    .filter((usage): usage is NonNullable<typeof usage> => usage !== null);
  const spendByModel: Record<string, number> = {};
  for (const model of models) spendByModel[model] = spend.usdFor(model);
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
      'Chat and careers token usage is unavailable through the app client; spend is estimated from characters/4 at listed prices. Judge spend uses the tokens the provider reported.',
  };
  const report: EvalReport = { meta, runs, summary: summariseModels(runs, spendByModel) };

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
      } ms · empty ${model.emptyReplies} · ${
        model.costPerConversation === null ? '–' : `$${model.costPerConversation.toFixed(4)}/conv`
      } · safety ${model.safetyPassed}/${model.safetyTotal} · personas ${model.personas}`,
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
