import { AgentSpend, checkInvoices, signInvoice } from "agentspend-off-chain";
import { DEMO_PAYEE, DEMO_SUPPLIERS } from "./fake";
import { REASON_TEXT } from "./format";
import { createSimulatedBackend } from "./sim";
import { STEPS } from "./steps";
import { playStory } from "./story";
import type { DemoAccount } from "./backend";

const ADA = 1_000_000n;
// The ledger builds an account and pays three seeded bills before each case.
const SETUP_MS = 60_000;

async function setup() {
  const backend = await createSimulatedBackend();
  if (!backend.seed) throw new Error("no seed");
  return {
    backend,
    ref: backend.seed,
    account: backend.load(backend.seed) as DemoAccount,
  };
}

vi.mock("agentspend-off-chain", async (original) => {
  const actual = await original<typeof import("agentspend-off-chain")>();
  return { ...actual, checkInvoices: vi.fn(actual.checkInvoices) };
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the demo account on the in-browser ledger", () => {
  it(
    "starts with the seeded payments and limits",
    async () => {
      const { account } = await setup();
      const state = await account.state();
      expect(
        state.suppliers.map((t) => [t.name, t.lastNonce, t.spentInPeriod]),
      ).toEqual([
        ["Northwind Cloud", 2n, 120n * ADA],
        ["Atlas Freight", 1n, 90n * ADA],
      ]);
      expect(state.periodCap.spentThisPeriod).toBe(210n * ADA);
      expect((await account.history()).length).toBe(3);
      expect((await account.attempts()).length).toBe(3);
    },
    SETUP_MS,
  );

  it(
    "runs the validators for every check, and refuses what they refuse",
    async () => {
      const { ref, account } = await setup();
      const [northwind] = DEMO_SUPPLIERS;
      if (!northwind) throw new Error("no demo supplier");
      const bill = (amount: bigint, nonce = 3n) =>
        signInvoice(
          {
            account: ref.walletScriptHash + ref.walletTokenName,
            supplier: northwind.publicKey,
            nonce,
            payee: DEMO_PAYEE,
            policy: "",
            asset: "",
            amount: amount * ADA,
            due: Date.now() + 3_600_000,
            reference: "",
          },
          northwind.secretKey,
        );
      const run = vi.spyOn(AgentSpend.prototype, "buildPay");
      expect((await account.check([bill(50n)])).ok).toBe(true);
      expect(
        (await account.check([bill(700n)])).perInvoice[0]?.reasons,
      ).toContain("over-invoice-cap");
      expect(run).toHaveBeenCalledTimes(2);
      await expect(run.mock.results[1]?.value).rejects.toThrow(
        /script evaluation failed/,
      );

      // A bill the library's own check would pass: the validators still refuse it.
      vi.mocked(checkInvoices).mockReturnValueOnce({
        ok: true,
        batch: [],
        perInvoice: [],
      });
      await expect(account.check([bill(700n)])).rejects.toThrow(
        /compiled validators refuse/,
      );
      await expect(account.pay([bill(700n)])).rejects.toThrow(
        /script evaluation failed/,
      );
      expect((await account.history()).length).toBe(3);
    },
    SETUP_MS,
  );

  it(
    "pays a bill by running the scripts and moves the books",
    async () => {
      const { ref, account } = await setup();
      const [northwind] = DEMO_SUPPLIERS;
      if (!northwind) throw new Error("no demo supplier");
      const bill = signInvoice(
        {
          account: ref.walletScriptHash + ref.walletTokenName,
          supplier: northwind.publicKey,
          nonce: 3n,
          payee: DEMO_PAYEE,
          policy: "",
          asset: "",
          amount: 20n * ADA,
          due: Date.now() + 3_600_000,
          reference: "",
        },
        northwind.secretKey,
      );
      await account.pay([bill]);
      expect((await account.state()).periodCap.spentThisPeriod).toBe(
        230n * ADA,
      );
      expect((await account.history()).length).toBe(4);
      // The same bill again is refused for its number.
      const again = await account.check([bill]);
      expect(again.perInvoice[0]?.reasons).toEqual(["replayed-nonce"]);
    },
    SETUP_MS,
  );

  it(
    "plays the story with the same verdicts, each refusal backed by a validator run",
    async () => {
      const { backend } = await setup();
      const run = vi.spyOn(AgentSpend.prototype, "buildPay");
      const cards = await playStory(backend);
      expect(cards.map((c) => [c.kind, c.verdict])).toEqual([
        ["paid", expect.stringMatching(/^Paid: /)],
        ["refused", `Refused. ${REASON_TEXT["replayed-nonce"]}`],
        ["refused", `Refused. ${REASON_TEXT["unknown-supplier"]}`],
        ["refused", `Refused. ${REASON_TEXT["over-invoice-cap"]}`],
        ["refused", `Refused. ${REASON_TEXT["needs-owner-cosign"]}`],
        ["paid", expect.stringMatching(/^Paid: .*owner/)],
        ["note", expect.stringMatching(/freeze/)],
        ["refused", `Refused. ${REASON_TEXT.frozen}`],
        ["note", expect.stringMatching(/freeze/)],
      ]);
      expect(cards.map((c) => c.title)).toEqual(STEPS.map((s) => s.title));
      const refusedByScripts = (
        await Promise.all(
          run.mock.results.map((r) =>
            (r.value as Promise<unknown>).then(
              () => false,
              () => true,
            ),
          ),
        )
      ).filter(Boolean);
      // Four refusals, and the co-signed bill's check, which the agent alone cannot pass. The simulated freeze is the library's.
      expect(refusedByScripts.length).toBe(5);
      const refused = cards.filter((x) => x.kind === "refused");
      for (const c of refused.slice(0, 4))
        expect(c.chain).toMatch(/compiled validators ran/);
      expect(refused[4]?.chain).toMatch(/freeze switch is simulated/);
    },
    SETUP_MS * 2,
  );
});
