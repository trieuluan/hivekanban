import { useEffect, useRef, useState } from 'react';
import { PauseIcon, PlayIcon } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';

function clock(seconds: number) {
  return (
    Math.floor(seconds / 60) +
    ':' +
    String(Math.floor(seconds % 60)).padStart(2, '0')
  );
}

// Only decode the inline preview already returned by the handler.
async function peaks(src: string) {
  const raw = atob(src.slice(src.indexOf(',') + 1));
  const bytes = Uint8Array.from(raw, (c) => c.charCodeAt(0));
  const context = new OfflineAudioContext(1, 1, 16000);
  const buffer = await context.decodeAudioData(bytes.buffer);
  const samples = buffer.getChannelData(0);
  const bars = new Array<number>(90).fill(0);
  for (let i = 0; i < samples.length; i++) {
    const k = Math.floor((i * bars.length) / samples.length);
    bars[k] = Math.max(bars[k]!, Math.abs(samples[i]!));
  }
  const max = Math.max(...bars, 0.001);
  return bars.map((h) => Math.max(2, Math.round(Math.sqrt(h / max) * 24)));
}

export function PluginAudioPreview({
  src,
  label,
}: {
  src: string;
  label: string;
}) {
  const { t } = useTranslation('settings');
  const audio = useRef<HTMLAudioElement>(null);
  const [bars, setBars] = useState<number[]>([]);
  const [duration, setDuration] = useState(0);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [native, setNative] = useState(false);
  useEffect(() => {
    let active = true;
    peaks(src)
      .then((b) => {
        if (active) setBars(b);
      })
      .catch(() => {
        if (active) setNative(true);
      });
    return () => {
      active = false;
    };
  }, [src]);
  return (
    <div className="flex min-w-0 flex-1 basis-52 items-center gap-2">
      <audio
        ref={audio}
        controls={native}
        className={native ? 'h-9 w-full' : 'hidden'}
        src={src}
        aria-label={label}
        onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
        onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onError={() => setNative(true)}
      />
      {!native && (
        <>
          <button
            type="button"
            className="grid h-7 w-7 shrink-0 place-items-center rounded-full border border-brand/40 bg-brand/10 text-brand"
            disabled={!duration}
            aria-label={playing ? t('settings.plugins.detail.pause') : label}
            onClick={() => {
              const player = audio.current;
              if (!player) return;
              if (player.paused)
                void player.play().catch(() => setNative(true));
              else player.pause();
            }}
          >
            {playing ? <PauseIcon weight="fill" /> : <PlayIcon weight="fill" />}
          </button>
          <div className="relative h-7 min-w-0 flex-1 focus-within:ring-1 focus-within:ring-brand">
            <svg
              viewBox="0 0 360 28"
              preserveAspectRatio="none"
              aria-hidden
              className="h-full w-full"
            >
              {bars.map((h, i) => (
                <rect
                  key={i}
                  x={4 * i}
                  y={14 - h / 2}
                  width={2.5}
                  height={h}
                  rx={1}
                  fill="currentColor"
                  className={
                    i / bars.length < time / duration
                      ? 'text-brand'
                      : 'text-low'
                  }
                />
              ))}
            </svg>
            <input
              type="range"
              aria-label={label}
              min={0}
              max={duration}
              step={0.01}
              value={time}
              onChange={(e) => {
                if (audio.current)
                  audio.current.currentTime = e.target.valueAsNumber;
              }}
              className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
            />
          </div>
          <span className="font-mono text-xs text-normal">
            {clock(time)} / {clock(duration)}
          </span>
        </>
      )}
    </div>
  );
}
