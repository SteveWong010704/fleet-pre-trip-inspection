import React, { useEffect, useState } from 'react';
import { ArrowUp, ArrowDown, Trash2, Plus } from 'lucide-react';
import { mApi } from '../../../lib/maintenanceApi';
import {
  JOB_CATEGORIES, JOB_CATEGORY_LABELS, STEP_KINDS, STEP_KIND_LABELS, ON_FAIL, ON_FAIL_LABELS, VENDOR_KINDS,
  type Outlet, type Vendor, type JobType, type ApproverRole, type Part, type StepDef, type MaintenanceSettings,
} from '../../../lib/maintenanceModel';
import { useMaint } from './context';
import { Card, Table, Btn, Notice, Pill, Modal, Field, inputCls, useAction } from './ui';

type Kind = 'outlets' | 'vendors' | 'jobTypes' | 'approverRoles' | 'parts';
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const list = (s: string) => s.split(/[,\n]/).map((x) => x.trim()).filter(Boolean);

/** A text box for a list: keeps what is typed (commas, new lines) and passes the cleaned list up */
function ListInput({ value, onChange, rows }: { value: string[]; onChange: (v: string[]) => void; rows?: number }) {
  const [text, setText] = useState(value.join(rows ? '\n' : ', '));
  const change = (t: string) => { setText(t); onChange(list(t)); };
  return rows
    ? <textarea rows={rows} value={text} onChange={(e) => change(e.target.value)} className={inputCls} />
    : <input value={text} onChange={(e) => change(e.target.value)} className={inputCls} />;
}

export function SetupView() {
  const { setup, reloadSetup } = useMaint();
  const [tab, setTab] = useState<Kind | 'settings'>('jobTypes');
  const [edit, setEdit] = useState<{ kind: Kind; item: any; isNew: boolean } | null>(null);
  const [error, setError] = useState('');
  const [ok, setOk] = useState('');

  const remove = async (kind: Kind, id: string, name: string) => {
    if (!window.confirm(`Delete "${name}"?`)) return;
    try { await mApi.deleteSetup(kind, id); await reloadSetup(); setOk(`Deleted ${name}`); } catch (e: any) { setError(e.message); }
  };
  const tabs: { id: Kind | 'settings'; label: string }[] = [
    { id: 'jobTypes', label: `Job types (${setup.jobTypes.length})` },
    { id: 'approverRoles', label: `Approvers (${setup.approverRoles.length})` },
    { id: 'outlets', label: `Outlets (${setup.outlets.length})` },
    { id: 'vendors', label: `Vendors (${setup.vendors.length})` },
    { id: 'parts', label: `Parts (${setup.parts.length})` },
    { id: 'settings', label: 'Settings' },
  ];
  const actions = (kind: Kind, item: any) => <div className="flex gap-1">
    <Btn kind="ghost" onClick={() => setEdit({ kind, item: structuredClone(item), isNew: false })}>Edit</Btn>
    <button className="p-2 text-rose-600 hover:bg-rose-50 rounded-lg cursor-pointer" aria-label="Delete" onClick={() => remove(kind, item.id, item.name)}><Trash2 className="w-4 h-4" /></button>
  </div>;
  const roleNames = (ids: string[] = []) => ids.map((id) => setup.approverRoles.find((r) => r.id === id)?.name || id).join(' + ');

  return (
    <div className="space-y-4">
      {error && <Notice onClose={() => setError('')}>{error}</Notice>}
      {ok && <Notice kind="ok" onClose={() => setOk('')}>{ok}</Notice>}
      <div className="flex flex-wrap gap-1">
        {tabs.map((t) => <button key={t.id} onClick={() => setTab(t.id)} className={`px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer ${tab === t.id ? 'bg-blue-600 text-white' : 'bg-white border border-slate-200 text-slate-600'}`}>{t.label}</button>)}
      </div>

      {tab === 'jobTypes' && <Card title="Job types: steps and who approves" actions={<>
        <Btn kind="secondary" onClick={async () => { if (!window.confirm('Put back the built-in job types (Scheduled, Preventive, Repair, Pre-Puspakom)? Your own job types stay.')) return; try { await mApi.restoreJobTypes(); await reloadSetup(); setOk('Built-in job types restored'); } catch (e: any) { setError(e.message); } }}>Restore built-in</Btn>
        <Btn onClick={() => setEdit({ kind: 'jobTypes', isNew: true, item: { name: '', category: 'repair', approvalRoles: ['coo'], defaultMinutes: 120, steps: [{ name: 'Repair', kind: 'inhouse' }], active: true } })}>Add job type</Btn></>}>
        <Table head={['Job type', 'Approval before work', 'Steps', 'Outlet time', '']}
          rows={setup.jobTypes.map((t) => [<><b>{t.name}</b> {!t.active && <Pill>inactive</Pill>}<div className="text-xs text-slate-500">{JOB_CATEGORY_LABELS[t.category]}</div></>,
            t.approvalRoles.length ? roleNames(t.approvalRoles) : <Pill tone="emerald">Not needed</Pill>,
            <ol className="text-xs list-decimal ml-4">{t.steps.map((s) => <li key={s.id}>{s.name}{s.kind === 'approval' ? ` (sign: ${roleNames(s.approverRoles)})` : ''}{s.hasResult ? ' · Pass/Fail' : ''}</li>)}</ol>,
            `${t.defaultMinutes} min`, actions('jobTypes', t)])} />
      </Card>}

      {tab === 'approverRoles' && <Card title="Approver roles: who signs" actions={<Btn onClick={() => setEdit({ kind: 'approverRoles', isNew: true, item: { name: '', members: [], delegate: null } })}>Add role</Btn>}>
        <p className="text-xs text-slate-500 mb-2">Members are admin portal usernames. A delegate signs for the role only between the two dates (for leave).</p>
        <Table head={['Role', 'Members', 'Delegate', '']}
          rows={setup.approverRoles.map((r) => [<b>{r.name}</b>, r.members.length ? r.members.join(', ') : <Pill tone="amber">Nobody yet</Pill>, r.delegate ? `${r.delegate.username} (${r.delegate.from} to ${r.delegate.to})` : '-', actions('approverRoles', r)])} />
      </Card>}

      {tab === 'outlets' && <Card title="Service outlets" actions={<Btn onClick={() => setEdit({ kind: 'outlets', isNew: true, item: { name: '', regionId: '', bays: 2, open: '08:00', close: '17:00', breakStart: '13:00', breakEnd: '14:00', slotMinutes: 60, closedWeekdays: [0], closedDates: [], active: true } })}>Add outlet</Btn>}>
        <Table head={['Outlet', 'Region', 'Bays', 'Hours', 'Closed', '']}
          rows={setup.outlets.map((o) => [<><b>{o.name}</b> {!o.active && <Pill>inactive</Pill>}</>, o.regionId || '-', o.bays, `${o.open}–${o.close}${o.breakStart ? ` (break ${o.breakStart}–${o.breakEnd})` : ''} · ${o.slotMinutes} min`, <span className="text-xs">{o.closedWeekdays.map((d) => WEEKDAYS[d]).join(', ')}{o.closedDates.length ? ` + ${o.closedDates.length} dates` : ''}</span>, actions('outlets', o)])} />
      </Card>}

      {tab === 'vendors' && <Card title="Vendors and places" actions={<Btn onClick={() => setEdit({ kind: 'vendors', isNew: true, item: { name: '', kind: 'workshop', active: true } })}>Add vendor</Btn>}>
        <Table head={['Vendor', 'Kind', 'Contact', '']}
          rows={setup.vendors.map((v) => [<><b>{v.name}</b> {!v.active && <Pill>inactive</Pill>}</>, v.kind, <span className="text-xs">{[v.contact, v.phone, v.email].filter(Boolean).join(' · ')}</span>, actions('vendors', v)])} />
      </Card>}

      {tab === 'parts' && <Card title="Parts and materials" actions={<Btn onClick={() => setEdit({ kind: 'parts', isNew: true, item: { code: '', name: '', category: setup.partCategories[0] || 'Other', unit: 'pcs', unitCost: 0, minStock: 0, active: true } })}>Add part</Btn>}>
        <Table head={['Code', 'Name', 'Category', 'Unit', 'Unit cost', 'Min stock', '']}
          rows={setup.parts.map((p) => [p.code, <>{p.name} {!p.active && <Pill>inactive</Pill>}</>, p.category, p.unit, `RM ${p.unitCost.toFixed(2)}`, p.minStock, actions('parts', p)])} />
      </Card>}

      {tab === 'settings' && <SettingsCard onSaved={() => setOk('Settings saved')} />}

      {edit && <EditModal kind={edit.kind} item={edit.item} isNew={edit.isNew} onClose={() => setEdit(null)} onSaved={async () => { setEdit(null); await reloadSetup(); setOk('Saved'); }} />}
    </div>
  );
}

function EditModal({ kind, item: initial, isNew, onClose, onSaved }: { kind: Kind; item: any; isNew: boolean; onClose: () => void; onSaved: () => void }) {
  const [item, setItem] = useState<any>(initial);
  const { run, busy, error } = useAction();
  const set = (k: string, v: unknown) => setItem({ ...item, [k]: v });
  const title = `${isNew ? 'Add' : 'Edit'} ${{ outlets: 'outlet', vendors: 'vendor', jobTypes: 'job type', approverRoles: 'approver role', parts: 'part' }[kind]}`;
  return (
    <Modal title={title} wide={kind === 'jobTypes'} onClose={onClose}
      footer={<><Btn kind="secondary" onClick={onClose}>Cancel</Btn><Btn busy={busy} onClick={() => run(async () => { await mApi.saveSetup(kind, item, isNew); onSaved(); })}>Save</Btn></>}>
      <div className="space-y-3">
        {error && <Notice>{error}</Notice>}
        {kind === 'outlets' && <OutletForm o={item} set={set} />}
        {kind === 'vendors' && <VendorForm v={item} set={set} />}
        {kind === 'approverRoles' && <RoleForm r={item} set={set} />}
        {kind === 'parts' && <PartForm p={item} set={set} />}
        {kind === 'jobTypes' && <JobTypeForm t={item} setT={setItem} />}
        {kind !== 'approverRoles' && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={item.active !== false} onChange={(e) => set('active', e.target.checked)} />Active (inactive items stay in history but cannot be picked)</label>}
      </div>
    </Modal>
  );
}

type Setter = (k: string, v: unknown) => void;
const Txt = ({ label, value, onChange, type = 'text', hint }: { label: string; value: any; onChange: (v: string) => void; type?: string; hint?: string }) =>
  <Field label={label} hint={hint}><input type={type} value={value ?? ''} onChange={(e) => onChange(e.target.value)} className={inputCls} /></Field>;

function OutletForm({ o, set }: { o: Outlet; set: Setter }) {
  return <div className="grid grid-cols-2 gap-3">
    <Txt label="Name" value={o.name} onChange={(v) => set('name', v)} />
    <Txt label="Region" value={o.regionId} onChange={(v) => set('regionId', v.toUpperCase())} hint="Region code, e.g. CENTRAL" />
    <Txt label="Bays (lorries at the same time)" type="number" value={o.bays} onChange={(v) => set('bays', Number(v))} />
    <Field label="Slot length"><select value={o.slotMinutes} onChange={(e) => set('slotMinutes', Number(e.target.value))} className={inputCls}>{[15, 30, 60, 90, 120].map((m) => <option key={m} value={m}>{m} minutes</option>)}</select></Field>
    <Txt label="Opens" type="time" value={o.open} onChange={(v) => set('open', v)} />
    <Txt label="Closes" type="time" value={o.close} onChange={(v) => set('close', v)} />
    <Txt label="Break from" type="time" value={o.breakStart} onChange={(v) => set('breakStart', v)} />
    <Txt label="Break to" type="time" value={o.breakEnd} onChange={(v) => set('breakEnd', v)} />
    <Field label="Closed every" className="col-span-2"><div className="flex flex-wrap gap-3">{WEEKDAYS.map((w, i) => <label key={w} className="text-sm flex items-center gap-1"><input type="checkbox" checked={o.closedWeekdays.includes(i)} onChange={(e) => set('closedWeekdays', e.target.checked ? [...o.closedWeekdays, i] : o.closedWeekdays.filter((x) => x !== i))} />{w}</label>)}</div></Field>
    <Field label="Closed on dates" hint="One date per line (YYYY-MM-DD). Public holidays from Email Reports are closed too." className="col-span-2"><ListInput rows={3} value={o.closedDates} onChange={(v) => set('closedDates', v)} /></Field>
    <Txt label="Address" value={o.address} onChange={(v) => set('address', v)} />
  </div>;
}

function VendorForm({ v, set }: { v: Vendor; set: Setter }) {
  return <div className="grid grid-cols-2 gap-3">
    <Txt label="Name" value={v.name} onChange={(x) => set('name', x)} />
    <Field label="Kind"><select value={v.kind} onChange={(e) => set('kind', e.target.value)} className={inputCls}>{VENDOR_KINDS.map((k) => <option key={k} value={k}>{k}</option>)}</select></Field>
    <Txt label="Contact person" value={v.contact} onChange={(x) => set('contact', x)} />
    <Txt label="Phone" value={v.phone} onChange={(x) => set('phone', x)} />
    <Txt label="Email" value={v.email} onChange={(x) => set('email', x)} />
    <Txt label="Address" value={v.address} onChange={(x) => set('address', x)} />
  </div>;
}

function RoleForm({ r, set }: { r: ApproverRole; set: Setter }) {
  const dlg = r.delegate || { username: '', from: '', to: '' };
  const setD = (k: string, val: string) => set('delegate', { ...dlg, [k]: val });
  return <div className="space-y-3">
    <Txt label="Role name" value={r.name} onChange={(x) => set('name', x)} />
    <Field label="Members (usernames, comma separated)" hint="Staff who sign for this role. They log in to the admin portal."><ListInput value={r.members} onChange={(v) => set('members', v)} /></Field>
    <div className="grid grid-cols-3 gap-3">
      <Txt label="Delegate username" value={dlg.username} onChange={(x) => setD('username', x)} />
      <Txt label="From" type="date" value={dlg.from} onChange={(x) => setD('from', x)} />
      <Txt label="To" type="date" value={dlg.to} onChange={(x) => setD('to', x)} />
    </div>
    {r.delegate && <Btn kind="ghost" onClick={() => set('delegate', null)}>Remove delegate</Btn>}
  </div>;
}

function PartForm({ p, set }: { p: Part; set: Setter }) {
  const { setup } = useMaint();
  return <div className="grid grid-cols-2 gap-3">
    <Txt label="Code" value={p.code} onChange={(x) => set('code', x.toUpperCase())} />
    <Txt label="Name" value={p.name} onChange={(x) => set('name', x)} />
    <Field label="Category"><input list="part-cats" value={p.category} onChange={(e) => set('category', e.target.value)} className={inputCls} /><datalist id="part-cats">{setup.partCategories.map((c) => <option key={c} value={c} />)}</datalist></Field>
    <Txt label="Unit" value={p.unit} onChange={(x) => set('unit', x)} hint="L, pcs, set…" />
    <Txt label="Unit cost (RM)" type="number" value={p.unitCost} onChange={(x) => set('unitCost', Number(x))} hint="Used until stock in sets an average" />
    <Txt label="Min stock (per outlet)" type="number" value={p.minStock} onChange={(x) => set('minStock', Number(x))} />
  </div>;
}

function JobTypeForm({ t, setT }: { t: JobType; setT: (t: JobType) => void }) {
  const { setup } = useMaint();
  const set = (k: keyof JobType, v: unknown) => setT({ ...t, [k]: v });
  const setStep = (i: number, s: Partial<StepDef>) => set('steps', t.steps.map((x, k) => (k === i ? { ...x, ...s } : x)));
  const move = (i: number, d: number) => { const s = [...t.steps]; const [x] = s.splice(i, 1); s.splice(i + d, 0, x); set('steps', s); };
  const roles = (sel: string[] = [], onChange: (v: string[]) => void) => <div className="flex flex-wrap gap-3">{setup.approverRoles.map((r) => <label key={r.id} className="text-sm flex items-center gap-1"><input type="checkbox" checked={sel.includes(r.id)} onChange={(e) => onChange(e.target.checked ? [...sel, r.id] : sel.filter((x) => x !== r.id))} />{r.name}</label>)}</div>;
  return <div className="space-y-3">
    <div className="grid grid-cols-3 gap-3">
      <Txt label="Name" value={t.name} onChange={(v) => set('name', v)} />
      <Field label="Category"><select value={t.category} onChange={(e) => set('category', e.target.value)} className={inputCls}>{JOB_CATEGORIES.map((c) => <option key={c} value={c}>{JOB_CATEGORY_LABELS[c]}</option>)}</select></Field>
      <Txt label="Outlet time (minutes)" type="number" value={t.defaultMinutes} onChange={(v) => set('defaultMinutes', Number(v))} />
    </div>
    <Field label="Must approve before work starts (all ticked roles)" hint="None ticked = no approval needed">{roles(t.approvalRoles, (v) => set('approvalRoles', v))}</Field>
    <div className="flex gap-4 text-sm">
      <label className="flex items-center gap-1"><input type="checkbox" checked={!!t.setsNextService} onChange={(e) => set('setsNextService', e.target.checked)} />Sets next service due</label>
      <label className="flex items-center gap-1"><input type="checkbox" checked={!!t.setsPuspakom} onChange={(e) => set('setsPuspakom', e.target.checked)} />Sets next Puspakom date</label>
    </div>
    <div className="text-xs font-bold uppercase text-slate-500">Steps, in order</div>
    {t.steps.map((s, i) => (
      <div key={i} className="rounded-xl border border-slate-200 p-3 space-y-2">
        <div className="flex flex-wrap items-end gap-2">
          <span className="font-black text-slate-400 pb-2">{i + 1}</span>
          <Field label="Step name" className="flex-1 min-w-48"><input value={s.name} onChange={(e) => setStep(i, { name: e.target.value })} className={inputCls} /></Field>
          <Field label="Kind"><select value={s.kind} onChange={(e) => setStep(i, { kind: e.target.value as StepDef['kind'] })} className={inputCls}>{STEP_KINDS.map((k) => <option key={k} value={k}>{STEP_KIND_LABELS[k]}</option>)}</select></Field>
          {(s.kind === 'vendor' || s.kind === 'move') && <Field label={s.kind === 'move' ? 'Lorry goes to' : 'Vendor'}><select value={s.vendorId || (s.kind === 'move' ? `@${s.destination || 'HQ'}` : '')} onChange={(e) => { const v = e.target.value; setStep(i, v.startsWith('@') ? { vendorId: undefined, destination: v.slice(1) } : { vendorId: v || undefined, destination: undefined }); }} className={inputCls}>
            {s.kind === 'move' ? <><option value="@HQ">HQ</option>{setup.outlets.map((o) => <option key={o.id} value={`@${o.id}`}>{o.name}</option>)}</> : <option value="">-</option>}
            {setup.vendors.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select></Field>}
          <div className="flex gap-1 pb-1">
            <button disabled={i === 0} onClick={() => move(i, -1)} className="p-1.5 rounded hover:bg-slate-100 disabled:opacity-30 cursor-pointer" aria-label="Move up"><ArrowUp className="w-4 h-4" /></button>
            <button disabled={i === t.steps.length - 1} onClick={() => move(i, 1)} className="p-1.5 rounded hover:bg-slate-100 disabled:opacity-30 cursor-pointer" aria-label="Move down"><ArrowDown className="w-4 h-4" /></button>
            <button onClick={() => set('steps', t.steps.filter((_, k) => k !== i))} className="p-1.5 rounded text-rose-600 hover:bg-rose-50 cursor-pointer" aria-label="Remove step"><Trash2 className="w-4 h-4" /></button>
          </div>
        </div>
        {s.kind === 'approval' && <Field label="Who signs (all ticked)">{roles(s.approverRoles, (v) => setStep(i, { approverRoles: v }))}</Field>}
        {s.kind !== 'approval' && <div className="flex flex-wrap items-center gap-3 text-sm">
          <label className="flex items-center gap-1"><input type="checkbox" checked={!!s.hasResult} onChange={(e) => setStep(i, { hasResult: e.target.checked, onFail: s.onFail || 'stay' })} />Has a Pass / Fail result</label>
          {s.hasResult && <select value={s.onFail || 'stay'} onChange={(e) => setStep(i, { onFail: e.target.value as StepDef['onFail'] })} className="px-2 py-1 rounded-lg border border-slate-300 text-sm">{ON_FAIL.map((f) => <option key={f} value={f}>If Fail: {ON_FAIL_LABELS[f]}</option>)}</select>}
        </div>}
        {s.kind !== 'approval' && <div className="grid md:grid-cols-2 gap-2">
          <Field label="Items to tick (one per line)"><textarea rows={3} value={(s.checklist || []).join('\n')} onChange={(e) => setStep(i, { checklist: e.target.value.split('\n') })} className={inputCls} /></Field>
          <Field label="Ticked by default (one per line, must be in the list)"><textarea rows={3} value={(s.defaultChecked || []).join('\n')} onChange={(e) => setStep(i, { defaultChecked: e.target.value.split('\n') })} className={inputCls} /></Field>
        </div>}
        <Field label="Help text for this step"><input value={s.hint || ''} onChange={(e) => setStep(i, { hint: e.target.value })} className={inputCls} /></Field>
      </div>
    ))}
    <Btn kind="secondary" onClick={() => set('steps', [...t.steps, { id: '', name: '', kind: 'inhouse' }])}><Plus className="w-4 h-4" />Add step</Btn>
  </div>;
}

function SettingsCard({ onSaved }: { onSaved: () => void }) {
  const { setup, reloadSetup } = useMaint();
  const [s, setS] = useState<MaintenanceSettings>(setup.settings);
  const [cats, setCats] = useState(setup.partCategories.join('\n'));
  const { run, busy, error } = useAction();
  useEffect(() => { setS(setup.settings); setCats(setup.partCategories.join('\n')); }, [setup]);
  const n = (k: keyof MaintenanceSettings) => ({ value: s[k] as number, onChange: (v: string) => setS({ ...s, [k]: Number(v) }), type: 'number' });
  return (
    <Card title="Settings" actions={<Btn busy={busy} onClick={() => run(async () => { await mApi.saveSettings({ ...s, partCategories: list(cats) }); await reloadSetup(); onSaved(); })}>Save</Btn>}>
      {error && <Notice>{error}</Notice>}
      <div className="grid md:grid-cols-3 gap-3">
        <Txt label="Puspakom every (months)" {...n('puspakomIntervalMonths')} />
        <Txt label="Remind before Puspakom (days)" {...n('puspakomRemindDays')} />
        <div />
        <Txt label="Service every (km)" {...n('serviceIntervalKm')} />
        <Txt label="or every (months)" {...n('serviceIntervalMonths')} hint="Whichever comes first" />
        <div />
        <Txt label="Remind before service (km)" {...n('serviceRemindKm')} />
        <Txt label="Remind before service (days)" {...n('serviceRemindDays')} />
        <div />
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={s.emailApprovers} onChange={(e) => setS({ ...s, emailApprovers: e.target.checked })} />Email approvers when a job waits for them</label>
        <label className="flex items-center gap-2 text-sm md:col-span-2"><input type="checkbox" checked={s.allowEmergencyStart} onChange={(e) => setS({ ...s, allowEmergencyStart: e.target.checked })} />Breakdown: a job may start before approval (approval still needed)</label>
        <Field label="Part categories (one per line)" className="md:col-span-3"><textarea rows={5} value={cats} onChange={(e) => setCats(e.target.value)} className={inputCls} /></Field>
      </div>
    </Card>
  );
}
