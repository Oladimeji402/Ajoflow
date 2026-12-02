'use client';

import React from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { formatNGN, formatDate, isOfficerRole } from '@/lib/cooperatives/types';
import { useCoop } from '@/lib/cooperatives/use-coop';
import { usePayData, useSummary } from '@/lib/cooperatives/use-pay-data';
import { useJson } from '@/lib/cooperatives/use-json';
import { useToast } from '@/components/ui/Toast';
import { Section, Rows, Row, Figure, FigureStrip, KeyValue, Note, Empty } from '@/components/cooperatives/ui';

const primaryBtn = 'inline-flex items-center justify-center rounded-xl bg-brand-primary px-5 py-2.5 text-sm font-semibold text-white hover:bg-brand-primary-hover';

export default function CooperativeOverviewPage() {
    const { id } = useParams<{ id: string }>();
    const { coop } = useCoop(id);
    const officer = coop ? isOfficerRole(coop.myRole) : false;
    const pay = usePayData(id);
    const router = useRouter();
    const { showToast } = useToast();
    const dues = useJson<{ me: string; rows: { userId: string; outstanding: number; periodsBehind: number }[] }>(`/api/coop/${id}/dues`);
    const myDues = dues.data?.rows.find((r) => r.userId === dues.data?.me);
    const leave = async () => {
        if (!window.confirm('Leave this cooperative? Your past payments stay on its record.')) return;
        const res = await fetch(`/api/coop/${id}/leave`, { method: 'POST' });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) { showToast(json.error ?? 'You cannot leave right now.', { type: 'error' }); return; }
        showToast('You left the cooperative.', { type: 'success' });
        router.push('/cooperatives');
    };
    const summary = useSummary(id, officer);
    if (!coop) return null;
    const base = `/cooperatives/${coop.id}`;

    return (
        <div className="space-y-6">
            {officer && (
                <FigureStrip items={[
                    { label: 'Members', value: String(summary.data?.memberCount ?? '–'), sub: summary.data?.pendingCount ? `${summary.data.pendingCount} waiting` : undefined },
                    { label: 'Paid in', value: summary.data ? formatNGN(summary.data.recordedTotal) : '–' },
                    { label: 'Your contributions', value: formatNGN(pay.data?.myTotal ?? 0) },
                    { label: 'Your role', value: ({ admin: 'Admin', co_admin: 'Co-admin', fin_officer: 'Finance', auditor: 'Auditor', member: 'Member' } as Record<string, string>)[coop.myRole] },
                ]} />
            )}

            <Section>
                <Figure
                    label="Your contributions"
                    value={formatNGN(pay.data?.myTotal ?? 0)}
                    note={`${coop.plan.name}: ${formatNGN(coop.plan.amount)} ${coop.plan.frequency.toLowerCase()}, due on the ${coop.plan.dueDay}`}
                />
                <div className="mt-5"><Link href={`${base}/pay`} className={primaryBtn}>Pay now</Link></div>
            </Section>

            {myDues && myDues.outstanding > 0 && (
                <Note tone="warn">You owe {formatNGN(myDues.outstanding)} ({myDues.periodsBehind} period{myDues.periodsBehind === 1 ? '' : 's'} behind). <Link href={`${base}/pay`} className="font-semibold text-brand-primary hover:underline">Pay now</Link></Note>
            )}

            <Section title={officer ? 'Recent payments, all members' : 'Your recent payments'} flush>
                {officer ? (
                    summary.data && summary.data.recent.length > 0 ? (
                        <Rows>
                            {summary.data.recent.map((c) => (
                                <Row key={c.id} className="flex items-center justify-between gap-4">
                                    <div className="min-w-0">
                                        <p className="truncate text-sm font-medium text-brand-navy">{c.member_name}</p>
                                        <p className="text-xs text-slate-500">{c.period_label} · {formatDate(c.created_at)} · {c.reference}</p>
                                    </div>
                                    <p className="text-sm font-semibold tabular-nums text-brand-navy">{formatNGN(Number(c.amount))}</p>
                                </Row>
                            ))}
                        </Rows>
                    ) : <Empty title={summary.loading ? 'Loading…' : 'No payments yet'} />
                ) : pay.data && pay.data.recent.length > 0 ? (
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
                ) : <Empty title={pay.loading ? 'Loading…' : 'No payments yet'} />}
            </Section>

            <Section title="Rules">
                <KeyValue rows={[
                    [coop.plan.name, `${formatNGN(coop.plan.amount)} ${coop.plan.frequency.toLowerCase()}, due on the ${coop.plan.dueDay}`],
                    ['Cooperative account', `${coop.bank.bankName} · ${coop.bank.accountNumber}`],
                ]} />
            </Section>
            {(pay.error || summary.error) && <Note tone="bad">{pay.error || summary.error}</Note>}
            {coop.myRole !== 'admin' && (
                <p className="text-center"><button onClick={() => void leave()} className="text-xs font-medium text-slate-400 hover:text-red-600">Leave this cooperative</button></p>
            )}
        </div>
    );
}
