import { deserializeAddress, type MeshWallet } from "@meshsdk/core";
import {
  AgentSpend,
  checkInvoices,
  ValidatorRefusal,
  type AccountRef,
  type AccountState,
  type CheckResult,
  type Hex,
  type Payment,
  type SignedInvoice,
} from "agentspend-off-chain";
import { TestLedger } from "agentspend-off-chain/test-ledger";
import type { Attempt } from "./attempts";
import {
  DEMO_NETWORK,
  type Backend,
  type DemoAccount,
  type OpenParams,
} from "./backend";
import {
  DEMO_AGENT,
  DEMO_SUPPLIERS,
  demoInvoice,
  randomHash,
  seededRefusals,
} from "./fake";

const DAY = 86_400_000;
const ADA = 1_000_000n;
const ada = (n: number): bigint => BigInt(n) * ADA;

interface Wallets {
  owner: MeshWallet;
  agent: MeshWallet;
}

/**
 * The library account on the in-browser ledger, signing with the demo's own wallets. The freeze switch
 * is kept here, since the real one takes minutes to apply. Supplier names are labels the chain does not hold.
 */
class SimAccount implements DemoAccount {
  private frozen = false;

  constructor(
    private readonly real: AgentSpend,
    private readonly w: Wallets,
    private readonly refusals: Attempt[],
    private readonly names: Map<Hex, string>,
  ) {}

  attempts(): Promise<Attempt[]> {
    return Promise.resolve([...this.refusals]);
  }

  refuse(attempt: Attempt): void {
    this.refusals.unshift(attempt);
  }

  async state(): Promise<AccountState> {
    const s = await this.real.state();
    return {
      ...s,
      frozen: this.frozen,
      suppliers: s.suppliers.map((t) => {
        const name = this.names.get(t.supplier);
        return name === undefined ? t : { ...t, name };
      }),
    };
  }

  history(): Promise<Payment[]> {
    return this.real.history();
  }

  /**
   * The library's reasons, confirmed by the validators: the payment is built as a malicious agent
   * would build it, so the scripts decide. A refusal the library cannot explain is raised, never passed.
   */
  async check(invoices: SignedInvoice[], at?: number): Promise<CheckResult> {
    const library = checkInvoices(
      await this.state(),
      invoices,
      at ?? Date.now(),
    );
    const verdict = await this.real
      .buildPay(invoices, this.w.agent, { unguarded: true })
      .then(
        () => undefined,
        (e: unknown) =>
          e instanceof Error
            ? e
            : new Error("The validator run failed", { cause: e }),
      );
    if (verdict === undefined || !library.ok) return library;
    if (verdict instanceof ValidatorRefusal) {
      throw new Error(
        "The compiled validators refuse this payment for a rule the library's own check does not name.",
        { cause: verdict },
      );
    }
    throw verdict;
  }

  pay(
    invoices: SignedInvoice[],
    _agent: unknown,
    owner?: unknown,
  ): Promise<Hex> {
    if (this.frozen)
      return Promise.reject(
        new Error("The demo account refuses this payment: frozen"),
      );
    return this.real.pay(
      invoices,
      this.w.agent,
      owner === undefined ? undefined : this.w.owner,
    );
  }

  fund(assets: { unit: string; quantity: bigint }[]): Promise<Hex> {
    return this.real.fund(assets, this.w.owner);
  }

  setSuppliers(
    suppliers: Parameters<AgentSpend["setSuppliers"]>[0],
    adaPerOutput: bigint,
  ): Promise<Hex> {
    for (const s of suppliers)
      if (s.name !== undefined) this.names.set(s.supplier, s.name);
    return this.real.setSuppliers(suppliers, adaPerOutput, this.w.owner);
  }

  freeze(): Promise<Hex> {
    this.frozen = true;
    return Promise.resolve(randomHash());
  }

  unfreeze(): Promise<Hex> {
    this.frozen = false;
    return Promise.resolve(randomHash());
  }
}

/**
 * The demo chain: the library's in-memory ledger, where Mesh runs the compiled validators on every
 * transaction it builds. The account starts with the same payments the story and dashboard expect.
 */
export async function createSimulatedBackend(): Promise<Backend> {
  const ledger = new TestLedger();
  const provider = ledger.asProvider();
  const [owner, agent] = await Promise.all([
    ledger.newWallet(),
    ledger.newWallet(),
  ]);
  const wallets = { owner, agent };
  const agentHash = deserializeAddress(
    await agent.getChangeAddress(),
  ).pubKeyHash;
  for (const w of [owner, agent]) {
    const address = await w.getChangeAddress();
    ledger.add(address, [{ unit: "lovelace", quantity: "10000000" }]);
    ledger.add(address, [{ unit: "lovelace", quantity: "100000000000" }]);
  }

  const [northwind, atlas] = DEMO_SUPPLIERS;
  if (!northwind || !atlas) throw new Error("The demo has no suppliers");
  const names = new Map([northwind, atlas].map((s) => [s.publicKey, s.name]));

  const open = (params: OpenParams) => {
    for (const s of params.suppliers)
      if (s.name !== undefined) names.set(s.supplier, s.name);
    return AgentSpend.open({
      ...params,
      // The made-up key the form offers cannot sign, so the demo's own agent takes its place.
      agentKeyHash:
        params.agentKeyHash === DEMO_AGENT ? agentHash : params.agentKeyHash,
      provider,
      ownerWallet: owner,
      network: DEMO_NETWORK,
    });
  };

  const { ref } = await open({
    agentKeyHash: DEMO_AGENT,
    suppliers: [
      {
        supplier: northwind.publicKey,
        name: northwind.name,
        maxPerInvoice: ada(600),
        cosignAbove: ada(100),
        maxPerPeriod: ada(2_000),
      },
      {
        supplier: atlas.publicKey,
        name: atlas.name,
        maxPerInvoice: ada(300),
        cosignAbove: ada(100),
        maxPerPeriod: ada(1_000),
      },
    ],
    adaPerOutput: 2n * ADA,
    periodMs: DAY,
    periodMaxLovelace: ada(1_000),
    feeCap: ada(5),
    allowedAssets: [],
    initialFunds: [{ unit: "lovelace", quantity: ada(5_000) }],
  });

  const accounts = new Map<Hex, SimAccount>();
  const load = (r: AccountRef): SimAccount => {
    const known = accounts.get(r.walletTokenName);
    if (known) return known;
    const made = new SimAccount(
      AgentSpend.load(r, provider),
      wallets,
      r.walletTokenName === ref.walletTokenName ? seededRefusals() : [],
      names,
    );
    accounts.set(r.walletTokenName, made);
    return made;
  };

  const seed = load(ref);
  for (const [key, nonce, amount] of [
    [northwind, 1n, 70n],
    [northwind, 2n, 50n],
    [atlas, 1n, 90n],
  ] as const) {
    await seed.pay([demoInvoice(ref, key, nonce, amount)], undefined);
  }

  return {
    mode: "demo",
    validators: true,
    createdAt: Date.now(),
    seed: ref,
    open: (params) => open(params),
    deploy: (r) => AgentSpend.deploy(r, provider, owner),
    load,
  };
}
