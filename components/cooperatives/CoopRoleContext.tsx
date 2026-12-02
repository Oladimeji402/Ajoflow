'use client';

import React, { createContext, useContext, useState, ReactNode } from 'react';
import { CoopRole } from '@/lib/cooperatives/types';

type RoleCtx = { role: CoopRole; setRole: (r: CoopRole) => void };

const Ctx = createContext<RoleCtx | null>(null);

/** The signed-in user's role in the cooperative they are viewing. Set by CoopShell from the real membership. */
export function useCoopRole(): RoleCtx {
    const v = useContext(Ctx);
    if (!v) throw new Error('useCoopRole must be used inside CoopRoleProvider');
    return v;
}

export function CoopRoleProvider({ children }: { children: ReactNode }) {
    const [role, setRole] = useState<CoopRole>('member');
    return <Ctx.Provider value={{ role, setRole }}>{children}</Ctx.Provider>;
}
