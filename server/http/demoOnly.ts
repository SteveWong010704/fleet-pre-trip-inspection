import express from 'express';
import { getDatabaseStatus } from '../storage';

/** The demo tools replace or delete every record, so they are switched off on the system in real use. */
export function demoOnly(_req: express.Request, res: express.Response, next: express.NextFunction) {
  const db = getDatabaseStatus();
  if (db.isMssqlConnected || db.productionDbActive) {
    return res.status(403).json({ success: false, message: 'Demo tools are switched off here: this system holds real records.' });
  }
  next();
}
