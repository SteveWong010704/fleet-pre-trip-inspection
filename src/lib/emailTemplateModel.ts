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

export type PeriodType = 'yesterday' | 'today' | 'lastWorkingDay' | 'last7' | 'last30' | 'monthToDate' | 'lastWeek' | 'lastMonth' | 'lastN' | 'custom';
export interface PeriodFilter {
  type: PeriodType;
  /** custom only (YYYY-MM-DD); used by preview and "send now", not by schedules */
  from?: string;
  to?: string;
  /** lastN only: the last N days up to yesterday (1 - 90) */
  days?: number;
}

export const PERIOD_LABELS: Record<PeriodType, string> = {
  yesterday: 'Yesterday',
  today: 'Today (so far)',
  lastWorkingDay: 'Last working day',
  last7: 'Last 7 days',
  last30: 'Last 30 days',
  monthToDate: 'This month so far',
  lastWeek: 'Last week (Mon – Sun)',
  lastMonth: 'Last month',
  lastN: 'Last N days',
  custom: 'Chosen dates',
};
/** Periods a schedule can use (a fixed date range makes no sense for something that repeats) */
export const SCHEDULE_PERIODS: PeriodType[] = ['yesterday', 'lastWorkingDay', 'today', 'last7', 'last30', 'monthToDate', 'lastWeek', 'lastMonth', 'lastN'];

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
  | 'inspectionTiming'
  | 'repeatMisses'
  | 'trend'
  | 'depotChart'
  | 'text'
  | 'button'
  | 'divider'
  | 'footer';

export const BLOCK_TYPES: BlockType[] = [
  'header', 'kpi', 'depotTable', 'missingDrivers', 'depotRanking', 'groundedVehicles',
  'uninspectedVehicles', 'inspectionTiming', 'repeatMisses', 'trend', 'depotChart', 'text', 'button', 'divider', 'footer',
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
  /** Tables only: 'file' = only in the attached Excel/CSV, 'email' = only in the email. Empty = both */
  placement?: BlockPlacement;
  /** Narrows the people / trucks / days this block counts (on top of depots and dates) */
  filters?: BlockFilters;
  /** How this block looks (spacing, background, alignment ...) */
  format?: BlockFormat;
}

export const PLACEMENTS = ['file', 'email'] as const;
export type BlockPlacement = (typeof PLACEMENTS)[number];

export const SORTS = ['default', 'worst', 'best', 'name'] as const;
export interface BlockFilters {
  /** No longer used (reports count routes, not drivers); kept so old templates still load */
  designations?: string[];
  /** Trucks: only these truck categories. Empty = all */
  truckCategories?: string[];
  /** Trucks: only these route codes. Empty = all */
  routes?: string[];
  /** Only these days of the week count (0 = Sunday ... 6). Empty = all working days */
  weekdays?: number[];
  /** Depot lists: only depots whose completed % is at or below this (0 = off) */
  maxRate?: number;
  /** Depot lists: only depots whose completed % is at or above this (0 = off) */
  minRate?: number;
  /** Failed inspections: only defects that contain this word */
  defectText?: string;
  /** Route lists: at least this many working days missed (0 = off) */
  minMissedDays?: number;
  sort?: (typeof SORTS)[number];
}

export const ALIGNS = ['left', 'center', 'right'] as const;
export const PADDINGS = ['none', 'small', 'normal', 'large'] as const;
export interface BlockFormat {
  align?: (typeof ALIGNS)[number];
  bold?: boolean;
  italic?: boolean;
  /** Text colour, from COLORS */
  color?: string;
  /** Background colour, from BG_COLORS */
  bg?: string;
  padding?: (typeof PADDINGS)[number];
  rounded?: boolean;
  /** Table look for this block only; empty = the template's */
  tableStyle?: (typeof TABLE_STYLES)[number];
  /** Rename columns: key -> label */
  labels?: Record<string, string>;
}

export interface ColumnDef {
  key: string;
  label: string;
  /** Personal data: removed everywhere when the "no phone numbers" policy is on */
  personal?: boolean;
}

/** Routes not inspected. Reports count routes, not drivers: who drove does not matter. */
export const MISSING_COLUMNS: ColumnDef[] = [
  { key: 'route', label: 'Route' },
  { key: 'depot', label: 'Depot' },
  { key: 'vehicle', label: 'Truck' },
  { key: 'lastDriver', label: 'Last driver' },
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
export const TIMING_COLUMNS: ColumnDef[] = [
  { key: 'date', label: 'Date' },
  { key: 'time', label: 'Time' },
  { key: 'operation', label: 'Operation' },
  { key: 'depot', label: 'Depot' },
  { key: 'route', label: 'Route' },
  { key: 'vehicleNo', label: 'Vehicle' },
  { key: 'driver', label: 'Driver' },
  { key: 'result', label: 'Result' },
];
/** Before / During / After operation (times set in Manage Route, Depo, Region) */
export const OPERATION_PHASES = ['Before operation', 'During operation', 'After operation'] as const;
export const DEPOT_TABLE_COLUMNS: ColumnDef[] = [
  { key: 'routes', label: 'Routes' },
  { key: 'inspected', label: 'Inspected' },
  { key: 'puspakom', label: 'In Puspakom' },
  { key: 'workshop', label: 'In workshop' },
  { key: 'parked', label: 'Parking in HQ' },
  { key: 'missing', label: 'Not done' },
  { key: 'rate', label: 'Completed' },
];
export const KPI_METRICS: ColumnDef[] = [
  { key: 'routes', label: 'Routes' },
  { key: 'inspected', label: 'Inspected' },
  { key: 'puspakom', label: 'In Puspakom' },
  { key: 'workshop', label: 'In workshop' },
  { key: 'parked', label: 'Parking in HQ' },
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
  /** Also becomes a sheet in the attached Excel / CSV */
  hasSheet?: boolean;
}

export const BLOCK_CATALOG: Record<BlockType, BlockInfo> = {
  header: { label: 'Title', description: 'Big title and a smaller line under it', group: 'Text & layout', usesData: false },
  kpi: { label: 'Key numbers', description: 'Routes, inspected, in Puspakom, in workshop, parking in HQ, not done, completed % (one sentence or number cards)', group: 'Inspection data', usesData: true },
  depotTable: { label: 'Depot summary', description: 'One row per depot with the numbers', group: 'Inspection data', usesData: true, hasSheet: true },
  missingDrivers: { label: 'Routes not inspected', description: 'The route codes with no inspection (columns of your choice)', group: 'Inspection data', usesData: true, hasSheet: true },
  depotRanking: { label: 'Depot ranking', description: 'Depots ordered by how many inspected', group: 'Inspection data', usesData: true, hasSheet: true },
  repeatMisses: { label: 'Repeat misses', description: 'Routes missed on several working days in the period', group: 'Inspection data', usesData: true, hasSheet: true },
  trend: { label: 'Trend', description: 'Completed % for each of the last working days, as bars', group: 'Inspection data', usesData: true, hasSheet: true },
  depotChart: { label: 'Depot chart', description: 'A bar for every depot: completed %, or done vs not done', group: 'Inspection data', usesData: true, hasSheet: true },
  groundedVehicles: { label: 'Failed inspections', description: 'Trucks that failed an inspection (grounded) in the period', group: 'Vehicles', usesData: true, hasSheet: true },
  uninspectedVehicles: { label: 'Trucks not inspected', description: 'Trucks nobody inspected in the period', group: 'Vehicles', usesData: true, hasSheet: true },
  inspectionTiming: { label: 'Inspection timing', description: 'Each inspection with its time: Before / During / After operation, with a count of each', group: 'Inspection data', usesData: true, hasSheet: true },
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
  { key: 'missing', label: 'Number of routes not inspected', example: '6' },
  { key: 'total', label: 'Number of routes', example: '40' },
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
export const FONT_FAMILIES = ['sans', 'serif', 'mono'] as const;
export const FONT_STACKS: Record<(typeof FONT_FAMILIES)[number], string> = {
  sans: "'Segoe UI',Arial,Helvetica,sans-serif",
  serif: "Georgia,'Times New Roman',serif",
  mono: "'Courier New',Courier,monospace",
};
export const TABLE_STYLES = ['grid', 'striped', 'compact', 'plain'] as const;
export const DATE_FORMATS = ['dmy', 'dMonY', 'ymd'] as const;
export const DATE_FORMAT_LABELS: Record<(typeof DATE_FORMATS)[number], string> = { dmy: '30/11/2026', dMonY: '30 Nov 2026', ymd: '2026-11-30' };
export const HEADER_STYLES = ['plain', 'accent', 'dark'] as const;
export const COLORS = ['#0f172a', '#475569', '#2563eb', '#059669', '#be123c', '#b45309', '#6d28d9'] as const;
export const BG_COLORS = ['#ffffff', '#f8fafc', '#eff6ff', '#ecfdf5', '#fff1f2', '#fffbeb', '#f5f3ff'] as const;

export interface EmailStyle {
  accent: string;
  fontSize: (typeof FONT_SIZES)[number];
  width: (typeof WIDTHS)[number];
  /** Small line above the title, e.g. the company name */
  brand: string;
  fontFamily: (typeof FONT_FAMILIES)[number];
  tableStyle: (typeof TABLE_STYLES)[number];
  /** How dates are written in the email */
  dateFormat: (typeof DATE_FORMATS)[number];
  /** The title block: plain, coloured band or dark band */
  headerStyle: (typeof HEADER_STYLES)[number];
  /** Completed % at or above this is green, at or above `warn` is amber, below is red */
  good: number;
  warn: number;
  /** Rounded corners on cards, bars and buttons */
  rounded: boolean;
}

/** One-click colour / look sets */
export const THEMES: { id: string; label: string; style: Partial<EmailStyle> }[] = [
  { id: 'classic', label: 'Classic blue', style: { accent: '#2563eb', fontFamily: 'sans', tableStyle: 'grid', headerStyle: 'plain', rounded: false } },
  { id: 'modern', label: 'Modern', style: { accent: '#0f766e', fontFamily: 'sans', tableStyle: 'striped', headerStyle: 'accent', rounded: true } },
  { id: 'executive', label: 'Executive dark', style: { accent: '#334155', fontFamily: 'sans', tableStyle: 'plain', headerStyle: 'dark', rounded: true } },
  { id: 'formal', label: 'Formal', style: { accent: '#6d28d9', fontFamily: 'serif', tableStyle: 'grid', headerStyle: 'plain', rounded: false } },
  { id: 'compact', label: 'Compact', style: { accent: '#b45309', fontFamily: 'sans', tableStyle: 'compact', headerStyle: 'plain', rounded: false } },
];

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

export const defaultStyle = (): EmailStyle => ({
  accent: '#2563eb', fontSize: 'normal', width: 600, brand: '', fontFamily: 'sans', tableStyle: 'grid', dateFormat: 'dmy', headerStyle: 'plain', good: 95, warn: 80, rounded: false,
});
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
    case 'kpi': props.display = 'cards'; props.metrics = ['routes', 'inspected', 'puspakom', 'workshop', 'parked', 'missing', 'rate']; props.offRoad = true; props.parked = true; props.compare = false; props.progress = true; break;
    case 'depotTable': props.columns = ['routes', 'inspected', 'puspakom', 'workshop', 'parked', 'missing', 'rate']; props.offRoad = true; props.parked = true; props.showTotal = true; props.colorRate = true; props.onlyProblems = false; props.okLine = false; break;
    case 'missingDrivers':
      props.columns = ['route'];
      props.groupByDepot = true; props.maxRows = 100; props.layout = 'inline'; props.okLine = true; break;
    case 'depotRanking': props.order = 'worst'; props.top = 10; break;
    case 'repeatMisses': props.minMissed = 3; props.columns = ['route', 'depot', 'missedDays', 'lastInspection']; props.maxRows = 50; break;
    case 'trend': props.days = 7; props.view = 'bars'; break;
    case 'depotChart': props.view = 'rate'; props.top = 20; props.onlyProblems = false; props.okLine = false; break;
    case 'groundedVehicles': props.columns = ['date', 'vehicleNo', 'depot', 'driver', 'defect']; props.maxRows = 50; break;
    case 'uninspectedVehicles': props.columns = ['vehicleNo', 'depot', 'route', 'lastDriver', 'lastInspection']; props.maxRows = 50; break;
    case 'inspectionTiming': props.columns = ['date', 'time', 'operation', 'depot', 'route', 'vehicleNo', 'driver']; props.phases = [...OPERATION_PHASES]; props.maxRows = 50; props.counts = true; break;
    case 'text': props.text = 'Write your message here.'; break;
    case 'button': props.label = 'Open the system'; props.url = '/'; break;
    case 'divider': break;
    case 'footer': props.text = 'Sent automatically by the Fleet Pre-Trip Inspection System.'; break;
  }
  const block: EmailBlock = { id: newBlockId(), type, props };
  return block;
}

// ---------------------------------------------------------------- built-in templates

const FOOTER = 'Sent automatically by the Fleet Pre-Trip Inspection System. Only working days are reported; public holidays and each branch\'s / feeder\'s off days are not counted.';
const mk = (type: BlockType, id: string, patch: Record<string, any> = {}, extra: Partial<EmailBlock> = {}): EmailBlock => {
  const b = newBlock(type);
  return { ...b, id, props: { ...b.props, ...patch }, ...extra };
};

export const BUILT_IN_TEMPLATE_IDS = [
  'tpl_daily_missing', 'tpl_manager_summary', 'tpl_weekly_compliance', 'tpl_vehicle_defects', 'tpl_blank',
] as const;

/**
 * Built-in templates that were merged into another one. A report (schedule) that still points at
 * one of these uses the template it was merged into.
 */
export const RETIRED_TEMPLATE_IDS: Record<string, string> = { tpl_repeat_misses: 'tpl_weekly_compliance' };

/**
 * The built-in templates follow "bottom line first, only what needs action": one sentence or
 * three numbers at the top, then only the depots / routes with a problem, the depots that are
 * fine in one grey line, at most one chart, and every detail in the attached file.
 */
const CALM = (): EmailStyle => ({ ...defaultStyle(), accent: '#334155', tableStyle: 'plain' });

export function builtInTemplates(): EmailTemplate[] {
  return [
    {
      id: 'tpl_daily_missing',
      // the name is also the attachment's file name, which people already receive: unchanged
      name: 'Daily missing inspection',
      description: 'For depot staff. One line with the result, then the route codes not inspected, depot by depot. Depots that are all done share one line.',
      builtIn: true,
      style: CALM(),
      suggested: { period: 'yesterday', frequency: 'daily', weekday: 1, time: '07:00', subject: '[Missing Inspection] {date} — {depots}: {missing} not done' },
      blocks: [
        mk('header', 'h1', { title: 'Pre-trip inspection — {date} ({weekday})', subtitle: '' }),
        mk('kpi', 'k1', { display: 'sentence', metrics: [] }),
        mk('missingDrivers', 'm1', { columns: ['route'], groupByDepot: true, maxRows: 200, layout: 'inline', okLine: true }),
        mk('footer', 'f1', { text: FOOTER }),
      ],
    },
    {
      id: 'tpl_manager_summary',
      name: 'Daily summary for management',
      description: 'For management. Inspected, missed and completion compared with the working day before, then only the depots that need follow-up.',
      builtIn: true,
      style: CALM(),
      suggested: { period: 'yesterday', frequency: 'daily', weekday: 1, time: '07:30', subject: '[Inspection summary] {date}: {rate} completed, {missing} routes not done' },
      blocks: [
        mk('header', 'h1', { title: 'Pre-trip inspection summary — {date}', subtitle: '{depots}' }),
        mk('kpi', 'k1', { display: 'cards', metrics: ['inspected', 'puspakom', 'workshop', 'parked', 'missing', 'rate', 'groundedVehicles'], compare: true }),
        mk('depotChart', 'c1', { view: 'rate', top: 5, onlyProblems: true, okLine: true }, { filters: { sort: 'worst' } }),
        mk('footer', 'f1', { text: FOOTER }),
      ],
    },
    {
      id: 'tpl_weekly_compliance',
      name: 'Weekly summary for management',
      description: 'For management. Three numbers compared with the week before, the day-by-day trend (the only chart), the depots that need follow-up and the routes that keep missing.',
      builtIn: true,
      style: CALM(),
      suggested: { period: 'last7', frequency: 'weekly', weekday: 1, time: '08:00', subject: '[Weekly inspection] {date}: {rate} completed' },
      blocks: [
        mk('header', 'h1', { title: 'Pre-trip inspection — weekly summary', subtitle: '{date} • {depots}' }),
        mk('kpi', 'k1', { display: 'cards', metrics: ['rate', 'missing', 'groundedVehicles'], compare: true }),
        mk('trend', 't1', { days: 7, view: 'columns' }),
        mk('depotChart', 'c1', { view: 'rate', top: 5, onlyProblems: true, okLine: true }, { filters: { sort: 'worst' } }),
        mk('repeatMisses', 'x1', { minMissed: 3, columns: ['route', 'depot', 'missedDays'], maxRows: 10 }, { hideWhenEmpty: true }),
        mk('footer', 'f1', { text: FOOTER }),
      ],
    },
    {
      id: 'tpl_vehicle_defects',
      name: 'Failed inspections (vehicle defects)',
      description: 'For workshop / fleet. Only the trucks that failed an inspection, with the defect.',
      builtIn: true,
      style: CALM(),
      suggested: { period: 'yesterday', frequency: 'daily', weekday: 1, time: '07:30', subject: '[Vehicle defects] {date}' },
      blocks: [
        mk('header', 'h1', { title: 'Failed pre-trip inspections — {date}', subtitle: '{depots}' }),
        mk('groundedVehicles', 'g1', { columns: ['vehicleNo', 'depot', 'defect', 'date'] }),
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
/**
 * Column / metric keys from before reports counted routes. Saved templates still use them:
 * they become the route equivalent, and driver-only columns (ID, designation, phone) drop out.
 */
export const LEGACY_COLUMN_KEYS: Record<string, string> = { drivers: 'routes', name: 'route', lastVehicle: 'vehicle' };
const cols = (v: unknown, defs: ColumnDef[], dflt: string[]) => {
  const ok = new Set(defs.map((d) => d.key));
  const list = Array.from(new Set((Array.isArray(v) ? v : []).map((c) => LEGACY_COLUMN_KEYS[String(c)] || String(c)).filter((c) => ok.has(c)))).slice(0, LIMITS.columns);
  return list.length ? list : dflt;
};

/**
 * Templates saved before "In Puspakom" / "In workshop" existed get the two columns once, between
 * Inspected and Not done. `offRoad` marks that it was done, so a user can remove them again.
 * "Parking in HQ" came later and has its own mark: it goes after In workshop, or nowhere when the
 * user had already taken that column out.
 */
const withOffRoad = (list: string[], offRoadDone: unknown, parkedDone: unknown): string[] => {
  let out = list;
  if (!offRoadDone && out.includes('inspected') && out.includes('missing')) {
    out = out.filter((c) => c !== 'puspakom' && c !== 'workshop');
    out.splice(out.indexOf('inspected') + 1, 0, 'puspakom', 'workshop');
  }
  if (!parkedDone && out.includes('workshop') && !out.includes('parked')) {
    out = [...out];
    out.splice(out.indexOf('workshop') + 1, 0, 'parked');
  }
  return out;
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
  if (type === 'lastN') return { type, days: intIn(input?.days, 1, 90, 14) };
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

const textList = (v: unknown, max = 40) =>
  Array.from(new Set((Array.isArray(v) ? v : []).map((c) => str(c, 60)).filter(Boolean))).slice(0, max);

export function normalizeFilters(input: any): BlockFilters | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const f: BlockFilters = {};
  const cats = textList(input.truckCategories);
  if (cats.length) f.truckCategories = cats;
  const routes = textList(input.routes).map((x) => x.toUpperCase());
  if (routes.length) f.routes = routes;
  const wd = Array.from(new Set((Array.isArray(input.weekdays) ? input.weekdays : []).map((n: unknown) => Math.trunc(Number(n))).filter((n: number) => n >= 0 && n <= 6)));
  if (wd.length && wd.length < 7) f.weekdays = wd.sort() as number[];
  const maxRate = intIn(input.maxRate, 0, 100, 0);
  if (maxRate) f.maxRate = maxRate;
  const minRate = intIn(input.minRate, 0, 100, 0);
  if (minRate) f.minRate = minRate;
  const defectText = str(input.defectText, 60);
  if (defectText) f.defectText = defectText;
  const minMissedDays = intIn(input.minMissedDays, 0, 31, 0);
  if (minMissedDays) f.minMissedDays = minMissedDays;
  const sort = pick(input.sort, SORTS, 'default');
  if (sort !== 'default') f.sort = sort;
  return Object.keys(f).length ? f : undefined;
}

export function normalizeFormat(input: any): BlockFormat | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const f: BlockFormat = {};
  if (ALIGNS.includes(input.align) && input.align !== 'left') f.align = input.align;
  if (input.bold) f.bold = true;
  if (input.italic) f.italic = true;
  if ((COLORS as readonly string[]).includes(input.color) && input.color !== COLORS[0]) f.color = input.color;
  if ((BG_COLORS as readonly string[]).includes(input.bg) && input.bg !== BG_COLORS[0]) f.bg = input.bg;
  if (PADDINGS.includes(input.padding) && input.padding !== 'none') f.padding = input.padding;
  if (input.rounded) f.rounded = true;
  if (TABLE_STYLES.includes(input.tableStyle)) f.tableStyle = input.tableStyle;
  if (input.labels && typeof input.labels === 'object') {
    const labels: Record<string, string> = {};
    for (const [k, v] of Object.entries(input.labels).slice(0, 20)) {
      const label = str(v, 40);
      if (/^[A-Za-z]{1,30}$/.test(k) && label) labels[LEGACY_COLUMN_KEYS[k] || k] = label;
    }
    if (Object.keys(labels).length) f.labels = labels;
  }
  return Object.keys(f).length ? f : undefined;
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
      props.metrics = props.display === 'cards' ? withOffRoad(cols(p.metrics, KPI_METRICS, base.metrics), p.offRoad, p.parked) : [];
      props.offRoad = true; props.parked = true;
      props.compare = Boolean(p.compare);
      props.progress = p.progress !== false;
      break;
    case 'depotTable':
      props.columns = withOffRoad(cols(p.columns, DEPOT_TABLE_COLUMNS, base.columns), p.offRoad, p.parked); props.offRoad = true; props.parked = true;
      props.showTotal = p.showTotal !== false; props.colorRate = p.colorRate !== false;
      props.onlyProblems = Boolean(p.onlyProblems); props.okLine = Boolean(p.okLine);
      break;
    case 'missingDrivers':
      props.columns = cols(p.columns, MISSING_COLUMNS, base.columns);
      props.groupByDepot = p.groupByDepot !== false;
      props.maxRows = intIn(p.maxRows, 1, LIMITS.rows, 100);
      // templates saved before this option keep their table
      props.layout = pick(p.layout, ['table', 'inline'] as const, 'table');
      props.okLine = Boolean(p.okLine);
      break;
    case 'depotRanking': props.order = pick(p.order, ['worst', 'best'] as const, 'worst'); props.top = intIn(p.top, 1, 100, 10); break;
    case 'repeatMisses':
      props.minMissed = intIn(p.minMissed, 2, 31, 3);
      props.columns = cols(p.columns, MISSING_COLUMNS, base.columns);
      props.maxRows = intIn(p.maxRows, 1, LIMITS.rows, 50);
      break;
    case 'trend': props.days = intIn(p.days, 3, 14, 7); props.view = pick(p.view, ['bars', 'columns'] as const, 'bars'); break;
    case 'depotChart':
      props.view = pick(p.view, ['rate', 'stacked'] as const, 'rate'); props.top = intIn(p.top, 1, 100, 20);
      props.onlyProblems = Boolean(p.onlyProblems); props.okLine = Boolean(p.okLine);
      break;
    case 'groundedVehicles': props.columns = cols(p.columns, GROUNDED_COLUMNS, base.columns); props.maxRows = intIn(p.maxRows, 1, LIMITS.rows, 50); break;
    case 'uninspectedVehicles': props.columns = cols(p.columns, UNINSPECTED_COLUMNS, base.columns); props.maxRows = intIn(p.maxRows, 1, LIMITS.rows, 50); break;
    case 'inspectionTiming': {
      props.columns = cols(p.columns, TIMING_COLUMNS, base.columns);
      const phases = Array.isArray(p.phases) ? OPERATION_PHASES.filter((ph) => p.phases.includes(ph)) : [];
      props.phases = phases.length ? phases : base.phases;
      props.maxRows = intIn(p.maxRows, 1, LIMITS.rows, 50);
      props.counts = p.counts !== false;
      break;
    }
    case 'text': props.text = rawStr(p.text, LIMITS.text); break;
    case 'button': props.label = str(p.label, 60) || 'Open'; props.url = safeUrl(p.url); break;
    case 'footer': props.text = rawStr(p.text, 500); break;
    case 'divider': break;
  }
  const block: EmailBlock = { id: /^[A-Za-z0-9_-]{1,40}$/.test(String(input?.id || '')) ? String(input.id) : newBlockId(), type, props };
  if (input?.scope) block.scope = normalizeScope(input.scope);
  if (input?.period) block.period = normalizePeriod(input.period);
  if (input?.hideWhenEmpty) block.hideWhenEmpty = true;
  if (BLOCK_CATALOG[type].hasSheet && (PLACEMENTS as readonly string[]).includes(input?.placement)) block.placement = input.placement;
  if (BLOCK_CATALOG[type].usesData) {
    const filters = normalizeFilters(input?.filters);
    if (filters) block.filters = filters;
  }
  const format = normalizeFormat(input?.format);
  if (format) block.format = format;
  return block;
}

export function normalizeTemplate(input: any, opts: { forceBuiltIn?: boolean } = {}): EmailTemplate {
  const style: EmailStyle = {
    accent: pick(input?.style?.accent, ACCENTS, ACCENTS[0]),
    fontSize: pick(input?.style?.fontSize, FONT_SIZES, 'normal'),
    width: (WIDTHS as readonly number[]).includes(Number(input?.style?.width)) ? (Number(input.style.width) as EmailStyle['width']) : 600,
    brand: str(input?.style?.brand, 80),
    fontFamily: pick(input?.style?.fontFamily, FONT_FAMILIES, 'sans'),
    tableStyle: pick(input?.style?.tableStyle, TABLE_STYLES, 'grid'),
    dateFormat: pick(input?.style?.dateFormat, DATE_FORMATS, 'dmy'),
    headerStyle: pick(input?.style?.headerStyle, HEADER_STYLES, 'plain'),
    good: intIn(input?.style?.good, 1, 100, 95),
    warn: intIn(input?.style?.warn, 0, 99, 80),
    rounded: Boolean(input?.style?.rounded),
  };
  if (style.warn >= style.good) style.warn = Math.max(0, style.good - 1);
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
  /** Send only when the completed % is below this (0 = always send) */
  onlyIfRateBelow: number;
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
