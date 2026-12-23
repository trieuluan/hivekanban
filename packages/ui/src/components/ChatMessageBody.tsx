import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { CaretDownIcon } from "@phosphor-icons/react";
import { useTranslation } from "react-i18next";
import { cn } from "../lib/cn";

const MAX_COLLAPSED_HEIGHT = 320;

// Limit both dense single lines and tall logs before mounting Lexical.
export function messagePreview(text: string) {
  const limit = 1800;
  const head = text.slice(0, limit);
  let end = 0;
  for (let line = 0; line < 32; line++) {
    const next = head.indexOf("\n", end);
    if (next < 0) {
      if (text.length <= limit) return text;
      const boundary = Math.max(head.lastIndexOf("\n"), head.lastIndexOf(" "));
      end = boundary > limit / 2 ? boundary : limit;
      break;
    }
    end = next + 1;
  }
  if (end >= text.length) return text;
  if (/[\uD800-\uDBFF]/.test(text[end - 1])) end--;
  return text.slice(0, end) + "…";
}

/** Relative send time ("2 min ago"); the full date is in the tooltip. */
export function ChatTimestamp({
  timestamp,
  className,
}: {
  timestamp?: string | null;
  className?: string;
}) {
  const { i18n } = useTranslation("tasks");
  const date = timestamp ? new Date(timestamp) : null;
  const locale = i18n.resolvedLanguage ?? i18n.language;
  const seconds = date ? (date.getTime() - Date.now()) / 1000 : NaN;
  const unit =
    Math.abs(seconds) < 60
      ? "second"
      : Math.abs(seconds) < 3600
        ? "minute"
        : Math.abs(seconds) < 86400
          ? "hour"
          : "day";
  const divisor = { second: 1, minute: 60, hour: 3600, day: 86400 }[unit];
  if (!date || !Number.isFinite(seconds)) return null;
  return (
    <time
      dateTime={date.toISOString()}
      title={new Intl.DateTimeFormat(locale, {
        dateStyle: "full",
        timeStyle: "long",
      }).format(date)}
      className={cn("px-1 text-[11px] text-low", className)}
    >
      {new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(
        Math.round(seconds / divisor),
        unit,
      )}
    </time>
  );
}

export function ChatMessageBody({
  content,
  children,
  timestamp,
  timestampAlign = "end",
}: {
  content: string;
  children: (visible: string) => ReactNode;
  /** Shown under the body on hover (inside a `group/msg`). */
  timestamp?: string | null;
  timestampAlign?: "start" | "end";
}) {
  const { t } = useTranslation("tasks");
  const bodyId = useId();
  const bodyWrapperRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const toggleButtonRef = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const preview = messagePreview(content);
  const deferred = preview !== content;
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;

  useLayoutEffect(() => {
    const element = contentRef.current;
    if (!element) return;

    // Measure synchronously before first paint and toggle the button/mask classes
    // imperatively so ancestor row virtualizer `measureElement` refs see the
    // exact final height on Commit 1 without waiting for a follow-up render.
    const measure = () => {
      const rectHeight = element.getBoundingClientRect().height;
      const measuredHeight = rectHeight > 0 ? rectHeight : element.scrollHeight;
      // Keep image captions and download controls visible in short replies.
      const nextOverflows =
        deferred ||
        (measuredHeight > MAX_COLLAPSED_HEIGHT &&
          !element.querySelector("[data-artifact-image]"));

      const buttonEl = toggleButtonRef.current;
      if (buttonEl) {
        buttonEl.classList.toggle("hidden", !nextOverflows);
        buttonEl.classList.toggle("inline-flex", nextOverflows);
      }

      const wrapperEl = bodyWrapperRef.current;
      if (wrapperEl) {
        wrapperEl.classList.toggle(
          "max-h-[320px]",
          nextOverflows && !expandedRef.current,
        );
        wrapperEl.classList.toggle(
          "[mask-image:linear-gradient(to_bottom,black_75%,transparent)]",
          nextOverflows && !expandedRef.current,
        );
      }

      setOverflows((prev) => (prev === nextOverflows ? prev : nextOverflows));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [deferred]);

  const collapsed = overflows && !expanded;
  return (
    <div className="min-w-0 max-w-full">
      <div
        ref={bodyWrapperRef}
        id={bodyId}
        className={cn(
          "min-w-0 max-w-full overflow-x-clip rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-current",
          collapsed && "max-h-[320px] overflow-y-hidden",
          collapsed &&
            "[mask-image:linear-gradient(to_bottom,black_75%,transparent)]",
        )}
      >
        <div
          ref={contentRef}
          className="ship-message-body flow-root min-w-0 max-w-full font-ibm-plex-sans text-[14px] leading-[1.55] [overflow-wrap:anywhere] [&>div]:text-[length:inherit] [&_.wysiwyg]:text-[length:inherit] [&_pre]:max-w-full [&_pre]:overflow-x-auto [&_table]:text-[length:inherit] [&_a]:text-inherit [&_a]:underline [&_a]:underline-offset-2 [&_blockquote]:text-inherit"
        >
          {children(expanded ? content : preview)}
        </div>
      </div>
      <button
        ref={toggleButtonRef}
        type="button"
        aria-expanded={expanded}
        aria-controls={bodyId}
        onClick={() => setExpanded((value) => !value)}
        className={cn(
          "mt-2 min-h-8 items-center gap-1 rounded-sm text-[12px] font-medium text-current underline underline-offset-4 hover:no-underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-current",
          overflows ? "inline-flex" : "hidden",
        )}
      >
        {expanded ? t("conversation.showLess") : t("conversation.showMore")}
        <CaretDownIcon
          aria-hidden="true"
          className={cn("size-icon-xs", expanded && "rotate-180")}
        />
      </button>
      {timestamp && (
        <div
          className={cn(
            "mt-1 flex opacity-0 transition-opacity group-hover/msg:opacity-100 motion-reduce:transition-none",
            timestampAlign === "end" ? "justify-end" : "justify-start",
          )}
        >
          <ChatTimestamp timestamp={timestamp} className="px-0" />
        </div>
      )}
    </div>
  );
}
