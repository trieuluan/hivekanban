import {
  useCallback,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import * as Dialog from '@radix-ui/react-dialog';
import { useTranslation } from 'react-i18next';

interface MobileDrawerProps {
  open: boolean;
  onClose: () => void;
  returnFocusRef?: RefObject<HTMLButtonElement>;
  children: ReactNode;
}

export function MobileDrawer({
  open,
  onClose,
  returnFocusRef,
  children,
}: MobileDrawerProps) {
  const opener = useRef<HTMLElement | null>(null);
  // Keep sidebar state without retaining Radix's closed modal layer.
  const holder = useRef<HTMLDivElement | null>(null);
  const scrollPositions = useRef<[HTMLElement, number, number][]>([]);
  const [content] = useState(() => {
    const node = document.createElement('div');
    node.className = 'h-full';
    return node;
  });
  const attachHolder = useCallback(
    (node: HTMLDivElement | null) => {
      holder.current = node;
      if (node && !content.parentNode) node.appendChild(content);
    },
    [content]
  );
  const attachContent = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node) {
        scrollPositions.current = Array.from(
          content.querySelectorAll<HTMLElement>('*')
        )
          .filter((element) => element.scrollTop || element.scrollLeft)
          .map((element) => [element, element.scrollTop, element.scrollLeft]);
      }
      (node ?? holder.current)?.appendChild(content);
      if (node) {
        for (const [element, top, left] of scrollPositions.current) {
          element.scrollTop = top;
          element.scrollLeft = left;
        }
      }
    },
    [content]
  );
  const { t } = useTranslation('common');

  return (
    <>
      <div hidden ref={attachHolder} />
      {createPortal(children, content)}
      <Dialog.Root open={open} onOpenChange={(next) => !next && onClose()}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 bg-black/50 z-[100] data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=open]:fade-in-0 data-[state=closed]:fade-out-0 duration-200 motion-reduce:animate-none" />
          <Dialog.Content
            ref={attachContent}
            aria-describedby={undefined}
            className="fixed left-0 top-0 h-full w-[280px] bg-primary z-[101] pb-[env(safe-area-inset-bottom)] outline-none data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=open]:slide-in-from-left-full data-[state=closed]:slide-out-to-left-full duration-200 motion-reduce:animate-none"
            onOpenAutoFocus={() => {
              const focused = document.activeElement;
              opener.current = focused instanceof HTMLElement ? focused : null;
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              if (!document.activeElement?.closest('[role="dialog"]')) {
                const target = opener.current?.isConnected
                  ? opener.current
                  : returnFocusRef?.current;
                target?.focus({ preventScroll: true });
              }
            }}
          >
            <Dialog.Title className="sr-only">{t('ui.openMenu')}</Dialog.Title>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}
