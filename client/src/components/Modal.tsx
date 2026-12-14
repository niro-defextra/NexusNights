import { useEffect, useRef, type ReactNode } from 'react';
import { registerBackHandler } from '../native/back-button';

interface ModalProps {
  open: boolean;
  onClose: () => void;
  labelledBy?: string;
  label?: string;
  children: ReactNode;
  className?: string;
}

/** Accessible modal wrapper with Escape dismissal, backdrop click, back-button support, and focus restoration. */
export function Modal({ open, onClose, labelledBy, label, children, className = '' }: ModalProps) {
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const prevFocus = document.activeElement as HTMLElement | null;
    panelRef.current?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    const unregisterBack = registerBackHandler(() => {
      onClose();
      return true;
    });

    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      unregisterBack();
      prevFocus?.focus?.();
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-ink/80 p-3 sm:p-4 backdrop-blur-sm animate-fade"
      onClick={onClose}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        aria-label={labelledBy ? undefined : label}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        className={`animate-modal-in outline-none ${className}`}
      >
        {children}
      </div>
    </div>
  );
}
