'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { formatNGN, formatDate } from '@/lib/cooperatives/types';
import { useCoop } from '@/lib/cooperatives/use-coop';
import { usePayData } from '@/lib/cooperatives/use-pay-data';
import { useJson } from '@/lib/cooperatives/use-json';
import { Section, Rows, Row, Note, KeyValue } from '@/components/cooperatives/ui';

const periodLabel = () => new Date().toLocaleDateString('en-NG', { month: 'long', year: 'numeric' });

export default function PayPage() {
    const { id } = useParams<{ id: string }>();
    const { coop } = useCoop(id);
    const pay = usePayData(id);
    const dues = useJson<{ me: string; rows: { userId: string; outstanding: number; periodsBehind: number }[] }>(`/api/coop/${id}/dues`);
    const myDues = dues.data?.rows.find((r) => r.userId === dues.data?.me);

    const [amount, setAmount] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [done, setDone] = useState<{ reference: string; amount: number } | null>(null);
    // One key per intent. A retry of the same attempt reuses it, so a double tap cannot charge twice.
    const [intentKey, setIntentKey] = useState(() => crypto.randomUUID());
    const label = useMemo(periodLabel, []);
    if (!coop) return null;

    const due = coop.plan.amount;
    const value = amount === '' ? due : Number(amount);
    const balance = pay.data?.walletBalance ?? 0;
    const invalid = !Number.isFinite(value) || value <= 0;
    const short = !invalid && value > balance;

    const submit = async () => {
        setBusy(true);
        setError('');
        try {
            const res = await fetch(`/api/coop/${id}/pay`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ amount: value, periodLabel: label, idempotencyKey: intentKey }),
            });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error ?? 'Payment failed.');
            setDone({ reference: json.data.reference, amount: value });
            setIntentKey(crypto.randomUUID());
            setAmount('');
            void pay.reload();
        } catch (e) {
            // The key is kept on failure so a retry of the same payment stays idempotent.
            setError(e instanceof Error ? e.message : 'Payment failed.');
        } finally {
            setBusy(false);
        }
    };

    return (
        <div className="space-y-6">
            <Section title={`Pay for ${label}`} hint="Paid from your AjoFlow wallet, the same way you pay your savings.">
                {done ? (
                    <div className="space-y-4">
                        <div>
                            <p className="text-[13px] text-slate-500">Payment received</p>
                            <p className="mt-0.5 text-[28px] font-semibold leading-none tracking-tight tabular-nums text-brand-navy">{formatNGN(done.amount)}</p>
                            <p className="mt-2 text-[13px] text-slate-500">Reference {done.reference}</p>
                        </div>
                        <div className="flex gap-2">
                            <Button variant="outline" size="sm" onClick={() => setDone(null)}>Pay again</Button>
                            <Link href={`/cooperatives/${coop.id}`} className="inline-flex items-center rounded-xl px-4 py-2 text-sm font-semibold text-brand-primary hover:underline">Back to overview</Link>
                        </div>
                    </div>
                ) : (
                    <div className="space-y-5">
                        <KeyValue rows={[
                            ['Wallet balance', <span key="b" className="tabular-nums">{pay.loading ? '…' : formatNGN(balance)}</span>],
                            ['Contribution due', `${formatNGN(due)} ${coop.plan.frequency.toLowerCase()}`],
                        ]} />
                        <Input label="Amount (₦)" type="number" inputMode="decimal" value={amount === '' ? String(due) : amount} onChange={(e) => setAmount(e.target.value)} />
                        {myDues && myDues.outstanding > 0 && (
                            <p className="text-[13px] text-amber-700">You owe {formatNGN(myDues.outstanding)}. <button type="button" className="font-semibold text-brand-primary hover:underline" onClick={() => setAmount(String(myDues.outstanding))}>Pay all of it</button></p>
                        )}
                        {value > 0 && value < due && <Note tone="warn">This is less than what is due. {formatNGN(due - value)} will stay outstanding.</Note>}
                        {short && (
                            <Note tone="warn">
                                Your wallet has {formatNGN(balance)}. <Link href="/wallet" className="font-semibold text-brand-primary hover:underline">Fund your wallet</Link>, then come back to pay.
                            </Note>
                        )}
                        {error && <Note tone="bad">{error}</Note>}
                        {pay.error && <Note tone="bad">{pay.error}</Note>}
                        <Button className="w-full" onClick={submit} disabled={busy || invalid || short || !pay.data}>
                            {busy ? 'Paying…' : `Pay ${formatNGN(invalid ? 0 : value)} from wallet`}
                        </Button>
                    </div>
                )}
            </Section>

            <Section title="Your payments" flush>
                {pay.data && pay.data.recent.length > 0 ? (
                    <Rows>
                        {pay.data.recent.map((c) => (
                            <Row key={c.id} className="flex items-center justify-between gap-4">
                                <div className="min-w-0">
                                    <p className="truncate text-sm font-medium text-brand-navy">{c.period_label}</p>
                                    <p className="text-xs text-slate-500">{formatDate(c.created_at)} · {c.reference}</p>
                                </div>
                                <p className="text-sm font-semibold tabular-nums text-brand-navy">{formatNGN(Number(c.amount))}</p>
                            </Row>
                        ))}
                    </Rows>
                ) : <p className="px-5 pb-5 text-sm text-slate-500">{pay.loading ? 'Loading…' : 'No payments yet.'}</p>}
            </Section>
        </div>
    );
}
