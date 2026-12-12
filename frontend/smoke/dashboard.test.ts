import { writeFileSync } from "node:fs";
import { chromium, type Browser, type Page } from "playwright";
import { snapshotFixture } from "../src/lib/snapshot-fixture";
import { preview, type PreviewServer } from "vite";

// Loads the production build (run "vite build" first) in headless Chromium and walks the demo journey.
let server: PreviewServer;
let browser: Browser;
let page: Page;
const problems: string[] = [];

beforeAll(async () => {
  // The Pages build writes this file from the chain. Here a saved one stands in.
  writeFileSync(
    new URL("../dist/live-snapshot.json", import.meta.url),
    await snapshotFixture(),
  );
  server = await preview({ preview: { port: 0, host: "127.0.0.1" } });
  browser = await chromium.launch({ headless: true });
  page = await browser.newPage();
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error") problems.push(`console.error: ${m.text()}`);
  });
});

afterAll(async () => {
  await browser.close();
  await server.close();
});

it("keeps the landing headline large once the lazy chunks have loaded", async () => {
  const url = server.resolvedUrls?.local[0];
  if (url === undefined) throw new Error("preview server has no URL");
  await page.goto(url, { waitUntil: "networkidle" });
  const h1 = page.getByRole("heading", { level: 1 });
  const size = () =>
    h1.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  expect(await size()).toBeGreaterThan(22);
  await page.waitForTimeout(2000);
  expect(await size()).toBeGreaterThan(22);
});

it("walks the journey: sign, pay twice, freeze, and a payment is refused for the freeze only", async () => {
  const url = server.resolvedUrls?.local[0];
  if (url === undefined) throw new Error("preview server has no URL");
  await page.goto(url, { waitUntil: "load" });
  await page
    .getByRole("button", { name: "Open the full dashboard" })
    .click({ timeout: 30_000 });
  await page.getByText("Demo mode").first().waitFor({ timeout: 30_000 });
  await page.getByRole("region", { name: "How to try AgentSpend" }).waitFor();
  await page
    .getByRole("button", {
      name: "View the real preprod account (read-only snapshot)",
    })
    .waitFor();

  await page.getByRole("button", { name: "Try the agent" }).click();
  await page.getByText("Advanced: sign by hand").click();
  await page
    .getByRole("button", { name: /Use demo supplier Northwind/ })
    .click();
  const number = page.getByLabel("Invoice number");
  expect(await number.inputValue()).toBe("3");

  // A generated key must not block the demo supplier buttons (headless dialogs answer no).
  await page.getByRole("button", { name: /^Generate a (new )?key$/ }).click();
  const publicKey = page.locator("dd.mono");
  const generated = await publicKey.innerText();
  await page.getByRole("button", { name: /Use demo supplier Atlas/ }).click();
  expect(await publicKey.innerText()).not.toBe(generated);
  await page
    .getByRole("button", { name: /Use demo supplier Northwind/ })
    .click();
  await page.getByText("Using demo supplier Northwind Cloud.").waitFor();
  expect(await number.inputValue()).toBe("3");

  const signAndPay = async (amount: string) => {
    await page.getByLabel("Amount").first().fill(amount);
    await page.getByLabel("What it is for").first().fill("GPU hours");
    await page.getByRole("button", { name: "Sign invoice" }).click();
    await page.getByLabel("Signed invoice JSON").waitFor({ state: "attached" });
    await page.getByRole("button", { name: "Submit as the agent" }).click();
  };

  await signAndPay("50");
  await page.getByText(/Paid 50 ADA to Northwind Cloud, invoice #3/).waitFor();
  expect(await number.inputValue()).toBe("4");

  // The replay attack is one click, and the account refuses it.
  await page
    .getByRole("button", { name: /Submit the same invoice again/ })
    .click();
  await page.getByText("The account refused this invoice").waitFor();
  expect(await page.locator(".verdict.no li").allInnerTexts()).toEqual([
    "This invoice number was already paid, or is older than one that was.",
  ]);

  // A failed sign leaves nothing to submit.
  const payee = page.getByLabel("Pay to (address)");
  const goodPayee = await payee.inputValue();
  await payee.fill("addr_test1notanaddress");
  await page.getByRole("button", { name: "Sign invoice" }).click();
  await page.getByText("Pay to is not a valid address").waitFor();
  expect(await page.getByLabel("Signed invoice JSON").count()).toBe(0);
  expect(
    await page.getByRole("button", { name: "Submit as the agent" }).count(),
  ).toBe(0);
  await payee.fill(goodPayee);

  await signAndPay("20");
  await page.getByText(/Paid 20 ADA to Northwind Cloud, invoice #4/).waitFor();
  expect(await number.inputValue()).toBe("5");

  await page.getByRole("button", { name: "Account", exact: true }).click();
  const slot = page.locator(".notice-slot");
  await page.getByRole("button", { name: "Freeze account" }).click();
  await page.getByText("Frozen", { exact: true }).waitFor();
  await page.getByText("Account frozen").waitFor();
  // The notice sits in the page's flow, above the content, so it never covers a figure.
  expect(await slot.evaluate((el) => getComputedStyle(el).position)).toBe(
    "sticky",
  );
  expect((await slot.boundingBox())?.y).toBeLessThan(
    (await page.getByRole("heading", { name: "Recent activity" }).boundingBox())
      ?.y ?? 0,
  );
  await page
    .getByText("Account frozen")
    .waitFor({ state: "detached", timeout: 10_000 });

  await page.getByRole("button", { name: "Try the agent" }).click();
  await page.getByText("Advanced: sign by hand").click();
  expect(await number.inputValue()).toBe("5");
  await signAndPay("20");
  const refusal = page.locator(".verdict.no li");
  await refusal.first().waitFor();
  expect(await refusal.allInnerTexts()).toEqual([
    "The owner has frozen the account.",
  ]);

  await page.getByRole("button", { name: "Agent activity" }).click();
  await page
    .locator(".feed-item.paid")
    .filter({ hasText: /20 ADA to Northwind Cloud, invoice #4/ })
    .waitFor({ timeout: 10_000 });
  expect(await page.locator(".feed-item.refused").count()).toBe(5);
  expect(await page.locator(".feed-item.seeded").count()).toBe(6);

  expect(problems).toEqual([]);
});

const freshDemo = async (): Promise<Page> => {
  const url = server.resolvedUrls?.local[0];
  if (url === undefined) throw new Error("preview server has no URL");
  const fresh = await browser.newPage();
  await fresh.goto(url, { waitUntil: "load" });
  await fresh
    .getByRole("button", { name: "Open the full dashboard" })
    .click({ timeout: 30_000 });
  await fresh.getByText("Demo mode").first().waitFor({ timeout: 30_000 });
  await fresh.getByRole("button", { name: "Try the agent" }).click();
  await fresh.getByText("Advanced: sign by hand").click();
  await fresh
    .getByRole("button", { name: /Use demo supplier Northwind/ })
    .click();
  return fresh;
};

const signAndSubmit = async (p: Page, amount: string) => {
  await p.getByLabel("Amount").first().fill(amount);
  await p.getByRole("button", { name: "Sign invoice" }).click();
  await p.getByLabel("Signed invoice JSON").waitFor({ state: "attached" });
  await p.getByRole("button", { name: "Submit as the agent" }).click();
};

it("plays the try-it story from the first screen and shows the refusals", async () => {
  const url = server.resolvedUrls?.local[0];
  if (url === undefined) throw new Error("preview server has no URL");
  const p = await browser.newPage();
  await p.goto(url, { waitUntil: "load" });
  await p
    .getByText("See what was refused and why.")
    .waitFor({ timeout: 30_000 });
  await p.getByRole("button", { name: "Play the story" }).click();
  await p.getByRole("button", { name: "Skip ahead" }).click();
  await p.locator(".story-card.paid").first().waitFor();
  expect(await p.locator(".story-card").count()).toBe(9);
  expect(await p.locator(".story-card.pending").count()).toBe(0);
  expect(await p.locator(".story-card.paid").count()).toBe(2);
  expect(
    await p.locator(".story-card.refused .verdict-line").allInnerTexts(),
  ).toEqual([
    "Refused. This invoice number was already paid, or is older than one that was.",
    "Refused. The supplier is not on the owner's approved list.",
    "Refused. The amount is above what the owner allows this supplier per invoice.",
    "Refused. The amount needs the owner to co-sign, which the agent cannot do.",
    "Refused. The owner has frozen the account.",
  ]);
  await p.close();
});

it("shows the story's waiting rows before play and never scrolls sideways on a phone", async () => {
  const url = server.resolvedUrls?.local[0];
  if (url === undefined) throw new Error("preview server has no URL");
  const p = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await p.goto(url, { waitUntil: "load" });
  await p
    .getByRole("button", { name: "Play the story" })
    .waitFor({ timeout: 30_000 });
  expect(await p.locator(".story-card.pending").count()).toBe(9);
  expect(
    await p.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(390);
  await p.close();
});

it("shows one refusal, in the verdict and once in the feed", async () => {
  const p = await freshDemo();
  await signAndSubmit(p, "700");
  const reasons = p.locator(".verdict.no li");
  await reasons.first().waitFor();
  expect(await reasons.allInnerTexts()).toEqual([
    "The amount is above what the owner allows this supplier per invoice.",
  ]);
  await p.getByRole("button", { name: "Agent activity" }).click();
  expect(await p.locator(".feed-item.refused").count()).toBe(4);
  await p.close();
});

it("asks for the owner's co-signature above the co-sign limit", async () => {
  const p = await freshDemo();
  await signAndSubmit(p, "150");
  const reasons = p.locator(".verdict.no li");
  await reasons.first().waitFor();
  expect(await reasons.count()).toBe(1);
  expect(await reasons.first().innerText()).toMatch(/co-sign/i);
  await p.getByLabel(/Also sign as the owner/).check();
  await p.getByRole("button", { name: "Submit as the agent" }).click();
  await p.getByText(/Paid 150 ADA to Northwind Cloud/).waitFor();
  await p.close();
});

it("fits a 390 px screen on every tab", async () => {
  await page.setViewportSize({ width: 390, height: 800 });
  for (const tab of [
    "Account",
    "Suppliers",
    "Payments",
    "Agent activity",
    "Try the agent",
  ]) {
    await page.getByRole("button", { name: tab, exact: true }).click();
    const wide = await page.evaluate(() => {
      const scrolls = (el: Element | null): boolean => {
        for (let p = el; p; p = p.parentElement) {
          if (/auto|scroll|hidden/.test(getComputedStyle(p).overflowX))
            return true;
        }
        return false;
      };
      return [...document.querySelectorAll("main *, header *")]
        .filter(
          (el) =>
            el.getBoundingClientRect().right > window.innerWidth + 1 &&
            !scrolls(el),
        )
        .map((el) => `${el.tagName}.${el.className}`);
    });
    expect(wide, tab).toEqual([]);
    // The tabs wrap onto more rows, so every one is on screen without scrolling.
    const edges = await page.locator(".tabs button").evaluateAll((els) =>
      els.map((el) => {
        const b = el.getBoundingClientRect();
        return [b.left, b.right];
      }),
    );
    for (const [left, right] of edges) {
      expect(left).toBeGreaterThanOrEqual(0);
      expect(right).toBeLessThanOrEqual(390);
    }
  }

  await page.getByRole("button", { name: "Payments", exact: true }).click();
  const receipt = await page
    .getByText(/demo, no receipt/)
    .first()
    .boundingBox();
  expect(receipt?.x).toBeGreaterThanOrEqual(0);
  expect((receipt?.x ?? 0) + (receipt?.width ?? 0)).toBeLessThanOrEqual(390);
});
