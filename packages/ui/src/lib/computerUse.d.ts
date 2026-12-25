export type Role = 'captain' | 'crew';
export type WindowTarget = {
  key: string;
  name: string;
  bundle: string;
  pid: number;
  signer: string;
};
export type Grant = {
  id: string;
  target: WindowTarget;
  role: Role;
  control: boolean;
  execution?: string;
  trustId?: string;
  session?: { execution: string; workspace: string; idleUntil: number };
};
export type TrustedApp = Pick<Grant, 'id' | 'role' | 'control'> &
  Pick<WindowTarget, 'bundle' | 'name' | 'signer'>;
export type Prompt = Pick<Grant, 'id' | 'role' | 'control' | 'target'> & {
  execution: string;
  workspace: string;
};
export type ComputerStatus = {
  accessibility: boolean;
  capture: boolean;
  connected: boolean;
  targets: WindowTarget[];
  grants: Grant[];
  trusted: TrustedApp[];
};
export type OwnerAction =
  | { action: 'status' | 'permissions' | 'stop' }
  | {
      action: 'open-permission';
      vi?: boolean;
      permission: 'accessibility' | 'capture';
    }
  | { action: 'decide'; id: string; choice: 'deny' | 'once' | 'always' }
  | { action: 'revoke'; id: string }
  | { action: 'grant'; key: string; role: Role; control: boolean };
export type ComputerSession = { id: string; name: string; control: boolean };
export type ComputerPipBridge = {
  session: (execution: string) => Promise<ComputerSession | null>;
  onChange: (callback: (execution: string) => void) => () => void;
  show: (execution: string, session: string) => Promise<boolean>;
};
export type ComputerUse = (command: OwnerAction) => Promise<ComputerStatus>;
