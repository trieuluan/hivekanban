import NiceModal, { useModal } from '@ebay/nice-modal-react';
import { useRef } from 'react';
import { WarningIcon } from '@phosphor-icons/react';
import { useTranslation } from 'react-i18next';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from './Dialog';
import { Button } from './Button';
import { defineModal } from '../lib/modals';

export interface ErrorDialogProps {
  title: string;
  message: string;
  buttonText?: string;
  returnFocus?: () => HTMLElement | null;
}

const ErrorDialogImpl = NiceModal.create<ErrorDialogProps>((props) => {
  const { t } = useTranslation('common');
  const modal = useModal();
  const opener = useRef<HTMLElement | null>(null);
  const content = useRef<HTMLDivElement | null>(null);
  const { title, message, buttonText = t('ok'), returnFocus } = props;

  const handleDismiss = () => {
    modal.resolve();
    modal.hide();
  };

  return (
    <Dialog
      open={modal.visible}
      onOpenChange={(open) => !open && handleDismiss()}
    >
      <DialogContent
        ref={content}
        className="sm:max-w-[425px] p-double"
        style={{ zIndex: 10001 }}
        onOpenAutoFocus={() => {
          const focused = document.activeElement;
          opener.current = focused instanceof HTMLElement ? focused : null;
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const active = document.activeElement;
          if (returnFocus) {
            const target = returnFocus();
            const otherDialog = [
              ...document.querySelectorAll(
                '[role="dialog"]:not([data-state="closed"]):not([hidden])'
              ),
            ].some(
              (dialog) => dialog !== content.current && !dialog.contains(target)
            );
            if (
              target?.isConnected &&
              !otherDialog &&
              (active === document.body || content.current?.contains(active))
            ) {
              target.focus({ preventScroll: true });
            }
          } else if (opener.current?.isConnected) {
            opener.current.focus({ preventScroll: true });
          }
        }}
      >
        <DialogHeader>
          <div className="flex items-center gap-3">
            <WarningIcon className="h-6 w-6 text-destructive" />
            <DialogTitle>{title}</DialogTitle>
          </div>
          <DialogDescription className="text-left pt-2">
            {message}
          </DialogDescription>
        </DialogHeader>

        <div className="flex w-full justify-end">
          <Button onClick={handleDismiss}>{buttonText}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
});

export const ErrorDialog = defineModal<ErrorDialogProps, void>(ErrorDialogImpl);
