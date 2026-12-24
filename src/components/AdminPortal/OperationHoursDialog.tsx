import React, { useState } from 'react';
import { ChevronLeft, ChevronRight, Clock, X } from 'lucide-react';
import { saveOperationHoursApi } from '../../lib/api';
import { klDate } from '../../lib/klTime';
import { WEEKDAY_SHORT } from '../../lib/reportScope';
import {
  cleanHours, exceptionsLabel, operationWindowFor, phaseHours, windowLabel, withStart,
  type HoursSetting, type OperationHours, type OperationWindow,
} from '../../lib/operationWindow';

/** Whose hours: a route (with its depot), a depot, or neither = all depots */
export interface HoursTarget { depot?: string; route?: string }

const settingOf = (hours: OperationHours, { route, depot }: HoursTarget): HoursSetting | undefined =>
  route ? hours.routes[route] : depot ? hours.depots[depot] : hours;

/** "12:00 – 17:00, Fri, 8 dates": only what a depot or route has of its own */
export const ownHoursLabel = (setting: HoursSetting): string =>
  [setting.beforeEnd ? windowLabel(setting as OperationWindow) : '', exceptionsLabel(setting)].filter(Boolean).join(', ');

/** The hours of a depot or route in the lists; a click changes them */
export const HoursButton: React.FC<{ hours: OperationHours | null; target: HoursTarget; onEdit: (target: HoursTarget) => void }> = ({ hours, target, onEdit }) => {
  if (!hours) return <span className="text-slate-400">-</span>;
  const setting = settingOf(hours, target);
  const exceptions = exceptionsLabel(setting);
  return (
    <button type="button" onClick={() => onEdit(target)} title="Change the operation hours" className="text-left cursor-pointer group">
      <span className={`inline-flex items-center gap-1 font-mono whitespace-nowrap group-hover:text-blue-600 ${setting?.beforeEnd ? 'font-bold text-slate-900' : 'text-slate-500'}`}>
        <Clock className="w-3 h-3" /> {windowLabel(operationWindowFor(hours, target.route, target.depot, ''))}
      </span>
      {exceptions && <span className="block text-[10px] font-semibold text-blue-700">Exceptions: {exceptions}</span>}
    </button>
  );
};

const TimeField: React.FC<{ label: string; value: string; strong: boolean; onChange: (time: string) => void }> = ({ label, value, strong, onChange }) => (
  <input
    type="time"
    aria-label={label}
    value={value}
    onChange={(e) => onChange(e.target.value)}
    className={`flex-1 min-w-0 sm:flex-none sm:w-[104px] px-1 sm:px-2 py-1 rounded-lg border text-xs focus:outline-none focus:ring-1 focus:ring-blue-500 ${strong ? 'bg-blue-50 border-blue-300 text-slate-900 font-bold' : 'bg-white border-slate-200 text-slate-500'}`}
  />
);

/** One weekday or date: grey = the usual hours, blue = its own */
const DayRow: React.FC<{ day: string; usual: OperationWindow; own?: OperationWindow; today?: boolean; onChange: (window?: OperationWindow) => void }> = ({ day, usual, own, today, onChange }) => {
  const shown = own || usual;
  return (
    <div className="flex items-center gap-1 sm:gap-1.5 py-0.5 break-inside-avoid" title={phaseHours(shown).map(([phase, when]) => `${phase}: ${when}`).join('\n')}>
      <span className={`w-14 sm:w-[72px] shrink-0 text-[11px] whitespace-nowrap ${today ? 'font-bold text-blue-700' : own ? 'font-bold text-slate-900' : 'text-slate-600'}`}>{day}</span>
      <TimeField label={`${day}, operation starts`} strong={!!own} value={shown.beforeEnd} onChange={(time) => onChange(withStart(time, shown, usual))} />
      <span className="text-slate-400">–</span>
      <TimeField label={`${day}, operation ends`} strong={!!own} value={shown.afterStart} onChange={(time) => onChange({ ...shown, afterStart: time })} />
      {own && (
        <button type="button" onClick={() => onChange(undefined)} title="Back to the usual hours" aria-label={`${day}, back to the usual hours`} className="p-0.5 sm:p-1 text-slate-400 hover:text-red-600 cursor-pointer">
          <X className="w-3.5 h-3.5" />
        </button>
      )}
    </div>
  );
};

const withDay = (list: Record<string, OperationWindow>, day: string, window?: OperationWindow): Record<string, OperationWindow> => {
  const next = { ...list };
  if (window) next[day] = window;
  else delete next[day];
  return next;
};

const daysOf = (month: string): string[] => {
  const [year, m] = month.split('-').map(Number);
  return Array.from({ length: new Date(Date.UTC(year, m, 0)).getUTCDate() }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`);
};
const monthBeside = (month: string, step: number): string => {
  const [year, m] = month.split('-').map(Number);
  return new Date(Date.UTC(year, m - 1 + step, 1)).toISOString().slice(0, 7);
};
const monthName = (month: string): string =>
  new Date(`${month}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });

/** The operation hours of all depots, one depot or one route, with exceptions by weekday and by date */
export const OperationHoursDialog: React.FC<{
  target: HoursTarget;
  hours: OperationHours;
  onClose: () => void;
  onSaved: (hours: OperationHours) => void;
}> = ({ target, hours, onClose, onSaved }) => {
  const { route, depot } = target;
  const all = !route && !depot;
  const setting = settingOf(hours, target);
  const [own, setOwn] = useState(all || !!setting?.beforeEnd);
  const [everyDay, setEveryDay] = useState<OperationWindow>(() => operationWindowFor(hours, route, depot, ''));
  const [weekdays, setWeekdays] = useState(setting?.weekdays || {});
  const [dates, setDates] = useState(setting?.dates || {});
  const [month, setMonth] = useState(() => klDate().slice(0, 7));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  /** The hours of a date or weekday without its own exception */
  const usual = (exceptions: HoursSetting, day: string): OperationWindow => {
    const draft = cleanHours({ ...(own ? everyDay : {}), ...exceptions });
    const next = all ? { ...hours, weekdays: {}, dates: {}, ...draft }
      : route ? { ...hours, routes: { ...hours.routes, [route]: draft } }
      : { ...hours, depots: { ...hours.depots, [depot!]: draft } };
    return operationWindowFor(next, route, depot, day);
  };
  const today = klDate();
  const otherDates = Object.keys(dates).filter((date) => !date.startsWith(month)).length;

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      onSaved(await saveOperationHoursApi(route ? { route } : depot ? { depot } : {}, { ...(own ? everyDay : {}), weekdays, dates }));
    } catch (err: any) {
      setError(err.message || 'Save failed');
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center z-50 p-4">
      <form onSubmit={save} noValidate className="bg-white border border-slate-200 rounded-2xl max-w-3xl w-full max-h-[92vh] shadow-2xl flex flex-col">
        <div className="px-4 sm:px-6 pt-5 pb-3 border-b border-slate-100">
          <h2 className="text-base font-bold text-slate-900">Operation hours of {route ? `route ${route}` : depot ? `depot ${depot}` : 'all depots'}</h2>
          <p className="text-[11px] text-slate-500 mt-0.5">
            {all ? 'For every depot and route without hours of its own. ' : ''}Inspection Audit and the email reports use them for Before, During and After operation (Malaysia time).
          </p>
        </div>

        <div className="px-4 sm:px-6 py-4 space-y-5 overflow-y-auto">
          <section className="space-y-2">
            <h3 className="text-xs font-bold text-slate-800">Every day</h3>
            {!all && (
              <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input type="radio" name="hoursMode" checked={!own} onChange={() => setOwn(false)} />
                <span>Same as {route ? `depot ${depot}` : 'all depots'}: <b>{windowLabel(operationWindowFor(hours, '', route ? depot : '', ''))}</b></span>
              </label>
            )}
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-700">
              {!all && (
                <label className="flex items-center gap-2 cursor-pointer">
                  <input type="radio" name="hoursMode" checked={own} onChange={() => setOwn(true)} />
                  <span>Own hours:</span>
                </label>
              )}
              <span className="flex items-center gap-2 basis-full sm:basis-auto">
                <span>starts</span>
                <TimeField label="Operation starts" strong={own} value={everyDay.beforeEnd} onChange={(time) => { setOwn(true); setEveryDay({ ...everyDay, beforeEnd: time }); }} />
                <span>ends</span>
                <TimeField label="Operation ends" strong={own} value={everyDay.afterStart} onChange={(time) => { setOwn(true); setEveryDay({ ...everyDay, afterStart: time }); }} />
              </span>
            </div>
          </section>

          <section>
            <h3 className="text-xs font-bold text-slate-800">Exceptions by weekday</h3>
            <p className="text-[11px] text-slate-500 mb-1.5">For a weekday that always has other hours: type over its times. Blue = exception, grey = usual hours.</p>
            <div className="sm:columns-2 gap-4">
              {[1, 2, 3, 4, 5, 6, 0].map((day) => (
                <DayRow key={day} day={WEEKDAY_SHORT[day]} usual={usual({}, String(day))} own={weekdays[day]} onChange={(w) => setWeekdays(withDay(weekdays, String(day), w))} />
              ))}
            </div>
          </section>

          <section>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-xs font-bold text-slate-800">Exceptions by date</h3>
              <span className="inline-flex items-center gap-1 ml-auto">
                <button type="button" aria-label="Month before" onClick={() => setMonth(monthBeside(month, -1))} className="p-1 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 cursor-pointer"><ChevronLeft className="w-3.5 h-3.5" /></button>
                <span className="w-32 text-center text-xs font-bold text-slate-800">{monthName(month)}</span>
                <button type="button" aria-label="Month after" onClick={() => setMonth(monthBeside(month, 1))} className="p-1 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 cursor-pointer"><ChevronRight className="w-3.5 h-3.5" /></button>
              </span>
            </div>
            <p className="text-[11px] text-slate-500 mb-1.5">
              For single days, e.g. a ferry timetable. A new start moves the end along. A date counts before a weekday.
              {otherDates > 0 && <b className="text-blue-700"> {otherDates} more in other months.</b>}
            </p>
            <div className="sm:columns-2 gap-4">
              {daysOf(month).map((date) => (
                <DayRow
                  key={date}
                  day={`${WEEKDAY_SHORT[new Date(`${date}T00:00:00Z`).getUTCDay()]} ${date.slice(8)}/${date.slice(5, 7)}`}
                  today={date === today}
                  usual={usual({ weekdays }, date)}
                  own={dates[date]}
                  onChange={(w) => setDates(withDay(dates, date, w))}
                />
              ))}
            </div>
          </section>
        </div>

        <div className="px-4 sm:px-6 py-3 border-t border-slate-100 flex flex-wrap items-center justify-end gap-2">
          {error && <p role="alert" className="flex-1 basis-full sm:basis-0 text-xs font-medium text-rose-700">{error}</p>}
          <button type="button" onClick={onClose} className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold rounded-xl cursor-pointer">Cancel</button>
          <button type="submit" disabled={busy} className="px-4 py-2 bg-blue-600 hover:bg-blue-500 disabled:bg-slate-300 text-white text-xs font-semibold rounded-xl cursor-pointer disabled:cursor-default">{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </form>
    </div>
  );
};
