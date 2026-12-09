import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { BookOpen, FileDown, Search, ShieldCheck, ShieldOff, CheckCircle2, AlertTriangle, Info, Lightbulb, ChevronRight } from 'lucide-react';
import type { AdminUser } from '../../types';
import { authFetch } from '../../lib/api';
import { MANUAL_ARTICLES, MANUAL_GROUPS, MANUAL_REFERENCE, MANUAL_VERSION } from '../../lib/manual/articles';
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
  /** The manual being saved as PDF (rendered only for printing) */
  const [printing, setPrinting] = useState<'staff' | 'driver' | null>(null);
  const printRef = useRef<HTMLDivElement>(null);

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

  // Save as PDF: render the whole manual, wait for every picture, then open the print window.
  // The file name the browser suggests comes from the page title.
  useEffect(() => {
    if (!printing) return;
    let alive = true;
    const oldTitle = document.title;
    const done = () => { document.title = oldTitle; setPrinting(null); };
    window.addEventListener('afterprint', done);
    const today = new Date().toISOString().slice(0, 10);
    document.title = `${printing === 'driver' ? 'Driver' : 'Admin'}_Manual_${lang === 'ms' ? 'BM' : 'EN'}_${today}`;
    const imgs = Array.from(printRef.current?.querySelectorAll('img') || []) as HTMLImageElement[];
    Promise.all(imgs.map((img) => (img.complete ? Promise.resolve() : new Promise<void>((ok) => { img.onload = () => ok(); img.onerror = () => ok(); }))))
      .then(() => new Promise((ok) => setTimeout(ok, 200)))
      .then(() => { if (alive) window.print(); });
    return () => { alive = false; document.title = oldTitle; window.removeEventListener('afterprint', done); };
  }, [printing, lang]);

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

  const renderArticle = (a: ManualArticle, forPrint = false, number = '') => {
    const who = whoCanDo(a, roles, lang);
    const isDriver = a.access === 'driver';
    const mine = isDriver || canDo(a, myPermissions, isGlobal);
    const related = (a.related || []).map(articleById).filter((r): r is ManualArticle => Boolean(r));
    return (
      <article key={a.id} className={`manual-article bg-white border border-slate-200 rounded-2xl p-6 space-y-5 ${forPrint ? '' : 'shadow-sm'}`}>
        <header className="space-y-1">
          <h2 className="text-xl font-extrabold text-slate-900">{number && <span className="text-blue-600 mr-2">{number}</span>}{t(a.title)}</h2>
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
          {!isDriver && !forPrint && (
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
              <li key={i} className="manual-step flex gap-3">
                <span className="shrink-0 w-7 h-7 rounded-full bg-blue-600 text-white text-xs font-extrabold flex items-center justify-center">{i + 1}</span>
                <div className="flex-1 min-w-0 space-y-3 pt-1">
                  <p className="text-sm text-slate-700 leading-relaxed"><Rich text={t(s.text)} /></p>
                  {s.shot && (
                    <a href={`/manual/${s.shot}.jpg`} target="_blank" rel="noreferrer" title={L('Open full size', 'Buka saiz penuh')} className="block w-fit cursor-zoom-in">
                    <img
                      src={`/manual/${s.shot}.jpg`}
                      alt={t(s.text).replace(/\*\*/g, '')}
                      loading={forPrint ? 'eager' : 'lazy'}
                      onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = 'none'; }}
                      className={`rounded-xl border border-slate-200 shadow-sm ${s.shot.startsWith('m_') ? `manual-phone ${forPrint ? 'w-[78mm]' : 'w-[260px]'}` : 'w-full max-w-[760px]'}`}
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

        {related.length > 0 && !forPrint && (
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

  /** Reference tables (admin edition) */
  const referenceTables = () => (
    <div className="space-y-5">
      {MANUAL_REFERENCE.map((tbl) => (
        <div key={tbl.id} className="manual-keep">
          <h3 className="text-sm font-bold text-slate-800 mb-1">{t(tbl.title)}</h3>
          {tbl.intro && <p className="text-xs text-slate-500 mb-2">{t(tbl.intro)}</p>}
          <table className="w-full text-sm border border-slate-200">
            <thead className="bg-slate-50"><tr>{tbl.head.map((h, i) => <th key={i} className="text-left px-3 py-1.5 border-b border-slate-200">{t(h)}</th>)}</tr></thead>
            <tbody>{tbl.rows.map((r, i) => <tr key={i} className="border-b border-slate-100"><td className="px-3 py-1.5 font-semibold">{t(r[0])}</td><td className="px-3 py-1.5 text-slate-700">{t(r[1])}</td></tr>)}</tbody>
          </table>
        </div>
      ))}
    </div>
  );

  /** The whole manual, laid out for A4 pages: cover, contents, one article per page */
  const printView = (edition: 'staff' | 'driver') => {
    const groups = MANUAL_GROUPS.filter((g) => g.audience === edition)
      .map((g) => ({ g, list: MANUAL_ARTICLES.filter((a) => a.group === g.id) }))
      .filter((x) => x.list.length > 0);
    const title = edition === 'driver' ? L('Driver Manual', 'Manual Pemandu') : L('Administrator Manual', 'Manual Pentadbir');
    const today = new Date().toLocaleDateString(lang === 'ms' ? 'ms-MY' : 'en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
    return (
      <div id="manual-print-root" ref={printRef}>
        <style>{`
          @media screen { #manual-print-root { display: none; } }
          @media print {
            @page { size: A4 portrait; margin: 0; }
            html, body { background: #fff !important; overflow: visible !important; height: auto !important; }
            body > *:not(#manual-print-root) { display: none !important; }
            #manual-print-root { display: block; padding: 0 13mm; color: #0f172a; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
            #manual-print-root .manual-frame { width: 100%; border-collapse: collapse; }
            #manual-print-root .manual-frame > thead td, #manual-print-root .manual-frame > tfoot td { height: 12mm; padding: 0; }
            #manual-print-root .manual-frame > tbody td { padding: 0; }
            #manual-print-root .manual-page { break-before: page; }
            #manual-print-root .manual-step, #manual-print-root .manual-keep, #manual-print-root .manual-article > div { break-inside: avoid; }
            #manual-print-root h2, #manual-print-root h3 { break-after: avoid; }
            #manual-print-root img { max-height: 120mm; width: auto !important; max-width: 100% !important; }
            #manual-print-root img.manual-phone { max-height: 170mm; }
          }
        `}</style>
        {/* The empty header and footer rows repeat on every page: they are the top and bottom margins */}
        <table className="manual-frame">
          <thead><tr><td /></tr></thead>
          <tfoot><tr><td /></tr></tfoot>
          <tbody><tr><td>
            <section className="min-h-[250mm] flex flex-col justify-between">
              <div className="pt-[40mm] space-y-6">
                <div className="w-16 h-16 rounded-2xl bg-blue-600 text-white flex items-center justify-center"><BookOpen className="w-8 h-8" /></div>
                <div className="text-sm font-bold text-blue-700 uppercase tracking-widest">Fleet Pre-Trip Inspection</div>
                <h1 className="text-5xl font-extrabold text-slate-900 leading-tight">{title}</h1>
                <p className="text-lg text-slate-600 max-w-[140mm]">
                  {edition === 'driver'
                    ? L('How to check your truck every morning with your phone, step by step, with pictures.', 'Cara memeriksa lori anda setiap pagi dengan telefon, langkah demi langkah, dengan gambar.')
                    : L('How-to guides for the Admin Portal: each page is one task, who can do it, and the steps.', 'Panduan cara untuk Portal Admin: setiap halaman satu tugas, siapa boleh buat, dan langkahnya.')}
                </p>
              </div>
              <div className="border-t border-slate-200 pt-4 grid grid-cols-3 gap-4 text-sm">
                <div><div className="text-[11px] font-bold text-slate-400 uppercase">{L('Version', 'Versi')}</div><div className="font-semibold">{MANUAL_VERSION}</div></div>
                <div><div className="text-[11px] font-bold text-slate-400 uppercase">{L('Date', 'Tarikh')}</div><div className="font-semibold">{today}</div></div>
                <div><div className="text-[11px] font-bold text-slate-400 uppercase">{L('Open the system', 'Buka sistem')}</div><div className="font-semibold break-all">{siteText}</div></div>
              </div>
            </section>

            <section className="manual-page space-y-5">
              <h2 className="text-2xl font-extrabold text-slate-900">{L('Contents', 'Kandungan')}</h2>
              {groups.map(({ g, list }, gi) => (
                <div key={g.id} className="manual-keep">
                  <div className="text-sm font-extrabold text-blue-800 border-b border-slate-200 pb-1 mb-1">{gi + 1}. {t(g.title)}</div>
                  <ol className="text-sm text-slate-700 space-y-0.5">
                    {list.map((a, ai) => <li key={a.id}><span className="inline-block w-10 text-slate-400">{gi + 1}.{ai + 1}</span>{t(a.title)}</li>)}
                  </ol>
                </div>
              ))}
              {edition === 'staff' && <div className="text-sm font-extrabold text-blue-800 border-b border-slate-200 pb-1">{L('Reference tables', 'Jadual rujukan')}</div>}
            </section>

            {groups.map(({ g, list }, gi) => (
              <React.Fragment key={g.id}>
                {list.map((a, ai) => (
                  <div key={a.id} className="manual-page">
                    {ai === 0 && <div className="text-xs font-extrabold text-blue-700 uppercase tracking-widest mb-2">{gi + 1}. {t(g.title)}</div>}
                    {renderArticle(a, true, `${gi + 1}.${ai + 1}`)}
                  </div>
                ))}
              </React.Fragment>
            ))}

            {edition === 'staff' && (
              <section className="manual-page space-y-4">
                <h2 className="text-2xl font-extrabold text-slate-900">{L('Reference tables', 'Jadual rujukan')}</h2>
                {referenceTables()}
              </section>
            )}
          </td></tr></tbody>
        </table>
      </div>
    );
  };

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
          <button onClick={() => setPrinting('staff')} disabled={Boolean(printing)}
            className="px-3 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-60">
            <FileDown className="w-4 h-4" />{L('Admin manual (PDF)', 'Manual admin (PDF)')}
          </button>
          <button onClick={() => setPrinting('driver')} disabled={Boolean(printing)}
            className="px-3 py-2 rounded-xl bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-60">
            <FileDown className="w-4 h-4" />{L('Driver manual (PDF)', 'Manual pemandu (PDF)')}
          </button>
        </div>
      </div>
      {printing && (
        <div className="no-print text-sm text-blue-900 bg-blue-50 border border-blue-200 rounded-xl px-4 py-2">
          {L('In the print window, choose "Save as PDF" as the printer, then Save.', 'Dalam tetingkap cetak, pilih "Save as PDF" sebagai pencetak, kemudian Save.')}
        </div>
      )}
      {printing && createPortal(printView(printing), document.body)}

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
              <div className="mt-4">{referenceTables()}</div>
            </details>
          )}
        </div>
      </div>
    </div>
  );
}
