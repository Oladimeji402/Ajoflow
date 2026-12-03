'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { Button } from '@/components/ui/Button';
import { useToast } from '@/components/ui/Toast';
import { useCoop } from '@/lib/cooperatives/use-coop';
import { DocField, uploadDocument, EMPTY_DOC, type Doc } from '@/components/cooperatives/DocUpload';
import { Section, Note } from '@/components/cooperatives/ui';

export default function UpdateDocumentsPage() {
    const { id } = useParams<{ id: string }>();
    const router = useRouter();
    const { showToast } = useToast();
    const { coop } = useCoop(id);
    const [certificate, setCertificate] = useState<Doc>(EMPTY_DOC);
    const [byeLaws, setByeLaws] = useState<Doc>(EMPTY_DOC);
    const [busy, setBusy] = useState(false);
    const pick = (set: React.Dispatch<React.SetStateAction<Doc>>) => async (file: File) => {
        set({ name: file.name, path: '', state: 'uploading' });
        try { set({ name: file.name, path: await uploadDocument(file), state: 'done' }); }
        catch (e) { set({ name: file.name, path: '', state: 'error', error: e instanceof Error ? e.message : 'Upload failed.' }); }
    };
    if (!coop) return null;
    if (coop.verification !== 'changes_requested' || coop.myRole !== 'admin') return <Note>There is nothing to update right now.</Note>;

    const ready = (certificate.state === 'done' || byeLaws.state === 'done') && certificate.state !== 'uploading' && byeLaws.state !== 'uploading';
    const submit = async () => {
        setBusy(true);
        try {
            const res = await fetch(`/api/coop/${id}/resubmit`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ certificatePath: certificate.path || undefined, byeLawsPath: byeLaws.path || undefined }) });
            const json = await res.json();
            if (!res.ok) throw new Error(json.error ?? 'Could not resubmit.');
            showToast('Sent back for review.', { type: 'success' });
            router.push('/cooperatives');
        } catch (e) { showToast(e instanceof Error ? e.message : 'Could not resubmit.', { type: 'error' }); } finally { setBusy(false); }
    };

    return (
        <div className="mx-auto max-w-lg space-y-6">
            {coop.reviewNote && <Note tone="warn">Reviewer: {coop.reviewNote}</Note>}
            <Section title="Replace your documents" hint="Upload only what needs fixing. Whatever you do not replace stays as it is.">
                <div className="space-y-4">
                    <DocField label="Registration certificate" doc={certificate} onPick={pick(setCertificate)} hint="A clear photo or PDF, up to 5 MB." />
                    <DocField label="Bye-laws" doc={byeLaws} onPick={pick(setByeLaws)} hint="The full, signed bye-laws." />
                    <Button className="w-full" onClick={submit} disabled={!ready || busy}>{busy ? 'Sending…' : 'Send back for review'}</Button>
                    <Link href="/cooperatives" className="block text-center text-sm font-semibold text-brand-primary hover:underline">Cancel</Link>
                </div>
            </Section>
        </div>
    );
}
