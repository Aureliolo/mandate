import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { AgentSpend } from "agentspend-off-chain";
import { App } from "./App";
import { createFakeBackend } from "./lib/fake";
import type { Account, Backend } from "./lib/backend";
import { createLiveBackend, keyRefused, providerEndpoint } from "./lib/live";
import {
  createSnapshotBackend,
  fetchSnapshot,
  parseSnapshot,
} from "./lib/snapshot";
import { snapshotFixture } from "./lib/snapshot-fixture";

vi.mock("@meshsdk/react", () => ({
  useWallet: () => ({ wallet: {}, connected: false }),
  CardanoWallet: () => <span>wallet connect</span>,
  MeshProvider: ({ children }: { children: unknown }) => children,
}));

beforeEach(() => {
  localStorage.clear();
});

describe("provider keys", () => {
  it("prefers a Blockfrost project id and builds a Demeter URL otherwise", () => {
    expect(providerEndpoint({ blockfrost: " abc ", demeter: "xyz" })).toBe(
      "abc",
    );
    expect(providerEndpoint({ blockfrost: "", demeter: "xyz" })).toBe(
      "https://xyz.cardano-preprod.blockfrost-m1.demeter.run/api/v0",
    );
    expect(providerEndpoint({ demeter: " " })).toBeUndefined();
  });
});

describe("live mode without a wallet", () => {
  it("shows the committed preprod account read-only", async () => {
    const stub = createFakeBackend();
    const load = vi.spyOn(AgentSpend, "load").mockImplementation(() => {
      if (!stub.seed) throw new Error("no stub account");
      return stub.load(stub.seed) as unknown as AgentSpend;
    });
    const backend = createLiveBackend({ demeter: "key" });
    render(<App backend={backend} />);

    expect(await screen.findByText("5,000 ADA")).toBeInTheDocument();
    expect(screen.getByText("Preprod")).toBeInTheDocument();
    expect(load.mock.calls[0]?.[0].network).toBe("preprod");
    expect(
      screen.getByRole("button", { name: "Freeze account" }),
    ).toBeDisabled();
    load.mockRestore();
  });
});

function liveStub(overrides: Partial<Backend> = {}) {
  const stub = createFakeBackend();
  const seed = stub.seed;
  if (!seed) throw new Error("no stub account");
  const loaded: string[] = [];
  const backend: Backend = {
    ...stub,
    mode: "live",
    load: (ref) => {
      loaded.push(ref.walletTokenName);
      return stub.load(seed);
    },
    ...overrides,
  };
  return { backend, seed, loaded };
}

describe("a refused key", () => {
  it("is named instead of an account that is not found", async () => {
    const { backend } = liveStub({
      load: () =>
        ({
          state: () =>
            Promise.reject(new Error("The wallet is not at addr_test1")),
          history: () => Promise.resolve([]),
        }) as unknown as Account,
      keyRefused: () => Promise.resolve(true),
    });
    render(<App backend={backend} />);
    expect(await screen.findByText(/key was refused/)).toHaveTextContent(
      "The Blockfrost or Demeter key was refused. Check VITE_BLOCKFROST_KEY or VITE_DEMETER_API_KEY.",
    );
    expect(screen.queryByText(/not at addr/)).toBeNull();
    expect(screen.queryByText(/Reading the account/)).toBeNull();
    expect(
      screen.getByRole("button", { name: "Switch account" }),
    ).toBeInTheDocument();
  });

  it("keeps the read error when the key is fine, and stops saying it is reading", async () => {
    const { backend } = liveStub({
      load: () =>
        ({
          state: () =>
            Promise.reject(new Error("The wallet is not at addr_test1")),
          history: () => Promise.resolve([]),
        }) as unknown as Account,
      keyRefused: () => Promise.resolve(false),
    });
    render(<App backend={backend} />);
    expect(await screen.findByText(/not at addr_test1/)).toBeInTheDocument();
    expect(screen.queryByText(/Reading the account/)).toBeNull();
  });

  it("is detected from a 401 or 403 and from nothing else", async () => {
    const answer = (status: number) =>
      vi.stubGlobal("fetch", () => Promise.resolve({ status }));
    answer(401);
    expect(await keyRefused({ demeter: "k" })).toBe(true);
    answer(403);
    expect(await keyRefused({ blockfrost: "id" })).toBe(true);
    answer(500);
    expect(await keyRefused({ demeter: "k" })).toBe(false);
    vi.stubGlobal("fetch", () => Promise.reject(new Error("offline")));
    expect(await keyRefused({ demeter: "k" })).toBe(false);
    expect(await keyRefused({})).toBe(false);
    vi.unstubAllGlobals();
  });
});

describe("a saved account in live mode", () => {
  it("wins over the committed one, and going back clears it", async () => {
    const user = userEvent.setup();
    const { backend, seed, loaded } = liveStub();
    const mine = { ...seed, walletTokenName: "ab".repeat(16) };
    localStorage.setItem("agentspend.ref.live", JSON.stringify(mine));
    render(<App backend={backend} />);
    await screen.findByText("5,000 ADA");
    expect(loaded[0]).toBe(mine.walletTokenName);

    await user.click(screen.getByRole("button", { name: "Switch account" }));
    await user.click(
      screen.getByRole("button", { name: "Go back to the preprod account" }),
    );
    await screen.findByText("5,000 ADA");
    expect(loaded.at(-1)).toBe(seed.walletTokenName);
    expect(localStorage.getItem("agentspend.ref.live")).toBeNull();
  });

  it("says why owner buttons are off without a wallet", async () => {
    const { backend } = liveStub();
    render(<App backend={backend} />);
    await screen.findByText("5,000 ADA");
    expect(
      screen.getByRole("button", { name: "Freeze account" }),
    ).toHaveAttribute("title", "Connect the owner wallet to act");
  });
});

describe("the snapshot read-only view", () => {
  it("restores bigints and shows the account with receipts linked and nothing signable", async () => {
    const user = userEvent.setup();
    const snapshot = parseSnapshot(await snapshotFixture());
    expect(typeof snapshot.state.periodCap.spentThisPeriod).toBe("bigint");
    render(<App backend={createSnapshotBackend(snapshot)} />);

    expect(await screen.findByText("Preprod, read-only")).toBeInTheDocument();
    expect(
      screen.getByText(/Snapshot of the real preprod account, read at/),
    ).toBeInTheDocument();
    expect(screen.queryByText("wallet connect")).toBeNull();
    expect(
      screen.queryByRole("link", { name: "Download account file" }),
    ).toBeNull();
    await screen.findByText("Active");
    for (const control of [
      "Freeze account",
      "Fund account",
      "Supplier tool",
      "Save changes",
    ])
      expect(screen.queryByRole("button", { name: control })).toBeNull();
    expect(screen.queryByLabelText(/^Amount/)).toBeNull();
    expect(screen.getByText("2026-12-11 18:05 UTC").tagName).toBe("STRONG");

    await user.click(screen.getByRole("button", { name: "Payments" }));
    const links = await screen.findAllByRole("link", {
      name: /opens the explorer/,
    });
    expect(links).toHaveLength(snapshot.payments.length);
    expect(links.map((l) => l.getAttribute("href")).sort()).toEqual(
      snapshot.payments
        .map((p) => `https://preprod.cardanoscan.io/transaction/${p.txHash}`)
        .sort(),
    );
  });

  it("lists each recorded refusal with its rule and a link to the failed transaction", async () => {
    const user = userEvent.setup();
    const snapshot = parseSnapshot(await snapshotFixture());
    expect(snapshot.attempts).toHaveLength(1);
    render(<App backend={createSnapshotBackend(snapshot)} />);
    await screen.findByText("Active");
    await user.click(screen.getByRole("button", { name: "Agent activity" }));
    expect(
      await screen.findByText(/signature does not match the invoice/),
    ).toBeInTheDocument();
    expect(screen.getByText("Refused")).toBeInTheDocument();
    expect(screen.getByText(/The chain records no reason/)).toBeInTheDocument();
    const links = screen.getAllByRole("link", { name: /opens the explorer/ });
    expect(links.map((l) => l.getAttribute("href"))).toContain(
      `https://preprod.cardanoscan.io/transaction/${"ab".repeat(32)}`,
    );
  });

  it("links every paid row in Agent activity to its transaction too", async () => {
    const user = userEvent.setup();
    const snapshot = parseSnapshot(await snapshotFixture());
    render(<App backend={createSnapshotBackend(snapshot)} />);
    await screen.findByText("Active");
    await user.click(screen.getByRole("button", { name: "Agent activity" }));
    const links = await screen.findAllByRole("link", {
      name: /opens the explorer/,
    });
    const hrefs = links.map((l) => l.getAttribute("href"));
    for (const p of snapshot.payments)
      expect(hrefs).toContain(
        `https://preprod.cardanoscan.io/transaction/${p.txHash}`,
      );
    expect(links).toHaveLength(
      snapshot.payments.length + (snapshot.attempts?.length ?? 0),
    );
  });

  it("reads an older snapshot without attempts as having none", async () => {
    const user = userEvent.setup();
    const text = JSON.parse(await snapshotFixture()) as Record<string, unknown>;
    delete text.attempts;
    const snapshot = parseSnapshot(JSON.stringify(text));
    expect(snapshot.attempts).toBeUndefined();
    render(<App backend={createSnapshotBackend(snapshot)} />);
    await screen.findByText("Active");
    await user.click(screen.getByRole("button", { name: "Agent activity" }));
    expect(screen.queryByText("Refused")).toBeNull();
    expect(screen.getAllByText("Paid").length).toBeGreaterThan(0);
  });

  it("lists the suppliers by name with their limits and no editing fields", async () => {
    const user = userEvent.setup();
    render(
      <App
        backend={createSnapshotBackend(parseSnapshot(await snapshotFixture()))}
      />,
    );
    await screen.findByText("Active");
    await user.click(screen.getByRole("button", { name: "Suppliers" }));
    expect(
      await screen.findByRole("heading", { name: "Northwind Cloud" }),
    ).toBeInTheDocument();
    expect(screen.getAllByText("600 ADA").length).toBeGreaterThan(0);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(
      screen.queryByRole("button", { name: /^(add|remove) /i }),
    ).toBeNull();
  });

  it("is offered from the demo and leads back to it", async () => {
    const user = userEvent.setup();
    const demo = createFakeBackend();
    const live = createSnapshotBackend(parseSnapshot(await snapshotFixture()));
    function Host() {
      const [b, setB] = useState<Backend>(demo);
      return (
        <App
          backend={b}
          onViewLive={() => {
            setB(live);
          }}
          onViewDemo={() => {
            setB(demo);
          }}
        />
      );
    }
    render(<Host />);
    await user.click(
      await screen.findByRole("button", {
        name: "View the real preprod account (read-only snapshot)",
      }),
    );
    await user.click(
      await screen.findByRole("button", { name: "Back to the demo" }),
    );
    expect(await screen.findAllByText("Demo mode")).not.toHaveLength(0);
    expect(localStorage.getItem("agentspend.ref.live")).toBeNull();
  });

  it("shows the account when switched to from the demo", async () => {
    const user = userEvent.setup();
    const demo = createFakeBackend();
    const snapshot = parseSnapshot(await snapshotFixture());
    // Only the snapshot holds this token and balance, so the demo's session cannot fake them.
    snapshot.state.ref.walletTokenName = "cd".repeat(16);
    snapshot.state.balance = [{ unit: "lovelace", quantity: 12_345_000_000n }];
    const live = createSnapshotBackend(snapshot);
    function Host() {
      const [b, setB] = useState<Backend>(demo);
      return (
        <App
          backend={b}
          onViewLive={() => {
            setB(live);
          }}
        />
      );
    }
    render(<Host />);
    await screen.findByText("5,000 ADA");
    await user.click(
      await screen.findByRole("button", {
        name: "View the real preprod account (read-only snapshot)",
      }),
    );
    expect(await screen.findByText("12,345 ADA")).toBeInTheDocument();
    expect(screen.queryByText("5,000 ADA")).toBeNull();
    expect(screen.queryByRole("button", { name: "Freeze account" })).toBeNull();
    expect(screen.queryByText("Switch account")).toBeNull();
  });

  it("keeps its own store key apart from an account adopted in live mode", async () => {
    const snapshot = parseSnapshot(await snapshotFixture());
    const adopted = { ...snapshot.state.ref, walletTokenName: "ab".repeat(16) };
    localStorage.setItem("agentspend.ref.live", JSON.stringify(adopted));
    render(<App backend={createSnapshotBackend(snapshot)} />);
    expect(await screen.findByText("5,000 ADA")).toBeInTheDocument();
    expect(localStorage.getItem("agentspend.ref.live")).toBe(
      JSON.stringify(adopted),
    );
  });

  it("shows an ended period as over, with nothing spent", async () => {
    const snapshot = parseSnapshot(await snapshotFixture());
    snapshot.state.periodCap.periodEnd = Date.now() - 3_600_000;
    snapshot.state.periodCap.spentThisPeriod = 55_000_000n;
    render(<App backend={createSnapshotBackend(snapshot)} />);
    expect(
      await screen.findByText(/The period read at build time ended/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/^Resets/)).toBeNull();
    expect(
      screen.getByRole("meter", { name: "Spent this period" }),
    ).toHaveAttribute("aria-valuenow", "0");
  });

  it("words a frozen account and the activity feed for a visitor", async () => {
    const user = userEvent.setup();
    const snapshot = parseSnapshot(await snapshotFixture());
    snapshot.state.frozen = true;
    render(<App backend={createSnapshotBackend(snapshot)} />);
    expect(
      await screen.findByText(
        "The chain refuses every payment while the account is frozen.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/until you unfreeze/)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Agent activity" }));
    expect(screen.queryByText(/Updates every few seconds/)).toBeNull();
  });

  it("offers no snapshot when the build made none", async () => {
    vi.stubGlobal("fetch", () => Promise.resolve({ ok: false }));
    expect(await fetchSnapshot("/live-snapshot.json")).toBeUndefined();
    vi.stubGlobal("fetch", () =>
      Promise.resolve({
        ok: true,
        text: () => Promise.resolve("<!doctype html>"),
      }),
    );
    expect(await fetchSnapshot("/live-snapshot.json")).toBeUndefined();
    vi.unstubAllGlobals();
  });
});
