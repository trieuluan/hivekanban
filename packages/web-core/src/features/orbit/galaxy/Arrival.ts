import { createContext } from 'react';
export const Arrival = createContext<{
  workspace: string;
  consumed: () => void;
} | null>(null);
export function officePage(order: string[], id: string) {
  const index = order.indexOf(id);
  return index > 0 ? Math.floor((index - 1) / 30) : undefined;
}
