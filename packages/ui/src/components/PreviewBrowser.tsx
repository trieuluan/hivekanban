import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
  type RefObject,
  type TouchEvent,
} from 'react';
import {
  ArrowClockwiseIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowSquareOutIcon,
  ArrowsLeftRightIcon,
  ArrowsOutCardinalIcon,
  CameraIcon,
  CaretDownIcon,
  CheckIcon,
  DeviceMobileIcon,
  GlobeIcon,
  LightningIcon,
  LockKeyIcon,
  MonitorIcon,
  PauseIcon,
  PlayIcon,
  SpinnerIcon,
  TerminalIcon,
  WrenchIcon,
} from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import { cn } from '../lib/cn';
import type { PreviewNavigationState } from './PreviewNavigation';

export const DESKTOP_MIN_WIDTH = 1280;
export const MOBILE_WIDTH = 390;
export const MOBILE_HEIGHT = 844;
export const PHONE_FRAME_PADDING = 24;
export const MIN_CUSTOM_WIDTH = 280;
export const MAX_CUSTOM_WIDTH = 3840;
export const MIN_CUSTOM_HEIGHT = 240;
export const MAX_CUSTOM_HEIGHT = 3840;

const CUSTOM_PRESETS = [
  { label: '375×812', width: 375, height: 812 },
  { label: '768×1024', width: 768, height: 1024 },
  { label: '1024×768', width: 1024, height: 768 },
  { label: '1440×900', width: 1440, height: 900 },
  { label: '1920×1080', width: 1920, height: 1080 },
] as const;

export type PreviewBrowserScreenSize =
  | 'desktop'
  | 'fluid'
  | 'mobile'
  | 'responsive';

export interface PreviewBrowserResponsiveDimensions {
  width: number;
  height: number;
}

export interface PreviewBrowserRepo {
  dev_server_script?: string | null;
}

interface PreviewBrowserProps {
  url?: string;
  autoDetectedUrl?: string;
  urlInputValue: string;
  urlInputRef: RefObject<HTMLInputElement>;
  onUrlInputChange: (value: string) => void;
  onUrlSubmit: () => void;
  onUrlEscape?: () => void;
  onOpenInNewTab: () => void;
  onRefresh: () => void;
  onStart: () => void;
  onStop: () => void;
  isStarting: boolean;
  isStopping: boolean;
  isServerRunning: boolean;
  screenSize: PreviewBrowserScreenSize;
  localDimensions: PreviewBrowserResponsiveDimensions;
  onScreenSizeChange: (size: PreviewBrowserScreenSize) => void;
  onResponsiveDimensionsChange?: (
    dimensions: PreviewBrowserResponsiveDimensions
  ) => void;
  onResizeStart: (
    direction: 'right' | 'bottom' | 'corner'
  ) => (e: MouseEvent | TouchEvent) => void;
  containerRef: RefObject<HTMLDivElement>;
  repos: PreviewBrowserRepo[];
  handleEditDevScript: () => void;
  handleFixDevScript?: () => void;
  hasFailedDevServer?: boolean;
  mobileScale: number;
  desktopScale?: number;
  responsiveScale?: number;
  containerSize?: { width: number; height: number };
  isResizing?: boolean;
  className?: string;
  navigation: PreviewNavigationState | null;
  onNavigateBack: () => void;
  onNavigateForward: () => void;
  isPageLoading?: boolean;
  onQuickOpenUrl?: (url: string) => void;
  inspectButton?: ReactNode;
  browserSlot: ReactNode;
  inspectorSlot?: ReactNode;
  isInspectorOpen?: boolean;
  onToggleInspector?: () => void;
  errorCount?: number;
  onCaptureScreenshot?: () => void;
  screenshotSavedLabel?: string | null;
}

export function PreviewBrowser({
  url,
  autoDetectedUrl,
  urlInputValue,
  urlInputRef,
  onUrlInputChange,
  onUrlSubmit,
  onUrlEscape,
  onOpenInNewTab,
  onRefresh,
  onStart,
  onStop,
  isStarting,
  isStopping,
  isServerRunning,
  screenSize,
  localDimensions,
  onScreenSizeChange,
  onResponsiveDimensionsChange,
  onResizeStart,
  containerRef,
  repos,
  handleEditDevScript,
  handleFixDevScript,
  hasFailedDevServer,
  mobileScale,
  desktopScale = 1,
  responsiveScale = 1,
  containerSize,
  isResizing = false,
  className,
  navigation,
  onNavigateBack,
  onNavigateForward,
  isPageLoading = false,
  onQuickOpenUrl,
  inspectButton,
  browserSlot,
  inspectorSlot,
  isInspectorOpen = false,
  onToggleInspector,
  errorCount = 0,
  onCaptureScreenshot,
  screenshotSavedLabel,
}: PreviewBrowserProps) {
  const { t } = useTranslation(['tasks', 'common']);
  const [viewportMenuOpen, setViewportMenuOpen] = useState(false);
  const [omniboxFocused, setOmniboxFocused] = useState(false);
  const viewportMenuRef = useRef<HTMLDivElement>(null);
  const customWidthInputRef = useRef<HTMLInputElement>(null);
  const [draftWidth, setDraftWidth] = useState(
    String(Math.round(localDimensions.width))
  );
  const [draftHeight, setDraftHeight] = useState(
    String(Math.round(localDimensions.height))
  );

  useEffect(() => {
    setDraftWidth(String(Math.round(localDimensions.width)));
    setDraftHeight(String(Math.round(localDimensions.height)));
  }, [localDimensions.height, localDimensions.width]);

  const applyCustomSize = (rawW: number, rawH: number) => {
    const nextW = Number.isFinite(rawW)
      ? Math.min(MAX_CUSTOM_WIDTH, Math.max(MIN_CUSTOM_WIDTH, Math.round(rawW)))
      : Math.round(localDimensions.width);
    const nextH = Number.isFinite(rawH)
      ? Math.min(
          MAX_CUSTOM_HEIGHT,
          Math.max(MIN_CUSTOM_HEIGHT, Math.round(rawH))
        )
      : Math.round(localDimensions.height);
    setDraftWidth(String(nextW));
    setDraftHeight(String(nextH));
    onResponsiveDimensionsChange?.({ width: nextW, height: nextH });
  };

  const commitDraftDimensions = (wStr = draftWidth, hStr = draftHeight) => {
    const parsedW = Number.parseInt(wStr, 10);
    const parsedH = Number.parseInt(hStr, 10);
    applyCustomSize(
      Number.isNaN(parsedW) ? localDimensions.width : parsedW,
      Number.isNaN(parsedH) ? localDimensions.height : parsedH
    );
  };

  useEffect(() => {
    if (!viewportMenuOpen) return;
    const onPointerDown = (e: globalThis.MouseEvent) => {
      if (
        viewportMenuRef.current &&
        !viewportMenuRef.current.contains(e.target as Node)
      ) {
        setViewportMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    return () => window.removeEventListener('mousedown', onPointerDown);
  }, [viewportMenuOpen]);

  const hasDevScript = repos.some(
    (repo) => repo.dev_server_script && repo.dev_server_script.trim() !== ''
  );

  const displayUrl = url ?? urlInputValue;
  const isHttps = displayUrl.startsWith('https://');
  const isLoopback =
    displayUrl.includes('localhost') || displayUrl.includes('127.0.0.1');

  const getViewportContainerStyle = (): CSSProperties => {
    switch (screenSize) {
      case 'mobile':
        return { width: MOBILE_WIDTH, height: MOBILE_HEIGHT };
      case 'responsive':
        return {
          width: localDimensions.width,
          height: localDimensions.height,
        };
      case 'desktop':
      case 'fluid':
      default:
        return { width: '100%', height: '100%' };
    }
  };
  const isFullBleed = screenSize === 'desktop' || screenSize === 'fluid';

  return (
    <div
      className={cn(
        'w-full h-full flex flex-col overflow-hidden bg-primary',
        className
      )}
    >
      {/* Single-Row Slim 40px Browser Toolbar (Antigravity Style) */}
      <div className="h-10 px-2 border-b border-border bg-secondary/40 flex items-center gap-1.5 shrink-0 relative z-20">
        {/* Back / Forward / Reload */}
        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            onClick={onNavigateBack}
            disabled={!navigation?.canGoBack}
            aria-label={t('preview.navigation.back', 'Back')}
            title={t('preview.navigation.back', 'Back')}
            className="size-7 rounded-sm inline-flex items-center justify-center text-low hover:text-normal hover:bg-primary/70 disabled:opacity-35 disabled:pointer-events-none transition-[transform,background-color,color] duration-150 ease-out active:scale-95 disabled:active:scale-100 motion-reduce:transition-none"
          >
            <ArrowLeftIcon className="size-3.5" />
          </button>
          <button
            type="button"
            onClick={onNavigateForward}
            disabled={!navigation?.canGoForward}
            aria-label={t('preview.navigation.forward', 'Forward')}
            title={t('preview.navigation.forward', 'Forward')}
            className="size-7 rounded-sm inline-flex items-center justify-center text-low hover:text-normal hover:bg-primary/70 disabled:opacity-35 disabled:pointer-events-none transition-[transform,background-color,color] duration-150 ease-out active:scale-95 disabled:active:scale-100 motion-reduce:transition-none"
          >
            <ArrowRightIcon className="size-3.5" />
          </button>
          <button
            type="button"
            onClick={onRefresh}
            aria-label={t('preview.toolbar.refresh')}
            title={t('preview.toolbar.refresh')}
            className="size-7 rounded-sm inline-flex items-center justify-center text-low hover:text-normal hover:bg-primary/70 transition-[transform,background-color,color] duration-150 ease-out active:scale-95 motion-reduce:transition-none"
          >
            <ArrowClockwiseIcon
              className={cn('size-3.5', isPageLoading && 'animate-spin text-brand')}
            />
          </button>
        </div>

        {/* Unified Omnibox */}
        <div className="flex-1 min-w-0 relative">
          <div className="h-7 px-2.5 rounded-md border border-border bg-primary focus-within:border-brand flex items-center gap-1.5 transition-colors">
            {isLoopback ? (
              <LightningIcon
                className="size-3.5 text-brand shrink-0"
                weight="fill"
              />
            ) : isHttps ? (
              <LockKeyIcon
                className="size-3.5 text-emerald-400 shrink-0"
                weight="fill"
              />
            ) : (
              <GlobeIcon className="size-3.5 text-low shrink-0" />
            )}
            <input
              ref={urlInputRef}
              type="text"
              value={urlInputValue}
              onFocus={() => setOmniboxFocused(true)}
              onBlur={() => {
                window.setTimeout(() => setOmniboxFocused(false), 150);
              }}
              onChange={(e) => onUrlInputChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  onUrlSubmit();
                  setOmniboxFocused(false);
                }
                if (e.key === 'Escape') {
                  e.stopPropagation();
                  onUrlEscape?.();
                  setOmniboxFocused(false);
                }
              }}
              placeholder={
                autoDetectedUrl ??
                'Tìm kiếm hoặc nhập địa chỉ web (https:// hoặc localhost)...'
              }
              className="flex-1 min-w-0 bg-transparent border-none outline-none font-mono text-xs text-normal placeholder:text-low"
            />
            {isPageLoading && (
              <SpinnerIcon className="size-3 text-brand animate-spin shrink-0" />
            )}
          </div>

          {omniboxFocused && (autoDetectedUrl || onQuickOpenUrl) && (
            <div className="absolute left-0 right-0 top-8 z-40 rounded-md border border-border bg-primary shadow-xl p-1 space-y-0.5 origin-top animate-in fade-in-0 zoom-in-95 slide-in-from-top-1 duration-150 ease-out motion-reduce:animate-none">
              {autoDetectedUrl && (
                <button
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    onQuickOpenUrl?.(autoDetectedUrl);
                    setOmniboxFocused(false);
                  }}
                  className="w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-sm text-xs text-normal hover:bg-secondary/70 transition-colors"
                >
                  <span className="flex items-center gap-1.5 font-mono truncate">
                    <LightningIcon
                      className="size-3.5 text-emerald-400 shrink-0"
                      weight="fill"
                    />
                    <span className="truncate">{autoDetectedUrl}</span>
                  </span>
                  <span className="text-[10px] text-emerald-400 shrink-0">
                    {isServerRunning ? 'Running' : 'Dev URL'}
                  </span>
                </button>
              )}
              {onQuickOpenUrl && (
                <button
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    onQuickOpenUrl('https://www.google.com');
                    setOmniboxFocused(false);
                  }}
                  className="w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-sm text-xs text-normal hover:bg-secondary/70 transition-colors"
                >
                  <span className="flex items-center gap-1.5 font-mono truncate">
                    <GlobeIcon className="size-3.5 text-low shrink-0" />
                    <span>https://www.google.com</span>
                  </span>
                  <span className="text-[10px] text-low shrink-0">Google</span>
                </button>
              )}
            </div>
          )}
        </div>

        {/* Right Compact Controls: Viewport + DevServer Popover | Console/F12 | Camera | External */}
        <div className="flex items-center gap-1 shrink-0">
          <div ref={viewportMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setViewportMenuOpen((v) => !v)}
              title={
                screenSize === 'desktop' && desktopScale < 0.995
                  ? `Desktop ${DESKTOP_MIN_WIDTH}px (${Math.round(desktopScale * 100)}%) — Viewport & Dev Server`
                  : 'Kích thước Viewport & Dev Server'
              }
              aria-label="Viewport & Dev Server"
              className="h-7 px-2 rounded-sm border border-border bg-primary hover:bg-secondary text-normal inline-flex items-center gap-1 text-xs transition-[transform,background-color,color,border-color] duration-150 ease-out active:scale-95 motion-reduce:transition-none"
            >
              {screenSize === 'mobile' ? (
                <DeviceMobileIcon className="size-3.5" />
              ) : screenSize === 'responsive' || screenSize === 'fluid' ? (
                <ArrowsOutCardinalIcon className="size-3.5" />
              ) : (
                <MonitorIcon className="size-3.5" />
              )}
              {screenSize === 'desktop' && desktopScale < 0.995 && (
                <span className="font-mono text-[11px] text-low">
                  {Math.round(desktopScale * 100)}%
                </span>
              )}
              {screenSize === 'responsive' && (
                <span className="font-mono text-[11px] text-low">
                  {Math.round(localDimensions.width)}×
                  {Math.round(localDimensions.height)}
                  {responsiveScale < 0.995
                    ? ` (${Math.round(responsiveScale * 100)}%)`
                    : ''}
                </span>
              )}
              {isServerRunning && (
                <span className="size-1.5 rounded-full bg-emerald-400" />
              )}
              <CaretDownIcon
                className={cn(
                  'size-3 text-low transition-transform duration-150 ease-out motion-reduce:transition-none',
                  viewportMenuOpen && 'rotate-180'
                )}
              />
            </button>

            {viewportMenuOpen && (
              <div className="absolute right-0 top-8 w-72 rounded-md border border-border bg-primary shadow-xl p-2 space-y-2.5 z-40 origin-top-right animate-in fade-in-0 zoom-in-95 slide-in-from-top-1 duration-150 ease-out motion-reduce:animate-none">
                <div className="space-y-1.5">
                  <div className="text-[11px] font-medium text-low px-0.5">
                    Kích thước hiển thị
                  </div>
                  <div className="grid grid-cols-2 gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        onScreenSizeChange('desktop');
                        setViewportMenuOpen(false);
                      }}
                      className={cn(
                        'px-2 py-1 rounded-sm border text-xs font-medium transition-colors',
                        screenSize === 'desktop'
                          ? 'bg-brand text-white border-brand'
                          : 'bg-secondary/40 text-normal border-border hover:bg-secondary'
                      )}
                    >
                      Desktop (1280)
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onScreenSizeChange('fluid');
                        setViewportMenuOpen(false);
                      }}
                      className={cn(
                        'px-2 py-1 rounded-sm border text-xs font-medium transition-colors',
                        screenSize === 'fluid'
                          ? 'bg-brand text-white border-brand'
                          : 'bg-secondary/40 text-normal border-border hover:bg-secondary'
                      )}
                    >
                      Fluid (100%)
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onScreenSizeChange('mobile');
                        setViewportMenuOpen(false);
                      }}
                      className={cn(
                        'px-2 py-1 rounded-sm border text-xs font-medium transition-colors',
                        screenSize === 'mobile'
                          ? 'bg-brand text-white border-brand'
                          : 'bg-secondary/40 text-normal border-border hover:bg-secondary'
                      )}
                    >
                      Mobile (390)
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onScreenSizeChange('responsive');
                        window.requestAnimationFrame(() => {
                          customWidthInputRef.current?.focus();
                          customWidthInputRef.current?.select();
                        });
                      }}
                      className={cn(
                        'px-2 py-1 rounded-sm border text-xs font-medium transition-colors',
                        screenSize === 'responsive'
                          ? 'bg-brand text-white border-brand'
                          : 'bg-secondary/40 text-normal border-border hover:bg-secondary'
                      )}
                    >
                      Custom
                    </button>
                  </div>
                  {screenSize === 'desktop' && (
                    <div className="text-[11px] text-low px-0.5 font-ibm-plex-mono">
                      {desktopScale < 0.995
                        ? `Auto-fit: 1280px (${Math.round(desktopScale * 100)}%)`
                        : 'Tỉ lệ chuẩn: 100% (>= 1280px)'}
                    </div>
                  )}
                  {screenSize === 'fluid' && (
                    <div className="text-[11px] text-low px-0.5 font-ibm-plex-mono">
                      {containerSize &&
                      containerSize.width > 0 &&
                      containerSize.height > 0
                        ? `Khung thật: ${containerSize.width}×${containerSize.height}px (100% · cuộn ngang nếu tràn)`
                        : 'Tỉ lệ thật: 100% theo độ rộng khung hiện tại'}
                    </div>
                  )}
                  {screenSize === 'responsive' && (
                    <div className="border-t border-border/70 pt-2 space-y-2">
                      <div className="flex items-center gap-1.5">
                        <label className="flex-1 min-w-0 flex items-center gap-1 rounded-sm border border-border bg-secondary/40 focus-within:border-brand px-1.5 py-1">
                          <span className="text-[10px] font-ibm-plex-mono text-low shrink-0">
                            W
                          </span>
                          <input
                            ref={customWidthInputRef}
                            type="number"
                            min={MIN_CUSTOM_WIDTH}
                            max={MAX_CUSTOM_WIDTH}
                            aria-label="Chiều rộng Custom"
                            value={draftWidth}
                            onChange={(e) => setDraftWidth(e.target.value)}
                            onBlur={() => commitDraftDimensions()}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                commitDraftDimensions();
                              } else if (
                                e.shiftKey &&
                                (e.key === 'ArrowUp' || e.key === 'ArrowDown')
                              ) {
                                e.preventDefault();
                                const cur =
                                  Number.parseInt(draftWidth, 10) ||
                                  localDimensions.width;
                                const delta = e.key === 'ArrowUp' ? 10 : -10;
                                applyCustomSize(
                                  cur + delta,
                                  localDimensions.height
                                );
                              }
                            }}
                            className="w-full min-w-0 bg-transparent border-none outline-none font-ibm-plex-mono text-xs text-normal [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                          />
                        </label>
                        <span className="text-xs text-low shrink-0">×</span>
                        <label className="flex-1 min-w-0 flex items-center gap-1 rounded-sm border border-border bg-secondary/40 focus-within:border-brand px-1.5 py-1">
                          <span className="text-[10px] font-ibm-plex-mono text-low shrink-0">
                            H
                          </span>
                          <input
                            type="number"
                            min={MIN_CUSTOM_HEIGHT}
                            max={MAX_CUSTOM_HEIGHT}
                            aria-label="Chiều cao Custom"
                            value={draftHeight}
                            onChange={(e) => setDraftHeight(e.target.value)}
                            onBlur={() => commitDraftDimensions()}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                commitDraftDimensions();
                              } else if (
                                e.shiftKey &&
                                (e.key === 'ArrowUp' || e.key === 'ArrowDown')
                              ) {
                                e.preventDefault();
                                const cur =
                                  Number.parseInt(draftHeight, 10) ||
                                  localDimensions.height;
                                const delta = e.key === 'ArrowUp' ? 10 : -10;
                                applyCustomSize(
                                  localDimensions.width,
                                  cur + delta
                                );
                              }
                            }}
                            className="w-full min-w-0 bg-transparent border-none outline-none font-ibm-plex-mono text-xs text-normal [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                          />
                        </label>
                        <button
                          type="button"
                          onClick={() =>
                            applyCustomSize(
                              localDimensions.height,
                              localDimensions.width
                            )
                          }
                          aria-label="Xoay ngang dọc"
                          title="Đổi chiều rộng ↔ chiều cao"
                          className="size-7 shrink-0 rounded-sm border border-border bg-secondary/40 hover:bg-secondary text-low hover:text-normal inline-flex items-center justify-center transition-colors active:scale-95"
                        >
                          <ArrowsLeftRightIcon className="size-3.5" />
                        </button>
                      </div>

                      <div className="flex flex-wrap gap-1">
                        {CUSTOM_PRESETS.map((preset) => {
                          const isActivePreset =
                            Math.round(localDimensions.width) ===
                              preset.width &&
                            Math.round(localDimensions.height) ===
                              preset.height;
                          return (
                            <button
                              key={preset.label}
                              type="button"
                              onClick={() =>
                                applyCustomSize(preset.width, preset.height)
                              }
                              className={cn(
                                'px-1.5 py-0.5 rounded-sm border font-ibm-plex-mono text-[11px] transition-colors',
                                isActivePreset
                                  ? 'border-brand bg-brand/15 text-brand font-medium'
                                  : 'border-border bg-secondary/40 text-low hover:text-normal hover:bg-secondary'
                              )}
                            >
                              {preset.label}
                            </button>
                          );
                        })}
                      </div>

                      <div className="text-[11px] text-low px-0.5 font-ibm-plex-mono">
                        {responsiveScale < 0.995
                          ? `Auto-fit: ${Math.round(responsiveScale * 100)}% · Kéo góc khung để co giãn`
                          : 'Tỉ lệ: 100% · Kéo viền/góc khung để co giãn'}
                      </div>
                    </div>
                  )}
                </div>

                <div className="border-t border-border pt-2 space-y-1.5">
                  <div className="flex items-center justify-between text-[11px] px-0.5">
                    <span className="text-low">Dev Server</span>
                    <span
                      className={cn(
                        'font-medium',
                        isServerRunning ? 'text-emerald-400' : 'text-low'
                      )}
                    >
                      {isServerRunning ? '● Running' : '○ Stopped'}
                    </span>
                  </div>
                  <div className="flex items-center gap-1">
                    {hasDevScript && (
                      <button
                        type="button"
                        disabled={
                          isServerRunning ? isStopping : isStarting
                        }
                        onClick={isServerRunning ? onStop : onStart}
                        className="flex-1 inline-flex items-center justify-center gap-1 px-2 py-1 rounded-sm border border-border bg-secondary/50 hover:bg-secondary text-xs text-normal transition-colors disabled:opacity-50"
                      >
                        {isServerRunning ? (
                          isStopping ? (
                            <SpinnerIcon className="size-3 animate-spin" />
                          ) : (
                            <PauseIcon className="size-3" />
                          )
                        ) : isStarting ? (
                          <SpinnerIcon className="size-3 animate-spin" />
                        ) : (
                          <PlayIcon className="size-3" />
                        )}
                        <span>
                          {isServerRunning
                            ? t('preview.toolbar.stopDevServer', 'Stop')
                            : t('preview.toolbar.startDevServer', 'Start')}
                        </span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        handleEditDevScript();
                        setViewportMenuOpen(false);
                      }}
                      className="px-2 py-1 rounded-sm border border-border bg-secondary/50 hover:bg-secondary text-xs text-low hover:text-normal transition-colors"
                    >
                      Script
                    </button>
                    {hasFailedDevServer && handleFixDevScript && (
                      <button
                        type="button"
                        onClick={() => {
                          handleFixDevScript();
                          setViewportMenuOpen(false);
                        }}
                        title={t('scriptFixer.fixScript')}
                        className="p-1 rounded-sm border border-border bg-secondary/50 hover:bg-secondary text-warning"
                      >
                        <WrenchIcon className="size-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>

          {inspectButton}
          {onToggleInspector && (
            <button
              type="button"
              onClick={onToggleInspector}
              aria-label="Console & DevTools"
              title="Console & Network / Chromium DevTools (F12)"
              className={cn(
                'h-7 px-2 rounded-sm inline-flex items-center gap-1 text-xs transition-[transform,background-color,color,border-color] duration-150 ease-out active:scale-95 motion-reduce:transition-none',
                isInspectorOpen
                  ? 'bg-primary text-high border border-border'
                  : 'text-low hover:text-normal hover:bg-primary/70'
              )}
            >
              <TerminalIcon className="size-3.5" weight="bold" />
              {errorCount > 0 && (
                <span className="rounded-full bg-error/20 px-1 text-[10px] font-ibm-plex-mono text-error">
                  {errorCount}
                </span>
              )}
            </button>
          )}

          {onCaptureScreenshot && (
            <button
              type="button"
              onClick={onCaptureScreenshot}
              aria-label="Chụp ảnh đính kèm vào Chat"
              title={
                screenshotSavedLabel
                  ? `Đã đính kèm: ${screenshotSavedLabel}`
                  : 'Chụp ảnh màn hình đính kèm vào Chat & Artifacts'
              }
              className={cn(
                'size-7 rounded-sm inline-flex items-center justify-center transition-[transform,background-color,color] duration-150 ease-out active:scale-95 motion-reduce:transition-none',
                screenshotSavedLabel
                  ? 'text-emerald-400 bg-emerald-500/15'
                  : 'text-low hover:text-normal hover:bg-primary/70'
              )}
            >
              {screenshotSavedLabel ? (
                <CheckIcon className="size-3.5" weight="bold" />
              ) : (
                <CameraIcon className="size-3.5" />
              )}
            </button>
          )}

          <button
            type="button"
            onClick={onOpenInNewTab}
            aria-label={t('preview.toolbar.openInTab')}
            title={t('preview.toolbar.openInTab')}
            className="size-7 rounded-sm inline-flex items-center justify-center text-low hover:text-normal hover:bg-primary/70 transition-[transform,background-color,color] duration-150 ease-out active:scale-95 motion-reduce:transition-none"
          >
            <ArrowSquareOutIcon className="size-3.5" />
          </button>
        </div>
      </div>

      {/* Full-Bleed Edge-to-Edge Viewport Area */}
      <div
        ref={containerRef}
        className={cn(
          'flex-1 min-h-0 relative flex flex-col',
          isFullBleed
            ? 'p-0 overflow-hidden'
            : 'p-4 overflow-hidden bg-secondary/40'
        )}
      >
        <div
          className={cn(
            'flex-1 min-h-0',
            isFullBleed
              ? 'w-full h-full'
              : 'flex items-center justify-center'
          )}
        >
          {screenSize === 'mobile' ? (
            <div
              className="bg-primary rounded-[2rem] p-3 shadow-xl border border-border origin-center"
              style={{
                transform:
                  mobileScale < 1 ? `scale(${mobileScale})` : undefined,
              }}
            >
              <div
                className="rounded-[1.5rem] overflow-hidden"
                style={{ width: MOBILE_WIDTH, height: MOBILE_HEIGHT }}
              >
                {browserSlot}
              </div>
            </div>
          ) : screenSize === 'responsive' ? (
            <div
              data-testid="custom-viewport-frame"
              className="relative shrink-0 rounded-md border border-border shadow-xl bg-primary"
              style={{
                width: Math.max(
                  1,
                  Math.round(localDimensions.width * responsiveScale)
                ),
                height: Math.max(
                  1,
                  Math.round(localDimensions.height * responsiveScale)
                ),
              }}
            >
              <div className="w-full h-full rounded-md overflow-hidden relative">
                {browserSlot}
              </div>
              {isResizing && (
                <>
                  <div className="absolute inset-0 z-30 cursor-nwse-resize" />
                  <div className="pointer-events-none absolute top-2 left-1/2 -translate-x-1/2 z-40 rounded-full bg-primary/95 border border-border px-2.5 py-0.5 text-[11px] font-ibm-plex-mono text-high shadow-lg">
                    {Math.round(localDimensions.width)} ×{' '}
                    {Math.round(localDimensions.height)}
                    {responsiveScale < 0.995
                      ? ` (${Math.round(responsiveScale * 100)}%)`
                      : ''}
                  </div>
                </>
              )}
              <div
                className="absolute top-0 -right-1.5 w-3 h-full z-30 cursor-ew-resize flex items-center justify-center group"
                onMouseDown={onResizeStart('right')}
                onTouchStart={onResizeStart('right')}
              >
                <div className="h-8 w-1 rounded-full bg-border group-hover:bg-brand transition-colors" />
              </div>
              <div
                className="absolute -bottom-1.5 left-0 w-full h-3 z-30 cursor-ns-resize flex items-center justify-center group"
                onMouseDown={onResizeStart('bottom')}
                onTouchStart={onResizeStart('bottom')}
              >
                <div className="w-8 h-1 rounded-full bg-border group-hover:bg-brand transition-colors" />
              </div>
              <div
                className="absolute -bottom-2 -right-2 w-5 h-5 z-30 cursor-nwse-resize flex items-center justify-center rounded-sm bg-secondary/90 border border-border group hover:border-brand transition-colors shadow-sm"
                onMouseDown={onResizeStart('corner')}
                onTouchStart={onResizeStart('corner')}
                title="Kéo để thay đổi kích thước Custom"
              >
                <svg
                  className="size-2.5 text-low group-hover:text-brand"
                  viewBox="0 0 10 10"
                  fill="none"
                >
                  <path
                    d="M9 1L1 9M9 5L5 9"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                  />
                </svg>
              </div>
            </div>
          ) : (
            <div
              className="relative w-full h-full overflow-hidden"
              style={getViewportContainerStyle()}
            >
              {browserSlot}
            </div>
          )}
        </div>
        {isInspectorOpen && inspectorSlot}
      </div>
    </div>
  );
}
