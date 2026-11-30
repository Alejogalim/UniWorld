import { describe, expect, it } from 'bun:test';
import type { CounselorNotes, Profile, Provider } from '../contracts';
import { StaticProfile, StaticSettings } from '../adapters/env';
import { InMemoryCounselorStore } from '../adapters/memory';
import type { HttpClient, HttpRequestInit, HttpResponseLike } from '../ports';
import { NOTES_RECENT_MESSAGES } from '../config';
import { Counselor, NO_REPLY_MESSAGE, recentTurns } from './index';

const profile: Profile = {
  name: 'Ana',
  primaryLang: 'en',
  uiLang: 'en',
  languages: [{ lang: 'en', level: 'C1' }],
  program: 'IB',
};

const careersJson = JSON.stringify({
  careers: [
    {
      title: 'Software engineer',
      summary: 'Build software products for people.',
      whyYou: 'You said you enjoy solving problems and making things.',
      degreeKeywords: ['Computer Science'],
      scores: { passions: 9, strengths: 8, goals: 8, earning: 8 },
    },
    {
      title: 'Product designer',
      summary: 'Design products that people use.',
      whyYou: 'You said you like making things and helping people.',
      degreeKeywords: ['Design'],
      scores: { passions: 8, strengths: 8, goals: 7, earning: 6 },
    },
    {
      title: 'Data analyst',
      summary: 'Find patterns in data.',
      whyYou: 'You said you enjoy patterns and problem solving.',
      degreeKeywords: ['Data Science'],
      scores: { passions: 7, strengths: 8, goals: 8, earning: 7 },
    },
  ],
});

const notesJson = JSON.stringify({
  interests: ['builds robots', 'b', 'c', 'd', 'e', 'f'],
  strengths: ['fixes things'],
  values: null,
  workStyle: [],
  limits: [],
  gaps: ['values', 'money'],
});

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
  /** Every request's messages, for prefix/history assertions. */
  histories: { role: string; content: unknown }[][] = [];

  async fetch(_url: string, init?: HttpRequestInit): Promise<HttpResponseLike> {
    this.calls++;
    const body = JSON.parse(init?.body ?? '{}') as {
      messages?: { role: string; content: unknown }[];
    };
    const system = contentText(body.messages?.[0]?.content);
    this.systems.push(system);
    this.histories.push(body.messages ?? []);
    this.requests.push({ system, user: contentText(body.messages?.at(-1)?.content) });
    const content = system.includes('career synthesizer')
      ? careersJson
      : system.includes('counselor note-taker')
        ? notesJson
        : 'That sounds meaningful. What draws you to it?';
    const payload = JSON.stringify({ choices: [{ message: { content } }] });
    return {
      ok: true,
      status: 200,
      text: async () => payload,
      json: async () => JSON.parse(payload) as unknown,
    };
  }
}

function deps(http: HttpClient, store: InMemoryCounselorStore) {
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

describe('Counselor', () => {
  it('starts a session with the preferred provider', async () => {
    const store = new InMemoryCounselorStore();
    const counselor = new Counselor(deps(new FakeHttp(), store), store);
    const { sessionId } = await counselor.start();
    expect(sessionId).toBe(1);
    expect((await store.getSession(sessionId))?.provider).toBe('openrouter');
  });

  it('persists the student message and the assistant reply', async () => {
    const store = new InMemoryCounselorStore();
    const counselor = new Counselor(deps(new FakeHttp(), store), store);
    const { sessionId } = await counselor.start();

    const tokens: string[] = [];
    const reply = await counselor.send(sessionId, 'I love building things.', (token) =>
      tokens.push(token),
    );

    expect(reply).toContain('What draws you to it');
    expect(tokens.join('')).toBe(reply);
    const messages = await store.listMessages(sessionId);
    expect(messages).toEqual([
      { role: 'user', content: 'I love building things.' },
      { role: 'assistant', content: reply },
    ]);
  });

  it('keeps the cached system prefix stable and counts answers in the trailing context', async () => {
    const store = new InMemoryCounselorStore();
    const http = new FakeHttp();
    const counselor = new Counselor(deps(http, store), store);
    const { sessionId } = await counselor.start();
    await counselor.send(sessionId, 'I love building things.');
    await counselor.send(sessionId, 'Mostly robots.');
    // Same prefix every turn: this is what makes provider-side caching possible.
    expect(http.systems[0]).toBe(http.systems[1]);
    expect(http.requests[0]?.user).toContain('Student answers so far: 1.');
    expect(http.requests[1]?.user).toContain('Student answers so far: 2.');
  });

  it('strips older intake frames but keeps the frame of the answer being sent', async () => {
    const store = new InMemoryCounselorStore();
    const http = new FakeHttp();
    const counselor = new Counselor(deps(http, store), store);
    const { sessionId } = await counselor.start();
    const frame = (n: number, answer: string) =>
      `[intake ${n}/6] Topic: "Question ${n}"\nAnswer: ${answer}\n(Follow-up allowed: yes. Next topic: "Question ${n + 1}")`;

    await counselor.send(sessionId, frame(1, 'Video games'));
    await counselor.send(sessionId, frame(2, 'My grandma'));

    const second = http.histories[1] ?? [];
    // [system, answer 1, reply 1, answer 2 (framed), context]
    expect(second).toHaveLength(5);
    expect(contentText(second[1]!.content)).toBe('Video games');
    expect(second[2]!.role).toBe('assistant');
    expect(contentText(second[3]!.content)).toContain('[intake 2/6]');
    expect(contentText(second[3]!.content)).toContain('My grandma');
  });

  it('generates and stores 3-5 career paths with weighted fits', async () => {
    const store = new InMemoryCounselorStore();
    const counselor = new Counselor(deps(new FakeHttp(), store), store);
    const { sessionId } = await counselor.start();
    for (let i = 0; i < 8; i++) {
      await store.addMessage(sessionId, { role: 'user', content: `Answer ${i}` });
    }

    const careers = await counselor.careers(sessionId, {
      passions: 10,
      strengths: 5,
      goals: 7,
      earning: 3,
    });

    expect(careers).toHaveLength(3);
    expect(careers.every((career) => career.id > 0)).toBe(true);
    expect(careers.every((career) => career.saved === false)).toBe(true);
    expect(careers[0]!.fitBreakdown.overall).toBeGreaterThan(0);
    expect((await store.listCareers(sessionId)).length).toBe(3);
    expect((await store.getSession(sessionId))?.weights?.passions).toBe(10);
  });

  it('refuses career ideas before enough student messages', async () => {
    const store = new InMemoryCounselorStore();
    const counselor = new Counselor(deps(new FakeHttp(), store), store);
    const { sessionId } = await counselor.start();
    await expect(
      counselor.careers(sessionId, { passions: 5, strengths: 5, goals: 5, earning: 5 }),
    ).rejects.toThrow('Keep chatting');
  });

  it('updates the running notes and feeds them to the next reply', async () => {
    const store = new InMemoryCounselorStore();
    const http = new FakeHttp();
    const counselor = new Counselor(deps(http, store), store);
    const { sessionId } = await counselor.start();
    expect(await counselor.updateNotes(sessionId)).toBeNull();
    expect(http.calls).toBe(0);

    await counselor.send(sessionId, 'I love building robots.');
    const notes = await counselor.updateNotes(sessionId);
    expect(notes?.interests).toHaveLength(4);
    expect(notes?.values).toEqual([]);
    expect(notes?.gaps).toEqual(['values']);
    expect(await store.getNotes(sessionId)).toEqual(notes);

    await counselor.send(sessionId, 'Mostly at home.');
    expect(http.requests.at(-1)?.user).toContain('Interests: builds robots');
  });

  it('keeps chatting when the notes cannot be read', async () => {
    class BrokenNotesStore extends InMemoryCounselorStore {
      async getNotes(_sessionId: number): Promise<CounselorNotes | null> {
        throw new Error('no such column: notes_json');
      }
    }
    const store = new BrokenNotesStore();
    const counselor = new Counselor(deps(new FakeHttp(), store), store);
    const { sessionId } = await counselor.start();
    expect(await counselor.send(sessionId, 'Hello')).toContain('What draws you');
  });

  it('gives career synthesis a transcript without frames or tags', async () => {
    const store = new InMemoryCounselorStore();
    const http = new FakeHttp();
    const counselor = new Counselor(deps(http, store), store);
    const { sessionId } = await counselor.start();
    await store.addMessage(sessionId, {
      role: 'user',
      content: '[intake 2/6] Topic: "Who do you admire?"\nAnswer: My gran\n(Follow-up allowed: yes. Next topic: "What are you good at?")',
    });
    await store.addMessage(sessionId, { role: 'assistant', content: 'She sounds strong. What are you good at?<next/>' });
    for (let i = 0; i < 7; i++) await store.addMessage(sessionId, { role: 'user', content: `Answer ${i}` });

    await counselor.careers(sessionId, { passions: 5, strengths: 5, goals: 5, earning: 5 });
    const request = http.requests.find((r) => r.system.includes('career synthesizer'));
    expect(request?.user).toContain('Student: My gran');
    expect(request?.user).toContain('Counselor: She sounds strong. What are you good at?');
    expect(request?.user).not.toContain('[intake');
    expect(request?.user).not.toContain('<next/>');
  });
});

describe('recentTurns', () => {
  it('keeps the last 40 turns unchanged when they start with the student', () => {
    const turns = Array.from({ length: 50 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: String(i),
    }));
    const recent = recentTurns(turns);
    expect(recent).toHaveLength(40);
    expect(recent[0]!.role).toBe('user');
  });

  it('drops a leading assistant turn left by the window', () => {
    // 41 turns starting with the student: the last 40 start on an assistant reply.
    const turns = Array.from({ length: 41 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: String(i),
    }));
    const recent = recentTurns(turns);
    expect(recent).toHaveLength(39);
    expect(recent[0]).toEqual({ role: 'user', content: '2' });
  });

  it('returns nothing when there are only assistant turns', () => {
    expect(recentTurns([{ role: 'assistant' }, { role: 'assistant' }])).toEqual([]);
  });
});

describe('NOTES_RECENT_MESSAGES', () => {
  it('sees half the chat-history window so corrections reach the notes', () => {
    expect(NOTES_RECENT_MESSAGES).toBe(20);
  });
});

class SequenceHttp implements HttpClient {
  readonly bodies: Record<string, unknown>[] = [];

  constructor(private readonly replies: (() => HttpResponseLike)[]) {}

  async fetch(_url: string, init?: HttpRequestInit): Promise<HttpResponseLike> {
    this.bodies.push(JSON.parse(init?.body ?? '{}') as Record<string, unknown>);
    const reply = this.replies[Math.min(this.bodies.length - 1, this.replies.length - 1)]!;
    return reply();
  }
}

function jsonReply(content: string, finishReason = 'stop'): HttpResponseLike {
  const payload = { choices: [{ message: { content }, finish_reason: finishReason }] };
  return {
    ok: true,
    status: 200,
    text: async () => JSON.stringify(payload),
    json: async () => payload,
  };
}

function streamReply(content: string, finishReason: string): HttpResponseLike {
  const text = `data: ${JSON.stringify({
    choices: [{ delta: { content }, finish_reason: finishReason }],
  })}\n\ndata: [DONE]\n\n`;
  return {
    ok: true,
    status: 200,
    text: async () => text,
    json: async () => ({}),
    body: new Response(text).body,
  };
}

describe('Counselor reply guard (plan 43)', () => {
  it('retries once when the streamed reply is cut off and stores the complete retry', async () => {
    const store = new InMemoryCounselorStore();
    const http = new SequenceHttp([
      () => streamReply('That sounds', 'length'),
      () => jsonReply('That sounds meaningful. What draws you to it?'),
    ]);
    const counselor = new Counselor(deps(http, store), store);
    const { sessionId } = await counselor.start();

    const tokens: string[] = [];
    const reply = await counselor.send(sessionId, 'I love building things.', (token) =>
      tokens.push(token),
    );

    expect(reply).toBe('That sounds meaningful. What draws you to it?');
    // The retry is not streamed: the first text is already on screen.
    expect(tokens).toEqual(['That sounds']);
    expect(http.bodies).toHaveLength(2);
    const messages = await store.listMessages(sessionId);
    expect(messages.at(-1)).toEqual({ role: 'assistant', content: reply });
  });

  it('never stores an empty reply', async () => {
    const store = new InMemoryCounselorStore();
    const http = new SequenceHttp([() => jsonReply(''), () => jsonReply('')]);
    const counselor = new Counselor(deps(http, store), store);
    const { sessionId } = await counselor.start();

    await expect(counselor.send(sessionId, 'Hello')).rejects.toThrow(NO_REPLY_MESSAGE);
    const messages = await store.listMessages(sessionId);
    expect(messages.some((message) => message.role === 'assistant')).toBe(false);
  });

  it('surfaces an abort instead of storing a partial reply', async () => {
    const store = new InMemoryCounselorStore();
    const http = new SequenceHttp([() => streamReply('Par', 'stop')]);
    const counselor = new Counselor(deps(http, store), store);
    const { sessionId } = await counselor.start();
    const controller = new AbortController();
    controller.abort();

    await expect(
      counselor.send(sessionId, 'Hello', undefined, { signal: controller.signal }),
    ).rejects.toBeDefined();
    const messages = await store.listMessages(sessionId);
    expect(messages.some((message) => message.role === 'assistant')).toBe(false);
  });
});
