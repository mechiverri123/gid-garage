// New Job → Service date (owner, 2026-12-30): pick a day from a strip, see
// that day's jobs with their status, then pick a time. Times a job is still
// holding are marked busy (a signed job: its AI-predicted length + 1 h, the
// same rule as the website calendar; others: their own half hour) but stay
// tappable, with a warning naming the job, because the owner may overbook on
// purpose.
import { useEffect, useMemo, useState } from 'react';
import type { Job } from './JobOps';
import { adminPost } from './JobOps';
import { addDays, slotMinutes, DURATION_BUFFER_HOURS } from '../shared/booking-slots.js';
import { jobMoney, isCancelled } from '../shared/business-rules.js';
import { useGlide } from './glide';
import { CalendarDays } from 'lucide-react';

const DAYS = 14;
const TIMES = Array.from({ length: 25 }, (_, i) => {
  const m = 7 * 60 + i * 30, h = Math.floor(m / 60), mm = m % 60;
  return `${h % 12 || 12}:${mm ? '30' : '00'} ${h >= 12 ? 'PM' : 'AM'}`;
});
const money = (n: number) => `$${n.toFixed(2).replace(/\.00$/, '')}`;
const clock = (min: number) => { const h = Math.floor(min / 60) % 24, m = Math.round(min % 60); return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`; };
const dayLabel = (ymd: string, o: Intl.DateTimeFormatOptions) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', ...o });

export function jobTag(j: Job): { text: string; cls: string } {
  const m = jobMoney(j as never);
  const total = m.invoiceTotal ?? m.estimateTotal ?? 0;
  const paid = m.amountPaid ?? 0;
  if (j.jobStatus === 'PAID' || (total > 0 && paid >= total)) return { text: 'Paid', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40' };
  if (paid > 0) return { text: `Paid ${money(paid)} of ${money(total)}`, cls: 'bg-emerald-500/10 text-emerald-300/90 border-emerald-500/30' };
  if (j.jobStatus === 'COMPLETED' || j.jobStatus === 'INVOICED') return { text: 'Done', cls: 'bg-sky-500/15 text-sky-300 border-sky-500/40' };
  if (j.jobStatus === 'IN_PROGRESS') return { text: 'In progress', cls: 'bg-amber-500/15 text-amber-300 border-amber-500/40' };
  if (j.jobStatus === 'SIGNED' || j.signedAt) return { text: 'Signed', cls: 'bg-indigo-500/20 text-indigo-200 border-indigo-400/50' };
  if (j.jobStatus === 'ESTIMATE_SENT') return { text: 'Estimate sent', cls: 'bg-gray-700/40 text-gray-200 border-gray-500/50' };
  return { text: 'Booked', cls: 'bg-gray-800 text-gray-400 border-gray-700' };
}

export function ScheduleDayPicker({ jobs, date, time, onDate, onTime, today }: {
  jobs: Job[]; date: string; time: string; today: string;
  onDate: (ymd: string) => void; onTime: (t: string) => void;
}) {
  const [hours, setHours] = useState<Record<string, { hours: number }> | null>(null);
  const [custom, setCustom] = useState(false);
  useEffect(() => { adminPost('job-durations').then(r => setHours(r || {}), () => setHours({})); }, []);

  const strip = useMemo(() => {
    const days = Array.from({ length: DAYS }, (_, i) => addDays(today, i));
    return date && !days.includes(date) ? [...days, date] : days;
  }, [today, date]);
  const live = useMemo(() => jobs.filter(j => !isCancelled(j as never) && !j.dateTbd && j.date), [jobs]);
  const count = (d: string) => live.filter(j => j.date === d).length;
  const dayJobs = live.filter(j => j.date === date).sort((a, b) => slotMinutes(a.time) - slotMinutes(b.time));
  // [start, end) minutes each job holds; a job with no clock time holds nothing.
  const spans = dayJobs.map(j => {
    const start = slotMinutes(j.time);
    const h = j.signedAt ? hours?.[j.id]?.hours : undefined;
    return { j, start, end: start >= 24 * 60 ? start : start + (h ? (h + DURATION_BUFFER_HOURS) * 60 : 30), h };
  });
  const holder = (t: string) => { const m = slotMinutes(t); return spans.find(s => m >= s.start && m < s.end); };
  const clash = time ? holder(time) : undefined;
  const nextFree = (m: number): number => { const s = spans.find(x => m >= x.start && m < x.end); return s ? nextFree(s.end) : m; };

  const days = useGlide(date, 'bg-indigo-600');
  const outside = !!date && !strip.slice(0, DAYS).includes(date);
  // A picked date goes on the end of the strip: slide it into view.
  useEffect(() => {
    const box = days.box.current, el = box?.querySelector<HTMLElement>(`[data-glide="${date}"]`);
    if (box && el) box.scrollTo({ left: el.offsetLeft - box.clientWidth / 2 + el.offsetWidth / 2, behavior: 'smooth' });
  }, [date]); // eslint-disable-line react-hooks/exhaustive-deps
  const times = useGlide(TIMES.includes(time) ? time : null, 'bg-indigo-600');

  return (
    <div className="mb-5">
      <div className="flex items-baseline justify-between mb-2">
        <div className="text-sm font-semibold text-gray-300">Day</div>
        <div className="flex items-center gap-1">
          {/* Any date, not just the next two weeks. The real date input sits invisibly over the
              button, so tapping it opens the phone's own calendar (iPhone included). */}
          <label className={`relative h-7 px-2.5 border text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-colors ${outside ? 'border-indigo-500 text-white' : 'border-gray-700 text-gray-300 hover:border-indigo-500 hover:text-white'}`}>
            <CalendarDays className="w-3.5 h-3.5" aria-hidden />
            {outside ? dayLabel(date, { month: 'short', day: 'numeric', year: date.slice(0, 4) === today.slice(0, 4) ? undefined : 'numeric' }) : 'Other date'}
            <input type="date" value={date} aria-label="Pick any date" onChange={e => e.target.value && onDate(e.target.value)}
              className="absolute inset-0 w-full h-full opacity-0 cursor-pointer" />
          </label>
        {/* Arrows page 3 days at a time on a computer; phones just swipe. */}
        <div className="hidden sm:flex gap-1">
          {([-1, 1] as const).map(dir => (
            <button key={dir} type="button" aria-label={dir < 0 ? 'Earlier days' : 'Later days'}
              onClick={() => days.box.current?.scrollBy({ left: dir * 3 * 64, behavior: 'smooth' })}
              className="w-8 h-7 border border-gray-700 text-gray-300 hover:border-indigo-500 hover:text-white transition-colors">{dir < 0 ? '‹' : '›'}</button>
          ))}
        </div>
        </div>
      </div>
      <div ref={days.box} className="relative flex gap-1.5 overflow-x-auto pb-1 -mx-1 px-1 snap-x [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" role="radiogroup" aria-label="Service day">
        {days.pill}
        {strip.map((d, i) => {
          const n = count(d), sel = d === date, far = i >= DAYS; // a date picked outside the two weeks
          return (
            <button key={d} type="button" role="radio" aria-checked={sel} data-glide={d} onClick={() => onDate(d)}
              className={`snap-start shrink-0 w-[58px] py-2 border ${far ? 'ml-3' : ''} text-center transition-colors ${sel ? 'border-indigo-500 text-white' : 'border-gray-800 bg-gray-900 text-gray-300 hover:border-gray-600'}`}>
              <div className="text-[11px] text-current opacity-70">{d === today ? 'Today' : far ? dayLabel(d, { month: 'short', weekday: 'short' }).replace(',', '') : dayLabel(d, { weekday: 'short' })}</div>
              <div className="text-lg font-black leading-tight">{dayLabel(d, { day: 'numeric' })}</div>
              <div className="text-[11px] h-4">{n ? `${n} job${n > 1 ? 's' : ''}` : <span className="opacity-40">open</span>}</div>
            </button>
          );
        })}
      </div>

      <div className="mt-3 mb-4 border border-gray-800 bg-gray-900/40">
        <div className="px-3 py-2 border-b border-gray-800 text-sm text-white font-semibold">
          {dayLabel(date, { weekday: 'long', month: 'short', day: 'numeric' })}
          <span className="text-gray-500 font-normal"> · {dayJobs.length ? `${dayJobs.length} booked` : 'nothing booked'}</span>
        </div>
        {dayJobs.length === 0 ? (
          <div className="px-3 py-3 text-gray-500 text-sm">The whole day is open. Pick any time below.</div>
        ) : (
          <ul>
            {spans.map(({ j, start, end, h }) => {
              const tag = jobTag(j);
              return (
                <li key={j.id} className={`px-3 py-2 flex items-center gap-3 border-b border-gray-800/70 last:border-0 transition-colors ${clash?.j.id === j.id ? 'bg-amber-500/10' : ''}`}>
                  <div className="w-[68px] shrink-0 text-white text-sm font-bold tabular-nums">{start < 24 * 60 ? j.time : 'No time'}</div>
                  <div className="min-w-0 flex-1">
                    <div className="text-sm text-gray-200 truncate">{j.fname} {j.lname?.[0] ? `${j.lname[0]}.` : ''} <span className="text-gray-500">{j.vehicle}</span></div>
                    {h ? <div className="text-[11px] text-gray-500">About {h} h, busy until {clock(end)}</div>
                      : j.signedAt && hours === null ? <div className="skel h-2.5 w-28 mt-1" /> : null}
                  </div>
                  <span className={`shrink-0 text-[11px] font-semibold px-2 py-0.5 border ${tag.cls}`}>{tag.text}</span>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="flex items-baseline justify-between mb-2">
        <div className="text-sm font-semibold text-gray-300">Time <span className="text-gray-500 font-normal">(optional)</span></div>
        <button type="button" onClick={() => setCustom(c => !c)} className="text-xs text-indigo-300 hover:text-indigo-200">{custom ? 'Use the grid' : 'Custom time'}</button>
      </div>
      <div className={`grow-open ${custom ? 'is-open' : ''}`}>
        <div>
          <input type="time" value={time ? toInput(time) : ''} onChange={e => onTime(e.target.value ? fromInput(e.target.value) : '')}
            className="w-full mb-3 bg-gray-900 text-white text-sm px-3 py-2.5 outline-none border border-gray-700 focus:border-indigo-600" />
        </div>
      </div>
      <div ref={times.box} className="relative grid grid-cols-4 sm:grid-cols-5 gap-1.5" role="radiogroup" aria-label="Start time">
        {times.pill}
        {TIMES.map(t => {
          const sel = t === time, busy = holder(t);
          return (
            <button key={t} type="button" role="radio" aria-checked={sel} data-glide={t} onClick={() => onTime(sel ? '' : t)}
              title={busy ? `${busy.j.fname}'s ${busy.j.time} job is still going` : undefined}
              className={`py-2 text-xs font-bold border transition-colors ${sel ? 'border-indigo-500 text-white' : busy ? 'border-gray-800 bg-gray-900/40 text-gray-600' : 'border-gray-800 bg-gray-900 text-gray-200 hover:border-gray-600'}`}>
              {t}
              {busy && !sel && <div className="text-[10px] font-normal leading-none mt-0.5 text-gray-600">busy</div>}
            </button>
          );
        })}
      </div>
      <div className={`grow-open ${clash ? 'is-open' : ''}`}>
        <div>
          {clash && (
            <div className="mt-3 border-l-2 border-amber-500 bg-amber-500/10 px-3 py-2 text-amber-200 text-xs">
              {time} overlaps {clash.j.fname}'s {clash.j.time} job{clash.h ? `, which runs to about ${clock(clash.end)}` : ''}. You can keep it, or pick {clock(Math.ceil(nextFree(clash.end) / 30) * 30)} or later to stay clear.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function toInput(t: string) { const m = slotMinutes(t); return m >= 24 * 60 ? '' : `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; }
function fromInput(v: string) { const [h, m] = v.split(':').map(Number); return clock(h * 60 + m); }
