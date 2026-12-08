import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BLOCK_TYPES,
  BUILT_IN_TEMPLATES,
  fillVariables,
  newBlock,
  normalizePeriod,
  normalizeScope,
  normalizeTemplate,
  safeUrl,
  templateProblems,
  LIMITS,
} from '../src/lib/emailTemplateModel';
import { resolvePeriod, previousPeriod, onlyWeekdays, depotSetOf, intersectDepotSets, ALL_DEPOTS, inDepotSet, isEmptyDepotSet } from '../server/emailReportData';
import { htmlToText } from '../server/emailRender';

const working = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay() !== 0; // Sunday is off

test('every built-in template is valid and survives cleaning unchanged', () => {
  assert.equal(BUILT_IN_TEMPLATES.length, 5);
  for (const t of BUILT_IN_TEMPLATES) {
    assert.deepEqual(templateProblems(t), [], t.id);
    const clean = normalizeTemplate(JSON.parse(JSON.stringify(t)), { forceBuiltIn: true });
    assert.deepEqual(clean.blocks, t.blocks, `${t.id} blocks`);
    assert.deepEqual(clean.style, t.style, `${t.id} style`);
    assert.deepEqual(clean.suggested, t.suggested, `${t.id} suggestion`);
  }
});

test('the manager summary template has no names and no phone numbers in it', () => {
  const t = BUILT_IN_TEMPLATES.find((x) => x.id === 'tpl_manager_summary')!;
  assert.ok(!t.blocks.some((b) => b.type === 'missingDrivers' || b.type === 'repeatMisses'));
});

test('templates saved before reports counted routes still work: driver columns map to routes', () => {
  const t: any = normalizeTemplate({
    name: 'old',
    blocks: [
      { id: 'm', type: 'missingDrivers', props: { columns: ['name', 'employeeId', 'designation', 'phone', 'lastVehicle', 'lastInspection'] } },
      { id: 'k', type: 'kpi', props: { display: 'cards', metrics: ['drivers', 'missing'] } },
      { id: 'd', type: 'depotTable', props: { columns: ['drivers', 'rate'] }, format: { labels: { drivers: 'Total' } }, filters: { designations: ['DRIVER'], routes: ['bl01'] } },
    ],
  });
  assert.deepEqual(t.blocks[0].props.columns, ['route', 'vehicle', 'lastInspection']);
  assert.deepEqual(t.blocks[1].props.metrics, ['routes', 'missing']);
  assert.deepEqual(t.blocks[2].props.columns, ['routes', 'rate']);
  assert.deepEqual(t.blocks[2].format.labels, { routes: 'Total' });
  assert.deepEqual(t.blocks[2].filters, { routes: ['BL01'] }); // designations no longer apply
});

test('links: only http(s) and paths on this system are kept', () => {
  assert.equal(safeUrl('https://example.com/a?b=1'), 'https://example.com/a?b=1');
  assert.equal(safeUrl('/'), '/');
  assert.equal(safeUrl('/inspections'), '/inspections');
  for (const bad of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,<script>1</script>', '//evil.example', 'ftp://x.example', 'file:///etc/passwd', 'vbscript:x', '']) {
    assert.equal(safeUrl(bad), '', bad);
  }
  assert.equal(safeUrl('https://user:pw@example.com/'), 'https://example.com/'); // credentials are dropped
});

test('variables: known ones are filled, unknown ones are left alone', () => {
  assert.equal(fillVariables('{date}: {missing}/{total} {nope}', { date: '07/12/2026', missing: '3', total: '10' }), '07/12/2026: 3/10 {nope}');
  assert.equal(fillVariables('{weekday}', { weekday: '' }), '');
});

test('cleaning drops everything unknown, caps sizes and never keeps markup as markup', () => {
  const raw: any = {
    id: 'tpl_x', name: '  My <b>report</b>  ', evil: 1,
    style: { accent: 'red;background:url(http://evil)', fontSize: 'huge', width: 9999, brand: 'ACME' },
    blocks: [
      { id: 'a', type: 'text', props: { text: '<script>alert(1)</script>' }, extra: 1 },
      { id: 'b', type: 'button', props: { label: 'Go', url: 'javascript:alert(1)' } },
      { id: 'c', type: 'nonsense', props: {} },
      { id: 'd', type: 'missingDrivers', props: { columns: ['name', 'password', 'phone'], maxRows: 99999 } },
      { id: 'e', type: 'kpi', props: { display: 'cards', metrics: ['missing', 'bogus'] } },
    ],
  };
  const t: any = normalizeTemplate(raw);
  assert.equal(t.evil, undefined);
  assert.equal(t.style.accent, '#2563eb'); // only palette colours
  assert.equal(t.style.fontSize, 'normal');
  assert.equal(t.style.width, 600);
  assert.deepEqual(t.blocks.map((b: any) => b.type), ['text', 'button', 'missingDrivers', 'kpi']); // unknown type dropped
  assert.equal(t.blocks[1].props.url, '');
  assert.deepEqual(t.blocks[2].props.columns, ['route']); // old 'name' becomes the route; unknown and driver-only columns dropped
  assert.equal(t.blocks[2].props.maxRows, LIMITS.rows);
  assert.deepEqual(t.blocks[3].props.metrics, ['missing']);
  assert.ok(templateProblems(t).some((p) => p.includes('link must start with')));
});

test('a template can have at most 30 blocks and a column list is never empty', () => {
  const many = { name: 'x', blocks: Array.from({ length: 80 }, () => ({ type: 'divider', props: {} })) };
  assert.equal(normalizeTemplate(many).blocks.length, LIMITS.blocks);
  const noCols = normalizeTemplate({ name: 'x', blocks: [{ type: 'missingDrivers', props: { columns: [] } }] });
  assert.ok(noCols.blocks[0].props.columns.length > 0);
  assert.ok(templateProblems(normalizeTemplate({ name: 'x', blocks: [] })).some((p) => /at least one block/i.test(p)));
});

test('every block type can be created and is accepted by the cleaner', () => {
  for (const type of BLOCK_TYPES) {
    const t = normalizeTemplate({ name: 'x', blocks: [JSON.parse(JSON.stringify(newBlock(type)))] });
    assert.equal(t.blocks.length, 1, type);
    assert.equal(t.blocks[0].type, type);
  }
});

test('depot / region choices: an empty choice means everything, never "nothing by accident"', () => {
  assert.deepEqual(normalizeScope({ mode: 'depots', depots: [] }), { mode: 'all', depots: [], regions: [] });
  assert.deepEqual(normalizeScope({ mode: 'regions', regions: ['central', ' central '] }), { mode: 'regions', depots: [], regions: ['CENTRAL'] });
  assert.deepEqual(normalizeScope({ mode: 'depots', depots: ['bl', 'kl', 'BL', '<x>'] }).depots, ['BL', 'KL', 'X']);
});

test('periods: only working days are counted, and the ends are right', () => {
  const today = '2026-12-09'; // Wednesday
  const p = (type: any) => resolvePeriod({ type }, today, working);
  assert.deepEqual([p('yesterday').from, p('yesterday').to, p('yesterday').dates], ['2026-12-08', '2026-12-08', ['2026-12-08']]);
  assert.equal(p('today').dates[0], '2026-12-09');
  const week = p('last7'); // 02 .. 08 Dec: includes Sunday 06
  assert.deepEqual([week.from, week.to], ['2026-12-02', '2026-12-08']);
  assert.equal(week.dates.length, 6);
  assert.ok(!week.dates.includes('2026-12-06'));
  assert.equal(p('last30').dates.length, 30 - 4); // 30 days minus the Sundays in it
  assert.equal(p('monthToDate').from, '2026-12-01');
  // Monday morning: yesterday is Sunday (no working day), the last working day is Saturday
  const monday = '2026-12-14';
  assert.equal(resolvePeriod({ type: 'yesterday' }, monday, working).dates.length, 0);
  assert.equal(resolvePeriod({ type: 'lastWorkingDay' }, monday, working).from, '2026-12-12');
  assert.equal(resolvePeriod({ type: 'custom', from: '2026-12-01', to: '2026-12-03' }, today, working).label, '01/12/2026 – 03/12/2026');
  assert.deepEqual(normalizePeriod({ type: 'custom', from: 'bad' }, true), { type: 'yesterday' });
  assert.deepEqual(normalizePeriod({ type: 'custom', from: '2026-12-01', to: '2026-12-02' }), { type: 'yesterday' }); // not allowed on a schedule
});

test('periods: last week, last month and "last N days"', () => {
  const today = '2026-12-09'; // Wednesday
  const week = resolvePeriod({ type: 'lastWeek' }, today, working);
  assert.deepEqual([week.from, week.to], ['2026-11-30', '2026-12-06']); // Monday to Sunday
  assert.equal(week.dates.length, 6); // the Sunday is not a working day
  const month = resolvePeriod({ type: 'lastMonth' }, today, working);
  assert.deepEqual([month.from, month.to], ['2026-11-01', '2026-11-30']);
  const jan = resolvePeriod({ type: 'lastMonth' }, '2027-01-05', working);
  assert.deepEqual([jan.from, jan.to], ['2026-12-01', '2026-12-31']);
  const n = resolvePeriod({ type: 'lastN', days: 10 }, today, working);
  assert.deepEqual([n.from, n.to], ['2026-11-29', '2026-12-08']);
  assert.deepEqual(normalizePeriod({ type: 'lastN', days: 500 }), { type: 'lastN', days: 90 });
  assert.deepEqual(normalizePeriod({ type: 'lastN', days: 'x' }), { type: 'lastN', days: 14 });
  // the period before has the same length and ends the day before
  const before = previousPeriod(week, working);
  assert.deepEqual([before.from, before.to], ['2026-11-23', '2026-11-29']);
  // only some weekdays count
  assert.deepEqual(onlyWeekdays(week, [1, 3]).dates, ['2026-11-30', '2026-12-02']);
});

test('filters and format are cleaned: unknown values are dropped, nothing can carry markup', () => {
  const t = normalizeTemplate({
    name: 'x',
    style: { fontFamily: 'Comic Sans', tableStyle: 'striped', dateFormat: 'ymd', good: 90, warn: 95, rounded: 1 },
    blocks: [{
      type: 'depotChart', props: { view: 'nope', top: 9999 },
      filters: { designations: ['driver', ' <b>x</b> '], weekdays: [1, 9, 'a', 3], maxRate: 500, routes: [], sort: 'sideways', evil: 1 },
      format: { align: 'justify', bg: 'red; background:url(x)', color: '#be123c', padding: 'large', labels: { drivers: '<i>Staff</i>', 'bad key!': 'x' } },
    }, { type: 'text', props: { text: 'hi' }, filters: { designations: ['A'] } }],
  });
  assert.equal(t.style.fontFamily, 'sans');
  assert.equal(t.style.tableStyle, 'striped');
  assert.equal(t.style.dateFormat, 'ymd');
  assert.ok(t.style.warn < t.style.good); // amber can never be above green
  assert.equal(t.style.rounded, true);
  const [chart, text] = t.blocks;
  assert.equal(chart.props.view, 'rate');
  assert.equal(chart.props.top, 100);
  assert.deepEqual(chart.filters, { weekdays: [1, 3], maxRate: 100 }); // designations no longer apply (reports count routes)
  assert.equal(chart.format?.bg, undefined);
  assert.equal(chart.format?.align, undefined);
  assert.equal(chart.format?.color, '#be123c');
  assert.equal(chart.format?.padding, 'large');
  assert.deepEqual(chart.format?.labels, { routes: '<i>Staff</i>' }); // old key renamed; escaped when the email is built
  assert.equal(text.filters, undefined); // a text block has nothing to filter
});

test('depot sets: a person can never see more than his assigned depots', () => {
  const all = ALL_DEPOTS;
  const bl = depotSetOf(['bl']);
  const blKl = depotSetOf(['BL', 'KL']);
  assert.equal(intersectDepotSets(all, all).kind, 'all');
  assert.ok(inDepotSet(intersectDepotSets(all, bl), ['BL']));
  assert.ok(!inDepotSet(intersectDepotSets(blKl, bl), ['KL']));
  assert.ok(isEmptyDepotSet(intersectDepotSets(depotSetOf(['KL']), bl)));
  assert.ok(!inDepotSet(intersectDepotSets(bl, depotSetOf(['KL'])), ['BL', 'KL']));
});

test('plain text version: rows become lines, no markup is left', () => {
  const text = htmlToText('<table><tr><td>A&amp;B</td><td>1</td></tr><tr><td>C</td><td>&lt;2&gt;</td></tr></table><script>x()</script><p>Hi</p>');
  assert.equal(text, 'A&B | 1\nC | <2>\n\nHi'); // a blank line after a table
});
