/**
 * Toast Notification System
 * Clean, modern toast notifications (no AI slop)
 */

import { useEffect, useRef, useState } from 'react';
import { Check, Close, Info } from './Icons';

interface ToastProps {
  message: string;
  type?: 'success' | 'error' | 'info';
  duration?: number;
  onClose: () => void;
}

export function Toast({ message, type = 'info', duration = 2000, onClose }: ToastProps) {
  const [isExiting, setIsExiting] = useState(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const timer = setTimeout(() => {
      setIsExiting(true);
      setTimeout(() => onCloseRef.current(), 200);
    }, duration);

    return () => clearTimeout(timer);
  }, [duration]);

  const handleClose = () => {
    setIsExiting(true);
    setTimeout(onClose, 200);
  };

  const bgColor = {
    success: 'bg-coal/95 border-emerald-500/45',
    error: 'bg-coal/95 border-blood/50',
    info: 'bg-coal/95 border-gilt/45',
  }[type];

  const textColor = {
    success: 'text-green-300',
    error: 'text-red-300',
    info: 'text-gilt',
  }[type];

  const Icon = type === 'success' ? Check : type === 'error' ? Close : Info;

  return (
    <div
      role="status"
      className={`inline-flex items-center gap-2 rounded-full border ${bgColor} px-4 py-1.5 shadow-2xl backdrop-blur-xl transition-[transform,opacity] duration-200 ease-[var(--ease-out-expo)] ${
        isExiting ? 'scale-95 -translate-y-1 opacity-0' : 'animate-toast-in scale-100 opacity-100'
      }`}
    >
      <Icon className={`size-4 shrink-0 ${textColor}`} aria-hidden="true" />
      <span className="text-sm text-bone">{message}</span>
      <button
        type="button"
        onClick={handleClose}
        className="ms-1 -me-2 flex size-8 items-center justify-center rounded-full text-dust transition hover:bg-white/10 hover:text-bone focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gilt"
        aria-label="Close"
      >
        <Close className="size-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}

interface ToastContainerProps {
  toasts: Array<{ id: string; message: string; type?: 'success' | 'error' | 'info' }>;
  onRemove: (id: string) => void;
}

export function ToastContainer({ toasts, onRemove }: ToastContainerProps) {
  return (
    <div className="pointer-events-none fixed inset-x-0 top-20 z-[100] flex flex-col items-center gap-2 px-4 sm:top-24">
      {toasts.map((toast) => (
        <div key={toast.id} className="pointer-events-auto">
          <Toast
            message={toast.message}
            type={toast.type}
            onClose={() => onRemove(toast.id)}
          />
        </div>
      ))}
    </div>
  );
}

// Hook for easy toast management
export function useToast() {
  const [toasts, setToasts] = useState<Array<{ id: string; message: string; type?: 'success' | 'error' | 'info' }>>([]);

  const showToast = (message: string, type?: 'success' | 'error' | 'info') => {
    const id = `toast-${Date.now()}-${Math.random()}`;
    setToasts((prev) => [...prev, { id, message, type }]);
  };

  const removeToast = (id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  };

  return { toasts, showToast, removeToast };
}
