import { cn } from '../../lib/cn';

type Option<T extends string> = { value: T; label: string };

/** Grupo de opções em pílula (radiogroup acessível). `tones` pinta a opção escolhida com a cor dela (ex.: despesa e receita). */
export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
  className,
  tones,
  disabled,
}: {
  label: string;
  options: Option<T>[];
  value: T;
  onChange: (v: T) => void;
  className?: string;
  tones?: Partial<Record<T, string>>;
  disabled?: boolean;
}) {
  return (
    <div role="radiogroup" aria-label={label} className={cn('inline-flex rounded-full border border-border bg-surface-2 p-1', className)}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          disabled={disabled}
          onClick={() => onChange(o.value)}
          className={cn(
            'h-9 rounded-full px-4 text-sm font-medium transition-colors disabled:pointer-events-none disabled:opacity-60',
            o.value === value ? (tones?.[o.value] ?? 'bg-surface text-text shadow-panel') : 'text-muted hover:text-text',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
