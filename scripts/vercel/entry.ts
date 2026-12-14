/**
 * Vercel preview: the whole API as one serverless function, on demo data.
 * Safety: forced to the JSON demo store and test mail, so a preview can never touch the real
 * SQL Server or send a real email, whatever variables the Vercel project has.
 */
import type { IncomingMessage, ServerResponse } from 'http';

process.env.FPTI_SERVERLESS = '1';
process.env.DB_TYPE = 'json';
process.env.MAIL_HOST = 'json';
process.env.DISABLE_EMAIL_SCHEDULER = 'true';
process.env.NODE_ENV = 'production';
process.env.FPTI_DATA_ROOT = process.env.FPTI_DATA_ROOT || '/tmp/fpti';
for (const k of ['MSSQL_SERVER', 'MSSQL_USER', 'MSSQL_PASSWORD', 'MAIL_USER', 'MAIL_PASSWORD']) delete process.env[k];

let appPromise: Promise<(req: IncomingMessage, res: ServerResponse) => void> | null = null;

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  if (!appPromise) appPromise = import('../../server').then((m) => m.buildApp() as any);
  const app = await appPromise;
  return app(req, res);
}
