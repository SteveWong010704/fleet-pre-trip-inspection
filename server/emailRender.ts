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
  FONT_STACKS,
  GROUNDED_COLUMNS,
  KPI_METRICS,
  MISSING_COLUMNS,
  UNINSPECTED_COLUMNS,
  fillVariables,
  safeUrl,
  type BlockFilters,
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
  onlyWeekdays,
  scopeToDepotSet,
  weekdayOf,
  type DepotSet,
  type DepotStat,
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
  /** The period of the same length just before this one (for "compared with before") */
  previousPeriod?: (p: ReportPeriod) => ReportPeriod;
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

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const PAD = { none: 0, small: 6, normal: 12, large: 20 } as const;

function codesText(codes: string[]): string {
  return codes.length === 0 ? 'No depots' : codes.length > 4 ? `${codes.length} depots` : codes.join(', ');
}

/** The chosen columns in the order the admin put them */
function visible(cols: ColumnDef[], keys: string[], policy: RenderPolicy): ColumnDef[] {
  return keys
    .map((k) => cols.find((c) => c.key === k))
    .filter((c): c is ColumnDef => Boolean(c) && !(policy.hidePhoneNumbers && c!.personal));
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

const TONE = {
  good: { bar: '#059669', text: '#065f46', tint: '#ecfdf5' },
  warn: { bar: '#d97706', text: '#b45309', tint: '#fffbeb' },
  bad: { bar: '#e11d48', text: '#9f1239', tint: '#fff1f2' },
} as const;

export function renderEmail(template: EmailTemplate, ctx: RenderContext): RenderedEmail {
  const { engine, policy } = ctx;
  const st = template.style;
  const accent = st.accent;
  const base = FONT_BASE[st.fontSize];
  const small = base - 1;
  const FAMILY = `font-family:${FONT_STACKS[st.fontFamily] || FONT_STACKS.sans}`;
  const radius = st.rounded ? 'border-radius:6px;' : '';

  /** Dates in the look the template chose (the engine writes dd/mm/yyyy) */
  const dfmt = (text: string) =>
    st.dateFormat === 'dmy'
      ? text
      : text.replace(/\b(\d{2})\/(\d{2})\/(\d{4})\b/g, (_a, d, m, y) => (st.dateFormat === 'ymd' ? `${y}-${m}-${d}` : `${Number(d)} ${MONTHS[Number(m) - 1]} ${y}`));
  const ddmm = (iso: string) => dfmt(ddmmyyyy(iso));
  const lastInspectionText = (v: string) => (v === 'Never' ? 'Never' : ddmm(v));

  const tone = (rate: number) => (rate >= st.good ? TONE.good : rate >= st.warn ? TONE.warn : TONE.bad);
  const chip = (text: string, t: (typeof TONE)[keyof typeof TONE]) =>
    `<span style="display:inline-block;padding:1px 7px;border-radius:4px;background:${t.tint};color:${t.text};font-weight:bold">${esc(text)}</span>`;
  /** A horizontal bar on a grey track. Parts are [percent, colour]. Tables only, so it works everywhere. */
  const bar = (parts: [number, string][], height = 10) => {
    const cells = parts
      .filter(([w]) => w > 0 || parts.length === 1)
      .map(([w, c]) => `<td width="${Math.max(parts.length === 1 ? 2 : 1, Math.min(100, Math.round(w)))}%" bgcolor="${c}" style="height:${height}px;font-size:1px;line-height:1px">&nbsp;</td>`)
      .join('');
    return `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" bgcolor="#e2e8f0" style="${radius}"><tr>${cells}<td style="font-size:1px;line-height:1px">&nbsp;</td></tr></table>`;
  };

  const scheduleScope = scopeToDepotSet(ctx.scheduleScope);
  const defaultSet = intersectDepotSets(scheduleScope, ctx.cap);
  const defaultPop = engine.population(ctx.schedulePeriod, defaultSet);

  const variables: Record<string, string> = {
    date: dfmt(ctx.schedulePeriod.label),
    weekday: ctx.schedulePeriod.single ? weekdayOf(ctx.schedulePeriod.from) : '',
    today: dfmt(ddmmyyyy(ctx.today)),
    depots: codesText(defaultPop.depots.map((d) => d.depot)),
    regions: ctx.regionNames,
    missing: String(defaultPop.totals.missing),
    total: String(defaultPop.totals.drivers),
    rate: `${defaultPop.totals.rate}%`,
    recipient: ctx.recipientName,
  };
  const fill = (text: unknown) => fillVariables(String(text ?? ''), variables);
  const attachmentName = ctx.attachmentName?.(variables);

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

  const periodFor = (b: EmailBlock) => onlyWeekdays(b.period ? ctx.resolvePeriod(b.period) : ctx.schedulePeriod, b.filters?.weekdays);
  const setFor = (b: EmailBlock) => intersectDepotSets(b.scope ? scopeToDepotSet(b.scope) : scheduleScope, ctx.cap);

  /** Depots after this block's completed-% limits and sort */
  const depotsOf = (pop: Population, f: BlockFilters | undefined, dflt: 'name' | 'worst' | 'best' = 'name'): DepotStat[] => {
    let list = pop.depots.filter((d) => (!f?.maxRate || d.rate <= f.maxRate) && (!f?.minRate || d.rate >= f.minRate));
    const sort = f?.sort && f.sort !== 'default' ? f.sort : dflt;
    if (sort === 'worst') list = [...list].sort((a, b) => a.rate - b.rate || b.missing - a.missing || a.depot.localeCompare(b.depot));
    else if (sort === 'best') list = [...list].sort((a, b) => b.rate - a.rate || a.missing - b.missing || a.depot.localeCompare(b.depot));
    else list = [...list].sort((a, b) => a.depot.localeCompare(b.depot));
    return list;
  };

  type TableLook = { th: string; td: string; stripe: boolean };
  const look = (b?: EmailBlock): TableLook => {
    const style = b?.format?.tableStyle || st.tableStyle;
    const fs = style === 'compact' ? small - 1 : small;
    const pad = style === 'compact' ? '3px 6px' : '6px 8px';
    switch (style) {
      case 'striped':
        return { stripe: true, th: `style="text-align:left;padding:${pad};background:${accent};color:#ffffff;font-size:${fs}px;${FAMILY}"`, td: `style="padding:${pad};border-bottom:1px solid #e2e8f0;font-size:${fs}px;${FAMILY}"` };
      case 'plain':
        return { stripe: false, th: `style="text-align:left;padding:${pad};border-bottom:2px solid ${accent};font-size:${fs}px;color:#334155;${FAMILY}"`, td: `style="padding:${pad};border-bottom:1px solid #f1f5f9;font-size:${fs}px;${FAMILY}"` };
      case 'compact':
        return { stripe: false, th: `style="text-align:left;padding:${pad};background:#f1f5f9;border:1px solid #e2e8f0;font-size:${fs}px;${FAMILY}"`, td: `style="padding:${pad};border:1px solid #e2e8f0;font-size:${fs}px;${FAMILY}"` };
      default:
        return { stripe: false, th: `style="text-align:left;padding:${pad};background:#f1f5f9;border:1px solid #e2e8f0;font-size:${fs}px;${FAMILY}"`, td: `style="padding:${pad};border:1px solid #e2e8f0;font-size:${fs}px;${FAMILY}"` };
    }
  };
  const table = (b: EmailBlock | undefined, cols: { label: string }[], rows: string[][], boldLast = false) => {
    const lk = look(b);
    const head = cols.map((c) => `<th ${lk.th}>${esc(c.label)}</th>`).join('');
    const body = rows
      .map((r, i) => {
        const bg = lk.stripe && i % 2 === 1 ? ' bgcolor="#f8fafc"' : '';
        return `<tr${bg}>${r.map((cell) => `<td ${lk.td}>${boldLast && i === rows.length - 1 ? `<b>${cell}</b>` : cell}</td>`).join('')}</tr>`;
      })
      .join('');
    return `<table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%"><tr>${head}</tr>${body}</table>`;
  };
  const labelOf = (b: EmailBlock, def: { key: string; label: string }) => b.format?.labels?.[def.key] || def.label;

  /** Text with **bold**, [link](https://…) and "- " bullet lines. Everything is escaped first. */
  const richText = (raw: string, fs: number, color: string) => {
    const inline = (t: string) =>
      esc(t)
        .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
        .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label: string, url: string) => {
          const href = safeUrl(url.replace(/&amp;/g, '&'));
          return href && !href.startsWith('/') ? `<a href="${esc(href)}" style="color:${accent}">${label}</a>` : label;
        });
    return raw
      .split(/\n{2,}/)
      .map((t) => t.trim())
      .filter(Boolean)
      .map((block) => {
        const lines = block.split('\n');
        if (lines.every((l) => /^\s*[-•]\s+/.test(l))) {
          return `<ul style="margin:0 0 8px;padding-left:20px;font-size:${fs}px;line-height:1.5;color:${color};${FAMILY}">${lines.map((l) => `<li>${inline(l.replace(/^\s*[-•]\s+/, ''))}</li>`).join('')}</ul>`;
        }
        return `<p style="margin:0 0 8px;font-size:${fs}px;line-height:1.5;color:${color};${FAMILY}">${lines.map(inline).join('<br>')}</p>`;
      })
      .join('');
  };

  for (const block of template.blocks) {
    const p = block.props;
    const f = block.filters;
    const fmt = block.format || {};
    const pBefore = parts.length;
    const fBefore = footers.length;
    const textColor = fmt.color || '#0f172a';
    const emphasis = `${fmt.bold ? 'font-weight:bold;' : ''}${fmt.italic ? 'font-style:italic;' : ''}`;

    switch (block.type) {
      case 'header': {
        const onBand = st.headerStyle !== 'plain';
        const titleColor = onBand ? '#ffffff' : textColor;
        const brandColor = onBand ? '#e2e8f0' : accent;
        const subColor = onBand ? '#e2e8f0' : '#475569';
        const brand = st.brand ? `<div style="font-size:${small - 1}px;font-weight:bold;letter-spacing:1px;text-transform:uppercase;color:${brandColor};${FAMILY}">${esc(st.brand)}</div>` : '';
        const sub = fill(p.subtitle).trim() ? `<div style="margin-top:2px;font-size:${base}px;color:${subColor};${FAMILY}">${esc(fill(p.subtitle))}</div>` : '';
        const inner = `${brand}<h2 style="margin:0;font-size:${base + 6}px;color:${titleColor};${emphasis}${FAMILY}">${esc(fill(p.title))}</h2>${sub}`;
        if (onBand) {
          const bg = st.headerStyle === 'dark' ? '#0f172a' : accent;
          parts.push(row(`<table role="presentation" cellpadding="0" cellspacing="0" width="100%"><tr><td bgcolor="${bg}" style="background:${bg};padding:16px 18px;${radius}">${inner}</td></tr></table>`, '0 0 12px'));
        } else {
          parts.push(row(inner, '0 0 10px'));
        }
        break;
      }

      case 'kpi': {
        const period = periodFor(block);
        const pop = engine.population(period, setFor(block), f);
        const t = pop.totals;
        if (p.display === 'sentence') {
          dataSeen = dataSeen || t.drivers > 0;
          if (t.drivers === 0) {
            parts.push(row(muted('No active drivers in this report.')));
          } else if (t.missing === 0) {
            parts.push(row(`<div style="padding:10px;background:#ecfdf5;border:1px solid #a7f3d0;${radius}color:#065f46;font-weight:bold;font-size:${base}px;${FAMILY}">All completed ✓ 全部完成 — every driver did the inspection${period.single ? '' : ' on every working day'}.</div>`));
          } else {
            const what = period.single ? 'did not do the inspection' : 'missed at least one inspection';
            parts.push(row(`<div style="color:#9f1239;font-weight:bold;font-size:${base}px;${FAMILY}">${t.missing} of ${t.drivers} drivers ${what}.</div>`));
          }
          break;
        }
        const grounded = engine.groundedVehicles(period, setFor(block), f).length;
        const uninspected = engine.uninspectedVehicles(period, setFor(block), f).length;
        findings = findings || grounded > 0 || uninspected > 0;
        dataSeen = dataSeen || t.drivers > 0 || grounded > 0 || uninspected > 0;

        // the period just before, for the ▲ ▼ line
        const before = p.compare && ctx.previousPeriod ? ctx.previousPeriod(period) : null;
        const prev = before ? engine.population(onlyWeekdays(before, f?.weekdays), setFor(block), f).totals : null;
        const prevGrounded = before ? engine.groundedVehicles(before, setFor(block), f).length : 0;
        const prevUninspected = before ? engine.uninspectedVehicles(before, setFor(block), f).length : 0;
        const delta = (now: number, was: number | undefined, goodWhen: 'up' | 'down' | 'none', unit = '') => {
          if (was === undefined || !before) return '';
          const diff = now - was;
          if (diff === 0) return goodWhen === 'none' ? '' : `<div style="font-size:${small - 2}px;color:#64748b">= same as before</div>`;
          const better = goodWhen === 'none' ? null : goodWhen === 'up' ? diff > 0 : diff < 0;
          const color = better === null ? '#64748b' : better ? '#065f46' : '#9f1239';
          return `<div style="font-size:${small - 2}px;font-weight:bold;color:${color}">${diff > 0 ? '▲' : '▼'} ${diff > 0 ? '+' : ''}${diff}${unit} vs before</div>`;
        };

        const values: Record<string, { value: string; color: string; extra: string }> = {
          drivers: { value: String(t.drivers), color: '#0f172a', extra: delta(t.drivers, prev?.drivers, 'none') },
          inspected: { value: String(t.inspected), color: '#065f46', extra: delta(t.inspected, prev?.inspected, 'up') },
          missing: { value: String(t.missing), color: t.missing ? '#9f1239' : '#065f46', extra: delta(t.missing, prev?.missing, 'down') },
          rate: {
            value: `${t.rate}%`,
            color: tone(t.rate).text,
            extra: `${p.progress !== false ? `<div style="padding:4px 10px 0">${bar([[t.rate, tone(t.rate).bar]], 6)}</div>` : ''}${delta(t.rate, prev?.rate, 'up', ' pts')}`,
          },
          groundedVehicles: { value: String(grounded), color: grounded ? '#9f1239' : '#065f46', extra: delta(grounded, before ? prevGrounded : undefined, 'down') },
          uninspectedVehicles: { value: String(uninspected), color: uninspected ? '#b45309' : '#065f46', extra: delta(uninspected, before ? prevUninspected : undefined, 'down') },
        };
        const metrics = (p.metrics as string[]).filter((m) => values[m]);
        const cells = metrics.map((m) => {
          const label = labelOf(block, KPI_METRICS.find((k) => k.key === m)!);
          return `<td align="center" style="padding:10px 6px;border:1px solid #e2e8f0;background:#f8fafc;width:${Math.floor(100 / Math.min(metrics.length === 4 ? 4 : 3, metrics.length))}%;${radius}${FAMILY}"><div style="font-size:${base + 9}px;font-weight:bold;color:${values[m].color}">${esc(values[m].value)}</div><div style="font-size:${small - 1}px;color:#64748b">${esc(label)}</div>${values[m].extra}</td>`;
        });
        const rows: string[] = [];
        const perRow = metrics.length === 4 ? 4 : 3;
        for (let i = 0; i < cells.length; i += perRow) rows.push(`<tr>${cells.slice(i, i + perRow).join('')}</tr>`);
        parts.push(row(`<table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:separate;border-spacing:${st.rounded ? 4 : 0}px;width:100%">${rows.join('')}</table>`));
        if (before) parts.push(row(muted(`"Before" = ${dfmt(before.label)}`), '0 0 8px'));
        break;
      }

      case 'depotTable': {
        const period = periodFor(block);
        const pop = engine.population(period, setFor(block), f);
        dataSeen = dataSeen || pop.totals.drivers > 0;
        const depots = depotsOf(pop, f);
        if (depots.length === 0) break;
        sharedNote = sharedNote || pop.hasShared;
        const cols = visible(DEPOT_TABLE_COLUMNS, p.columns, policy);
        const colored = p.colorRate !== false;
        const rows = depots.map((d) => {
          const cell: Record<string, string> = {
            drivers: String(d.drivers),
            inspected: String(d.inspected),
            missing: `<b style="color:${d.missing ? '#9f1239' : '#065f46'}">${d.missing}</b>`,
            rate: d.missing ? (colored ? chip(`${d.rate}%`, tone(d.rate)) : `${d.rate}%`) : colored ? chip('All completed ✓', TONE.good) : 'All completed ✓',
          };
          return [`<b>${esc(d.depot)}</b>${d.depotName !== d.depot ? ` ${esc(d.depotName)}` : ''}`, ...cols.map((c) => cell[c.key])];
        });
        const showTotal = Boolean(p.showTotal && depots.length > 1 && depots.length === pop.depots.length);
        if (showTotal) {
          const t = pop.totals;
          const cell: Record<string, string> = { drivers: String(t.drivers), inspected: String(t.inspected), missing: String(t.missing), rate: `${t.rate}%` };
          rows.push(['Total', ...cols.map((c) => cell[c.key])]);
        }
        parts.push(row(table(block, [{ label: block.format?.labels?.depot || 'Depot' }, ...cols.map((c) => ({ label: labelOf(block, c) }))], rows, showTotal)));
        addTable('depotTable', 'Summary',
          [{ key: 'date', label: 'Date' }, { key: 'depot', label: 'Depot' }, { key: 'depotName', label: 'Depot name' }, { key: 'drivers', label: 'Drivers' }, { key: 'inspected', label: 'Inspected' }, { key: 'missing', label: 'Not done' }, { key: 'rate', label: 'Completed %' }],
          [
            ...depots.map((d) => [period.label, d.depot, d.depotName, d.drivers, d.inspected, d.missing, d.rate]),
            ...(depots.length > 1 ? [[period.label, 'TOTAL', 'Each driver counted once', pop.totals.drivers, pop.totals.inspected, pop.totals.missing, pop.totals.rate]] : []),
          ]);
        break;
      }

      case 'depotChart': {
        const period = periodFor(block);
        const pop = engine.population(period, setFor(block), f);
        dataSeen = dataSeen || pop.totals.drivers > 0;
        const depots = depotsOf(pop, f).slice(0, p.top);
        if (depots.length === 0) break;
        const stacked = p.view === 'stacked';
        const body = depots
          .map((d) => {
            const t = tone(d.rate);
            const barHtml = stacked
              ? bar([[d.drivers ? (d.inspected / d.drivers) * 100 : 0, TONE.good.bar], [d.drivers ? (d.missing / d.drivers) * 100 : 0, TONE.bad.bar]], 14)
              : bar([[d.rate, t.bar]], 14);
            const right = stacked ? `${d.inspected} / ${d.drivers}` : `${d.rate}%`;
            return `<tr><td style="padding:3px 8px 3px 0;font-size:${small}px;font-weight:bold;white-space:nowrap;${FAMILY}">${esc(d.depot)}</td><td width="100%" style="padding:3px 0">${barHtml}</td><td style="padding:3px 0 3px 8px;font-size:${small}px;font-weight:bold;white-space:nowrap;color:${stacked ? '#0f172a' : t.text};${FAMILY}">${right}</td></tr>`;
          })
          .join('');
        const legend = stacked
          ? `<div style="margin-top:4px;font-size:${small - 1}px;color:#64748b;${FAMILY}"><span style="color:${TONE.good.bar}">■</span> drivers who did it &nbsp; <span style="color:${TONE.bad.bar}">■</span> drivers who did not</div>`
          : `<div style="margin-top:4px;font-size:${small - 1}px;color:#64748b;${FAMILY}"><span style="color:${TONE.good.bar}">■</span> ${st.good}%+ &nbsp; <span style="color:${TONE.warn.bar}">■</span> ${st.warn}–${st.good - 1}% &nbsp; <span style="color:${TONE.bad.bar}">■</span> under ${st.warn}%</div>`;
        parts.push(row(`${heading(stacked ? 'Drivers who did the inspection, by depot' : 'Completed % by depot')}<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%">${body}</table>${legend}`));
        break;
      }

      case 'missingDrivers': {
        const period = periodFor(block);
        const pop = engine.population(period, setFor(block), f);
        dataSeen = dataSeen || pop.totals.drivers > 0;
        sharedNote = sharedNote || pop.hasShared;
        const minDays = f?.minMissedDays || 1;
        const orderStats = (list: DepotStat['stats']) => (f?.sort === 'worst' ? [...list].sort((a, b) => b.missedDays - a.missedDays || a.name.localeCompare(b.name)) : list);
        const groups = depotsOf(pop, f)
          .map((d) => ({ depot: d, missing: orderStats(d.stats.filter((s) => s.missedDays >= minDays)) }))
          .filter((g) => g.missing.length > 0);
        if (groups.length === 0) break;
        findings = true;
        const keys: string[] = p.groupByDepot ? p.columns.filter((k: string) => k !== 'depot') : p.columns.includes('depot') ? p.columns : ['depot', ...p.columns];
        const cols = visible(MISSING_COLUMNS, keys, policy);
        const limit = Math.min(p.maxRows, policy.maxRowsPerTable);
        let shown = 0;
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
        const heads = cols.map((c) => ({ label: labelOf(block, c) }));
        const flat: { depot: string; s: any }[] = [];
        for (const g of groups) for (const s of g.missing) flat.push({ depot: g.depot.depot, s });
        const total = flat.length;
        if (p.groupByDepot) {
          for (const g of groups) {
            if (shown >= limit) break;
            const rows = g.missing.slice(0, limit - shown);
            shown += rows.length;
            parts.push(row(`${heading(`${g.depot.depot} — not done (${g.missing.length})`)}${table(block, heads, rows.map((s) => cols.map((c) => cellOf(s, g.depot.depot, c.key))))}`, '0 0 12px'));
          }
        } else {
          const rows = flat.slice(0, limit);
          shown = rows.length;
          parts.push(row(`${heading(`Not done (${total})`)}${table(block, heads, rows.map((r) => cols.map((c) => cellOf(r.s, r.depot, c.key))))}`, '0 0 12px'));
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
            dfmt(period.label), depot, s.name, s.employeeId, s.loginId, s.designation,
            ...(policy.hidePhoneNumbers ? [] : [s.phone]),
            s.lastVehicle, lastInspectionText(s.lastInspection), s.missedDays,
          ]));
        break;
      }

      case 'depotRanking': {
        const period = periodFor(block);
        const pop = engine.population(period, setFor(block), f);
        dataSeen = dataSeen || pop.totals.drivers > 0;
        const sorted = depotsOf(pop, f, p.order === 'best' ? 'best' : 'worst').slice(0, p.top);
        if (sorted.length === 0) break;
        const head = ['#', 'Depot', 'Completed', '', 'Not done', 'Drivers'].map((l) => `<th ${look(block).th}>${esc(l)}</th>`).join('');
        const lk = look(block);
        const body = sorted.map((d, i) =>
          `<tr><td ${lk.td}>${i + 1}</td><td ${lk.td}><b>${esc(d.depot)}</b></td><td ${lk.td}>${chip(`${d.rate}%`, tone(d.rate))}</td><td ${lk.td} width="35%">${bar([[d.rate, tone(d.rate).bar]])}</td><td ${lk.td}>${d.missing}</td><td ${lk.td}>${d.drivers}</td></tr>`).join('');
        parts.push(row(`${heading(p.order === 'best' ? 'Best depots' : 'Depots that need attention first')}<table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%"><tr>${head}</tr>${body}</table>`));
        addTable('depotRanking', 'Ranking', [{ key: 'rank', label: '#' }, { key: 'depot', label: 'Depot' }, { key: 'rate', label: 'Completed %' }, { key: 'missing', label: 'Not done' }, { key: 'drivers', label: 'Drivers' }],
          sorted.map((d, i) => [i + 1, d.depot, d.rate, d.missing, d.drivers]));
        break;
      }

      case 'repeatMisses': {
        const period = periodFor(block);
        const set = setFor(block);
        const pop = engine.population(period, set, f);
        dataSeen = dataSeen || pop.totals.drivers > 0;
        const min = Math.max(p.minMissed, f?.minMissedDays || 0);
        const list = pop.drivers.filter((d) => d.missedDays >= min).sort((a, b) => b.missedDays - a.missedDays || a.name.localeCompare(b.name));
        const title = `Missed ${min} or more working days (${dfmt(period.label)})`;
        if (list.length === 0) {
          if (!block.hideWhenEmpty) parts.push(row(`${heading(title)}${muted(period.dates.length < min ? `This period has only ${period.dates.length} working day(s).` : 'Nobody. ✓')}`));
          break;
        }
        findings = true;
        sharedNote = sharedNote || pop.hasShared;
        const cols = visible(MISSING_COLUMNS, p.columns, policy);
        const depotsText = (d: (typeof list)[number]) => d.depots.filter((c) => hasDepot(set, c)).join(', ');
        const cellOf = (d: (typeof list)[number], key: string) =>
          ({ name: esc(d.name), employeeId: esc(d.employeeId), depot: esc(depotsText(d)), designation: esc(d.designation), phone: esc(d.phone), lastVehicle: esc(d.lastVehicle), lastInspection: esc(lastInspectionText(d.lastInspection)), missedDays: String(d.missedDays) } as Record<string, string>)[key];
        const limit = Math.min(p.maxRows, policy.maxRowsPerTable);
        parts.push(row(`${heading(`${title} — ${list.length}`)}${table(block, cols.map((c) => ({ label: labelOf(block, c) })), list.slice(0, limit).map((d) => cols.map((c) => cellOf(d, c.key))))}`));
        if (list.length > limit) parts.push(row(muted(`…and ${list.length - limit} more. The attached file has the full list.`)));
        addTable('repeatMisses', 'Repeat misses',
          [{ key: 'name', label: 'Name' }, { key: 'employeeId', label: 'Employee ID' }, { key: 'depot', label: 'Depot' }, { key: 'designation', label: 'Designation' }, ...(policy.hidePhoneNumbers ? [] : [{ key: 'phone', label: 'Phone' }]), { key: 'missedDays', label: 'Days missed' }, { key: 'lastInspection', label: 'Last inspection' }],
          list.map((d) => [d.name, d.employeeId, depotsText(d), d.designation, ...(policy.hidePhoneNumbers ? [] : [d.phone]), d.missedDays, lastInspectionText(d.lastInspection)]));
        break;
      }

      case 'trend': {
        const period = periodFor(block);
        const rows = engine.trend(period, setFor(block), p.days, f);
        if (rows.length === 0) break;
        dataSeen = dataSeen || rows.some((r) => r.expected > 0);
        if (p.view === 'columns') {
          const H = 90;
          const cells = rows
            .map((r) => {
              const t = tone(r.rate);
              const h = Math.max(3, Math.round((r.rate / 100) * H));
              return `<td align="center" valign="bottom" style="padding:0 2px;height:${H + 18}px"><div style="font-size:${small - 1}px;font-weight:bold;color:${t.text};${FAMILY}">${r.rate}%</div><table role="presentation" cellpadding="0" cellspacing="0" width="70%"><tr><td bgcolor="${t.bar}" height="${h}" style="height:${h}px;font-size:1px;line-height:1px;${st.rounded ? 'border-radius:3px 3px 0 0;' : ''}">&nbsp;</td></tr></table></td>`;
            })
            .join('');
          const labels = rows.map((r) => `<td align="center" style="padding:3px 2px 0;font-size:${small - 2}px;color:#64748b;border-top:1px solid #cbd5e1;${FAMILY}">${esc(r.label)}</td>`).join('');
          parts.push(row(`${heading('Completed % per working day')}<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;table-layout:fixed"><tr>${cells}</tr><tr>${labels}</tr></table>`));
        } else {
          const body = rows.map((r) => {
            const t = tone(r.rate);
            return `<tr><td style="padding:3px 8px 3px 0;font-size:${small}px;color:#475569;white-space:nowrap;${FAMILY}">${esc(r.label)}</td><td width="100%" style="padding:3px 0">${bar([[r.rate, t.bar]], 12)}</td><td style="padding:3px 0 3px 8px;font-size:${small}px;font-weight:bold;white-space:nowrap;color:${t.text};${FAMILY}">${r.rate}%</td></tr>`;
          }).join('');
          parts.push(row(`${heading('Completed % per working day')}<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%">${body}</table>`));
        }
        addTable('trend', 'Trend', [{ key: 'date', label: 'Date' }, { key: 'rate', label: 'Completed %' }, { key: 'inspected', label: 'Inspected' }, { key: 'expected', label: 'Drivers' }],
          rows.map((r) => [ddmm(r.date), r.rate, r.inspected, r.expected]));
        break;
      }

      case 'groundedVehicles': {
        const period = periodFor(block);
        const rows = engine.groundedVehicles(period, setFor(block), f);
        if (rows.length === 0) {
          if (!block.hideWhenEmpty) parts.push(row(`${heading('Failed inspections')}${muted('No truck failed an inspection in this period. ✓')}`));
          break;
        }
        findings = true;
        dataSeen = true;
        const cols = visible(GROUNDED_COLUMNS, p.columns, policy);
        const limit = Math.min(p.maxRows, policy.maxRowsPerTable);
        const cellOf = (r: (typeof rows)[number], k: string) => ({ date: esc(ddmm(r.date)), vehicleNo: esc(r.vehicleNo), depot: esc(r.depot), driver: esc(r.driver), defect: esc(r.defect) } as Record<string, string>)[k];
        parts.push(row(`${heading(`Failed inspections (${rows.length})`)}${table(block, cols.map((c) => ({ label: labelOf(block, c) })), rows.slice(0, limit).map((r) => cols.map((c) => cellOf(r, c.key))))}`));
        if (rows.length > limit) parts.push(row(muted(`…and ${rows.length - limit} more. The attached file has the full list.`)));
        addTable('groundedVehicles', 'Failed inspections', GROUNDED_COLUMNS.map((c) => ({ key: c.key, label: c.label })), rows.map((r) => [ddmm(r.date), r.vehicleNo, r.depot, r.driver, r.defect]));
        break;
      }

      case 'uninspectedVehicles': {
        const period = periodFor(block);
        const rows = engine.uninspectedVehicles(period, setFor(block), f);
        if (rows.length === 0) {
          if (!block.hideWhenEmpty) parts.push(row(`${heading('Trucks not inspected')}${muted('Every truck was inspected in this period. ✓')}`));
          break;
        }
        findings = true;
        dataSeen = true;
        const cols = visible(UNINSPECTED_COLUMNS, p.columns, policy);
        const limit = Math.min(p.maxRows, policy.maxRowsPerTable);
        const cellOf = (r: (typeof rows)[number], k: string) => ({ vehicleNo: esc(r.vehicleNo), depot: esc(r.depot), route: esc(r.route), lastDriver: esc(r.lastDriver), lastInspection: esc(lastInspectionText(r.lastInspection)) } as Record<string, string>)[k];
        parts.push(row(`${heading(`Trucks not inspected (${rows.length})`)}${table(block, cols.map((c) => ({ label: labelOf(block, c) })), rows.slice(0, limit).map((r) => cols.map((c) => cellOf(r, c.key))))}`));
        if (rows.length > limit) parts.push(row(muted(`…and ${rows.length - limit} more. The attached file has the full list.`)));
        addTable('uninspectedVehicles', 'Trucks not inspected', UNINSPECTED_COLUMNS.map((c) => ({ key: c.key, label: c.label })), rows.map((r) => [r.vehicleNo, r.depot, r.route, r.lastDriver, lastInspectionText(r.lastInspection)]));
        break;
      }

      case 'text':
        parts.push(row(richText(fill(p.text), base, textColor).replace(/<p style="/g, `<p style="${emphasis}`).replace(/<ul style="/g, `<ul style="${emphasis}`)));
        break;

      case 'button': {
        const raw = safeUrl(p.url);
        const href = raw.startsWith('/') ? (ctx.appUrl ? `${ctx.appUrl.replace(/\/+$/, '')}${raw}` : '') : raw;
        if (!href) break;
        parts.push(row(`<a href="${esc(href)}" style="display:inline-block;padding:10px 18px;background:${accent};color:#ffffff;text-decoration:none;${st.rounded ? 'border-radius:999px;' : 'border-radius:6px;'}font-weight:bold;font-size:${base}px;${FAMILY}">${esc(fill(p.label))}</a>`));
        break;
      }

      case 'divider':
        parts.push(`<tr><td style="padding:2px 0 12px"><div style="border-top:1px solid #e2e8f0;font-size:1px;line-height:1px">&nbsp;</div></td></tr>`);
        break;

      case 'footer':
        footers.push(row(`<div style="font-size:${small - 1}px;color:${fmt.color || '#94a3b8'};${emphasis}${FAMILY}">${esc(fill(p.text)).replace(/\n/g, '<br>')}</div>`, '4px 0 0'));
        break;
    }

    // Spacing / background / alignment chosen for this block
    const boxed = Boolean(fmt.bg || fmt.padding || fmt.rounded || fmt.align);
    if (boxed) {
      const wrap = (arr: string[], from: number) => {
        if (arr.length <= from) return;
        const inner = arr.splice(from).join('');
        const pad = PAD[fmt.padding || (fmt.bg ? 'normal' : 'none')];
        const css = `${fmt.bg ? `background:${fmt.bg};` : ''}${fmt.rounded ? 'border-radius:8px;' : ''}padding:${pad}px;${fmt.align ? `text-align:${fmt.align};` : ''}`;
        arr.push(`<tr><td style="padding:0 0 10px"><table role="presentation" cellpadding="0" cellspacing="0" width="100%"><tr><td${fmt.bg ? ` bgcolor="${fmt.bg}"` : ''} style="${css}"><table role="presentation" cellpadding="0" cellspacing="0" width="100%">${inner}</table></td></tr></table></td></tr>`);
      };
      wrap(parts, pBefore);
      wrap(footers, fBefore);
    }
  }

  // Notes the reader needs, added by the system before the footer
  if (sharedNote) {
    parts.push(row(muted('Drivers who cover several depots (Senior / Executive SPV) are listed under each of their depots but counted once in the total.'), '0 0 8px'));
  }
  if (attachmentName) parts.push(row(`<div style="font-size:${small}px;color:#475569;${FAMILY}">Attached: ${esc(attachmentName)}</div>`, '0 0 8px'));

  const width = st.width;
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
