import { useEffect, useState } from 'react';
import { authFetch } from '../lib/api';

/** Only on the Vercel preview: says the data is made up, and puts the demo data back */
export function PreviewBanner() {
  const [show, setShow] = useState(false);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    fetch('/api/preview/info').then((r) => (r.ok ? r.json() : null)).then((d) => setShow(d?.preview === true)).catch(() => undefined);
  }, []);
  if (!show) return null;

  const reset = async () => {
    setBusy(true); setError('');
    try {
      const r = await authFetch('/api/preview/reset', { method: 'POST' });
      if (!r.ok) throw new Error((await r.json().catch(() => null))?.error || 'Could not reset the demo data.');
      window.location.reload();
    } catch (e: any) { setError(e.message); setBusy(false); }
  };
  const btn = 'px-3 py-1 rounded-lg font-bold cursor-pointer disabled:opacity-50';
  return (
    <div className="mb-4 flex flex-wrap items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-4 py-2 text-xs text-amber-900">
      <span className="mr-auto"><b>Preview:</b> demo data only, not the real system.</span>
      {error && <span className="font-bold text-rose-700">{error}</span>}
      {asking ? <>
        <span>Delete everything you did here and start again?</span>
        <button className={`${btn} bg-rose-600 text-white`} disabled={busy} onClick={reset}>{busy ? 'Resetting…' : 'Yes, reset'}</button>
        <button className={`${btn} bg-white border border-amber-300`} disabled={busy} onClick={() => setAsking(false)}>Cancel</button>
      </> : <button className={`${btn} bg-white border border-amber-300`} onClick={() => setAsking(true)}>Reset demo data</button>}
    </div>
  );
}
