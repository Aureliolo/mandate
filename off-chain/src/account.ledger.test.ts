import {
  CachedFetcher,
  deserializeAddress,
  MeshWallet,
  resolveScriptHash,
  TxBuilder,
} from "@meshsdk/core";
import { deserializeTx, resolveTxHash } from "@meshsdk/core-cst";
import { describe, expect, it, vi } from "vitest";

import { AgentSpend, ValidatorRefusal } from "./account.js";
import { hasBundledBlueprint } from "./blueprint.js";
import { newSupplierKey, signInvoice } from "./invoice.js";
import { TestLedger } from "./test-ledger.js";
import type { Invoice } from "./types.js";

// Builds every transaction type against an in-memory ledger that enforces the size limit and
// each output's min-UTxO. Mesh evaluates the scripts while building, so a refusal by a validator shows here too.
// The ledger does not re-check them on submit: the devnet test covers real consensus.

const ADA = 1_000_000n;
const POLICY = "ab".repeat(28);
const LIMIT = 16_384;

async function makeWallet(ledger: TestLedger) {
  const wallet = new MeshWallet({
    networkId: 0,
    fetcher: ledger.asProvider(),
    submitter: ledger.asProvider(),
    key: { type: "mnemonic", words: MeshWallet.brew() as string[] },
  });
  await wallet.init();
  return wallet;
}

const TERMS = {
  adaPerOutput: 2n * ADA,
  periodMs: 3_153_600_000_000,
  periodMaxLovelace: 100n * ADA,
  feeCap: 5n * ADA,
};
const plainSupplier = (publicKey: string) => ({
  supplier: publicKey,
  maxPerInvoice: 20n * ADA,
  cosignAbove: 50n * ADA,
  maxPerPeriod: 60n * ADA,
});

const openBase = (
  ledger: TestLedger,
  owner: MeshWallet,
  agentAddress: string,
) => ({
  provider: ledger.asProvider(),
  ownerWallet: owner,
  network: "devnet" as const,
  agentKeyHash: deserializeAddress(agentAddress).pubKeyHash,
});

async function openOneSupplier(
  ledger: TestLedger,
  owner: MeshWallet,
  agentAddress: string,
) {
  const supplier = newSupplierKey();
  const { ref } = await AgentSpend.open({
    ...openBase(ledger, owner, agentAddress),
    suppliers: [plainSupplier(supplier.publicKey)],
    ...TERMS,
    allowedAssets: [],
    initialFunds: [{ unit: "lovelace", quantity: 30n * ADA }],
  });
  const invoice = (payee: string, nonce: bigint, amount: bigint) =>
    signInvoice(
      {
        account: ref.walletScriptHash + ref.walletTokenName,
        supplier: supplier.publicKey,
        nonce,
        payee,
        policy: "",
        asset: "",
        amount,
        due: Date.now() + 3_600_000,
        reference: "",
      },
      supplier.secretKey,
    );
  return { ref, invoice, account: AgentSpend.load(ref, ledger.asProvider()) };
}

(hasBundledBlueprint() ? describe : describe.skip)(
  "AgentSpend transactions on an in-memory ledger",
  () => {
    it("keeps every transaction under the size limit and every output above its min-UTxO", async () => {
      const ledger = new TestLedger();
      const [owner, agent, payee] = [
        await makeWallet(ledger),
        await makeWallet(ledger),
        await makeWallet(ledger),
      ];
      const [ownerAddress, agentAddress, payeeAddress] = [
        await owner.getChangeAddress(),
        await agent.getChangeAddress(),
        await payee.getChangeAddress(),
      ];
      for (const address of [ownerAddress, agentAddress]) {
        ledger.add(address, [{ unit: "lovelace", quantity: "10000000" }]);
        ledger.add(address, [{ unit: "lovelace", quantity: "10000000000" }]);
      }
      ledger.add(ownerAddress, [
        { unit: "lovelace", quantity: "5000000" },
        { unit: POLICY + "41", quantity: "1000" },
        { unit: POLICY + "42", quantity: "1000" },
      ]);
      const supplier = newSupplierKey();
      const tokenSupplier = newSupplierKey();

      const { ref } = await AgentSpend.open({
        ...openBase(ledger, owner, agentAddress),
        suppliers: [
          plainSupplier(supplier.publicKey),
          {
            supplier: tokenSupplier.publicKey,
            policy: POLICY,
            asset: "41",
            maxPerInvoice: 100n,
            cosignAbove: 100n,
            maxPerPeriod: 500n,
          },
        ],
        ...TERMS,
        allowedAssets: [POLICY + "41", POLICY + "42"],
        initialFunds: [{ unit: "lovelace", quantity: 60n * ADA }],
      });
      for (const name of [
        "wallet",
        "mandate",
        "periodLimit",
        "feeCap",
        "assetAllow",
      ] as const) {
        expect(ref.refScripts[name]).toBeDefined();
      }
      const account = AgentSpend.load(ref, ledger.asProvider());
      await account.fund(
        [
          { unit: POLICY + "41", quantity: 100n },
          { unit: POLICY + "42", quantity: 100n },
        ],
        owner,
      );

      const invoice = (
        who: typeof supplier,
        nonce: bigint,
        amount: bigint,
        over: Partial<Invoice> = {},
      ) =>
        signInvoice(
          {
            account: ref.walletScriptHash + ref.walletTokenName,
            supplier: who.publicKey,
            nonce,
            payee: payeeAddress,
            policy: "",
            asset: "",
            amount,
            due: Date.now() + 3_600_000,
            reference: "",
            ...over,
          },
          who.secretKey,
        );

      const ada = invoice(supplier, 1n, 5n * ADA);
      expect((await account.check([ada])).ok).toBe(true);
      await account.pay([ada], agent);

      const token = invoice(tokenSupplier, 1n, 10n, {
        policy: POLICY,
        asset: "41",
      });
      expect((await account.check([token])).ok).toBe(true);
      await account.pay([token], agent);

      await account.setSuppliers(
        [
          {
            supplier: supplier.publicKey,
            maxPerInvoice: 30n * ADA,
            cosignAbove: 50n * ADA,
            maxPerPeriod: 60n * ADA,
          },
        ],
        2n * ADA,
        owner,
      );
      const state = await account.state();
      expect(
        state.suppliers.find((s) => s.supplier === supplier.publicKey),
      ).toMatchObject({
        maxPerInvoice: 30n * ADA,
        lastNonce: 1n,
        spentInPeriod: 5n * ADA,
      });
      expect(
        state.suppliers.find((s) => s.supplier === tokenSupplier.publicKey),
      ).toMatchObject({
        maxPerInvoice: 0n,
        lastNonce: 1n,
      });

      // Re-registering a supplier that was cut to zero caps must not reset its nonce, or its paid invoices reopen.
      await account.setSuppliers(
        [
          {
            supplier: supplier.publicKey,
            maxPerInvoice: 30n * ADA,
            cosignAbove: 50n * ADA,
            maxPerPeriod: 60n * ADA,
          },
          {
            supplier: tokenSupplier.publicKey,
            policy: POLICY,
            asset: "41",
            maxPerInvoice: 20n,
            cosignAbove: 20n,
            maxPerPeriod: 40n,
          },
        ],
        2n * ADA,
        owner,
      );
      const again = await account.state();
      expect(
        again.suppliers.find((s) => s.supplier === tokenSupplier.publicKey),
      ).toMatchObject({ lastNonce: 1n, maxPerInvoice: 20n });
      expect(
        (await account.check([ada, token])).perInvoice.map((p) => p.reasons),
      ).toEqual([["replayed-nonce"], ["replayed-nonce"]]);

      const sizes = ledger.submitted.map((s) => s.size);
      expect(sizes.length).toBeGreaterThan(8);
      expect(Math.max(...sizes)).toBeLessThanOrEqual(LIMIT);
      expect(resolveScriptHash(ref.scripts.mandate ?? "", "V3")).toBe(
        ref.mandateScriptHash,
      );
    }, 120_000);

    it("refuses an invoice the chain would reject, and sends only a refused one with the validity flag false", async () => {
      const ledger = new TestLedger();
      const owner = await makeWallet(ledger);
      const ownerAddress = await owner.getChangeAddress();
      ledger.add(ownerAddress, [{ unit: "lovelace", quantity: "10000000" }]);
      ledger.add(ownerAddress, [{ unit: "lovelace", quantity: "10000000000" }]);
      const { invoice, account } = await openOneSupplier(
        ledger,
        owner,
        ownerAddress,
      );
      const make = (nonce: bigint, amount: bigint) =>
        invoice(ownerAddress, nonce, amount);
      const reasons = async (s: ReturnType<typeof make>) =>
        (await account.check([s])).perInvoice[0]?.reasons;
      expect(await reasons(make(1n, 500_000n))).toEqual(["below-min-utxo"]);
      expect(await reasons(make(2n, 0n))).toContain("invalid-amount");
      expect(await reasons(make(3n, 5n * ADA))).toEqual([]);

      const submit = vi.spyOn(ledger, "submitTx");
      await expect(
        account.attempt([make(3n, 5n * ADA)], owner),
      ).rejects.toThrow(/accept/);
      expect(submit).not.toHaveBeenCalled();

      const clear = vi.spyOn(
        CachedFetcher.wrap(ledger.asProvider()),
        "clearVolatile",
      );
      const { txHash, refusal } = await account.attempt(
        [make(4n, 25n * ADA)],
        owner,
      );
      expect(clear).toHaveBeenCalled();
      expect(refusal.reasons).toEqual(["over-invoice-cap"]);
      const sent = submit.mock.calls.map(([cbor]) => cbor);
      expect(sent).toHaveLength(1);
      expect(resolveTxHash(sent[0] ?? "")).toBe(txHash);
      expect(
        (
          deserializeTx(sent[0] ?? "") as unknown as { isValid: () => boolean }
        ).isValid(),
      ).toBe(false);
    }, 120_000);
    it("refuses a payment whose network fee is above the fee cap", async () => {
      const ledger = new TestLedger();
      const [owner, agent, payee] = [
        await makeWallet(ledger),
        await makeWallet(ledger),
        await makeWallet(ledger),
      ];
      const [ownerAddress, agentAddress] = [
        await owner.getChangeAddress(),
        await agent.getChangeAddress(),
      ];
      for (const address of [ownerAddress, agentAddress]) {
        ledger.add(address, [{ unit: "lovelace", quantity: "10000000000" }]);
      }
      const { ref, invoice, account } = await openOneSupplier(
        ledger,
        owner,
        agentAddress,
      );
      const signed = invoice(await payee.getChangeAddress(), 1n, 5n * ADA);
      expect((await account.check([signed])).ok).toBe(true);

      // The invoice is valid, so only the fee differs between the two builds.
      const original: unknown = Reflect.get(TxBuilder.prototype, "build");
      const build = original as TxBuilder["build"];
      const withFee = (fee: bigint) =>
        vi.spyOn(TxBuilder.prototype, "build").mockImplementation(function (
          this: TxBuilder,
          parts,
          options,
        ) {
          return build.call(this, parts, { ...options, fee });
        });
      try {
        withFee(6n * ADA);
        const refused = await account
          .buildPay([signed], agent, { unguarded: true })
          .catch((e: unknown) => e);
        expect(refused).toBeInstanceOf(ValidatorRefusal);
        expect(String((refused as Error).cause)).toContain(
          resolveScriptHash(ref.scripts.feeCap ?? "", "V3"),
        );
        vi.restoreAllMocks();

        withFee(4n * ADA);
        const { unsignedTx } = await account.buildPay([signed], agent, {
          unguarded: true,
        });
        expect(deserializeTx(unsignedTx).body().fee()).toBe(4n * ADA);
      } finally {
        vi.restoreAllMocks();
      }
    }, 120_000);
  },
);
