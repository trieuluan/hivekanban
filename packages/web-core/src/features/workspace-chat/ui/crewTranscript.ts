import { createContext, type ReactNode } from 'react';

// Only the bound Crew workspace supplies a replacement for the Plan-First banner.
export const CrewPlanBanner = createContext<ReactNode>(null);
// Only Plan-First workspaces route plan decisions to the Radio inspector.
export const RadioPlanWorkspace = createContext<string | null>(null);
export const CrewTranscript = createContext<'Captain' | 'Crew' | null>(null);

export const RadioApprovalSlot = createContext<HTMLElement | null>(null);
