import { ed25519 } from "@noble/curves/ed25519.js";
import { bytesToHex } from "@noble/curves/utils.js";
import {
  checkInvoices,
  type AccountRef,
  type AccountState,
  type CheckResult,
  type Hex,
  type Payment,
  type SignedInvoice,
  type SupplierSetup,
  type SupplierTerms,
  newSupplierKey,
  signInvoice,
} from "agentspend-off-chain";
import type { Attempt } from "./attempts";
import {
  DEMO_NETWORK,
  type Account,
  type Backend,
  type OpenParams,
} from "./backend";

const DAY = 86_400_000;
const HOUR = 3_600_000;
const ADA = 1_000_000n;
const SCRIPTS = ["wallet", "mandate", "periodLimit", "feeCap", "assetAllow"];

// Chain parameter and a typical wallet min-UTxO. The rules that use them are the library's own.
const COINS_PER_UTXO_SIZE = 4310;
const WALLET_MIN_LOVELACE = 3n * ADA;

/** A valid preprod address, so demo invoices encode and sign exactly like real ones. */
export const DEMO_PAYEE =
  "addr_test1qz2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer3jcu5d8ps7zex2k2xt3uqxgjqnnj83ws8lhrn648jjxtwq2ytjqp";

export const randomHash = (): Hex =>
  bytesToHex(ed25519.utils.randomSecretKey());

const freshTerms = (s: SupplierSetup): SupplierTerms => ({
  policy: "",
  asset: "",
  ...s,
  period: 0n,
  spentInPeriod: 0n,
  lastNonce: 0n,
});

/** The chain is simulated here. Every rule is the library's own check(), so the demo refuses exactly what the real account refuses. */
export class FakeAccount implements Account {
  private readonly payments: Payment[];

  constructor(
    private s: AccountState,
    private spentIndex: number,
    payments: Payment[] = [],
    private readonly clock: () => number = Date.now,
    private readonly refusals: Attempt[] = [],
  ) {
    this.payments = payments;
  }

  attempts(): Promise<Attempt[]> {
    return Promise.resolve([...this.refusals]);
  }

  /** Keeps a refused attempt, so every view of this account tells the same history. */
  refuse(attempt: Attempt): void {
    this.refusals.unshift(attempt);
  }

  private view(at: number): AccountState {
    const { periodMs } = this.s.periodCap;
    const index = Math.floor(at / periodMs);
    const s = structuredClone(this.s);
    s.periodCap.periodEnd = (index + 1) * periodMs;
    if (index !== this.spentIndex) s.periodCap.spentThisPeriod = 0n;
    return s;
  }

  state(): Promise<AccountState> {
    return Promise.resolve(this.view(this.clock()));
  }

  history(): Promise<Payment[]> {
    return Promise.resolve(structuredClone(this.payments));
  }

  check(invoices: SignedInvoice[], at = this.clock()): Promise<CheckResult> {
    return Promise.resolve(checkInvoices(this.view(at), invoices, at));
  }

  pay(
    invoices: SignedInvoice[],
    _agent: unknown,
    owner?: unknown,
  ): Promise<Hex> {
    const now = this.clock();
    const view = this.view(now);
    const checked = checkInvoices(view, invoices, now).perInvoice.map((p) => {
      const reasons =
        owner === undefined
          ? p.reasons
          : p.reasons.filter((r) => r !== "needs-owner-cosign");
      return { ...p, reasons };
    });
    const refused = checked.flatMap((p) => p.reasons);
    if (refused.length > 0) {
      return Promise.reject(
        new Error(
          `The demo account refuses this payment: ${refused.join(", ")}`,
        ),
      );
    }
    const index = Math.floor(now / view.periodCap.periodMs);
    const txHash = randomHash();
    this.s.periodCap.spentThisPeriod = view.periodCap.spentThisPeriod;
    this.spentIndex = index;
    for (const { invoice: i } of invoices) {
      const unit = i.policy + i.asset;
      const lovelaceOut = unit === "" ? i.amount : this.s.adaPerOutput;
      this.take("lovelace", lovelaceOut);
      if (unit !== "") this.take(unit, i.amount);
      this.s.periodCap.spentThisPeriod += lovelaceOut;
      const t = this.s.suppliers.find((x) => x.supplier === i.supplier);
      if (t) {
        t.spentInPeriod =
          (t.period === BigInt(index) ? t.spentInPeriod : 0n) + i.amount;
        t.period = BigInt(index);
        t.lastNonce = i.nonce;
      }
      this.payments.push({
        txHash,
        time: now,
        invoice: {
          supplier: i.supplier,
          nonce: i.nonce,
          payee: i.payee,
          unit,
          amount: i.amount,
        },
      });
    }
    return Promise.resolve(txHash);
  }

  private take(unit: string, quantity: bigint): void {
    const bal = this.s.balance.find((b) => b.unit === unit);
    if (bal) bal.quantity -= quantity;
  }

  fund(assets: { unit: string; quantity: bigint }[]): Promise<Hex> {
    for (const a of assets) {
      const bal = this.s.balance.find((b) => b.unit === a.unit);
      if (bal) bal.quantity += a.quantity;
      else this.s.balance.push({ ...a });
    }
    return Promise.resolve(randomHash());
  }

  /** Like the library: a supplier left out keeps its counters with zero caps, and one kept keeps its counters. */
  setSuppliers(suppliers: SupplierSetup[], adaPerOutput: bigint): Promise<Hex> {
    const next = this.s.suppliers.map((old) => {
      const set = suppliers.find((x) => x.supplier === old.supplier);
      if (set === undefined)
        return { ...old, maxPerInvoice: 0n, cosignAbove: 0n, maxPerPeriod: 0n };
      return {
        ...old,
        ...freshTerms(set),
        period: old.period,
        spentInPeriod: old.spentInPeriod,
        lastNonce: old.lastNonce,
      };
    });
    const added = suppliers
      .filter(
        (x) => !this.s.suppliers.some((old) => old.supplier === x.supplier),
      )
      .map(freshTerms);
    this.s.suppliers = [...next, ...added];
    this.s.adaPerOutput = adaPerOutput;
    return Promise.resolve(randomHash());
  }

  freeze(): Promise<Hex> {
    this.s.frozen = true;
    return Promise.resolve(randomHash());
  }

  unfreeze(): Promise<Hex> {
    this.s.frozen = false;
    return Promise.resolve(randomHash());
  }
}

function demoRef(
  tokenName: Hex,
  caps: AccountRef["caps"],
  agent: Hex,
): AccountRef {
  const owner = randomHash().slice(0, 56);
  return {
    network: DEMO_NETWORK,
    walletScriptHash: randomHash().slice(0, 56),
    walletTokenName: tokenName,
    walletAddress: "addr_test1demo" + tokenName.slice(0, 40),
    mandateScriptHash: randomHash().slice(0, 56),
    settings: { policyId: randomHash().slice(0, 56), tokenName: "" },
    owner,
    agent,
    scripts: {},
    refScripts: Object.fromEntries(
      SCRIPTS.map((n, outputIndex) => [
        n,
        { txHash: randomHash(), outputIndex },
      ]),
    ),
    freezeSettings: {
      seedUtxo: { txHash: randomHash(), outputIndex: 0 },
      authKeyHash: owner,
      applyDelay: 0,
    },
    caps,
  };
}

function demoState(
  ref: AccountRef,
  p: {
    suppliers: SupplierTerms[];
    adaPerOutput: bigint;
    balance: { unit: string; quantity: bigint }[];
    spent: bigint;
  },
): AccountState {
  const { caps } = ref;
  return {
    ref,
    balance: p.balance,
    suppliers: p.suppliers,
    adaPerOutput: p.adaPerOutput,
    coinsPerUtxoSize: COINS_PER_UTXO_SIZE,
    walletMinLovelace: WALLET_MIN_LOVELACE,
    periodCap: {
      periodMs: caps.periodMs,
      maxLovelace: BigInt(caps.periodMaxLovelace),
      spentThisPeriod: p.spent,
      periodEnd: 0,
    },
    feeCap: BigInt(caps.feeCap),
    allowedAssets: caps.allowedAssets,
    frozen: false,
  };
}

/** A made-up agent key hash, so a demo account can open without the visitor inventing one. */
export const DEMO_AGENT = randomHash().slice(0, 56);

/** Two demo suppliers whose secret keys the supplier view can offer to use. */
export const DEMO_SUPPLIERS = [
  { name: "Northwind Cloud", ...newSupplierKey() },
  { name: "Atlas Freight", ...newSupplierKey() },
];

/** The refused attempts the demo account starts with, spread over the current period. A chain would not hold them. */
export function seededRefusals(): Attempt[] {
  const now = Date.now();
  const index = Math.floor(now / DAY);
  const elapsed = now - index * DAY;
  const ada = (n: number): bigint => BigInt(n) * ADA;
  const [, atlas] = DEMO_SUPPLIERS;
  const refused = (
    supplier: Hex,
    nonce: bigint,
    amount: bigint,
    portion: number,
    reasons: Attempt["reasons"],
  ): Attempt => ({
    id: randomHash(),
    time: index * DAY + Math.floor(elapsed * portion),
    supplier,
    nonce,
    amount,
    unit: "",
    reasons,
  });
  return [
    refused(atlas?.publicKey ?? "", 2n, ada(450), 1 / 2, ["over-invoice-cap"]),
    refused(atlas?.publicKey ?? "", 1n, ada(90), 3 / 4, ["replayed-nonce"]),
    refused(randomHash(), 1n, ada(40), 5 / 6, ["unknown-supplier"]),
  ];
}

function seedAccount(): { ref: AccountRef; account: FakeAccount } {
  const now = Date.now();
  const index = Math.floor(now / DAY);
  // Spaced inside the current period, so the spent figure matches the payments at any hour.
  const elapsed = now - index * DAY;
  const ada = (n: number): bigint => BigInt(n) * ADA;
  const ref = demoRef(
    randomHash().slice(0, 32),
    {
      periodMs: DAY,
      periodMaxLovelace: Number(ada(1_000)),
      feeCap: Number(ada(2)),
      allowedAssets: [],
    },
    randomHash().slice(0, 56),
  );
  const [northwind, atlas] = DEMO_SUPPLIERS;
  const terms = (
    s: { name: string; publicKey: string } | undefined,
    p: {
      max: bigint;
      cosign: bigint;
      perPeriod: bigint;
      spent: bigint;
      nonce: bigint;
    },
  ): SupplierTerms => ({
    supplier: s?.publicKey ?? "",
    name: s?.name ?? "",
    policy: "",
    asset: "",
    maxPerInvoice: p.max,
    cosignAbove: p.cosign,
    maxPerPeriod: p.perPeriod,
    period: BigInt(index),
    spentInPeriod: p.spent,
    lastNonce: p.nonce,
  });
  const state = demoState(ref, {
    suppliers: [
      terms(northwind, {
        max: ada(600),
        cosign: ada(100),
        perPeriod: ada(2_000),
        spent: ada(120),
        nonce: 2n,
      }),
      terms(atlas, {
        max: ada(300),
        cosign: ada(100),
        perPeriod: ada(1_000),
        spent: ada(90),
        nonce: 1n,
      }),
    ],
    adaPerOutput: 1_200_000n,
    balance: [{ unit: "lovelace", quantity: ada(5_000) }],
    spent: ada(210),
  });
  const paid = (
    supplier: Hex,
    nonce: bigint,
    amount: bigint,
    portion: number,
  ): Payment => ({
    txHash: randomHash(),
    time: index * DAY + Math.floor(elapsed * portion),
    invoice: { supplier, nonce, payee: DEMO_PAYEE, unit: "", amount },
  });
  const payments = [
    paid(northwind?.publicKey ?? "", 1n, ada(70), 1 / 4),
    paid(northwind?.publicKey ?? "", 2n, ada(50), 1 / 3),
    paid(atlas?.publicKey ?? "", 1n, ada(90), 2 / 3),
  ];
  return {
    ref,
    account: new FakeAccount(
      state,
      index,
      payments,
      Date.now,
      seededRefusals(),
    ),
  };
}

/** A bill a demo supplier signs for the demo account, due in an hour. */
export function demoInvoice(
  ref: AccountRef,
  key: { publicKey: string; secretKey: string },
  nonce: bigint,
  ada: bigint,
): SignedInvoice {
  return signInvoice(
    {
      account: ref.walletScriptHash + ref.walletTokenName,
      supplier: key.publicKey,
      nonce,
      payee: DEMO_PAYEE,
      policy: "",
      asset: "",
      amount: ada * ADA,
      due: Date.now() + HOUR,
      reference: "",
    },
    key.secretKey,
  );
}

export function createFakeBackend(
  options: { seed: boolean } = { seed: true },
): Backend {
  const createdAt = Date.now();
  const accounts = new Map<Hex, FakeAccount>();
  let seed: AccountRef | undefined;
  if (options.seed) {
    const s = seedAccount();
    accounts.set(s.ref.walletTokenName, s.account);
    seed = s.ref;
  }
  return {
    mode: "demo",
    createdAt,
    ...(seed ? { seed } : {}),
    open: (params: OpenParams) => {
      const ref = demoRef(
        randomHash().slice(0, 32),
        {
          periodMs: params.periodMs,
          periodMaxLovelace: Number(params.periodMaxLovelace),
          feeCap: Number(params.feeCap),
          allowedAssets: params.allowedAssets,
        },
        params.agentKeyHash,
      );
      const state = demoState(ref, {
        suppliers: params.suppliers.map(freshTerms),
        adaPerOutput: params.adaPerOutput,
        balance: params.initialFunds?.map((f) => ({ ...f })) ?? [],
        spent: 0n,
      });
      accounts.set(
        ref.walletTokenName,
        new FakeAccount(state, Math.floor(Date.now() / params.periodMs)),
      );
      return Promise.resolve({ txHashes: [], ref });
    },
    deploy: (ref) => Promise.resolve({ txHashes: [], ref }),
    load: (ref) => {
      const account = accounts.get(ref.walletTokenName);
      if (!account) throw new Error("This demo account no longer exists");
      return account;
    },
  };
}
