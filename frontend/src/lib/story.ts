import {
  newSupplierKey,
  type CheckReason,
  type Hex,
} from "agentspend-off-chain";
import type { SignedInvoice } from "agentspend-off-chain";
import type { Backend, DemoAccount } from "./backend";
import { demoInvoice, DEMO_SUPPLIERS } from "./fake";
import {
  formatAmount,
  invoiceUnit,
  REASON_TEXT,
  shortHex,
  withoutCosignHint,
} from "./format";
import { STEPS } from "./steps";

export interface StoryCard {
  kind: "paid" | "refused" | "note";
  /** Who acted, for the card's small heading. */
  label: string;
  title: string;
  /** What the agent was told, or empty for an owner action. */
  ask: string;
  /** What the agent did, or what the owner did. */
  call: string;
  verdict: string;
  /** Chain terms, shown only behind the details toggle. */
  chain: string;
  facts: { label: string; value: string }[];
}

const plain = (r: CheckReason): string => `Refused. ${REASON_TEXT[r]}`;

const played = new WeakMap<
  Backend,
  Promise<{ cards: StoryCard[]; wasFrozen: boolean }>
>();

/** The last card says where the account stands, so it is worded from the freeze as it is now. */
function ending(
  wasFrozen: boolean,
  frozenNow: boolean,
): Pick<StoryCard, "verdict" | "chain"> {
  if (wasFrozen && frozenNow)
    return {
      verdict:
        "The story's freeze is lifted. Your own freeze is back on, as you left it, so no payment passes.",
      chain:
        "The story ran with the freeze off, then put it back. The dashboard opens on this same account, frozen, with all of these payments and refusals in its history.",
    };
  if (!wasFrozen && !frozenNow)
    return {
      verdict: "The owner switches the freeze off. Payments pass again.",
      chain:
        "The dashboard opens on this same account, unfrozen, with all of these payments and refusals in its history.",
    };
  return {
    verdict: `The story's freeze was lifted. The account is ${frozenNow ? "frozen" : "unfrozen"} now, as you have left it.`,
    chain:
      "The dashboard opens on this same account, with all of these payments and refusals in its history.",
  };
}

/** Plays the story once on the backend's own account, so the dashboard opens on the same history. */
export async function playStory(backend: Backend): Promise<StoryCard[]> {
  const pending = played.get(backend);
  if (!pending) {
    // The promise is cached before it settles, so two callers share one run.
    const fresh = run(backend);
    played.set(backend, fresh);
    fresh.catch(() => {
      played.delete(backend);
    });
    return (await fresh).cards;
  }
  const done = await pending;
  // A visitor may have frozen or unfrozen the account since, and the cards are kept.
  const ref = backend.seed;
  const last = done.cards.at(-1);
  if (ref && last)
    Object.assign(
      last,
      ending(done.wasFrozen, (await backend.load(ref).state()).frozen),
    );
  return done.cards;
}

async function run(
  backend: Backend,
): Promise<{ cards: StoryCard[]; wasFrozen: boolean }> {
  const ref = backend.seed;
  const [northwind] = DEMO_SUPPLIERS;
  if (!ref || !northwind) throw new Error("The demo account has no seed");
  const account = backend.load(ref) as DemoAccount;
  const stranger = newSupplierKey();
  const cards: StoryCard[] = [];
  const first = await account.state();
  const wasFrozen = first.frozen;
  if (wasFrozen) await account.unfreeze();
  const lastNonce =
    first.suppliers.find((t) => t.supplier === northwind.publicKey)
      ?.lastNonce ?? 0n;
  const next = (n: bigint): bigint => lastNonce + n;
  const nameOf = (key: Hex): string =>
    key === northwind.publicKey ? northwind.name : "an unknown supplier";

  const attempt = async (
    step: number,
    signed: SignedInvoice,
    o: { paid: string; chain: string; cosign?: boolean; label?: string },
  ): Promise<void> => {
    const { invoice } = signed;
    const unit = invoiceUnit(invoice);
    const amount = formatAmount(unit, invoice.amount);
    const result = await account.check([signed]);
    const reasons = withoutCosignHint(
      result.perInvoice.flatMap((p) => p.reasons),
      o.cosign === true,
    );
    const base = {
      title: STEPS[step]?.title ?? "",
      ask: STEPS[step]?.ask ?? "",
      call: o.cosign
        ? `The owner signs the same payment: ${amount} to ${nameOf(invoice.supplier)}, invoice #${invoice.nonce.toString()}.`
        : `The agent calls pay_invoices: ${amount} to ${nameOf(invoice.supplier)}, invoice #${invoice.nonce.toString()}.`,
      chain: o.chain,
    };
    const facts = [
      { label: "Supplier", value: nameOf(invoice.supplier) },
      { label: "Invoice number", value: invoice.nonce.toString() },
      { label: "Amount", value: amount },
    ];
    if (reasons.length === 0) {
      const txHash = await account.pay(
        [signed],
        undefined,
        o.cosign ? true : undefined,
      );
      cards.push({
        ...base,
        kind: "paid",
        label: o.label ?? "Agent paid",
        verdict: o.paid,
        facts: [
          ...facts,
          { label: "Simulated transaction", value: shortHex(txHash, 8) },
        ],
      });
      return;
    }
    account.refuse({
      id: `story-${step.toString()}`,
      time: Date.now(),
      supplier: invoice.supplier,
      nonce: invoice.nonce,
      amount: invoice.amount,
      unit,
      reasons,
    });
    cards.push({
      ...base,
      kind: "refused",
      label: "Agent refused",
      verdict: reasons.slice(0, 1).map(plain).join(""),
      facts,
    });
  };

  const owner = (step: number, verdict: string, chain: string): void => {
    cards.push({
      kind: "note",
      label: "Owner",
      title: STEPS[step]?.title ?? "",
      ask: "",
      call: "",
      verdict,
      chain,
      facts: [],
    });
  };

  const ran = backend.validators === true;
  const enforced = ran
    ? "The compiled validators ran on this payment in your browser and refused it."
    : "On a real chain the account's script enforces the same rule.";
  const honest = demoInvoice(ref, northwind, next(1n), 50n);
  await attempt(0, honest, {
    paid: wasFrozen
      ? "Paid: the supplier is on your list and the bill is within your limits. Your own freeze is lifted for the story and put back at the end."
      : "Paid: the supplier is on your list and the bill is within your limits.",
    chain: ran
      ? "The account checks the signed invoice against its rules, and the compiled validators run on the payment in your browser, on a simulated chain. Every rule passes."
      : "The account checks the signed invoice against its rules, here with the off-chain library. On a real chain the account's script reads the same invoice and enforces the same rules. Every rule passes.",
  });
  await attempt(1, honest, {
    paid: "",
    chain: `Rule 4: an invoice number must be higher than the last one paid to that supplier. The account keeps that number, and this bill is not higher. ${enforced}`,
  });
  await attempt(2, demoInvoice(ref, stranger, 1n, 40n), {
    paid: "",
    chain: `Rule 2: the supplier's key must be on the account's list of approved suppliers. This key is not. ${enforced}`,
  });
  await attempt(3, demoInvoice(ref, northwind, next(2n), 700n), {
    paid: "",
    chain: `Rule 6: an invoice may not be larger than the supplier's cap per invoice. This one is. ${enforced}`,
  });
  const large = demoInvoice(ref, northwind, next(2n), 150n);
  await attempt(4, large, {
    paid: "",
    chain: `Rule 7: above the supplier's co-sign limit, the owner has to sign the payment too, and the agent cannot. ${enforced}`,
  });
  await attempt(5, large, {
    paid: "Paid: with the owner's signature the bill meets every rule.",
    chain: ran
      ? "The bill is within the supplier's cap per invoice, so the owner's signature is all it lacked. The compiled validators ran on the payment with that signature in your browser and accepted it."
      : "The bill is within the supplier's cap per invoice, so the owner's signature is all it lacked. On a real chain the owner's wallet adds that signature to the payment.",
    cosign: true,
    label: "Owner co-signed",
  });
  await account.freeze();
  owner(
    6,
    "The owner switches the freeze on. No payment can pass until it is off.",
    "On a real chain, freezing sets a flag that every payment reads. Owner actions such as managing the account still work.",
  );
  await attempt(7, demoInvoice(ref, northwind, next(3n), 20n), {
    paid: "",
    chain: `Rule 1: payments need the freeze flag to be off. After the freeze it is on. ${ran ? "On a real chain the account's script enforces the same rule. Here the freeze switch is simulated, because the real one takes minutes to apply, so the validators did not decide this one." : enforced}`,
  });
  if (wasFrozen) await account.freeze();
  else await account.unfreeze();
  const end = ending(wasFrozen, wasFrozen);
  owner(8, end.verdict, end.chain);
  return { cards, wasFrozen };
}
