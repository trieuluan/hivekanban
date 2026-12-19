import { createContext, type ReactNode } from 'react';

// Only the bound Crew workspace supplies a replacement for the Plan-First banner.
export const CrewPlanBanner = createContext<ReactNode>(null);
// Only Plan-First workspaces route plan decisions to the Radio inspector.
export const RadioPlanWorkspace = createContext<string | null>(null);
export const CrewTranscript = createContext<'Captain' | 'Crew' | null>(null);

export function crewMessage(text: string) {
  if (!text.includes('hivekanban:plan')) return text;
  let fence = '';
  return text
    .split('\n')
    .filter((line) => {
      const marker = line.trimStart().match(/^`{3,}|^~{3,}/)?.[0];
      if (marker)
        fence = !fence ? marker : marker.startsWith(fence) ? '' : fence;
      return fence || !/^\s*<!--\s*\/?hivekanban:plan\s*-->\s*$/.test(line);
    })
    .join('\n');
}

export const RadioApprovalSlot = createContext<HTMLElement | null>(null);
