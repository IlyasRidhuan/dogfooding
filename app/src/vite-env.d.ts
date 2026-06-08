/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Base URL of the broker (app backend) that fronts Plaid + the attestor. */
  readonly VITE_BROKER_URL?: string;
  /** Aztec node URL (defaults to the local sandbox). */
  readonly VITE_AZTEC_NODE_URL?: string;
}
