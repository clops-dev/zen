import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Alert, Section } from '@/components/ui/page';
import { useAuth } from '@/hooks/useAuth';
import { api, errorMessage, type DailyUsage } from '@/lib/api';
import { getCreditUsage } from '@/lib/credit-usage';
import { dailySeries, type Day } from '@/lib/usage';
import { formatDay, formatTokens } from '@/lib/utils';

const RANGES = [7, 30, 90];

const Chart = ({ days, paid }: { days: Day[]; paid: boolean }) => {
  const [at, setAt] = useState<number | null>(null);
  const top = Math.max(1, ...days.map((d) => d.requests));
  const shown = at === null ? null : days[at];
  return (
    <div>
      <p className="h-6 text-fg-muted" aria-hidden="true">
        {shown && <>{formatDay(shown.date)}: <span className="text-fg font-medium">{shown.requests} requests</span>, {formatTokens(shown.tokens)} tokens{paid && `, $${shown.cost.toFixed(2)}`}</>}
      </p>
      <div className="flex h-48 mt-2 border-b border-line-strong" onMouseLeave={() => setAt(null)} aria-hidden="true">
        {days.map((day, i) => (
          <div key={day.date} onMouseEnter={() => setAt(i)} onClick={() => setAt(i)} className="flex-1 h-full flex items-end px-px sm:px-[2px]">
            <div className={`w-full ${at === i ? 'bg-fg' : 'bg-brand'}`} style={{ height: `${(day.requests / top) * 100}%`, minHeight: day.requests ? 3 : 0 }} />
          </div>
        ))}
      </div>
      <div className="flex justify-between mt-2 text-[15px] text-fg-muted" aria-hidden="true"><span>{formatDay(days[0]!.date)}</span><span>Today</span></div>
      <details className="mt-5">
        <summary className="cursor-pointer w-fit font-medium hover:underline underline-offset-4">Show each day</summary>
        <div className="overflow-x-auto">
          <table className="w-full mt-3 text-[15px] tabular-nums">
            <thead>
              <tr className="text-fg-muted text-right">
                <th className="font-medium py-2 text-left">Day</th><th className="font-medium">Requests</th><th className="font-medium">Tokens</th>{paid && <th className="font-medium">Cost</th>}
              </tr>
            </thead>
            <tbody>
              {days.filter((day) => day.requests).reverse().map((day) => (
                <tr key={day.date} className="border-t border-line text-right">
                  <td className="py-2.5 text-left">{formatDay(day.date)}</td><td>{day.requests.toLocaleString()}</td><td>{formatTokens(day.tokens)}</td>{paid && <td>${day.cost.toFixed(2)}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
};

export const DashboardPage = () => {
  const { user, refresh } = useAuth();
  const [range, setRange] = useState(30);
  const [rows, setRows] = useState<DailyUsage[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [usage] = await Promise.all([api.getDailyUsage(range), refresh()]);
      setRows(usage);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [range, refresh]);

  useEffect(() => {
    load();
    const timer = window.setInterval(load, 30_000);
    return () => window.clearInterval(timer);
  }, [load]);

  if (!user) return null;

  const paid = user.balance_visible === true || user.has_purchased_credits === true;
  const usage = getCreditUsage({
    totalCredits: user.total_credits_purchased ?? 0,
    usedCredits: user.total_usage_cost ?? 0,
    remainingCredits: user.remaining_credits ?? 0,
    paid,
  });
  const low = paid && usage.percentage >= 80;
  const days = rows && dailySeries(rows, range);
  const requests = days?.reduce((sum, day) => sum + day.requests, 0) ?? 0;

  return (
    <>
      <h1 className="text-xl text-fg-muted">{paid ? 'Your balance' : 'Your account'}</h1>
      <div className="mt-1 flex flex-wrap items-end justify-between gap-x-8 gap-y-5">
        <div>
          <p className="text-5xl sm:text-7xl font-semibold tracking-tight leading-none">
            {paid ? <>{(user.remaining_credits_dt ?? 0).toFixed(2)}<span className="text-2xl sm:text-3xl ml-2">DT</span></> : (user.trial_status ?? 'Free trial')}
          </p>
          <p className="mt-3 text-fg-muted">{paid ? `$${usage.remainingCredits.toFixed(2)} of AI usage left` : 'Buy a pack to continue after the trial.'}</p>
        </div>
        <Link to="/app/credits" className="btn-main">Buy credits</Link>
      </div>
      {paid && (
        <div className="mt-6 h-2.5 bg-line" role="progressbar" aria-label="Credits used" aria-valuenow={Math.round(usage.percentage)} aria-valuemin={0} aria-valuemax={100}>
          <div className="h-full bg-brand" style={{ width: `${usage.percentage}%` }} />
        </div>
      )}
      {low && <p className="mt-3 text-warn font-medium">You have used {usage.percentage.toFixed(0)}% of your credits.</p>}

      {user.total_requests === 0 && (
        <div className="mt-10 rounded-xl bg-soft p-6 sm:p-8 flex flex-wrap items-center justify-between gap-5">
          <div>
            <h2 className="text-2xl">Install NezCode</h2>
            <p className="mt-1 text-fg-muted">Add it to VS Code, sign in and ask your first question.</p>
          </div>
          <Link to="/app/install" className="btn-line bg-bg">See how</Link>
        </div>
      )}

      <Section
        title="Usage"
        aside={
          <div className="flex gap-1" role="group" aria-label="Period">
            {RANGES.map((n) => (
              <button key={n} type="button" aria-pressed={range === n} onClick={() => setRange(n)} className={`min-h-9 px-3 rounded-lg font-medium ${range === n ? 'bg-fg text-bg' : 'text-fg-muted hover:bg-soft'}`}>{n} days</button>
            ))}
          </div>
        }
      >
        {error && <Alert>{error}</Alert>}
        {!days && !error && <p className="text-fg-muted">Loading</p>}
        {days && requests === 0 && <p className="text-fg-muted">No request in the last {range} days.</p>}
        {days && requests > 0 && <><p className="text-3xl font-semibold tracking-tight">{requests.toLocaleString()} <span className="text-lg font-normal tracking-normal text-fg-muted">requests in {range} days</span></p><Chart days={days} paid={paid} /></>}
      </Section>
    </>
  );
};
