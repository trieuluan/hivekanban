import { useTranslation } from "react-i18next";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./KeyboardDialog";
import NiceModal, { useModal } from "@ebay/nice-modal-react";
import {
  WarningIcon,
  InfoIcon,
  CheckCircleIcon,
  XCircleIcon,
  FolderOpenIcon,
  GitBranchIcon,
  GitMergeIcon,
  type Icon,
} from "@phosphor-icons/react";
import { cn } from "../lib/cn";
import { defineModal, type ConfirmResult } from "../lib/modals";

export interface ConfirmDialogProps {
  title: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  variant?: "default" | "destructive" | "info" | "success" | "merge";
  icon?: boolean;
  showCancelButton?: boolean;
  note?: string;
  target?: {
    label: string;
    branch?: string | null;
  };
}

type ConfirmVariant = NonNullable<ConfirmDialogProps["variant"]>;

const BADGES = {
  destructive: [
    WarningIcon,
    "bg-rose-500/15 text-rose-700 dark:text-rose-400 ring-1 ring-rose-500/35 shadow-[0_0_20px_-4px_rgba(244,63,94,0.35)]",
  ],
  merge: [
    GitMergeIcon,
    "bg-brand/15 text-brand ring-1 ring-brand/35 shadow-[0_0_20px_-4px_rgba(245,158,11,0.35)]",
  ],
  info: [InfoIcon, "bg-sky-500/15 text-sky-500 ring-1 ring-sky-500/35"],
  success: [
    CheckCircleIcon,
    "bg-emerald-500/15 text-emerald-500 ring-1 ring-emerald-500/35",
  ],
  default: [XCircleIcon, "bg-secondary text-normal ring-1 ring-border"],
} as const;

/** Round icon at the top of every confirmation popup. */
export function ConfirmBadge({
  variant = "default",
  icon,
}: {
  variant?: ConfirmVariant;
  icon?: Icon;
}) {
  const [Fallback, style] = BADGES[variant];
  const Glyph = icon ?? Fallback;
  return (
    <div
      className={cn(
        "mx-auto flex h-12 w-12 shrink-0 items-center justify-center rounded-full",
        style,
      )}
    >
      <Glyph className="size-6" weight="duotone" />
    </div>
  );
}

/** Chip naming what a confirmation acts on. */
export function ConfirmTarget({
  label,
  branch,
  icon: Override,
}: NonNullable<ConfirmDialogProps["target"]> & { icon?: Icon }) {
  return (
    <div className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-border/80 bg-secondary/60 px-3 py-1.5 text-xs text-normal">
      {Override ? (
        <Override className="size-3.5 shrink-0 text-low" weight="bold" />
      ) : branch?.trim() === "__direct__" ? (
        <FolderOpenIcon
          className="size-3.5 shrink-0 text-sky-400"
          weight="bold"
        />
      ) : (
        <GitBranchIcon
          className="size-3.5 shrink-0 text-low"
          weight="bold"
        />
      )}
      <span className="truncate font-medium text-high">
        {label}
      </span>
      {branch && (
        <span className="truncate font-ibm-plex-mono text-[11px] text-low">
          ·{" "}
          {branch.trim() === "__direct__"
            ? "Folder trực tiếp"
            : branch}
        </span>
      )}
    </div>
  );
}

const ConfirmDialogImpl = NiceModal.create<ConfirmDialogProps>((props) => {
  const { t } = useTranslation(["tasks", "common"]);
  const modal = useModal();
  const {
    title,
    message,
    confirmText = t("common:confirm.defaultConfirm"),
    cancelText = t("common:confirm.defaultCancel"),
    variant = "default",
    icon = true,
    showCancelButton = true,
    note,
    target,
  } = props;

  const handleConfirm = () => {
    modal.resolve("confirmed" as ConfirmResult);
    modal.hide();
  };

  const handleCancel = () => {
    modal.resolve("canceled" as ConfirmResult);
    modal.hide();
  };

  const confirmBtnClass =
    variant === "destructive"
      ? "bg-rose-600 text-white hover:bg-rose-500"
      : "bg-brand text-on-brand hover:bg-brand-hover";

  return (
    <Dialog open={modal.visible} onOpenChange={handleCancel} confirm>
      <DialogContent className="w-full gap-4">
        <DialogHeader className="w-full items-center space-y-3 text-center">
          {icon && <ConfirmBadge variant={variant} />}
          <DialogTitle>{title}</DialogTitle>
          {target && <ConfirmTarget {...target} />}
          <DialogDescription className="mx-auto max-h-[45dvh] w-full max-w-[330px] overflow-y-auto text-center text-xs leading-relaxed text-low whitespace-pre-line">
            {message}
          </DialogDescription>
          {note && (
            <div className="w-full rounded-lg border border-border/80 bg-secondary/50 px-3 py-2 text-center text-[11px] text-normal">
              {note}
            </div>
          )}
        </DialogHeader>

        <DialogFooter>
          {showCancelButton && (
            <button
              type="button"
              onClick={handleCancel}
              className="rounded-lg border border-border bg-secondary text-normal hover:text-high"
            >
              {cancelText}
            </button>
          )}
          <button
            type="button"
            onClick={handleConfirm}
            className={cn("rounded-lg", confirmBtnClass)}
          >
            {confirmText}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
});

export const ConfirmDialog = defineModal<ConfirmDialogProps, ConfirmResult>(
  ConfirmDialogImpl,
);
