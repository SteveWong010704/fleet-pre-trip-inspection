/**
 * Vercel preview: the whole API as one serverless function, on demo data.
 * Safety: forced to the JSON demo store and test mail, so a preview can never touch the real
 * SQL Server or send a real email, whatever variables the Vercel project has.
 *
 * Vercel runs several copies of this function, each with its own /tmp. So that they all show the
 * same data, every change is saved to a shared store before it is answered, and the browser gets a
 * cookie with the data's version. A copy that is behind loads the latest data first.
 */
import type { IncomingMessage, ServerResponse } from 'http';
import fs from 'fs';
import path from 'path';
import { openStore } from './store';

process.env.FPTI_SERVERLESS = '1';
process.env.DB_TYPE = 'json';
process.env.MAIL_HOST = 'json';
process.env.DISABLE_EMAIL_SCHEDULER = 'true';
process.env.NODE_ENV = 'production';
for (const k of ['MSSQL_SERVER', 'MSSQL_USER', 'MSSQL_PASSWORD', 'MAIL_USER', 'MAIL_PASSWORD']) delete process.env[k];

const BASE = process.env.FPTI_DATA_ROOT || '/tmp/fpti';
const COOKIE = 'fpti_preview_v';
const SNAPSHOT = 'snapshot.json';
/** Files up to this size travel inside the snapshot; larger ones (photos) are stored on their own */
const INLINE_MAX = 32 * 1024;
const store = openStore();

type App = (req: IncomingMessage, res: ServerResponse) => void;
interface Snapshot { version: number; inline: Record<string, string>; files: string[] }
interface Copy { root: string; version: number; etag?: string; app: App; flush: () => void; stored: Set<string>; release: () => void }

let copy: Copy | null = null;
let count = 0;
let queue: Promise<unknown> = Promise.resolve();
/** One load or save at a time */
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.catch(() => undefined);
  return run;
}

function filesUnder(dir: string, rel = ''): string[] {
  if (!fs.existsSync(path.join(dir, rel))) return [];
  return fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).flatMap((e) => {
    const r = rel ? `${rel}/${e.name}` : e.name;
    return e.isDirectory() ? filesUnder(dir, r) : [r];
  });
}

async function start(snap: Snapshot | null, version: number, etag?: string): Promise<Copy> {
  const root = path.join(BASE, `copy-${process.pid}-${++count}`);
  fs.rmSync(root, { recursive: true, force: true });
  const place = (rel: string, body: Buffer) => {
    const f = path.resolve(root, rel);
    if (!f.startsWith(path.resolve(root) + path.sep)) return;
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, body);
  };
  fs.mkdirSync(root, { recursive: true });
  if (snap) {
    for (const [rel, b64] of Object.entries(snap.inline)) place(rel, Buffer.from(b64, 'base64'));
    await Promise.all(snap.files.map(async (rel) => {
      const r = await store!.read(`files/${rel}`);
      if (r && r !== 'same') place(rel, r.body);
    }));
  }
  process.env.FPTI_DATA_ROOT = root;
  const file = path.join(__dirname, 'app.cjs');
  // Note what the server leaves running (process listeners, timers), so a replaced one can be
  // let go completely; otherwise every reload would keep the old data in memory
  const EVENTS = ['exit', 'beforeExit', 'uncaughtException', 'unhandledRejection', 'SIGINT', 'SIGTERM'];
  const before = new Map(EVENTS.map((e) => [e, new Set(process.listeners(e as any))]));
  const timers: NodeJS.Timeout[] = [];
  const realSetInterval = global.setInterval;
  (global as any).setInterval = (...args: any[]) => { const t = (realSetInterval as any)(...args); timers.push(t); return t; };
  let server: any;
  let app: App;
  try {
    server = require(file);
    app = await server.buildApp();
  } finally {
    global.setInterval = realSetInterval;
    delete require.cache[require.resolve(file)];
    const i = module.children.findIndex((m) => m.filename === file);
    if (i >= 0) module.children.splice(i, 1);
  }
  const listeners = EVENTS.flatMap((e) => process.listeners(e as any).filter((l) => !before.get(e)!.has(l)).map((l) => [e, l] as const));
  const release = () => {
    timers.forEach((t) => clearInterval(t));
    for (const [e, l] of listeners) process.removeListener(e, l as any);
  };
  return { root, version, etag, app, flush: server.saveStoreSync, stored: new Set(snap?.files || []), release };
}

function use(next: Copy) {
  const old = copy;
  copy = next;
  // Requests already running on the old data may still need its files for a moment
  if (!old) return;
  old.release();
  const { root } = old;
  setTimeout(() => fs.rm(root, { recursive: true, force: true }, () => undefined), 30_000).unref();
}

/** Make sure this copy has the latest saved data */
async function refresh() {
  if (!store) { if (!copy) use(await start(null, 0)); return; }
  const r = await store.read(SNAPSHOT, copy?.etag);
  if (r === 'same') return;
  if (r) {
    const snap = JSON.parse(r.body.toString('utf8')) as Snapshot;
    use(await start(snap, snap.version, r.etag));
  } else {
    use(await start(null, 0));
    await save(copy!);
  }
}

async function save(c: Copy) {
  if (!store) return;
  c.flush();
  const inline: Record<string, string> = {};
  const files: string[] = [];
  for (const rel of [...filesUnder(c.root, 'data'), ...filesUnder(c.root, 'uploads')]) {
    if (/\.(bak|tmp)$/.test(rel)) continue;
    const body = fs.readFileSync(path.join(c.root, rel));
    if (rel.startsWith('data/') || body.length <= INLINE_MAX) { inline[rel] = body.toString('base64'); continue; }
    if (!c.stored.has(rel)) { await store.write(`files/${rel}`, body); c.stored.add(rel); }
    files.push(rel);
  }
  const version = c.version + 1;
  c.etag = await store.write(SNAPSHOT, Buffer.from(JSON.stringify({ version, inline, files } satisfies Snapshot)));
  c.version = version;
}

function cookieVersion(req: IncomingMessage): number {
  const m = new RegExp(`(?:^|;\\s*)${COOKIE}=(\\d+)`).exec(req.headers.cookie || '');
  return m ? Number(m[1]) : 0;
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  const changes = !['GET', 'HEAD', 'OPTIONS'].includes(req.method || 'GET');
  const seen = cookieVersion(req);
  // Before a change, always look at the shared data, so one person's change never undoes another's
  if (!copy || changes || seen > copy.version) {
    await exclusive(async () => { if (!copy || changes || seen > copy.version) await refresh(); });
  }
  const mine = copy!;
  const setCookie = (v: number) => {
    if (!res.headersSent) res.appendHeader('Set-Cookie', `${COOKIE}=${v}; Path=/; HttpOnly; SameSite=Lax`);
  };
  if (seen > mine.version) setCookie(mine.version);

  if (changes && store) {
    // Hold the whole answer (headers too) until the change is saved
    const end = res.end.bind(res) as (...a: any[]) => ServerResponse;
    const writeHead = res.writeHead;
    const chunks: Buffer[] = [];
    const add = (chunk: any, enc: any) => {
      if (chunk != null && typeof chunk !== 'function') chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, typeof enc === 'string' ? (enc as BufferEncoding) : 'utf8'));
    };
    const r = res as any;
    r.writeHead = (status: number, ...rest: any[]) => {
      res.statusCode = status;
      const headers = rest.find((x) => x && typeof x === 'object');
      for (const [k, v] of Object.entries(headers || {})) res.setHeader(k, v as string);
      return res;
    };
    r.write = (chunk: any, enc: any, cb: any) => {
      add(chunk, enc);
      const done = typeof enc === 'function' ? enc : cb;
      if (done) process.nextTick(done);
      return true;
    };
    r.end = (chunk: any, enc: any, cb: any) => {
      add(chunk, enc);
      const done = [chunk, enc, cb].find((x) => typeof x === 'function');
      const send = () => {
        delete r.write; delete r.end;
        r.writeHead = writeHead;
        end(Buffer.concat(chunks), done);
      };
      if (res.statusCode >= 400) { send(); return res; }
      exclusive(async () => {
        if (res.getHeader('x-preview-reset')) {
          use(await start(null, copy!.version));
          await save(copy!);
        } else {
          if (mine !== copy) throw new Error('the demo data was reloaded during this change');
          await save(mine);
        }
        setCookie(copy!.version);
      }).then(send, (err) => {
        // Never say "saved" when the other copies will not see it
        console.error('[Preview] Could not save the demo data:', err);
        // This copy now holds a change nobody else has: load the shared data again next time
        if (copy === mine) copy = null;
        for (const h of ['Content-Length', 'Content-Encoding', 'ETag']) res.removeHeader(h);
        res.statusCode = 503;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        chunks.length = 0;
        chunks.push(Buffer.from(JSON.stringify({ success: false, error: 'The preview could not save this change. Please try again.' })));
        send();
      });
      return res;
    };
  }
  return mine.app(req, res);
}
