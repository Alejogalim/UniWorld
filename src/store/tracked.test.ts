import { beforeEach, describe, expect, it, mock } from 'bun:test';

/** Keep the real module's other exports (Channel and friends): only `invoke` is faked. */
const tauri = await import('@tauri-apps/api/core');

type Args = Record<string, unknown>;
type Handler = (args: Args) => unknown;

/** A write that waits until the test rejects it, so concurrent local changes can happen first. */
let pendingWrite: { reject: (err: Error) => void } | null = null;
const calls: { command: string; args: Args }[] = [];
let handlers: Record<string, Handler> = {};

mock.module('@tauri-apps/api/core', () => ({
  ...tauri,
  invoke: async (command: string, args: Args = {}): Promise<unknown> => {
    calls.push({ command, args });
    const handler = handlers[command];
    if (!handler) throw new Error(`unexpected command ${command}`);
    return handler(args);
  },
}));

const { useTracked } = await import('./tracked');

/** A write handler that never settles until the test rejects it. */
function slowWrite(): Handler {
  return () =>
    new Promise((_resolve, reject) => {
      pendingWrite = { reject };
    });
}

async function writeStarted(): Promise<{ reject: (err: Error) => void }> {
  while (!pendingWrite) await new Promise((resolve) => setTimeout(resolve, 0));
  return pendingWrite;
}

function row(id: number, notes = '') {
  return {
    id,
    rorId: `https://ror.org/00000000${id}`,
    name: `Uni ${id}`,
    city: null,
    countryCode: 'ES',
    programName: 'BSc Law',
    detailProgram: null,
    status: 'considering' as const,
    deadline: null,
    deadlineFact: null,
    checkedAt: null,
    requiredExams: [],
    language: null,
    notes,
    addedAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    row: null,
    key: null,
  };
}

/** A `tracked_uni` row as the Rust store returns it. */
function storedRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 9,
    ror_id: 'https://ror.org/009',
    name: 'Uni Nine',
    city: null,
    country_code: 'DE',
    program_name: 'BSc Physics',
    detail_program: null,
    status: 'considering',
    deadline: '2027-09-15',
    deadline_fact_json: JSON.stringify({
      value: '15 September 2027',
      sourceUrl: 'https://uni.example',
      quote: 'Deadline 15 September 2027',
    }),
    checked_at: '2026-11-25',
    required_exams_json: '[]',
    language: null,
    notes: '',
    added_at: '2026-11-01',
    updated_at: '2026-11-25',
    programme_row_json: null,
    programme_key: null,
    ...overrides,
  };
}

beforeEach(() => {
  pendingWrite = null;
  calls.length = 0;
  handlers = {};
});

describe('tracked store rollback', () => {
  beforeEach(() => {
    useTracked.setState({ items: [row(1), row(2), row(3)], loaded: true });
  });

  it('restores only the failed row when an update is rejected', async () => {
    handlers.db_tracked_update = slowWrite();
    const pending = useTracked.getState().update(2, { notes: 'mine' });
    const write = await writeStarted();
    // Another row changes while the write is still pending.
    useTracked.setState((s) => ({ items: s.items.map((i) => (i.id === 3 ? { ...i, notes: 'theirs' } : i)) }));
    write.reject(new Error('disk full'));

    await expect(pending).rejects.toThrow('disk full');
    const items = useTracked.getState().items;
    expect(items.find((i) => i.id === 2)?.notes).toBe('');
    expect(items.find((i) => i.id === 3)?.notes).toBe('theirs');
    // The write carried the whole editable row plus the new timestamp.
    const sent = calls.at(-1)?.args.input as Record<string, unknown>;
    expect(sent.id).toBe(2);
    expect(sent.notes).toBe('mine');
  });

  it('puts a removed row back at its old position when the delete is rejected', async () => {
    handlers.db_tracked_delete = slowWrite();
    const pending = useTracked.getState().remove(2);
    expect(useTracked.getState().items.map((i) => i.id)).toEqual([1, 3]);
    const write = await writeStarted();
    // A row added meanwhile must survive the rollback.
    useTracked.setState((s) => ({ items: [...s.items, row(4)] }));
    write.reject(new Error('locked'));

    await expect(pending).rejects.toThrow('locked');
    expect(useTracked.getState().items.map((i) => i.id)).toEqual([1, 2, 3, 4]);
    expect(calls.at(-1)).toEqual({ command: 'db_tracked_delete', args: { id: 2 } });
  });
});

describe('tracked facts', () => {
  it('round-trips deadlineFact and checkedAt through add and update', async () => {
    handlers.db_tracked_list = () => [storedRow()];
    handlers.db_tracked_add = () => storedRow({ id: 10, ror_id: 'https://ror.org/010', program_name: 'BSc Law' });
    handlers.db_tracked_update = () => null;

    await useTracked.getState().load();
    const loaded = useTracked.getState().items[0];
    expect(loaded.deadlineFact).toEqual({
      value: '15 September 2027',
      sourceUrl: 'https://uni.example',
      quote: 'Deadline 15 September 2027',
    });
    expect(loaded.checkedAt).toBe('2026-11-25');

    // add carries a fact into the payload
    calls.length = 0;
    const added = await useTracked.getState().add({
      rorId: 'https://ror.org/010',
      name: 'Uni Ten',
      city: null,
      countryCode: 'ES',
      programName: 'BSc Law',
      deadline: null,
      deadlineFact: { value: 'Fall 2027', sourceUrl: 'https://b.example', quote: 'Fall 2027' },
      checkedAt: '2026-11-20',
      requiredExams: [],
      language: null,
    });
    const insert = calls.find((call) => call.command === 'db_tracked_add')?.args.input as Record<string, unknown>;
    expect(insert.deadlineFactJson).toBe(
      JSON.stringify({ value: 'Fall 2027', sourceUrl: 'https://b.example', quote: 'Fall 2027' }),
    );
    expect(insert.checkedAt).toBe('2026-11-20');
    expect(insert.requiredExamsJson).toBe('[]');
    expect(added.id).toBe(10);

    // update replaces the fact
    calls.length = 0;
    await useTracked.getState().update(9, { deadlineFact: null, checkedAt: null });
    const update = calls.find((call) => call.command === 'db_tracked_update')?.args.input as Record<string, unknown>;
    expect(update.deadlineFactJson).toBe(null);
    expect(update.checkedAt).toBe(null);
  });

  it('reads corrupt or malformed fact JSON as no fact', async () => {
    handlers.db_tracked_list = () => [
      storedRow({ id: 11, deadline_fact_json: '{not json', checked_at: null, country_code: 'FR' }),
      storedRow({
        id: 12,
        deadline_fact_json: JSON.stringify({ value: 'x' }),
        checked_at: '2026-01-01',
        country_code: 'FR',
      }),
    ];
    await useTracked.getState().load();
    const items = useTracked.getState().items;
    expect(items.find((i) => i.id === 11)?.deadlineFact).toBe(null);
    expect(items.find((i) => i.id === 12)?.deadlineFact).toBe(null);
    expect(items.find((i) => i.id === 12)?.checkedAt).toBe('2026-01-01');
  });
});
