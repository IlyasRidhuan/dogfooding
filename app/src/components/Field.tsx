import { useEffect, useRef, useState, type ReactNode } from 'react';
import { T, F } from '@/tokens';
import { Solid } from './Solid';

type Props = {
  label: ReactNode;
  value: ReactNode;
  suffix?: ReactNode;
  sub?: ReactNode;
};

type EditableProps = {
  label: ReactNode;
  /** Current value in the input. */
  value: string;
  /** Called with every keystroke after any internal filtering. */
  onChange: (next: string) => void;
  suffix?: ReactNode;
  sub?: ReactNode;
  /** Restrict input to integer digits (and strip non-numeric characters). */
  numeric?: boolean;
  /** Optional placeholder when value is empty. */
  placeholder?: string;
  inputMode?: 'text' | 'numeric' | 'decimal';
  /** Display prefix (e.g. $) inside the box, before the value. */
  prefix?: string;
};

const VALUE_STYLE = {
  fontFamily: F.serif,
  fontSize: 26,
  fontWeight: 300 as const,
  letterSpacing: '-0.02em',
  color: T.text,
};

export function Field({ label, value, suffix, sub }: Props) {
  return (
    <div>
      <FieldLabel>{label}</FieldLabel>
      <div style={fieldBoxStyle()}>
        <span style={VALUE_STYLE}>{value}</span>
        {suffix && <FieldSuffix>{suffix}</FieldSuffix>}
      </div>
      {sub && <FieldSub>{sub}</FieldSub>}
    </div>
  );
}

export function EditableField({
  label,
  value,
  onChange,
  suffix,
  sub,
  numeric,
  placeholder,
  inputMode,
  prefix,
}: EditableProps) {
  return (
    <div>
      <FieldLabel>{label}</FieldLabel>
      <label style={fieldBoxStyle({ focusable: true })}>
        {prefix && <span style={VALUE_STYLE}>{prefix}</span>}
        <input
          value={value}
          onChange={(e) => {
            const raw = e.target.value;
            const next = numeric ? raw.replace(/[^0-9]/g, '') : raw;
            onChange(next);
          }}
          placeholder={placeholder}
          inputMode={inputMode ?? (numeric ? 'numeric' : 'text')}
          autoComplete="off"
          style={{
            ...VALUE_STYLE,
            background: 'transparent',
            border: 0,
            outline: 'none',
            padding: 0,
            flex: 1,
            minWidth: 0,
            width: '100%',
          }}
        />
        {suffix && <FieldSuffix>{suffix}</FieldSuffix>}
      </label>
      {sub && <FieldSub>{sub}</FieldSub>}
    </div>
  );
}

type SelectProps<V extends string | number> = {
  label: ReactNode;
  value: V;
  onChange: (next: V) => void;
  options: ReadonlyArray<{ value: V; label: string }>;
  sub?: ReactNode;
};

export function SelectField<V extends string | number>({
  label,
  value,
  onChange,
  options,
  sub,
}: SelectProps<V>) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const selected = options.find((o) => o.value === value) ?? options[0];

  /* Close on outside click + Escape. */
  useEffect(() => {
    if (!open) return;
    const onDocPointer = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onDocPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDocPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div ref={wrapRef} style={{ position: 'relative' }}>
      <FieldLabel>{label}</FieldLabel>
      <button
        type="button"
        onClick={() => setOpen((p) => !p)}
        aria-haspopup="listbox"
        aria-expanded={open}
        style={{
          ...fieldBoxStyle({ focusable: true }),
          alignItems: 'center',
          width: '100%',
          textAlign: 'left',
          cursor: 'pointer',
          border: `1px solid ${open ? T.text : T.rule}`,
          font: 'inherit',
          color: 'inherit',
        }}
      >
        <span style={{ ...VALUE_STYLE, flex: 1, minWidth: 0 }}>{selected?.label}</span>
        <span
          aria-hidden
          style={{
            fontFamily: F.mono,
            fontSize: 11,
            color: T.stone,
            letterSpacing: '0.06em',
            transform: open ? 'rotate(180deg)' : undefined,
            transition: 'transform 120ms ease',
            display: 'inline-block',
            marginLeft: 10,
          }}
        >
          ▾
        </span>
      </button>

      {open && (
        <div
          role="listbox"
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            top: '100%',
            marginTop: -1,
            background: T.cardBg,
            border: `1px solid ${T.text}`,
            zIndex: 20,
            boxShadow: '0 6px 0 rgba(42,26,10,0.04)',
          }}
        >
          {options.map((o) => {
            const active = o.value === value;
            return (
              <button
                key={String(o.value)}
                type="button"
                role="option"
                aria-selected={active}
                onClick={() => {
                  onChange(o.value);
                  setOpen(false);
                }}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 12,
                  width: '100%',
                  padding: '12px 16px',
                  background: active ? T.statusBg : 'transparent',
                  border: 0,
                  borderBottom: `1px solid ${T.ruleSoft}`,
                  cursor: 'pointer',
                  textAlign: 'left',
                  font: 'inherit',
                  color: 'inherit',
                }}
                onMouseEnter={(e) => {
                  if (!active) (e.currentTarget as HTMLButtonElement).style.background = T.ruleSoft;
                }}
                onMouseLeave={(e) => {
                  if (!active)
                    (e.currentTarget as HTMLButtonElement).style.background = 'transparent';
                }}
              >
                <Solid size={7} color={active ? T.accent : T.stoneSoft} hollow={!active} />
                <span
                  style={{
                    ...VALUE_STYLE,
                    fontSize: 20,
                    color: active ? T.statusFg : T.text,
                    flex: 1,
                  }}
                >
                  {o.label}
                </span>
              </button>
            );
          })}
        </div>
      )}
      {sub && <FieldSub>{sub}</FieldSub>}
    </div>
  );
}

function FieldLabel({ children }: { children: ReactNode }) {
  return (
    <div
      style={{
        fontFamily: F.mono,
        fontSize: 10,
        color: T.stone,
        letterSpacing: '0.10em',
        textTransform: 'uppercase',
        marginBottom: 8,
      }}
    >
      {children}
    </div>
  );
}

function FieldSuffix({ children }: { children: ReactNode }) {
  return (
    <span
      style={{
        fontFamily: F.mono,
        fontSize: 11,
        color: T.stone,
        marginLeft: 'auto',
        letterSpacing: '0.06em',
      }}
    >
      {children}
    </span>
  );
}

function FieldSub({ children }: { children: ReactNode }) {
  return (
    <div style={{ fontFamily: F.text, fontSize: 11, color: T.stone, marginTop: 6, lineHeight: 1.4 }}>
      {children}
    </div>
  );
}

function fieldBoxStyle({ focusable }: { focusable?: boolean } = {}) {
  return {
    display: 'flex',
    alignItems: 'baseline',
    gap: 10,
    border: `1px solid ${T.rule}`,
    background: T.cardBg,
    padding: '14px 16px',
    cursor: focusable ? 'text' : undefined,
  } as const;
}
