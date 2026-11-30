import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { CachedPage, PageCache } from '../ports';

async function readJson<T>(file: string, fallback: T): Promise<T> {
  try {
    const raw = await readFile(file, 'utf8');
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

async function writeJson(file: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(value, null, 2), 'utf8');
}

/** JSON-file raw page cache so CLI searches reuse fetched pages between runs. */
export class FilePageCache implements PageCache {
  private readonly file: string;

  constructor(cacheDir: string) {
    this.file = path.join(cacheDir, 'page-cache.json');
  }

  async get(url: string): Promise<CachedPage | null> {
    const data = await readJson<Record<string, CachedPage>>(this.file, {});
    return data[url] ?? null;
  }

  async put(url: string, page: CachedPage): Promise<void> {
    const data = await readJson<Record<string, CachedPage>>(this.file, {});
    data[url] = page;
    await writeJson(this.file, data);
  }
}
