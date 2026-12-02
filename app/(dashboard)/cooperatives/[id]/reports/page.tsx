'use client';

import React, { useMemo, useState } from 'react';
import { useParams } from 'next/navigation';
import { Button } from '@/components/ui/Button';
import { formatNGN, formatDate, isOfficerRole } from '@/lib/cooperatives/types';
import { useCoop } from '@/lib/cooperatives/use-coop';
import { useJson } from '@/lib/cooperatives/use-json';
import { Section, Rows, Row, FigureStrip, Figure, Note, Empty, Recorded } from '@/components/cooperatives/ui';

type Statement = { cooperative: string; registrationNo: string; member: { name: string; memberNo: string | null; joinedAt: string | null }; rows: { date: string; period: string; reference: string; amount: number }[]; total: number; dues: { outstanding: number; expected: number; periodsBehind: number }; generatedAt: string };
type Report = { rows: { userId: string; name: string; memberNo: string | null; role: string; payments: number; paid: number; expected: number; outstanding: number; periodsBehind: number; lastPaid: string | null }[]; totals: { members: number; paid: number; expected: number; outstanding: number; behind: number }; months: { month: string; amount: number }[]; generatedAt: string };

const PAGE = 10;
const link = 'text-[13px] font-semibold text-brand-primary hover:underline';

function Pager({ page, total, onPage }: { page: number; total: number; onPage: (n: number) => void }) {
    const pages = Math.max(1, Math.ceil(total / PAGE));
    return (
        <div className="flex items-center justify-between gap-3 px-5 py-3 text-xs text-slate-500" data-noprint>
            <span>{total === 0 ? 0 : (page - 1) * PAGE + 1}–{Math.min(page * PAGE, total)} of {total}</span>
            <span className="flex gap-3">
                <button disabled={page <= 1} onClick={() => onPage(page - 1)} className={`${link} disabled:text-slate-300 disabled:no-underline`}>Previous</button>
                <button disabled={page >= pages} onClick={() => onPage(page + 1)} className={`${link} disabled:text-slate-300 disabled:no-underline`}>Next</button>
            </span>
        </div>
    );
}

export default function ReportsPage() {
    const { id } = useParams<{ id: string }>();
    const { coop } = useCoop(id);
    const officer = coop ? isOfficerRole(coop.myRole) : false;
    const mine = useJson<Statement>(`/api/coop/${id}/statement`);
    const report = useJson<Report>(officer ? `/api/coop/${id}/report` : null);
    const [page, setPage] = useState(1);
    const [mp, setMp] = useState(1);
    const rows = useMemo(() => (report.data?.rows ?? []).slice((page - 1) * PAGE, page * PAGE), [report.data, page]);
    const payRows = useMemo(() => (mine.data?.rows ?? []).slice().reverse(), [mine.data]);

    if (!coop) return null;
    return (
        <div className="space-y-6">
            {officer && (
                <>
                    <FigureStrip items={[
                        { label: 'Members', value: String(report.data?.totals.members ?? '–') },
                        { label: 'Paid in', value: report.data ? formatNGN(report.data.totals.paid) : '–' },
                        { label: 'Expected so far', value: report.data ? formatNGN(report.data.totals.expected) : '–' },
                        { label: 'Outstanding', value: report.data ? formatNGN(report.data.totals.outstanding) : '–', sub: report.data ? `${report.data.totals.behind} members behind` : undefined, warn: true },
                    ]} />
                    <Section title="Members and what they owe" hint="Dues are counted from each member's join date and your contribution plan." action={<span className="flex gap-4" data-noprint><a className={link} href={`/api/coop/${id}/report?format=csv`}>Download CSV</a><button className={link} onClick={() => window.print()}>Print</button></span>} flush>
                        {report.loading ? <p className="px-5 pb-5 text-sm text-slate-500">Loading…</p> : (report.data?.rows ?? []).length === 0 ? <Empty title="No members yet" /> : (
                            <>
                                <div className="overflow-x-auto">
                                    <table className="w-full min-w-[640px] text-left text-sm">
                                        <thead><tr className="border-y border-slate-100 text-xs text-slate-500"><th className="px-5 py-2 font-medium">Member</th><th className="py-2 pr-4 text-right font-medium">Payments</th><th className="py-2 pr-4 text-right font-medium">Paid</th><th className="py-2 pr-4 text-right font-medium">Owes</th><th className="py-2 pr-5 font-medium">Last payment</th></tr></thead>
                                        <tbody className="divide-y divide-slate-100">
                                            {rows.map((r) => (
                                                <tr key={r.userId}>
                                                    <td className="px-5 py-3 font-medium text-brand-navy">{r.name}<span className="ml-2 text-xs font-normal text-slate-400">{r.memberNo}</span></td>
                                                    <td className="py-3 pr-4 text-right tabular-nums text-slate-600">{r.payments}</td>
                                                    <td className="py-3 pr-4 text-right font-medium tabular-nums text-brand-navy">{formatNGN(r.paid)}</td>
                                                    <td className={`py-3 pr-4 text-right tabular-nums ${r.outstanding > 0 ? 'font-medium text-amber-600' : 'text-slate-400'}`}>{r.outstanding > 0 ? formatNGN(r.outstanding) : '—'}</td>
                                                    <td className="py-3 pr-5 text-slate-600">{r.lastPaid ? formatDate(r.lastPaid) : '—'}</td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                                <Pager page={page} total={report.data?.rows.length ?? 0} onPage={setPage} />
                            </>
                        )}
                    </Section>
                    {report.data && report.data.months.length > 0 && (
                        <Section title="Paid in, by month" flush>
                            <Rows>{report.data.months.map((m) => <Row key={m.month} className="flex justify-between text-sm"><span className="text-slate-600">{new Date(`${m.month}-01`).toLocaleDateString('en-NG', { month: 'long', year: 'numeric' })}</span><span className="font-semibold tabular-nums text-brand-navy">{formatNGN(m.amount)}</span></Row>)}</Rows>
                        </Section>
                    )}
                    {report.error && <Note tone="bad">{report.error}</Note>}
                </>
            )}

            <Section title="My statement" hint={mine.data ? `${mine.data.cooperative} · generated ${formatDate(mine.data.generatedAt)}` : undefined}
                action={<span className="flex gap-4" data-noprint><a className={link} href={`/api/coop/${id}/statement?format=csv`}>Download CSV</a><button className={link} onClick={() => window.print()}>Print</button></span>}>
                {mine.loading ? <p className="text-sm text-slate-500">Loading…</p> : mine.data ? (
                    <div className="space-y-5">
                        <div className="grid gap-5 sm:grid-cols-2">
                            <Figure label="You have paid" value={formatNGN(mine.data.total)} note={`${mine.data.rows.length} payment${mine.data.rows.length === 1 ? '' : 's'}`} />
                            <Figure label="You owe" value={formatNGN(mine.data.dues.outstanding)} tone={mine.data.dues.outstanding > 0 ? 'warn' : undefined} note={mine.data.dues.outstanding > 0 ? `${mine.data.dues.periodsBehind} period${mine.data.dues.periodsBehind === 1 ? '' : 's'} behind` : 'Up to date'} />
                        </div>
                        {payRows.length === 0 ? <Empty title="No payments yet" /> : (
                            <div className="-mx-5 overflow-x-auto border-t border-slate-100">
                                <table className="w-full min-w-[480px] text-left text-sm">
                                    <thead><tr className="text-xs text-slate-500"><th className="px-5 py-2 font-medium">Date</th><th className="py-2 pr-4 font-medium">Period</th><th className="py-2 pr-4 font-medium">Reference</th><th className="py-2 pr-5 text-right font-medium">Amount</th></tr></thead>
                                    <tbody className="divide-y divide-slate-100">
                                        {payRows.slice((mp - 1) * PAGE, mp * PAGE).map((r) => (
                                            <tr key={r.reference}><td className="whitespace-nowrap px-5 py-3 text-slate-600">{formatDate(r.date)}</td><td className="py-3 pr-4 text-slate-600">{r.period}</td><td className="py-3 pr-4 font-mono text-xs text-slate-500">{r.reference}</td><td className="py-3 pr-5 text-right font-semibold tabular-nums text-brand-navy">{formatNGN(r.amount)}</td></tr>
                                        ))}
                                    </tbody>
                                </table>
                                <Pager page={mp} total={payRows.length} onPage={setMp} />
                            </div>
                        )}
                        <Recorded />
                    </div>
                ) : <Note tone="bad">{mine.error}</Note>}
            </Section>
            <div data-noprint><Button variant="outline" size="sm" onClick={() => window.print()}>Print or save as PDF</Button></div>
        </div>
    );
}
