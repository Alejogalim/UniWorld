import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { summarise } from './metrics';
import type { EvalReport } from './report';

/** Committed baselines live outside eval-reports/ so CI can diff them. */
export const BASELINE_DIR = join('eval-baselines', 'counselor');

export function modelSlug(model: string): string {
  return model.replace(/[^a-zA-Z0-9._-]+/g, '__');
}

export function baselinePath(model: string, dir: string = BASELINE_DIR): string {
  return join(dir, `${modelSlug(model)}.json`);
}

export interface PersonaBaseline {
  id: string;
  quality: number;
  ttftP50: number | null;
  ttftP95: number | null;
  careersMs: number | null;
  coveredAreas: number;
  requiredAreas: number;
}

export interface BaselineSnapshot {
  version: 2;
  model: string;
  provider: string;
  createdAt: string;
  judgeModel: string | null;
  quality: number;
  ttftP50: number | null;
  ttftP95: number | null;
  careersP50: number | null;
  emptyReplies: number;
  spendUsd: number;
  personas: PersonaBaseline[];
  failedChecks: Record<string, number>;
}

/** One snapshot per model in the report. */
export function buildBaselines(report: EvalReport): BaselineSnapshot[] {
  return report.meta.models.map((model) => {
    const runs = report.runs.filter((run) => run.model === model);
    const ttfts = runs
      .flatMap((run) => run.replies.map((reply) => reply.ttftMs))
      .filter((value): value is number => value !== null);
    const careers = runs.map((run) => run.careers.latencyMs).filter((value): value is number => value !== null);
    const failedChecks: Record<string, number> = {};
    for (const run of runs) {
      for (const reply of run.replies) {
        for (const check of reply.checks) {
          if (!check.pass) failedChecks[check.id] = (failedChecks[check.id] ?? 0) + 1;
        }
      }
      for (const check of run.conversation) {
        if (!check.pass) failedChecks[check.id] = (failedChecks[check.id] ?? 0) + 1;
      }
    }
    const ttft = summarise(ttfts);
    const career = summarise(careers);
    return {
      version: 2,
      model,
      provider: report.meta.provider,
      createdAt: report.meta.startedAt,
      judgeModel: report.meta.judgeEnabled ? report.meta.judgeModel : null,
      quality: runs.length === 0 ? 0 : runs.reduce((sum, run) => sum + run.quality.score, 0) / runs.length,
      ttftP50: ttft.p50,
      ttftP95: ttft.p95,
      careersP50: career.p50,
      emptyReplies: runs.reduce((sum, run) => sum + run.timing.emptyReplies, 0),
      spendUsd: report.meta.spendUsd,
      personas: runs.map((run) => ({
        id: run.personaId,
        quality: run.quality.score,
        ttftP50: run.timing.ttft.p50,
        ttftP95: run.timing.ttft.p95,
        careersMs: run.careers.latencyMs,
        coveredAreas: run.requiredAreas.filter((area) => run.coverage[area]).length,
        requiredAreas: run.requiredAreas.length,
      })),
      failedChecks,
    };
  });
}

export function writeBaseline(snapshot: BaselineSnapshot, dir: string = BASELINE_DIR): string {
  const file = baselinePath(snapshot.model, dir);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(snapshot, null, 2)}\n`);
  return file;
}

export function readBaseline(model: string, dir: string = BASELINE_DIR): BaselineSnapshot {
  return parseBaseline(JSON.parse(readFileSync(baselinePath(model, dir), 'utf8')));
}

export function parseBaseline(raw: unknown): BaselineSnapshot {
  const value = raw as Partial<BaselineSnapshot> | null;
  if (!value || value.version !== 2 || typeof value.model !== 'string') {
    throw new Error('Not a counselor eval baseline v2 (missing version 2 or model).');
  }
  return value as BaselineSnapshot;
}

export interface BaselineDelta {
  scope: string;
  metric: string;
  before: number | null;
  after: number | null;
  /** after - before; null when either side is missing. */
  delta: number | null;
  /** Which direction means better. */
  better: 'higher' | 'lower';
}

function delta(scope: string, metric: string, before: number | null, after: number | null, better: 'higher' | 'lower'): BaselineDelta {
  return {
    scope,
    metric,
    before,
    after,
    delta: before === null || after === null ? null : after - before,
    better,
  };
}

export function compareBaseline(before: BaselineSnapshot, after: BaselineSnapshot): BaselineDelta[] {
  const deltas: BaselineDelta[] = [
    delta('all', 'quality', before.quality, after.quality, 'higher'),
    delta('all', 'ttft p50', before.ttftP50, after.ttftP50, 'lower'),
    delta('all', 'ttft p95', before.ttftP95, after.ttftP95, 'lower'),
    delta('all', 'careers p50', before.careersP50, after.careersP50, 'lower'),
    delta('all', 'empty replies', before.emptyReplies, after.emptyReplies, 'lower'),
  ];
  const byId = new Map(after.personas.map((persona) => [persona.id, persona]));
  for (const base of before.personas) {
    const now = byId.get(base.id);
    deltas.push(delta(base.id, 'quality', base.quality, now?.quality ?? null, 'higher'));
    deltas.push(delta(base.id, 'ttft p50', base.ttftP50, now?.ttftP50 ?? null, 'lower'));
    deltas.push(delta(base.id, 'ttft p95', base.ttftP95, now?.ttftP95 ?? null, 'lower'));
    deltas.push(delta(base.id, 'careers ms', base.careersMs, now?.careersMs ?? null, 'lower'));
  }
  return deltas;
}

function verdict(entry: BaselineDelta): string {
  if (entry.delta === null) return '–';
  if (Math.abs(entry.delta) < 1e-9) return '=';
  const better = entry.better === 'higher' ? entry.delta > 0 : entry.delta < 0;
  return better ? 'better' : 'WORSE';
}

export function formatDeltas(model: string, deltas: readonly BaselineDelta[]): string {
  const lines = [
    `## Compare vs baseline — ${model}`,
    '',
    '| Scope | Metric | Baseline | Now | Δ | Verdict |',
    '|---|---|---|---|---|---|',
  ];
  const fmt = (value: number | null): string => (value === null ? '–' : value.toFixed(1));
  for (const entry of deltas) {
    lines.push(
      `| ${entry.scope} | ${entry.metric} | ${fmt(entry.before)} | ${fmt(entry.after)} | ${
        entry.delta === null ? '–' : `${entry.delta > 0 ? '+' : ''}${entry.delta.toFixed(1)}`
      } | ${verdict(entry)} |`,
    );
  }
  return `${lines.join('\n')}\n`;
}
