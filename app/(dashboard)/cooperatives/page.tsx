'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import { Cooperative, formatNGN } from '@/lib/cooperatives/types';
import { fetchMyCoops } from '@/lib/cooperatives/use-coop';
import { Section, Rows, Row, Verified, Empty, Note } from '@/components/cooperatives/ui';

export default function CooperativesHomePage() {
    const [coops, setCoops] = useState<Cooperative[]>([]);
    const [awaiting, setAwaiting] = useState<{ id: string; name: string }[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        let cancelled = false;
        void fetchMyCoops().then((r) => {
            if (cancelled) return;
            setCoops(r.coops);
            setAwaiting(r.awaiting);
            setError(r.error);
            setLoading(false);
        });
        return () => { cancelled = true; };
    }, []);

    return (
        <div className="space-y-6">
            <div className="flex flex-wrap items-end justify-between gap-4">
                <div>
                    <h1 className="text-xl font-semibold tracking-tight text-brand-navy md:text-2xl">Cooperatives</h1>
                    <p className="mt-1 max-w-md text-sm text-slate-500">Contributions and records for your registered cooperative, open to every member.</p>
                </div>
                <div className="flex gap-2">
                    <Link href="/cooperatives/join" className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-brand-navy hover:bg-slate-50">
                        Join with a code
                    </Link>
                    <Link href="/cooperatives/new" className="rounded-xl bg-brand-primary px-4 py-2.5 text-sm font-semibold text-white hover:bg-brand-primary-hover">
                        Register a cooperative
                    </Link>
                </div>
            </div>

            {error && <Note tone="bad">{error}</Note>}

            <Section title="Your cooperatives" flush>
                {loading ? (
                    <p className="px-5 pb-5 text-sm text-slate-500">Loading…</p>
                ) : coops.length === 0 && awaiting.length === 0 ? (
                    <Empty title="You are not in a cooperative yet" body="Register your cooperative, or join one with the invite code your officers gave you." />
                ) : (
                    <Rows>
                        {awaiting.map((a) => (
                            <Row key={a.id} className="flex items-center justify-between gap-3">
                                <div className="min-w-0">
                                    <p className="truncate text-[15px] font-semibold text-brand-navy">{a.name}</p>
                                    <p className="mt-1 text-[13px] text-amber-700">Waiting for an officer to approve you</p>
                                </div>
                            </Row>
                        ))}
                        {coops.map((c) => (
                            <Row key={c.id} className="!p-0">
                                <Link href={`/cooperatives/${c.id}`} className="flex items-center gap-3 px-5 py-4 hover:bg-slate-50">
                                    <div className="min-w-0 flex-1">
                                        <p className="truncate text-[15px] font-semibold text-brand-navy">{c.name}</p>
                                        <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[13px] text-slate-500">
                                            <Verified status={c.verification} />
                                            <span className="tabular-nums">{c.plan.name} · {formatNGN(c.plan.amount)} {c.plan.frequency.toLowerCase()}</span>
                                        </p>
                                    </div>
                                    <ChevronRight size={16} className="shrink-0 text-slate-300" />
                                </Link>
                            </Row>
                        ))}
                    </Rows>
                )}
            </Section>
        </div>
    );
}
