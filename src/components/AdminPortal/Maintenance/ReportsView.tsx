import React, { useEffect, useState } from 'react';
import * as XLSX from 'xlsx';
import { mApi, rm, d, todayKL, type CostReport } from '../../../lib/maintenanceApi';
import { addMonths } from '../../../lib/maintenanceModel';
import { useMaint } from './context';
import { Card, Table, Btn, Notice, Stat } from './ui';

export function ReportsView() {
  const { openHistory, version } = useMaint();
  const [from, setFrom] = useState(addMonths(todayKL(), -3));
  const [to, setTo] = useState(todayKL());
  const [r, setR] = useState<CostReport | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { mApi.costs(from, to).then(setR).catch((e) => setError(e.message)); }, [from, to, version]);

  const exportXlsx = () => {
    if (!r) return;
    const wb = XLSX.utils.book_new();
    const add = (name: string, rows: object[]) => XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows.length ? rows : [{ '': 'No data' }]), name);
    add('By lorry', r.byVehicle.map((v) => ({ Lorry: v.plate, Depot: v.depot, Region: v.region, Jobs: v.jobs, 'Parts (RM)': v.parts, 'Labour (RM)': v.labour, 'Vendor (RM)': v.vendor, 'Total (RM)': v.total, 'Days in workshop': v.downtimeDays })));
    add('By depot', r.byDepot.map((v) => ({ Depot: v.depot, Region: v.region, Jobs: v.jobs, 'Total (RM)': v.total })));
    add('By job type', r.byType.map((v) => ({ 'Job type': v.type, Jobs: v.jobs, 'Total (RM)': v.total })));
    add('Repeat defects', r.repeatIssues.map((v) => ({ Lorry: v.plate, Defect: v.item, Times: v.times, Last: d(v.last) })));
    XLSX.writeFile(wb, `Maintenance_costs_${from}_to_${to}.xlsx`);
  };

  return (
    <div className="space-y-4">
      {error && <Notice onClose={() => setError('')}>{error}</Notice>}
      <Card title="Maintenance cost report (completed jobs)" actions={<>
        <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="px-2 py-1.5 rounded-lg border border-slate-300 text-xs" />
        <span className="text-xs">to</span>
        <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="px-2 py-1.5 rounded-lg border border-slate-300 text-xs" />
        <Btn kind="secondary" onClick={exportXlsx} disabled={!r}>Excel</Btn>
      </>}>
        {r && <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <Stat label="Jobs completed" value={r.jobs} />
          <Stat label="Total cost" value={rm(r.total)} tone="blue" />
          <Stat label="Lorries" value={r.byVehicle.length} />
          <Stat label="Repeat defects" value={r.repeatIssues.length} tone={r.repeatIssues.length ? 'amber' : 'slate'} />
        </div>}
      </Card>
      {r && <>
        <Card title="By lorry (highest cost first)">
          <Table head={['Lorry', 'Depot', 'Jobs', 'Parts', 'Labour', 'Vendor', 'Total', 'Days in workshop']} empty="No completed jobs in this period"
            rows={r.byVehicle.map((v) => [<button className="font-bold text-blue-700 hover:underline cursor-pointer" onClick={() => openHistory(v.plate)}>{v.plate}</button>, v.depot, v.jobs, rm(v.parts), rm(v.labour), rm(v.vendor), <b>{rm(v.total)}</b>, v.downtimeDays])} />
        </Card>
        <div className="grid md:grid-cols-2 gap-4">
          <Card title="By depot"><Table head={['Depot', 'Region', 'Jobs', 'Total']} rows={r.byDepot.map((v) => [v.depot, v.region, v.jobs, rm(v.total)])} /></Card>
          <Card title="By job type"><Table head={['Job type', 'Jobs', 'Total']} rows={r.byType.map((v) => [v.type, v.jobs, rm(v.total)])} /></Card>
        </div>
        <Card title="Same defect again on a lorry (all time)">
          <Table head={['Lorry', 'Defect', 'Times', 'Last']} empty="None"
            rows={r.repeatIssues.map((v) => [<button className="font-bold text-blue-700 hover:underline cursor-pointer" onClick={() => openHistory(v.plate)}>{v.plate}</button>, v.item, <b>{v.times}</b>, d(v.last)])} />
        </Card>
      </>}
    </div>
  );
}
