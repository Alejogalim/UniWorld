import { beforeEach, describe, expect, it, mock } from 'bun:test';

/** Keep the real module's other exports (Channel and friends): only `invoke` is faked. */
const tauri = await import('@tauri-apps/api/core');

type Args = Record<string, unknown>;
type Handler = (args: Args) => unknown;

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

// deleteAllData imports '@/i18n' for changeLanguage, which touches `document`; the
// import path under test is the data transfer, so stub i18n instead of pulling in a DOM.
mock.module('@/i18n', () => ({ default: { changeLanguage: async () => {} } }));
// theme.ts touches `window.matchMedia` at import time; only its store reset matters here.
mock.module('@/app/theme', () => ({ useTheme: { getState: () => ({ setMode: async () => {} }) } }));

const { exportAllData, importAllData, importAndApply, deleteAllLocalData } = await import(
  './deleteAllData'
);

function validExport() {
  return {
    version: 1 as const,
    exportedAt: '2026-06-01T00:00:00.000Z',
    tables: {
      tracked_uni: [
        { id: 1, ror_id: 'https://ror.org/02', program_name: 'New BSc', added_at: '2026-02-01', updated_at: '2026-02-01' },
      ],
      settings: [{ key: 'theme', value: 'light' }],
    },
  };
}

beforeEach(() => {
  calls.length = 0;
  handlers = {};
});

describe('data transfer through the Rust store', () => {
  it('hands the import file to Rust unchanged, so the whitelist there sees every table and column', async () => {
    const file = validExport();
    (file.tables as Record<string, unknown>).extra_table = [{ id: 1 }];
    handlers.db_import = () => null;
    await importAllData(file);
    expect(calls).toEqual([{ command: 'db_import', args: { file } }]);
    // Nothing is validated or rewritten in the webview: the same object arrives at the command.
    expect((calls[0]!.args.file as typeof file).tables.extra_table).toEqual([{ id: 1 }]);
  });

  it("surfaces Rust's refusal and does not touch anything else", async () => {
    handlers.db_import = () => {
      throw new Error('Unknown table extra_table in export.');
    };
    await expect(importAllData(validExport())).rejects.toThrow('Unknown table extra_table');
    expect(calls.map((call) => call.command)).toEqual(['db_import']);
  });

  it('a failed import never resets the in-memory stores', async () => {
    handlers.db_import = () => {
      throw new Error('disk full');
    };
    await expect(importAndApply(validExport())).rejects.toThrow('disk full');
    // Reset only happens after a successful import.
    expect(calls.map((call) => call.command)).toEqual(['db_import']);
  });

  it('exports through one command and keeps the export shape', async () => {
    const file = validExport();
    handlers.db_export = (args) => {
      expect(typeof args.exportedAt).toBe('string');
      return { ...file, exportedAt: args.exportedAt as string };
    };
    const exported = await exportAllData();
    expect(calls.map((call) => call.command)).toEqual(['db_export']);
    expect(exported.version).toBe(1);
    expect(exported.tables.tracked_uni).toHaveLength(1);
  });

  it('imports before resetting the stores', async () => {
    handlers.db_import = () => null;
    await importAndApply(validExport());
    // The import is the first command: every reset runs after it returns.
    expect(calls[0]!.command).toBe('db_import');
  });

  it('deletes all local data through one command after the keys are gone', async () => {
    handlers.db_export = () => validExport();
    handlers.secret_delete = () => null;
    handlers.db_delete_all = () => null;
    // The pre-delete backup downloads a file: without a DOM that download fails and is logged
    // (by design it never blocks the delete), so mute the warning for this test.
    const warn = console.warn;
    console.warn = () => {};
    try {
      await deleteAllLocalData();
    } finally {
      console.warn = warn;
    }
    const commands = calls.map((call) => call.command);
    // Backup first, then the keys, then the rows: the same order the delete always used.
    expect(commands).toEqual([
      'db_export',
      'secret_delete',
      'secret_delete',
      'secret_delete',
      'secret_delete',
      'db_delete_all',
    ]);
    // One command, one transaction in Rust: no per-table SQL leaves the webview.
    expect(commands.filter((command) => command === 'db_delete_all')).toHaveLength(1);
  });
});
