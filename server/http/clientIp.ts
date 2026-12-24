import express from 'express';

/**
 * The caller's address in one fixed form, without the port that a web server in front may add.
 */
export function clientIpOf(req: Pick<express.Request, 'ip' | 'socket'>): string {
  const raw = String(req.ip || req.socket?.remoteAddress || 'unknown').trim();
  const v4 = /^(?:::ffff:)?(\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?$/i.exec(raw);
  if (v4) return v4[1];
  const v6 = /^\[([0-9a-f:.]+)\](?::\d+)?$/i.exec(raw);
  return v6 ? v6[1] : raw;
}
