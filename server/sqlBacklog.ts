import { logger } from './logger';

export type SqlKind = 'vehicle' | 'driver' | 'inspection';

interface Options {
  /** False while the system works without a connection to SQL Server */
  connected: () => boolean;
  /** Makes SQL Server equal to what the system has in memory now; false = it did not work */
  write: (kind: SqlKind, id: string) => Promise<boolean>;
  /** Keeps the list in the data file, so it survives a restart */
  remember: (keys: string[]) => void;
}

/**
 * Changes that SQL Server does not have yet.
 *
 * Every change is written to SQL Server in the background. When that did not work (SQL Server was
 * restarting, the network was gone) the change existed only here, and the next start of the
 * system loaded the old version back from SQL Server. Such changes are now kept in a list and
 * tried again until SQL Server has them.
 */
export class SqlBacklog {
  private readonly waiting = new Set<string>();
  private readonly running = new Map<string, Promise<boolean>>();
  private readonly again = new Set<string>();
  private readonly watchers = new Set<Set<string>>();

  constructor(private readonly options: Options) {}

  static key = (kind: SqlKind, id: string) => `${kind}:${id}`;

  get size(): number {
    return this.waiting.size;
  }

  has(kind: SqlKind, id: string): boolean {
    return this.waiting.has(SqlBacklog.key(kind, id));
  }

  /** The list as it was when the system stopped */
  restore(keys: unknown): void {
    if (!Array.isArray(keys)) return;
    for (const key of keys) if (/^(vehicle|driver|inspection):./.test(String(key))) this.waiting.add(String(key));
  }

  /** Everything SQL Server does not have yet, and what changes from now on, until `stop` is called. */
  watch(): { changed: Set<string>; stop: () => void } {
    const changed = new Set([...this.waiting, ...this.running.keys()]);
    this.watchers.add(changed);
    return { changed, stop: () => { this.watchers.delete(changed); } };
  }

  /**
   * Writes the current state of one record. Two changes of the same record right after each other
   * never overtake each other: the second one is written when the first one is done.
   */
  push(kind: SqlKind, id: string): Promise<boolean> {
    const key = SqlBacklog.key(kind, id);
    for (const changed of this.watchers) changed.add(key);
    const busy = this.running.get(key);
    if (busy) {
      this.again.add(key);
      return busy;
    }
    const job = Promise.resolve().then(async () => {
      let ok = false;
      do {
        this.again.delete(key);
        ok = this.options.connected() && (await this.options.write(kind, id).catch(() => false));
      } while (this.again.has(key));
      this.running.delete(key);
      this.mark(key, ok);
      return ok;
    });
    this.running.set(key, job);
    return job;
  }

  /** Writes many records, a few at a time. Returns how many SQL Server has now. */
  async pushAll(kind: SqlKind, ids: string[]): Promise<number> {
    let saved = 0;
    const queue = [...new Set(ids)];
    const worker = async () => {
      for (let id = queue.shift(); id !== undefined; id = queue.shift()) if (await this.push(kind, id)) saved++;
    };
    await Promise.all(Array.from({ length: 4 }, worker));
    return saved;
  }

  /** Tries everything on the list again. */
  async flush(): Promise<void> {
    const before = this.waiting.size;
    let failed = 0;
    for (const key of [...this.waiting]) {
      // Three in a row: SQL Server is not back yet, the next round continues with the others
      if (failed >= 3 || !this.options.connected()) break;
      const at = key.indexOf(':');
      failed = (await this.push(key.slice(0, at) as SqlKind, key.slice(at + 1))) ? 0 : failed + 1;
    }
    const saved = before - this.waiting.size;
    if (saved > 0) logger.info('SQL', `${saved} change(s) that were waiting are now in SQL Server, ${this.waiting.size} left`);
  }

  private mark(key: string, ok: boolean): void {
    const known = this.waiting.delete(key);
    if (!ok) this.waiting.add(key); // at the end, so one bad record never holds up the others
    if (ok === known) this.options.remember([...this.waiting]);
    if (!ok && !known && this.waiting.size === 1) logger.warn('SQL', 'SQL Server did not take a change. It is kept here and tried again every minute');
  }
}
