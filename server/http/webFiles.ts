import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { promisify } from 'util';
import zlib from 'zlib';
import express from 'express';
import { logger } from '../logger';
import { setClientVersion } from './version';

const gzip = promisify(zlib.gzip);
const CHECK_EVERY_MS = 15_000;

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.json': 'application/json; charset=utf-8',
};
const COMPRESSED = new Set(['.html', '.js', '.css', '.svg', '.json']);

/**
 * What the page may load. Scripts only from this system: text that somebody typed in a form can
 * never run as a program, whatever screen shows it. Pictures may come from elsewhere (map tiles).
 */
const PAGE_RULES = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "connect-src 'self' data: blob:",
  "media-src 'self' data: blob:",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
].join('; ');

interface WebFile {
  type: string;
  cache: string;
  etag: string;
  plain: Buffer;
  gzip: Buffer | null;
}

/**
 * The page and its scripts, kept in memory. Every phone that opens the app asks for them first;
 * read from the disk they had to wait whenever the disk was busy (a backup, a virus scan), and
 * they were compressed again for every phone.
 */
export class WebFiles {
  private files = new Map<string, WebFile>();
  /** Scripts of the build before this one: a page that is still open may ask for them */
  private previous = new Map<string, WebFile>();
  private loadedState = '';
  private lastState = '';

  constructor(private readonly dist: string) {}

  /** Loads the current build. False when there is none, or it is not complete. */
  async load(): Promise<boolean> {
    const state = await this.stateOnDisk();
    if (!state) return false;
    const next = new Map<string, WebFile>();
    const names = ['index.html', ...(await fs.promises.readdir(path.join(this.dist, 'assets'))).map((n) => `assets/${n}`)];
    await Promise.all(names.map(async (name) => next.set(`/${name}`, await this.read(name))));
    const page = next.get('/index.html')!;
    for (const [, src] of page.plain.toString('utf8').matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)) {
      if (!next.has(src)) return false; // the build is still being written
    }
    this.previous = new Map([...this.files].filter(([name]) => name.startsWith('/assets/')));
    this.files = next;
    this.loadedState = this.lastState = state;
    setClientVersion(page.etag.replace(/"/g, '').slice(0, 12));
    return true;
  }

  /** Picks up a new build without a restart, once its files have stopped changing. */
  watch(): void {
    let busy = false;
    setInterval(async () => {
      if (busy) return;
      busy = true;
      try {
        const state = await this.stateOnDisk();
        const settled = state === this.lastState;
        this.lastState = state;
        if (state && settled && state !== this.loadedState && (await this.load())) logger.info('WEB', 'New version of the web page loaded');
      } catch (err: any) {
        logger.warn('WEB', `Could not look for a new version of the web page: ${err?.message || err}`);
      } finally {
        busy = false;
      }
    }, CHECK_EVERY_MS).unref();
  }

  /** Serves the page for every address that is not a file. */
  handler: express.RequestHandler = (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    const wanted = req.path === '/' ? '/index.html' : req.path;
    const file = this.files.get(wanted) || this.previous.get(wanted);
    if (file) return this.send(req, res, file);
    // Never the page instead of a missing script: the browser would try to run it
    if (wanted.startsWith('/assets/')) return void res.status(404).end();
    next();
  };

  page: express.RequestHandler = (req, res, next) => {
    const file = this.files.get('/index.html');
    if (file) this.send(req, res, file);
    else next();
  };

  private send(req: express.Request, res: express.Response, file: WebFile): void {
    res.setHeader('Content-Type', file.type);
    res.setHeader('Cache-Control', file.cache);
    res.setHeader('ETag', file.etag);
    res.setHeader('Vary', 'Accept-Encoding');
    if (file.type === TYPES['.html']) res.setHeader('Content-Security-Policy', PAGE_RULES);
    if (String(req.headers['if-none-match'] || '').includes(file.etag)) return void res.status(304).end();
    const small = file.gzip && /\bgzip\b/.test(String(req.headers['accept-encoding'] || '')) ? file.gzip : null;
    if (small) res.setHeader('Content-Encoding', 'gzip');
    const body = small || file.plain;
    res.setHeader('Content-Length', body.length);
    res.end(req.method === 'HEAD' ? undefined : body);
  }

  private async read(name: string): Promise<WebFile> {
    const plain = await fs.promises.readFile(path.join(this.dist, name));
    const ext = path.extname(name).toLowerCase();
    return {
      type: TYPES[ext] || 'application/octet-stream',
      // Scripts carry a code of their content in the name, so a phone can keep them for a year.
      // The page itself is always checked, so a new version is picked up at once.
      cache: name.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
      etag: `"${crypto.createHash('sha1').update(plain).digest('hex')}"`,
      plain,
      gzip: COMPRESSED.has(ext) ? await gzip(plain, { level: 9 }) : null,
    };
  }

  /** Changes with every build; '' when there is no build. */
  private async stateOnDisk(): Promise<string> {
    const page = await fs.promises.stat(path.join(this.dist, 'index.html')).catch(() => null);
    const assets = await fs.promises.readdir(path.join(this.dist, 'assets')).catch(() => null);
    return page && assets ? `${page.mtimeMs}:${page.size}:${assets.sort().join(',')}` : '';
  }
}
