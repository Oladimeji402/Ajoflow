import type { ReactNode } from 'react';
import { CoopShell } from '@/components/cooperatives/CoopShell';

export default function CooperativeDetailLayout({ children }: { children: ReactNode }) {
    return <CoopShell>{children}</CoopShell>;
}
