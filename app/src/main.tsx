import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { App } from './App';
import { ApplicationStateProvider } from './state/ApplicationState';
import { AztecProvider } from './aztec/AztecProvider';
import './styles/global.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <BrowserRouter>
      <AztecProvider>
        <ApplicationStateProvider>
          <App />
        </ApplicationStateProvider>
      </AztecProvider>
    </BrowserRouter>
  </React.StrictMode>
);

// Dev-only: expose the zktls_credit_attestation proving benchmark so it can be run from the console
// (`await window.__proveCiphertext()`). Lazily loaded so the ~2MB circuit never ships to prod.
if (import.meta.env.DEV) {
  void import('./data/proveCiphertext').then((m) => {
    (window as unknown as { __proveCiphertext?: unknown }).__proveCiphertext =
      m.proveCiphertextAttestation;
    console.log('[dev] window.__proveCiphertext(witness) ready — proves the zktls_credit_attestation circuit');
  });
}
