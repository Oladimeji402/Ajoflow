'use client';

import { useCallback, useEffect, useState } from 'react';

/** Small fetch hook with a reload function. Used by the cooperative screens that read their own endpoint. */
export function useJson<T>(url: string | null) {
    const [data, setData] = useState<T | null>(null);
    const [error, setError] = useState('');
    const [loading, setLoading] = useState(url !== null);

    const reload = useCallback(async () => {
        if (!url) return;
        try {
            const res = await fetch(url, { cache: 'no-store' });
            const json = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(json.error ?? 'Could not load this.');
            setData(json.data as T);
            setError('');
        } catch (e) {
            setError(e instanceof Error ? e.message : 'Could not load this.');
        } finally {
            setLoading(false);
        }
    }, [url]);

    useEffect(() => { void reload(); }, [reload]);
    return { data, error, loading, reload };
}
