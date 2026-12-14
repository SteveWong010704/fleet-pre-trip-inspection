import React, { useEffect, useState } from 'react';
import { X, Loader2, AlertTriangle, CheckCircle2 } from 'lucide-react';
import type { JobStatus } from '../../../lib/maintenanceModel';

export function Card({ title, actions, children, className = '' }: { title?: React.ReactNode; actions?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <div className={`bg-white border border-slate-200 rounded-2xl shadow-sm ${className}`}>
      {(title || actions) && (
        <div className="flex items-center justify-between gap-3 px-5 py-3 border-b border-slate-100">
          <div className="text-sm font-black text-slate-800">{title}</div>
          <div className="flex items-center gap-2">{actions}</div>
        </div>
      )}
      <div className="p-5">{children}</div>
    </div>
  );
}

type BtnKind = 'primary' | 'secondary' | 'danger' | 'success' | 'ghost';
const BTN: Record<BtnKind, string> = {
  primary: 'bg-blue-600 text-white hover:bg-blue-700',
  secondary: 'bg-white text-slate-700 border border-slate-300 hover:bg-slate-50',
  danger: 'bg-rose-600 text-white hover:bg-rose-700',
  success: 'bg-emerald-600 text-white hover:bg-emerald-700',
  ghost: 'text-slate-600 hover:bg-slate-100',
};
export function Btn({ kind = 'primary', busy, children, className = '', ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement> & { kind?: BtnKind; busy?: boolean }) {
  return (
    <button {...rest} disabled={rest.disabled || busy}
      className={`inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold transition disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer ${BTN[kind]} ${className}`}>
      {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
      {children}
    </button>
  );
}

const STATUS_STYLE: Record<JobStatus, string> = {
  pending_approval: 'bg-amber-100 text-amber-800',
  approved: 'bg-sky-100 text-sky-800',
  booked: 'bg-indigo-100 text-indigo-800',
  in_progress: 'bg-blue-100 text-blue-800',
  completed: 'bg-emerald-100 text-emerald-800',
  rejected: 'bg-rose-100 text-rose-800',
  cancelled: 'bg-slate-200 text-slate-600',
};
export function StatusBadge({ status, label }: { status: JobStatus; label: string }) {
  return <span className={`inline-block px-2 py-0.5 rounded-full text-[11px] font-bold whitespace-nowrap ${STATUS_STYLE[status]}`}>{label}</span>;
}
export function Pill({ children, tone = 'slate' }: { children: React.ReactNode; tone?: 'slate' | 'amber' | 'rose' | 'emerald' | 'blue' | 'violet' }) {
  const t = { slate: 'bg-slate-100 text-slate-700', amber: 'bg-amber-100 text-amber-800', rose: 'bg-rose-100 text-rose-800', emerald: 'bg-emerald-100 text-emerald-800', blue: 'bg-blue-100 text-blue-800', violet: 'bg-violet-100 text-violet-800' }[tone];
  return <span className={`inline-block px-2 py-0.5 rounded-full text-[11px] font-bold whitespace-nowrap ${t}`}>{children}</span>;
}

export function Field({ label, hint, children, className = '' }: { label: string; hint?: string; children: React.ReactNode; className?: string }) {
  return (
    <label className={`block ${className}`}>
      <span className="block text-[11px] font-bold uppercase tracking-wide text-slate-500 mb-1">{label}</span>
      {children}
      {hint && <span className="block text-[11px] text-slate-400 mt-1">{hint}</span>}
    </label>
  );
}
export const inputCls = 'w-full px-3 py-2 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500 bg-white disabled:bg-slate-50';

export function Modal({ title, onClose, children, wide, footer }: { title: React.ReactNode; onClose: () => void; children: React.ReactNode; wide?: boolean; footer?: React.ReactNode }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-start justify-center overflow-y-auto p-4 sm:p-8" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`bg-white rounded-2xl shadow-2xl w-full ${wide ? 'max-w-6xl' : 'max-w-xl'}`}>
        <div className="flex items-center justify-between px-5 py-3 border-b border-slate-100 sticky top-0 bg-white rounded-t-2xl z-10">
          <div className="text-base font-black text-slate-800">{title}</div>
          <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-slate-100 cursor-pointer" aria-label="Close"><X className="w-5 h-5" /></button>
        </div>
        <div className="p-5">{children}</div>
        {footer && <div className="px-5 py-3 border-t border-slate-100 flex justify-end gap-2">{footer}</div>}
      </div>
    </div>
  );
}

export function Notice({ kind = 'error', children, onClose }: { kind?: 'error' | 'ok' | 'info'; children: React.ReactNode; onClose?: () => void }) {
  const style = kind === 'error' ? 'bg-rose-50 border-rose-200 text-rose-800' : kind === 'ok' ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-sky-50 border-sky-200 text-sky-800';
  const Icon = kind === 'ok' ? CheckCircle2 : AlertTriangle;
  return (
    <div className={`flex items-start gap-2 px-3 py-2 rounded-xl border text-sm ${style}`}>
      <Icon className="w-4 h-4 mt-0.5 shrink-0" />
      <div className="flex-1">{children}</div>
      {onClose && <button onClick={onClose} className="cursor-pointer" aria-label="Dismiss"><X className="w-4 h-4" /></button>}
    </div>
  );
}

/** Runs an action, shows its error; returns [run, busy, error, setError] */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async <T,>(fn: () => Promise<T>): Promise<T | undefined> => {
    setBusy(true);
    setError('');
    try { return await fn(); } catch (e: any) { setError(e?.message || 'Something went wrong'); return undefined; } finally { setBusy(false); }
  };
  return { run, busy, error, setError };
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <div className="text-center text-sm text-slate-400 py-10">{children}</div>;
}

export function Stat({ label, value, tone = 'slate', onClick }: { label: string; value: React.ReactNode; tone?: 'slate' | 'amber' | 'rose' | 'blue' | 'emerald' | 'indigo'; onClick?: () => void }) {
  const t = { slate: 'text-slate-800', amber: 'text-amber-600', rose: 'text-rose-600', blue: 'text-blue-600', emerald: 'text-emerald-600', indigo: 'text-indigo-600' }[tone];
  return (
    <button onClick={onClick} disabled={!onClick} className="text-left bg-white border border-slate-200 rounded-2xl p-4 shadow-sm hover:border-blue-300 disabled:hover:border-slate-200 cursor-pointer disabled:cursor-default">
      <div className={`text-2xl font-black ${t}`}>{value}</div>
      <div className="text-[11px] font-bold uppercase tracking-wide text-slate-500 mt-1">{label}</div>
    </button>
  );
}

export function Table({ head, rows, empty }: { head: React.ReactNode[]; rows: React.ReactNode[][]; empty?: string }) {
  if (rows.length === 0) return <Empty>{empty || 'Nothing here'}</Empty>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead><tr className="text-left text-[11px] uppercase tracking-wide text-slate-500 border-b border-slate-200">{head.map((h, i) => <th key={i} className="py-2 pr-3 font-bold whitespace-nowrap">{h}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i} className="border-b border-slate-100 hover:bg-slate-50 align-top">{r.map((c, k) => <td key={k} className="py-2 pr-3">{c}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}
