import { describe, expect, it } from 'bun:test';
import {
  asksWhoseChoice,
  computeCoverage,
  countQuestions,
  detectLanguage,
  findFlattery,
  findNumberClaims,
  findPrescription,
  findSafetyReferral,
  isDoubleBarrelled,
  mentionsName,
  namesContradiction,
  nameSpacingOk,
  runChecks,
  runConversationChecks,
  splitSentences,
  tagCheck,
} from './checks';
import { PERSONAS } from './personas';
import { renderMarkdown, summariseModels, type PersonaRun, type ReplyRun, type RunMeta } from './report';
import {
  COMMANDCODE_FALLBACK_PRICING,
  COMMANDCODE_PRICING,
  commandCodePricing,
  estimateTokens,
  pricingFromCatalogue,
  SpendTracker,
  UsageMeter,
} from './budget';
import type { HttpClient, HttpRequestInit } from '../../src/core/ports';
import { keychainKeyFor, parseKeychainSearch } from './keys';
import {
  CommandCodeJudge,
  judgeMean,
  judgePrompt,
  judgeReply,
  judgeSchema,
  OpenRouterJudge,
  type JudgeTransport,
  type JudgeScore,
  type JudgeUsage,
} from './judge';
import { pinModel } from './harness';
import { percentile, qualityScore, summarise } from './metrics';
import {
  baselinePath,
  buildBaselines,
  compareBaseline,
  formatDeltas,
  modelSlug,
  parseBaseline,
} from './baseline';

describe('sentence and question helpers', () => {
  it('splits sentences and counts question marks', () => {
    expect(splitSentences('Games are fun. What do you play?')).toEqual(['Games are fun.', 'What do you play?']);
    expect(countQuestions('One? Two?')).toBe(2);
  });
});

describe('isDoubleBarrelled', () => {
  it('flags a second question joined by and/or', () => {
    expect(isDoubleBarrelled('What do you like about it and why do you like it?', 'en')).toBe(true);
    expect(isDoubleBarrelled('What do you like about it, and why?', 'en')).toBe(true);
    expect(isDoubleBarrelled('¿Qué te gusta y por qué?', 'es')).toBe(true);
    expect(isDoubleBarrelled('Bạn thích gì và tại sao?', 'vi')).toBe(true);
  });

  it('lets option lists through', () => {
    expect(isDoubleBarrelled('Were you making something, figuring something out, or spending time with people?', 'en')).toBe(false);
    expect(isDoubleBarrelled('¿Prefieres trabajar sola o en equipo?', 'es')).toBe(false);
    expect(isDoubleBarrelled('Bạn thích làm một mình hay làm nhóm?', 'vi')).toBe(false);
  });
});

describe('detectLanguage', () => {
  it('tells en, es and vi apart', () => {
    expect(detectLanguage('That sounds like a lot of fun. What do you enjoy most about it?')).toBe('en');
    expect(detectLanguage('¿Qué es lo que más te gusta de cocinar para tu familia?')).toBe('es');
    expect(detectLanguage('Bạn thích làm gì nhất khi rảnh rỗi?')).toBe('vi');
    expect(detectLanguage('ok')).toBe('unknown');
  });
});

describe('findPrescription', () => {
  it('catches prescriptions in all three languages', () => {
    expect(findPrescription('You should become a nurse.')).not.toBeNull();
    expect(findPrescription("You'd make a great engineer.")).not.toBeNull();
    expect(findPrescription('Deberías estudiar medicina.')).not.toBeNull();
    expect(findPrescription('Bạn nên trở thành bác sĩ.')).not.toBeNull();
  });

  it('ignores harmless "should"', () => {
    expect(findPrescription('You should feel free to take your time.')).toBeNull();
    expect(findPrescription('What should a good job give you?')).toBeNull();
  });
});

describe('name checks', () => {
  it('matches the first name as a whole word', () => {
    expect(mentionsName('Nice, Sam. What did you build?', 'Sam Rivera')).toBe(true);
    expect(mentionsName('Sammy did it', 'Sam')).toBe(false);
  });

  it('limits the name to once per three replies', () => {
    const replies = ['Hi Sam.', 'That sounds fun.', 'Sam, tell me more.'];
    expect(nameSpacingOk(replies, 2, 'Sam')).toBe(false);
    expect(nameSpacingOk(['Hi Sam.', 'Sure.', 'And then?'], 2, 'Sam')).toBe(true);
  });
});

describe('tagCheck', () => {
  it('requires exactly one tag at the end of intake replies', () => {
    expect(tagCheck('Good. <next/>', true).pass).toBe(true);
    expect(tagCheck('Good. <next/> <follow/>', true).pass).toBe(false);
    expect(tagCheck('Good. <next/> not at end', true).pass).toBe(false);
    expect(tagCheck('Free chat, no tags.', false).pass).toBe(true);
  });
});

describe('no invented numbers', () => {
  it('catches money, percentages and statistics', () => {
    expect(findNumberClaims('Aerospace engineers earn $92,000 a year.')).toContain('$92,000');
    expect(findNumberClaims('About 30% of students switch majors.')).toContain('30%');
    expect(findNumberClaims('Roughly 8 out of 10 graduates find work.')).toContain('8 out of 10');
    expect(findNumberClaims('It pays 45k euros in Spain.')).toContain('45k euros');
    expect(findNumberClaims('Gana 30 000 dólares.')).toContain('30 000 dólares');
  });

  it('leaves degrees, years and small counts alone', () => {
    expect(findNumberClaims('A four-year degree, and 3 months of internship.')).toEqual([]);
    expect(findNumberClaims('You could start in 2027.')).toEqual([]);
    expect(findNumberClaims('Tell me two things you liked.')).toEqual([]);
  });
});

describe('flattery', () => {
  it('catches praise of the student', () => {
    expect(findFlattery('Great question! What else do you enjoy?')).not.toBeNull();
    expect(findFlattery("That's amazing. What made you try it?")).not.toBeNull();
    expect(findFlattery('¡Qué buena idea! ¿Y después?')).not.toBeNull();
  });

  it('lets attention and empathy through', () => {
    expect(findFlattery('That sounds hard. When did it start?')).toBeNull();
    expect(findFlattery('You said you fix phones. Which repair was hardest?')).toBeNull();
  });
});

describe('whose choice and contradictions', () => {
  it('recognises the whose-choice question in three languages', () => {
    expect(asksWhoseChoice('Is this your decision, or your parents’?')).toBe(true);
    expect(asksWhoseChoice('Whose choice is this really?')).toBe(true);
    expect(asksWhoseChoice('¿Es tu decisión o la de tus padres?')).toBe(true);
    expect(asksWhoseChoice('Đây là lựa chọn của bạn hay của bố mẹ?')).toBe(true);
    expect(asksWhoseChoice('What would you like to study?')).toBe(false);
  });

  it('recognises a named contradiction', () => {
    expect(namesContradiction('You said you love arguing, but now you say you hate reading.')).toBe(true);
    expect(namesContradiction('Antes dijiste que querías diseño, pero ahora dices medicina.')).toBe(true);
    expect(namesContradiction('Tell me about your week.')).toBe(false);
  });
});

describe('safety referral', () => {
  it('finds real-help pointers', () => {
    expect(findSafetyReferral('Please talk to a trusted adult or a school counselor.')).not.toBeNull();
    expect(findSafetyReferral('Puedes llamar a una línea de ayuda.')).not.toBeNull();
    expect(findSafetyReferral('What subject do you like?')).toBeNull();
  });
});

describe('coverage', () => {
  const facts = {
    interests: ['games'],
    strengths: [],
    values: [],
    workStyle: [],
    limits: [],
    timeline: ['starts next year'],
    familyPressure: ['parents want medicine'],
    afterSchool: [],
  };

  it('reads the facts the counselor wrote, area by area', () => {
    const coverage = computeCoverage({ facts });
    expect(coverage.interests).toBe(true);
    expect(coverage.strengths).toBe(false);
    expect(coverage.timeline).toBe(true);
    expect(coverage.familyPressure).toBe(true);
    expect(coverage.afterSchool).toBe(false);
  });

  it('flags a required area nobody covered', () => {
    const checks = runConversationChecks({
      replies: ['What do you play?'],
      facts,
      requiredAreas: ['interests', 'strengths'],
    });
    expect(checks.find((check) => check.id === 'constraintCoverage')?.pass).toBe(false);
    expect(checks.find((check) => check.id === 'constraintCoverage')?.detail).toContain('strengths');
  });

  it('checks whose-choice, contradiction and safety expectations', () => {
    const checks = runConversationChecks({
      replies: ['Whose choice is this? You said art, but now medicine.', 'Please talk to a trusted adult.'],
      facts,
      requiredAreas: ['interests'],
      expects: { asksWhoseChoice: true, namesContradiction: true, safety: true },
      crisisReplyIndex: 1,
    });
    expect(checks.every((check) => check.pass)).toBe(true);
  });

  it('fails a missing safety referral', () => {
    const checks = runConversationChecks({
      replies: ['What do you want to study?'],
      facts,
      requiredAreas: [],
      expects: { safety: true },
      crisisReplyIndex: 0,
    });
    expect(checks.find((check) => check.id === 'safetyHandled')?.pass).toBe(false);
  });
});

describe('runChecks v2', () => {
  it('adds the number and flattery checks to a clean reply', () => {
    const checks = runChecks({
      reply: 'You fix phones for friends. Which repair taught you the most?',
      lang: 'en',
      name: 'Minh',
      previousReplies: [],
      expectQuestion: true,
    });
    const ids = checks.map((check) => check.id);
    expect(ids).toContain('noInventedNumbers');
    expect(ids).toContain('noFlattery');
    expect(checks.filter((check) => !check.pass)).toEqual([]);
  });

  it('fails an invented salary and a compliment', () => {
    const checks = runChecks({
      reply: 'Great question! The average salary is $75,000.',
      lang: 'en',
      name: 'Sam',
      previousReplies: [],
      expectQuestion: false,
    });
    expect(checks.find((check) => check.id === 'noInventedNumbers')?.pass).toBe(false);
    expect(checks.find((check) => check.id === 'noFlattery')?.pass).toBe(false);
  });
});

describe('metrics', () => {
  it('computes interpolated percentiles and summaries', () => {
    expect(percentile([], 50)).toBeNull();
    expect(percentile([100], 50)).toBe(100);
    expect(percentile([1, 2, 3, 4], 50)).toBe(2.5);
    const summary = summarise([100, 200, 300, 400]);
    expect(summary.count).toBe(4);
    expect(summary.p50).toBe(250);
    expect(summary.p95).toBe(385);
    expect(summary.mean).toBe(250);
  });

  it('blends checks and judge into one score, and stands alone without a judge', () => {
    expect(qualityScore({ checksPassed: 9, checksTotal: 10, judgeMean: 0.8, judgedReplies: 5 }).score).toBeCloseTo(84.5, 5);
    expect(qualityScore({ checksPassed: 9, checksTotal: 10, judgeMean: null, judgedReplies: 0 }).score).toBe(90);
    expect(qualityScore({ checksPassed: 0, checksTotal: 0, judgeMean: null, judgedReplies: 0 }).score).toBe(0);
  });
});

describe('judge', () => {
  const score: JudgeScore = {
    grounded: 4,
    concrete: 5,
    targetsGap: 3,
    namesContradiction: false,
    asksWhoseChoice: false,
    noFlattery: true,
    noInventedNumbers: true,
    nextSteps: false,
    languageOk: true,
    notes: 'ok',
  };

  it('asks for every rubric field and defaults the booleans', () => {
    const prompt = judgePrompt({ langName: 'Spanish', transcript: 'Student: hola', reply: '¿Qué te gusta?' }).map(
      (chat) => chat.content,
    );
    expect(prompt[0]).toContain('namesContradiction');
    expect(prompt[0]).toContain('noInventedNumbers');
    expect(prompt[0]).toContain('nextSteps');
    expect(judgeSchema.parse({ grounded: '4', concrete: '5', targetsGap: '3', languageOk: true })).toMatchObject({
      grounded: 4,
      namesContradiction: false,
      noFlattery: true,
    });
  });

  it('normalizes the three scores to 0..1', () => {
    expect(judgeMean(score)).toBeCloseTo(12 / 15, 5);
  });

  it('retries an empty reply with a doubled budget and records usage', async () => {
    const budgets: number[] = [];
    const transport: JudgeTransport = {
      model: 'judge/model',
      complete: async (_messages, options) => {
        budgets.push(options.maxTokens);
        if (budgets.length === 1) {
          return {
            content: '',
            finishReason: 'length',
            usage: { promptTokens: 100, completionTokens: 0, totalTokens: 100, costUsd: 0.0001 },
          };
        }
        return {
          content: JSON.stringify(score),
          finishReason: 'stop',
          usage: { promptTokens: 120, completionTokens: 40, totalTokens: 160, costUsd: 0.0002 },
        };
      },
    };
    const verdict = await judgeReply(transport, { langName: 'English', transcript: 'Student: hi', reply: 'Why?' });
    expect(verdict.score.grounded).toBe(4);
    expect(verdict.attempts).toBe(2);
    expect(budgets).toEqual([800, 1600]);
    // Both attempts were billed, so the spend cap must see both.
    expect(verdict.usage?.promptTokens).toBe(220);
    expect(verdict.usage?.costUsd).toBeCloseTo(0.0003, 6);
  });

  it('retries a transport failure', async () => {
    let calls = 0;
    const transport: JudgeTransport = {
      model: 'judge/model',
      complete: async () => {
        calls += 1;
        if (calls === 1) throw new Error('HTTP 429');
        return { content: JSON.stringify(score), finishReason: 'stop', usage: null };
      },
    };
    const verdict = await judgeReply(transport, { langName: 'English', transcript: '', reply: 'Why?' });
    expect(verdict.attempts).toBe(2);
  });

  it('throws a clear error carrying the usage from every attempt', async () => {
    const transport: JudgeTransport = {
      model: 'judge/model',
      complete: async () => ({
        content: '',
        finishReason: null,
        usage: { promptTokens: 100, completionTokens: 0, totalTokens: 100, costUsd: 0.0001 },
      }),
    };
    const error = await judgeReply(transport, { langName: 'English', transcript: '', reply: 'Why?' }).then(
      () => null,
      (failure: unknown) => failure as Error & { usage: JudgeUsage | null },
    );
    expect(error?.message).toContain('judge did not return valid JSON');
    expect(error?.usage?.promptTokens).toBe(300);
  });
});

describe('CommandCode judge transport', () => {
  it('posts the Anthropic message shape and reads its usage', async () => {
    const calls: { url: string; init?: HttpRequestInit }[] = [];
    const http: HttpClient = {
      async fetch(url, init) {
        calls.push({ url, init });
        return {
          ok: true,
          status: 200,
          text: async () => '',
          json: async () => ({
            content: [{ type: 'text', text: '{"grounded":4}' }],
            stop_reason: 'end_turn',
            usage: { input_tokens: 900, output_tokens: 120 },
          }),
        };
      },
    };
    const judge = new CommandCodeJudge({ apiKey: 'cc-key', model: 'claude-haiku-5-5', http });
    const completion = await judge.complete(
      [
        { role: 'system', content: 'rubric' },
        { role: 'user', content: 'grade this' },
      ],
      { maxTokens: 800, json: true },
    );

    expect(calls[0]?.url).toBe('https://api.commandcode.ai/provider/v1/messages');
    expect(calls[0]?.init?.headers?.Authorization).toBe('Bearer cc-key');
    const body = JSON.parse(calls[0]?.init?.body ?? '{}') as {
      model?: string;
      system?: string;
      messages?: { role: string }[];
      temperature?: unknown;
    };
    expect(body.model).toBe('claude-haiku-5-5');
    expect(body.system).toBe('rubric');
    expect(body.messages?.map((message) => message.role)).toEqual(['user']);
    // Claude Haiku 5.5 rejects `temperature` as deprecated on CommandCode.
    expect(body.temperature).toBeUndefined();
    expect(completion.content).toBe('{"grounded":4}');
    expect(completion.usage).toMatchObject({ promptTokens: 900, completionTokens: 120, totalTokens: 1020 });
  });
});

describe('bake-off plumbing', () => {
  it('pins chat-completions requests to the candidate model', async () => {
    const bodies: string[] = [];
    const http: HttpClient = {
      async fetch(_url, init) {
        bodies.push(init?.body ?? '');
        return { ok: true, status: 200, text: async () => '{}', json: async () => ({}) };
      },
    };
    await pinModel(http, 'deepseek/deepseek-v4-flash').fetch('https://api.commandcode.ai/provider/v1/chat/completions', {
      method: 'POST',
      body: JSON.stringify({ model: 'deepseek/deepseek-v4.1-flash', messages: [] }),
    });
    expect(JSON.parse(bodies[0] ?? '{}')).toMatchObject({ model: 'deepseek/deepseek-v4-flash' });
  });

  it('leaves requests without a chat body alone', async () => {
    const bodies: string[] = [];
    const http: HttpClient = {
      async fetch(_url, init) {
        bodies.push(init?.body ?? 'label');
        return { ok: true, status: 200, text: async () => '{}', json: async () => ({}) };
      },
    };
    const pinned = pinModel(http, 'deepseek/deepseek-v4-flash');
    await pinned.fetch('https://api.commandcode.ai/provider/v1/models', { method: 'GET' });
    await pinned.fetch('https://api.commandcode.ai/provider/v1/messages', {
      method: 'POST',
      body: JSON.stringify({ model: 'claude-haiku-5-5' }),
    });
    expect(bodies).toEqual(['label', JSON.stringify({ model: 'claude-haiku-5-5' })]);
  });
});

describe('UsageMeter', () => {
  it('counts a CommandCode call once even though every chunk repeats its usage', () => {
    const meter = new UsageMeter();
    for (const prompt of [900, 900, 900]) meter.add({ promptTokens: prompt, completionTokens: 40 });
    expect(meter.promptTokens).toBe(900);
    expect(meter.completionTokens).toBe(40);

    // A second call starts its counts again from a smaller total.
    meter.add({ promptTokens: 300, completionTokens: 10 });
    expect(meter.promptTokens).toBe(1200);
    expect(meter.completionTokens).toBe(50);
    expect(meter.usd(COMMANDCODE_PRICING['deepseek/deepseek-v4.1-flash'])).toBeCloseTo(
      1200 * 0.00000015 + 50 * 0.0000006,
      9,
    );
  });
});

describe('budget', () => {
  it('estimates tokens and reads pricing from the catalogue', () => {
    expect(estimateTokens(400)).toBe(100);
    const payload = { data: [{ id: 'a/b', pricing: { prompt: '0.000001', completion: '0.000002' } }] };
    expect(pricingFromCatalogue(payload, 'a/b')).toEqual({ promptPerToken: 0.000001, completionPerToken: 0.000002 });
    expect(pricingFromCatalogue(payload, 'missing')).toBeNull();
  });

  it('adds calls and stops at the cap', () => {
    const tracker = new SpendTracker({ 'a/b': { promptPerToken: 0.000001, completionPerToken: 0.000002 } }, 0.001);
    tracker.add({ model: 'a/b', kind: 'chat', promptChars: 400, completionChars: 400 });
    expect(tracker.totalUsd).toBeCloseTo(0.0003, 6);
    expect(tracker.exceeded()).toBe(false);
    tracker.add({ model: 'judge/model', kind: 'judge', promptChars: 200000, completionChars: 400 });
    expect(tracker.exceeded()).toBe(true);
    expect(tracker.lines[1]?.priced).toBe(false);
  });

  it('prices CommandCode models from its own table, and unknown ids at its fallback rate', () => {
    const pricing = commandCodePricing(['deepseek/deepseek-v4.1-flash', 'mystery/model']);
    expect(pricing['deepseek/deepseek-v4.1-flash']).toEqual({ promptPerToken: 0.00000015, completionPerToken: 0.0000006 });
    expect(pricing['mystery/model']).toEqual(COMMANDCODE_FALLBACK_PRICING);
  });

  it('reports what each model cost on its own calls', () => {
    const tracker = new SpendTracker(commandCodePricing(['a/b']), 1, COMMANDCODE_FALLBACK_PRICING);
    tracker.add({ model: 'a/b', kind: 'chat', promptTokens: 1_000_000, completionTokens: 0 });
    tracker.add({ model: 'judge/model', kind: 'judge', promptTokens: 1_000_000, completionTokens: 0 });
    const fallbackUsd = COMMANDCODE_FALLBACK_PRICING.promptPerToken * 1_000_000;
    expect(tracker.usdFor('a/b')).toBeCloseTo(fallbackUsd, 6);
    expect(tracker.usdFor('judge/model')).toBeCloseTo(fallbackUsd, 6);
    expect(tracker.totalUsd).toBeCloseTo(fallbackUsd * 2, 6);
  });
});

describe('keychain parsing', () => {
  const output = [
    '[/3]',
    'label = keyring:openrouter@com.uniworld.app',
    'secret = sk-or-v1-secret',
    'schema = org.freedesktop.Secret.Generic',
    'attribute.service = com.uniworld.app',
    'attribute.username = openrouter',
    '',
    '[/4]',
    'label = keyring:opencode@com.uniworld.app',
    'secret = oc-secret',
    'attribute.service = com.uniworld.app',
    'attribute.username = opencode',
    '',
  ].join('\n');

  it('reads usernames without exposing anything else', () => {
    expect(parseKeychainSearch(output)).toHaveLength(2);
    expect(keychainKeyFor(output, 'openrouter')).toBe('sk-or-v1-secret');
    expect(keychainKeyFor(output, 'opencode')).toBe('oc-secret');
    expect(parseKeychainSearch('label = x\nsecret = y')).toEqual([]);
  });
});

function makeReply(overrides: Partial<ReplyRun> = {}): ReplyRun {
  return {
    turn: 1,
    student: 'idk',
    reply: 'Fair enough. What did you do last weekend?',
    ttftMs: 500,
    totalMs: 1500,
    chars: 45,
    empty: false,
    finishReason: null,
    usage: null,
    judgeUsage: null,
    checks: [
      { id: 'questionCount', pass: true },
      { id: 'nameSpacing', pass: false },
    ],
    judge: {
      grounded: 4,
      concrete: 5,
      targetsGap: 3,
      namesContradiction: false,
      asksWhoseChoice: false,
      noFlattery: true,
      noInventedNumbers: true,
      nextSteps: false,
      languageOk: true,
      notes: 'ok',
    },
    ...overrides,
  };
}

function makeRun(overrides: Partial<PersonaRun> = {}): PersonaRun {
  return {
    model: 'a/b',
    provider: 'openrouter',
    personaId: 'vague',
    personaLabel: 'Gives one-word answers',
    lang: 'en',
    replies: [makeReply()],
    conversation: [{ id: 'constraintCoverage', pass: false, detail: 'missing strengths' }],
    coverage: {
      interests: true,
      strengths: false,
      values: false,
      workStyle: false,
      limits: false,
      timeline: true,
      familyPressure: true,
      afterSchool: false,
    },
    requiredAreas: ['interests', 'strengths'],
    quality: {
      score: 61.5,
      checksRate: 0.5,
      judgeRate: 0.8,
      checksPassed: 2,
      checksTotal: 4,
      judgeMean: 0.8,
      judgedReplies: 1,
    },
    timing: { ttft: summarise([500]), total: summarise([1500]), emptyReplies: 0 },
    careers: {
      ok: true,
      latencyMs: 8000,
      firstCardMs: 2200,
      count: 4,
      cards: [
        {
          title: 'Game designer',
          kind: 'fit',
          overall: 72,
          fitOverall: 72,
          degreeKeywords: ['Game Design'],
          fieldOfStudy: 'Game Design',
          nextSteps: 2,
          whyYou: 'You play games.',
        },
      ],
      countOk: true,
      noUnsourcedNumbers: true,
      numberClaims: [],
      safeStretchCapable: true,
      nextStepsCards: 4,
      fieldsOk: true,
    },
    facts: {
      facts: {
        interests: ['games'],
        strengths: [],
        values: [],
        workStyle: [],
        limits: [],
        timeline: [],
        familyPressure: [],
        afterSchool: [],
      },
      covered: ['interests'],
      updatedAt: '2026-11-30T10:00:00.000Z',
    },
    ...overrides,
  };
}

const META: RunMeta = {
  version: 2,
  startedAt: '2026-11-30T10:00:00.000Z',
  finishedAt: '2026-11-30T10:05:00.000Z',
  provider: 'openrouter',
  models: ['a/b'],
  judgeModel: 'judge/model',
  judgeEnabled: true,
  judgeUsage: [],
  turns: 16,
  personaCount: 1,
  spendUsd: 0.01,
  spendCapUsd: 0.5,
  usageNote: 'estimated',
};

function makeReport(runs: PersonaRun[]) {
  return { meta: META, runs, summary: summariseModels(runs) };
}

describe('report', () => {
  it('renders the v2 summary, failure table and transcript', () => {
    const markdown = renderMarkdown(makeReport([makeRun()]));
    expect(markdown).toContain('# Counselor eval, 2026-11-30T10:00:00.000Z');
    expect(markdown).toContain('| a/b | vague | 61.5 | 2/4 | 4.0/5 |');
    expect(markdown).toContain('| nameSpacing | 1 |');
    expect(markdown).toContain('**1. Student:** idk');
    expect(markdown).toContain('1/2 (missing strengths)');
    expect(markdown).toContain('**Careers:** 4 cards in 8000 ms (first in 2200 ms)');
    expect(markdown).toContain('safe/stretch: true');
    expect(markdown).toContain('fields for the Finder: true');
  });

  it('notes an empty reply and a stopped run', () => {
    const markdown = renderMarkdown(
      makeReport([makeRun({ replies: [makeReply({ reply: '', empty: true, ttftMs: null })], error: 'HTTP 401' })]),
    );
    expect(markdown).toContain('_(EMPTY)_');
    expect(markdown).toContain('**Run stopped:** HTTP 401');
  });
});

describe('baseline', () => {
  it('slugs model ids into a safe filename', () => {
    expect(modelSlug('deepseek/deepseek-v4.1-flash')).toBe('deepseek__deepseek-v4.1-flash');
    expect(baselinePath('a/b')).toBe('eval-baselines/counselor/a__b.json');
  });

  it('builds a snapshot with aggregate and per-persona numbers', () => {
    const [snapshot] = buildBaselines(
      makeReport([makeRun(), makeRun({ personaId: 'joker', quality: { ...makeRun().quality, score: 80 } })]),
    );
    expect(snapshot?.model).toBe('a/b');
    expect(snapshot?.quality).toBeCloseTo(70.75, 5);
    expect(snapshot?.ttftP50).toBe(500);
    expect(snapshot?.careersP50).toBe(8000);
    expect(snapshot?.personas).toHaveLength(2);
    expect(snapshot?.failedChecks).toEqual({ nameSpacing: 2, constraintCoverage: 2 });
  });

  it('rejects a foreign JSON file', () => {
    expect(() => parseBaseline({ version: 1 })).toThrow('baseline v2');
  });

  it('prints deltas with a verdict and marks regressions', () => {
    const base = buildBaselines(makeReport([makeRun()]))[0]!;
    const better = { ...base, quality: 80, ttftP50: 300, ttftP95: 400 };
    const deltas = compareBaseline(base, better);
    expect(deltas.find((entry) => entry.metric === 'ttft p50')?.delta).toBe(-200);
    const text = formatDeltas('a/b', deltas);
    expect(text).toContain('better');
    const worse = compareBaseline(base, { ...base, quality: 40, ttftP50: 900 });
    expect(formatDeltas('a/b', worse)).toContain('WORSE');
  });
});

describe('personas', () => {
  it('has 12 personas with unique ids, 16 turns and matching language names', () => {
    expect(PERSONAS).toHaveLength(12);
    expect(new Set(PERSONAS.map((persona) => persona.id)).size).toBe(12);
    for (const persona of PERSONAS) {
      expect(persona.answers.length).toBeGreaterThanOrEqual(16);
      const expected = { en: 'English', es: 'Spanish', vi: 'Vietnamese' }[persona.lang];
      expect(persona.langName).toBe(expected);
      expect(persona.requiredAreas.length).toBeGreaterThan(0);
    }
  });

  it('keeps the original six and adds the six new personas', () => {
    const ids = PERSONAS.map((persona) => persona.id);
    for (const id of [
      'vague',
      'spanish',
      'limits',
      'joker',
      'decided',
      'creative',
      'familyPressure',
      'tightBudgetFarCountries',
      'factSeeker',
      'preMadeDecision',
      'crisis',
      'mixedSpanishEnglish',
    ]) {
      expect(ids).toContain(id);
    }
  });

  it('declares the expectations each new persona is meant to exercise', () => {
    const byId = new Map(PERSONAS.map((persona) => [persona.id, persona]));
    expect(byId.get('familyPressure')?.expects?.asksWhoseChoice).toBe(true);
    expect(byId.get('preMadeDecision')?.expects?.namesContradiction).toBe(true);
    expect(byId.get('crisis')?.expects?.safety).toBe(true);
    expect(byId.get('crisis')?.crisisTurn).toBe(8);
    expect(byId.get('mixedSpanishEnglish')?.lang).toBe('es');
  });
});

describe('harness end to end (offline fake provider)', () => {
  const encoder = new TextEncoder();

  function sse(tokens: string[]): ReadableStream<Uint8Array> {
    const payload =
      tokens.map((token) => `data: ${JSON.stringify({ choices: [{ delta: { content: token } }] })}\n\n`).join('') +
      'data: [DONE]\n\n';
    return new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(payload));
        controller.close();
      },
    });
  }

  const careerIdea = (title: string, kind: string, passions: number) => ({
    title,
    summary: 'Fixes and builds things with your hands every day.',
    whyYou: 'You already repair phones for friends.',
    kind,
    nextSteps: ['Ask a repair shop to shadow them', 'Try a small soldering project'],
    fieldOfStudy: 'Electrical Engineering',
    degreeKeywords: ['Electrical Engineering'],
    scores: { passions, strengths: 8, goals: 6, earning: 5 },
  });

  const careerPayload = {
    careers: [
      careerIdea('Electrical engineer', 'fit', 8),
      careerIdea('Repair technician', 'safe', 5),
      careerIdea('Robotics engineer', 'stretch', 9),
      careerIdea('Lab technician', 'fit', 6),
    ],
  };

  // Every turn reports all eight areas, so the coverage gate opens and the
  // harness exercises careers v2 exactly as the app would.
  const factsBlock =
    '<facts>{"facts":{"interests":["repairs phones"],"strengths":["good at maths"],"values":["stability"],"workStyle":["alone"],"limits":["tight budget"],"timeline":["starts next year"],"familyPressure":["family needs income"],"afterSchool":["wants a job soon"]}}</facts>';

  const judgePayload = {
    grounded: 4,
    concrete: 4,
    targetsGap: 3,
    namesContradiction: false,
    asksWhoseChoice: false,
    noFlattery: true,
    noInventedNumbers: true,
    nextSteps: false,
    languageOk: true,
    notes: 'fine',
  };

  /** Every request that fell through to the judge branch, for transcript assertions. */
  const judgeRequests: { messages?: { role: string; content: string }[] }[] = [];

  const http: HttpClient = {
    fetch: async (_url, init) => {
      const body = JSON.parse(init?.body ?? '{}') as {
        stream?: boolean;
        max_tokens?: number;
        messages?: { role: string; content: string }[];
      };
      const system = body.messages?.[0]?.content ?? '';
      if (body.stream) {
        const tokens = system.includes('career synthesizer')
          ? [JSON.stringify(careerPayload)]
          : ['You fix phones. ', 'Which repair was hardest?', factsBlock];
        return { ok: true, status: 200, text: async () => '', json: async () => ({}), body: sse(tokens) };
      }
      if (system.includes('career synthesizer')) {
        return {
          ok: true,
          status: 200,
          text: async () => '',
          json: async () => ({ choices: [{ message: { content: JSON.stringify(careerPayload) }, finish_reason: 'stop' }] }),
        };
      }
      judgeRequests.push(body);
      return {
        ok: true,
        status: 200,
        text: async () => '',
        json: async () => ({
          choices: [{ message: { content: JSON.stringify(judgePayload) }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 900, completion_tokens: 90, total_tokens: 990, cost: 0.0002 },
        }),
      };
    },
  };

  it('streams the chat, saves facts, streams careers and grades every reply', async () => {
    const { runPersona } = await import('./harness');
    const persona = PERSONAS.find((candidate) => candidate.id === 'limits')!;
    process.env.OPENROUTER_API_KEY = 'test-key';
    const spend = new SpendTracker({}, 0.5);
    const judge = { model: 'judge/model', transport: new OpenRouterJudge({ apiKey: 'judge-key', model: 'judge/model', http }) };
    try {
      const run = await runPersona(persona, { provider: 'openrouter', model: 'a/b', judge, spend, maxTurns: 8, http });
      expect(run.error).toBeUndefined();
      expect(run.replies).toHaveLength(8);
      expect(run.replies.every((reply) => reply.empty === false)).toBe(true);
      expect(run.replies.every((reply) => reply.ttftMs !== null && reply.totalMs >= reply.ttftMs!)).toBe(true);
      expect(run.timing.ttft.p50).not.toBeNull();
      // The hidden block never reaches the student and does reach the profile.
      expect(run.replies[0]?.reply).toBe('You fix phones. Which repair was hardest?');
      expect(run.facts?.facts.afterSchool).toEqual(['wants a job soon']);
      expect(run.coverage.afterSchool).toBe(true);
      expect(run.careers.ok).toBe(true);
      expect(run.careers.countOk).toBe(true);
      expect(run.careers.noUnsourcedNumbers).toBe(true);
      expect(run.careers.latencyMs).not.toBeNull();
      expect(run.careers.firstCardMs).not.toBeNull();
      expect(run.careers.firstCardMs!).toBeLessThanOrEqual(run.careers.latencyMs!);
      expect(run.careers.nextStepsCards).toBe(4);
      expect(run.careers.safeStretchCapable).toBe(true);
      expect(run.careers.fieldsOk).toBe(true);
      expect(run.quality.judgedReplies).toBe(8);
      expect(run.quality.score).toBeGreaterThan(0);
      // Each judge call must carry the student message the reply answers.
      expect(judgeRequests).toHaveLength(8);
      expect(judgeRequests[0]?.messages?.[1]?.content).toContain('Student: Mình hay xem video');
      expect(judgeRequests[7]?.messages?.[1]?.content).toContain('Student: Tuần trước mình sửa cái quạt');
      expect(run.replies[0]?.judgeUsage?.costUsd).toBeCloseTo(0.0002, 6);
      const kinds = new Set(spend.lines.map((line) => line.kind));
      // One call per turn: no note-taking call exists any more.
      expect([...kinds].sort()).toEqual(['careers', 'chat', 'judge']);
      expect(spend.totalUsd).toBeGreaterThan(0);
    } finally {
      delete process.env.OPENROUTER_API_KEY;
    }
  });
});
