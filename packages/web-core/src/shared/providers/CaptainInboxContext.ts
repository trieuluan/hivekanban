import { createContext, type ComponentType } from 'react';

// Hosts without a management inbox must keep paused requests accessible in chat.
export const CaptainInboxContext = createContext<ComponentType<{
  workspaceId: string;
}> | null>(null);
