import { type ReactNode, useEffect, useRef } from 'react';
import { useDismiss } from '../utils/useDismiss';
import { X } from './Icons';

interface ModalShellProps {
  titleId: string;
  title: ReactNode;
  subtitle?: ReactNode;
  icon?: ReactNode;
  headerRight?: ReactNode;
  closeLabel: string;
  onClose: () => void;
  maxWidthClass: string;
  backdropClass?: string;
  footerLeft: ReactNode;
  footerRight: ReactNode;
  children: ReactNode;
}

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function ModalShell({
  titleId,
  title,
  subtitle,
  icon,
  headerRight,
  closeLabel,
  onClose,
  maxWidthClass,
  backdropClass = 'bg-slate-950/55 p-3 sm:p-4',
  footerLeft,
  footerRight,
  children,
}: ModalShellProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useDismiss(true, onClose);

  useEffect(() => {
    const prevFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = dialogRef.current;
    dialog?.focus({ preventScroll: true });

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Tab' || !dialog) return;
      const focusables = Array.from(
        dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      ).filter((el) => {
        if (el instanceof HTMLInputElement && el.type === 'radio' && !el.checked && el.name) {
          return !dialog.querySelector<HTMLInputElement>(
            `input[type="radio"][name="${CSS.escape(el.name)}"]:checked`,
          );
        }
        return true;
      });
      if (focusables.length === 0) {
        e.preventDefault();
        return;
      }
      const first = focusables[0]!;
      const last = focusables[focusables.length - 1]!;
      const active = document.activeElement;
      const outside = !dialog.contains(active);
      if (e.shiftKey && (outside || active === first || active === dialog)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (outside || active === last)) {
        e.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      if (prevFocused?.isConnected) prevFocused.focus({ preventScroll: true });
    };
  }, []);

  return (
    <div
      className={`print:hidden fixed inset-0 z-50 flex items-center justify-center backdrop-blur-xs ${backdropClass}`}
      onClick={onClose}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={`flex max-h-[90vh] w-full flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl focus:outline-none dark:border-slate-700 dark:bg-slate-900 ${maxWidthClass}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-3.5 dark:border-slate-800">
          <div className="flex min-w-0 flex-1 items-center gap-3">
            {icon}
            <div className="min-w-0">
              {title}
              {subtitle && (
                <p className="truncate text-xs text-slate-500 dark:text-slate-400">{subtitle}</p>
              )}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {headerRight}
            <button
              type="button"
              onClick={onClose}
              aria-label={closeLabel}
              className="shrink-0 cursor-pointer rounded-xl p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {children}

        <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-slate-100 px-5 py-3 dark:border-slate-800">
          {footerLeft}
          <div className="ml-auto flex shrink-0 items-center gap-2">{footerRight}</div>
        </div>
      </div>
    </div>
  );
}
