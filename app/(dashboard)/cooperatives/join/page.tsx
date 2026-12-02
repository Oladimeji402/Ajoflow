'use client';

import React, { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { ChevronLeft } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import { formatNGN } from '@/lib/cooperatives/types';
import { Section, KeyValue, Note } from '@/components/cooperatives/ui';

type Preview = { name: string; state: string; planName: string; planAmount: number; planFrequency: string; dueDay: string; memberCount: number; ledBy: string | null };

function JoinInner() {
    const params = useSearchParams();
    const [code, setCode] = useState((params.get('code') ?? '').toUpperCase().slice(0, 8));
    const [preview, setPreview] = useState<Preview | null>(null);
    const [name, setName] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [needsLogin, setNeedsLogin] = useState(false);
    const [done, setDone] = useState<'requested' | 'already_requested' | null>(null);

    // Pre-fill the name from the user's profile.
    useEffect(() => {
        void (async () => {
            const supabase = createSupabaseBrowserClient();
            const { data: { user } } = await supabase.auth.getUser();
            if (!user) return;
            const { data } = await supabase.from('profiles').select('name').eq('id', user.id).maybeSingle();
            if (data?.name) setName((n) => n || data.name);
        })();
    }, []);

    const call = async (body: Record<string, unknown>) => {
        const res = await fetch('/api/coop/join', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        const json = await res.json().catch(() => ({}));
        if (res.status === 401) { setNeedsLogin(true); throw new Error('Log in to continue.'); }
        if (!res.ok) throw new Error(json.error ?? 'Something went wrong.');
        return json.data;
    };

    const lookup = async (c = code) => {
        setBusy(true); setError(''); setPreview(null);
        try { setPreview(await call({ action: 'lookup', code: c })); }
        catch (e) { setError(e instanceof Error ? e.message : 'Something went wrong.'); }
        finally { setBusy(false); }
    };

    // An invite link carries the code: look it up straight away.
    useEffect(() => { if (/^[A-Z0-9]{8}$/.test(code)) void lookup(code); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

    const request = async () => {
        setBusy(true); setError('');
        try { const r = await call({ action: 'request', code, displayName: name }); setDone(r.status); }
        catch (e) { setError(e instanceof Error ? e.message : 'Something went wrong.'); }
        finally { setBusy(false); }
    };

    const loginHref = `/login?next=${encodeURIComponent(`/cooperatives/join${code ? `?code=${code}` : ''}`)}`;

    return (
        <div className="mx-auto max-w-lg space-y-6">
            <div>
                <Link href="/cooperatives" className="inline-flex items-center gap-0.5 text-[13px] font-medium text-slate-500 hover:text-brand-navy"><ChevronLeft size={15} /> Cooperatives</Link>
                <h1 className="mt-2 text-xl font-semibold tracking-tight text-brand-navy md:text-2xl">Join a cooperative</h1>
            </div>

            {done ? (
                <Section title={done === 'already_requested' ? 'You already asked to join' : 'Request sent'}>
                    <p className="text-sm text-slate-600">An officer of {preview?.name ?? 'the cooperative'} needs to approve you. You will see it in your list once they do.</p>
                    <Link href="/cooperatives" className="mt-4 inline-block text-sm font-semibold text-brand-primary hover:underline">Back to cooperatives</Link>
                </Section>
            ) : (
                <>
                    <Section>
                        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void lookup(); }}>
                            <Input label="Invite code" placeholder="e.g. K4M7TQ2X" value={code} maxLength={8} autoCapitalize="characters" autoComplete="off"
                                onChange={(e) => { setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '')); setPreview(null); setError(''); }} />
                            <Button type="submit" disabled={busy || code.length !== 8} className="w-full">{busy && !preview ? 'Checking…' : 'Find cooperative'}</Button>
                        </form>
                        {error && <div className="mt-3"><Note tone="bad">{error}{needsLogin && <> <Link href={loginHref} className="font-semibold underline">Log in</Link></>}</Note></div>}
                    </Section>

                    {preview && (
                        <Section title={preview.name} hint="Check this is your cooperative before you ask to join.">
                            <div className="space-y-4">
                                <KeyValue rows={[
                                    ['State', preview.state],
                                    ['Led by', preview.ledBy ?? '–'],
                                    ['Members', String(preview.memberCount)],
                                    ['You would pay', `${formatNGN(preview.planAmount)} ${preview.planFrequency.toLowerCase()}, due on the ${preview.dueDay}`],
                                ]} />
                                <Input label="Your name as the cooperative knows you" placeholder="Full name" value={name} onChange={(e) => setName(e.target.value)} />
                                <Note>An officer reviews every request. You cannot pay or see records until you are approved.</Note>
                                <Button onClick={request} disabled={busy || name.trim().length < 2} className="w-full">{busy ? 'Sending…' : 'Request to join'}</Button>
                            </div>
                        </Section>
                    )}
                </>
            )}
        </div>
    );
}

export default function JoinCooperativePage() {
    return <Suspense fallback={<p className="py-10 text-center text-sm text-slate-500">Loading…</p>}><JoinInner /></Suspense>;
}
