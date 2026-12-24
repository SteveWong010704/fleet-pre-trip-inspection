import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { PhotoRefused, PhotoUploads, SignInEnded } from '../src/lib/photoUploads';
import { PhotosMissing, sendInspection } from '../src/lib/sendInspection';
import type { InspectionPhoto, InspectionRecord } from '../src/types';

const photo = (key: string, slotIndex = 0): InspectionPhoto => ({ key, url: `data:image/jpeg;base64,${key}`, itemId: 'tires_wheels', slotIndex, timestamp: '2026-12-24T00:00:00Z' });

/** A phone with a connection the test controls: every photo waits until `answer` is called for it. */
function phone(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const open = new Map<string, { resolve: (id: string) => void; reject: (e: unknown) => void; signal: AbortSignal }>();
  const asked: string[] = [];
  const sent = new Map<string, string>();
  let offline: unknown = null;
  const uploads = new PhotoUploads({
    send: (p, signal) => {
      asked.push(p.key!);
      if (offline) return Promise.reject(offline);
      return new Promise((resolve, reject) => open.set(p.key!, { resolve, reject, signal }));
    },
    onSent: (key, id) => { sent.set(key, id); },
  });
  const settle = () => new Promise((r) => setImmediate(r));
  return {
    uploads, asked, sent, open, settle,
    setOffline: (error: unknown) => { offline = error; },
    answer: async (key: string, result: string | Error) => {
      const waiting = open.get(key)!;
      open.delete(key);
      if (typeof result === 'string') waiting.resolve(result);
      else waiting.reject(result);
      await settle();
    },
    later: async (ms: number) => { t.mock.timers.tick(ms); await settle(); },
  };
}

test('photos are sent right after they were taken, two at a time', async (t) => {
  const p = phone(t);
  p.uploads.sync([photo('a'), photo('b'), photo('c')]);
  assert.deepEqual(p.asked, ['a', 'b']);
  await p.answer('b', 'ph_b');
  assert.deepEqual(p.asked, ['a', 'b', 'c']);
  assert.equal(p.sent.get('b'), 'ph_b');
  assert.equal(p.uploads.idOf(photo('b')), 'ph_b');
  assert.equal(p.uploads.idOf(photo('a')), undefined);
});

test('without a connection the photos wait, and go as soon as there is one', async (t) => {
  const p = phone(t);
  p.setOffline(new TypeError('Failed to fetch'));
  p.uploads.sync([photo('a')]);
  await p.settle();
  await p.later(1000);
  assert.equal(p.asked.length, 1, 'not again before two seconds');
  await p.later(1000);
  assert.equal(p.asked.length, 2);
  p.setOffline(null);
  p.uploads.wake(); // the phone says it is online again
  assert.equal(p.asked.length, 3);
  await p.answer('a', 'ph_a');
  assert.equal(p.sent.get('a'), 'ph_a');
  await p.later(60_000);
  assert.equal(p.asked.length, 3, 'nothing is sent twice');
});

test('a connection that hangs is given up after a while and tried again', async (t) => {
  const p = phone(t);
  p.uploads.sync([photo('a')]);
  const first = p.open.get('a')!;
  first.signal.addEventListener('abort', () => first.reject(new DOMException('stopped', 'AbortError')));
  await p.later(45_000);
  assert.ok(first.signal.aborted);
  await p.later(2000);
  assert.deepEqual(p.asked, ['a', 'a']);
});

test('a photo that was taken again replaces the first one', async (t) => {
  const p = phone(t);
  p.uploads.sync([photo('old')]);
  const { signal } = p.open.get('old')!;
  p.uploads.sync([photo('new')]);
  assert.ok(signal.aborted);
  await p.answer('old', 'ph_old'); // arrived after all: nobody wants it any more
  assert.equal(p.sent.has('old'), false);
  await p.answer('new', 'ph_new');
  assert.equal(p.uploads.idOf(photo('new')), 'ph_new');
});

test('a photo that lost its id on the way through the screens gets it back', async (t) => {
  const p = phone(t);
  p.uploads.sync([photo('a')]);
  await p.answer('a', 'ph_a');
  p.sent.clear();
  p.uploads.sync([photo('a'), photo('b')]);
  assert.equal(p.sent.get('a'), 'ph_a');
  assert.deepEqual(p.asked, ['a', 'b']);
});

test('photos of a restored inspection that were already sent are not sent again', async (t) => {
  const p = phone(t);
  p.uploads.sync([{ ...photo('a'), uploadId: 'ph_a' }, photo('b')]);
  assert.deepEqual(p.asked, ['b']);
  assert.equal(p.uploads.idOf(photo('a')), 'ph_a');
});

test('the submit waits for the last photos and says how many are done', async (t) => {
  const p = phone(t);
  p.uploads.sync([photo('a'), photo('b'), photo('c')]);
  await p.answer('a', 'ph_a');
  const seen: string[] = [];
  let done = false;
  const finished = p.uploads.finish((sent, total) => seen.push(`${sent}/${total}`)).then(() => { done = true; });
  await p.answer('b', 'ph_b');
  assert.equal(done, false);
  await p.answer('c', 'ph_c');
  await finished;
  assert.deepEqual([...new Set(seen)], ['1/3', '2/3']);
  await p.uploads.finish(() => assert.fail('nothing is left to send'));
});

test('the submit gives up soon when nothing gets through, and works at the next try', async (t) => {
  const p = phone(t);
  const lost = new TypeError('Failed to fetch');
  p.setOffline(lost);
  p.uploads.sync([photo('a'), photo('b')]);
  await p.settle();
  let problem: unknown;
  const finished = p.uploads.finish(() => {}).catch((e) => { problem = e; });
  await p.settle();
  await p.later(1500);
  await p.later(1500);
  await finished;
  assert.equal(problem, lost);

  p.setOffline(null);
  const again = p.uploads.finish(() => {});
  await p.answer('a', 'ph_a');
  await p.answer('b', 'ph_b');
  await again;
});

test('a sign-in that ended is reported at once', async (t) => {
  const p = phone(t);
  p.setOffline(new SignInEnded('again please'));
  p.uploads.sync([photo('a')]);
  await assert.rejects(p.uploads.finish(() => {}), SignInEnded);
});

const record = (photos: InspectionPhoto[]) => ({ id: 'INSP-1', photos } as InspectionRecord);

test('the inspection names the photos; one the server refused goes inside', async (t) => {
  const p = phone(t);
  const photos = [photo('a', 0), photo('b', 1)];
  p.uploads.sync(photos);
  await p.answer('a', 'ph_a');
  await p.answer('b', new PhotoRefused('not a photo'));
  let posted: InspectionPhoto[] = [];
  const saved = await sendInspection(photos, p.uploads, async (named) => {
    posted = named;
    return record([{ ...photo('x', 0), url: '/uploads/1.jpg' }, { ...photo('x', 1), url: '/uploads/2.jpg' }]);
  }, () => {});
  assert.deepEqual(posted.map((x) => [x.url, x.uploadId, x.key]), [['', 'ph_a', undefined], [photos[1].url, undefined, undefined]]);
  // The pass shows the phone's own pictures instead of downloading them again
  assert.deepEqual(saved.photos.map((x) => x.url), photos.map((x) => x.url));
});

test('photos the server does not have any more are sent again, and go inside as a last resort', async (t) => {
  const p = phone(t);
  const photos = [photo('a')];
  p.uploads.sync(photos);
  await p.answer('a', 'ph_1');
  const posted: InspectionPhoto[][] = [];
  const sending = sendInspection(photos, p.uploads, async (named) => {
    posted.push(named);
    if (posted.length < 3) throw new PhotosMissing('1 photo did not arrive', [named[0].uploadId!]);
    return record([]);
  }, () => {});
  await p.settle();
  await p.answer('a', 'ph_2');
  await sending;
  assert.deepEqual(posted.map(([x]) => x.uploadId || 'inside'), ['ph_1', 'ph_2', 'inside']);
});

test('any other problem with the submit is passed on', async (t) => {
  const p = phone(t);
  await assert.rejects(sendInspection([], p.uploads, async () => { throw new Error('Already inspected'); }, () => {}), /Already inspected/);
});
