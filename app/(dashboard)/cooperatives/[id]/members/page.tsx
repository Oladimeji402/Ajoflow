'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useParams } from 'next/navigation';
import { Button } from '@/components/ui/Button';
import { useToast } from '@/components/ui/Toast';
import { ROLE_LABELS, CoopRole, formatNGN, formatDate, isOfficerRole } from '@/lib/cooperatives/types';
import { useCoop } from '@/lib/cooperatives/use-coop';
import { useSummary } from '@/lib/cooperatives/use-pay-data';
import { useJson } from '@/lib/cooperatives/use-json';
import { Section, Rows, Row, Status, Empty, Note, CopyLine } from '@/components/cooperatives/ui';

const link = 'text-[13px] font-semibold text-brand-primary hover:underline disabled:cursor-not-allowed disabled:text-slate-300 disabled:no-underline';
const ASSIGNABLE: CoopRole[] = ['member', 'co_admin', 'fin_officer', 'auditor'];

export default function MembersPage() {
    const { id } = useParams<{ id: string }>();
    const { showToast } = useToast();
    const { coop } = useCoop(id);
    const officer = coop ? isOfficerRole(coop.myRole) : false;
    const canManage = coop?.myRole === 'admin' || coop?.myRole === 'co_admin';
    const isAdmin = coop?.myRole === 'admin';
    const { data, error, loading, reload } = useSummary(id, officer);
    const dues = useJson<{ rows: { userId: string; outstanding: number; periodsBehind: number }[] }>(officer ? `/api/coop/${id}/dues` : null);
    const owes = useMemo(() => new Map((dues.data?.rows ?? []).map((r) => [r.userId, r])), [dues.data]);
    const canRemind = coop?.myRole === 'admin' || coop?.myRole === 'co_admin' || coop?.myRole === 'fin_officer';
    const [q, setQ] = useState('');
    const [busy, setBusy] = useState<string | null>(null);
    const [invite, setInvite] = useState<{ code: string; expiresAt: string } | null>(null);
    const [inviteError, setInviteError] = useState('');

    const loadInvite = useCallback(async (regenerate = false) => {
        try {
            const res = await fetch(`/api/coop/${id}/invite`, { method: regenerate ? 'POST' : 'GET', cache: 'no-store' });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error ?? 'Could not load the invite code.');
            setInvite(json.data); setInviteError('');
        } catch (e) { setInviteError(e instanceof Error ? e.message : 'Could not load the invite code.'); }
    }, [id]);
    useEffect(() => { if (canManage) void loadInvite(); }, [canManage, loadInvite]);

    const act = async (key: string, body: Record<string, unknown>, ok: string) => {
        setBusy(key);
        try {
            const res = await fetch(`/api/coop/${id}/members`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error ?? 'That did not work.');
            showToast(json?.data?.pending ? 'Sent to another officer for approval. The role changes once they approve.' : ok, { type: 'success' });
            await Promise.all([reload(), dues.reload()]);
        } catch (e) { showToast(e instanceof Error ? e.message : 'That did not work.', { type: 'error' }); await Promise.all([reload(), dues.reload()]); }
        finally { setBusy(null); }
    };


    const remind = async (userId: string, name: string) => {
        setBusy(`m${userId}`);
        try {
            const res = await fetch(`/api/coop/${id}/dues`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ userId }) });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error ?? 'Could not send the reminder.');
            showToast(`Reminder sent to ${name}`, { type: 'success' });
        } catch (e) { showToast(e instanceof Error ? e.message : 'Could not send the reminder.', { type: 'error' }); }
        finally { setBusy(null); }
    };

    const pending = useMemo(() => (data?.members ?? []).filter((m) => m.status === 'pending'), [data]);
    const rows = useMemo(
        () => (data?.members ?? []).filter((m) => m.status === 'active' || m.status === 'suspended').filter((m) => `${m.display_name} ${m.member_no ?? ''}`.toLowerCase().includes(q.toLowerCase())),
        [data, q],
    );

    if (!coop) return null;
    if (!officer) return <Note>Only officers can see the member list.</Note>;

    const inviteLink = invite ? `${typeof window === 'undefined' ? '' : window.location.origin}/cooperatives/join?code=${invite.code}` : '';
    const copy = (v: string) => { void navigator.clipboard?.writeText(v); showToast('Copied', { type: 'success' }); };

    return (
        <div className="space-y-6">
            {canManage && (
                <Section title="Invite members" hint="Share the code or link. Everyone who uses it still needs an officer's approval.">
                    {invite ? (
                        <>
                            <div className="divide-y divide-slate-100">
                                <CopyLine label="Invite code" value={invite.code} onCopy={copy} />
                                <CopyLine label="Invite link" value={inviteLink} onCopy={copy} />
                            </div>
                            <div className="mt-3 flex flex-wrap items-center gap-4">
                                <Button variant="outline" size="sm" onClick={() => window.open(`https://wa.me/?text=${encodeURIComponent(`Join ${coop.name} on AjoFlow. Use code ${invite.code} or this link: ${inviteLink}`)}`, '_blank', 'noopener')}>Share on WhatsApp</Button>
                                <button className="text-[13px] font-semibold text-slate-500 hover:text-red-600"
                                    onClick={() => { if (window.confirm('Make a new code? The old code and link stop working straight away.')) void loadInvite(true); }}>Make a new code</button>
                            </div>
                            <p className="mt-2 text-xs text-slate-400">Expires {formatDate(invite.expiresAt)}</p>
                        </>
                    ) : <p className="text-sm text-slate-500">{inviteError || 'Loading…'}</p>}
                </Section>
            )}

            {canManage && (
                <Section title={`Join requests${pending.length ? ` (${pending.length})` : ''}`} flush>
                    {pending.length === 0 ? <Empty title="No pending requests" body="New requests appear here." /> : (
                        <Rows>
                            {pending.map((m) => (
                                <Row key={m.user_id} className="flex items-center justify-between gap-4">
                                    <p className="min-w-0 truncate text-sm font-medium text-brand-navy">{m.display_name}</p>
                                    <div className="flex shrink-0 gap-4">
                                        <button className={link} disabled={busy !== null} onClick={() => void act(`a${m.user_id}`, { action: 'approve', userId: m.user_id }, `${m.display_name} approved`)}>{busy === `a${m.user_id}` ? 'Working…' : 'Approve'}</button>
                                        <button className="text-[13px] font-semibold text-slate-500 hover:text-red-600 disabled:text-slate-300" disabled={busy !== null} onClick={() => void act(`d${m.user_id}`, { action: 'decline', userId: m.user_id }, `${m.display_name} declined`)}>Decline</button>
                                    </div>
                                </Row>
                            ))}
                        </Rows>
                    )}
                </Section>
            )}

            {canManage && (data?.roleRequests.length ?? 0) > 0 && (
                <Section title={`Role changes waiting (${data!.roleRequests.length})`} hint="A second officer must approve every role change." flush>
                    <Rows>
                        {data!.roleRequests.map((q) => {
                            const mineOrAbout = q.requestedBy === data!.me || q.userId === data!.me;
                            return (
                                <Row key={q.id} className="flex items-center justify-between gap-4">
                                    <div className="min-w-0">
                                        <p className="text-sm font-medium text-brand-navy">{q.userName}: {ROLE_LABELS[q.fromRole as CoopRole] ?? q.fromRole} to {ROLE_LABELS[q.toRole as CoopRole] ?? q.toRole}</p>
                                        <p className="text-xs text-slate-500">Asked by {q.requestedBy === data!.me ? 'you' : q.requestedByName}</p>
                                    </div>
                                    {mineOrAbout ? <span className="shrink-0 text-xs text-slate-400">Another officer decides</span> : (
                                        <div className="flex shrink-0 gap-4">
                                            <button className={link} disabled={busy !== null} onClick={() => void act(`ra${q.id}`, { action: 'approve_role_change', requestId: q.id }, 'Role change approved')}>Approve</button>
                                            <button className="text-[13px] font-semibold text-slate-500 hover:text-red-600 disabled:text-slate-300" disabled={busy !== null} onClick={() => void act(`rd${q.id}`, { action: 'decline_role_change', requestId: q.id }, 'Role change declined')}>Decline</button>
                                        </div>
                                    )}
                                </Row>
                            );
                        })}
                    </Rows>
                </Section>
            )}

            <Section title="Members" hint={data ? `${data.memberCount} active · ${formatNGN(data.recordedTotal)} paid in` : undefined} flush>
                <div className="px-5 pb-3">
                    <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name or member number" aria-label="Search members"
                        className="block w-full rounded-lg border border-brand-border bg-white px-3.5 py-2.5 text-sm text-brand-navy placeholder:text-slate-400 focus:border-brand-accent focus:outline-none focus:ring-2 focus:ring-brand-accent/20" />
                </div>
                {loading ? <p className="px-5 pb-5 text-sm text-slate-500">Loading…</p> : rows.length === 0 ? <Empty title="No members match" /> : (
                    <Rows>
                        {rows.map((m) => {
                            const self = m.user_id === data?.me;
                            const editable = isAdmin && !self && m.role !== 'admin' && m.status === 'active';
                            return (
                                <Row key={m.user_id} className="flex items-start justify-between gap-4">
                                    <div className="min-w-0">
                                        <p className="truncate text-sm font-medium text-brand-navy">{m.display_name} {m.member_no && <span className="text-xs font-normal text-slate-400">{m.member_no}</span>}{self && <span className="text-xs font-normal text-slate-400"> (you)</span>}</p>
                                        <p className="mt-0.5 flex flex-wrap items-center gap-x-3 text-xs text-slate-500">
                                            {editable ? (
                                                <select aria-label={`Role for ${m.display_name}`} value={m.role} disabled={busy !== null}
                                                    onChange={(e) => void act(`r${m.user_id}`, { action: 'set_role', userId: m.user_id, role: e.target.value }, `${m.display_name} is now ${ROLE_LABELS[e.target.value as CoopRole]}`)}
                                                    className="rounded-md border border-slate-300 bg-white px-1.5 py-0.5 text-xs text-brand-navy">
                                                    {ASSIGNABLE.map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
                                                </select>
                                            ) : <span>{ROLE_LABELS[m.role as CoopRole] ?? m.role}</span>}
                                            {m.status === 'suspended' && <Status tone="slate">Suspended</Status>}
                                            {m.last_paid && <span>Last paid {formatDate(m.last_paid)}</span>}
                                        </p>
                                        {!self && m.role !== 'admin' && (
                                            <p className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1">
                                                {canRemind && (owes.get(m.user_id)?.outstanding ?? 0) > 0 && <button className={link} disabled={busy !== null} onClick={() => void remind(m.user_id, m.display_name)}>Send reminder</button>}
                                                {canManage && (isAdmin || m.role === 'member') && m.status === 'active' && <button className={link} disabled={busy !== null} onClick={() => { if (window.confirm(`Suspend ${m.display_name}? They will not be able to pay or see records until you reinstate them.`)) void act(`s${m.user_id}`, { action: 'suspend', userId: m.user_id }, `${m.display_name} suspended`); }}>Suspend</button>}
                                                {canManage && (isAdmin || m.role === 'member') && m.status === 'suspended' && <button className={link} disabled={busy !== null} onClick={() => void act(`i${m.user_id}`, { action: 'reinstate', userId: m.user_id }, `${m.display_name} reinstated`)}>Reinstate</button>}
                                                {canManage && (isAdmin || m.role === 'member') && <button className="text-[13px] font-semibold text-slate-500 hover:text-red-600 disabled:text-slate-300" disabled={busy !== null} onClick={() => { if (window.confirm(`Remove ${m.display_name} from the cooperative? Their past payments stay on the record.`)) void act(`x${m.user_id}`, { action: 'remove', userId: m.user_id }, `${m.display_name} removed`); }}>Remove</button>}
                                                {isAdmin && m.status === 'active' && <button className={link} disabled={busy !== null} onClick={() => { if (window.confirm(`Make ${m.display_name} the admin? You become co-admin. This is recorded in the activity log.`)) void act(`t${m.user_id}`, { action: 'transfer_admin', userId: m.user_id }, `${m.display_name} is now the admin`); }}>Make admin</button>}
                                            </p>
                                        )}
                                    </div>
                                    <div className="shrink-0 text-right">
                                        <p className="text-sm font-semibold tabular-nums text-brand-navy">{formatNGN(m.total)}</p>
                                        {(owes.get(m.user_id)?.outstanding ?? 0) > 0 && <p className="text-xs font-medium tabular-nums text-amber-600">owes {formatNGN(owes.get(m.user_id)!.outstanding)}</p>}
                                    </div>
                                </Row>
                            );
                        })}
                    </Rows>
                )}
            </Section>
            {error && <Note tone="bad">{error}</Note>}
            {isAdmin && <Note>Only you, as admin, can give roles. Choose a different person as financial officer and auditor so no one person controls the money.</Note>}
        </div>
    );
}
