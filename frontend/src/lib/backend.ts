import type { Signer, TxWallet } from "@meshsdk/core";
import type {
  AccountRef,
  AgentSpend,
  Hex,
  OpenOptions,
  SignedInvoice,
} from "agentspend-off-chain";

import type { Attempt } from "./attempts";

export type Account = Pick<
  AgentSpend,
  | "state"
  | "check"
  | "history"
  | "fund"
  | "setSuppliers"
  | "freeze"
  | "unfreeze"
  | "pay"
> & {
  /** Refused attempts a read-only view carries with it. */
  attempts?: () => Promise<Attempt[]>;
};

/** A demo account also keeps the refused attempts a chain would not hold. */
export interface DemoAccount extends Pick<
  AgentSpend,
  "state" | "check" | "history" | "setSuppliers"
> {
  /** The demo signs with its own wallets, so no wallet is passed. */
  pay: (
    invoices: SignedInvoice[],
    agent?: unknown,
    owner?: unknown,
  ) => Promise<Hex>;
  fund: (assets: { unit: string; quantity: bigint }[]) => Promise<Hex>;
  freeze: () => Promise<Hex>;
  unfreeze: () => Promise<Hex>;
  attempts: () => Promise<Attempt[]>;
  refuse: (attempt: Attempt) => void;
}

export type OpenParams = Omit<
  OpenOptions,
  "provider" | "ownerWallet" | "network"
>;

/** A CIP-30 wallet that builds, signs and co-signs. */
export type Wallet = TxWallet & Signer;

export const LIVE_NETWORK = "preprod";

/** The network name a demo account file carries, so live mode can recognise and refuse it. */
export const DEMO_NETWORK = "demo";

/** What the dashboard needs from the chain, so demo mode can stand in for it. */
export interface Backend {
  mode: "demo" | "live";
  /** A view of a saved snapshot that never signs. */
  readOnly?: boolean;
  /** When the snapshot of a read-only view was read from the chain, as an ISO time. */
  readAt?: string;
  /** When a demo backend was made, so rows older than it are its starting history. */
  createdAt?: number;
  /** True when the compiled validators run on this backend's payments and checks. */
  validators?: boolean;
  /** A ready account for demo mode. */
  seed?: AccountRef;
  open: (
    params: OpenParams,
    ownerWallet: Wallet,
  ) => Promise<{ txHashes: Hex[]; ref: AccountRef }>;
  /** Puts the account's scripts into reference UTxOs where they are missing. */
  deploy: (
    ref: AccountRef,
    ownerWallet: Wallet,
  ) => Promise<{ txHashes: Hex[]; ref: AccountRef }>;
  load: (ref: AccountRef) => Account;
  /** Live mode only: true when the provider turns the key away, which Mesh reports as an empty read. */
  keyRefused?: () => Promise<boolean>;
}
