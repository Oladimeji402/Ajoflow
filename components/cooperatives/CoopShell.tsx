'use client';

import React, { ReactNode, useEffect } from 'react';
import Link from 'next/link';
import { usePathname, useParams } from 'next/navigation';
import { ChevronLeft } from 'lucide-react';
import { CoopRole, isOfficerRole } from '@/lib/cooperatives/types';
import { useCoop } from '@/lib/cooperatives/use-coop';
import { useCoopRole } from './CoopRoleContext';
import { Verified, Note } from './ui';

type Tab = { label: string; slug: string; officersOnly?: boolean };
const TABS: Tab[] = [
    { label: 'Overview', slug: '' },
    { label: 'Pay', slug: '/pay' },
    { label: 'Members', slug: '/members', officersOnly: true },
    { label: 'Disputes', slug: '/disputes' },
    { label: 'Reports', slug: '/reports' },
    { label: 'Activity', slug: '/activity', officersOnly: true },
];

export function CoopShell({ children }: { children: ReactNode }) {
    const params = useParams<{ id: string }>();
    const pathname = usePathname();
    const { setRole } = useCoopRole();
    const { coop, loading } = useCoop(params.id);
    const role: CoopRole = coop?.myRole ?? 'member';

    useEffect(() => { if (coop) setRole(coop.myRole); }, [coop, setRole]);

    if (loading) return <p className="py-10 text-center text-sm text-slate-500">Loading…</p>;
    if (!coop) {
        return (
            <div className="py-10 text-center">
                <p className="text-sm font-medium text-brand-navy">Cooperative not found</p>
                <Link href="/cooperatives" className="mt-2 inline-block text-sm font-semibold text-brand-primary">Back to cooperatives</Link>
            </div>
        );
    }

    const base = `/cooperatives/${coop.id}`;
    const tabs = TABS.filter((t) => !t.officersOnly || isOfficerRole(role));
    const isActive = (slug: string) => (slug === '' ? pathname === base : pathname.startsWith(`${base}${slug}`));

    return (
        <div className="space-y-6">
            <div>
                <Link href="/cooperatives" className="inline-flex items-center gap-0.5 text-[13px] font-medium text-slate-500 hover:text-brand-navy">
                    <ChevronLeft size={15} /> Cooperatives
                </Link>
                <h1 className="mt-2 text-xl font-semibold leading-snug tracking-tight text-brand-navy md:text-2xl">{coop.name}</h1>
                <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-slate-500">
                    <Verified status={coop.verification} />
                    <span>Reg. no. {coop.registrationNo}</span>
                    <span>{coop.state}</span>
                </p>
            </div>

            {coop.verification === 'pending' && (
                <Note tone="warn">We are checking your registration certificate and bye-laws. This usually takes 1–2 working days. Payments open once the cooperative is verified.</Note>
            )}
            {coop.verification === 'rejected' && (
                <Note tone="bad">
                    This application was not approved{coop.rejectionReason ? `: ${coop.rejectionReason}` : '.'} You can register again with corrected documents.
                </Note>
            )}
            {coop.verification === 'changes_requested' && (
                <Note tone="warn">
                    The reviewer asked for changes{coop.reviewNote ? `: ${coop.reviewNote}` : '.'}{' '}
                    {coop.myRole === 'admin' && !pathname.startsWith(`${base}/update`) && <Link href={`${base}/update`} className="font-semibold text-brand-primary hover:underline">Update your documents</Link>}
                </Note>
            )}
            {coop.verification === 'changes_requested' && pathname.startsWith(`${base}/update`) && children}
            {coop.verification === 'frozen' && <Note tone="bad">This cooperative is frozen. New payments are paused. Contact AjoFlow support.</Note>}

            {coop.verification === 'verified' && (
                <>
                    <nav className="-mx-1 flex gap-6 overflow-x-auto border-b border-slate-200 px-1" aria-label="Cooperative sections">
                        {tabs.map((t) => (
                            <Link key={t.slug} href={`${base}${t.slug}`} aria-current={isActive(t.slug) ? 'page' : undefined}
                                className={`-mb-px whitespace-nowrap border-b-2 pb-3 text-sm font-medium transition-colors ${isActive(t.slug) ? 'border-brand-primary text-brand-navy' : 'border-transparent text-slate-500 hover:text-brand-navy'}`}>
                                {t.label}
                            </Link>
                        ))}
                    </nav>
                    {children}
                </>
            )}
        </div>
    );
}
