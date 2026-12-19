import { useSyncExternalStore } from 'react';
import { GaugeIcon } from '@phosphor-icons/react';
import {
  graphicsMode,
  modes,
  setGraphics,
  subscribeGraphics,
  type Mode,
} from './graphics';
export function GraphicsSelect() {
  const mode = useSyncExternalStore(subscribeGraphics, graphicsMode);
  return (
    <label className="orbit-graphics" title={'Đồ họa · ' + modes[mode]}>
      <GaugeIcon size={16} />
      <span>{modes[mode]} ⌄</span>
      <select
        aria-label="Đồ họa Orbit"
        value={mode}
        onChange={(e) => setGraphics(e.target.value as Mode)}
      >
        {Object.entries(modes).map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>
    </label>
  );
}
