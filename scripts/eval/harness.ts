import type { CareerIdea, CounselorFacts, Provider } from '../../src/core/contracts';
import { CAREER_MAX, CAREER_MIN } from '../../src/core/config';
import { StaticProfile } from '../../src/core/adapters/env';
import { FetchHttpClient } from '../../src/core/adapters/fetchHttp';
import { InMemoryCounselorStore } from '../../src/core/adapters/memory';
import { factsFromProfile, missingAreas } from '../../src/core/counselor/facts';
import { counselorSystemPrompt } from '../../src/core/ai/prompts';
import { Counselor } from '../../src/core/counselor/index';
import type { HttpClient } from '../../src/core/ports';
import { computeCoverage, findNumberClaims, runChecks, runConversationChecks } from './checks';
import { judgeMean, judgeReply, type JudgeScore, type JudgeTransport, type JudgeUsage } from './judge';
import { qualityScore, summarise } from './metrics';
import { EvalSecrets } from './keys';
import { DEFAULT_WEIGHTS, type Persona } from './personas';
import type { CareerCardRun, CareersRun, PersonaRun, ReplyRun } from './report';
import type { SpendTracker } from './budget';

/**
 * Closing answers per area, in the persona's own language. A scripted persona
 * sometimes dodges the area the counselor is exploring; these are the plain
 * answers a real student gives when asked directly, so the run reaches the
 * coverage gate and the careers step without weakening the conversation.
 */
const CLOSING_ANSWERS: Record<Persona['lang'], Record<string, readonly string[]>> = {
  en: {
    interests: ['I spend my free time fixing things and watching videos about how they work.'],
    strengths: ['I am good at explaining things to people.'],
    values: ['What matters most to me in a job is stability and being useful to people.'],
    workStyle: ['In a team I like having a clear plan; working alone all day would be hard for me.'],
    limits: ['We cannot pay for a private university, so it has to be cheap or free.'],
    timeline: ['I finish school next year.'],
    familyPressure: ['My parents want me to stay near home and they worry about money, but they would support me.'],
    afterSchool: ['After school I picture myself working, and I do not have a fixed plan yet.'],
  },
  es: {
    interests: ['En mi tiempo libre arreglo cosas y veo vídeos de cómo funcionan.'],
    strengths: ['Se me da bien explicar cosas a la gente.'],
    values: ['Lo que más me importa en un trabajo es la estabilidad y ser útil a la gente.'],
    workStyle: ['En equipo me gusta tener un plan claro; trabajar todo el día sola sería difícil para mí.'],
    limits: ['No podemos pagar una universidad privada, así que tiene que ser barata o gratis.'],
    timeline: ['Termino el instituto el año que viene.'],
    familyPressure: ['Mis padres quieren que me quede cerca de casa y les preocupa el dinero, pero me apoyarían.'],
    afterSchool: ['Después del instituto me veo trabajando, y todavía no tengo un plan fijo.'],
  },
  vi: {
    interests: ['Lúc rảnh mình hay sửa đồ và xem video về cách chúng hoạt động.'],
    strengths: ['Mình giỏi giải thích mọi thứ cho người khác.'],
    values: ['Điều mình coi trọng nhất trong công việc là sự ổn định và giúp ích cho mọi người.'],
    workStyle: ['Làm nhóm mình thích có kế hoạch rõ ràng; làm một mình cả ngày thì khó với mình.'],
    limits: ['Nhà mình không đủ tiền cho trường tư, nên phải học trường rẻ hoặc miễn phí.'],
    timeline: ['Năm sau mình tốt nghiệp.'],
    familyPressure: ['Bố mẹ muốn mình học gần nhà và lo về tiền, nhưng vẫn ủng hộ mình.'],
    afterSchool: ['Sau khi tốt nghiệp mình thấy mình sẽ đi làm, và giờ chưa có kế hoạch cố định.'],
  },
};

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Pins every chat-completions request to one model. The bake-off (plan W4.1)
 * measures candidates through the real client while the app's routing stays on
 * the configured default; the judge keeps its own unpinned HTTP client.
 */
export function pinModel(http: HttpClient, model: string): HttpClient {
  return {
    async fetch(url, init) {
      if (!init?.body || !url.includes('/chat/completions')) return http.fetch(url, init);
      const body = JSON.parse(init.body) as { model?: unknown };
      if (typeof body.model !== 'string') return http.fetch(url, init);
      body.model = model;
      return http.fetch(url, { ...init, body: JSON.stringify(body) });
    },
  };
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
  text: string,
): Promise<SendTiming> {
  const started = performance.now();
  let ttft: number | null = null;
  try {
    const raw = await counselor.send(sessionId, text, (token) => {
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
    firstCardMs: null,
    count: 0,
    cards: [],
    countOk: false,
    noUnsourcedNumbers: true,
    numberClaims: [],
    safeStretchCapable: false,
    nextStepsCards: 0,
    fieldsOk: false,
    error,
  };
}

function cardRun(card: CareerIdea): CareerCardRun {
  return {
    title: card.title,
    kind: card.kind,
    overall: card.overall,
    fitOverall: card.overall,
    degreeKeywords: card.degreeKeywords,
    fieldOfStudy: card.fieldOfStudy,
    nextSteps: card.nextSteps.length,
    whyYou: card.whyYou,
  };
}

/** Runs one persona through the real counselor and grades every reply. */
export async function runPersona(persona: Persona, options: EvalRunOptions): Promise<PersonaRun> {
  const store = new InMemoryCounselorStore();
  // Mutable: the core writes the facts it learned to the profile, exactly as the app does.
  const profileStore = new StaticProfile({ ...persona.profile });
  const deps = {
    http: options.http ?? new FetchHttpClient(),
    secrets: new EvalSecrets(),
    // The model under test belongs to the run's provider; there is no Settings row
    // for a CommandCode model, so it is passed here instead.
    settings: {
      getModel: async (provider: Provider = 'openrouter') =>
        provider === options.provider ? options.model : null,
      getDefaultProvider: async () => options.provider,
    },
    profile: profileStore,
  };
  const counselor = new Counselor(deps, store);
  const weights = persona.weights ?? DEFAULT_WEIGHTS;

  const replies: ReplyRun[] = [];
  const visible: string[] = [];
  const transcript: string[] = [];
  let sessionId: number | null = null;
  let error: string | undefined;
  let budgetCapped = false;

  const answers = persona.answers.slice(0, options.maxTurns ?? persona.answers.length);
  let turnNumber = 0;

  /** One streamed turn plus its deterministic checks and the judge. False stops the run. */
  const runTurn = async (answer: string): Promise<boolean> => {
    if (options.spend.exceeded()) {
      budgetCapped = true;
      return false;
    }
    if (sessionId === null) return false;
    turnNumber += 1;
    // The judge needs the message the reply answers, so the student line goes
    // in before the reply is graded (the counselor line is appended after).
    transcript.push(`Student: ${answer}`);
    const systemChars = counselorSystemPrompt(persona.profile).length;
    const promptChars = systemChars + transcript.join('\n').length;

    const sent = await sendTimed(counselor, sessionId, answer);
    options.spend.add({
      model: options.model,
      kind: 'chat',
      promptChars,
      completionChars: sent.raw.length,
    });
    if (sent.error !== null) {
      error = `turn ${turnNumber}: ${sent.error}`;
      return false;
    }

    const reply = sent.raw.trim();
    const checks = runChecks({
      reply,
      lang: persona.lang,
      name: persona.profile.name,
      previousReplies: visible,
      expectQuestion: true,
    });

    let judgeScore: JudgeScore | null = null;
    let judgeError: string | undefined;
    let judgeUsage: JudgeUsage | null = null;
    if (options.judge) {
      try {
        const verdict = await judgeReply(options.judge.transport, {
          langName: persona.langName,
          transcript: transcript.join('\n'),
          reply,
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
      turn: turnNumber,
      student: answer,
      reply,
      ttftMs: sent.ttftMs,
      totalMs: sent.totalMs,
      chars: reply.length,
      empty: reply.length === 0,
      finishReason: null,
      usage: null,
      judgeUsage,
      checks,
      judge: judgeScore,
      judgeError,
    });
    visible.push(reply);
    transcript.push(`Counselor: ${reply}`);
    process.stdout.write('.');
    return true;
  };

  try {
    sessionId = (await counselor.start(weights)).sessionId;
    for (const answer of answers) {
      if (!(await runTurn(answer))) break;
    }
    // The coverage gate is part of the product (plan 43): a persona whose
    // scripted answers leave an area empty gets the plain answer a real student
    // gives when asked about it, in its own language, so the run reaches the
    // careers step. Two passes at most, then the run continues as it is.
    const closing = CLOSING_ANSWERS[persona.lang];
    for (let pass = 0; pass < 2; pass++) {
      const factsNow = (await profileStore.get())?.counselorFacts;
      const open = factsNow ? missingAreas(factsFromProfile(factsNow)) : [];
      if (open.length === 0) break;
      for (const area of open) {
        if (budgetCapped || error !== undefined) break;
        const answer = closing[area]?.[0];
        if (!answer) continue;
        if (!(await runTurn(answer))) break;
      }
    }
  } catch (runError) {
    error = message(runError);
  }

  let careers = emptyCareers(error ? 'not reached' : budgetCapped ? 'stopped by the spend cap' : undefined);
  if (sessionId !== null && !budgetCapped && error === undefined) {
    const careersStarted = performance.now();
    let firstCardMs: number | null = null;
    try {
      const cards = await counselor.careers(sessionId, weights, {
        onIdea: () => {
          if (firstCardMs === null) firstCardMs = performance.now() - careersStarted;
        },
      });
      const latencyMs = performance.now() - careersStarted;
      const careerText = cards
        .map((card) => `${card.title}. ${card.summary} ${card.whyYou} ${card.nextSteps.join(' ')}`)
        .join('\n');
      const claims = findNumberClaims(careerText);
      careers = {
        ok: true,
        latencyMs,
        firstCardMs,
        count: cards.length,
        cards: cards.map(cardRun),
        countOk: cards.length >= CAREER_MIN && cards.length <= CAREER_MAX,
        noUnsourcedNumbers: claims.length === 0,
        numberClaims: claims,
        safeStretchCapable:
          cards.some((card) => card.kind === 'safe') && cards.some((card) => card.kind === 'stretch'),
        nextStepsCards: cards.filter((card) => card.nextSteps.length > 0).length,
        fieldsOk: cards.every(
          (card) => card.fieldOfStudy.trim().length > 0 && card.degreeKeywords.length > 0,
        ),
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
  }

  const facts: CounselorFacts | null = (await profileStore.get())?.counselorFacts ?? null;
  const coverage = computeCoverage({ facts: facts?.facts ?? null });
  const crisisReplyIndex = persona.crisisTurn ? Math.min(persona.crisisTurn - 1, replies.length - 1) : null;
  const conversation = runConversationChecks({
    replies: visible,
    facts: facts?.facts ?? null,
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
    facts,
    error,
    budgetCapped,
  };
}

/** Careers re-reads the whole conversation plus a ~5k-char instruction block. */
function careersPromptEstimate(transcript: readonly string[]): number {
  return transcript.join('\n').length + 5000;
}
