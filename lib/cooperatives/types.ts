export type CoopRole = 'member' | 'admin' | 'co_admin' | 'fin_officer' | 'auditor';

export const ROLE_LABELS: Record<CoopRole, string> = {
    member: 'Member',
    admin: 'Admin (President)',
    co_admin: 'Co-admin (Secretary)',
    fin_officer: 'Financial officer',
    auditor: 'Auditor',
};

export function isOfficerRole(role: CoopRole): boolean {
    return role === 'admin' || role === 'co_admin' || role === 'fin_officer' || role === 'auditor';
}

export type Cooperative = {
    id: string;
    name: string;
    registrationNo: string;
    state: string;
    verification: 'verified' | 'pending' | 'frozen' | 'rejected' | 'changes_requested';
    rejectionReason?: string | null;
    reviewNote?: string | null;
    plan: { name: string; amount: number; frequency: 'Weekly' | 'Monthly'; dueDay: string };
    bank: { bankName: string; accountNumber: string; accountName: string };
    myRole: CoopRole;
};

export function formatNGN(n: number): string {
    return `₦${Number(n).toLocaleString('en-NG', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
}

export function formatDate(iso: string): string {
    const d = new Date(iso.length <= 10 ? `${iso}T00:00:00` : iso);
    return d.toLocaleDateString('en-NG', { day: 'numeric', month: 'short', year: 'numeric' });
}
