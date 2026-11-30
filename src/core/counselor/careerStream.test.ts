import { describe, expect, it } from 'bun:test';
import { CareerStream } from './careerStream';

const careers = {
  careers: [
    { title: 'A', summary: 'First card.', whyYou: 'You said so.' },
    { title: 'B {with} braces', summary: 'Second, with a "quote" and a } inside.', whyYou: 'Braces { } in strings.' },
    { title: 'C', summary: 'Third card.', whyYou: 'Backslash \\ and "quote".' },
  ],
};

describe('CareerStream', () => {
  it('reads every card when the JSON arrives in small pieces', () => {
    const raw = JSON.stringify(careers);
    for (const size of [1, 3, 7, 64]) {
      const stream = new CareerStream();
      const out: unknown[] = [];
      for (let at = 0; at < raw.length; at += size) out.push(...stream.push(raw.slice(at, at + size)));
      out.push(...stream.finish());
      expect(out.map((card) => (card as { title: string }).title)).toEqual(careers.careers.map((card) => card.title));
    }
  });

  it('skips a fence or prose before the array', () => {
    const stream = new CareerStream();
    const out = stream.push('Here you go:\n```json\n' + JSON.stringify(careers));
    expect(out).toHaveLength(3);
  });

  it('keeps the cards that fully arrived when the stream is cut off', () => {
    const raw = JSON.stringify(careers);
    const cut = raw.slice(0, raw.indexOf('Third card') + 4);
    const stream = new CareerStream();
    const out = [...stream.push(cut), ...stream.finish()];
    expect(out.map((card) => (card as { title: string }).title)).toEqual(['A', 'B {with} braces']);
  });

  it('never reports a half-written object as a card', () => {
    const stream = new CareerStream();
    expect(stream.push('{"careers":[{"title":"A","summ')).toEqual([]);
    expect(stream.push('ary":"First card."')).toEqual([]);
    expect(stream.push('}')).toHaveLength(1);
  });

  it('stops reading once the text cannot be the array any more', () => {
    const stream = new CareerStream();
    expect(stream.push('{"careers":[]')).toEqual([]);
    expect(stream.push(' ,{"title":"late"}')).toEqual([]);
  });
});
