'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { ChevronLeft, FileUp, CheckCircle2, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Section, Note, KeyValue, Select } from '@/components/cooperatives/ui';
import { SearchSelect } from '@/components/cooperatives/SearchSelect';
import { putFileToSignedUrl } from '@/lib/client-signed-upload';
import { NIGERIA_STATES } from '@/lib/cooperatives/nigeria-states';
import { formatNGN } from '@/lib/cooperatives/types';

const STEPS = ['Registration', 'Contributions', 'Bank account', 'Officers', 'Review'] as const;
type Form = {
    name: string; regNo: string; state: string;
    planName: string; amount: string; frequency: 'Weekly' | 'Monthly'; dueDay: string;
    bankCode: string; accountNo: string;
    finOfficer: string; coAdmin: string; auditor: string;
};
const INITIAL: Form = {
    name: '', regNo: '', state: '',
    planName: 'Monthly savings', amount: '', frequency: 'Monthly', dueDay: '5th',
    bankCode: '', accountNo: '', finOfficer: '', coAdmin: '', auditor: '',
};

type Doc = { name: string; path: string; state: 'idle' | 'uploading' | 'done' | 'error'; error?: string };
const EMPTY_DOC: Doc = { name: '', path: '', state: 'idle' };

/** Upload to private storage, then ask the server to verify what was actually stored. Returns the stored path. */
async function uploadDocument(file: File): Promise<string> {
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

function DocField({ label, doc, onPick, hint }: { label: string; doc: Doc; onPick: (file: File) => void; hint: string }) {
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

export default function NewCooperativePage() {
    const [step, setStep] = useState(0);
    const [f, setF] = useState<Form>(INITIAL);
    const [agreed, setAgreed] = useState(false);
    const [saving, setSaving] = useState(false);
    const [saveError, setSaveError] = useState('');
    const [saved, setSaved] = useState(false);
    const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((p) => ({ ...p, [k]: v }));
    const [certificate, setCertificate] = useState<Doc>(EMPTY_DOC);
    const [byeLaws, setByeLaws] = useState<Doc>(EMPTY_DOC);
    const pickDoc = (setDoc: React.Dispatch<React.SetStateAction<Doc>>) => async (file: File) => {
        setDoc({ name: file.name, path: '', state: 'uploading' });
        try {
            const path = await uploadDocument(file);
            setDoc({ name: file.name, path, state: 'done' });
        } catch (e) {
            setDoc({ name: file.name, path: '', state: 'error', error: e instanceof Error ? e.message : 'Upload failed.' });
        }
    };

    const bankCode = f.bankCode.split('|')[0] ?? '';
    const bankName = f.bankCode.includes('|') ? f.bankCode.slice(f.bankCode.indexOf('|') + 1) : '';

    // Banks come from the same list Settings uses. The account name is looked up, never typed.
    const [banks, setBanks] = useState<{ name: string; code: string }[]>([]);
    const [banksLoading, setBanksLoading] = useState(true);
    const [banksError, setBanksError] = useState('');
    const [accountName, setAccountName] = useState('');
    const [resolving, setResolving] = useState(false);
    const [resolveError, setResolveError] = useState('');

    useEffect(() => {
        let cancelled = false;
        void (async () => {
            try {
                const res = await fetch('/api/banks', { cache: 'no-store' });
                const json = await res.json();
                if (!res.ok) throw new Error(json.error ?? 'Could not load banks.');
                if (!cancelled) setBanks(json.data ?? []);
            } catch (e) {
                if (!cancelled) setBanksError(e instanceof Error ? e.message : 'Could not load banks.');
            } finally {
                if (!cancelled) setBanksLoading(false);
            }
        })();
        return () => { cancelled = true; };
    }, []);

    // Look the account name up as soon as there is a bank and a 10-digit number. `cancelled` drops stale answers
    // if the user keeps typing, so an old lookup can never overwrite a newer one.
    useEffect(() => {
        setAccountName('');
        setResolveError('');
        if (!bankCode || !/^\d{10}$/.test(f.accountNo)) return;
        let cancelled = false;
        setResolving(true);
        void (async () => {
            try {
                const res = await fetch('/api/banks', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ bankCode, accountNumber: f.accountNo }),
                });
                const json = await res.json().catch(() => ({}));
                if (!res.ok) throw new Error(json.error ?? 'We could not verify this account.');
                if (!cancelled) setAccountName(String(json.data?.accountName ?? ''));
            } catch (e) {
                if (!cancelled) setResolveError(e instanceof Error ? e.message : 'We could not verify this account.');
            } finally {
                if (!cancelled) setResolving(false);
            }
        })();
        return () => { cancelled = true; };
    }, [bankCode, f.accountNo]);

    // Different banks can share one code (the provider's list repeats some), so the option identity is code + name.
    // The form keeps that identity in `bankKey`; only the code part is ever sent to the API.
    const bankOptions = useMemo(() => {
        const seen = new Set<string>();
        return banks
            .map((b) => ({ value: `${b.code}|${b.name}`, label: b.name }))
            .filter((o) => (seen.has(o.value) ? false : (seen.add(o.value), true)));
    }, [banks]);
    const stateOptions = useMemo(() => NIGERIA_STATES.map((n) => ({ value: n, label: n })), []);

    const sameOfficer = f.finOfficer.trim() !== '' && f.finOfficer.trim().toLowerCase() === f.coAdmin.trim().toLowerCase();
    const canNext = (() => {
        if (step === 0) return f.name.trim().length > 4 && f.regNo.trim().length > 3 && !!f.state && certificate.state === 'done' && byeLaws.state === 'done';
        if (step === 1) return Number(f.amount) > 0;
        if (step === 2) return !!f.bankCode && /^\d{10}$/.test(f.accountNo) && !!accountName && !resolving;
        if (step === 3) return f.finOfficer.trim().length > 2 && f.auditor.trim().length > 2 && !sameOfficer;
        return agreed;
    })();

    const submit = async () => {
        setSaving(true);
        setSaveError('');
        try {
            const res = await fetch('/api/coop/groups', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    name: f.name, registrationNo: f.regNo, state: f.state,
                    planName: f.planName, planAmount: Number(f.amount), planFrequency: f.frequency, dueDay: f.dueDay,
                    certificatePath: certificate.path, byeLawsPath: byeLaws.path,
                    bankCode, bankAccountNo: f.accountNo,
                }),
            });
            const json = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(json.error ?? 'We could not save your cooperative.');
            setSaved(true);
        } catch (e) {
            setSaveError(e instanceof Error ? e.message : 'We could not save your cooperative.');
        } finally {
            setSaving(false);
        }
    };

    if (saved) {
        return (
            <div className="mx-auto max-w-lg">
                <Section title="Submitted for verification">
                    <p className="text-sm text-slate-600">We will check your registration certificate and bye-laws, usually within 1–2 working days. You will see {f.name} here once it is verified.</p>
                    <Link href="/cooperatives" className="mt-4 inline-block text-sm font-semibold text-brand-primary hover:underline">Back to cooperatives</Link>
                </Section>
            </div>
        );
    }

    return (
        <div className="mx-auto max-w-lg space-y-6">
            <div>
                <Link href="/cooperatives" className="inline-flex items-center gap-0.5 text-[13px] font-medium text-slate-500 hover:text-brand-navy">
                    <ChevronLeft size={15} /> Cooperatives
                </Link>
                <h1 className="mt-2 text-xl font-semibold tracking-tight text-brand-navy md:text-2xl">Register your cooperative</h1>
                <p className="mt-1 text-[13px] text-slate-500">Step {step + 1} of {STEPS.length} · {STEPS[step]}</p>
                <div className="mt-3 flex gap-1" aria-hidden>
                    {STEPS.map((s, i) => <div key={s} className={`h-1 flex-1 rounded-full ${i <= step ? 'bg-brand-primary' : 'bg-slate-200'}`} />)}
                </div>
            </div>

            <Section>
                <div className="space-y-4">
                    {step === 0 && (
                        <>
                            <Note>Only cooperative societies registered with the state or federal Registrar can use AjoFlow cooperatives. We check every one before it goes live.</Note>
                            <Input label="Registered name" placeholder="As on your certificate" value={f.name} onChange={(e) => set('name', e.target.value)} />
                            <Input label="Registration number" placeholder="e.g. LSC/TC/2019/04417" value={f.regNo} onChange={(e) => set('regNo', e.target.value)} />
                            <SearchSelect label="State of registration" value={f.state} options={stateOptions} onChange={(v) => set('state', v)} placeholder="Select state" searchPlaceholder="Search states" />
                            <DocField label="Registration certificate" doc={certificate} onPick={pickDoc(setCertificate)} hint="A clear photo or PDF, up to 5 MB. Staff review it before your cooperative goes live." />
                            <DocField label="Bye-laws" doc={byeLaws} onPick={pickDoc(setByeLaws)} hint="We use these to set up your contribution and loan rules." />
                        </>
                    )}
                    {step === 1 && (
                        <>
                            <Input label="Contribution name" value={f.planName} onChange={(e) => set('planName', e.target.value)} />
                            <Input label="Amount per member (₦)" type="number" placeholder="5000" value={f.amount} onChange={(e) => set('amount', e.target.value)} />
                            <div className="grid grid-cols-2 gap-3">
                                <Select id="coop-freq" label="Frequency" value={f.frequency} onChange={(v) => set('frequency', v as Form['frequency'])}>
                                    <option>Monthly</option><option>Weekly</option>
                                </Select>
                                <Input label="Due day" value={f.dueDay} onChange={(e) => set('dueDay', e.target.value)} />
                            </div>
                            <p className="text-xs text-slate-400">You can add more contribution types later, such as a welfare levy or dues.</p>
                        </>
                    )}
                    {step === 2 && (
                        <>
                            <Note>This is your cooperative&apos;s own bank account. It is shown to members and used for officer payouts and the bank check.</Note>
                            <SearchSelect label="Bank" value={f.bankCode} options={bankOptions} onChange={(v) => set('bankCode', v)} placeholder="Select bank" searchPlaceholder="Search banks" loading={banksLoading} error={banksError || undefined} />
                            <Input label="Account number" inputMode="numeric" maxLength={10} placeholder="10 digits" value={f.accountNo}
                                onChange={(e) => set('accountNo', e.target.value.replace(/\D/g, ''))}
                                error={f.accountNo && f.accountNo.length !== 10 ? 'Account numbers have 10 digits' : undefined} />
                            <div aria-live="polite" className="min-h-6 text-sm">
                                {resolving && <span className="inline-flex items-center gap-2 text-slate-500"><Loader2 size={14} className="animate-spin" /> Checking account…</span>}
                                {!resolving && accountName && (
                                    <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-700"><CheckCircle2 size={15} /> {accountName}</span>
                                )}
                                {!resolving && resolveError && <span className="font-medium text-red-600">{resolveError}</span>}
                            </div>
                            <Note>Check that this is your cooperative&apos;s account name. If it is a personal account, ask the bank to open one in the cooperative&apos;s name.</Note>
                            <p className="text-xs text-slate-400">Changing this account later needs a second officer to approve and pauses payouts for 48 hours.</p>
                        </>
                    )}
                    {step === 3 && (
                        <>
                            <Note>You will be the Admin. Money controls work best when different people hold different roles. Officers are invited after verification.</Note>
                            <Input label="Financial officer (treasurer)" placeholder="Full name" value={f.finOfficer} onChange={(e) => set('finOfficer', e.target.value)} />
                            <Input label="Co-admin (secretary), second approver" placeholder="Full name" value={f.coAdmin} onChange={(e) => set('coAdmin', e.target.value)} />
                            <Input label="Auditor (read-only)" placeholder="Full name" value={f.auditor} onChange={(e) => set('auditor', e.target.value)} />
                            {sameOfficer && <Note tone="bad">The financial officer and co-admin must be different people.</Note>}
                            <p className="text-xs text-slate-400">The auditor cannot hold any other role.</p>
                        </>
                    )}
                    {step === 4 && (
                        <>
                            <KeyValue rows={[
                                ['Name', f.name],
                                ['Registration', `${f.regNo} · ${f.state}`],
                                ['Documents', `${certificate.name}, ${byeLaws.name}`],
                                ['Contribution', `${f.planName}: ${formatNGN(Number(f.amount || 0))} ${f.frequency.toLowerCase()}, due ${f.dueDay}`],
                                ['Bank account', `${bankName} · ${f.accountNo}`],
                                ['Account name', accountName],
                                ['Financial officer', f.finOfficer],
                                ['Auditor', f.auditor],
                            ]} />
                            <label className="flex items-start gap-2.5 text-[13px] text-slate-600">
                                <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} className="mt-0.5" />
                                <span>I confirm these documents are genuine and I am authorised to set up this cooperative. AjoFlow keeps records for the cooperative and acts as its data processor.</span>
                            </label>
                            {saveError && <Note tone="bad">{saveError}</Note>}
                        </>
                    )}
                </div>
            </Section>

            <div className="flex gap-3">
                {step > 0 && <Button variant="outline" onClick={() => setStep(step - 1)} className="flex-1">Back</Button>}
                {step < STEPS.length - 1
                    ? <Button onClick={() => setStep(step + 1)} disabled={!canNext} className="flex-1">Continue</Button>
                    : <Button onClick={submit} disabled={!canNext || saving} className="flex-1">{saving ? 'Submitting…' : 'Submit for verification'}</Button>}
            </div>
        </div>
    );
}
