'use client';

import React, { useState } from 'react';
import { useParams } from 'next/navigation';
import { Button } from '@/components/ui/Button';
import { useToast } from '@/components/ui/Toast';
import { formatNGN, formatDate } from '@/lib/cooperatives/types';
import { useCoop } from '@/lib/cooperatives/use-coop';
import { useJson } from '@/lib/cooperatives/use-json';
import { usePayData } from '@/lib/cooperatives/use-pay-data';
import { Section, Rows, Row, Status, Empty, Note, Select } from '@/components/cooperatives/ui';

type Dispute = { id: string; reason: string; status: 'open' | 'responded' | 'resolved'; createdAt: string; memberId: string; memberName: string; payment: { period_label: string; reference: string; amount: number | string } | null; messages: { id: string; role: string; authorId: string; author: string; body: string; createdAt: string }[] };
type Data = { me: string; rows: Dispute[] };

const REASONS: [string, string][] = [['not_recorded', 'I paid but it is not recorded'], ['wrong_amount', 'The amount is wrong'], ['duplicate', 'I was charged twice'], ['not_mine', 'This payment is not mine'], ['other', 'Something else']];
const REASON_LABEL = Object.fromEntries(REASONS);
const TONE = { open: 'amber', responded: 'blue', resolved: 'green' } as const;
const LABEL = { open: 'Open', responded: 'Answered', resolved: 'Resolved' } as const;
const link = 'text-[13px] font-semibold text-brand-primary hover:underline disabled:text-slate-300 disabled:no-underline';

export default function DisputesPage() {
    const { id } = useParams<{ id: string }>();
    const { showToast } = useToast();
    const { coop } = useCoop(id);
    const { data, error, loading, reload } = useJson<Data>(`/api/coop/${id}/disputes`);
    const pay = usePayData(id);
    const [open, setOpen] = useState(false);
    const [reason, setReason] = useState('');
    const [payment, setPayment] = useState('');
    const [message, setMessage] = useState('');
    const [reply, setReply] = useState<Record<string, string>>({});
    const [busy, setBusy] = useState<string | null>(null);

    const send = async (key: string, body: Record<string, unknown>, ok: string) => {
        setBusy(key);
        try {
            const res = await fetch(`/api/coop/${id}/disputes`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error ?? 'That did not work.');
            showToast(ok, { type: 'success' });
            await reload();
            return true;
        } catch (e) { showToast(e instanceof Error ? e.message : 'That did not work.', { type: 'error' }); return false; }
        finally { setBusy(null); }
    };

    if (!coop) return null;
    const canAnswer = ['admin', 'co_admin', 'fin_officer'].includes(coop.myRole);

    return (
        <div className="space-y-6">
            <Section title="Queries" hint="Raise a question about a payment. Officers must answer, and the whole thread is kept."
                action={<Button size="sm" onClick={() => setOpen((v) => !v)}>{open ? 'Cancel' : 'Raise a query'}</Button>} flush>
                {open && (
                    <div className="space-y-3 border-b border-slate-100 px-5 pb-5">
                        <Select id="d-reason" label="What is wrong?" value={reason} onChange={setReason}><option value="">Choose</option>{REASONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select>
                        <Select id="d-pay" label="Which payment? (optional)" value={payment} onChange={setPayment}>
                            <option value="">Not about a specific payment</option>
                            {(pay.data?.recent ?? []).map((p) => <option key={p.id} value={p.id}>{p.period_label} · {formatNGN(Number(p.amount))} · {p.reference}</option>)}
                        </Select>
                        <textarea value={message} onChange={(e) => setMessage(e.target.value)} rows={3} maxLength={1000} placeholder="Explain what happened" aria-label="Details" className="block w-full rounded-lg border border-brand-border px-3 py-2 text-sm text-brand-navy placeholder:text-slate-400 focus:border-brand-accent focus:outline-none focus:ring-2 focus:ring-brand-accent/20" />
                        <Button className="w-full" disabled={!reason || message.trim().length < 3 || busy !== null} onClick={async () => { if (await send('open', { action: 'open', reason, contributionId: payment || null, message: message.trim() }, 'Query sent to the officers')) { setOpen(false); setReason(''); setPayment(''); setMessage(''); } }}>{busy === 'open' ? 'Sending…' : 'Send query'}</Button>
                    </div>
                )}
                {loading ? <p className="px-5 pb-5 text-sm text-slate-500">Loading…</p> : (data?.rows ?? []).length === 0 ? <Empty title="No queries" body="If a payment looks wrong, raise a query. Your officers are told straight away." /> : (
                    <Rows>
                        {data!.rows.map((d) => {
                            const mine = d.memberId === data!.me;
                            return (
                                <Row key={d.id} className="space-y-3">
                                    <div className="flex items-start justify-between gap-4">
                                        <div className="min-w-0">
                                            <p className="text-sm font-semibold text-brand-navy">{REASON_LABEL[d.reason] ?? d.reason}</p>
                                            <p className="text-xs text-slate-500">{d.memberName}{d.payment ? ` · ${d.payment.period_label} · ${formatNGN(Number(d.payment.amount))}` : ''} · {formatDate(d.createdAt)}</p>
                                        </div>
                                        <Status tone={TONE[d.status]}>{LABEL[d.status]}</Status>
                                    </div>
                                    <ul className="space-y-2 border-l-2 border-slate-100 pl-3">
                                        {d.messages.map((m) => (
                                            <li key={m.id} className="text-[13px]"><p className="font-medium text-brand-navy">{m.author} <span className="font-normal text-slate-400">· {formatDate(m.createdAt)}</span></p><p className="whitespace-pre-wrap text-slate-600">{m.body}</p></li>
                                        ))}
                                    </ul>
                                    {d.status !== 'resolved' && (mine || canAnswer) && (
                                        <div className="space-y-2">
                                            <textarea value={reply[d.id] ?? ''} onChange={(e) => setReply((p) => ({ ...p, [d.id]: e.target.value }))} rows={2} maxLength={1000} placeholder="Write a reply" aria-label="Reply" className="block w-full rounded-lg border border-brand-border px-3 py-2 text-sm text-brand-navy placeholder:text-slate-400 focus:border-brand-accent focus:outline-none focus:ring-2 focus:ring-brand-accent/20" />
                                            <div className="flex items-center gap-5">
                                                <button className={link} disabled={!(reply[d.id] ?? '').trim() || busy !== null} onClick={async () => { if (await send(`r${d.id}`, { action: 'reply', disputeId: d.id, message: (reply[d.id] ?? '').trim() }, 'Reply sent')) setReply((p) => ({ ...p, [d.id]: '' })); }}>Reply</button>
                                                <button className="text-[13px] font-semibold text-slate-500 hover:text-brand-navy disabled:text-slate-300" disabled={busy !== null} onClick={() => void send(`x${d.id}`, { action: 'resolve', disputeId: d.id }, 'Marked resolved')}>Mark resolved</button>
                                            </div>
                                        </div>
                                    )}
                                </Row>
                            );
                        })}
                    </Rows>
                )}
            </Section>
            {coop.myRole === 'auditor' && <Note>As auditor you can read every query but not reply.</Note>}
            {error && <Note tone="bad">{error}</Note>}
        </div>
    );
}
