import { describe, expect, test } from 'bun:test';
import { watchPixelRatio } from './dpr';

/** A stand-in for MediaQueryList: its `change` event is fired by hand. */
class FakeQuery {
  private listeners: (() => void)[] = [];

  constructor(readonly media: string) {}

  addEventListener(_type: string, listener: () => void): void {
    this.listeners.push(listener);
  }

  removeEventListener(_type: string, listener: () => void): void {
    this.listeners = this.listeners.filter((registered) => registered !== listener);
  }

  /** Fires every listener once, the way `{ once: true }` behaves. */
  fire(): void {
    const listeners = this.listeners;
    this.listeners = [];
    for (const listener of listeners) listener();
  }

  get armed(): boolean {
    return this.listeners.length > 0;
  }
}

function fakeDisplay(ratios: number[]) {
  const queries: FakeQuery[] = [];
  let current = 0;
  const host = {
    get devicePixelRatio() {
      return ratios[current];
    },
    matchMedia(query: string) {
      const fake = new FakeQuery(query);
      queries.push(fake);
      return fake as unknown as MediaQueryList;
    },
  };
  return {
    host,
    queries,
    switchTo: (index: number) => {
      current = index;
    },
  };
}

describe('pixel ratio watcher', () => {
  test('arms a resolution query at the current ratio', () => {
    const display = fakeDisplay([1, 2]);
    const stop = watchPixelRatio(display.host, () => {});
    expect(display.queries).toHaveLength(1);
    expect(display.queries[0].media).toBe('(resolution: 1dppx)');
    expect(display.queries[0].armed).toBe(true);
    stop();
  });

  test('a ratio change re-arms at the new ratio and reports once', () => {
    const display = fakeDisplay([1, 2, 1]);
    let changes = 0;
    const stop = watchPixelRatio(display.host, () => {
      changes += 1;
    });

    display.switchTo(1);
    display.queries[0].fire();
    expect(changes).toBe(1);
    expect(display.queries).toHaveLength(2);
    expect(display.queries[1].media).toBe('(resolution: 2dppx)');

    // The old query is spent: firing it again is not a second change.
    display.queries[0].fire();
    expect(changes).toBe(1);

    display.switchTo(2);
    display.queries[1].fire();
    expect(changes).toBe(2);
    expect(display.queries[2].media).toBe('(resolution: 1dppx)');
    stop();
  });

  test('stopping detaches the live query', () => {
    const display = fakeDisplay([1, 2]);
    let changes = 0;
    const stop = watchPixelRatio(display.host, () => {
      changes += 1;
    });
    stop();
    expect(display.queries[0].armed).toBe(false);
    display.switchTo(1);
    display.queries[0].fire();
    expect(changes).toBe(0);
  });

  test('fractional ratios keep their exact value', () => {
    const display = fakeDisplay([1.25]);
    const stop = watchPixelRatio(display.host, () => {});
    expect(display.queries[0].media).toBe('(resolution: 1.25dppx)');
    stop();
  });

  test('a zero ratio falls back to 1dppx', () => {
    const display = fakeDisplay([0]);
    const stop = watchPixelRatio(display.host, () => {});
    expect(display.queries[0].media).toBe('(resolution: 1dppx)');
    stop();
  });
});
