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
      border: 'border-emerald-200',
      bg: 'bg-white text-slate-800',
      icon: <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-600" />,
    },
    info: {
      border: 'border-blue-200',
      bg: 'bg-white text-slate-800',
      icon: <Info className="h-5 w-5 shrink-0 text-blue-600" />,
    },
    warning: {
      border: 'border-amber-200',
      bg: 'bg-white text-slate-800',
      icon: <AlertTriangle className="h-5 w-5 shrink-0 text-amber-600" />,
    },
    error: {
      border: 'border-rose-200',
      bg: 'bg-white text-slate-800',
      icon: <XCircle className="h-5 w-5 shrink-0 text-rose-600" />,
    },
  };

  return (
    <div className="fixed bottom-5 right-5 z-50 flex max-w-md flex-col gap-2.5">
      {toasts.map((t) => {
        const st = styleMap[t.type];
        return (
          <div
            key={t.id}
            className={`flex items-start gap-3 rounded-xl border ${st.border} ${st.bg} px-4 py-3 text-sm shadow-lg`}
          >
            {st.icon}
            <p className="flex-1 leading-snug">{t.text}</p>
            <button
              type="button"
              onClick={() => onDismiss(t.id)}
              className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        );
      })}
    </div>
  );
};
