'use client';

import React from 'react';
import { FileUp, CheckCircle2, Loader2 } from 'lucide-react';
import { putFileToSignedUrl } from '@/lib/client-signed-upload';

export type Doc = { name: string; path: string; state: 'idle' | 'uploading' | 'done' | 'error'; error?: string };
export const EMPTY_DOC: Doc = { name: '', path: '', state: 'idle' };

/** Upload to private storage, then ask the server to verify what was actually stored. Returns the stored path. */
export async function uploadDocument(file: File): Promise<string> {
    if (file.size > 5 * 1024 * 1024) throw new Error('The file is larger than 5 MB.');
    const post = async (body: unknown) => {
        const res = await fetch('/api/coop/documents', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(json.error ?? 'Upload failed.');
        return json.data;
    };
    const issued = await post({ action: 'issue', contentType: file.type, fileSize: file.size });
    await putFileToSignedUrl(issued.signedUrl, file);
    await post({ action: 'complete', path: issued.path });
    return issued.path as string;
}

export function DocField({ label, doc, onPick, hint }: { label: string; doc: Doc; onPick: (file: File) => void; hint: string }) {
    return (
        <div>
            <p className="mb-1 text-sm font-semibold text-brand-navy">{label}</p>
            <label className={`flex cursor-pointer items-center gap-3 rounded-lg border border-dashed px-4 py-3 hover:border-brand-primary/60 ${doc.state === 'error' ? 'border-red-400' : 'border-slate-300'}`}>
                {doc.state === 'uploading' ? <Loader2 size={16} className="shrink-0 animate-spin text-brand-primary" /> :
                    doc.state === 'done' ? <CheckCircle2 size={16} className="shrink-0 text-emerald-600" /> :
                        <FileUp size={16} className="shrink-0 text-slate-400" />}
                <span className={`min-w-0 flex-1 truncate text-sm ${doc.name ? 'font-medium text-brand-navy' : 'text-slate-500'}`}>
                    {doc.state === 'uploading' ? `Checking ${doc.name}…` : doc.name || 'Choose a PDF or photo'}
                </span>
                {doc.state === 'done' && <span className="shrink-0 text-xs font-medium text-emerald-700">Verified</span>}
                <input type="file" accept="application/pdf,image/jpeg,image/png" className="sr-only"
                    onChange={(e) => { const file = e.target.files?.[0]; if (file) onPick(file); e.target.value = ''; }} />
            </label>
            {doc.state === 'error' ? <p className="mt-1 text-xs font-medium text-red-600">{doc.error}</p> : <p className="mt-1 text-xs text-slate-400">{hint}</p>}
        </div>
    );
}

