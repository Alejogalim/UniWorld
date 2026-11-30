/** Minimal Chrome DevTools Protocol client over Bun's built-in WebSocket. No dependencies. */

/** How long a single DevTools request may take before it counts as lost. */
const REQUEST_TIMEOUT_MS = 30_000;

export interface CdpMessage {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { code: number; message: string };
}

export class Cdp {
  private ws: WebSocket;
  private nextId = 0;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private handlers = new Map<string, Set<(params: Record<string, unknown>) => void>>();

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data)) as CdpMessage;
      if (msg.id !== undefined) {
        const waiter = this.pending.get(msg.id);
        if (!waiter) return;
        this.pending.delete(msg.id);
        if (msg.error) waiter.reject(new Error(`${msg.error.message} (${msg.error.code})`));
        else waiter.resolve(msg.result);
        return;
      }
      if (msg.method) {
        for (const handler of this.handlers.get(msg.method) ?? []) handler(msg.params ?? {});
      }
    });
  }

  static connect(url: string): Promise<Cdp> {
    const { promise, resolve, reject } = Promise.withResolvers<Cdp>();
    const ws = new WebSocket(url);
    ws.addEventListener('open', () => resolve(new Cdp(ws)));
    ws.addEventListener('error', () => reject(new Error(`CDP connect failed: ${url}`)));
    return promise;
  }

  send<T = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const id = ++this.nextId;
    const { promise, resolve, reject } = Promise.withResolvers<unknown>();
    // A renderer that stops answering (throttled, blocked on the GPU) must not hang the whole run.
    const timer = setTimeout(() => {
      this.pending.delete(id);
      reject(new Error(`CDP ${method} timed out after ${REQUEST_TIMEOUT_MS} ms`));
    }, REQUEST_TIMEOUT_MS);
    this.pending.set(id, {
      resolve: (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      reject: (error) => {
        clearTimeout(timer);
        reject(error);
      },
    });
    this.ws.send(JSON.stringify({ id, method, params }));
    return promise as Promise<T>;
  }

  on(method: string, handler: (params: Record<string, unknown>) => void): void {
    const set = this.handlers.get(method) ?? new Set();
    set.add(handler);
    this.handlers.set(method, set);
  }

  close(): void {
    this.ws.close();
  }
}

/** Launches headless Chromium with a debugging port and returns its base HTTP URL. */
export async function launchChromium(options: {
  port: number;
  width: number;
  height: number;
  scaleFactor?: number;
  /** `gpu` uses ANGLE/OpenGL on the real GPU; `swiftshader` is the software worst case. */
  gl?: 'gpu' | 'swiftshader';
  extra?: string[];
}): Promise<{ kill: () => void; base: string }> {
  const profile = `/tmp/uniworld-perf-${options.port}`;
  await Bun.$`rm -rf ${profile}`.quiet();
  const args = [
    'chromium',
    '--headless=new',
    `--remote-debugging-port=${options.port}`,
    `--user-data-dir=${profile}`,
    `--window-size=${options.width},${options.height}`,
    `--force-device-scale-factor=${options.scaleFactor ?? 1}`,
    ...(options.gl === 'gpu' ? ['--use-gl=angle', '--use-angle=gl'] : ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']),
    '--hide-scrollbars',
    '--mute-audio',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--no-first-run',
    '--no-default-browser-check',
    '--no-sandbox',
    ...(options.extra ?? []),
    'about:blank',
  ];
  const proc = Bun.spawn({ cmd: args, stdout: 'ignore', stderr: 'ignore' });
  const base = `http://127.0.0.1:${options.port}`;
  // Chromium's children outlive the browser process on SIGKILL, so teardown sweeps the profile path too.
  const kill = () => {
    proc.kill();
    Bun.spawnSync({ cmd: ['pkill', '-KILL', '-f', `user-data-dir=${profile}`] });
  };
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${base}/json/version`);
      if (res.ok) return { base, kill };
    } catch {
      /* not up yet */
    }
    await Bun.sleep(150);
  }
  kill();
  throw new Error('Chromium did not expose a debugging port');
}

/** Opens a fresh page target and connects to it. */
export async function openPage(base: string): Promise<{ cdp: Cdp; id: string }> {
  const res = await fetch(`${base}/json/new?about:blank`, { method: 'PUT' });
  if (!res.ok) throw new Error(`Could not create target: ${res.status}`);
  const target = (await res.json()) as { id: string; webSocketDebuggerUrl: string };
  const cdp = await Cdp.connect(target.webSocketDebuggerUrl);
  return { cdp, id: target.id };
}
