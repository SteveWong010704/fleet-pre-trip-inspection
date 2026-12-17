/** Where the preview keeps its demo data between requests: a private Vercel Blob store. */
import fs from 'fs';
import path from 'path';
import { get, put } from '@vercel/blob';

export interface PreviewStore {
  /** undefined: not there; 'same': unchanged since `etag` */
  read(name: string, etag?: string): Promise<{ body: Buffer; etag: string } | 'same' | undefined>;
  write(name: string, body: Buffer): Promise<string>;
}

function blobStore(prefix: string): PreviewStore {
  return {
    async read(name, etag) {
      const r = await get(`${prefix}/${name}`, { access: 'private', useCache: false, ...(etag ? { ifNoneMatch: etag } : {}) });
      if (!r) return undefined;
      if (r.statusCode === 304) return 'same';
      return { body: Buffer.from(await new Response(r.stream).arrayBuffer()), etag: r.blob.etag };
    },
    async write(name, body) {
      const r = await put(`${prefix}/${name}`, body, { access: 'private', allowOverwrite: true, addRandomSuffix: false, contentType: 'application/octet-stream' });
      return r.etag;
    },
  };
}

/** For trying several copies on one computer: a folder instead of the Blob store */
function folderStore(dir: string): PreviewStore {
  const tag = (f: string) => { const s = fs.statSync(f); return `${s.mtimeMs}-${s.size}`; };
  return {
    async read(name, etag) {
      const f = path.join(dir, name);
      if (!fs.existsSync(f)) return undefined;
      return etag && etag === tag(f) ? 'same' : { body: fs.readFileSync(f), etag: tag(f) };
    },
    async write(name, body) {
      const f = path.join(dir, name);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, body);
      return tag(f);
    },
  };
}

export function openStore(): PreviewStore | null {
  if (process.env.FPTI_PREVIEW_STORE_DIR) return folderStore(process.env.FPTI_PREVIEW_STORE_DIR);
  if (!process.env.BLOB_READ_WRITE_TOKEN) return null;
  // Each branch has its own demo data
  const branch = (process.env.VERCEL_GIT_COMMIT_REF || 'default').replace(/[^\w.-]+/g, '_');
  return blobStore(`preview/${branch}`);
}
