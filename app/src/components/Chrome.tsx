import type { ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { T, F } from '@/tokens';
import { Diamond } from './Diamond';
import { Solid } from './Solid';

export type Persona = 'borrower' | 'lender';

type Props = {
  tab: string;
  url: string;
  navActive?: string;
  persona?: Persona;
  children: ReactNode;
};

const BORROWER_NAV = [
  { key: 'borrow',     path: '/borrow' },
  { key: 'loans',      path: '/loans' },
  // key stays 'reputation' (screens reference it via navActive); the user sees "credit score".
  { key: 'reputation', path: '/credit-score', label: 'credit score' },
];
const LENDER_NAV = [
  { key: 'pool',     path: '/pool' },
  { key: 'deposits', path: '/pool/deposit' },
  { key: 'activity', path: '/pool/loans' },
];

export function Chrome({ tab, url, navActive = 'loans', persona = 'borrower', children }: Props) {
  const nav = useNavigate();
  const navItems = persona === 'lender' ? LENDER_NAV : BORROWER_NAV;
  const home = persona === 'lender' ? '/pool' : '/loans';

  return (
    <div
      style={{
        width: '100vw',
        minHeight: '100vh',
        background: T.bg,
        color: T.text,
        position: 'relative',
        fontFamily: F.sans,
      }}
    >
      <div
        style={{
          position: 'absolute',
          inset: 0,
          backgroundImage: `radial-gradient(${T.grain} 0.5px, transparent 0.5px)`,
          backgroundSize: '3px 3px',
          pointerEvents: 'none',
        }}
      />

      <div
        style={{
          height: 28,
          background: T.cardBg,
          borderBottom: `1px solid ${T.rule}`,
          display: 'flex',
          alignItems: 'center',
          padding: '0 12px',
          gap: 8,
          position: 'relative',
        }}
      >
        <div style={{ display: 'flex', gap: 6 }}>
          <span style={{ width: 8, height: 8, borderRadius: '50%', background: T.rule }} />
          <span style={{ width: 8, height: 8, borderRadius: '50%', background: T.rule }} />
          <span style={{ width: 8, height: 8, borderRadius: '50%', background: T.rule }} />
        </div>
        <div
          style={{
            marginLeft: 14,
            padding: '3px 12px',
            background: T.bg,
            fontFamily: F.mono,
            fontSize: 10,
            color: T.text,
            letterSpacing: '0.04em',
            border: `1px solid ${T.rule}`,
            borderBottom: 'none',
          }}
        >
          {tab}
        </div>
        <div
          style={{
            marginLeft: 'auto',
            padding: '3px 10px',
            fontFamily: F.mono,
            fontSize: 10,
            color: T.stone,
            letterSpacing: '0.04em',
          }}
        >
          {url}
        </div>
      </div>

      <div
        style={{
          height: 52,
          display: 'flex',
          alignItems: 'center',
          padding: '0 28px',
          borderBottom: `1px solid ${T.rule}`,
          gap: 28,
          position: 'relative',
        }}
      >
        <button
          onClick={() => nav(home)}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 9,
            background: 'transparent',
            border: 0,
            padding: 0,
            cursor: 'pointer',
          }}
        >
          <Diamond size={16} />
          <span
            style={{
              fontFamily: F.serif,
              fontWeight: 400,
              fontSize: 19,
              letterSpacing: '-0.02em',
              color: T.text,
            }}
          >
            unrugd
          </span>
        </button>

        <PersonaToggle persona={persona} />

        <div style={{ display: 'flex', gap: 22, height: '100%', alignItems: 'center' }}>
          {navItems.map(({ key, path, label }: { key: string; path: string; label?: string }) => (
            <button
              key={key}
              onClick={() => nav(path)}
              style={{
                background: 'transparent',
                border: 0,
                padding: 0,
                cursor: 'pointer',
                fontFamily: F.sans,
                fontSize: 13,
                color: key === navActive ? T.text : T.stone,
                fontWeight: key === navActive ? 500 : 400,
                display: 'inline-flex',
                alignItems: 'center',
                height: '100%',
                borderBottom: key === navActive ? `2px solid ${T.text}` : '2px solid transparent',
              }}
            >
              {label ?? key}
            </button>
          ))}
        </div>

        <div
          style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 16 }}
        >
          <span
            style={{
              fontFamily: F.mono,
              fontSize: 10,
              color: T.stone,
              letterSpacing: '0.06em',
            }}
          >
            {persona === 'lender' ? '0x9c2e…f0b8' : '0x71f4…a2c1'}
          </span>
          <button
            onClick={() => nav('/')}
            style={{
              background: 'transparent',
              border: 0,
              padding: 0,
              cursor: 'pointer',
              fontFamily: F.mono,
              fontSize: 10,
              color: T.stone,
              letterSpacing: '0.10em',
              textTransform: 'uppercase',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
            }}
            onMouseEnter={(e) => ((e.currentTarget as HTMLButtonElement).style.color = T.accent2)}
            onMouseLeave={(e) => ((e.currentTarget as HTMLButtonElement).style.color = T.stone)}
            title="Log out"
          >
            log out <span style={{ fontSize: 11 }}>↗</span>
          </button>
        </div>
      </div>

      {children}

      <Diamond size={12} style={{ position: 'absolute', left: 22, bottom: 14, opacity: 0.7 }} />
    </div>
  );
}

function PersonaToggle({ persona }: { persona: Persona }) {
  const nav = useNavigate();
  return (
    <div
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        border: `1px solid ${T.rule}`,
        background: T.cardBg,
      }}
    >
      <PersonaPill
        label="Borrow"
        active={persona === 'borrower'}
        onClick={() => nav('/borrow')}
      />
      <span style={{ width: 1, height: 22, background: T.rule }} />
      <PersonaPill
        label="Lend"
        active={persona === 'lender'}
        onClick={() => nav('/pool')}
      />
    </div>
  );
}

function PersonaPill({
  label,
  active,
  onClick,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 7,
        padding: '5px 11px',
        background: active ? T.statusBg : 'transparent',
        color: active ? T.statusFg : T.stone,
        fontFamily: F.mono,
        fontSize: 10,
        letterSpacing: '0.10em',
        textTransform: 'uppercase',
        fontWeight: 500,
        border: 0,
        cursor: 'pointer',
      }}
    >
      <Solid size={5} color={active ? T.accent : T.stoneSoft} hollow={!active} />
      {label}
    </button>
  );
}
