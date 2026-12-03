'use client';

import React, { ReactNode } from 'react';
import { Check } from 'lucide-react';

/** One flat white surface. No shadow, hairline ring. Content inside is separated by rules, not nested boxes. */
export function Surface({ children, className = '' }: { children: ReactNode; className?: string }) {
    return <section className={`rounded-2xl bg-white ring-1 ring-slate-200/80 ${className}`}>{children}</section>;
}

export function Section({
    title,
    hint,
    action,
    children,
    flush = false,
    className = '',
}: {
    title?: string;
    hint?: string;
    action?: ReactNode;
    children: ReactNode;
    flush?: boolean;
    className?: string;
}) {
    return (
        <Surface className={className}>
            {(title || action) && (
                <header className="flex items-start justify-between gap-3 px-5 pt-5">
                    <div className="min-w-0">
                        {title && <h2 className="text-[15px] font-semibold tracking-tight text-brand-navy">{title}</h2>}
                        {hint && <p className="mt-0.5 text-[13px] leading-snug text-slate-500">{hint}</p>}
                    </div>
                    {action}
                </header>
            )}
            <div className={flush ? 'mt-3' : 'px-5 pb-5 pt-3'}>{children}</div>
        </Surface>
    );
}

/** A divided list. Rows supply their own padding via <Row>. */
export function Rows({ children }: { children: ReactNode }) {
    return <ul className="divide-y divide-slate-100">{children}</ul>;
}

export function Row({ children, className = '' }: { children: ReactNode; className?: string }) {
    return <li className={`px-5 py-3.5 ${className}`}>{children}</li>;
}

const DOT: Record<string, string> = {
    green: 'bg-emerald-500',
    amber: 'bg-amber-500',
    slate: 'bg-slate-300',
    red: 'bg-red-500',
    blue: 'bg-brand-primary',
};

/** Status as a dot and plain text. Replaces coloured pills. */
export function Status({ tone, children }: { tone: 'green' | 'amber' | 'slate' | 'red' | 'blue'; children: ReactNode }) {
    return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600">
            <span className={`h-1.5 w-1.5 rounded-full ${DOT[tone]}`} aria-hidden />
            {children}
        </span>
    );
}

export function Verified({ verified, status }: { verified?: boolean; status?: 'verified' | 'pending' | 'frozen' | 'rejected' | 'changes_requested' }) {
    const st = status ?? (verified ? 'verified' : 'pending');
    if (st === 'verified') {
        return (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700">
                <Check size={13} strokeWidth={3} /> Verified
            </span>
        );
    }
    const label = st === 'rejected' ? 'Not approved' : st === 'frozen' ? 'Frozen' : st === 'changes_requested' ? 'Changes needed' : 'Awaiting verification';
    const dot = st === 'pending' || st === 'changes_requested' ? 'bg-amber-500' : 'bg-red-500';
    return (
        <span className={`inline-flex items-center gap-1.5 text-xs font-medium ${st === 'pending' || st === 'changes_requested' ? 'text-amber-700' : 'text-red-700'}`}>
            <span className={`h-1.5 w-1.5 rounded-full ${dot}`} aria-hidden /> {label}
        </span>
    );
}

/** A figure: big tabular number with a quiet label. */
export function Figure({ label, value, note, tone }: { label: string; value: string; note?: ReactNode; tone?: 'warn' }) {
    return (
        <div>
            <p className="text-[13px] text-slate-500">{label}</p>
            <p className={`mt-0.5 text-[28px] font-semibold leading-none tracking-tight tabular-nums ${tone === 'warn' ? 'text-amber-600' : 'text-brand-navy'}`}>
                {value}
            </p>
            {note && <div className="mt-1.5 text-[13px] text-slate-500">{note}</div>}
        </div>
    );
}

/** Small row of figures inside one surface, divided by rules. */
export function FigureStrip({ items }: { items: { label: string; value: string; sub?: string; warn?: boolean }[] }) {
    return (
        <Surface className="grid grid-cols-2 divide-x divide-y divide-slate-100 overflow-hidden md:grid-cols-4 md:divide-y-0">
            {items.map((i) => (
                <div key={i.label} className="px-5 py-4">
                    <p className="text-[13px] text-slate-500">{i.label}</p>
                    <p className={`mt-0.5 text-xl font-semibold tracking-tight tabular-nums ${i.warn ? 'text-amber-600' : 'text-brand-navy'}`}>{i.value}</p>
                    {i.sub && <p className="mt-0.5 text-xs text-slate-400">{i.sub}</p>}
                </div>
            ))}
        </Surface>
    );
}

/** A quiet note with a leading rule. Not a coloured box. */
export function Note({ children, tone = 'neutral' }: { children: ReactNode; tone?: 'neutral' | 'warn' | 'bad' }) {
    const rule = tone === 'warn' ? 'border-amber-400' : tone === 'bad' ? 'border-red-400' : 'border-slate-300';
    return <p className={`border-l-2 pl-3 text-[13px] leading-snug text-slate-600 ${rule}`}>{children}</p>;
}

export const RECORDED_TEXT = 'Recorded by cooperative officers. Not verified by AjoFlow. Not a bank balance.';

export function Recorded({ className = '' }: { className?: string }) {
    return <p className={`text-xs text-slate-400 ${className}`}>{RECORDED_TEXT}</p>;
}

export function Empty({ title, body }: { title: string; body?: string }) {
    return (
        <div className="px-5 py-8 text-center">
            <p className="text-sm font-medium text-brand-navy">{title}</p>
            {body && <p className="mx-auto mt-1 max-w-sm text-[13px] text-slate-500">{body}</p>}
        </div>
    );
}

/** Label on the left, value on the right. For summaries and account details. */
export function KeyValue({ rows }: { rows: [string, ReactNode][] }) {
    return (
        <dl className="divide-y divide-slate-100 text-sm">
            {rows.map(([k, v]) => (
                <div key={k} className="flex items-baseline justify-between gap-6 py-2.5 first:pt-0 last:pb-0">
                    <dt className="text-slate-500">{k}</dt>
                    <dd className="text-right font-medium text-brand-navy break-words">{v}</dd>
                </div>
            ))}
        </dl>
    );
}

export function CopyLine({ label, value, onCopy }: { label: string; value: string; onCopy: (v: string) => void }) {
    return (
        <div className="flex items-center justify-between gap-4 py-2.5">
            <div className="min-w-0">
                <p className="text-xs text-slate-500">{label}</p>
                <p className="truncate text-sm font-medium tabular-nums text-brand-navy">{value}</p>
            </div>
            <button type="button" onClick={() => onCopy(value)} className="shrink-0 text-[13px] font-semibold text-brand-primary hover:underline">
                Copy
            </button>
        </div>
    );
}

export function Select({ id, label, value, onChange, children }: { id: string; label: string; value: string; onChange: (v: string) => void; children: ReactNode }) {
    return (
        <div>
            <label htmlFor={id} className="mb-1 block text-sm font-semibold text-brand-navy">{label}</label>
            <select
                id={id}
                value={value}
                onChange={(e) => onChange(e.target.value)}
                className="block w-full rounded-lg border border-brand-border bg-white px-4 py-3 text-brand-navy focus:border-brand-accent focus:outline-none focus:ring-2 focus:ring-brand-accent/20"
            >
                {children}
            </select>
        </div>
    );
}
