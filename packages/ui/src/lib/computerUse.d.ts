export type Role = 'captain' | 'crew';
export type WindowTarget = {
  key: string;
  name: string;
  bundle: string;
  pid: number;
};
export type Grant = {
  id: string;
  target: WindowTarget;
  role: Role;
  control: boolean;
  expires: number;
  session?: { execution: string; workspace: string; idleUntil: number };
};
export type ComputerStatus = {
  accessibility: boolean;
  capture: boolean;
  connected: boolean;
  targets: WindowTarget[];
  grants: Grant[];
};
export type OwnerAction =
  | { action: 'status' | 'permissions' | 'stop' }
  | { action: 'open-permission'; permission: 'accessibility' | 'capture' }
  | { action: 'revoke'; id: string }
  | { action: 'grant'; key: string; role: Role; control: boolean };
export type ComputerUse = (command: OwnerAction) => Promise<ComputerStatus>;
