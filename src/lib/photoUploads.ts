import type { InspectionPhoto } from '../types';

/** The server will never take this photo on its own. It goes along with the inspection instead. */
export class PhotoRefused extends Error {}
/** The driver has to sign in again before anything more can be sent. */
export class SignInEnded extends Error {}

const AT_ONCE = 2;
const TIMEOUT_MS = 45_000;
const RETRY_MS = [2000, 5000, 10_000, 20_000, 30_000];
/** While the driver waits for the submit: try again quickly, and say so soon when nothing gets through */
const RETRY_WHILE_WAITING_MS = 1500;
const GIVE_UP_AFTER = 4;

interface Task {
  photo: InspectionPhoto;
  state: 'waiting' | 'sending' | 'sent' | 'refused';
  id?: string;
  tries: number;
  notBefore: number;
  stop?: AbortController;
}

interface Options {
  /** Sends one photo and gives the id it has on the server. Any error but PhotoRefused is tried again. */
  send: (photo: InspectionPhoto, signal: AbortSignal) => Promise<string>;
  onSent: (key: string, uploadId: string) => void;
}

/**
 * Sends the photos of the inspection in progress one by one, right after each was taken, while the
 * driver walks to the next check point. The submit then has almost nothing left to send. Without a
 * connection the photos wait on the phone and are sent as soon as there is one.
 */
export class PhotoUploads {
  private tasks = new Map<string, Task>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private watchers = new Set<() => void>();
  private failuresInARow = 0;
  private lastError: unknown;

  constructor(private readonly options: Options) {}

  /** The photos there are now: new ones are sent, photos that were taken again or deleted are dropped. */
  sync(photos: InspectionPhoto[]): void {
    const keys = new Set(photos.map((p) => p.key));
    for (const [key, task] of this.tasks) {
      if (keys.has(key)) continue;
      this.tasks.delete(key);
      task.stop?.abort();
    }
    for (const photo of photos) {
      if (!photo.key) continue;
      const task = this.tasks.get(photo.key);
      if (!task) {
        this.tasks.set(photo.key, { photo, state: photo.uploadId ? 'sent' : 'waiting', id: photo.uploadId, tries: 0, notBefore: 0 });
      } else if (task.id && !photo.uploadId) {
        this.options.onSent(photo.key, task.id);
      }
    }
    this.pump();
  }

  /** The connection may be back: do not wait for the next try. */
  wake(): void {
    for (const task of this.tasks.values()) task.notBefore = 0;
    this.pump();
  }

  idOf(photo: InspectionPhoto): string | undefined {
    return photo.key ? this.tasks.get(photo.key)?.id : undefined;
  }

  /** The server does not have these any more. Send them again, or give up and let the submit carry them. */
  lost(uploadIds: string[], giveUp: boolean): void {
    for (const task of this.tasks.values()) {
      if (!task.id || !uploadIds.includes(task.id)) continue;
      Object.assign(task, { state: giveUp ? 'refused' : 'waiting', id: undefined, tries: 0, notBefore: 0 });
    }
    this.pump();
  }

  /** Resolves when nothing is left to send. Throws when nothing gets through. */
  async finish(progress: (sent: number, total: number) => void): Promise<void> {
    this.failuresInARow = 0;
    return new Promise((resolve, reject) => {
      const check = () => {
        const all = [...this.tasks.values()];
        const open = all.filter((t) => t.state === 'waiting' || t.state === 'sending').length;
        const hopeless = this.failuresInARow >= (this.lastError instanceof SignInEnded ? 1 : GIVE_UP_AFTER);
        if (open > 0 && !hopeless) return progress(all.length - open, all.length);
        this.watchers.delete(check);
        if (open === 0) resolve();
        else reject(this.lastError);
      };
      this.watchers.add(check);
      this.wake();
      check();
    });
  }

  private pump(): void {
    clearTimeout(this.timer);
    const now = Date.now();
    let sending = 0;
    let next = Infinity;
    for (const task of this.tasks.values()) if (task.state === 'sending') sending++;
    for (const task of this.tasks.values()) {
      if (task.state !== 'waiting') continue;
      if (sending < AT_ONCE && task.notBefore <= now) {
        sending++;
        void this.run(task);
      } else {
        next = Math.min(next, task.notBefore);
      }
    }
    if (sending < AT_ONCE && next < Infinity) this.timer = setTimeout(() => this.pump(), Math.max(0, next - now));
  }

  private async run(task: Task): Promise<void> {
    const key = task.photo.key!;
    const stop = new AbortController();
    const tooLong = setTimeout(() => stop.abort(), TIMEOUT_MS);
    task.state = 'sending';
    task.stop = stop;
    try {
      const id = await this.options.send(task.photo, stop.signal);
      if (this.tasks.get(key) !== task) return;
      task.state = 'sent';
      task.id = id;
      this.failuresInARow = 0;
      this.options.onSent(key, id);
    } catch (err) {
      if (this.tasks.get(key) !== task) return;
      if (err instanceof PhotoRefused) {
        task.state = 'refused';
        return;
      }
      const wait = this.watchers.size > 0 ? RETRY_WHILE_WAITING_MS : RETRY_MS[Math.min(task.tries, RETRY_MS.length - 1)];
      task.state = 'waiting';
      task.tries++;
      task.notBefore = Date.now() + wait;
      this.lastError = err;
      this.failuresInARow++;
    } finally {
      clearTimeout(tooLong);
      this.pump();
      for (const check of [...this.watchers]) check();
    }
  }
}
