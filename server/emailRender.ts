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
  OPERATION_PHASES,
  TIMING_COLUMNS,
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
  type RouteStat,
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
  /** Something to report: routes not inspected, failed inspections, trucks not inspected ... */
  hasFindings: boolean;
  /** There are routes or trucks in this person's scope at all */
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

/** Routes left out of the calculation: the truck was at Puspakom, in the workshop or parked in HQ */
const outOf = (n: { puspakom: number; workshop: number; parked: number }) => n.puspakom + n.workshop + n.parked;
/** Every route was out, so there is no percentage to show */
const nothingExpected = (n: { routes: number; puspakom: number; workshop: number; parked: number }) => n.routes > 0 && outOf(n) === n.routes;
const rateCell = (n: { routes: number; puspakom: number; workshop: number; parked: number; rate: number }) => (nothingExpected(n) ? '' : n.rate);
const outCell = (n: number) => (n ? `<span style="color:#1d4ed8">${n}</span>` : `<span style="color:#94a3b8">0</span>`);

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
    total: String(defaultPop.totals.routes),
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
  let dataSeen = defaultPop.totals.routes > 0;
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

  /** The depots with nothing to do, in one grey line (they need no attention, so no table rows) */
  const okLine = (pop: Population, f: BlockFilters | undefined) => {
    const ok = depotsOf(pop, f).filter((d) => d.routes > 0 && d.missing === 0 && !nothingExpected(d)).map((d) => d.depot);
    if (ok.length === 0) return '';
    const shown = ok.length > 20 ? `${ok.slice(0, 20).join(', ')} … +${ok.length - 20}` : ok.join(', ');
    return row(`<div style="font-size:${small}px;color:#64748b;${FAMILY}">✓ All done (${ok.length} ${ok.length === 1 ? 'depot' : 'depots'}): ${esc(shown)}</div>`, '0 0 14px');
  };
  /** "…and 4 more" under a shortened list */
  const moreLine = (n: number, what: string) => (n > 0 ? row(muted(`…and ${n} more ${what}. The attached file has them all.`), '0 0 10px') : '');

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
    const tBefore = tables.length;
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
          dataSeen = dataSeen || t.routes > 0;
          if (t.routes > 0) {
            // The numbers people look for first. Routes = inspected + Puspakom + workshop + HQ + missed
            const one = period.single;
            const cell = (value: string, label: string, color: string) =>
              `<td align="center" style="padding:8px 6px;border:1px solid #e2e8f0;background:#f8fafc;width:16%;${radius}${FAMILY}"><div style="font-size:${base + 8}px;font-weight:bold;color:${color}">${value}</div><div style="font-size:${small - 1}px;color:#64748b">${label}</div></td>`;
            parts.push(row(`<table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:separate;border-spacing:${st.rounded ? 4 : 0}px;width:100%"><tr>`
              + cell(`${t.inspected}<span style="font-size:${small}px;color:#64748b;font-weight:normal"> / ${t.routes}</span>`, one ? 'Inspected' : 'Routes done every day', '#0f172a')
              + cell(String(t.puspakom), 'In Puspakom', t.puspakom ? '#1d4ed8' : '#94a3b8')
              + cell(String(t.workshop), 'In workshop', t.workshop ? '#1d4ed8' : '#94a3b8')
              + cell(String(t.parked), 'Parking in HQ', t.parked ? '#1d4ed8' : '#94a3b8')
              + cell(String(t.missing), one ? 'Missed' : 'Routes with a miss', t.missing ? '#9f1239' : '#065f46')
              + cell(nothingExpected(t) ? '–' : `${t.rate}%`, 'Completion', nothingExpected(t) ? '#64748b' : tone(t.rate).text)
              + `</tr></table>`, '0 0 6px'));
          }
          if (t.routes === 0) {
            parts.push(row(muted('No active routes in this report.')));
          } else if (nothingExpected(t)) {
            parts.push(row(muted('Every truck was at Puspakom, in the workshop or parked in HQ: no inspection was expected.')));
          } else if (t.missing === 0) {
            parts.push(row(`<div style="padding:10px;background:#ecfdf5;border:1px solid #a7f3d0;${radius}color:#065f46;font-weight:bold;font-size:${base}px;${FAMILY}">All completed ✓ 全部完成 — every route ${outOf(t) ? 'that could run ' : ''}was inspected${period.single ? '' : ' on every working day'}.</div>`));
          } else {
            const what = period.single ? 'were not inspected' : 'missed at least one inspection';
            const depotCount = pop.depots.filter((d) => d.missing > 0).length;
            const where = depotCount > 0 ? ` — in ${depotCount} ${depotCount === 1 ? 'depot' : 'depots'}` : '';
            parts.push(row(`<div style="padding:10px 12px;background:#fff1f2;border-left:4px solid #e11d48;color:#9f1239;font-weight:bold;font-size:${base + 1}px;${FAMILY}">${t.missing} of ${t.routes - outOf(t)} routes ${what}${where}.</div>`));
          }
          break;
        }
        const grounded = engine.groundedVehicles(period, setFor(block), f).length;
        const uninspected = engine.uninspectedVehicles(period, setFor(block), f).length;
        findings = findings || grounded > 0 || uninspected > 0;
        dataSeen = dataSeen || t.routes > 0 || grounded > 0 || uninspected > 0;

        // the period just before, for the ▲ ▼ line
        // Only compared with a period that had routes: a day off would give meaningless arrows
        const candidate = p.compare && ctx.previousPeriod ? ctx.previousPeriod(period) : null;
        const prevTotals = candidate ? engine.population(onlyWeekdays(candidate, f?.weekdays), setFor(block), f).totals : null;
        const before = prevTotals && prevTotals.routes > 0 ? candidate : null;
        const prev = before ? prevTotals : null;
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
          routes: { value: String(t.routes), color: '#0f172a', extra: delta(t.routes, prev?.routes, 'none') },
          inspected: { value: String(t.inspected), color: '#065f46', extra: delta(t.inspected, prev?.inspected, 'up') },
          puspakom: { value: String(t.puspakom), color: '#1d4ed8', extra: delta(t.puspakom, prev?.puspakom, 'none') },
          workshop: { value: String(t.workshop), color: '#1d4ed8', extra: delta(t.workshop, prev?.workshop, 'none') },
          parked: { value: String(t.parked), color: '#1d4ed8', extra: delta(t.parked, prev?.parked, 'none') },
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
        // 4 in a row where 3 would leave a single card on the last row
        const perRow = [4, 7, 8].includes(metrics.length) ? 4 : 3;
        const cells = metrics.map((m) => {
          // over several days "not done" means the routes that missed at least one day
          const def = KPI_METRICS.find((k) => k.key === m)!;
          const label = labelOf(block, m === 'missing' && !period.single ? { ...def, label: 'Routes with a miss' } : def);
          return `<td align="center" style="padding:10px 6px;border:1px solid #e2e8f0;background:#f8fafc;width:${Math.floor(100 / Math.min(perRow, metrics.length))}%;${radius}${FAMILY}"><div style="font-size:${base + 9}px;font-weight:bold;color:${values[m].color}">${esc(values[m].value)}</div><div style="font-size:${small - 1}px;color:#64748b">${esc(label)}</div>${values[m].extra}</td>`;
        });
        const rows: string[] = [];
        for (let i = 0; i < cells.length; i += perRow) rows.push(`<tr>${cells.slice(i, i + perRow).join('')}</tr>`);
        parts.push(row(`<table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:separate;border-spacing:${st.rounded ? 4 : 0}px;width:100%">${rows.join('')}</table>`));
        if (before) parts.push(row(muted(`Arrows compare with ${dfmt(before.label)}.`), '0 0 8px'));
        break;
      }

      case 'depotTable': {
        const period = periodFor(block);
        const pop = engine.population(period, setFor(block), f);
        dataSeen = dataSeen || pop.totals.routes > 0;
        const allDepots = depotsOf(pop, f);
        const depots = p.onlyProblems ? allDepots.filter((d) => d.missing > 0) : allDepots;
        if (depots.length === 0) {
          if (p.okLine) parts.push(okLine(pop, f));
          break;
        }
        const cols = visible(DEPOT_TABLE_COLUMNS, p.columns, policy);
        const colored = p.colorRate !== false;
        const rows = depots.map((d) => {
          const cell: Record<string, string> = {
            routes: String(d.routes),
            inspected: String(d.inspected),
            puspakom: outCell(d.puspakom),
            workshop: outCell(d.workshop),
            parked: outCell(d.parked),
            missing: d.missing ? `<b style="color:#9f1239">${d.missing}</b>` : `<span style="color:#94a3b8">0</span>`,
            rate: d.missing ? (colored ? chip(`${d.rate}%`, tone(d.rate)) : `${d.rate}%`) : `<span style="color:#64748b">${nothingExpected(d) ? '–' : '✓ 100%'}</span>`,
          };
          return [`<b>${esc(d.depot)}</b>${d.depotName !== d.depot ? ` ${esc(d.depotName)}` : ''}`, ...cols.map((c) => cell[c.key])];
        });
        const showTotal = Boolean(p.showTotal && !p.onlyProblems && depots.length > 1 && depots.length === pop.depots.length);
        if (showTotal) {
          const t = pop.totals;
          const cell: Record<string, string> = { routes: String(t.routes), inspected: String(t.inspected), puspakom: String(t.puspakom), workshop: String(t.workshop), parked: String(t.parked), missing: String(t.missing), rate: nothingExpected(t) ? '–' : `${t.rate}%` };
          rows.push(['Total', ...cols.map((c) => cell[c.key])]);
        }
        parts.push(row(table(block, [{ label: block.format?.labels?.depot || 'Depot' }, ...cols.map((c) => ({ label: labelOf(block, c) }))], rows, showTotal)));
        if (p.okLine && p.onlyProblems) parts.push(okLine(pop, f));
        addTable('depotTable', 'Summary',
          [{ key: 'date', label: 'Date' }, { key: 'depot', label: 'Depot' }, { key: 'depotName', label: 'Depot name' }, { key: 'routes', label: 'Routes' }, { key: 'inspected', label: 'Inspected' }, { key: 'puspakom', label: 'In Puspakom' }, { key: 'workshop', label: 'In workshop' }, { key: 'parked', label: 'Parking in HQ' }, { key: 'missing', label: 'Not done' }, { key: 'rate', label: 'Completed %' }],
          [
            ...allDepots.map((d) => [period.label, d.depot, d.depotName, d.routes, d.inspected, d.puspakom, d.workshop, d.parked, d.missing, rateCell(d)]),
            ...(allDepots.length > 1 ? [[period.label, 'TOTAL', '', pop.totals.routes, pop.totals.inspected, pop.totals.puspakom, pop.totals.workshop, pop.totals.parked, pop.totals.missing, rateCell(pop.totals)]] : []),
          ]);
        break;
      }

      case 'depotChart': {
        const period = periodFor(block);
        const pop = engine.population(period, setFor(block), f);
        dataSeen = dataSeen || pop.totals.routes > 0;
        const all = depotsOf(pop, f);
        const candidates = p.onlyProblems ? all.filter((d) => d.missing > 0) : all;
        const depots = candidates.slice(0, p.top);
        if (depots.length === 0) {
          if (p.okLine) parts.push(okLine(pop, f));
          break;
        }
        if (p.onlyProblems) {
          // Depots to follow up: name, a thin bar, and the two numbers that matter
          const body = depots
            .map((d) => {
              const t = tone(d.rate);
              return `<tr><td style="padding:5px 10px 5px 0;font-size:${base}px;font-weight:bold;white-space:nowrap;${FAMILY}">${esc(d.depot)}</td><td width="100%" style="padding:5px 0">${bar([[d.rate, t.bar]], 8)}</td><td style="padding:5px 0 5px 10px;font-size:${small}px;white-space:nowrap;${FAMILY}"><b style="color:${t.text}">${d.rate}%</b> <span style="color:#64748b">· ${d.missing} not done</span></td></tr>`;
            })
            .join('');
          parts.push(row(`${heading(`Depots to follow up (${candidates.length})`)}<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%">${body}</table>`, '0 0 6px'));
          parts.push(moreLine(candidates.length - depots.length, candidates.length - depots.length === 1 ? 'depot' : 'depots'));
          if (p.okLine) parts.push(okLine(pop, f));
          addTable('depotChart', 'Depots', [{ key: 'depot', label: 'Depot' }, { key: 'routes', label: 'Routes' }, { key: 'inspected', label: 'Inspected' }, { key: 'puspakom', label: 'In Puspakom' }, { key: 'workshop', label: 'In workshop' }, { key: 'parked', label: 'Parking in HQ' }, { key: 'missing', label: 'Not done' }, { key: 'rate', label: 'Completed %' }],
            all.map((d) => [d.depot, d.routes, d.inspected, d.puspakom, d.workshop, d.parked, d.missing, rateCell(d)]));
          break;
        }
        const stacked = p.view === 'stacked';
        const body = depots
          .map((d) => {
            const t = tone(d.rate);
            const barHtml = stacked
              ? bar([[d.routes ? (d.inspected / d.routes) * 100 : 0, TONE.good.bar], [d.routes ? (outOf(d) / d.routes) * 100 : 0, '#94a3b8'], [d.routes ? (d.missing / d.routes) * 100 : 0, TONE.bad.bar]], 14)
              : bar([[d.rate, t.bar]], 14);
            const right = stacked ? `${d.inspected} / ${d.routes}` : `${d.rate}%`;
            return `<tr><td style="padding:3px 8px 3px 0;font-size:${small}px;font-weight:bold;white-space:nowrap;${FAMILY}">${esc(d.depot)}</td><td width="100%" style="padding:3px 0">${barHtml}</td><td style="padding:3px 0 3px 8px;font-size:${small}px;font-weight:bold;white-space:nowrap;color:${stacked ? '#0f172a' : t.text};${FAMILY}">${right}</td></tr>`;
          })
          .join('');
        const legend = stacked
          ? `<div style="margin-top:4px;font-size:${small - 1}px;color:#64748b;${FAMILY}"><span style="color:${TONE.good.bar}">■</span> routes inspected &nbsp; <span style="color:#94a3b8">■</span> Puspakom / workshop / HQ &nbsp; <span style="color:${TONE.bad.bar}">■</span> routes not inspected</div>`
          : `<div style="margin-top:4px;font-size:${small - 1}px;color:#64748b;${FAMILY}"><span style="color:${TONE.good.bar}">■</span> ${st.good}%+ &nbsp; <span style="color:${TONE.warn.bar}">■</span> ${st.warn}–${st.good - 1}% &nbsp; <span style="color:${TONE.bad.bar}">■</span> under ${st.warn}%</div>`;
        parts.push(row(`${heading(stacked ? 'Routes inspected, by depot' : 'Completed % by depot')}<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%">${body}</table>${legend}`));
        break;
      }

      case 'missingDrivers': {
        const period = periodFor(block);
        const pop = engine.population(period, setFor(block), f);
        dataSeen = dataSeen || pop.totals.routes > 0;
        const minDays = f?.minMissedDays || 1;
        const orderStats = (list: DepotStat['stats']) => (f?.sort === 'worst' ? [...list].sort((a, b) => b.missedInRow - a.missedInRow || b.missedDays - a.missedDays || a.route.localeCompare(b.route)) : list);
        const groups = depotsOf(pop, f)
          .map((d) => ({ depot: d, missing: orderStats(d.stats.filter((s) => s.missedDays >= minDays)) }))
          .filter((g) => g.missing.length > 0);
        const excelCols = [
          { key: 'date', label: 'Date' }, { key: 'depot', label: 'Depot' }, { key: 'route', label: 'Route' }, { key: 'vehicle', label: 'Truck' },
          { key: 'lastDriver', label: 'Last driver' }, { key: 'lastInspection', label: 'Last inspection' }, { key: 'missedDays', label: 'Days missed in a row' },
        ];
        if (groups.length === 0) {
          // The attached file still gets the sheet, so people see the list was checked and is empty
          addTable('missingDrivers', 'Not done', excelCols, []);
          break;
        }
        findings = true;
        const keys: string[] = p.groupByDepot ? p.columns.filter((k: string) => k !== 'depot') : p.columns.includes('depot') ? p.columns : ['depot', ...p.columns];
        const cols = visible(MISSING_COLUMNS, keys, policy);
        const limit = Math.min(p.maxRows, policy.maxRowsPerTable);
        let shown = 0;
        const cellOf = (s: RouteStat, depot: string, key: string) => {
          switch (key) {
            case 'route': return `<b>${esc(s.route)}</b>`;
            case 'depot': return esc(depot);
            case 'vehicle': return esc(s.vehicle);
            case 'lastDriver': return esc(s.lastDriver);
            case 'lastInspection': return esc(lastInspectionText(s.lastInspection));
            case 'missedDays': return String(s.missedInRow);
            default: return '';
          }
        };
        // Here the column counts the working days in a row without an inspection, not the days in the period
        const heads = cols.map((c) => ({ label: labelOf(block, c.key === 'missedDays' ? { ...c, label: 'Days missed in a row' } : c) }));
        const flat: { depot: string; s: RouteStat }[] = [];
        for (const g of groups) for (const s of g.missing) flat.push({ depot: g.depot.depot, s });
        const total = flat.length;
        if (p.layout === 'inline') {
          // The email shows no depot table here; the attachment still gets one (all depots, with totals)
          if (!tables.some((t) => t.kind === 'depotTable')) {
            const allDepots = depotsOf(pop, f);
            addTable('depotTable', 'Summary',
              [{ key: 'date', label: 'Date' }, { key: 'depot', label: 'Depot' }, { key: 'depotName', label: 'Depot name' }, { key: 'routes', label: 'Routes' }, { key: 'inspected', label: 'Inspected' }, { key: 'puspakom', label: 'In Puspakom' }, { key: 'workshop', label: 'In workshop' }, { key: 'parked', label: 'Parking in HQ' }, { key: 'missing', label: 'Not done' }, { key: 'rate', label: 'Completed %' }],
              [
                ...allDepots.map((d) => [period.label, d.depot, d.depotName, d.routes, d.inspected, d.puspakom, d.workshop, d.parked, d.missing, rateCell(d)]),
                ...(allDepots.length > 1 ? [[period.label, 'TOTAL', '', pop.totals.routes, pop.totals.inspected, pop.totals.puspakom, pop.totals.workshop, pop.totals.parked, pop.totals.missing, rateCell(pop.totals)]] : []),
              ]);
          }
          // One line per depot with only the route codes: BL (2)  BL01, BL04
          const lines: string[] = [];
          for (const g of groups) {
            if (shown >= limit) break;
            const codes = g.missing.slice(0, limit - shown).map((s) => esc(s.route));
            shown += codes.length;
            lines.push(`<tr><td valign="top" style="padding:6px 12px 6px 0;border-bottom:1px solid #f1f5f9;font-size:${base}px;font-weight:bold;white-space:nowrap;${FAMILY}">${esc(g.depot.depot)} <span style="font-weight:normal;color:#9f1239">(${g.missing.length})</span></td><td style="padding:6px 0;border-bottom:1px solid #f1f5f9;font-size:${base}px;line-height:1.6;${FAMILY}">${codes.join(', ')}</td></tr>`);
          }
          parts.push(row(`${heading('Routes not inspected')}<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%">${lines.join('')}</table>`, '0 0 8px'));
        } else if (p.groupByDepot) {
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
        if (p.okLine) parts.push(okLine(pop, f));
        addTable('missingDrivers', 'Not done', excelCols,
          flat.map(({ depot, s }) => [dfmt(period.label), depot, s.route, s.vehicle, s.lastDriver, lastInspectionText(s.lastInspection), s.missedInRow]));
        break;
      }

      case 'depotRanking': {
        const period = periodFor(block);
        const pop = engine.population(period, setFor(block), f);
        dataSeen = dataSeen || pop.totals.routes > 0;
        const sorted = depotsOf(pop, f, p.order === 'best' ? 'best' : 'worst').slice(0, p.top);
        if (sorted.length === 0) break;
        const head = ['#', 'Depot', 'Completed', '', 'Not done', 'Routes'].map((l) => `<th ${look(block).th}>${esc(l)}</th>`).join('');
        const lk = look(block);
        const body = sorted.map((d, i) =>
          `<tr><td ${lk.td}>${i + 1}</td><td ${lk.td}><b>${esc(d.depot)}</b></td><td ${lk.td}>${chip(`${d.rate}%`, tone(d.rate))}</td><td ${lk.td} width="35%">${bar([[d.rate, tone(d.rate).bar]])}</td><td ${lk.td}>${d.missing}</td><td ${lk.td}>${d.routes}</td></tr>`).join('');
        parts.push(row(`${heading(p.order === 'best' ? 'Best depots' : 'Depots that need attention first')}<table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%"><tr>${head}</tr>${body}</table>`));
        addTable('depotRanking', 'Ranking', [{ key: 'rank', label: '#' }, { key: 'depot', label: 'Depot' }, { key: 'rate', label: 'Completed %' }, { key: 'missing', label: 'Not done' }, { key: 'routes', label: 'Routes' }],
          sorted.map((d, i) => [i + 1, d.depot, d.rate, d.missing, d.routes]));
        break;
      }

      case 'repeatMisses': {
        const period = periodFor(block);
        const set = setFor(block);
        const pop = engine.population(period, set, f);
        dataSeen = dataSeen || pop.totals.routes > 0;
        const min = Math.max(p.minMissed, f?.minMissedDays || 0);
        const list = pop.routes.filter((d) => d.missedDays >= min).sort((a, b) => b.missedDays - a.missedDays || a.route.localeCompare(b.route));
        const title = `Missed ${min} or more working days (${dfmt(period.label)})`;
        if (list.length === 0) {
          if (!block.hideWhenEmpty) parts.push(row(`${heading(title)}${muted(period.dates.length < min ? `This period has only ${period.dates.length} working day(s).` : 'Nobody. ✓')}`));
          break;
        }
        findings = true;
        const cols = visible(MISSING_COLUMNS, p.columns, policy);
        const depotsText = (d: (typeof list)[number]) => d.depots.filter((c) => hasDepot(set, c)).join(', ');
        const cellOf = (d: (typeof list)[number], key: string) =>
          ({ route: `<b>${esc(d.route)}</b>`, depot: esc(depotsText(d)), vehicle: esc(d.vehicle), lastDriver: esc(d.lastDriver), lastInspection: esc(lastInspectionText(d.lastInspection)), missedDays: String(d.missedDays) } as Record<string, string>)[key];
        const limit = Math.min(p.maxRows, policy.maxRowsPerTable);
        parts.push(row(`${heading(`${title} — ${list.length}`)}${table(block, cols.map((c) => ({ label: labelOf(block, c) })), list.slice(0, limit).map((d) => cols.map((c) => cellOf(d, c.key))))}`));
        if (list.length > limit) parts.push(row(muted(`…and ${list.length - limit} more. The attached file has the full list.`)));
        addTable('repeatMisses', 'Repeat misses',
          [{ key: 'route', label: 'Route' }, { key: 'depot', label: 'Depot' }, { key: 'vehicle', label: 'Truck' }, { key: 'missedDays', label: 'Days missed' }, { key: 'lastInspection', label: 'Last inspection' }, { key: 'lastDriver', label: 'Last driver' }],
          list.map((d) => [d.route, depotsText(d), d.vehicle, d.missedDays, lastInspectionText(d.lastInspection), d.lastDriver]));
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
        addTable('trend', 'Trend', [{ key: 'date', label: 'Date' }, { key: 'rate', label: 'Completed %' }, { key: 'inspected', label: 'Inspected' }, { key: 'expected', label: 'Routes' }],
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

      case 'inspectionTiming': {
        const period = periodFor(block);
        const all = engine.inspectionTiming(period, setFor(block), f);
        const phases: string[] = Array.isArray(p.phases) && p.phases.length ? p.phases : [...OPERATION_PHASES];
        const rows = all.filter((r) => phases.includes(r.operation));
        const count = (ph: string) => all.filter((r) => r.operation === ph).length;
        const counts = p.counts !== false && all.length > 0
          ? `<p style="margin:0 0 8px;font-size:${small}px;color:#475569;${FAMILY}">${OPERATION_PHASES.map((ph) => `${esc(ph)}: <b>${count(ph)}</b>`).join(' &nbsp;•&nbsp; ')}</p>`
          : '';
        const title = phases.length === OPERATION_PHASES.length ? 'Inspection timing' : `Inspection timing: ${phases.map((ph) => ph.replace(' operation', '')).join(' / ')} operation`;
        if (rows.length === 0) {
          if (!block.hideWhenEmpty) parts.push(row(`${heading(title)}${counts}${muted(all.length ? 'No inspection in this part of the day. ✓' : 'No inspection in this period.')}`));
          break;
        }
        dataSeen = true;
        const cols = visible(TIMING_COLUMNS, p.columns, policy);
        const limit = Math.min(p.maxRows, policy.maxRowsPerTable);
        const cellOf = (r: (typeof rows)[number], k: string) => ({ date: esc(ddmm(r.date)), time: esc(r.time), operation: esc(r.operation), depot: esc(r.depot), route: esc(r.route), vehicleNo: esc(r.vehicleNo), driver: esc(r.driver), result: esc(r.result) } as Record<string, string>)[k];
        parts.push(row(`${heading(`${title} (${rows.length})`)}${counts}${table(block, cols.map((c) => ({ label: labelOf(block, c) })), rows.slice(0, limit).map((r) => cols.map((c) => cellOf(r, c.key))))}`));
        if (rows.length > limit) parts.push(row(muted(`…and ${rows.length - limit} more. The attached file has the full list.`)));
        addTable('inspectionTiming', 'Inspection timing', TIMING_COLUMNS.map((c) => ({ key: c.key, label: c.label })), rows.map((r) => [ddmm(r.date), r.time, r.operation, r.depot, r.route, r.vehicleNo, r.driver, r.result]));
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

    // Where the block goes: only in the attached file, only in the email, or both (default)
    if (block.placement === 'file') {
      parts.length = pBefore;
      footers.length = fBefore;
    } else if (block.placement === 'email') {
      for (const t of tables.splice(tBefore)) sheetNames.delete(t.name);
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
