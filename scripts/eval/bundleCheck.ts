/**
 * Startup bundle gate (plan W4.2): builds the webview bundle and fails when the JavaScript the app
 * must parse before its first paint grows past the budget, or when the 2.7 MB occupations table
 * becomes statically reachable from the entry.
 *
 * "Startup JS" is the entry chunk plus the chunks it imports statically (recursively). Dynamic
 * imports (screens, locales, the career table) are not part of it. The manifest Vite writes is the
 * source of truth, so a chunk that silently joins the entry closure fails here.
 */
import assert from 'node:assert/strict';
import { readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';

const BUDGET_BYTES = 750 * 1024;
const ROOT = join(import.meta.dir, '..', '..');
const OUT_DIR = join(ROOT, '.cache', 'bundle-check');

interface ManifestEntry {
  file: string;
  src?: string;
  isEntry?: boolean;
  isDynamicEntry?: boolean;
  imports?: string[];
  dynamicImports?: string[];
}

type Manifest = Record<string, ManifestEntry>;

async function build(): Promise<void> {
  await rm(OUT_DIR, { recursive: true, force: true });
  const build = Bun.spawn(['bunx', 'vite', 'build', '--manifest', '--outDir', OUT_DIR], {
    cwd: ROOT,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [code, out, err] = await Promise.all([
    build.exited,
    new Response(build.stdout).text(),
    new Response(build.stderr).text(),
  ]);
  if (code !== 0) {
    process.stdout.write(out);
    process.stderr.write(err);
  }
  assert.equal(code, 0, 'vite build failed');
}

async function main(): Promise<void> {
  const started = Date.now();
  await build();
  const manifest = JSON.parse(await readFile(join(OUT_DIR, '.vite', 'manifest.json'), 'utf8')) as Manifest;

  const entry = manifest['index.html'];
  assert.ok(entry?.isEntry && entry.file, 'the manifest names index.html as the entry');

  const staticKeys = new Set<string>();
  const walk = (key: string): void => {
    if (staticKeys.has(key)) return;
    staticKeys.add(key);
    const found = manifest[key];
    if (!found) return;
    for (const imported of found.imports ?? []) walk(imported);
  };
  walk('index.html');

  let bytes = 0;
  for (const key of staticKeys) {
    const found = manifest[key];
    if (!found?.file) continue;
    bytes += (await stat(join(OUT_DIR, found.file))).size;
  }

  const dataKey = Object.keys(manifest).find((key) => /(^|\/)occupations\.json$/.test(key));
  assert.ok(dataKey, 'the occupations table is still part of the build');
  const dataChunk = manifest[dataKey]!;
  const dataBytes = (await stat(join(OUT_DIR, dataChunk.file))).size;
  assert.ok(dataBytes > 1_000_000, 'the occupations chunk is the full table, not a stub');
  assert.ok(!staticKeys.has(dataKey), 'the occupations table is not statically reachable from the entry');

  // Belt and braces: no statically loaded chunk may carry table rows if the manifest ever lies.
  const table = await readFile(join(ROOT, 'data', 'careers', 'occupations.json'), 'utf8');
  const marker = /"(\d{2}-\d{4}\.\d{2})"/.exec(table)?.[1];
  assert.ok(marker, 'the occupations table has stable O*NET ids');
  for (const key of staticKeys) {
    const found = manifest[key];
    if (!found?.file) continue;
    const text = await readFile(join(OUT_DIR, found.file), 'utf8');
    assert.ok(!text.includes(marker), `${found.file} carries occupation rows`);
  }

  assert.ok(
    bytes <= BUDGET_BYTES,
    `startup JS is ${(bytes / 1024).toFixed(1)} kB, over the ${BUDGET_BYTES / 1024} kB budget`,
  );

  console.log(
    `bundle gate: startup JS ${(bytes / 1024).toFixed(1)} kB of ${BUDGET_BYTES / 1024} kB ` +
      `(${staticKeys.size} chunks, entry ${entry.file}), ` +
      `career table ${(dataBytes / 1024).toFixed(1)} kB lazy, ${Date.now() - started} ms`,
  );
}

await main();
