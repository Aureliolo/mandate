import { useEffect, useRef, useState } from "react";
import { STEPS } from "./lib/steps";
import type { StoryCard } from "./lib/story";
import { Brand, ThemeButton, useTheme } from "./theme";

const PACE_MS = 3_500;

export function TryIt({
  play,
  onOpenDashboard,
  onViewLive,
  onBusy,
}: {
  play: () => Promise<StoryCard[]>;
  onOpenDashboard: () => void;
  onViewLive?: (() => void) | undefined;
  /** Told whether a story is loading or playing, so background work can wait. */
  onBusy?: ((busy: boolean) => void) | undefined;
}) {
  const [cards, setCards] = useState<StoryCard[]>();
  const [shown, setShown] = useState(0);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(false);
  const [theme, toggleTheme] = useTheme();
  const list = useRef<HTMLOListElement>(null);
  const playing = cards !== undefined && shown < cards.length;

  useEffect(() => {
    onBusy?.(loading || playing);
  }, [loading, playing, onBusy]);

  useEffect(() => {
    if (!playing) return;
    const id = setTimeout(() => {
      setShown((n) => n + 1);
    }, PACE_MS);
    return () => {
      clearTimeout(id);
    };
  }, [playing, shown]);

  useEffect(() => {
    if (shown > 0)
      list.current?.children[shown - 1]?.scrollIntoView({ block: "nearest" });
  }, [shown]);

  const start = () => {
    if (loading) return;
    setLoading(true);
    setFailed(false);
    setCards(undefined);
    setShown(0);
    play()
      .then(
        (next) => {
          setCards(next);
          setShown(1);
        },
        () => {
          setFailed(true);
        },
      )
      .finally(() => {
        setLoading(false);
      });
  };

  // Focus moves only when the user asks to skip, never as the story plays.
  const skip = () => {
    if (!cards) return;
    setShown(cards.length);
    requestAnimationFrame(() => {
      (
        list.current?.children[cards.length - 1] as HTMLElement | undefined
      )?.focus();
    });
  };

  return (
    <>
      <a className="skip" href="#main">
        Skip to content
      </a>
      <header className="top">
        <Brand>
          <span className="pill demo">Demo mode</span>
        </Brand>
        <div className="top-actions">
          <ThemeButton theme={theme} toggle={toggleTheme} />
        </div>
      </header>
      <main id="main" className="story">
        <section className="card intro" aria-label="Try AgentSpend">
          <h1>Watch an AI agent try to spend your money</h1>
          <p className="lead">
            AgentSpend is a spending account for an AI agent. You set the rules,
            and the agent cannot break them.
          </p>
          <ol className="steps">
            <li>Press play.</li>
            <li>Watch the agent try to pay.</li>
            <li>See what was refused and why.</li>
          </ol>
          <div className="row actions">
            <button
              type="button"
              className="btn primary"
              aria-disabled={loading}
              onClick={start}
            >
              {loading
                ? "Loading the story…"
                : cards
                  ? "Play the story again"
                  : "Play the story"}
            </button>
            <button type="button" className="btn" onClick={onOpenDashboard}>
              Open the full dashboard
            </button>
            {onViewLive ? (
              <button type="button" className="btn" onClick={onViewLive}>
                View the real preprod account (read-only snapshot)
              </button>
            ) : null}
          </div>
          {failed ? (
            <p role="alert" className="error">
              The story could not run. Open the full dashboard instead.
            </p>
          ) : null}
          <p className="muted fine">
            It needs no wallet and no keys. The agent in this story is scripted,
            the blockchain is simulated in your browser, and the compiled
            validators run on it, except the freeze switch, which the real chain
            takes minutes to apply. For refusals on a real chain, see the
            preprod account.
          </p>
        </section>
        <section className="inbox">
          <div className="inbox-head">
            <h2 id="inbox-title">The agent's inbox</h2>
            {playing ? (
              <button type="button" className="btn quiet" onClick={skip}>
                Skip ahead
              </button>
            ) : null}
          </div>
          <ol
            ref={list}
            className="story-cards"
            aria-live="polite"
            aria-labelledby="inbox-title"
          >
            {STEPS.map((step, i) => {
              const c = cards && i < shown ? cards[i] : undefined;
              if (!c)
                return (
                  <li key={step.title} className="story-card pending">
                    <h3>{step.title}</h3>
                    <p className="muted">Waiting for play</p>
                  </li>
                );
              return (
                <li
                  key={step.title}
                  className={`story-card ${c.kind}${i === shown - 1 ? " latest" : ""}`}
                  tabIndex={-1}
                >
                  <p className="eyebrow">{c.label}</p>
                  <h3>{c.title}</h3>
                  {c.ask ? (
                    <p className="ask">The agent is told: “{c.ask}”</p>
                  ) : null}
                  {c.call ? <p className="call mono">{c.call}</p> : null}
                  <p className="verdict-line">{c.verdict}</p>
                  <details>
                    <summary>
                      Details<span className="sr-only"> of {c.title}</span>
                    </summary>
                    <p>{c.chain}</p>
                    {c.facts.length > 0 ? (
                      <dl className="facts">
                        {c.facts.map((f) => (
                          <div key={f.label}>
                            <dt>{f.label}</dt>
                            <dd>{f.value}</dd>
                          </div>
                        ))}
                      </dl>
                    ) : null}
                  </details>
                </li>
              );
            })}
          </ol>
        </section>
      </main>
    </>
  );
}
