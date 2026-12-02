'use client';

import React, { useState } from 'react';
import { useParams } from 'next/navigation';
import { formatDate, isOfficerRole } from '@/lib/cooperatives/types';
import { useCoop } from '@/lib/cooperatives/use-coop';
import { useJson } from '@/lib/cooperatives/use-json';
import { Section, Empty, Note } from '@/components/cooperatives/ui';

type Row = { id: number; action: string; detail: Record<string, unknown>; createdAt: string; actor: string; target: string | null };
type Page = { page: number; pageSize: number; total: number; rows: Row[] };

const ROLE: Record<string, string> = { member: 'Member', co_admin: 'Co-admin', fin_officer: 'Financial officer', auditor: 'Auditor', admin: 'Admin' };
function describe(r: Row): string {
    const t = r.target ?? 'someone';
    switch (r.action) {
        case 'created': return `${r.actor} registered the cooperative`;
        case 'invite_code_rotated': return `${r.actor} made a new invite code`;
        case 'join_requested': return `${r.actor} asked to join`;
        case 'join_approved': return `${r.actor} approved ${t}`;
        case 'join_declined': return `${r.actor} declined ${t}`;
        case 'role_changed': return `${r.actor} changed ${t} from ${ROLE[String(r.detail.from)] ?? r.detail.from} to ${ROLE[String(r.detail.to)] ?? r.detail.to}`;
        case 'left': return `${r.actor} left`;
        case 'member_suspend': return `${r.actor} suspended ${t}`;
        case 'member_reinstate': return `${r.actor} reinstated ${t}`;
        case 'member_remove': return `${r.actor} removed ${t}`;
        case 'admin_transferred': return `${r.actor} made ${t} the admin`;
        case 'dispute_opened': return `${r.actor} raised a query`;
        case 'dispute_resolved': return `${r.actor} resolved a query`;
        default: return `${r.actor}: ${r.action}`;
    }
}
const link = 'text-[13px] font-semibold text-brand-primary hover:underline disabled:text-slate-300 disabled:no-underline';

export default function ActivityPage() {
    const { id } = useParams<{ id: string }>();
    const { coop } = useCoop(id);
    const [page, setPage] = useState(1);
    const officer = coop ? isOfficerRole(coop.myRole) : false;
    const { data, error, loading } = useJson<Page>(officer ? `/api/coop/${id}/audit?page=${page}` : null);
    if (!coop) return null;
    if (!officer) return <Note>Only officers can see the activity log.</Note>;
    const pages = Math.max(1, Math.ceil((data?.total ?? 0) / 10));

    return (
        <div className="space-y-6">
            <Section title="Activity" hint="Every membership, role and invite action, with who did it. It cannot be edited or deleted." flush>
                {loading ? <p className="px-5 pb-5 text-sm text-slate-500">Loading…</p> : (data?.rows ?? []).length === 0 ? <Empty title="No activity yet" /> : (
                    <>
                        <ul className="divide-y divide-slate-100">
                            {data!.rows.map((r) => (
                                <li key={r.id} className="flex items-start justify-between gap-4 px-5 py-3.5">
                                    <p className="min-w-0 text-sm text-brand-navy">{describe(r)}</p>
                                    <p className="shrink-0 whitespace-nowrap text-xs text-slate-400">{formatDate(r.createdAt)}</p>
                                </li>
                            ))}
                        </ul>
                        <div className="flex items-center justify-between border-t border-slate-100 px-5 py-3 text-xs text-slate-500">
                            <span>{(page - 1) * 10 + 1}–{Math.min(page * 10, data!.total)} of {data!.total}</span>
                            <span className="flex gap-3"><button className={link} disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button><button className={link} disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</button></span>
                        </div>
                    </>
                )}
            </Section>
            {error && <Note tone="bad">{error}</Note>}
        </div>
    );
}
