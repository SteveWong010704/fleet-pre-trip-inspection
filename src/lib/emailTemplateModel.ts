/**
 * Email report templates: the data model shared by the server (which renders and sends the
 * emails) and the admin screen (which edits them).
 *
 * A TEMPLATE only describes the layout: an ordered list of blocks plus a few style choices.
 * A SCHEDULE (see emailReportService) picks a template and decides who gets it, how often,
 * for which depots / region and which dates. A block normally follows the schedule's filter;
 * it can override it.
 *
 * Templates never contain HTML. Every piece of text is escaped when the email is built, links
 * must be http(s), and the style choices come from short fixed lists, so a template can neither
 * inject markup nor load anything from outside.
 */

// ---------------------------------------------------------------- filters

export type ScopeMode = 'all' | 'depots' | 'regions';
export interface ScopeFilter {
  mode: ScopeMode;
  /** depot codes (mode = depots) */
  depots: string[];
  /** region ids (mode = regions): every depot of the region, also depots added later */
  regions: string[];
}

export type PeriodType = 'yesterday' | 'today' | 'lastWorkingDay' | 'last7' | 'last30' | 'monthToDate' | 'custom';
export interface PeriodFilter {
  type: PeriodType;
  /** custom only (YYYY-MM-DD); used by preview and "send now", not by schedules */
  from?: string;
  to?: string;
}

export const PERIOD_LABELS: Record<PeriodType, string> = {
  yesterday: 'Yesterday',
  today: 'Today (so far)',
  lastWorkingDay: 'Last working day',
  last7: 'Last 7 days',
  last30: 'Last 30 days',
  monthToDate: 'This month so far',
  custom: 'Chosen dates',
};
/** Periods a schedule can use (a fixed date range makes no sense for something that repeats) */
export const SCHEDULE_PERIODS: PeriodType[] = ['yesterday', 'lastWorkingDay', 'today', 'last7', 'last30', 'monthToDate'];

export const defaultScope = (): ScopeFilter => ({ mode: 'all', depots: [], regions: [] });
export const defaultPeriod = (): PeriodFilter => ({ type: 'yesterday' });

// ---------------------------------------------------------------- blocks

export type BlockType =
  | 'header'
  | 'kpi'
  | 'depotTable'
  | 'missingDrivers'
  | 'depotRanking'
  | 'groundedVehicles'
  | 'uninspectedVehicles'
  | 'repeatMisses'
  | 'trend'
  | 'text'
  | 'button'
  | 'divider'
  | 'footer';

export const BLOCK_TYPES: BlockType[] = [
  'header', 'kpi', 'depotTable', 'missingDrivers', 'depotRanking', 'groundedVehicles',
  'uninspectedVehicles', 'repeatMisses', 'trend', 'text', 'button', 'divider', 'footer',
];

export interface EmailBlock {
  id: string;
  type: BlockType;
  props: Record<string, any>;
  /** Overrides the schedule's depots / region for this block only */
  scope?: ScopeFilter;
  /** Overrides the schedule's dates for this block only */
  period?: PeriodFilter;
  /** Leave the block out when it has nothing to show */
  hideWhenEmpty?: boolean;
}

export interface ColumnDef {
  key: string;
  label: string;
  /** Personal data: removed everywhere when the "no phone numbers" policy is on */
  personal?: boolean;
}

export const MISSING_COLUMNS: ColumnDef[] = [
  { key: 'name', label: 'Name' },
  { key: 'employeeId', label: 'Employee ID' },
  { key: 'depot', label: 'Depot' },
  { key: 'designation', label: 'Designation' },
  { key: 'phone', label: 'Phone', personal: true },
  { key: 'lastVehicle', label: 'Last vehicle' },
  { key: 'lastInspection', label: 'Last inspection' },
  { key: 'missedDays', label: 'Days missed' },
];
export const GROUNDED_COLUMNS: ColumnDef[] = [
  { key: 'date', label: 'Date' },
  { key: 'vehicleNo', label: 'Vehicle' },
  { key: 'depot', label: 'Depot' },
  { key: 'driver', label: 'Driver' },
  { key: 'defect', label: 'Defect' },
];
export const UNINSPECTED_COLUMNS: ColumnDef[] = [
  { key: 'vehicleNo', label: 'Vehicle' },
  { key: 'depot', label: 'Depot' },
  { key: 'route', label: 'Route' },
  { key: 'lastDriver', label: 'Last driver' },
  { key: 'lastInspection', label: 'Last inspection' },
];
export const DEPOT_TABLE_COLUMNS: ColumnDef[] = [
  { key: 'drivers', label: 'Drivers' },
  { key: 'inspected', label: 'Inspected' },
  { key: 'missing', label: 'Not done' },
  { key: 'rate', label: 'Completed' },
];
export const KPI_METRICS: ColumnDef[] = [
  { key: 'drivers', label: 'Drivers' },
  { key: 'inspected', label: 'Inspected' },
  { key: 'missing', label: 'Not done' },
  { key: 'rate', label: 'Completed' },
  { key: 'groundedVehicles', label: 'Failed inspections' },
  { key: 'uninspectedVehicles', label: 'Trucks not inspected' },
];

export interface BlockInfo {
  label: string;
  description: string;
  group: 'Text & layout' | 'Inspection data' | 'Vehicles';
  /** Takes the schedule's depot / region and dates */
  usesData: boolean;
}

export const BLOCK_CATALOG: Record<BlockType, BlockInfo> = {
  header: { label: 'Title', description: 'Big title and a smaller line under it', group: 'Text & layout', usesData: false },
  kpi: { label: 'Key numbers', description: 'Drivers, inspected, not done, completed % (one sentence or number cards)', group: 'Inspection data', usesData: true },
  depotTable: { label: 'Depot summary', description: 'One row per depot with the numbers', group: 'Inspection data', usesData: true },
  missingDrivers: { label: 'Who did not inspect', description: 'The drivers who did not do an inspection (columns of your choice)', group: 'Inspection data', usesData: true },
  depotRanking: { label: 'Depot ranking', description: 'Depots ordered by how many inspected', group: 'Inspection data', usesData: true },
  repeatMisses: { label: 'Repeat misses', description: 'Drivers who missed several working days in the period', group: 'Inspection data', usesData: true },
  trend: { label: 'Trend', description: 'Completed % for each of the last working days, as bars', group: 'Inspection data', usesData: true },
  groundedVehicles: { label: 'Failed inspections', description: 'Trucks that failed an inspection (grounded) in the period', group: 'Vehicles', usesData: true },
  uninspectedVehicles: { label: 'Trucks not inspected', description: 'Trucks nobody inspected in the period', group: 'Vehicles', usesData: true },
  text: { label: 'Text', description: 'A note or message (variables like {date} work)', group: 'Text & layout', usesData: false },
  button: { label: 'Button', description: 'A button that opens a link, e.g. the system', group: 'Text & layout', usesData: false },
  divider: { label: 'Divider', description: 'A thin line', group: 'Text & layout', usesData: false },
  footer: { label: 'Footer', description: 'Small grey text at the bottom', group: 'Text & layout', usesData: false },
};

// ---------------------------------------------------------------- variables

export const EMAIL_VARIABLES: { key: string; label: string; example: string }[] = [
  { key: 'date', label: 'The day(s) the report is about', example: '30/11/2026' },
  { key: 'weekday', label: 'Weekday of that day (one day only)', example: 'Monday' },
  { key: 'today', label: 'The day the email is sent', example: '01/12/2026' },
  { key: 'depots', label: 'Depots in the report', example: 'BL, KL' },
  { key: 'regions', label: 'Regions in the report', example: 'CENTRAL' },
  { key: 'missing', label: 'Number of drivers who did not inspect', example: '6' },
  { key: 'total', label: 'Number of drivers', example: '40' },
  { key: 'rate', label: 'Completed %', example: '85%' },
  { key: 'recipient', label: 'Name of the person receiving it', example: 'Siti' },
];
const VARIABLE_KEYS = new Set(EMAIL_VARIABLES.map((v) => v.key));

/** Replaces {date}, {missing} ... Unknown {words} are left as they are. */
export function fillVariables(text: string, values: Record<string, string>): string {
  return String(text ?? '').replace(/\{([a-z]+)\}/g, (all, key) => (VARIABLE_KEYS.has(key) && key in values ? values[key] : all));
}

// ---------------------------------------------------------------- template

export const ACCENTS = ['#2563eb', '#059669', '#be123c', '#334155', '#b45309', '#6d28d9', '#0f766e'] as const;
export const FONT_SIZES = ['small', 'normal', 'large'] as const;
export const WIDTHS = [560, 600, 700] as const;

export interface EmailStyle {
  accent: string;
  fontSize: (typeof FONT_SIZES)[number];
  width: (typeof WIDTHS)[number];
  /** Small line above the title, e.g. the company name */
  brand: string;
}

export interface TemplateSuggestion {
  period: PeriodType;
  frequency: 'daily' | 'weekly' | 'monthly';
  weekday: number;
  time: string;
  subject: string;
}

export interface EmailTemplate {
  id: string;
  name: string;
  description: string;
  builtIn: boolean;
  style: EmailStyle;
  blocks: EmailBlock[];
  /** Used by "Add a report from this template" */
  suggested: TemplateSuggestion;
  updatedAt?: string;
}

export const LIMITS = { blocks: 30, templates: 40, columns: 10, rows: 500, text: 2000 };

export const defaultStyle = (): EmailStyle => ({ accent: '#2563eb', fontSize: 'normal', width: 600, brand: '' });
export const defaultSuggestion = (): TemplateSuggestion => ({
  period: 'yesterday', frequency: 'daily', weekday: 1, time: '07:00', subject: '[Inspection report] {date} — {depots}',
});

let blockCounter = 0;
export const newBlockId = () => `b${Date.now().toString(36)}${(blockCounter++).toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;

/** A new block of this type with sensible starting values */
export function newBlock(type: BlockType): EmailBlock {
  const props: Record<string, any> = {};
  switch (type) {
    case 'header': props.title = 'Inspection report — {date}'; props.subtitle = ''; break;
    case 'kpi': props.display = 'cards'; props.metrics = ['drivers', 'inspected', 'missing', 'rate']; break;
    case 'depotTable': props.columns = ['drivers', 'inspected', 'missing', 'rate']; props.showTotal = true; break;
    case 'missingDrivers':
      props.columns = ['name', 'employeeId', 'designation', 'phone', 'lastVehicle', 'lastInspection'];
      props.groupByDepot = true; props.maxRows = 100; break;
    case 'depotRanking': props.order = 'worst'; props.top = 10; break;
    case 'repeatMisses': props.minMissed = 3; props.columns = ['name', 'depot', 'designation', 'missedDays', 'lastInspection']; props.maxRows = 50; break;
    case 'trend': props.days = 7; break;
    case 'groundedVehicles': props.columns = ['date', 'vehicleNo', 'depot', 'driver', 'defect']; props.maxRows = 50; break;
    case 'uninspectedVehicles': props.columns = ['vehicleNo', 'depot', 'route', 'lastDriver', 'lastInspection']; props.maxRows = 50; break;
    case 'text': props.text = 'Write your message here.'; break;
    case 'button': props.label = 'Open the system'; props.url = '/'; break;
    case 'divider': break;
    case 'footer': props.text = 'Sent automatically by the Fleet Pre-Trip Inspection System.'; break;
  }
  const block: EmailBlock = { id: newBlockId(), type, props };
  return block;
}

// ---------------------------------------------------------------- built-in templates

const FOOTER = 'Sent automatically by the Fleet Pre-Trip Inspection System. Only working days are reported: Sundays and public holidays are not.';
const mk = (type: BlockType, id: string, patch: Record<string, any> = {}, extra: Partial<EmailBlock> = {}): EmailBlock => {
  const b = newBlock(type);
  return { ...b, id, props: { ...b.props, ...patch }, ...extra };
};

export const BUILT_IN_TEMPLATE_IDS = [
  'tpl_daily_missing', 'tpl_manager_summary', 'tpl_weekly_compliance', 'tpl_vehicle_defects', 'tpl_repeat_misses', 'tpl_blank',
] as const;

export function builtInTemplates(): EmailTemplate[] {
  return [
    {
      id: 'tpl_daily_missing',
      name: 'Daily missing inspection',
      description: 'Who did not do the inspection, depot by depot, with names and phone numbers. This is the report that is sent now.',
      builtIn: true,
      style: defaultStyle(),
      suggested: { period: 'yesterday', frequency: 'daily', weekday: 1, time: '07:00', subject: '[Missing Inspection] {date} — {depots}: {missing} not done' },
      blocks: [
        mk('header', 'h1', { title: 'Missing pre-trip inspection — {date} ({weekday})', subtitle: '' }),
        mk('kpi', 'k1', { display: 'sentence', metrics: [] }),
        mk('depotTable', 'd1', {}),
        mk('missingDrivers', 'm1', { columns: ['name', 'employeeId', 'designation', 'phone', 'lastVehicle', 'lastInspection'], groupByDepot: true, maxRows: 100 }),
        mk('footer', 'f1', { text: FOOTER }),
      ],
    },
    {
      id: 'tpl_manager_summary',
      name: 'Daily manager summary',
      description: 'Only the numbers: key figures and the depot ranking. No names and no phone numbers.',
      builtIn: true,
      style: { ...defaultStyle(), accent: '#334155' },
      suggested: { period: 'yesterday', frequency: 'daily', weekday: 1, time: '07:30', subject: '[Inspection summary] {date}: {rate} completed' },
      blocks: [
        mk('header', 'h1', { title: 'Inspection summary — {date}', subtitle: '{depots}' }),
        mk('kpi', 'k1', { display: 'cards', metrics: ['drivers', 'inspected', 'missing', 'rate'] }),
        mk('depotRanking', 'r1', { order: 'worst', top: 15 }),
        mk('footer', 'f1', { text: FOOTER }),
      ],
    },
    {
      id: 'tpl_weekly_compliance',
      name: 'Weekly compliance',
      description: 'The last 7 days: key figures, trend, depot ranking and the drivers who keep missing.',
      builtIn: true,
      style: { ...defaultStyle(), accent: '#0f766e' },
      suggested: { period: 'last7', frequency: 'weekly', weekday: 1, time: '08:00', subject: '[Weekly compliance] {date}: {rate} completed' },
      blocks: [
        mk('header', 'h1', { title: 'Weekly inspection compliance', subtitle: '{date} • {depots}' }),
        mk('kpi', 'k1', { display: 'cards', metrics: ['drivers', 'missing', 'rate'] }),
        mk('trend', 't1', { days: 7 }),
        mk('depotRanking', 'r1', { order: 'worst', top: 15 }),
        mk('repeatMisses', 'x1', { minMissed: 3, maxRows: 50 }, { hideWhenEmpty: true }),
        mk('footer', 'f1', { text: FOOTER }),
      ],
    },
    {
      id: 'tpl_vehicle_defects',
      name: 'Vehicle defects & trucks not inspected',
      description: 'Trucks that failed an inspection and trucks nobody inspected.',
      builtIn: true,
      style: { ...defaultStyle(), accent: '#be123c' },
      suggested: { period: 'yesterday', frequency: 'daily', weekday: 1, time: '07:30', subject: '[Vehicles] {date}: failed inspections and trucks not inspected' },
      blocks: [
        mk('header', 'h1', { title: 'Vehicle report — {date}', subtitle: '{depots}' }),
        mk('kpi', 'k1', { display: 'cards', metrics: ['groundedVehicles', 'uninspectedVehicles'] }),
        mk('groundedVehicles', 'g1', {}, { hideWhenEmpty: true }),
        mk('uninspectedVehicles', 'u1', {}, { hideWhenEmpty: true }),
        mk('footer', 'f1', { text: FOOTER }),
      ],
    },
    {
      id: 'tpl_repeat_misses',
      name: 'Repeat misses',
      description: 'Drivers who missed 3 or more working days in the last 7 days, by depot.',
      builtIn: true,
      style: { ...defaultStyle(), accent: '#b45309' },
      suggested: { period: 'last7', frequency: 'weekly', weekday: 1, time: '08:00', subject: '[Repeat misses] {date}: {missing} drivers' },
      blocks: [
        mk('header', 'h1', { title: 'Drivers who keep missing the inspection', subtitle: '{date}' }),
        mk('repeatMisses', 'x1', { minMissed: 3, columns: ['name', 'depot', 'employeeId', 'designation', 'phone', 'missedDays', 'lastInspection'], maxRows: 100 }),
        mk('footer', 'f1', { text: FOOTER }),
      ],
    },
    {
      id: 'tpl_blank',
      name: 'Blank',
      description: 'Start from nothing and drag in the blocks you want.',
      builtIn: true,
      style: defaultStyle(),
      suggested: defaultSuggestion(),
      blocks: [mk('header', 'h1', { title: 'Inspection report — {date}', subtitle: '' }), mk('footer', 'f1', { text: FOOTER })],
    },
  ];
}

export const BUILT_IN_TEMPLATES: EmailTemplate[] = builtInTemplates();
export const DEFAULT_TEMPLATE_ID = 'tpl_daily_missing';

// ---------------------------------------------------------------- cleaning (never throws)

const str = (v: unknown, max: number) => String(v ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max);
const rawStr = (v: unknown, max: number) => String(v ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').slice(0, max);
const intIn = (v: unknown, min: number, max: number, dflt: number) => {
  const n = Math.trunc(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : dflt;
};
const codeList = (v: unknown, max = 200) =>
  Array.from(new Set((Array.isArray(v) ? v : []).map((c) => str(c, 40).toUpperCase().replace(/[^A-Z0-9 _-]/g, '')).filter(Boolean))).slice(0, max);
const pick = <T extends string>(v: unknown, allowed: readonly T[], dflt: T): T => (allowed.includes(v as T) ? (v as T) : dflt);
const cols = (v: unknown, defs: ColumnDef[], dflt: string[]) => {
  const ok = new Set(defs.map((d) => d.key));
  const list = Array.from(new Set((Array.isArray(v) ? v : []).map(String).filter((c) => ok.has(c)))).slice(0, LIMITS.columns);
  return list.length ? list : dflt;
};

export function normalizeScope(input: any): ScopeFilter {
  const mode: ScopeMode = input?.mode === 'depots' || input?.mode === 'regions' ? input.mode : 'all';
  const depots = codeList(input?.depots);
  const regions = codeList(input?.regions, 50);
  // A depot / region choice with nothing chosen would silently mean "everything": keep it explicit
  if ((mode === 'depots' && depots.length === 0) || (mode === 'regions' && regions.length === 0)) return defaultScope();
  return { mode, depots: mode === 'depots' ? depots : [], regions: mode === 'regions' ? regions : [] };
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export function normalizePeriod(input: any, allowCustom = false): PeriodFilter {
  const types = Object.keys(PERIOD_LABELS) as PeriodType[];
  const type = pick(input?.type, types, 'yesterday');
  if (type === 'custom') {
    const from = str(input?.from, 10);
    const to = str(input?.to, 10) || from;
    if (allowCustom && DATE_RE.test(from) && DATE_RE.test(to) && from <= to) return { type, from, to };
    return defaultPeriod();
  }
  return { type };
}

/** Only http(s) links, or a path on this system (starting with /). Anything else becomes ''. */
export function safeUrl(value: unknown): string {
  const raw = str(value, 500);
  if (!raw) return '';
  if (raw.startsWith('/') && !raw.startsWith('//')) return raw;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    u.username = '';
    u.password = '';
    return u.toString();
  } catch {
    return '';
  }
}

function normalizeBlock(input: any): EmailBlock | null {
  const type = pick(input?.type, BLOCK_TYPES, 'text');
  if (!BLOCK_TYPES.includes(input?.type)) return null;
  const p = input?.props && typeof input.props === 'object' ? input.props : {};
  const base = newBlock(type).props;
  const props: Record<string, any> = {};
  switch (type) {
    case 'header': props.title = rawStr(p.title, 200); props.subtitle = rawStr(p.subtitle, 300); break;
    case 'kpi':
      props.display = pick(p.display, ['sentence', 'cards'] as const, 'cards');
      props.metrics = props.display === 'cards' ? cols(p.metrics, KPI_METRICS, base.metrics) : [];
      break;
    case 'depotTable': props.columns = cols(p.columns, DEPOT_TABLE_COLUMNS, base.columns); props.showTotal = p.showTotal !== false; break;
    case 'missingDrivers':
      props.columns = cols(p.columns, MISSING_COLUMNS, base.columns);
      props.groupByDepot = p.groupByDepot !== false;
      props.maxRows = intIn(p.maxRows, 1, LIMITS.rows, 100);
      break;
    case 'depotRanking': props.order = pick(p.order, ['worst', 'best'] as const, 'worst'); props.top = intIn(p.top, 1, 100, 10); break;
    case 'repeatMisses':
      props.minMissed = intIn(p.minMissed, 2, 31, 3);
      props.columns = cols(p.columns, MISSING_COLUMNS, base.columns);
      props.maxRows = intIn(p.maxRows, 1, LIMITS.rows, 50);
      break;
    case 'trend': props.days = intIn(p.days, 3, 14, 7); break;
    case 'groundedVehicles': props.columns = cols(p.columns, GROUNDED_COLUMNS, base.columns); props.maxRows = intIn(p.maxRows, 1, LIMITS.rows, 50); break;
    case 'uninspectedVehicles': props.columns = cols(p.columns, UNINSPECTED_COLUMNS, base.columns); props.maxRows = intIn(p.maxRows, 1, LIMITS.rows, 50); break;
    case 'text': props.text = rawStr(p.text, LIMITS.text); break;
    case 'button': props.label = str(p.label, 60) || 'Open'; props.url = safeUrl(p.url); break;
    case 'footer': props.text = rawStr(p.text, 500); break;
    case 'divider': break;
  }
  const block: EmailBlock = { id: /^[A-Za-z0-9_-]{1,40}$/.test(String(input?.id || '')) ? String(input.id) : newBlockId(), type, props };
  if (input?.scope) block.scope = normalizeScope(input.scope);
  if (input?.period) block.period = normalizePeriod(input.period);
  if (input?.hideWhenEmpty) block.hideWhenEmpty = true;
  return block;
}

export function normalizeTemplate(input: any, opts: { forceBuiltIn?: boolean } = {}): EmailTemplate {
  const style: EmailStyle = {
    accent: pick(input?.style?.accent, ACCENTS, ACCENTS[0]),
    fontSize: pick(input?.style?.fontSize, FONT_SIZES, 'normal'),
    width: (WIDTHS as readonly number[]).includes(Number(input?.style?.width)) ? (Number(input.style.width) as EmailStyle['width']) : 600,
    brand: str(input?.style?.brand, 80),
  };
  const sug = input?.suggested || {};
  const suggested: TemplateSuggestion = {
    period: pick(sug.period, SCHEDULE_PERIODS, 'yesterday'),
    frequency: pick(sug.frequency, ['daily', 'weekly', 'monthly'] as const, 'daily'),
    weekday: intIn(sug.weekday, 0, 6, 1),
    time: /^([01]\d|2[0-3]):[0-5]\d$/.test(String(sug.time)) ? String(sug.time) : '07:00',
    subject: str(sug.subject, 200) || defaultSuggestion().subject,
  };
  const ids = new Set<string>();
  const blocks: EmailBlock[] = [];
  for (const raw of (Array.isArray(input?.blocks) ? input.blocks : []).slice(0, LIMITS.blocks)) {
    const b = normalizeBlock(raw);
    if (!b) continue;
    while (ids.has(b.id)) b.id = newBlockId();
    ids.add(b.id);
    blocks.push(b);
  }
  return {
    id: /^[a-z0-9_]{2,60}$/.test(String(input?.id || '')) ? String(input.id) : `tpl_${Date.now().toString(36)}`,
    name: str(input?.name, 80) || 'Untitled template',
    description: str(input?.description, 300),
    builtIn: Boolean(opts.forceBuiltIn),
    style,
    blocks,
    suggested,
    ...(input?.updatedAt ? { updatedAt: String(input.updatedAt).slice(0, 40) } : {}),
  };
}

/** Problems that make a template unusable (the editor shows them; the server refuses to save) */
export function templateProblems(t: EmailTemplate): string[] {
  const out: string[] = [];
  if (!t.name.trim()) out.push('The template needs a name.');
  if (t.blocks.length === 0) out.push('Add at least one block.');
  t.blocks.forEach((b, i) => {
    const label = `${BLOCK_CATALOG[b.type].label} (block ${i + 1})`;
    if (b.type === 'header' && !String(b.props.title || '').trim()) out.push(`${label}: the title is empty.`);
    if (b.type === 'button' && !b.props.url) out.push(`${label}: the link must start with http://, https:// or /.`);
    if (b.type === 'text' && !String(b.props.text || '').trim()) out.push(`${label}: the text is empty.`);
  });
  return out;
}

// ---------------------------------------------------------------- schedules and settings

export type RecipientMode = 'toggle' | 'pick';
export type ScheduleFrequency = 'daily' | 'weekly' | 'monthly';
export type ReportAttachment = 'xlsx' | 'csv' | 'none';

/** One automatic email: which template, for which depots / dates, when, and to whom */
export interface EmailSchedule {
  id: string;
  name: string;
  enabled: boolean;
  templateId: string;
  scope: ScopeFilter;
  period: PeriodFilter;
  /** HH:MM, Malaysia time */
  time: string;
  frequency: ScheduleFrequency;
  /** weekly: 0 = Sunday ... 6 = Saturday */
  weekday: number;
  /** monthly: 1 - 28 */
  monthDay: number;
  attachment: ReportAttachment;
  /** {date} {depots} {missing} ... are replaced */
  subject: string;
  /** Send even when there is nothing to report ("All completed") */
  sendWhenNothingFound: boolean;
  /**
   * toggle: everybody who has "Email daily reports" turned on in User Management.
   * pick: only the staff ticked in recipientUsers.
   * Either way each person only gets the depots assigned to him.
   */
  recipientMode: RecipientMode;
  recipientUsers: string[];
}

export interface EmailPolicy {
  /** Phone numbers are left out of every email and attachment */
  hidePhoneNumbers: boolean;
  /** Most rows shown in one table in the email (the attachment has them all) */
  maxRowsPerTable: number;
}

export interface EmailReportSettings {
  schedules: EmailSchedule[];
  /** Days that count as working days (0 = Sunday ... 6 = Saturday) */
  workDays: number[];
  /** Days with no inspection expected (public holidays) */
  holidays: { date: string; name: string }[];
  policy: EmailPolicy;
}

export const DEFAULT_SUBJECT = '[Missing Inspection] {date} — {depots}: {missing} not done';
export const MAX_RECIPIENTS = 100;
