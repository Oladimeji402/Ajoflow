import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';
import type { Metadata } from 'next';
import { CoopRoleProvider } from '@/components/cooperatives/CoopRoleContext';

export const metadata: Metadata = { title: 'Cooperatives' };

/** Hidden (404) unless NEXT_PUBLIC_COOPERATIVES_PREVIEW=true, so the feature can be switched on deliberately. */
export default function CooperativesLayout({ children }: { children: ReactNode }) {
    if (process.env.NEXT_PUBLIC_COOPERATIVES_PREVIEW !== 'true') notFound();
    return (
        <CoopRoleProvider>
            {/* Print / save as PDF: show only the page content, not the app chrome. */}
            <style>{`@media print { aside, header, nav, [data-noprint] { display: none !important; } main { padding: 0 !important; } body { background: #fff !important; } }`}</style>
            {children}
        </CoopRoleProvider>
    );
}
