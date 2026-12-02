/**
 * Builds the email for one recipient from a template: HTML (tables and inline styles only, so it
 * works in Outlook and on phones), a plain-text version, and the tables for the Excel / CSV
 * attachment. The preview in the admin screen uses exactly this code.
 *
 * Safety: every value is HTML-escaped, links must be http(s), and there are no images, fonts,
 * scripts or tracking of any kind.
 */
import {
  BLOCK_CATALOG,
  DEPOT_TABLE_COLUMNS,
  GROUNDED_COLUMNS,
  KPI_METRICS,
  MISSING_COLUMNS,
  UNINSPECTED_COLUMNS,
  fillVariables,
  safeUrl,
  type ColumnDef,
  type EmailBlock,
  type EmailTemplate,
  type PeriodFilter,
  type ScopeFilter,
} from '../src/lib/emailTemplateModel';
import {
  ReportEngine,
  hasDepot,
  intersectDepotSets,
  isEmptyDepotSet,
  scopeToDepotSet,
  weekdayOf,
  type DepotSet,
  type Population,
  type ReportPeriod,
} from './emailReportData';
import { ddmmyyyy } from './malaysiaTime';

export interface RenderPolicy {
  hidePhoneNumbers: boolean;
  /** Most rows shown in one table inside the email (the Excel file has them all) */
  maxRowsPerTable: number;
}

export interface RenderContext {
  engine: ReportEngine;
  /** Malaysia date the email is sent */
  today: string;
  schedulePeriod: ReportPeriod;
  resolvePeriod: (p: PeriodFilter) => ReportPeriod;
  /** The schedule's own depots / region */
  scheduleScope: ScopeFilter;
  /** What the recipient may see at all (his Assigned Depot). Never widened by a block. */
  cap: DepotSet;
  recipientName: string;
  regionNames: string;
  policy: RenderPolicy;
  appUrl: string;
  /** The attachment's file name, known once the variables (depots, date) are; shown as "Attached: ..." */
  attachmentName?: (variables: Record<string, string>) => string | undefined;
}

export interface ExportTable {
  kind: string;
  name: string;
  columns: { key: string; label: string }[];
  rows: (string | number)[][];
}

export interface RenderedEmail {
  attachmentName?: string;
  html: string;
  text: string;
  variables: Record<string, string>;
  tables: ExportTable[];
  /** Something to report: drivers who did not inspect, failed inspections, trucks not inspected ... */
  hasFindings: boolean;
  /** There are drivers or trucks in this person's scope at all */
  hasData: boolean;
  /** Why nothing can be sent (empty scope), if so */
  blockedReason?: string;
  totals: Population['totals'];
}

// ---------------------------------------------------------------- helpers

export const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

const FONT_BASE = { small: 12, normal: 13, large: 15 } as const;
const FAMILY = "font-family:'Segoe UI',Arial,Helvetica,sans-serif";

const lastInspectionText = (v: string) => (v === 'Never' ? 'Never' : ddmmyyyy(v));

function codesText(codes: string[]): string {
  return codes.length === 0 ? 'No depots' : codes.length > 4 ? `${codes.length} depots` : codes.join(', ');
}

function visible(cols: ColumnDef[], keys: string[], policy: RenderPolicy): ColumnDef[] {
  const wanted = new Set(keys);
  return cols.filter((c) => wanted.has(c.key) && !(policy.hidePhoneNumbers && c.personal));
}

/** Plain-text version of an HTML email: rows become lines, cells are separated by " | " */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<\/(td|th)>/gi, ' | ')
    .replace(/<\/(tr|p|h1|h2|h3|div|table)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/ \| \n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// ---------------------------------------------------------------- the renderer

export function renderEmail(template: EmailTemplate, ctx: RenderContext): RenderedEmail {
  const { engine, policy } = ctx;
  const accent = template.style.accent;
  const base = FONT_BASE[template.style.fontSize];
  const small = base - 1;

  const scheduleScope = scopeToDepotSet(ctx.scheduleScope);
  const defaultSet = intersectDepotSets(scheduleScope, ctx.cap);
  const defaultPop = engine.population(ctx.schedulePeriod, defaultSet);

  const variables: Record<string, string> = {
    date: ctx.schedulePeriod.label,
    weekday: ctx.schedulePeriod.single ? weekdayOf(ctx.schedulePeriod.from) : '',
    today: ddmmyyyy(ctx.today),
    depots: codesText(defaultPop.depots.map((d) => d.depot)),
    regions: ctx.regionNames,
    missing: String(defaultPop.totals.missing),
    total: String(defaultPop.totals.drivers),
    rate: `${defaultPop.totals.rate}%`,
    recipient: ctx.recipientName,
  };
  const fill = (text: unknown) => fillVariables(String(text ?? ''), variables);
  const attachmentName = ctx.attachmentName?.(variables);

  const th = `style="text-align:left;padding:6px 8px;background:#f1f5f9;border:1px solid #e2e8f0;font-size:${small}px;${FAMILY}"`;
  const td = `style="padding:6px 8px;border:1px solid #e2e8f0;font-size:${small}px;${FAMILY}"`;

  const tables: ExportTable[] = [];
  const sheetNames = new Set<string>();
  const addTable = (kind: string, name: string, columns: ExportTable['columns'], rows: ExportTable['rows']) => {
    let unique = name.slice(0, 31);
    for (let i = 2; sheetNames.has(unique); i++) unique = `${name.slice(0, 28)} ${i}`;
    sheetNames.add(unique);
    tables.push({ kind, name: unique, columns, rows });
  };

  let findings = defaultPop.totals.missing > 0;
  let dataSeen = defaultPop.totals.drivers > 0;
  let sharedNote = false;
  const parts: string[] = [];
  const footers: string[] = [];

  const row = (inner: string, pad = '0 0 14px') => `<tr><td style="padding:${pad}">${inner}</td></tr>`;
  const heading = (text: string) => `<div style="margin:0 0 6px;font-size:${base + 1}px;font-weight:bold;color:#0f172a;${FAMILY}">${esc(text)}</div>`;
  const muted = (text: string) => `<div style="font-size:${small}px;color:#64748b;${FAMILY}">${esc(text)}</div>`;

  const periodFor = (b: EmailBlock) => (b.period ? ctx.resolvePeriod(b.period) : ctx.schedulePeriod);
  const setFor = (b: EmailBlock) => intersectDepotSets(b.scope ? scopeToDepotSet(b.scope) : scheduleScope, ctx.cap);

  const table = (cols: { label: string }[], rows: string[][], boldLast = false) => {
    const head = cols.map((c) => `<th ${th}>${esc(c.label)}</th>`).join('');
    const body = rows
      .map((r, i) => `<tr>${r.map((cell) => `<td ${td}>${boldLast && i === rows.length - 1 ? `<b>${cell}</b>` : cell}</td>`).join('')}</tr>`)
      .join('');
    return `<table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%"><tr>${head}</tr>${body}</table>`;
  };

  for (const block of template.blocks) {
    const p = block.props;
    switch (block.type) {
      case 'header': {
        const brand = template.style.brand ? `<div style="font-size:${small - 1}px;font-weight:bold;letter-spacing:1px;text-transform:uppercase;color:${accent};${FAMILY}">${esc(template.style.brand)}</div>` : '';
        const sub = fill(p.subtitle).trim() ? `<div style="margin-top:2px;font-size:${base}px;color:#475569;${FAMILY}">${esc(fill(p.subtitle))}</div>` : '';
        parts.push(row(`${brand}<h2 style="margin:0;font-size:${base + 6}px;color:#0f172a;${FAMILY}">${esc(fill(p.title))}</h2>${sub}`, '0 0 10px'));
        break;
      }

      case 'kpi': {
        const period = periodFor(block);
        const pop = engine.population(period, setFor(block));
        const t = pop.totals;
        if (p.display === 'sentence') {
          dataSeen = dataSeen || t.drivers > 0;
          if (t.drivers === 0) {
            parts.push(row(muted('No active drivers in this report.')));
          } else if (t.missing === 0) {
            parts.push(row(`<div style="padding:10px;background:#ecfdf5;border:1px solid #a7f3d0;color:#065f46;font-weight:bold;font-size:${base}px;${FAMILY}">All completed ✓ 全部完成 — every driver did the inspection${period.single ? '' : ' on every working day'}.</div>`));
          } else {
            const what = period.single ? 'did not do the inspection' : 'missed at least one inspection';
            parts.push(row(`<div style="color:#9f1239;font-weight:bold;font-size:${base}px;${FAMILY}">${t.missing} of ${t.drivers} drivers ${what}.</div>`));
          }
          break;
        }
        const grounded = engine.groundedVehicles(period, setFor(block)).length;
        const uninspected = engine.uninspectedVehicles(period, setFor(block)).length;
        findings = findings || grounded > 0 || uninspected > 0;
        dataSeen = dataSeen || t.drivers > 0 || grounded > 0 || uninspected > 0;
        const values: Record<string, { value: string; color: string }> = {
          drivers: { value: String(t.drivers), color: '#0f172a' },
          inspected: { value: String(t.inspected), color: '#065f46' },
          missing: { value: String(t.missing), color: t.missing ? '#9f1239' : '#065f46' },
          rate: { value: `${t.rate}%`, color: t.rate >= 95 ? '#065f46' : t.rate >= 80 ? '#b45309' : '#9f1239' },
          groundedVehicles: { value: String(grounded), color: grounded ? '#9f1239' : '#065f46' },
          uninspectedVehicles: { value: String(uninspected), color: uninspected ? '#b45309' : '#065f46' },
        };
        const metrics = (p.metrics as string[]).filter((m) => values[m]);
        const cells = metrics.map((m) => {
          const label = KPI_METRICS.find((k) => k.key === m)!.label;
          return `<td align="center" style="padding:10px 6px;border:1px solid #e2e8f0;background:#f8fafc;width:${Math.floor(100 / Math.min(3, metrics.length))}%;${FAMILY}"><div style="font-size:${base + 9}px;font-weight:bold;color:${values[m].color}">${esc(values[m].value)}</div><div style="font-size:${small - 1}px;color:#64748b">${esc(label)}</div></td>`;
        });
        const rows: string[] = [];
        for (let i = 0; i < cells.length; i += 3) rows.push(`<tr>${cells.slice(i, i + 3).join('')}</tr>`);
        parts.push(row(`<table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%">${rows.join('')}</table>`));
        break;
      }

      case 'depotTable': {
        const period = periodFor(block);
        const pop = engine.population(period, setFor(block));
        dataSeen = dataSeen || pop.totals.drivers > 0;
        if (pop.depots.length === 0) break;
        sharedNote = sharedNote || pop.hasShared;
        const cols = visible(DEPOT_TABLE_COLUMNS, p.columns, policy);
        const rows = pop.depots.map((d) => {
          const cell: Record<string, string> = {
            drivers: String(d.drivers),
            inspected: String(d.inspected),
            missing: `<b style="color:${d.missing ? '#9f1239' : '#065f46'}">${d.missing}</b>`,
            rate: d.missing ? `${d.rate}%` : 'All completed ✓',
          };
          return [`<b>${esc(d.depot)}</b>${d.depotName !== d.depot ? ` ${esc(d.depotName)}` : ''}`, ...cols.map((c) => cell[c.key])];
        });
        if (p.showTotal && pop.depots.length > 1) {
          const t = pop.totals;
          const cell: Record<string, string> = { drivers: String(t.drivers), inspected: String(t.inspected), missing: String(t.missing), rate: `${t.rate}%` };
          rows.push(['Total', ...cols.map((c) => cell[c.key])]);
        }
        parts.push(row(table([{ label: 'Depot' }, ...cols], rows, Boolean(p.showTotal && pop.depots.length > 1))));
        addTable('depotTable', 'Summary',
          [{ key: 'date', label: 'Date' }, { key: 'depot', label: 'Depot' }, { key: 'depotName', label: 'Depot name' }, { key: 'drivers', label: 'Drivers' }, { key: 'inspected', label: 'Inspected' }, { key: 'missing', label: 'Not done' }, { key: 'rate', label: 'Completed %' }],
          [
            ...pop.depots.map((d) => [period.label, d.depot, d.depotName, d.drivers, d.inspected, d.missing, d.rate]),
            ...(pop.depots.length > 1 ? [[period.label, 'TOTAL', 'Each driver counted once', pop.totals.drivers, pop.totals.inspected, pop.totals.missing, pop.totals.rate]] : []),
          ]);
        break;
      }

      case 'missingDrivers': {
        const period = periodFor(block);
        const pop = engine.population(period, setFor(block));
        dataSeen = dataSeen || pop.totals.drivers > 0;
        sharedNote = sharedNote || pop.hasShared;
        const groups = pop.depots.map((d) => ({ depot: d, missing: d.stats.filter((s) => s.missedDays > 0) })).filter((g) => g.missing.length > 0);
        if (groups.length === 0) break;
        findings = true;
        const keys: string[] = p.groupByDepot ? p.columns.filter((k: string) => k !== 'depot') : p.columns.includes('depot') ? p.columns : ['depot', ...p.columns];
        const cols = visible(MISSING_COLUMNS, keys, policy);
        const limit = Math.min(p.maxRows, policy.maxRowsPerTable);
        let shown = 0;
        let total = 0;
        const cellOf = (s: any, depot: string, key: string) => {
          switch (key) {
            case 'name': return esc(s.name);
            case 'employeeId': return esc(s.employeeId);
            case 'depot': return esc(depot);
            case 'designation': return esc(s.designation);
            case 'phone': return esc(s.phone);
            case 'lastVehicle': return esc(s.lastVehicle);
            case 'lastInspection': return esc(lastInspectionText(s.lastInspection));
            case 'missedDays': return String(s.missedDays);
            default: return '';
          }
        };
        const flat: { depot: string; s: any }[] = [];
        for (const g of groups) for (const s of g.missing) flat.push({ depot: g.depot.depot, s });
        total = flat.length;
        if (p.groupByDepot) {
          for (const g of groups) {
            if (shown >= limit) break;
            const rows = g.missing.slice(0, limit - shown);
            shown += rows.length;
            parts.push(row(`${heading(`${g.depot.depot} — not done (${g.missing.length})`)}${table(cols, rows.map((s) => cols.map((c) => cellOf(s, g.depot.depot, c.key))))}`, '0 0 12px'));
          }
        } else {
          const rows = flat.slice(0, limit);
          shown = rows.length;
          parts.push(row(`${heading(`Not done (${total})`)}${table(cols, rows.map((r) => cols.map((c) => cellOf(r.s, r.depot, c.key))))}`, '0 0 12px'));
        }
        if (shown < total) parts.push(row(muted(`…and ${total - shown} more. The attached file has the full list.`)));
        const excelCols = [
          { key: 'date', label: 'Date' }, { key: 'depot', label: 'Depot' }, { key: 'name', label: 'Name' }, { key: 'employeeId', label: 'Employee ID' },
          { key: 'loginId', label: 'Login ID' }, { key: 'designation', label: 'Designation' },
          ...(policy.hidePhoneNumbers ? [] : [{ key: 'phone', label: 'Phone' }]),
          { key: 'lastVehicle', label: 'Last vehicle' }, { key: 'lastInspection', label: 'Last inspection' }, { key: 'missedDays', label: 'Days missed' },
        ];
        addTable('missingDrivers', 'Not done', excelCols,
          flat.map(({ depot, s }) => [
            period.label, depot, s.name, s.employeeId, s.loginId, s.designation,
            ...(policy.hidePhoneNumbers ? [] : [s.phone]),
            s.lastVehicle, lastInspectionText(s.lastInspection), s.missedDays,
          ]));
        break;
      }

      case 'depotRanking': {
        const period = periodFor(block);
        const pop = engine.population(period, setFor(block));
        dataSeen = dataSeen || pop.totals.drivers > 0;
        if (pop.depots.length === 0) break;
        const sorted = [...pop.depots].sort((a, b) =>
          (p.order === 'best' ? b.rate - a.rate : a.rate - b.rate) || b.missing - a.missing || a.depot.localeCompare(b.depot)).slice(0, p.top);
        const bar = (rate: number) => {
          const color = rate >= 95 ? '#059669' : rate >= 80 ? '#d97706' : '#e11d48';
          return `<table role="presentation" cellpadding="0" cellspacing="0" width="100%"><tr><td width="${Math.max(2, rate)}%" bgcolor="${color}" style="height:10px;font-size:1px;line-height:1px">&nbsp;</td><td style="font-size:1px">&nbsp;</td></tr></table>`;
        };
        const head = ['#', 'Depot', 'Completed', '', 'Not done', 'Drivers'].map((l) => `<th ${th}>${esc(l)}</th>`).join('');
        const body = sorted.map((d, i) =>
          `<tr><td ${td}>${i + 1}</td><td ${td}><b>${esc(d.depot)}</b></td><td ${td}>${d.rate}%</td><td ${td} width="35%">${bar(d.rate)}</td><td ${td}>${d.missing}</td><td ${td}>${d.drivers}</td></tr>`).join('');
        parts.push(row(`${heading(p.order === 'best' ? 'Best depots' : 'Depots that need attention first')}<table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%"><tr>${head}</tr>${body}</table>`));
        addTable('depotRanking', 'Ranking', [{ key: 'rank', label: '#' }, { key: 'depot', label: 'Depot' }, { key: 'rate', label: 'Completed %' }, { key: 'missing', label: 'Not done' }, { key: 'drivers', label: 'Drivers' }],
          sorted.map((d, i) => [i + 1, d.depot, d.rate, d.missing, d.drivers]));
        break;
      }

      case 'repeatMisses': {
        const period = periodFor(block);
        const set = setFor(block);
        const pop = engine.population(period, set);
        dataSeen = dataSeen || pop.totals.drivers > 0;
        const list = pop.drivers.filter((d) => d.missedDays >= p.minMissed).sort((a, b) => b.missedDays - a.missedDays || a.name.localeCompare(b.name));
        const title = `Missed ${p.minMissed} or more working days (${period.label})`;
        if (list.length === 0) {
          if (!block.hideWhenEmpty) parts.push(row(`${heading(title)}${muted(period.dates.length < p.minMissed ? `This period has only ${period.dates.length} working day(s).` : 'Nobody. ✓')}`));
          break;
        }
        findings = true;
        sharedNote = sharedNote || pop.hasShared;
        const cols = visible(MISSING_COLUMNS, p.columns, policy);
        const depotsOf = (d: (typeof list)[number]) => d.depots.filter((c) => hasDepot(set, c)).join(', ');
        const cellOf = (d: (typeof list)[number], key: string) =>
          ({ name: esc(d.name), employeeId: esc(d.employeeId), depot: esc(depotsOf(d)), designation: esc(d.designation), phone: esc(d.phone), lastVehicle: esc(d.lastVehicle), lastInspection: esc(lastInspectionText(d.lastInspection)), missedDays: String(d.missedDays) } as Record<string, string>)[key];
        const limit = Math.min(p.maxRows, policy.maxRowsPerTable);
        parts.push(row(`${heading(`${title} — ${list.length}`)}${table(cols, list.slice(0, limit).map((d) => cols.map((c) => cellOf(d, c.key))))}`));
        if (list.length > limit) parts.push(row(muted(`…and ${list.length - limit} more. The attached file has the full list.`)));
        addTable('repeatMisses', 'Repeat misses',
          [{ key: 'name', label: 'Name' }, { key: 'employeeId', label: 'Employee ID' }, { key: 'depot', label: 'Depot' }, { key: 'designation', label: 'Designation' }, ...(policy.hidePhoneNumbers ? [] : [{ key: 'phone', label: 'Phone' }]), { key: 'missedDays', label: 'Days missed' }, { key: 'lastInspection', label: 'Last inspection' }],
          list.map((d) => [d.name, d.employeeId, depotsOf(d), d.designation, ...(policy.hidePhoneNumbers ? [] : [d.phone]), d.missedDays, lastInspectionText(d.lastInspection)]));
        break;
      }

      case 'trend': {
        const period = periodFor(block);
        const rows = engine.trend(period, setFor(block), p.days);
        if (rows.length === 0) break;
        dataSeen = dataSeen || rows.some((r) => r.expected > 0);
        const body = rows.map((r) => {
          const color = r.rate >= 95 ? '#059669' : r.rate >= 80 ? '#d97706' : '#e11d48';
          return `<tr><td style="padding:3px 8px 3px 0;font-size:${small}px;color:#475569;white-space:nowrap;${FAMILY}">${esc(r.label)}</td><td width="100%" style="padding:3px 0"><table role="presentation" cellpadding="0" cellspacing="0" width="100%"><tr><td width="${Math.max(2, r.rate)}%" bgcolor="${color}" style="height:12px;font-size:1px;line-height:1px">&nbsp;</td><td style="font-size:1px">&nbsp;</td></tr></table></td><td style="padding:3px 0 3px 8px;font-size:${small}px;font-weight:bold;white-space:nowrap;${FAMILY}">${r.rate}%</td></tr>`;
        }).join('');
        parts.push(row(`${heading(`Completed % per working day`)}<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%">${body}</table>`));
        addTable('trend', 'Trend', [{ key: 'date', label: 'Date' }, { key: 'rate', label: 'Completed %' }, { key: 'inspected', label: 'Inspected' }, { key: 'expected', label: 'Drivers' }],
          rows.map((r) => [ddmmyyyy(r.date), r.rate, r.inspected, r.expected]));
        break;
      }

      case 'groundedVehicles': {
        const period = periodFor(block);
        const rows = engine.groundedVehicles(period, setFor(block));
        if (rows.length === 0) {
          if (!block.hideWhenEmpty) parts.push(row(`${heading('Failed inspections')}${muted('No truck failed an inspection in this period. ✓')}`));
          break;
        }
        findings = true;
        dataSeen = true;
        const cols = visible(GROUNDED_COLUMNS, p.columns, policy);
        const limit = Math.min(p.maxRows, policy.maxRowsPerTable);
        const cellOf = (r: (typeof rows)[number], k: string) => ({ date: esc(ddmmyyyy(r.date)), vehicleNo: esc(r.vehicleNo), depot: esc(r.depot), driver: esc(r.driver), defect: esc(r.defect) } as Record<string, string>)[k];
        parts.push(row(`${heading(`Failed inspections (${rows.length})`)}${table(cols, rows.slice(0, limit).map((r) => cols.map((c) => cellOf(r, c.key))))}`));
        if (rows.length > limit) parts.push(row(muted(`…and ${rows.length - limit} more. The attached file has the full list.`)));
        addTable('groundedVehicles', 'Failed inspections', GROUNDED_COLUMNS.map((c) => ({ key: c.key, label: c.label })), rows.map((r) => [ddmmyyyy(r.date), r.vehicleNo, r.depot, r.driver, r.defect]));
        break;
      }

      case 'uninspectedVehicles': {
        const period = periodFor(block);
        const rows = engine.uninspectedVehicles(period, setFor(block));
        if (rows.length === 0) {
          if (!block.hideWhenEmpty) parts.push(row(`${heading('Trucks not inspected')}${muted('Every truck was inspected in this period. ✓')}`));
          break;
        }
        findings = true;
        dataSeen = true;
        const cols = visible(UNINSPECTED_COLUMNS, p.columns, policy);
        const limit = Math.min(p.maxRows, policy.maxRowsPerTable);
        const cellOf = (r: (typeof rows)[number], k: string) => ({ vehicleNo: esc(r.vehicleNo), depot: esc(r.depot), route: esc(r.route), lastDriver: esc(r.lastDriver), lastInspection: esc(lastInspectionText(r.lastInspection)) } as Record<string, string>)[k];
        parts.push(row(`${heading(`Trucks not inspected (${rows.length})`)}${table(cols, rows.slice(0, limit).map((r) => cols.map((c) => cellOf(r, c.key))))}`));
        if (rows.length > limit) parts.push(row(muted(`…and ${rows.length - limit} more. The attached file has the full list.`)));
        addTable('uninspectedVehicles', 'Trucks not inspected', UNINSPECTED_COLUMNS.map((c) => ({ key: c.key, label: c.label })), rows.map((r) => [r.vehicleNo, r.depot, r.route, r.lastDriver, lastInspectionText(r.lastInspection)]));
        break;
      }

      case 'text': {
        const paragraphs = fill(p.text).split(/\n{2,}/).map((t) => t.trim()).filter(Boolean);
        parts.push(row(paragraphs.map((t) => `<p style="margin:0 0 8px;font-size:${base}px;line-height:1.5;color:#0f172a;${FAMILY}">${esc(t).replace(/\n/g, '<br>')}</p>`).join('')));
        break;
      }

      case 'button': {
        const raw = safeUrl(p.url);
        const href = raw.startsWith('/') ? (ctx.appUrl ? `${ctx.appUrl.replace(/\/+$/, '')}${raw}` : '') : raw;
        if (!href) break;
        parts.push(row(`<a href="${esc(href)}" style="display:inline-block;padding:10px 18px;background:${accent};color:#ffffff;text-decoration:none;border-radius:6px;font-weight:bold;font-size:${base}px;${FAMILY}">${esc(fill(p.label))}</a>`));
        break;
      }

      case 'divider':
        parts.push(`<tr><td style="padding:2px 0 12px"><div style="border-top:1px solid #e2e8f0;font-size:1px;line-height:1px">&nbsp;</div></td></tr>`);
        break;

      case 'footer':
        footers.push(row(`<div style="font-size:${small - 1}px;color:#94a3b8;${FAMILY}">${esc(fill(p.text)).replace(/\n/g, '<br>')}</div>`, '4px 0 0'));
        break;
    }
  }

  // Notes the reader needs, added by the system before the footer
  if (sharedNote) {
    parts.push(row(muted('Drivers who cover several depots (Senior / Executive SPV) are listed under each of their depots but counted once in the total.'), '0 0 8px'));
  }
  if (attachmentName) parts.push(row(`<div style="font-size:${small}px;color:#475569;${FAMILY}">Attached: ${esc(attachmentName)}</div>`, '0 0 8px'));

  const width = template.style.width;
  const html =
    `<table role="presentation" cellpadding="0" cellspacing="0" align="center" width="${width}" style="width:${width}px;max-width:100%;${FAMILY};color:#0f172a">` +
    parts.join('') + footers.join('') +
    `</table>`;

  const blockedReason = isEmptyDepotSet(defaultSet) ? "None of this report's depots are assigned to this person" : undefined;
  return {
    attachmentName,
    html,
    text: htmlToText(html),
    variables,
    tables,
    hasFindings: findings,
    hasData: dataSeen && !blockedReason,
    blockedReason,
    totals: defaultPop.totals,
  };
}

/** Block types that show data, for the screen's "which blocks use the filters" hint */
export const DATA_BLOCK_TYPES = Object.entries(BLOCK_CATALOG).filter(([, i]) => i.usesData).map(([t]) => t);
