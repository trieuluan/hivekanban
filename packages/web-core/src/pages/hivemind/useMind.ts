import { useTranslation } from 'react-i18next';
import vietnamese from '../../i18n/locales/vi/hivemind.json';

const phrases: Readonly<Record<string, string>> = vietnamese;
const label: Record<string, string> = {
  active: 'Active',
  pending: 'Pending',
  rejected: 'Rejected',
  disabled: 'Disabled',
  reverted: 'Rolled back',
  queued: 'Queued',
  running: 'Running',
  interrupted: 'Interrupted',
  completed: 'Completed',
  failed: 'Failed',
  passed: 'Passed',
  blocked: 'Blocked',
  unknown: 'Unverified',
  pass: 'Passed',
  fail: 'Failed',
  skill: 'Learned skill',
  overlay: 'Skill overlay',
  prompt: 'Captain prompt',
  setup: 'Setup script',
  cleanup: 'Cleanup script',
  dev: 'Dev server script',
  archive: 'Archive',
  win: 'Win',
  loss: 'Loss',
  tie: 'Tie',
  used: 'Used',
  superseded: 'Superseded',
  stopped: 'Stopped',
  cancelled: 'Cancelled',
  applied: 'Applied',
};
// Follow Settings, including browser detection. Never translate arbitrary user text.
export function useMind() {
  const { i18n } = useTranslation();
  const vi = (i18n.resolvedLanguage ?? i18n.language)?.startsWith('vi');
  const locale = vi ? 'vi-VN' : 'en-US';
  function tr(key: string) {
    return vi && Object.hasOwn(phrases, key) ? phrases[key] : key;
  }
  tr.status = (code: string) => {
    if (vi) {
      const arm = /^Arm ([AB]) · request (\d+)$/.exec(code);
      if (arm)
        return tr('Arm') + ' ' + arm[1] + ' · ' + tr('request') + ' ' + arm[2];
      if (/^Turn \d+$/.test(code)) return tr('Turn') + code.slice(4);
    }
    return vi && Object.hasOwn(phrases, code)
      ? phrases[code]
      : Object.hasOwn(label, code)
        ? label[code]
        : tr(code);
  };
  tr.time = (input: string) => {
    const date = new Date(
      /^\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d(\.\d+)?$/.test(input)
        ? input.replace(' ', 'T') + 'Z'
        : input
    );
    return isNaN(date.getTime())
      ? input
      : date.toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' });
  };
  tr.error = (message: string) =>
    vi && !Object.hasOwn(phrases, message)
      ? tr('Action failed. Check the details and try again.') + ' ' + message
      : tr(message);
  tr.locale = locale;
  return tr;
}
