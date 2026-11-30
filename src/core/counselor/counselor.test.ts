import { describe, expect, it } from 'bun:test';
import type { Profile, Provider } from '../contracts';
import { StaticProfile, StaticSettings } from '../adapters/env';
import { InMemoryCounselorStore } from '../adapters/memory';
import type { HttpClient, HttpRequestInit, HttpResponseLike } from '../ports';
import { COUNSELOR_AREAS, emptyAreaFacts, toCounselorFacts } from './facts';
import { Counselor, NO_REPLY_MESSAGE, recentTurns } from './index';

const baseProfile: Profile = {
  name: 'Ana',
  primaryLang: 'en',
  uiLang: 'en',
  languages: [{ lang: 'en', level: 'C1' }],
  program: 'IB',
};

function completedProfile(): Profile {
  const facts = emptyAreaFacts();
  for (const area of COUNSELOR_AREAS) facts[area] = [`something about ${area}`];
  return { ...baseProfile, counselorFacts: toCounselorFacts(facts) };
}

const careerIdea = (title: string, kind: 'safe' | 'fit' | 'stretch', passions: number) => ({
  title,
  summary: `Day to day work as a ${title}.`,
  whyYou: 'You said you like building things and solving problems.',
  kind,
  nextSteps: ['Talk to someone doing it', 'Try a small project'],
  fieldOfStudy: 'Computer Science',
  degreeKeywords: ['Computer Science', 'Software Engineering'],
  scores: { passions, strengths: 7, goals: 7, earning: 6 },
});

const careersJson = JSON.stringify({
  careers: [
    careerIdea('Software engineer', 'fit', 8),
    careerIdea('Support technician', 'safe', 5),
    careerIdea('Research engineer', 'stretch', 9),
  ],
});

const chatReply =
  'That sounds meaningful. What draws you to it?' +
  '<facts>{"facts":{"interests":["likes building things"],"limits":["needs a scholarship"]}}</facts>';

/** The text of a message whose content may be a string or cacheable text parts. */
function contentText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return '';
  return value
    .map((part) => (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string'
      ? (part as { text: string }).text
      : ''))
    .join('');
}

class FakeHttp implements HttpClient {
  calls = 0;
  systems: string[] = [];
  requests: { system: string; user: string }[] = [];
  histories: { role: string; content: unknown }[][] = [];
  chatContent = chatReply;
  careersContent: string | null = careersJson;

  async fetch(_url: string, init?: HttpRequestInit): Promise<HttpResponseLike> {
    this.calls++;
    const body = JSON.parse(init?.body ?? '{}') as { messages?: { role: string; content: unknown }[] };
    const system = contentText(body.messages?.[0]?.content);
    this.systems.push(system);
    this.histories.push(body.messages ?? []);
    this.requests.push({ system, user: contentText(body.messages?.at(-1)?.content) });
    const content = system.includes('career synthesizer')
      ? (this.careersContent ?? careersJson)
      : this.chatContent;
    const payload = JSON.stringify({ choices: [{ message: { content } }] });
    return { ok: true, status: 200, text: async () => payload, json: async () => JSON.parse(payload) as unknown };
  }
}

function deps(http: HttpClient, store: InMemoryCounselorStore, profile: Profile = completedProfile()) {
  return {
    http,
    secrets: {
      get: async (provider: Provider) => (provider === 'openrouter' ? 'test-key' : null),
    },
    settings: new StaticSettings('test-model'),
    profile: new StaticProfile(profile),
    counselorStore: store,
  };
}

describe('Counselor send (one call per turn)', () => {
  it('starts a session with the preferred provider', async () => {
    const store = new InMemoryCounselorStore();
    const counselor = new Counselor(deps(new FakeHttp(), store), store);
    const { sessionId } = await counselor.start();
    expect(sessionId).toBe(1);
    expect((await store.getSession(sessionId))?.provider).toBe('openrouter');
  });

  it('makes exactly one provider call per turn and strips the hidden block', async () => {
    const store = new InMemoryCounselorStore();
    const http = new FakeHttp();
    const counselor = new Counselor(deps(http, store), store);
    const { sessionId } = await counselor.start();

    const tokens: string[] = [];
    const reply = await counselor.send(sessionId, 'I love building things.', (token) => tokens.push(token));

    expect(http.calls).toBe(1);
    expect(reply).toBe('That sounds meaningful. What draws you to it?');
    expect(reply).not.toContain('<facts>');
    expect(tokens.join('')).toContain('<facts>');
    expect(await store.listMessages(sessionId)).toEqual([
      { role: 'user', content: 'I love building things.' },
      { role: 'assistant', content: 'That sounds meaningful. What draws you to it?' },
    ]);
  });

  it('writes the facts from the same reply to the profile', async () => {
    const store = new InMemoryCounselorStore();
    const writable = new StaticProfile(baseProfile);
    const counselor = new Counselor({ ...deps(new FakeHttp(), store), profile: writable }, store);
    const { sessionId } = await counselor.start();
    await counselor.send(sessionId, 'I love building things.');
    const saved = await writable.get();
    expect(saved?.counselorFacts?.facts.interests).toEqual(['likes building things']);
    expect(saved?.counselorFacts?.facts.limits).toEqual(['needs a scholarship']);
    expect(saved?.counselorFacts?.covered).toContain('interests');
    expect(saved?.counselorFacts?.covered).not.toContain('values');
  });

  it('keeps the previous facts when the hidden JSON is malformed', async () => {
    const store = new InMemoryCounselorStore();
    const http = new FakeHttp();
    http.chatContent = 'Good point. What else?' + '<facts>{not json}</facts>';
    const writable = new StaticProfile(completedProfile());
    const counselor = new Counselor({ ...deps(http, store), profile: writable }, store);
    const { sessionId } = await counselor.start();
    const before = (await writable.get())?.counselorFacts;
    const reply = await counselor.send(sessionId, 'Hmm.');
    expect(reply).toBe('Good point. What else?');
    expect((await writable.get())?.counselorFacts).toBe(before);
  });

  it('keeps the cached system prefix stable and puts facts and gaps in the trailing note', async () => {
    const store = new InMemoryCounselorStore();
    const http = new FakeHttp();
    const writable = new StaticProfile(baseProfile);
    const counselor = new Counselor({ ...deps(http, store), profile: writable }, store);
    const { sessionId } = await counselor.start();
    await counselor.send(sessionId, 'I love building things.');
    await counselor.send(sessionId, 'Mostly robots.');
    expect(http.systems[0]).toBe(http.systems[1]);
    expect(http.requests[0]?.user).toContain('Interests: (nothing yet)');
    expect(http.requests[0]?.user).toContain('Do not wrap up yet');
    expect(http.requests[1]?.user).toContain('Interests: likes building things');
    expect(http.requests[0]?.user).not.toContain('Student answers so far');
    // History is append-only and never carries the block.
    const second = http.histories[1] ?? [];
    expect(second).toHaveLength(5); // system, answer 1, reply 1, answer 2, context
    expect(contentText(second[2]!.content)).toBe('That sounds meaningful. What draws you to it?');
    expect(contentText(second[3]!.content)).toBe('Mostly robots.');
  });

  it('retries once and never stores an empty reply', async () => {
    const store = new InMemoryCounselorStore();
    const http = new FakeHttp();
    http.chatContent = '';
    const counselor = new Counselor(deps(http, store), store);
    const { sessionId } = await counselor.start();
    await expect(counselor.send(sessionId, 'Hi')).rejects.toThrow(NO_REPLY_MESSAGE);
    expect(http.calls).toBe(2);
    expect(await store.listMessages(sessionId)).toEqual([{ role: 'user', content: 'Hi' }]);
  });

  it('tells the model which areas it just asked about and when to let one go', async () => {
    const store = new InMemoryCounselorStore();
    const http = new FakeHttp();
    http.chatContent =
      'When do you finish school?' +
      '<facts>{"facts":{},"asked":["timeline"]}</facts>';
    const writable = new StaticProfile(baseProfile);
    const counselor = new Counselor({ ...deps(http, store), profile: writable }, store);
    const { sessionId } = await counselor.start();
    await counselor.send(sessionId, 'I like building things.');
    await counselor.send(sessionId, 'Mostly robots.');
    await counselor.send(sessionId, 'I do not know.');
    expect(http.requests[1]?.user).toContain('Your last couple of questions were about: timeline');
    expect(http.requests[2]?.user).toContain('let these go for good: timeline');
  });

  it('keeps recent history starting with the student', () => {
    const turns = recentTurns([
      { role: 'assistant' },
      { role: 'user' },
      { role: 'assistant' },
    ]);
    expect(turns[0]!.role).toBe('user');
  });
});

describe('Careers v2', () => {
  it('refuses before every checklist area is covered', async () => {
    const store = new InMemoryCounselorStore();
    const counselor = new Counselor(deps(new FakeHttp(), store, baseProfile), store);
    const { sessionId } = await counselor.start();
    await expect(
      counselor.careers(sessionId, { passions: 5, strengths: 5, goals: 5, earning: 5 }),
    ).rejects.toThrow('Still open');
  });

  it('generates 3–5 cards with kinds, next steps, English fields and the computed fit', async () => {
    const store = new InMemoryCounselorStore();
    const counselor = new Counselor(deps(new FakeHttp(), store), store);
    const { sessionId } = await counselor.start();
    await store.addMessage(sessionId, { role: 'user', content: 'I like building things.' });

    const cards = await counselor.careers(sessionId, { passions: 10, strengths: 5, goals: 7, earning: 3 });

    expect(cards).toHaveLength(3);
    expect(cards.every((card) => card.id.length > 0)).toBe(true);
    expect(cards.every((card) => card.saved === false)).toBe(true);
    expect(cards.map((card) => card.kind).sort()).toEqual(['fit', 'safe', 'stretch']);
    expect(cards.every((card) => card.nextSteps.length === 2)).toBe(true);
    expect(cards.every((card) => card.fieldOfStudy === 'Computer Science')).toBe(true);
    expect(cards.every((card) => card.batch === 1)).toBe(true);
    // Ordered by the weighted fit, highest first.
    expect(cards.map((card) => card.overall)).toEqual([...cards.map((card) => card.overall)].sort((a, b) => b - a));
    expect((await store.listCareerIdeas(sessionId)).length).toBe(3);
    expect((await store.getSession(sessionId))?.weights?.passions).toBe(10);
  });

  it('streams each card through onIdea before the call resolves', async () => {
    const store = new InMemoryCounselorStore();
    const counselor = new Counselor(deps(new FakeHttp(), store), store);
    const { sessionId } = await counselor.start();
    const seen: string[] = [];
    let resolved = false;
    const pending = counselor
      .careers(sessionId, { passions: 5, strengths: 5, goals: 5, earning: 5 }, {
        onIdea: (idea) => seen.push(idea.id),
      })
      .finally(() => {
        resolved = true;
      });
    const cards = await pending;
    expect(resolved).toBe(true);
    expect(seen.sort()).toEqual(cards.map((card) => card.id).sort());
  });

  it('passes the previous batch and the reactions into the refinement prompt', async () => {
    const store = new InMemoryCounselorStore();
    const http = new FakeHttp();
    const counselor = new Counselor(deps(http, store), store);
    const { sessionId } = await counselor.start();
    const previous = [
      {
        id: '7',
        title: 'Game designer',
        summary: 'Designs games.',
        whyYou: 'You said so.',
        kind: 'fit' as const,
        facts: null,
        nextSteps: ['x'],
        fieldOfStudy: 'Game Design',
        degreeKeywords: ['Game Design'],
        fitBreakdown: {},
        overall: 70,
        batch: 1,
        saved: false,
      },
    ];
    await counselor.careers(sessionId, { passions: 5, strengths: 5, goals: 5, earning: 5 }, {
      previous,
      reactions: [{ careerId: '7', reaction: 'not_for_me', why: 'too much maths' }],
    });
    const careersRequest = http.requests.find((request) => request.system.includes('career synthesizer'));
    expect(careersRequest?.user).toContain('Game designer (fit)');
    expect(careersRequest?.user).toContain('not for me (too much maths)');
  });
});
