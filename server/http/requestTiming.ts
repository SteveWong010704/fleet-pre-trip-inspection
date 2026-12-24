import type express from 'express';

/** Where the time of one request went, in milliseconds. */
export interface RequestTiming {
  total: number;
  /** Receiving what the phone sends (its connection decides) */
  receiving: number;
  /** The server's own work */
  working: number;
  /** Handing the answer over */
  sending: number;
}

/**
 * Measures a request. "Slow" can mean two very different things: the server took long, or the
 * phone's connection did. The log shows which one it was.
 */
export function timeRequest(req: express.Request, res: express.Response): () => RequestTiming {
  const start = performance.now();
  let received = 0;
  let answered = 0;
  if (Number(req.headers['content-length']) > 0 || req.headers['transfer-encoding']) {
    req.once('end', () => { received = performance.now(); });
  }
  const writeHead = res.writeHead;
  res.writeHead = function (this: express.Response, ...args: any[]) {
    if (!answered) answered = performance.now();
    return (writeHead as any).apply(this, args);
  } as typeof res.writeHead;

  return () => {
    const end = performance.now();
    const replied = answered || end;
    const gotAll = received && received <= replied ? received : start;
    return {
      total: Math.round(end - start),
      receiving: Math.round(gotAll - start),
      working: Math.round(replied - gotAll),
      sending: Math.round(end - replied),
    };
  };
}
