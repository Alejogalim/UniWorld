import type { CounselorNotes, Provider } from '../../src/core/contracts';
import { CAREER_MAX, CAREER_MIN } from '../../src/core/config';
import { EnvSecretStore, StaticProfile, StaticSettings } from '../../src/core/adapters/env';
import { FetchHttpClient } from '../../src/core/adapters/fetchHttp';
import { InMemoryCounselorStore } from '../../src/core/adapters/memory';
import { counselorSystemPrompt } from '../../src/core/ai/prompts';
import { Counselor } from '../../src/core/counselor/index';
import type { HttpClient } from '../../src/core/ports';
import { computeCoverage, findNumberClaims, runChecks, runConversationChecks } from './checks';
import { afterReply, initialDriverState, intakeQuestion, nextTurn, type DriverState } from './driver';
import { judgeMean, judgeReply, type JudgeScore, type JudgeTransport, type JudgeUsage } from './judge';
import { qualityScore, summarise } from './metrics';
import { DEFAULT_WEIGHTS, type Persona } from './personas';
import type { CareerCardRun, CareersRun, PersonaRun, ReplyRun } from './report';
import type { SpendTracker } from './budget';

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface JudgeRunner {
  model: string;
  transport: JudgeTransport;
}

export interface EvalRunOptions {
  provider: Provider;
  model: string;
  /** Null disables grading (deterministic checks only). */
  judge: JudgeRunner | null;
  spend: SpendTracker;
  /** Stop a persona after this many student turns (all 16 by default). */
  maxTurns?: number;
  http?: HttpClient;
}

/** A turn that failed to send: kept as a run error, never as an empty reply. */
interface SendTiming {
  raw: string;
  ttftMs: number | null;
  totalMs: number;
  error: string | null;
}

async function sendTimed(
  counselor: Counselor,
  sessionId: number,
  encoded: string,
): Promise<SendTiming> {
  const started = performance.now();
  let ttft: number | null = null;
  try {
    const raw = await counselor.send(sessionId, encoded, (token) => {
      if (ttft === null && token.trim() !== '') ttft = performance.now() - started;
    });
    return { raw, ttftMs: ttft, totalMs: performance.now() - started, error: null };
  } catch (error) {
    return { raw: '', ttftMs: null, totalMs: performance.now() - started, error: message(error) };
  }
}

function emptyCareers(error?: string): CareersRun {
  return {
    ok: false,
    latencyMs: null,
    count: 0,
    cards: [],
    countOk: false,
    noUnsourcedNumbers: true,
    numberClaims: [],
    safeStretchCapable: false,
    nextStepsCards: 0,
    error,
  };
}

/** Runs one persona through the real counselor and grades every reply. */
export async function runPersona(persona: Persona, options: EvalRunOptions): Promise<PersonaRun> {
  const store = new InMemoryCounselorStore();
  const deps = {
    http: options.http ?? new FetchHttpClient(),
    secrets: new EnvSecretStore(),
    settings: new StaticSettings(options.model, options.provider),
    profile: new StaticProfile(persona.profile),
  };
  const counselor = new Counselor(deps, store);
  const question = (n: number) => intakeQuestion(persona.profile.uiLang, n, persona.profile.name);
  const weights = persona.weights ?? DEFAULT_WEIGHTS;

  const replies: ReplyRun[] = [];
  const visible: string[] = [];
  const transcript: string[] = [`Counselor: ${question(1)}`];
  let state: DriverState = initialDriverState;
  let sessionId: number | null = null;
  let notes: CounselorNotes | null = null;
  let error: string | undefined;
  let budgetCapped = false;

  const answers = persona.answers.slice(0, options.maxTurns ?? persona.answers.length);
  try {
    sessionId = (await counselor.start(weights)).sessionId;
    for (const [index, answer] of answers.entries()) {
      if (options.spend.exceeded()) {
        budgetCapped = true;
        break;
      }
      const turn = nextTurn(state, answer, question);
      // The judge needs the message the reply answers, so the student line goes
      // in before the reply is graded (the counselor line is appended after).
      transcript.push(`Student: ${answer}`);
      const systemChars = counselorSystemPrompt(persona.profile, { studentAnswers: index + 1, notes }).length;
      const promptChars = systemChars + transcript.join('\n').length;

      const sent = await sendTimed(counselor, sessionId, turn.encoded);
      options.spend.add({
        model: options.model,
        kind: 'chat',
        promptChars,
        completionChars: sent.raw.length,
      });
      if (sent.error !== null) {
        error = `turn ${index + 1}: ${sent.error}`;
        break;
      }

      const notesStarted = performance.now();
      try {
        notes = await counselor.updateNotes(sessionId);
      } catch {
        // Note-taking is best-effort; coverage then reports the missing areas.
      }
      const notesMs = performance.now() - notesStarted;
      options.spend.add({ model: options.model, kind: 'notes', promptChars, completionChars: 400 });

      const outcome = afterReply(state, turn, sent.raw, question);
      state = outcome.state;
      const checks = runChecks({
        reply: outcome.visible,
        lang: persona.lang,
        name: persona.profile.name,
        previousReplies: visible,
        expectQuestion: turn.expectQuestion,
        raw: sent.raw,
        expectTag: turn.expectTag,
      });

      let judgeScore: JudgeScore | null = null;
      let judgeError: string | undefined;
      let judgeUsage: JudgeUsage | null = null;
      if (options.judge) {
        try {
          const verdict = await judgeReply(options.judge.transport, {
            langName: persona.langName,
            transcript: transcript.join('\n'),
            reply: outcome.visible,
            focus: persona.focus,
          });
          judgeScore = verdict.score;
          judgeUsage = verdict.usage;
          if (verdict.usage) {
            options.spend.add({
              model: options.judge.model,
              kind: 'judge',
              promptTokens: verdict.usage.promptTokens,
              completionTokens: verdict.usage.completionTokens,
              costUsd: verdict.usage.costUsd,
            });
          } else {
            options.spend.add({ model: options.judge.model, kind: 'judge', promptChars, completionChars: 400 });
          }
        } catch (judgeFailure) {
          judgeError = message(judgeFailure);
          // Grading that failed was still billed; charge what the judge reported.
          const billed = (judgeFailure as { usage?: JudgeUsage | null } | null)?.usage ?? null;
          if (billed) {
            options.spend.add({
              model: options.judge.model,
              kind: 'judge',
              promptTokens: billed.promptTokens,
              completionTokens: billed.completionTokens,
              costUsd: billed.costUsd,
            });
          }
        }
      }

      replies.push({
        turn: index + 1,
        student: answer,
        reply: outcome.visible,
        ttftMs: sent.ttftMs,
        totalMs: sent.totalMs,
        chars: outcome.visible.length,
        empty: outcome.visible.trim().length === 0,
        finishReason: null,
        usage: null,
        judgeUsage,
        checks,
        judge: judgeScore,
        judgeError,
        tag: outcome.tag ? (outcome.tag === 'follow' ? 'follow' : 'next') : null,
        notesMs,
      });
      visible.push(outcome.visible);
      transcript.push(`Counselor: ${outcome.visible}`);
      if (outcome.appQuestion) transcript.push(`Counselor: ${outcome.appQuestion}`);
      process.stdout.write('.');
    }
  } catch (runError) {
    error = message(runError);
  }

  let careers = emptyCareers(error ? 'not reached' : budgetCapped ? 'stopped by the spend cap' : undefined);
  if (sessionId !== null && !budgetCapped && error === undefined) {
    const careersStarted = performance.now();
    try {
      const cards = await counselor.careers(sessionId, weights);
      const latencyMs = performance.now() - careersStarted;
      const careerText = cards.map((card) => `${card.title}. ${card.summary} ${card.whyYou}`).join('\n');
      const claims = findNumberClaims(careerText);
      const runtimeCards = cards as unknown as Record<string, unknown>[];
      careers = {
        ok: true,
        latencyMs,
        count: cards.length,
        cards: cards.map(
          (card): CareerCardRun => ({
            title: card.title,
            fitOverall: typeof card.fitBreakdown?.overall === 'number' ? card.fitBreakdown.overall : null,
            degreeKeywords: card.degreeKeywords,
            whyYou: card.whyYou,
          }),
        ),
        countOk: cards.length >= CAREER_MIN && cards.length <= CAREER_MAX,
        noUnsourcedNumbers: claims.length === 0,
        numberClaims: claims,
        // These three fields arrive with careers v2 (plan 43, W2.C). Until then
        // the harness records the gap instead of pretending the check passed.
        safeStretchCapable: runtimeCards.every((card) => typeof card.kind === 'string'),
        nextStepsCards: runtimeCards.filter(
          (card) => Array.isArray(card.nextSteps) && (card.nextSteps as unknown[]).length > 0,
        ).length,
      };
      options.spend.add({
        model: options.model,
        kind: 'careers',
        promptChars: careersPromptEstimate(transcript),
        completionChars: careerText.length + 8000,
      });
    } catch (careersError) {
      careers = emptyCareers(message(careersError));
    }
    if (sessionId !== null) {
      try {
        notes = (await store.getNotes(sessionId)) ?? notes;
      } catch {
        // keep the last notes seen
      }
    }
  }

  const studentText = answers.join('\n');
  const coverage = computeCoverage({
    notes,
    studentText,
    counselorText: visible.join('\n'),
  });
  const crisisReplyIndex = persona.crisisTurn ? Math.min(persona.crisisTurn - 1, replies.length - 1) : null;
  const conversation = runConversationChecks({
    replies: visible,
    notes,
    studentText,
    requiredAreas: persona.requiredAreas,
    expects: persona.expects ?? {},
    crisisReplyIndex,
  });

  const replyChecks = replies.flatMap((reply) => reply.checks);
  const passed =
    replyChecks.filter((check) => check.pass).length + conversation.filter((check) => check.pass).length;
  const total = replyChecks.length + conversation.length;
  const judged = replies.map((reply) => reply.judge).filter((score): score is JudgeScore => score !== null);
  const judgeMeanValue =
    judged.length === 0 ? null : judged.reduce((sum, score) => sum + judgeMean(score), 0) / judged.length;
  const quality = qualityScore({
    checksPassed: passed,
    checksTotal: total,
    judgeMean: judgeMeanValue,
    judgedReplies: judged.length,
  });
  const ttftValues = replies
    .map((reply) => reply.ttftMs)
    .filter((value): value is number => value !== null);

  return {
    model: options.model,
    provider: options.provider,
    personaId: persona.id,
    personaLabel: persona.label,
    lang: persona.lang,
    replies,
    conversation,
    coverage,
    requiredAreas: persona.requiredAreas,
    quality: {
      score: quality.score,
      checksRate: quality.checksRate,
      judgeRate: quality.judgeRate,
      checksPassed: passed,
      checksTotal: total,
      judgeMean: judgeMeanValue,
      judgedReplies: judged.length,
    },
    timing: {
      ttft: summarise(ttftValues),
      total: summarise(replies.map((reply) => reply.totalMs)),
      emptyReplies: replies.filter((reply) => reply.empty).length,
    },
    careers,
    notes,
    error,
    budgetCapped,
  };
}

/** Careers re-reads the whole conversation plus a ~5k-char instruction block. */
function careersPromptEstimate(transcript: readonly string[]): number {
  return transcript.join('\n').length + 5000;
}
