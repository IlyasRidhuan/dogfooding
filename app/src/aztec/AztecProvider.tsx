import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { getAztecEnv, type AztecEnv } from './index';

/* Boots Aztec once and exposes the live contract handles via context.
 * Connecting + deploying takes real seconds, so children only render once
 * the env is ready; a boot/error screen shows until then.
 */

type BootState =
  | { status: 'booting' }
  | { status: 'ready'; env: AztecEnv }
  | { status: 'error'; error: Error };

const AztecContext = createContext<AztecEnv | null>(null);

export function AztecProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<BootState>({ status: 'booting' });

  useEffect(() => {
    let cancelled = false;
    getAztecEnv()
      .then((env) => !cancelled && setState({ status: 'ready', env }))
      .catch((error) => !cancelled && setState({ status: 'error', error }));
    return () => {
      cancelled = true;
    };
  }, []);

  if (state.status === 'booting') {
    return <BootGate>Connecting to Aztec… (first run deploys contracts)</BootGate>;
  }
  if (state.status === 'error') {
    return (
      <BootGate>
        Aztec boot failed: {state.error.message}
        <br />
        Is the sandbox running at the configured node URL?
      </BootGate>
    );
  }

  return <AztecContext.Provider value={state.env}>{children}</AztecContext.Provider>;
}

export function useAztec(): AztecEnv {
  const ctx = useContext(AztecContext);
  if (!ctx) throw new Error('useAztec must be used inside <AztecProvider>');
  return ctx;
}

function BootGate({ children }: { children: ReactNode }) {
  return (
    <div
      style={{
        display: 'flex',
        minHeight: '100vh',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '2rem',
        textAlign: 'center',
        fontFamily: 'monospace',
      }}
    >
      <div>{children}</div>
    </div>
  );
}
