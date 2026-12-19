export type ExtensionAction =
  | 'install'
  | 'choose'
  | 'enable'
  | 'disable'
  | 'uninstall'
  | 'rollback';
export type ExtensionStatus = {
  enabled: boolean;
  version?: string;
  previous?: string;
  available?: string;
  broken?: boolean;
};
export interface DesktopExtensions {
  status: (catalog?: boolean) => Promise<ExtensionStatus>;
  change: (action: ExtensionAction) => Promise<ExtensionStatus>;
}
