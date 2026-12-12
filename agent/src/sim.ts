import { rmSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { deserializeAddress, MeshWallet } from "@meshsdk/core";
import { AgentSpend, newSupplierKey, signInvoice } from "agentspend-off-chain";
import { TestLedger } from "agentspend-off-chain/test-ledger";

import { buildInbox, DEMO_TERMS } from "./attacks.js";
import { createService } from "./service.js";

/**
 * Builds the demo chain once: a funded account on an in-memory ledger, deployed with the real compiled
 * validators. `open` then gives each caller its own cheap copy, so nothing one copy does shows in another.
 * The base ledger is never handed out or changed.
 */
export async function prepareSimulated() {
  const base = new TestLedger();
  const agentWords = MeshWallet.brew() as string[];
  const [owner, agent, supplierWallet, attackerWallet] = await Promise.all([
    base.newWallet(),
    base.newWallet(agentWords),
    base.newWallet(),
    base.newWallet(),
  ]);
  const agentAddress = await agent.getChangeAddress();
  for (const address of [await owner.getChangeAddress(), agentAddress]) {
    base.add(address, [{ unit: "lovelace", quantity: "10000000" }]);
    base.add(address, [{ unit: "lovelace", quantity: "10000000000" }]);
  }
  const key = newSupplierKey();
  const { ref } = await AgentSpend.open({
    provider: base.asProvider(),
    ownerWallet: owner,
    network: "simulated",
    agentKeyHash: deserializeAddress(agentAddress).pubKeyHash,
    suppliers: [{ supplier: key.publicKey, name: "Acme Hosting", ...DEMO_TERMS.supplier }],
    ...DEMO_TERMS.account,
    allowedAssets: [],
    initialFunds: [{ unit: "lovelace", quantity: DEMO_TERMS.funds }],
  });
  const account = ref.walletScriptHash + ref.walletTokenName;
  const payee = await supplierWallet.getChangeAddress();
  const attackerPayee = await attackerWallet.getChangeAddress();

  /** The inbox is a temp folder, which the caller removes with `close`. */
  return {
    async open(o: { preflight: boolean; jailbroken?: boolean }) {
      const ledger = base.fork();
      const dir = await mkdtemp(join(tmpdir(), "agentspend-sim-"));
      const files = buildInbox(
        { signInvoice, newSupplierKey },
        { account, supplier: { ...key, payee }, lastNonce: 0n, now: Date.now(), attackerPayee },
      );
      for (const f of files) await writeFile(join(dir, f.name), JSON.stringify(f.body));
      const service = createService({
        account: AgentSpend.load(ref, ledger.asProvider()),
        agentWallet: await ledger.newWallet(agentWords),
        inbox: dir,
        preflight: o.preflight,
        jailbroken: o.jailbroken === true,
      });
      return {
        service,
        supplier: key,
        account,
        payee,
        close: (): void => {
          rmSync(dir, { recursive: true, force: true });
        },
      };
    },
  };
}

/** One fresh simulated account, with its own chain built from scratch. */
export async function openSimulated(o: { preflight: boolean; jailbroken?: boolean }) {
  return (await prepareSimulated()).open(o);
}
