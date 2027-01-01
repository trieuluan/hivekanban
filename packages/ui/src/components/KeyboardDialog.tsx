import { useTranslation } from 'react-i18next';
import * as React from 'react';
import { X } from 'lucide-react';
import { useHotkeys, useHotkeysContext } from 'react-hotkeys-hook';
import * as DialogPrimitive from '@radix-ui/react-dialog';

import { twMerge } from 'tailwind-merge';
import { cn } from '../lib/cn';

const FLUSH = /(^|\s|!)p-0(\s|$)/;
const DIALOG_SCOPE = 'dialog';
const KANBAN_SCOPE = 'kanban';
const PROJECTS_SCOPE = 'projects';

function assignRef<T>(ref: React.ForwardedRef<T>, value: T | null) {
  if (typeof ref === 'function') {
    ref(value);
    return;
  }
  if (ref) {
    ref.current = value;
  }
}

const Dialog = React.forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement> & {
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    uncloseable?: boolean;
    hideCloseButton?: boolean;
    /** Centered confirmation layout: 420px, no X, equal-width actions. */
    confirm?: boolean;
  }
>(({ className, open, onOpenChange, children, uncloseable, hideCloseButton, confirm, ...props }, ref) => {
  const { t } = useTranslation();
  const flush = FLUSH.test(className ?? '') || props.style?.padding === 0;
  const { enableScope, disableScope } = useHotkeysContext();
  const dialogRef = React.useRef<HTMLDivElement | null>(null);
  const triggerRef = React.useRef<HTMLElement | null>(null);
  const wasOpenRef = React.useRef(false);
  if (open && !wasOpenRef.current) {
    const active = document.activeElement;
    const menuTriggerId = active
      ?.closest('[role="menu"]')
      ?.getAttribute('aria-labelledby');
    triggerRef.current =
      (menuTriggerId && document.getElementById(menuTriggerId)) ||
      (active instanceof HTMLElement ? active : null);
  }
  wasOpenRef.current = !!open;

  const setDialogRef = React.useCallback(
    (node: HTMLDivElement | null) => {
      dialogRef.current = node;
      assignRef(ref, node);
    },
    [ref]
  );

  // Manage dialog scope when open/closed
  React.useEffect(() => {
    if (open) {
      enableScope(DIALOG_SCOPE);
      disableScope(KANBAN_SCOPE);
      disableScope(PROJECTS_SCOPE);
    } else {
      disableScope(DIALOG_SCOPE);
      enableScope(KANBAN_SCOPE);
      enableScope(PROJECTS_SCOPE);
    }
    return () => {
      disableScope(DIALOG_SCOPE);
      enableScope(KANBAN_SCOPE);
      enableScope(PROJECTS_SCOPE);
    };
  }, [open, enableScope, disableScope]);

  useHotkeys(
    'enter',
    (e) => {
      if (!open) return;

      const activeElement = document.activeElement as HTMLElement;
      if (activeElement?.tagName === 'TEXTAREA') {
        return;
      }

      const container = dialogRef.current;
      if (!container) {
        return;
      }

      const submitButton = container.querySelector(
        'button[type="submit"]'
      ) as HTMLButtonElement | null;
      if (submitButton && !submitButton.disabled) {
        e?.preventDefault();
        submitButton.click();
        return;
      }

      const buttons = Array.from(
        container.querySelectorAll('button')
      ) as HTMLButtonElement[];
      const primaryButton = buttons.find(
        (btn) =>
          !btn.disabled &&
          !btn.textContent?.toLowerCase().includes('cancel') &&
          !btn.textContent?.toLowerCase().includes('close') &&
          btn.type !== 'button'
      );

      if (primaryButton) {
        e?.preventDefault();
        primaryButton.click();
      }
    },
    {
      enabled: !!open,
      scopes: [DIALOG_SCOPE],
    },
    [open]
  );

  if (!open) return null;

  return (
    <DialogPrimitive.Root
      open
      onOpenChange={(next) => {
        if (!next && !uncloseable) onOpenChange?.(false);
      }}
    >
      <DialogPrimitive.Portal>
        <div className="fixed inset-0 z-[10000] flex items-center justify-center p-4 overflow-y-auto">
          <DialogPrimitive.Overlay className="fixed inset-0 bg-black/60 backdrop-blur-[2px]" />
          <DialogPrimitive.Content
            ref={setDialogRef}
            aria-modal="true"
            aria-describedby={undefined}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              if (!document.activeElement?.closest('[role="dialog"]')) {
                triggerRef.current?.focus({ preventScroll: true });
              }
            }}
            onEscapeKeyDown={(event) => {
              if (uncloseable) event.preventDefault();
            }}
            data-popup={
              confirm ? 'confirm' : flush ? 'flush' : 'form'
            }
            className={twMerge(
              cn(
                'relative z-[10000] my-auto flex flex-col w-full max-w-[560px] max-h-[calc(100dvh-2rem)] overflow-y-auto gap-4 bg-overlay border border-border/90 rounded-2xl p-6 shadow-2xl duration-200 focus:outline-none',
                confirm && 'max-w-[420px]',
                className
              )
            )}
            {...props}
          >
            {!uncloseable && !hideCloseButton && !confirm && (
              <div
                data-popup-close
                className={
                  flush
                    ? 'absolute right-4 top-4 z-20'
                    : 'sticky top-0 z-20 -mb-4 h-0 shrink-0'
                }
              >
                <button
                  type="button"
                  className="absolute -right-2 -top-2 flex h-8 w-8 items-center justify-center opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                  onClick={() => onOpenChange?.(false)}
                >
                  <X className="h-4 w-4" />
                  <span className="sr-only">{t('common:ui.close')}</span>
                </button>
              </div>
            )}
            {children}
          </DialogPrimitive.Content>
        </div>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
});
Dialog.displayName = 'Dialog';

const DialogHeader = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) => (
  <div
    data-popup-header
    className={cn('flex flex-col space-y-1 text-left', className)}
    {...props}
  />
);
DialogHeader.displayName = 'DialogHeader';

const DialogTitle = React.forwardRef<
  HTMLHeadingElement,
  React.HTMLAttributes<HTMLHeadingElement>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Title
    ref={ref}
    className={cn('text-base font-semibold leading-snug text-high', className)}
    {...props}
  />
));
DialogTitle.displayName = 'DialogTitle';

const DialogDescription = React.forwardRef<
  HTMLParagraphElement,
  React.HTMLAttributes<HTMLParagraphElement>
>(({ className, ...props }, ref) => (
  <p ref={ref} className={cn('text-xs text-low', className)} {...props} />
));
DialogDescription.displayName = 'DialogDescription';

const DialogContent = React.forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement>
>(({ className, ...props }, ref) => (
  <div ref={ref} className={cn('flex flex-col gap-4', className)} {...props} />
));
DialogContent.displayName = 'DialogContent';

const DialogFooter = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) => (
  <div
    data-popup-footer
    className={cn(
      'flex flex-row flex-wrap justify-end gap-2 max-[480px]:[&>*]:flex-1',
      className
    )}
    {...props}
  />
);
DialogFooter.displayName = 'DialogFooter';

export {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
};
