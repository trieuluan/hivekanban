import type { BotId, Work } from './botActivity';
import type { Actor } from '../activity';
export type View = {
  loft?: {
    phase: import('./studio').StudioPhase;
    selected: string | null;
    activity: Record<BotId, string>;
    close: boolean;
    following: boolean;
  };
  inside: number;
  actorId?: string;
  tracking: boolean;
  truckId?: string;
  vehicles: {
    id: string;
    name: string;
    color: string;
    state: string;
    active: boolean;
    progress: number;
  }[];
  traffic: boolean;
  touring: boolean;
  rate: number;
  paused: boolean;
  following: number;
  job: string;
  progress: number;
};
export function createCity(
  screen: HTMLCanvasElement,
  notify: (view: View) => void,
  select: (id: string) => void,
  menu?: (id: string, x: number, y: number) => void,
  interact?: (place: import('./studio').Place, bot?: BotId) => void
): {
  environment: (
    light: number,
    weather: number,
    count: number,
    error: boolean,
    width: number
  ) => void;
  setWork: (id: string, work: Work) => void;
  layout: (inset: number, hidden: boolean) => void;
  followVehicle: (id: string) => void;
  visit: (id: string) => void;
  target: (x: number, y: number, preview: boolean) => string | undefined;
  update: (
    actors: Actor[],
    collapsed: boolean,
    playing: boolean,
    selected?: string,
    delivery?: import('../events').Delivery,
    trips?: import('../events').Trip[]
  ) => void;
  action: (
    cmd:
      | 'close'
      | `bot-${string}`
      | 'ride'
      | 'tour'
      | 'stopTour'
      | 'cars'
      | 'pause'
      | 'speed'
      | 'back'
      | 'select'
      | 'meet'
      | 'home'
      | 'in'
      | 'out'
      | 'visit'
  ) => void;
  destroy: () => void;
};
