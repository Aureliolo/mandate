import { spawn } from "node:child_process";
import { readdir } from "node:fs/promises";

import { describe, expect, it } from "vitest";

import { cliEnv, expectOneLineError, main, runFailing, tsx, useTmp } from "./cli-helpers.js";

// Every setting the CLI reads is pinned, so an agent/.env on this machine cannot change the outcome.
const BASE_ENV = {
  AGENT_MCP_TOKEN: "",
  AGENT_MNEMONIC: "",
  AGENT_MODEL: "",
  AGENTSPEND_ACCOUNT: "",
  CARDANO_NETWORK: "",
  INDEXER_URL: "http://127.0.0.1:9",
};

const tmp = useTmp("agentspend-cli-test-");

const env = (extra: Record<string, string>) => cliEnv(BASE_ENV, tmp(), extra);

describe("a config error is one plain line, chosen by its type and true for the mode", () => {
  const cases: { name: string; args: string[]; env: Record<string, string>; says: string; simAdvice: boolean }[] = [
    { name: "bad network", args: ["serve"], env: { CARDANO_NETWORK: "preveiw" }, says: "CARDANO_NETWORK", simAdvice: true },
    { name: "bad model", args: ["demo", "--sim"], env: { AGENT_MODEL: "foo:bar" }, says: "AGENT_MODEL", simAdvice: false },
    {
      name: "missing account file",
      args: ["serve"],
      env: { AGENTSPEND_ACCOUNT: "missing-account.json" },
      says: "missing-account.json",
      simAdvice: true,
    },
    { name: "unreadable account file", args: ["serve"], env: { AGENTSPEND_ACCOUNT: "README.md" }, says: "not valid JSON", simAdvice: false },
    { name: "HTTP token on the real chain", args: ["serve", "--http"], env: {}, says: "AGENT_MCP_TOKEN", simAdvice: false },
    { name: "HTTP token in the simulation", args: ["serve", "--sim", "--http"], env: {}, says: "AGENT_MCP_TOKEN", simAdvice: false },
  ];
  it.each(cases)("$name", async (c) => {
    const failed = await runFailing(c.args, env(c.env));
    expectOneLineError(failed, c.says);
    expect(failed?.stderr.includes("--sim")).toBe(c.simAdvice);
  }, 60_000);
});

it("a fault that is not a config error is one line with the request URL and attempts, and the stack under DEBUG", async () => {
  const bad = { AGENT_MODEL: "openai:foo", AGENT_BASE_URL: "http://127.0.0.1:9", AGENT_MNEMONIC: "" };
  const failed = await runFailing(["demo", "--sim"], env(bad));
  expectOneLineError(failed, "http://127.0.0.1:9");
  expect(failed?.stderr).toContain("attempts");
  const debug = await runFailing(["demo", "--sim"], env({ ...bad, DEBUG: "1" }));
  expect(debug?.code).toBe(1);
  expect(debug?.stderr).toContain("    at ");
}, 120_000);

it("an unknown command prints the usage and exits 1", async () => {
  const failed = await runFailing(["bogus"], env({}));
  expect(failed?.code).toBe(1);
  expect((failed?.stdout ?? "") + (failed?.stderr ?? "")).toContain("usage:");
}, 60_000);

it("the stdio server writes only JSON-RPC to stdout, ignores a bad network in the simulation, and removes its temp inbox", async () => {
  const child = spawn(process.execPath, [tsx, main, "serve", "--sim"], { env: env({ CARDANO_NETWORK: "preveiw" }) });
  let stdout = "";
  child.stdout.on("data", (chunk: Buffer) => void (stdout += chunk.toString()));
  const exited = new Promise<number | null>((done) => child.on("close", done));
  const send = (m: object) => child.stdin.write(`${JSON.stringify(m)}\n`);
  send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "0" } } });
  send({ jsonrpc: "2.0", method: "notifications/initialized" });
  send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  while (!stdout.includes('"id":2')) await new Promise((r) => setTimeout(r, 200));
  child.stdin.end();
  expect(await exited).toBe(0);

  const lines = stdout.split("\n").filter((l) => l !== "");
  expect(lines.length).toBeGreaterThanOrEqual(2);
  for (const line of lines) expect((JSON.parse(line) as { jsonrpc: string }).jsonrpc, line).toBe("2.0");
  expect((await readdir(tmp())).filter((n) => n.startsWith("agentspend-sim-"))).toEqual([]);
}, 180_000);
