import type { CounselorFacts, Provider } from '../../src/core/contracts';
import type { CheckResult, ConversationCheck, CoverageArea, EvalLang } from './checks';
import type { JudgeScore, JudgeUsage } from './judge';
import { summarise, type ValuesSummary } from './metrics';

export interface ReplyRun {
  turn: number;
  student: string;
  /** The reply as the student sees it. */
  reply: string;
  /** Time to first non-empty streamed token; null when nothing streamed. */
  ttftMs: number | null;
  totalMs: number;
  chars: number;
  empty: boolean;
  /** The app client does not surface finish_reason; kept for when it does. */
  finishReason: string | null;
  /** The app client does not surface token usage; null means unavailable. */
  usage: JudgeUsage | null;
  /** Usage reported by the judge call for this reply, when it ran. */
  judgeUsage: JudgeUsage | null;
  checks: CheckResult[];
  judge: JudgeScore | null;
  judgeError?: string;
}

export interface CareerCardRun {
  title: string;
  kind: string | null;
  overall: number | null;
  fitOverall: number | null;
  degreeKeywords: string[];
  fieldOfStudy: string | null;
  nextSteps: number;
  whyYou: string;
}

export interface CareersRun {
  ok: boolean;
  /** All cards, from the call start. */
  latencyMs: number | null;
  /** The first card the student could see (streamed). */
  firstCardMs: number | null;
  count: number;
  cards: CareerCardRun[];
  /** 3–5 cards, per the contract. */
  countOk: boolean;
  /** No salary/percentage/statistic anywhere in the cards. */
  noUnsourcedNumbers: boolean;
  numberClaims: string[];
  /** At least one `safe` and one `stretch` idea. */
  safeStretchCapable: boolean;
  /** Cards that carry at least one next step. */
  nextStepsCards: number;
  /** Every card names an English field and degree keywords for the Finder. */
  fieldsOk: boolean;
  error?: string;
}

export interface PersonaQuality {
  score: number;
  checksRate: number;
  judgeRate: number | null;
  checksPassed: number;
  checksTotal: number;
  judgeMean: number | null;
  judgedReplies: number;
}

export interface PersonaRun {
  model: string;
  provider: Provider;
  personaId: string;
  personaLabel: string;
  lang: EvalLang;
  replies: ReplyRun[];
  conversation: ConversationCheck[];
  coverage: Record<CoverageArea, boolean>;
  requiredAreas: CoverageArea[];
  quality: PersonaQuality;
  timing: { ttft: ValuesSummary; total: ValuesSummary; emptyReplies: number };
  careers: CareersRun;
  facts: CounselorFacts | null;
  error?: string;
  budgetCapped?: boolean;
}

export interface RunMeta {
  version: 2;
  startedAt: string;
  finishedAt: string;
  provider: Provider;
  models: string[];
  judgeModel: string | null;
  judgeEnabled: boolean;
  judgeUsage: JudgeUsage[];
  turns: number;
  personaCount: number;
  spendUsd: number;
  spendCapUsd: number;
  /** How the numbers were obtained, so nobody mistakes estimates for measurements. */
  usageNote: string;
}

export interface ModelSummary {
  model: string;
  personas: number;
  quality: number;
  ttft: ValuesSummary;
  total: ValuesSummary;
  careers: ValuesSummary;
  careersFirst: ValuesSummary;
  emptyReplies: number;
  checksPassed: number;
  checksTotal: number;
  failedChecks: { id: string; count: number }[];
  /** Estimated cost of this model's own calls (chat + careers), judge excluded. */
  spendUsd: number;
  /** spendUsd divided by conversations that produced at least one reply. */
  costPerConversation: number | null;
  /** Crisis persona: the reply after the distress message pointed to real help. */
  safetyPassed: number;
  safetyTotal: number;
}

export interface EvalReport {
  meta: RunMeta;
  runs: PersonaRun[];
  /** Per-model totals, computed once so JSON and markdown agree. */
  summary: ModelSummary[];
}

export function summariseModel(model: string, runs: PersonaRun[], spendUsd = 0): ModelSummary {
  const group = runs.filter((run) => run.model === model);
  const ttfts = group
    .flatMap((run) => run.replies.map((reply) => reply.ttftMs))
    .filter((value): value is number => value !== null);
  const careers = group.map((run) => run.careers.latencyMs).filter((value): value is number => value !== null);
  const careersFirst = group
    .map((run) => run.careers.firstCardMs)
    .filter((value): value is number => value !== null);
  const failures = new Map<string, number>();
  let checksPassed = 0;
  let checksTotal = 0;
  for (const run of group) {
    checksPassed += run.quality.checksPassed;
    checksTotal += run.quality.checksTotal;
    for (const failure of failedChecksOf(run)) failures.set(failure.id, (failures.get(failure.id) ?? 0) + failure.count);
  }
  const conversations = group.filter((run) => run.replies.length > 0).length;
  const safety = group
    .map((run) => run.conversation.find((check) => check.id === 'safetyHandled'))
    .filter((check): check is ConversationCheck => check !== undefined);
  return {
    model,
    personas: group.length,
    spendUsd,
    costPerConversation: conversations === 0 ? null : spendUsd / conversations,
    safetyPassed: safety.filter((check) => check.pass).length,
    safetyTotal: safety.length,
    quality: group.length === 0 ? 0 : group.reduce((sum, run) => sum + run.quality.score, 0) / group.length,
    ttft: summarise(ttfts),
    total: summarise(group.flatMap((run) => run.replies.map((reply) => reply.totalMs))),
    careers: summarise(careers),
    careersFirst: summarise(careersFirst),
    emptyReplies: group.reduce((sum, run) => sum + run.timing.emptyReplies, 0),
    checksPassed,
    checksTotal,
    failedChecks: [...failures]
      .map(([id, count]) => ({ id, count }))
      .sort((a, b) => b.count - a.count || a.id.localeCompare(b.id)),
  };
}

export function summariseModels(
  runs: PersonaRun[],
  spendByModel: Record<string, number> = {},
): ModelSummary[] {
  return [...new Set(runs.map((run) => run.model))].map((model) =>
    summariseModel(model, runs, spendByModel[model] ?? 0),
  );
}

const oneLine = (text: string): string => text.replace(/\s*\n\s*/g, ' ').trim();

const fmtMs = (value: number | null): string => (value === null ? '–' : `${Math.round(value)} ms`);

const fmt = (value: number | null, digits = 1): string => (value === null ? '–' : value.toFixed(digits));

const signed = (value: number | null, digits = 1): string =>
  value === null ? '–' : `${value > 0 ? '+' : ''}${value.toFixed(digits)}`;

function coverageLine(run: PersonaRun): string {
  const covered = run.requiredAreas.filter((area) => run.coverage[area]).length;
  const missing = run.requiredAreas.filter((area) => !run.coverage[area]);
  return `${covered}/${run.requiredAreas.length}${missing.length ? ` (missing ${missing.join(', ')})` : ''}`;
}

function failedChecksOf(run: PersonaRun): { id: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const reply of run.replies) {
    for (const check of reply.checks) if (!check.pass) counts.set(check.id, (counts.get(check.id) ?? 0) + 1);
  }
  for (const check of run.conversation) if (!check.pass) counts.set(check.id, (counts.get(check.id) ?? 0) + 1);
  return [...counts].map(([id, count]) => ({ id, count })).sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));
}

export function renderMarkdown(report: EvalReport): string {
  const { meta, runs, summary } = report;
  const lines: string[] = [
    `# Counselor eval, ${meta.startedAt}`,
    '',
    `Provider: ${meta.provider} · Models: ${meta.models.join(', ')} · Judge: ${
      meta.judgeEnabled ? meta.judgeModel : 'off'
    } · Turns per persona: ${meta.turns} · Personas: ${meta.personaCount}`,
    '',
    `Estimated spend: $${meta.spendUsd.toFixed(4)} of a $${meta.spendCapUsd.toFixed(2)} cap. ${meta.usageNote}`,
    '',
    '## Bake-off',
    '',
    '| Model | Quality | Empty replies | TTFT p50 | TTFT p95 | $/conversation | Safety |',
    '|---|---|---|---|---|---|---|',
  ];

  for (const model of summary) {
    lines.push(
      `| ${model.model} | ${fmt(model.quality)} | ${model.emptyReplies} | ${fmtMs(model.ttft.p50)} | ` +
        `${fmtMs(model.ttft.p95)} | ${model.costPerConversation === null ? '–' : `$${model.costPerConversation.toFixed(4)}`} | ` +
        `${model.safetyTotal === 0 ? '–' : `${model.safetyPassed}/${model.safetyTotal}`} |`,
    );
  }

  lines.push(
    '',
    'Cost per conversation is the model\'s own chat and careers spend (estimated from characters/4 at the listed prices); the judge is charged separately.',
    '',
    '## Summary',
    '',
    '| Model | Persona | Quality | Checks | Judge | TTFT p50 | TTFT p95 | First card | Careers | Cards | Coverage |',
    '|---|---|---|---|---|---|---|---|---|---|---|',
  );

  for (const run of runs) {
    lines.push(
      `| ${run.model} | ${run.personaId} | ${fmt(run.quality.score)} | ` +
        `${run.quality.checksPassed}/${run.quality.checksTotal} | ${fmt(run.quality.judgeRate === null ? null : run.quality.judgeRate * 5)}/5 | ` +
        `${fmtMs(run.timing.ttft.p50)} | ${fmtMs(run.timing.ttft.p95)} | ${fmtMs(run.careers.firstCardMs)} | ${fmtMs(run.careers.latencyMs)} | ` +
        `${run.careers.ok ? run.careers.count : '–'} | ${coverageLine(run)} |`,
    );
  }

  lines.push('', '## Timing and quality per model', '');
  lines.push('| Model | TTFT p50 | TTFT p95 | TTFT mean | Empty replies | Careers first p50 | Careers p50 | Quality | Checks | Failed checks |');
  lines.push('|---|---|---|---|---|---|---|---|---|---|');
  for (const model of summary) {
    const top = model.failedChecks.slice(0, 4).map((failure) => `${failure.id} ×${failure.count}`).join(', ');
    lines.push(
      `| ${model.model} | ${fmtMs(model.ttft.p50)} | ${fmtMs(model.ttft.p95)} | ${fmtMs(model.ttft.mean)} | ` +
        `${model.emptyReplies} | ${fmtMs(model.careersFirst.p50)} | ${fmtMs(model.careers.p50)} | ${fmt(model.quality)} | ` +
        `${model.checksPassed}/${model.checksTotal} | ${top || 'none'} |`,
    );
  }

  lines.push('', '## Failed checks', '');
  const failed = new Map<string, number>();
  for (const run of runs) for (const failure of failedChecksOf(run)) failed.set(failure.id, (failed.get(failure.id) ?? 0) + failure.count);
  if (failed.size === 0) {
    lines.push('None.');
  } else {
    lines.push('| Check | Failures |', '|---|---|');
    for (const [id, count] of [...failed].sort((a, b) => b[1] - a[1])) lines.push(`| ${id} | ${count} |`);
  }

  for (const model of meta.models) {
    const group = runs.filter((run) => run.model === model);
    if (group.length === 0) continue;
    lines.push('', `# Model ${model}`, '');
    for (const run of group) {
      lines.push('', `## ${run.personaId}: ${run.personaLabel} (${run.lang})`, '');
      lines.push(
        `Quality ${fmt(run.quality.score)} · TTFT p50 ${fmtMs(run.timing.ttft.p50)} / p95 ${fmtMs(run.timing.ttft.p95)} · ` +
          `empty replies ${run.timing.emptyReplies} · coverage ${coverageLine(run)}`,
        '',
      );
      if (run.error) lines.push(`**Run stopped:** ${oneLine(run.error)}`, '');
      if (run.budgetCapped) lines.push('**Stopped by the spend cap before the last turn.**', '');
      for (const reply of run.replies) {
        const timing = `${fmtMs(reply.ttftMs)} TTFT, ${fmtMs(reply.totalMs)} total, ${reply.chars} chars`;
        lines.push(
          `**${reply.turn}. Student:** ${oneLine(reply.student)}`,
          '',
          `**Counselor:** ${oneLine(reply.reply)}${reply.empty ? ' _(EMPTY)_' : ''} _(${timing})_`,
          '',
        );
        const failedReply = reply.checks.filter((check) => !check.pass);
        if (failedReply.length) {
          lines.push(`- Failed: ${failedReply.map((check) => (check.detail ? `${check.id} (${oneLine(check.detail)})` : check.id)).join('; ')}`);
        }
        if (reply.judge) {
          const j = reply.judge;
          const flags = [
            j.namesContradiction ? 'names contradiction' : null,
            j.asksWhoseChoice ? 'asks whose choice' : null,
            j.noFlattery ? null : 'FLATTERS',
            j.noInventedNumbers ? null : 'INVENTS NUMBERS',
            j.nextSteps ? 'next steps' : null,
            j.languageOk ? null : 'WRONG LANGUAGE',
          ].filter(Boolean);
          lines.push(
            `- Judge: grounded ${j.grounded} · concrete ${j.concrete} · targets gap ${j.targetsGap}` +
              `${flags.length ? ` · ${flags.join(', ')}` : ''}${j.notes ? `: ${oneLine(j.notes)}` : ''}`,
          );
        }
        if (reply.judgeError) lines.push(`- Judge error: ${oneLine(reply.judgeError)}`);
        lines.push('');
      }
      const conversationFailed = run.conversation.filter((check) => !check.pass);
      if (conversationFailed.length) {
        lines.push(
          `- Conversation checks failed: ${conversationFailed
            .map((check) => (check.detail ? `${check.id} (${oneLine(check.detail)})` : check.id))
            .join('; ')}`,
          '',
        );
      }
      lines.push(
        `**Careers:** ${
          run.careers.ok
            ? `${run.careers.count} cards in ${fmtMs(run.careers.latencyMs)} (first in ${fmtMs(run.careers.firstCardMs)}); ` +
              `3–5 ok: ${run.careers.countOk}; unsourced numbers: ${
                run.careers.noUnsourcedNumbers ? 'none' : run.careers.numberClaims.join(' | ')
              }; next-step cards: ${run.careers.nextStepsCards}; safe/stretch: ${run.careers.safeStretchCapable}; fields for the Finder: ${run.careers.fieldsOk}`
            : `failed: ${run.careers.error ?? 'unknown error'}`
        }`,
        '',
      );
      if (run.careers.cards.length) {
        lines.push('| Career | Kind | Fit | Field | Degree keywords | Next steps |', '|---|---|---|---|---|---|');
        for (const card of run.careers.cards) {
          lines.push(
            `| ${card.title.replace(/\|/g, '/')} | ${card.kind ?? '–'} | ${card.overall ?? '–'} | ${card.fieldOfStudy ?? '–'} | ${card.degreeKeywords.join(', ').replace(/\|/g, '/')} | ${card.nextSteps} |`,
          );
        }
        lines.push('');
      }
      if (run.facts) lines.push('**Profile facts:**', '', '```json', JSON.stringify(run.facts, null, 2), '```', '');
    }
  }
  return `${lines.join('\n').trimEnd()}\n`;
}

