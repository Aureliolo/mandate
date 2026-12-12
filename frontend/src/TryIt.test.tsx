import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createFakeBackend } from "./lib/fake";
import { REASON_TEXT } from "./lib/format";
import { STEPS } from "./lib/steps";
import type { StoryCard } from "./lib/story";
import { TryIt } from "./TryIt";
import { Root } from "./Root";

vi.mock("@meshsdk/react", () => ({
  useWallet: () => ({ wallet: {}, connected: false }),
  CardanoWallet: () => null,
  MeshProvider: ({ children }: { children: unknown }) => children,
}));

const root = () => {
  const backend = createFakeBackend();
  return (
    <Root
      load={() => Promise.resolve(backend)}
      keyed={false}
      snapshotUrl="/live-snapshot.json"
    />
  );
};

const storyCards = () =>
  screen
    .getAllByRole("listitem")
    .filter((li) => li.classList.contains("story-card"));

beforeEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute("data-theme");
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.resolve({ ok: false })),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("the landing note", () => {
  it("names AgentSpend's own check, not a bare library", async () => {
    render(root());
    const note = await screen.findByText(/not the compiled validators/);
    expect(note).toHaveTextContent("AgentSpend's own off-chain check");
    expect(note).not.toHaveTextContent(/library/i);
  });
});

describe("pressing play twice", () => {
  it("starts one run and shows no failure", async () => {
    const user = userEvent.setup();
    let finish: (cards: StoryCard[]) => void = () => undefined;
    const play = vi.fn(
      () =>
        new Promise<StoryCard[]>((resolve) => {
          finish = resolve;
        }),
    );
    render(<TryIt play={play} onOpenDashboard={() => undefined} />);
    const press = screen.getByRole("button", { name: "Play the story" });
    await user.click(press);
    await user.click(press);
    expect(play).toHaveBeenCalledTimes(1);
    await act(async () => {
      finish([]);
      await Promise.resolve();
    });
    expect(screen.queryByText(/could not run/)).toBeNull();
  });
});

describe("the first screen of demo mode", () => {
  it("shows every step as waiting before play, then the story with details hidden", async () => {
    const user = userEvent.setup();
    render(root());
    expect(screen.getByText("Press play.")).toBeInTheDocument();
    expect(storyCards()).toHaveLength(STEPS.length);
    expect(storyCards().every((c) => c.classList.contains("pending"))).toBe(
      true,
    );

    await user.click(screen.getByRole("button", { name: "Play the story" }));
    await screen.findByText(/^Paid: /);
    await user.click(screen.getByRole("button", { name: "Skip ahead" }));

    expect(storyCards().map((c) => c.className.replace(" latest", ""))).toEqual(
      [
        "story-card paid",
        "story-card refused",
        "story-card refused",
        "story-card refused",
        "story-card refused",
        "story-card paid",
        "story-card note",
        "story-card refused",
        "story-card note",
      ],
    );
    expect(
      screen.getByText(`Refused. ${REASON_TEXT["unknown-supplier"]}`),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Skip ahead" })).toBeNull();
    for (const d of document.querySelectorAll("details"))
      expect(d).not.toHaveAttribute("open");
    const names = screen
      .getAllByText(/^Details/, { selector: "summary" })
      .map((s) => s.textContent);
    expect(new Set(names).size).toBe(names.length);
  });

  it("shows a loading label on Play while the story loads", async () => {
    const user = userEvent.setup();
    const play = vi.fn(() => new Promise<never>(() => undefined));
    render(<TryIt play={play} onOpenDashboard={() => undefined} />);
    await user.click(screen.getByRole("button", { name: "Play the story" }));
    expect(
      screen.getByRole("button", { name: "Loading the story…" }),
    ).toHaveAttribute("aria-disabled", "true");
  });

  it("moves focus to the newest card only on Skip ahead", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(root());
    const play = screen.getByRole("button", { name: "Play the story" });
    await user.click(play);
    await screen.findByText(/^Paid: /);
    await act(() => vi.advanceTimersByTimeAsync(8_000));
    const revealed = storyCards().filter(
      (c) => !c.classList.contains("pending"),
    );
    expect(revealed.length).toBeGreaterThan(1);
    expect(play).toHaveFocus();

    await user.click(screen.getByRole("button", { name: "Skip ahead" }));
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(storyCards().at(-1)).toHaveFocus();
  });

  it("follows the theme button and labels it for screen readers", async () => {
    const user = userEvent.setup();
    render(root());
    await user.click(screen.getByRole("button", { name: "Dark theme" }));
    expect(document.documentElement.dataset.theme).toBe("dark");
    await user.click(screen.getByRole("button", { name: "Light theme" }));
    expect(document.documentElement.dataset.theme).toBe("light");
  });

  it("goes back to the story from the dashboard", async () => {
    const user = userEvent.setup();
    render(root());
    await user.click(
      screen.getByRole("button", { name: "Open the full dashboard" }),
    );
    await user.click(
      await screen.findByRole("button", { name: "Watch the story" }),
    );
    expect(
      await screen.findByRole("button", { name: "Play the story" }),
    ).toBeInTheDocument();
  });

  it("opens the dashboard in one click on the same history the story made", async () => {
    const user = userEvent.setup();
    render(root());
    await user.click(screen.getByRole("button", { name: "Play the story" }));
    await screen.findByText(/^Paid: /);
    await user.click(screen.getByRole("button", { name: "Skip ahead" }));
    await user.click(
      screen.getByRole("button", { name: "Open the full dashboard" }),
    );
    expect(await screen.findAllByText("Demo mode")).not.toHaveLength(0);
    expect(
      await screen.findByRole("heading", { name: "Recent activity" }),
    ).toBeInTheDocument();
    expect((await screen.findAllByText("Refused")).length).toBeGreaterThan(0);
  });
});
