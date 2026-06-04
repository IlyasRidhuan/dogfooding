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
