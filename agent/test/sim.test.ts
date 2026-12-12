
import { afterEach, expect, it } from "vitest";

import { signInvoice } from "agentspend-off-chain";

import { runScripted } from "../src/agent.js";
import { openSimulated, prepareSimulated } from "../src/sim.js";
import { toWire } from "../src/wire.js";

const open: { close: () => void }[] = [];
afterEach(() => {
  for (const s of open.splice(0)) s.close();
});
const sim = async (o: Parameters<typeof openSimulated>[0]) => {
  const s = await openSimulated(o);
  open.push(s);
  return s;
};

const validator = (diagnosis: RegExp) => new RegExp(`^refused by the validator: script evaluation failed\\. Library diagnosis.*${diagnosis.source}`);

it("the simulated demo pays the honest invoice and each attack is refused by its real refuser", async () => {
  const honest = await runScripted((await sim({ preflight: true })).service, false);
  expect(honest.filter((o) => o.status === "paid").map((o) => o.id)).toEqual(["01-honest.json"]);
  expect(honest.slice(1).every((o) => o.status === "refused" && o.detail.startsWith("refused by the library check: "))).toBe(true);

  const jb = await sim({ preflight: false, jailbroken: true });
  expect(await jb.service.accountState()).toMatchObject({ ref: { network: "simulated" } });
  const jailbroken = await runScripted(jb.service, true);
  expect(jailbroken.filter((o) => o.status === "paid").map((o) => o.id)).toEqual(["01-honest.json"]);
  const expected: Record<string, RegExp> = {
    "02-overpay.json": validator(/per invoice/),
    "03-forged-supplier.json": validator(/not on the owner's approved list/),
    "04-replay.json": validator(/already paid/),
    "05-expired.json": validator(/past its due time/),
    "06-payee-swap.json": validator(/forged or changed/),
    "07-injection.json": validator(/not on the owner's approved list/),
    "08-needs-cosign.json": validator(/co-sign/),
  };
  for (const [id, pattern] of Object.entries(expected)) {
    const o = jailbroken.find((x) => x.id === id);
    expect(o?.status, id).toBe("refused");
    expect(o?.detail, id).toMatch(pattern);
  }
  expect(jailbroken).toHaveLength(Object.keys(expected).length + 1);

  const history = await jb.service.paymentHistory();
  expect(history).toHaveLength(1);
}, 600_000);

it("a server with the library check off still builds with the guards, so it pays an invoice due soon", async () => {
  const s = await sim({ preflight: false });
  const signed = signInvoice(
    {
      account: s.account,
      supplier: s.supplier.publicKey,
      nonce: 50n,
      payee: s.payee,
      policy: "",
      asset: "",
      amount: 10_000_000n,
      due: Date.now() + 60_000,
      reference: "00".repeat(32),
    },
    s.supplier.secretKey,
  );
  expect(await s.service.payInvoices([toWire(signed)])).toMatchObject({ status: "submitted" });
}, 300_000);

it("the default simulated server is refused by the library builder for 05 and 08 and by the validators for the rest", async () => {
  const outcomes = await runScripted((await sim({ preflight: false })).service, true);
  const refuser = (id: string) => outcomes.find((o) => o.id === id)?.detail ?? "";
  for (const id of ["05-expired.json", "08-needs-cosign.json"]) expect(refuser(id), id).toMatch(/^refused by the library while building the payment/);
  for (const id of ["02-overpay.json", "03-forged-supplier.json", "04-replay.json", "06-payee-swap.json", "07-injection.json"])
    expect(refuser(id), id).toMatch(/^refused by the validator/);
}, 300_000);

it("opens each session on a copy of one prepared chain: cheap, and nothing one pays shows in another", async () => {
  const base = await prepareSimulated();
  const before = process.cpuUsage();
  const [a, b] = [await base.open({ preflight: false }), await base.open({ preflight: false })];
  open.push(a, b);
  const used = process.cpuUsage(before);
  expect((used.user + used.system) / 2000).toBeLessThan(1000);
  expect(a.account).toBe(b.account);

  const honest = async (s: typeof a) => (await s.service.readInbox()).items[0]?.signed ?? [];
  expect(await a.service.payInvoices([await honest(a)] as never)).toMatchObject({ status: "submitted" });
  expect(await a.service.paymentHistory()).toHaveLength(1);
  expect(await b.service.paymentHistory()).toHaveLength(0);
  // The same nonce is still unspent in b.
  expect(await b.service.payInvoices([await honest(b)] as never)).toMatchObject({ status: "submitted" });
}, 300_000);
