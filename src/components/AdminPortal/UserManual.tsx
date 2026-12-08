import React, { useEffect, useMemo, useState } from 'react';
import { BookOpen, Download, Printer, Search, ShieldCheck, ShieldOff, CheckCircle2, AlertTriangle, Info, Lightbulb, ChevronRight } from 'lucide-react';
import type { AdminUser } from '../../types';
import { authFetch } from '../../lib/api';
import { MANUAL_GROUPS, MANUAL_REFERENCE, MANUAL_VERSION } from '../../lib/manual/articles';
import { articleById, articlesFor, canDo, whoCanDo } from '../../lib/manual/access';
import { DEFAULT_MANUAL_ROLES } from '../../lib/manual/defaultRoles';
import { tr, type ManualArticle, type ManualLang, type ManualRole, type Text } from '../../lib/manual/types';

interface Props {
  activeAdmin: AdminUser;
}

/** Text with **bold** parts */
function Rich({ text }: { text: string }) {
  return (
    <>
      {text.split(/(\*\*[^*]+\*\*)/).filter(Boolean).map((part, i) =>
        part.startsWith('**') && part.endsWith('**') ? <strong key={i} className="font-bold text-slate-900">{part.slice(2, -2)}</strong> : <React.Fragment key={i}>{part}</React.Fragment>
      )}
    </>
  );
}

const NOTE_STYLE = {
  note: { box: 'bg-blue-50 border-blue-400 text-blue-900', icon: Info },
  tip: { box: 'bg-amber-50 border-amber-400 text-amber-900', icon: Lightbulb },
  warn: { box: 'bg-rose-50 border-rose-500 text-rose-900', icon: AlertTriangle },
} as const;

export function UserManual({ activeAdmin }: Props) {
  const [lang, setLang] = useState<ManualLang>('en');
  const [audience, setAudience] = useState<'staff' | 'driver'>('staff');
  const [onlyMine, setOnlyMine] = useState(true);
  const [query, setQuery] = useState('');
  const [roles, setRoles] = useState<ManualRole[]>(DEFAULT_MANUAL_ROLES);
  const [site, setSite] = useState('');
  const [selectedId, setSelectedId] = useState('sign-in');
  const [printAll, setPrintAll] = useState(false);
  const [downloading, setDownloading] = useState('');
  const [error, setError] = useState('');

  const isGlobal = activeAdmin.role === 'Global Admin' || activeAdmin.username === 'steve';
  const myPermissions = activeAdmin.permissions || [];
  const fallbackSite = typeof window !== 'undefined' ? `${window.location.origin}${window.location.pathname}` : '';
  const siteText = site || fallbackSite;

  useEffect(() => {
    let alive = true;
    authFetch('/api/manual/meta')
      .then((r) => r.json())
      .then((data) => {
        if (!alive || !data?.success) return;
        if (Array.isArray(data.roles) && data.roles.length) setRoles(data.roles);
        setSite(String(data.site || ''));
      })
      .catch(() => {});
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (!printAll) return;
    const done = () => setPrintAll(false);
    window.addEventListener('afterprint', done);
    const timer = window.setTimeout(() => window.print(), 300);
    return () => { window.clearTimeout(timer); window.removeEventListener('afterprint', done); };
  }, [printAll]);

  const t = (text: Text) => tr(text, lang).split('{SITE}').join(siteText);
  const L = (en: string, ms: string) => (lang === 'ms' ? ms : en);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return articlesFor(audience).filter((a) => {
      if (audience === 'staff' && onlyMine && !canDo(a, myPermissions, isGlobal)) return false;
      if (!q) return true;
      const hay = [a.title, a.summary, ...a.steps.map((s) => s.text)].map((x) => tr(x, lang)).join(' ').toLowerCase();
      return hay.includes(q);
    });
  }, [audience, onlyMine, query, lang, myPermissions, isGlobal]);

  const selected = visible.find((a) => a.id === selectedId) || visible[0];

  const download = async (edition: 'staff' | 'driver') => {
    setError('');
    setDownloading(edition);
    try {
      const res = await authFetch(`/api/manual/download?lang=${lang}&edition=${edition}&site=${encodeURIComponent(fallbackSite)}`);
      if (!res.ok) throw new Error(L('Could not build the manual', 'Manual tidak dapat dibina'));
      const blob = await res.blob();
      const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') || '')?.[1] || 'Manual.docx';
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    } catch (err: any) {
      setError(err.message || String(err));
    } finally {
      setDownloading('');
    }
  };

  const renderArticle = (a: ManualArticle) => {
    const who = whoCanDo(a, roles, lang);
    const mine = audience === 'driver' || canDo(a, myPermissions, isGlobal);
    const related = (a.related || []).map(articleById).filter((r): r is ManualArticle => Boolean(r));
    return (
      <article key={a.id} className="manual-article bg-white border border-slate-200 rounded-2xl shadow-sm p-6 space-y-5 break-inside-avoid-page">
        <header className="space-y-1">
          <h2 className="text-xl font-extrabold text-slate-900">{t(a.title)}</h2>
          <p className="text-sm text-slate-600">{t(a.summary)}</p>
        </header>

        <div className="grid sm:grid-cols-[160px_1fr] gap-x-4 gap-y-1 text-sm bg-slate-50 border border-slate-200 rounded-xl p-4">
          <div className="font-bold text-slate-500 uppercase text-[11px] tracking-wide pt-0.5">{L('Who can do this', 'Siapa boleh buat')}</div>
          <div className="flex flex-wrap gap-1.5">
            {who.positions.map((p) => (
              <span key={p} className="px-2 py-0.5 rounded-md bg-white border border-slate-200 text-xs font-semibold text-slate-700">{p}</span>
            ))}
          </div>
          <div className="font-bold text-slate-500 uppercase text-[11px] tracking-wide pt-0.5">{L('Needs', 'Perlu')}</div>
          <div className="text-slate-700">
            {who.need}
            {a.masterPassword && L(' + the master password', ' + kata laluan induk')}
          </div>
          {audience === 'staff' && (
            <div className={`sm:col-span-2 mt-2 flex items-center gap-2 text-xs font-bold no-print ${mine ? 'text-emerald-700' : 'text-slate-500'}`}>
              {mine ? <ShieldCheck className="w-4 h-4" /> : <ShieldOff className="w-4 h-4" />}
              {mine ? L('Your account can do this.', 'Akaun anda boleh membuat ini.') : L('Your account cannot do this. Ask someone in a position above.', 'Akaun anda tidak boleh membuat ini. Minta seseorang dalam jawatan di atas.')}
            </div>
          )}
        </div>

        {a.before && a.before.length > 0 && (
          <section>
            <h3 className="text-sm font-extrabold text-slate-800 mb-2">{L('Before you start', 'Sebelum mula')}</h3>
            <ul className="list-disc pl-5 space-y-1 text-sm text-slate-700">
              {a.before.map((b, i) => <li key={i}><Rich text={t(b)} /></li>)}
            </ul>
          </section>
        )}

        <section>
          <h3 className="text-sm font-extrabold text-slate-800 mb-3">{L('Steps', 'Langkah')}</h3>
          <ol className="space-y-4">
            {a.steps.map((s, i) => (
              <li key={i} className="flex gap-3">
                <span className="shrink-0 w-7 h-7 rounded-full bg-blue-600 text-white text-xs font-extrabold flex items-center justify-center">{i + 1}</span>
                <div className="flex-1 min-w-0 space-y-3 pt-1">
                  <p className="text-sm text-slate-700 leading-relaxed"><Rich text={t(s.text)} /></p>
                  {s.shot && (
                    <a href={`/manual/${s.shot}.jpg`} target="_blank" rel="noreferrer" title={L('Open full size', 'Buka saiz penuh')} className="block w-fit cursor-zoom-in">
                    <img
                      src={`/manual/${s.shot}.jpg`}
                      alt={t(s.text).replace(/\*\*/g, '')}
                      loading="lazy"
                      onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = 'none'; }}
                      className={`rounded-xl border border-slate-200 shadow-sm ${s.shot.startsWith('m_') ? 'w-[260px]' : 'w-full max-w-[760px]'}`}
                    />
                    </a>
                  )}
                </div>
              </li>
            ))}
          </ol>
        </section>

        {a.result && (
          <div className="flex gap-2 items-start border-l-4 border-emerald-500 bg-emerald-50 text-emerald-900 rounded-r-xl px-4 py-3 text-sm">
            <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0" />
            <div><strong>{L('Result: ', 'Hasil: ')}</strong><Rich text={t(a.result)} /></div>
          </div>
        )}

        {a.notes?.map((n, i) => {
          const style = NOTE_STYLE[n.kind];
          const Icon = style.icon;
          return (
            <div key={i} className={`flex gap-2 items-start border-l-4 rounded-r-xl px-4 py-3 text-sm ${style.box}`}>
              <Icon className="w-4 h-4 mt-0.5 shrink-0" />
              <div><Rich text={t(n.text)} /></div>
            </div>
          );
        })}

        {a.problems && a.problems.length > 0 && (
          <section>
            <h3 className="text-sm font-extrabold text-slate-800 mb-2">{L('If something goes wrong', 'Jika ada masalah')}</h3>
            <div className="border border-slate-200 rounded-xl overflow-hidden text-sm">
              {a.problems.map((p, i) => (
                <div key={i} className="grid sm:grid-cols-[1fr_2fr] border-b last:border-b-0 border-slate-200">
                  <div className="px-3 py-2 bg-slate-50 font-semibold text-slate-800">{t(p.problem)}</div>
                  <div className="px-3 py-2 text-slate-700"><Rich text={t(p.fix)} /></div>
                </div>
              ))}
            </div>
          </section>
        )}

        {related.length > 0 && !printAll && (
          <section className="no-print">
            <h3 className="text-xs font-extrabold text-slate-500 uppercase tracking-wide mb-2">{L('See also', 'Lihat juga')}</h3>
            <div className="flex flex-wrap gap-2">
              {related.map((r) => (
                <button key={r.id} onClick={() => { setAudience(r.access === 'driver' ? 'driver' : 'staff'); setOnlyMine(false); setQuery(''); setSelectedId(r.id); }}
                  className="text-xs font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-100 rounded-lg px-2.5 py-1 cursor-pointer">
                  {t(r.title)}
                </button>
              ))}
            </div>
          </section>
        )}
      </article>
    );
  };

  if (printAll) {
    return (
      <div className="space-y-6">
        <div className="no-print text-sm text-slate-600">{L('Preparing the print… choose "Save as PDF" as the printer to make a PDF.', 'Menyediakan cetakan… pilih "Save as PDF" sebagai pencetak untuk membuat PDF.')}</div>
        <h1 className="text-2xl font-extrabold text-slate-900">
          Fleet Pre-Trip Inspection — {audience === 'driver' ? L('Driver Manual', 'Manual Pemandu') : L('Administrator Manual', 'Manual Pentadbir')}
        </h1>
        {MANUAL_GROUPS.filter((g) => g.audience === audience).map((g) => {
          const list = visible.filter((a) => a.group === g.id);
          if (!list.length) return null;
          return (
            <section key={g.id} className="space-y-4">
              <h2 className="text-lg font-extrabold text-blue-800 border-b border-slate-200 pb-1">{t(g.title)}</h2>
              {list.map(renderArticle)}
            </section>
          );
        })}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="bg-white border border-slate-200 rounded-2xl shadow-sm p-5 flex flex-col lg:flex-row lg:items-center gap-4 justify-between no-print">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-blue-600 text-white flex items-center justify-center"><BookOpen className="w-5 h-5" /></div>
          <div>
            <h1 className="text-lg font-extrabold text-slate-900">{L('User Manual', 'Manual Pengguna')}</h1>
            <p className="text-xs text-slate-500">
              {L(`How-to guides · version ${MANUAL_VERSION} · "Who can do this" follows the current permission matrix`, `Panduan cara · versi ${MANUAL_VERSION} · "Siapa boleh buat" mengikut matriks kebenaran semasa`)}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded-xl border border-slate-200 overflow-hidden text-xs font-bold">
            {(['en', 'ms'] as const).map((l) => (
              <button key={l} onClick={() => setLang(l)} className={`px-3 py-2 cursor-pointer ${lang === l ? 'bg-slate-900 text-white' : 'bg-white text-slate-600 hover:bg-slate-50'}`}>
                {l === 'en' ? 'English' : 'Bahasa Melayu'}
              </button>
            ))}
          </div>
          <button onClick={() => download('staff')} disabled={Boolean(downloading)}
            className="px-3 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-60">
            <Download className="w-4 h-4" />{downloading === 'staff' ? L('Building…', 'Membina…') : L('Admin manual (Word)', 'Manual admin (Word)')}
          </button>
          <button onClick={() => download('driver')} disabled={Boolean(downloading)}
            className="px-3 py-2 rounded-xl bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-60">
            <Download className="w-4 h-4" />{downloading === 'driver' ? L('Building…', 'Membina…') : L('Driver manual (Word)', 'Manual pemandu (Word)')}
          </button>
          <button onClick={() => setPrintAll(true)}
            className="px-3 py-2 rounded-xl bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-bold flex items-center gap-1.5 cursor-pointer">
            <Printer className="w-4 h-4" />{L('Print / Save as PDF', 'Cetak / Simpan PDF')}
          </button>
        </div>
      </div>
      {error && <div className="no-print text-sm text-rose-700 bg-rose-50 border border-rose-200 rounded-xl px-4 py-2">{error}</div>}

      <div className="grid lg:grid-cols-[300px_1fr] gap-4 items-start">
        <aside className="bg-white border border-slate-200 rounded-2xl shadow-sm p-4 space-y-4 no-print lg:sticky lg:top-4">
          <div className="flex rounded-xl bg-slate-100 p-1 text-xs font-bold">
            {(['staff', 'driver'] as const).map((a) => (
              <button key={a} onClick={() => setAudience(a)} className={`flex-1 px-2 py-1.5 rounded-lg cursor-pointer ${audience === a ? 'bg-white shadow text-slate-900' : 'text-slate-500'}`}>
                {a === 'staff' ? L('Admin Portal', 'Portal Admin') : L('Drivers (phone)', 'Pemandu (telefon)')}
              </button>
            ))}
          </div>
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={L('Search, e.g. route', 'Cari, contoh laluan')}
              className="w-full pl-9 pr-3 py-2 text-sm border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500" />
          </div>
          {audience === 'staff' && (
            <label className="flex items-center gap-2 text-xs font-semibold text-slate-600 cursor-pointer">
              <input type="checkbox" checked={onlyMine} onChange={(e) => setOnlyMine(e.target.checked)} className="w-4 h-4 accent-blue-600" />
              {L('Only what my account can do', 'Hanya yang akaun saya boleh buat')}
            </label>
          )}
          <nav className="space-y-4 max-h-[65vh] overflow-y-auto pr-1">
            {MANUAL_GROUPS.filter((g) => g.audience === audience).map((g) => {
              const list = visible.filter((a) => a.group === g.id);
              if (!list.length) return null;
              return (
                <div key={g.id}>
                  <div className="text-[11px] font-extrabold text-slate-400 uppercase tracking-wide mb-1">{t(g.title)}</div>
                  {list.map((a) => (
                    <button key={a.id} onClick={() => setSelectedId(a.id)}
                      className={`w-full text-left text-sm px-2.5 py-1.5 rounded-lg flex items-center gap-1 cursor-pointer ${selected?.id === a.id ? 'bg-blue-50 text-blue-800 font-bold' : 'text-slate-700 hover:bg-slate-50'}`}>
                      <ChevronRight className="w-3.5 h-3.5 shrink-0 opacity-50" /><span>{t(a.title)}</span>
                    </button>
                  ))}
                </div>
              );
            })}
            {visible.length === 0 && <p className="text-sm text-slate-500">{L('Nothing found.', 'Tiada hasil.')}</p>}
          </nav>
        </aside>

        <div className="space-y-4">
          {selected ? renderArticle(selected) : null}
          {audience === 'staff' && !query && (
            <details className="bg-white border border-slate-200 rounded-2xl shadow-sm p-5 no-print">
              <summary className="text-sm font-extrabold text-slate-800 cursor-pointer">{L('Reference tables', 'Jadual rujukan')}</summary>
              <div className="space-y-5 mt-4">
                {MANUAL_REFERENCE.map((tbl) => (
                  <div key={tbl.id}>
                    <h3 className="text-sm font-bold text-slate-800 mb-1">{t(tbl.title)}</h3>
                    {tbl.intro && <p className="text-xs text-slate-500 mb-2">{t(tbl.intro)}</p>}
                    <table className="w-full text-sm border border-slate-200">
                      <thead className="bg-slate-50"><tr>{tbl.head.map((h, i) => <th key={i} className="text-left px-3 py-1.5 border-b border-slate-200">{t(h)}</th>)}</tr></thead>
                      <tbody>{tbl.rows.map((r, i) => <tr key={i} className="border-b border-slate-100"><td className="px-3 py-1.5 font-semibold">{t(r[0])}</td><td className="px-3 py-1.5 text-slate-700">{t(r[1])}</td></tr>)}</tbody>
                    </table>
                  </div>
                ))}
              </div>
            </details>
          )}
        </div>
      </div>
    </div>
  );
}
