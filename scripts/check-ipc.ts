// Asserts the webview and the Rust side agree on the IPC surface:
//
//   * every `invoke('<name>', ...)` in src/ names a command registered in `ipc_handler!`,
//   * its argument keys are exactly the command's parameters, camelCased (Tauri's default),
//   * every registered command is actually invoked from src/ (no dead IPC surface).
//
// The Rust integration tests (src-tauri/src/ipc_tests.rs) prove the payloads work through real
// IPC; this check is what covers the commands those tests cannot register (`webview_fetch`) and
// any call site added later.
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';

const root = join(import.meta.dirname, '..');
const rustDir = join(root, 'src-tauri', 'src');
const srcDir = join(root, 'src');

/** Arguments Tauri fills in from the invoke message, so the webview never sends them. A
 * `Channel` is not one of them: `net_stream`'s channel does arrive from the webview. */
const INJECTED: Record<string, true> = {
  AppHandle: true,
  App: true,
  State: true,
  Window: true,
  Webview: true,
  WebviewWindow: true,
  Request: true,
  CommandScope: true,
};

const snakeToCamel = (name: string): string =>
  name.replace(/_([a-z0-9])/g, (_, char: string) => char.toUpperCase());

// ---------------------------------------------------------------- Rust

function rustFiles(): string[] {
  return readdirSync(rustDir)
    .filter((name) => name.endsWith('.rs'))
    .map((name) => join(rustDir, name));
}

/** The depth-1 contents of `open` + `close` starting at `from`, or null. */
function enclosed(text: string, from: number, open: string, close: string): string | null {
  const start = text.indexOf(open, from);
  if (start < 0) return null;
  let depth = 0;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index];
    if (char === open) depth += 1;
    else if (char === close) {
      depth -= 1;
      if (depth === 0) return text.slice(start + 1, index);
    }
  }
  return null;
}

/** Splits on commas that are not inside brackets or angle brackets. */
function splitTopLevel(text: string): string[] {
  const parts: string[] = [];
  let current = '';
  let depth = 0;
  for (const char of text) {
    if ('([{<'.includes(char)) depth += 1;
    else if (')]}>'.includes(char)) depth -= 1;
    if (char === ',' && depth === 0) {
      parts.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  parts.push(current);
  return parts.map((part) => part.trim()).filter((part) => part.length > 0);
}

interface Command {
  name: string;
  /** Argument keys the webview must send, camelCased. */
  keys: string[];
  file: string;
}

function parseCommands(): Map<string, Command> {
  const commands = new Map<string, Command>();
  for (const file of rustFiles()) {
    const text = readFileSync(file, 'utf8');
    for (const annotation of text.matchAll(/#\[tauri::command\]/g)) {
      const rest = text.slice(annotation.index);
      const signature = /\bfn\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(rest);
      if (!signature) continue;
      const name = signature[1]!;
      const params = enclosed(rest, signature.index + signature[0].length, '(', ')');
      if (params === null) continue;
      const keys: string[] = [];
      for (const param of splitTopLevel(params)) {
        const match = /^([A-Za-z_][A-Za-z0-9_]*)\s*:\s*([\s\S]+)$/.exec(param);
        if (!match) throw new Error(`${file}: cannot parse parameter "${param}" of ${name}`);
        const [, paramName, paramType] = match;
        // `&'a AppHandle<R>` and `State<'_, T>` are injected, not sent.
        const baseType = paramType!
          .replace(/^&\s*(?:'[a-zA-Z_][a-zA-Z0-9_]*\s*)?/, '')
          .replace(/<[\s\S]*$/, '')
          .trim();
        if (INJECTED[baseType]) continue;
        keys.push(snakeToCamel(paramName!));
      }
      commands.set(name, { name, keys, file: relative(root, file) });
    }
  }
  return commands;
}

function registeredCommands(): string[] {
  const names = new Set<string>();
  const addPath = (path: string) => {
    const last = path.split('::').pop();
    if (last) names.add(last);
  };
  for (const file of rustFiles()) {
    const text = readFileSync(file, 'utf8');
    for (const match of text.matchAll(/generate_handler!\s*\[/g)) {
      const body = enclosed(text, match.index + match[0].length - 1, '[', ']');
      if (body === null) continue;
      // One entry may hold more than one word: the macro's `$($extra,)*` sits on its own line
      // right above the first command, and is not a path.
      for (const entry of splitTopLevel(body)) {
        for (const word of entry.split(/\s+/)) {
          if (/^[A-Za-z_][A-Za-z0-9_:]*$/.test(word)) addPath(word);
        }
      }
    }
    // `ipc_handler!(webview_fetch::webview_fetch,)` at the `run()` call site: the commands the
    // mock-runtime tests cannot register because they need the real webview engine.
    for (const match of text.matchAll(/ipc_handler!\s*\(/g)) {
      const body = enclosed(text, match.index + match[0].length - 1, '(', ')');
      if (body === null) continue;
      for (const entry of body.matchAll(/[A-Za-z_][A-Za-z0-9_]*(?:::[A-Za-z_][A-Za-z0-9_]*)+/g)) {
        addPath(entry[0]);
      }
    }
  }
  return [...names].sort();
}

// ---------------------------------------------------------------- TypeScript

interface CallSite {
  command: string;
  keys: string[] | null; // null when the payload is not a literal we can read
  where: string;
}

function parseCallSites(): CallSite[] {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (/\.tsx?$/.test(entry.name)) files.push(path);
    }
  };
  walk(srcDir);

  const sites: CallSite[] = [];
  for (const file of files) {
    const source = ts.createSourceFile(
      file,
      readFileSync(file, 'utf8'),
      ts.ScriptTarget.Latest,
      false,
      file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
    const visit = (node: ts.Node) => {
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === 'invoke' &&
        node.arguments.length > 0 &&
        ts.isStringLiteralLike(node.arguments[0]!)
      ) {
        const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
        const where = `${relative(root, file)}:${line + 1}`;
        const command = node.arguments[0]!.text;
        const payload = node.arguments[1];
        let keys: string[] | null = [];
        if (!payload) keys = [];
        else if (ts.isObjectLiteralExpression(payload)) {
          const collected: string[] = [];
          let literal = true;
          for (const property of payload.properties) {
            if (ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property)) {
              const name = property.name;
              if (!name) continue;
              if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) collected.push(name.text);
              else literal = false;
            } else if (ts.isMethodDeclaration(property) || ts.isGetAccessor(property)) {
              if (ts.isIdentifier(property.name) || ts.isStringLiteralLike(property.name)) {
                collected.push(property.name.text);
              } else literal = false;
            } else {
              literal = false; // spread or computed key
            }
          }
          keys = literal ? collected : null;
        } else {
          keys = null; // a variable payload: the command name is still checked
        }
        sites.push({ command, keys, where });
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return sites;
}

// ---------------------------------------------------------------- checks

const problems: string[] = [];
const commands = parseCommands();
const registered = registeredCommands();
const registeredSet = new Set(registered);
const sites = parseCallSites();

for (const site of sites) {
  const command = commands.get(site.command);
  if (!command) {
    problems.push(`${site.where}: invoke('${site.command}') has no #[tauri::command] fn`);
    continue;
  }
  if (!registeredSet.has(site.command)) {
    problems.push(
      `${site.where}: invoke('${site.command}') but it is not in the ipc_handler! list in src-tauri/src/lib.rs`,
    );
    continue;
  }
  if (site.keys === null) continue;
  const expected = new Set(command.keys);
  const sent = new Set(site.keys);
  const missing = command.keys.filter((key) => !sent.has(key));
  const unknown = site.keys.filter((key) => !expected.has(key));
  if (missing.length > 0) {
    problems.push(`${site.where}: ${site.command} is missing argument(s) ${missing.join(', ')}`);
  }
  if (unknown.length > 0) {
    problems.push(
      `${site.where}: ${site.command} sends unknown argument(s) ${unknown.join(', ')} (expected ${command.keys.join(', ') || 'none'})`,
    );
  }
}

// A registered command nobody calls is dead IPC surface (and a sign of a rename that only went
// one way).
const invoked = new Set(sites.map((site) => site.command));
for (const name of registered) {
  if (!commands.has(name)) {
    problems.push(`src-tauri/src/lib.rs registers ${name}, which is not a #[tauri::command] fn`);
  } else if (!invoked.has(name)) {
    problems.push(`src-tauri/src/lib.rs registers ${name}, but nothing in src/ invokes it`);
  }
}

if (problems.length > 0) {
  console.error('IPC contract mismatches:');
  for (const problem of problems) console.error(`  ${problem}`);
  process.exit(1);
}

console.log(
  `ipc ok: ${registered.length} commands, ${sites.length} call sites, arguments and names match`,
);
