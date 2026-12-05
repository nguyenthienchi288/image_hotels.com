import React from 'react';

const EMOJI_STRIP_RE = /[\p{Extended_Pictographic}\uFE0F\u200D]/gu;

/**
 * Loại bỏ toàn bộ ký tự emoji / biến thể biểu tượng để giữ văn bản thuần túy sạch sẽ,
 * kể cả khi dữ liệu động được trả về từ API hoặc bộ nhớ cục bộ cũ.
 */
export function stripEmojis(value?: string | null): string {
  if (!value) return '';
  return value.replace(EMOJI_STRIP_RE, '').replace(/\s{2,}/g, ' ').trim();
}

export interface BentoCardProps {
  children: React.ReactNode;
  className?: string;
  compact?: boolean;
}

export const BentoCard: React.FC<BentoCardProps> = ({
  children,
  className = '',
  compact = false,
}) => (
  <section
    className={`${compact ? 'bento-card-compact' : 'bento-card'} min-w-0 ${className}`}
  >
    {children}
  </section>
);

export interface BentoCardHeaderProps {
  title: string;
  subtitle?: string;
  action?: React.ReactNode;
  eyebrow?: string;
}

export const BentoCardHeader: React.FC<BentoCardHeaderProps> = ({
  title,
  subtitle,
  action,
  eyebrow,
}) => (
  <div className="mb-5 flex flex-wrap items-start justify-between gap-4">
    <div className="min-w-0">
      {eyebrow && (
        <div className="mb-1 text-xs font-bold uppercase tracking-wider text-blue-600">
          {eyebrow}
        </div>
      )}
      <h2 className="text-xl font-bold tracking-tight text-slate-900 sm:text-2xl">
        {title}
      </h2>
      {subtitle && (
        <p className="mt-1 text-base text-slate-600">{subtitle}</p>
      )}
    </div>
    {action && <div className="flex shrink-0 flex-wrap items-center gap-2.5">{action}</div>}
  </div>
);

export interface BentoStatTileProps {
  label: string;
  value: string | number;
  sublabel?: string;
  tone?: 'slate' | 'blue' | 'emerald' | 'amber' | 'rose';
  className?: string;
}

const STAT_TONE_CLASSES: Record<NonNullable<BentoStatTileProps['tone']>, string> = {
  slate: 'border-slate-200/80 bg-slate-50 text-slate-900',
  blue: 'border-blue-200/80 bg-blue-50/70 text-blue-700',
  emerald: 'border-emerald-200/80 bg-emerald-50/70 text-emerald-700',
  amber: 'border-amber-200/80 bg-amber-50/70 text-amber-800',
  rose: 'border-rose-200/80 bg-rose-50/70 text-rose-700',
};

export const BentoStatTile: React.FC<BentoStatTileProps> = ({
  label,
  value,
  sublabel,
  tone = 'slate',
  className = '',
}) => (
  <div
    className={`rounded-2xl border p-4 sm:p-5 min-w-0 ${STAT_TONE_CLASSES[tone]} ${className}`}
  >
    <div className="text-sm font-semibold text-slate-600">{label}</div>
    <div className="mt-1.5 text-3xl font-extrabold tracking-tight tabular-nums sm:text-4xl">
      {value}
    </div>
    {sublabel && (
      <div className="mt-1 text-sm font-medium text-slate-500">{sublabel}</div>
    )}
  </div>
);

export interface BentoSegmentedOption<T extends string> {
  id: T;
  label: string;
  badge?: string;
}

export function BentoSegmentedTabs<T extends string>({
  options,
  value,
  onChange,
  disabled = false,
  className = '',
  columnsClass = 'grid-cols-1 sm:grid-cols-2',
}: {
  options: Array<BentoSegmentedOption<T>>;
  value: T;
  onChange: (next: T) => void;
  disabled?: boolean;
  className?: string;
  columnsClass?: string;
}) {
  return (
    <div
      className={`grid gap-2 rounded-2xl border border-slate-200/90 bg-slate-100/80 p-1.5 ${columnsClass} ${className}`}
    >
      {options.map((opt) => {
        const active = value === opt.id;
        return (
          <button
            key={opt.id}
            type="button"
            disabled={disabled}
            onClick={() => onChange(opt.id)}
            className={`flex min-h-[48px] items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-base font-bold transition cursor-pointer disabled:cursor-not-allowed disabled:opacity-50 ${
              active
                ? 'bg-[#0F172A] text-white shadow-sm'
                : 'bg-transparent text-slate-700 hover:bg-white/80 hover:text-slate-900'
            }`}
          >
            <span>{opt.label}</span>
            {opt.badge && (
              <span
                className={`rounded-full px-2.5 py-0.5 text-xs font-bold ${
                  active
                    ? 'bg-white/15 text-white'
                    : 'bg-white text-slate-700 border border-slate-200'
                }`}
              >
                {opt.badge}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export const BentoStatusDotBadge: React.FC<{
  tone: 'emerald' | 'amber' | 'blue' | 'indigo' | 'rose' | 'slate';
  label: string;
  pulse?: boolean;
}> = ({ tone, label, pulse = false }) => {
  const styles = {
    emerald: 'border-emerald-200 bg-emerald-50 text-emerald-800',
    amber: 'border-amber-200 bg-amber-50 text-amber-800',
    blue: 'border-blue-200 bg-blue-50 text-blue-800',
    indigo: 'border-indigo-200 bg-indigo-50 text-indigo-800',
    rose: 'border-rose-200 bg-rose-50 text-rose-800',
    slate: 'border-slate-200 bg-slate-100 text-slate-700',
  }[tone];

  const dotStyles = {
    emerald: 'bg-emerald-500',
    amber: 'bg-amber-500',
    blue: 'bg-blue-600',
    indigo: 'bg-indigo-600',
    rose: 'bg-rose-500',
    slate: 'bg-slate-400',
  }[tone];

  return (
    <span
      className={`inline-flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-sm font-semibold ${styles}`}
    >
      <span
        className={`h-2 w-2 shrink-0 rounded-full ${dotStyles} ${
          pulse ? 'animate-pulse' : ''
        }`}
      />
      <span>{label}</span>
    </span>
  );
};
