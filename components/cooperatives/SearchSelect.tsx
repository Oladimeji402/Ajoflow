'use client';

import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { ChevronDown, Search } from 'lucide-react';

export type Option = { value: string; label: string };

/**
 * Searchable dropdown. Type to filter, arrow keys to move, Enter to choose, Escape to close.
 */
export function SearchSelect({
    label, value, options, onChange, placeholder = 'Select', searchPlaceholder = 'Search', loading = false, error,
}: {
    label: string;
    value: string;
    options: Option[];
    onChange: (value: string) => void;
    placeholder?: string;
    searchPlaceholder?: string;
    loading?: boolean;
    error?: string;
}) {
    const id = useId();
    const [open, setOpen] = useState(false);
    const [q, setQ] = useState('');
    const [active, setActive] = useState(0);
    const root = useRef<HTMLDivElement>(null);
    const search = useRef<HTMLInputElement>(null);

    const filtered = useMemo(() => {
        const needle = q.trim().toLowerCase();
        return needle ? options.filter((o) => o.label.toLowerCase().includes(needle)) : options;
    }, [q, options]);

    const selected = options.find((o) => o.value === value);

    useEffect(() => {
        if (!open) return;
        const close = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
        document.addEventListener('mousedown', close);
        return () => document.removeEventListener('mousedown', close);
    }, [open]);

    useEffect(() => { if (open) search.current?.focus(); }, [open]);

    const choose = (o: Option) => { onChange(o.value); setOpen(false); setQ(''); };

    const onKey = (e: React.KeyboardEvent) => {
        if (e.key === 'Escape') { setOpen(false); return; }
        if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(a + 1, filtered.length - 1)); }
        if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
        if (e.key === 'Enter') { e.preventDefault(); const o = filtered[active]; if (o) choose(o); }
    };

    return (
        <div ref={root} className="relative" onKeyDown={onKey}>
            <label htmlFor={id} className="mb-1 block text-sm font-semibold text-brand-navy">{label}</label>
            <button
                id={id}
                type="button"
                aria-haspopup="listbox"
                aria-expanded={open}
                onClick={() => { setOpen((v) => !v); setActive(0); }}
                className={`flex w-full items-center justify-between rounded-lg border bg-white px-4 py-3 text-left focus:outline-none focus:ring-2 focus:ring-brand-accent/20 ${error ? 'border-red-500' : 'border-brand-border focus:border-brand-accent'}`}
            >
                <span className={selected ? 'text-brand-navy' : 'text-slate-400'}>{loading ? 'Loading…' : selected?.label ?? placeholder}</span>
                <ChevronDown size={16} className={`shrink-0 text-slate-400 transition-transform ${open ? 'rotate-180' : ''}`} />
            </button>
            {error && <p className="mt-1 text-xs font-medium text-red-500">{error}</p>}

            {open && (
                <div className="absolute z-30 mt-1 w-full overflow-hidden rounded-xl bg-white shadow-lg ring-1 ring-slate-200">
                    <div className="flex items-center gap-2 border-b border-slate-100 px-3">
                        <Search size={15} className="shrink-0 text-slate-400" />
                        <input
                            ref={search}
                            value={q}
                            onChange={(e) => { setQ(e.target.value); setActive(0); }}
                            placeholder={searchPlaceholder}
                            aria-label={`Search ${label}`}
                            className="w-full py-2.5 text-sm text-brand-navy placeholder:text-slate-400 focus:outline-none"
                        />
                    </div>
                    <ul role="listbox" aria-label={label} className="max-h-60 overflow-y-auto py-1">
                        {filtered.length === 0 && <li className="px-4 py-3 text-sm text-slate-500">No match</li>}
                        {filtered.map((o, i) => (
                            <li
                                key={o.value}
                                role="option"
                                aria-selected={o.value === value}
                                onMouseEnter={() => setActive(i)}
                                onMouseDown={(e) => { e.preventDefault(); choose(o); }}
                                className={`cursor-pointer px-4 py-2.5 text-sm ${i === active ? 'bg-slate-50' : ''} ${o.value === value ? 'font-semibold text-brand-primary' : 'text-brand-navy'}`}
                            >
                                {o.label}
                            </li>
                        ))}
                    </ul>
                </div>
            )}
        </div>
    );
}
