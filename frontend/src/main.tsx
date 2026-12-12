import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Root } from "./Root";
import type { Backend } from "./lib/backend";
import "./styles.css";

const keys = {
  blockfrost: import.meta.env.VITE_BLOCKFROST_KEY,
  demeter: import.meta.env.VITE_DEMETER_API_KEY,
};
const keyed = [keys.blockfrost, keys.demeter].some((k) => k?.trim());

// The chain code is large, so it loads after the first screen and is made once.
let backend: Promise<Backend> | undefined;
const load = (): Promise<Backend> =>
  (backend ??= keyed
    ? import("./lib/live").then((m) => m.createLiveBackend(keys))
    : import("./lib/sim").then((m) => m.createSimulatedBackend()));

const root = document.getElementById("root");
if (!root) throw new Error("index.html has no #root");
createRoot(root).render(
  <StrictMode>
    <Root
      load={load}
      keyed={keyed}
      snapshotUrl={`${import.meta.env.BASE_URL}live-snapshot.json`}
      attemptsUrl={import.meta.env.VITE_ATTEMPTS_URL}
    />
  </StrictMode>,
);
