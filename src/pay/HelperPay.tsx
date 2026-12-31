// Team & pay (/admin/pay and the admin "Team" tab): everyone you pay — you
// (owner), contractors, employees — what they earned (hours or a flat amount
// for a job), what you paid, what's owed, and your own weekly pay.
// Team payouts are the business cost: net profit subtracts them on the day paid
// (shared/business-metrics.js laborPaid). Your own pay for your work is owner
// pay: never an expense, and separate from the Owner's Equity ledger. Rules: shared/pay.js. Server:
// functions/_lib/pay.js (pay-* actions in /admin-api-data). Tables: pay_migration.sql.
import { ArrowLeft, HardHat } from 'lucide-react';
import { useAtTheme, ThemeToggle } from '../admin/AtShell';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { adminPost, getAllJobs, type Job } from '../JobOps';
import { PAY_KINDS, PAYOUT_METHODS, NEC_THRESHOLD, ROLES, balances, entryAmount, cents, weeklySummary } from '../../shared/pay.js';
import { phoenixYmd, addDaysYmd } from '../../shared/business-metrics.js';
import { jobLaborHours } from '../../shared/line-items.js';

type Role = keyof typeof ROLES;
type Person = { id: string; name: string; role?: Role; phone: string | null; email: string | null; pay_method: string | null; hourly_rate: number | null; job_rate: number | null; active: boolean; notes: string | null };
type Entry = { id: string; person_id: string; booking_id: string | null; work_date: string; kind: keyof typeof PAY_KINDS; hours: number | null; rate: number | null; amount: number; note: string | null };
type Payout = { id: string; person_id: string; paid_on: string; amount: number; method: string | null; reference: string | null; note: string | null; owner_draw?: boolean };
type Panel = null | { type: 'person'; person?: Person } | { type: 'work'; personId?: string } | { type: 'payout'; personId?: string };

const $ = (n: number | null | undefined) => `$${Number(n || 0).toFixed(2)}`;
const input = 'w-full bg-gray-800 border border-gray-700 text-white text-sm px-3 py-2.5 outline-none focus:border-red-600 min-w-0';
const label = 'block text-gray-500 text-xs font-bold uppercase tracking-widest mb-1';
const fmtDay = (ymd: string) => { const [y, m, d] = ymd.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }); };
const jobLabel = (j: Job) => `${`${j.fname} ${j.lname}`.trim() || 'Job'} · ${j.vehicle || 'vehicle?'}`;

export function HelperPay() {
  const [data, setData] = useState<{ people: Person[]; entries: Entry[]; payouts: Payout[] } | null>(null);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [error, setError] = useState('');
  const [panel, setPanel] = useState<Panel>(null);
  const [filter, setFilter] = useState<string>('all');
  const today = phoenixYmd(new Date());
  const year = today.slice(0, 4);
  const month = today.slice(0, 7);

  const load = useCallback(async () => {
    try { setData(await adminPost('pay-data')); setError(''); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }, []);
  useEffect(() => { void load(); getAllJobs().then(setJobs, () => {}); }, [load]);

  const people = data?.people || [];
  const rows = useMemo(() => balances(people, data?.entries || [], data?.payouts || [], year), [people, data, year]);
  const jobById = useMemo(() => new Map(jobs.map(j => [j.id, j])), [jobs]);
  const nameOf = (id: string) => people.find(p => p.id === id)?.name || 'Unknown';
  const ownerRow = rows.find(r => r.person.role === 'owner') || null;
  const team = rows.filter(r => r.person.role !== 'owner');
  const owedTotal = team.reduce((s, r) => s + Math.max(0, r.owed), 0);
  const teamPayouts = (data?.payouts || []).filter(p => !p.owner_draw);
  const paidMonth = teamPayouts.filter(p => p.paid_on.startsWith(month)).reduce((s, p) => s + Number(p.amount), 0);
  const paidYear = teamPayouts.filter(p => p.paid_on.startsWith(year)).reduce((s, p) => s + Number(p.amount), 0);
  const ownerWeeks = ownerRow ? weeklySummary(ownerRow.person.id, data?.entries || [], data?.payouts || [], today, 6) : [];
  // Labor hours on this week's jobs (Mon–Sun, by job date), from the estimate/invoice hours.
  const weekJobs = useMemo(() => {
    const from = addDaysYmd(today, -((new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7));
    return jobs.filter(j => !j.dateTbd && j.jobStatus !== 'CANCELLED' && j.date >= from && j.date <= addDaysYmd(from, 6)).map(j => ({ j, hours: jobLaborHours(j.lineItems) })).filter(x => x.hours > 0);
  }, [jobs, today]);
  const weekJobHours = cents(weekJobs.reduce((s, x) => s + x.hours, 0));

  const activity = useMemo(() => {
    const list = [
      ...(data?.entries || []).map(e => ({ kind: 'entry' as const, date: e.work_date, id: e.id, person: e.person_id, amount: Number(e.amount), e })),
      ...(data?.payouts || []).map(p => ({ kind: 'payout' as const, date: p.paid_on, id: p.id, person: p.person_id, amount: -Number(p.amount), p })),
    ].filter(x => filter === 'all' || x.person === filter);
    return list.sort((a, b) => b.date.localeCompare(a.date)).slice(0, 150);
  }, [data, filter]);

  async function remove(kind: 'entry' | 'payout', id: string, what: string) {
    if (!window.confirm(`Delete ${what}? This can't be undone.`)) return;
    try { await adminPost(kind === 'entry' ? 'pay-entry-delete' : 'pay-payout-delete', { id }); await load(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }

  if (error && !data) return <div className="border border-amber-800 text-amber-300 text-sm p-4">{error}</div>;
  if (!data) return <div className="text-gray-500 text-sm py-8 text-center">Loading helper pay…</div>;

  return (
    <div className="space-y-6">
      {error && <div className="border border-red-800 text-red-300 text-sm p-3" role="alert">{error}</div>}

      <div className="grid grid-cols-3 gap-3">
        {[['Team owed', owedTotal, owedTotal > 0 ? 'text-amber-400' : 'text-white'], ['Team paid this month', paidMonth, 'text-white'], [`Team paid in ${year}`, paidYear, 'text-white']].map(([l, v, c]) => (
          <div key={l as string} className="bg-gray-900 border border-gray-800 p-3 sm:p-4">
            <div className={`text-lg sm:text-2xl font-black tabular-nums ${c}`}>{$(v as number)}</div>
            <div className="text-gray-500 text-xs font-bold uppercase tracking-wider">{l}</div>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => setPanel({ type: 'work' })} disabled={!people.length} className="bg-red-600 hover:bg-red-700 disabled:opacity-40 text-white text-xs font-bold uppercase tracking-widest px-4 py-3">+ Log work</button>
        <button type="button" onClick={() => setPanel({ type: 'payout' })} disabled={!people.length} className="border border-gray-600 text-gray-200 hover:border-white disabled:opacity-40 text-xs font-bold uppercase tracking-widest px-4 py-3">💸 Record payment</button>
        <button type="button" onClick={() => setPanel({ type: 'person' })} className="border border-gray-700 text-gray-400 hover:text-white text-xs font-bold uppercase tracking-widest px-4 py-3 sm:ml-auto">+ Add person</button>
      </div>

      {panel?.type === 'person' && <PersonForm person={panel.person} hasOwner={!!ownerRow && ownerRow.person.id !== panel.person?.id} onClose={() => setPanel(null)} onSaved={async () => { setPanel(null); await load(); }} />}
      {panel?.type === 'work' && <WorkForm people={people.filter(p => p.active)} personId={panel.personId} jobs={jobs} today={today} onClose={() => setPanel(null)} onSaved={async () => { setPanel(null); await load(); }} />}
      {panel?.type === 'payout' && <PayoutForm people={people} rows={rows} personId={panel.personId} today={today} onClose={() => setPanel(null)} onSaved={async () => { setPanel(null); await load(); }} />}

      {ownerRow ? (
        <div className="bg-gray-900 border border-emerald-900/60 p-4">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="text-white font-bold truncate">{ownerRow.person.name} <span className="text-emerald-400 text-xs font-bold uppercase tracking-wider">· You</span></div>
              <div className="text-gray-500 text-xs">{ownerRow.person.hourly_rate != null ? `${$(ownerRow.person.hourly_rate)}/hr` : 'Set your hourly rate (Edit)'} · owner pay (not an expense)</div>
            </div>
            <button type="button" onClick={() => setPanel({ type: 'person', person: ownerRow.person as Person })} className="text-gray-500 hover:text-white text-xs underline flex-shrink-0">Edit</button>
          </div>
          <div className="grid grid-cols-3 gap-2 mt-3">
            <div><div className="text-xl font-black text-white tabular-nums">{ownerWeeks[0]?.hours ?? 0}</div><div className="text-gray-500 text-xs font-bold uppercase tracking-wider">Hours this week</div></div>
            <div><div className="text-xl font-black text-white tabular-nums">{$(ownerWeeks[0]?.earned)}</div><div className="text-gray-500 text-xs font-bold uppercase tracking-wider">Earned this week</div></div>
            <div><div className={`text-xl font-black tabular-nums ${ownerRow.owed > 0 ? 'text-amber-400' : 'text-white'}`}>{$(Math.max(0, ownerRow.owed))}</div><div className="text-gray-500 text-xs font-bold uppercase tracking-wider">Not paid yet</div></div>
          </div>
          <div className="text-gray-400 text-xs mt-2">Labor hours on this week's jobs: <b className="text-white tabular-nums">{weekJobHours}</b>{weekJobs.length ? ` (${weekJobs.map(x => `${jobLabel(x.j)} ${x.hours}h`).join(', ')})` : ' (set hours on a job\'s labor line)'}</div>
          <div className="flex gap-2 mt-3">
            <button type="button" onClick={() => setPanel({ type: 'work', personId: ownerRow.person.id })} className="flex-1 border border-gray-700 text-gray-200 hover:border-red-600 text-xs font-bold uppercase tracking-widest py-2.5">Log my hours</button>
            <button type="button" onClick={() => setPanel({ type: 'payout', personId: ownerRow.person.id })} disabled={!(ownerRow.owed > 0)} className="flex-1 bg-red-600 hover:bg-red-700 disabled:opacity-40 text-white text-xs font-bold uppercase tracking-widest py-2.5">Pay myself {ownerRow.owed > 0 ? $(ownerRow.owed) : ''}</button>
          </div>
          <details className="mt-3">
            <summary className="cursor-pointer text-gray-400 text-xs font-bold uppercase tracking-widest">Last 6 weeks (Mon–Sun)</summary>
            <table className="w-full text-sm mt-2">
              <thead><tr className="text-gray-500 text-xs uppercase tracking-wider"><th className="text-left font-bold py-1">Week of</th><th className="text-right font-bold">Hours</th><th className="text-right font-bold">Earned</th><th className="text-right font-bold">Paid</th></tr></thead>
              <tbody>{ownerWeeks.map(w => (
                <tr key={w.start} className="border-t border-gray-800"><td className="py-1.5 text-gray-300">{fmtDay(w.start)}</td><td className="text-right tabular-nums text-gray-300">{w.hours}</td><td className="text-right tabular-nums text-gray-300">{$(w.earned)}</td><td className="text-right tabular-nums text-emerald-400">{w.paid ? $(w.paid) : '—'}</td></tr>
              ))}</tbody>
            </table>
          </details>
        </div>
      ) : (
        <button type="button" onClick={() => setPanel({ type: 'person', person: { role: 'owner' } as Person })} className="w-full text-left bg-gray-900 border border-dashed border-gray-700 hover:border-emerald-700 p-4 text-sm text-gray-400">
          <span className="text-white font-bold">+ Add yourself</span> to log your labor hours and pay yourself weekly (hours × your rate).
        </button>
      )}

      {!team.length ? (
        <div className="bg-gray-900 border border-gray-800 p-5 text-sm text-gray-400 space-y-2">
          <div className="text-white font-bold">Add your team</div>
          <div>Tap <b className="text-white">+ Add person</b>, pick Contractor or Employee, enter how you pay them (e.g. Venmo @name) and their usual rate. Then log work after each job and record each payment.</div>
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          {team.map(r => (
            <div key={r.person.id} className={`bg-gray-900 border p-4 ${r.person.active ? 'border-gray-800' : 'border-gray-900 opacity-60'}`}>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-white font-bold truncate">{r.person.name}{!r.person.active && <span className="text-gray-500 font-normal"> · inactive</span>} <span className="text-gray-500 text-xs font-bold uppercase tracking-wider">· {r.person.role === 'employee' ? 'Employee' : 'Contractor'}</span></div>
                  <div className="text-gray-500 text-xs truncate">{[r.person.hourly_rate != null ? `${$(r.person.hourly_rate)}/hr` : '', r.person.job_rate != null ? `${$(r.person.job_rate)}/job` : '', r.person.pay_method || ''].filter(Boolean).join(' · ') || 'No rates set'}</div>
                </div>
                <button type="button" onClick={() => setPanel({ type: 'person', person: r.person as Person })} className="text-gray-500 hover:text-white text-xs underline flex-shrink-0">Edit</button>
              </div>
              <div className="flex items-end justify-between mt-3">
                <div>
                  <div className={`text-2xl font-black tabular-nums ${r.owed > 0 ? 'text-amber-400' : r.owed < 0 ? 'text-cyan-400' : 'text-white'}`}>{$(Math.abs(r.owed))}</div>
                  <div className="text-gray-500 text-xs font-bold uppercase tracking-wider">{r.owed > 0 ? 'You owe' : r.owed < 0 ? 'Paid ahead' : 'All paid up'}</div>
                </div>
                <div className="text-right text-xs text-gray-500">Paid in {year}: <span className="text-gray-300 tabular-nums">{$(r.paidYear)}</span></div>
              </div>
              {r.needs1099 && <div className="text-amber-400 text-xs mt-2">Paid {$(NEC_THRESHOLD)}+ this year: you'll likely need to send them a 1099-NEC (ask your tax preparer).</div>}
              {r.person.active && (
                <div className="flex gap-2 mt-3">
                  <button type="button" onClick={() => setPanel({ type: 'work', personId: r.person.id })} className="flex-1 border border-gray-700 text-gray-200 hover:border-red-600 text-xs font-bold uppercase tracking-widest py-2">Log work</button>
                  <button type="button" onClick={() => setPanel({ type: 'payout', personId: r.person.id })} className="flex-1 border border-gray-700 text-gray-200 hover:border-red-600 text-xs font-bold uppercase tracking-widest py-2">Pay</button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {activity.length > 0 && (
        <div>
          <div className="flex items-center justify-between gap-2 mb-2">
            <div className="text-gray-500 text-xs font-bold uppercase tracking-widest">History</div>
            {people.length > 1 && (
              <select value={filter} onChange={e => setFilter(e.target.value)} aria-label="Show history for" className="bg-gray-900 border border-gray-700 text-gray-300 text-xs px-2 py-1.5">
                <option value="all">Everyone</option>
                {people.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            )}
          </div>
          <div className="divide-y divide-gray-800 border border-gray-800 bg-gray-900">
            {activity.map(a => {
              const job = a.kind === 'entry' && a.e.booking_id ? jobById.get(a.e.booking_id) : null;
              const what = a.kind === 'entry'
                ? `${a.e.kind === 'hours' ? `${a.e.hours} hr × ${$(a.e.rate)}` : PAY_KINDS[a.e.kind]}${job ? ` · ${jobLabel(job)}` : a.e.booking_id ? ' · job' : ''}${a.e.note ? ` · ${a.e.note}` : ''}`
                : `${a.p.owner_draw ? 'Owner pay' : 'Paid'}${a.p.method ? ` by ${a.p.method}` : ''}${a.p.reference ? ` · ${a.p.reference}` : ''}${a.p.note ? ` · ${a.p.note}` : ''}`;
              return (
                <div key={`${a.kind}-${a.id}`} className="flex items-center gap-3 px-3 py-2.5 text-sm">
                  <span className="text-gray-500 text-xs w-20 flex-shrink-0">{fmtDay(a.date)}</span>
                  <span className="min-w-0 flex-1">
                    <span className="text-white">{nameOf(a.person)}</span>
                    <span className="block text-gray-500 text-xs truncate">{what}</span>
                  </span>
                  <span className={`tabular-nums font-bold ${a.kind === 'entry' ? 'text-amber-400' : 'text-emerald-400'}`}>{a.kind === 'entry' ? `+${$(a.amount)}` : `−${$(-a.amount)}`}</span>
                  <button type="button" onClick={() => remove(a.kind, a.id, a.kind === 'entry' ? 'this work entry' : 'this payment')} aria-label="Delete" className="text-gray-600 hover:text-red-400 px-1">×</button>
                </div>
              );
            })}
          </div>
          <div className="text-gray-600 text-xs mt-2"><span className="text-amber-400">+ amber</span> = earned (you owe it) · <span className="text-emerald-400">− green</span> = paid. Payments lower net profit on the day you paid them.</div>
        </div>
      )}

      <details className="bg-gray-900 border border-gray-800 p-4 text-sm text-gray-400">
        <summary className="cursor-pointer text-white font-bold">How does pay work here?</summary>
        <div className="mt-3 space-y-2 leading-relaxed">
          <div><b className="text-white">Your own pay</b>: log your labor hours (per day or per job), and each week pay yourself what you earned at your rate. As a single-owner LLC that's <b className="text-white">owner pay</b> (in tax terms, a draw): it does not lower net profit, no tax is withheld, and it's kept separate from your Owner's Equity ledger, which is only money you put in and got back. You pay income tax on the business profit, so keep setting aside your tax reserve (the Pay tab estimates it).</div>
          <div><b className="text-white">Employees (W-2)</b> need real payroll with tax withholding (Gusto, QuickBooks Payroll…). This page tracks their hours and pay; it doesn't withhold taxes.</div>
          <div><b className="text-white">Hourly</b> is the simplest and fairest for someone who comes along to help: log the hours after each job and pay the total.</div>
          <div><b className="text-white">Flat per job</b> (e.g. $40 a job) is easier if jobs are similar in length; set a per-job rate and pick the job.</div>
          <div>Someone who helps now and then and isn't on a payroll is usually paid as an <b className="text-white">independent contractor</b>: no tax is withheld, they report it on their own taxes. Have them fill out a W-9 once. If you pay one person {$(NEC_THRESHOLD)} or more in a year (2026 rule), you send them a 1099-NEC by January 31. If you control their schedule and how they work like a regular employee, ask a tax preparer whether they should be on payroll instead.</div>
          <div>Paying by Venmo from Bluevine: record the payment here with the same amount and date, and the Money tab counts that Venmo as helper pay instead of "paid yourself back".</div>
        </div>
      </details>
    </div>
  );
}

function Shell({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div className="bg-gray-900 border border-red-900/60 p-4 space-y-3">
      <div className="flex items-center justify-between"><div className="text-white font-bold">{title}</div><button type="button" onClick={onClose} className="text-gray-500 hover:text-white text-sm" aria-label="Close">✕</button></div>
      {children}
    </div>
  );
}

function useSave(onSaved: () => void) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const run = async (action: string, args: Record<string, unknown>) => {
    setBusy(true); setErr('');
    try { await adminPost(action, args); onSaved(); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); }
    setBusy(false);
  };
  return { busy, err, run };
}

function PersonForm({ person, hasOwner, onClose, onSaved }: { person?: Person; hasOwner: boolean; onClose: () => void; onSaved: () => void }) {
  const editing = !!person?.id;
  const [f, setF] = useState({ role: (person?.role || 'contractor') as Role, name: person?.name || '', pay_method: person?.pay_method || '', phone: person?.phone || '', hourly_rate: person?.hourly_rate != null ? String(person.hourly_rate) : '', job_rate: person?.job_rate != null ? String(person.job_rate) : '', notes: person?.notes || '', active: person?.active ?? true });
  const { busy, err, run } = useSave(onSaved);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: k === 'active' ? e.target.checked : e.target.value });
  return (
    <Shell title={editing ? `Edit ${person!.name}` : f.role === 'owner' ? 'Add yourself' : 'Add a person'} onClose={onClose}>
      <label className="block"><span className={label}>Role</span>
        <select className={input} value={f.role} onChange={e => setF({ ...f, role: e.target.value as Role })}>
          {(Object.keys(ROLES) as Role[]).filter(r => r !== 'owner' || !hasOwner).map(r => <option key={r} value={r}>{ROLES[r]}</option>)}
        </select></label>
      {f.role === 'owner' && <div className="text-gray-500 text-xs">Your pay for your work never lowers net profit, and it's tracked apart from money you put in and got back. Set your hourly rate below.</div>}
      {f.role === 'employee' && <div className="text-amber-400/80 text-xs">Employees need real payroll with tax withholding (Gusto, QuickBooks Payroll…). This tracks their hours and pay only.</div>}
      <div className="grid gap-3 sm:grid-cols-2">
        <label><span className={label}>Name</span><input className={input} value={f.name} onChange={set('name')} placeholder="First and last name" /></label>
        <label><span className={label}>How you pay them</span><input className={input} value={f.pay_method} onChange={set('pay_method')} placeholder="Venmo @name" /></label>
        <label><span className={label}>Hourly rate (optional)</span><input className={input} inputMode="decimal" value={f.hourly_rate} onChange={set('hourly_rate')} placeholder="20.00" /></label>
        <label><span className={label}>Per-job rate (optional)</span><input className={input} inputMode="decimal" value={f.job_rate} onChange={set('job_rate')} placeholder="40.00" /></label>
        <label><span className={label}>Phone (optional)</span><input className={input} inputMode="tel" value={f.phone} onChange={set('phone')} /></label>
        <label><span className={label}>Notes (optional)</span><input className={input} value={f.notes} onChange={set('notes')} placeholder="W-9 received Oct 2026" /></label>
      </div>
      {editing && f.role !== 'owner' && <label className="flex items-center gap-2 text-sm text-gray-400"><input type="checkbox" checked={f.active} onChange={set('active')} /> Still helping (uncheck to hide from new entries)</label>}
      {err && <div className="text-red-400 text-sm" role="alert">{err}</div>}
      <button type="button" disabled={busy || !f.name.trim()} onClick={() => run('pay-person-save', { id: person?.id, fields: f })} className="w-full bg-red-600 hover:bg-red-700 disabled:opacity-40 text-white text-xs font-bold uppercase tracking-widest py-3">{busy ? 'Saving…' : 'Save'}</button>
    </Shell>
  );
}

function WorkForm({ people, personId, jobs, today, onClose, onSaved }: { people: Person[]; personId?: string; jobs: Job[]; today: string; onClose: () => void; onSaved: () => void }) {
  const [pid, setPid] = useState(personId || people[0]?.id || '');
  const person = people.find(p => p.id === pid);
  const [date, setDate] = useState(today);
  const [kind, setKind] = useState<keyof typeof PAY_KINDS>(person?.hourly_rate != null || person?.job_rate == null ? 'hours' : 'job');
  const [hours, setHours] = useState('');
  const [rate, setRate] = useState(person?.hourly_rate != null ? String(person.hourly_rate) : '');
  const [amount, setAmount] = useState(person?.job_rate != null ? String(person.job_rate) : '');
  const [bookingId, setBookingId] = useState('');
  const [note, setNote] = useState('');
  const { busy, err, run } = useSave(onSaved);
  useEffect(() => { setRate(person?.hourly_rate != null ? String(person.hourly_rate) : ''); setAmount(person?.job_rate != null ? String(person.job_rate) : ''); }, [pid]); // eslint-disable-line react-hooks/exhaustive-deps

  // Jobs that day first, then the 3 days either side — the one they helped on is almost always there.
  const nearby = useMemo(() => jobs.filter(j => !j.dateTbd && j.date >= addDaysYmd(date, -3) && j.date <= addDaysYmd(date, 3) && j.jobStatus !== 'CANCELLED')
    .sort((a, b) => Number(b.date === date) - Number(a.date === date) || a.date.localeCompare(b.date)), [jobs, date]);
  useEffect(() => { const same = nearby.filter(j => j.date === date); setBookingId(same.length === 1 ? same[0].id : ''); }, [date, nearby]);
  // Picking a job fills in the hours from its labor lines (still editable).
  const jobHours = jobLaborHours(jobs.find(j => j.id === bookingId)?.lineItems);
  useEffect(() => { if (jobHours > 0) setHours(String(jobHours)); }, [bookingId]); // eslint-disable-line react-hooks/exhaustive-deps
  const total = kind === 'hours' ? entryAmount({ kind, hours: Number(hours), rate: Number(rate) }) : cents(amount);

  return (
    <Shell title="Log work" onClose={onClose}>
      <div className="grid gap-3 sm:grid-cols-2">
        <label><span className={label}>Who</span>
          <select className={input} value={pid} onChange={e => setPid(e.target.value)}>{people.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        <label><span className={label}>Day</span><input type="date" className={input} value={date} max={addDaysYmd(today, 1)} onChange={e => setDate(e.target.value)} /></label>
        <label className="sm:col-span-2"><span className={label}>Job they helped on</span>
          <select className={input} value={bookingId} onChange={e => setBookingId(e.target.value)}>
            <option value="">No specific job</option>
            {nearby.map(j => <option key={j.id} value={j.id}>{j.date === date ? '' : `${fmtDay(j.date)} · `}{jobLabel(j)}{j.time ? ` · ${j.time}` : ''}</option>)}
          </select></label>
      </div>
      <div className="grid grid-cols-3 border border-gray-700" role="radiogroup" aria-label="Pay type">
        {(Object.keys(PAY_KINDS) as (keyof typeof PAY_KINDS)[]).map(k => (
          <button key={k} type="button" role="radio" aria-checked={kind === k} onClick={() => setKind(k)} className={`py-2.5 text-xs font-bold uppercase tracking-wider ${kind === k ? 'bg-red-600 text-white' : 'text-gray-400'}`}>{PAY_KINDS[k]}</button>
        ))}
      </div>
      {kind === 'hours' ? (
        <div className="grid grid-cols-2 gap-3">
          <label><span className={label}>Hours{jobHours > 0 ? ` (job: ${jobHours})` : ''}</span><input className={input} inputMode="decimal" value={hours} onChange={e => setHours(e.target.value)} placeholder="2.5" autoFocus /></label>
          <label><span className={label}>Rate per hour</span><input className={input} inputMode="decimal" value={rate} onChange={e => setRate(e.target.value)} placeholder="20.00" /></label>
        </div>
      ) : (
        <label><span className={label}>Amount</span><input className={input} inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)} placeholder="40.00" autoFocus /></label>
      )}
      <label><span className={label}>Note (optional)</span><input className={input} value={note} onChange={e => setNote(e.target.value)} placeholder="Held the light, ran for parts…" /></label>
      {err && <div className="text-red-400 text-sm" role="alert">{err}</div>}
      <button type="button" disabled={busy || !pid || !(total > 0)} onClick={() => run('pay-entry-add', { fields: { person_id: pid, work_date: date, kind, hours, rate, amount, booking_id: bookingId || null, note } })}
        className="w-full bg-red-600 hover:bg-red-700 disabled:opacity-40 text-white text-xs font-bold uppercase tracking-widest py-3">{busy ? 'Saving…' : `Save · ${$(total)} earned`}</button>
    </Shell>
  );
}

function PayoutForm({ people, rows, personId, today, onClose, onSaved }: { people: Person[]; rows: ReturnType<typeof balances>; personId?: string; today: string; onClose: () => void; onSaved: () => void }) {
  const owedOf = (id: string) => Math.max(0, rows.find(r => r.person.id === id)?.owed || 0);
  const [pid, setPid] = useState(personId || rows.find(r => r.owed > 0)?.person.id || people[0]?.id || '');
  const [amount, setAmount] = useState(() => { const o = owedOf(personId || rows.find(r => r.owed > 0)?.person.id || ''); return o ? o.toFixed(2) : ''; });
  const [date, setDate] = useState(today);
  const methodFor = (id: string) => {
    const m = people.find(p => p.id === id)?.pay_method || 'venmo';
    return /venmo/i.test(m) ? 'Venmo' : /zelle/i.test(m) ? 'Zelle' : /cash/i.test(m) ? 'Cash' : /check/i.test(m) ? 'Check' : /sofi|bank|transfer|ach/i.test(m) ? 'Bank transfer' : 'Other';
  };
  const [method, setMethod] = useState(() => methodFor(pid));
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  const { busy, err, run } = useSave(onSaved);
  const choose = (id: string) => { setPid(id); const o = owedOf(id); setAmount(o ? o.toFixed(2) : ''); setMethod(methodFor(id)); };
  const toOwner = people.find(p => p.id === pid)?.role === 'owner';
  return (
    <Shell title={toOwner ? 'Pay yourself' : 'Record a payment'} onClose={onClose}>
      <div className="grid gap-3 sm:grid-cols-2">
        <label><span className={label}>Paid to</span>
          <select className={input} value={pid} onChange={e => choose(e.target.value)}>{people.map(p => <option key={p.id} value={p.id}>{p.name}{owedOf(p.id) ? ` (owed ${$(owedOf(p.id))})` : ''}</option>)}</select></label>
        <label><span className={label}>Amount</span><input className={input} inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)} placeholder="0.00" /></label>
        <label><span className={label}>Day you paid</span><input type="date" className={input} value={date} max={today} onChange={e => setDate(e.target.value)} /></label>
        <label><span className={label}>How</span>
          <select className={input} value={method} onChange={e => setMethod(e.target.value)}>{PAYOUT_METHODS.map(m => <option key={m}>{m}</option>)}</select></label>
        <label className="sm:col-span-2"><span className={label}>Note (optional)</span><input className={input} value={note} onChange={e => setNote(e.target.value)} placeholder="Week of Oct 6" /></label>
      </div>
      {method === 'Venmo' && <label><span className={label}>Venmo note or ID (optional)</span><input className={input} value={reference} onChange={e => setReference(e.target.value)} /></label>}
      <div className="text-gray-500 text-xs">{toOwner
        ? "Recorded as owner pay for your work — not an expense, and separate from money you put in and got back. Use the same amount as the transfer so the Money tab matches it."
        : 'This lowers net profit on the day you paid. If the Venmo went out from Bluevine, use the same amount and the Money tab will match it.'}</div>
      {err && <div className="text-red-400 text-sm" role="alert">{err}</div>}
      <button type="button" disabled={busy || !pid || !(Number(amount) > 0)} onClick={() => run('pay-payout-add', { fields: { person_id: pid, paid_on: date, amount, method, reference, note } })}
        className="w-full bg-red-600 hover:bg-red-700 disabled:opacity-40 text-white text-xs font-bold uppercase tracking-widest py-3">{busy ? 'Saving…' : toOwner ? `Pay myself ${$(Number(amount) || 0)}` : `Record ${$(Number(amount) || 0)} paid`}</button>
    </Shell>
  );
}

// /admin/pay on its own: same PIN as /admin (Cloudflare Access already guards /admin/*).
export default function HelperPayPage({ Gate }: { Gate: React.ComponentType<{ onUnlock: () => void }> }) {
  const [unlocked, setUnlocked] = useState(() => { try { return sessionStorage.getItem('gg_admin_auth') === '1'; } catch { return false; } });
  const [theme, setTheme] = useAtTheme();
  if (!unlocked) return <Gate onUnlock={() => setUnlocked(true)} />;
  return (
    <div className="at min-h-screen" style={{ paddingTop: 'env(safe-area-inset-top)' }}>
      <header className="at-top">
        <a href="/admin" className="at-btn at-btn-sm"><ArrowLeft /> Admin</a>
        <div className="at-crumb"><span className="at-ico" style={{ background: '#d97706' }}><HardHat /></span>Team &amp; pay</div>
        <div className="at-top-r"><ThemeToggle theme={theme} onChange={setTheme} /></div>
      </header>
      <div className="at-body at-body-narrow">
        <HelperPay />
      </div>
    </div>
  );
}
