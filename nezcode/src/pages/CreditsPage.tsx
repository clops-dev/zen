import { useCallback, useEffect, useState } from 'react';
import { Input } from '@/components/ui/form';
import { Modal } from '@/components/ui/modal';
import { Alert, PageTitle, Section, Status } from '@/components/ui/page';
import { useAuth } from '@/hooks/useAuth';
import { api, errorMessage, type CreditOptions, type CreditPackage, type CreditTransaction } from '@/lib/api';

const formatDate = (value: string) =>
  new Date(value).toLocaleString('en-GB', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });

const TYPES: Record<CreditTransaction['type'], string> = {
  purchase: 'Purchase',
  admin_grant: 'Credit from support',
  usage: 'AI usage',
  refund: 'Refund',
  adjustment: 'Adjustment',
};

const STATUS: Record<CreditTransaction['status'], { label: string; tone: 'ok' | 'warn' | 'bad' }> = {
  pending: { label: 'Waiting for confirmation', tone: 'warn' },
  completed: { label: 'Done', tone: 'ok' },
  failed: { label: 'Rejected', tone: 'bad' },
  reversed: { label: 'Reversed', tone: 'bad' },
};

export const CreditsPage = () => {
  const { user, refresh } = useAuth();
  const [options, setOptions] = useState<CreditOptions | null>(null);
  const [transactions, setTransactions] = useState<CreditTransaction[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [pack, setPack] = useState<CreditPackage | null>(null);
  const [reference, setReference] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);

  const paid = user?.balance_visible === true || user?.has_purchased_credits === true;

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const [offer, history] = await Promise.all([api.getCreditOptions(), api.getCreditHistory(50), refresh()]);
      setOptions(offer);
      setTransactions(history);
    } catch (err) {
      setLoadError(errorMessage(err));
    }
  }, [refresh]);

  useEffect(() => {
    load();
  }, [load]);

  const open = (choice: CreditPackage) => {
    setPack(choice);
    setReference('');
    setError(null);
    setSent(false);
  };

  const submit = async () => {
    if (!pack) return;
    setBusy(true);
    setError(null);
    try {
      await api.purchaseCredits(pack.dt, reference);
      setSent(true);
      await load();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageTitle title="Credits">
        {paid ? <>You have <strong className="text-fg">{(user?.remaining_credits_dt ?? 0).toFixed(2)} DT</strong>, which is ${(user?.remaining_credits ?? 0).toFixed(2)} of AI usage.</> : <>{user?.trial_status}. Buy a pack to continue after it.</>}
      </PageTitle>

      {loadError && <Alert>{loadError} <button type="button" onClick={load} className="underline ml-2">Try again</button></Alert>}

      {options && (
        <>
          {!options.instructions && <p className="mb-5 px-4 py-3 rounded-lg bg-soft">Purchases are not open yet.</p>}
          <ul className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            {options.packages.map((item) => (
              <li key={item.dt} className="rounded-xl border border-line-strong p-5 last:max-lg:col-span-2">
                <div className="text-4xl font-semibold tracking-tight">{item.dt}<span className="text-lg ml-1">DT</span></div>
                <div className="text-[15px] text-fg-muted mt-1 mb-5">${item.usd} of AI usage</div>
                <button type="button" onClick={() => open(item)} disabled={!options.instructions} aria-label={`Buy ${item.dt} DT`} className="btn-main w-full">Buy</button>
              </li>
            ))}
          </ul>
          <p className="mt-4 text-fg-muted">1 USD of AI usage costs {options.dt_per_usd} DT. No subscription.</p>
        </>
      )}

      <Section title="History">
        {!transactions && <p className="text-fg-muted">{loadError ? 'Not available' : 'Loading'}</p>}
        {transactions?.length === 0 && <p className="text-fg-muted">Nothing yet.</p>}
        {transactions && transactions.length > 0 && (
          <ul>
            {transactions.map((tx) => (
              <li key={tx.id} className="py-3.5 border-b border-line first:pt-0 flex justify-between gap-5">
                <div className="min-w-0">
                  <div className="font-medium">{TYPES[tx.type]}{tx.status !== 'completed' && <>, <Status tone={STATUS[tx.status].tone}>{STATUS[tx.status].label.toLowerCase()}</Status></>}</div>
                  <div className="text-[15px] text-fg-muted break-words">{formatDate(tx.created_at)}{tx.type === 'purchase' && tx.payment_ref && `, reference ${tx.payment_ref}`}</div>
                  {tx.reason && <div className="text-[15px] text-brand-text break-words">{tx.reason}</div>}
                </div>
                <div className="font-semibold tabular-nums whitespace-nowrap">{tx.amount_dt > 0 ? '+' : ''}{Number(tx.amount_dt.toFixed(4))} DT</div>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Modal open={pack !== null} onClose={() => setPack(null)} title={sent ? 'We are checking your payment' : `Buy ${pack?.dt ?? ''} DT`}>
        {sent ? (
          <div className="space-y-5">
            <p>We will add {pack?.dt} DT to your account once the payment is found. You will get an email either way.</p>
            <button type="button" onClick={() => setPack(null)} className="btn-main w-full">Done</button>
          </div>
        ) : (
          <form className="space-y-5" onSubmit={(e) => { e.preventDefault(); submit(); }}>
            <div>
              <h3 className="mb-2">1. Pay {pack?.dt} DT</h3>
              <p className="whitespace-pre-wrap break-words bg-soft rounded-lg p-4">{options?.instructions}</p>
            </div>
            <div>
              <h3 className="mb-2">2. Send us the reference</h3>
              <Input value={reference} onChange={setReference} label="Transfer or receipt number" />
            </div>
            {error && <p role="alert" className="text-brand-text">{error}</p>}
            <button disabled={busy || reference.trim().length < 3} className="btn-main w-full">I have paid</button>
          </form>
        )}
      </Modal>
    </>
  );
};
