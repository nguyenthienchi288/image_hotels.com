import React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Info,
  X,
  XCircle,
} from 'lucide-react';
import { ToastMessage } from '../types';

interface ToastContainerProps {
  toasts: ToastMessage[];
  onDismiss: (id: string) => void;
}

export const ToastContainer: React.FC<ToastContainerProps> = ({
  toasts,
  onDismiss,
}) => {
  if (toasts.length === 0) return null;

  const styleMap: Record<
    ToastMessage['type'],
    { border: string; bg: string; icon: React.ReactNode }
  > = {
    success: {
      border: 'border-emerald-500/40',
      bg: 'bg-slate-900/95 text-emerald-200',
      icon: <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-400" />,
    },
    info: {
      border: 'border-sky-500/40',
      bg: 'bg-slate-900/95 text-sky-200',
      icon: <Info className="h-5 w-5 shrink-0 text-sky-400" />,
    },
    warning: {
      border: 'border-amber-500/40',
      bg: 'bg-slate-900/95 text-amber-200',
      icon: <AlertTriangle className="h-5 w-5 shrink-0 text-amber-400" />,
    },
    error: {
      border: 'border-rose-500/40',
      bg: 'bg-slate-900/95 text-rose-200',
      icon: <XCircle className="h-5 w-5 shrink-0 text-rose-400" />,
    },
  };

  return (
    <div className="fixed bottom-5 right-5 z-50 flex max-w-md flex-col gap-2.5">
      {toasts.map((t) => {
        const st = styleMap[t.type];
        return (
          <div
            key={t.id}
            className={`flex items-start gap-3 rounded-xl border ${st.border} ${st.bg} px-4 py-3 text-sm shadow-2xl backdrop-blur`}
          >
            {st.icon}
            <p className="flex-1 leading-snug">{t.text}</p>
            <button
              type="button"
              onClick={() => onDismiss(t.id)}
              className="rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-slate-200"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        );
      })}
    </div>
  );
};
