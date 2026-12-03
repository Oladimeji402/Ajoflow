'use client';

import { useEffect, useState } from 'react';
import { Cooperative, CoopRole } from '@/lib/cooperatives/types';

type ApiGroup = {
    id: string; name: string; registration_no: string; state: string; status: string; rejection_reason?: string | null; review_note?: string | null;
    plan_name: string; plan_amount: number | string; plan_frequency: 'Weekly' | 'Monthly'; due_day: string;
    bank_name: string | null; bank_account_no: string | null; bank_account_name: string | null; myRole: CoopRole;
};

function toView(g: ApiGroup): Cooperative {
    return {
        id: g.id,
        name: g.name,
        registrationNo: g.registration_no,
        state: g.state,
        verification: g.status === 'active' ? 'verified' : g.status === 'frozen' ? 'frozen' : g.status === 'rejected' ? 'rejected' : g.status === 'changes_requested' ? 'changes_requested' : 'pending',
        rejectionReason: g.rejection_reason ?? null,
        reviewNote: g.review_note ?? null,
        plan: { name: g.plan_name, amount: Number(g.plan_amount), frequency: g.plan_frequency, dueDay: g.due_day },
        bank: { bankName: g.bank_name ?? '', accountNumber: g.bank_account_no ?? '', accountName: g.bank_account_name ?? '' },
        myRole: g.myRole,
    };
}

/** The signed-in user's cooperatives. */
export async function fetchMyCoops(): Promise<{ coops: Cooperative[]; awaiting: { id: string; name: string }[]; error: string | null }> {
    try {
        const res = await fetch('/api/coop/groups', { cache: 'no-store' });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) return { coops: [], awaiting: [], error: json.error ?? 'Could not load your cooperatives.' };
        if (json.available === false) return { coops: [], awaiting: [], error: 'Cooperatives are not available right now.' };
        return { coops: ((json.data ?? []) as ApiGroup[]).map(toView), awaiting: (json.awaiting ?? []) as { id: string; name: string }[], error: null };
    } catch {
        return { coops: [], awaiting: [], error: 'Could not load your cooperatives. Check your connection.' };
    }
}

export function useCoop(id: string): { coop: Cooperative | null; loading: boolean } {
    const [coop, setCoop] = useState<Cooperative | null>(null);
    const [loading, setLoading] = useState(true);

    useEffect(() => {
        let cancelled = false;
        void fetchMyCoops().then(({ coops }) => {
            if (cancelled) return;
            setCoop(coops.find((c) => c.id === id) ?? null);
            setLoading(false);
        });
        return () => { cancelled = true; };
    }, [id]);

    return { coop, loading };
}
