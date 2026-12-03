'use client';

import { useCallback, useEffect, useState } from 'react';

export type PayData = {
    walletBalance: number;
    myTotal: number;
    memberStatus: string;
    recent: { id: string; amount: number | string; period_label: string; reference: string; created_at: string }[];
};

/** Real wallet balance and the member's own contributions. */
export function usePayData(id: string) {
    const [data, setData] = useState<PayData | null>(null);
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(true);

    const reload = useCallback(async () => {
        try {
            const res = await fetch(`/api/coop/${id}/pay`, { cache: 'no-store' });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error ?? 'Could not load payment details.');
            setData(json.data as PayData);
            setError('');
        } catch (e) {
            setError(e instanceof Error ? e.message : 'Could not load payment details.');
        } finally {
            setLoading(false);
        }
    }, [id]);

    useEffect(() => { void reload(); }, [reload]);
    return { data, error, loading, reload };
}

export type Summary = {
    me: string;
    roleRequests: { id: string; userId: string; userName: string; fromRole: string; toRole: string; requestedBy: string; requestedByName: string; createdAt: string }[];
    memberCount: number;
    pendingCount: number;
    recordedTotal: number;
    members: { user_id: string; display_name: string; member_no: string | null; role: string; status: string; total: number; last_paid: string | null }[];
    recent: { id: string; amount: number | string; period_label: string; reference: string; created_at: string; member_name: string }[];
};

/** Officer view: every member and every contribution. The database only returns this to officers. */
export function useSummary(id: string, enabled: boolean) {
    const [data, setData] = useState<Summary | null>(null);
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(enabled);

    const reload = useCallback(async () => {
        if (!enabled) return;
        try {
            const res = await fetch(`/api/coop/${id}/summary`, { cache: 'no-store' });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error ?? 'Could not load the cooperative summary.');
            setData(json.data as Summary);
            setError('');
        } catch (e) {
            setError(e instanceof Error ? e.message : 'Could not load the cooperative summary.');
        } finally {
            setLoading(false);
        }
    }, [id, enabled]);

    useEffect(() => { void reload(); }, [reload]);
    return { data, error, loading, reload };
}
