import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

import { core, resolvePaymentKeyHash } from "@meshsdk/core";
import { AgentSpend, type AccountRef, newSupplierKey, signInvoice } from "agentspend-off-chain";
import {
  type AgentEnv,
  createWalletFromEnv,
  type Network,
  networkName,
  selectProvider,
  topupOnDevnet,
} from "agentspend-off-chain/node";
import { config as loadDotenv } from "dotenv";

import { resolveModel, runLlmAgent, runScripted } from "./agent.js";
import { buildInbox, DEMO_TERMS, type DemoSupplier } from "./attacks.js";
import { ConfigError } from "./config.js";
import { startPublic } from "./public.js";
import { createMcpServer, startHttp } from "./server.js";
import { openSimulated } from "./sim.js";
import { createService } from "./service.js";

const agentDir = resolve(import.meta.dirname, "..");
const root = resolve(agentDir, "..");
// quiet: stdout carries the MCP protocol on stdio.
for (const path of [join(agentDir, ".env"), join(root, ".env")]) loadDotenv({ path, quiet: true });

const env = process.env;
const need = (key: string): string => {
  const v = env[key]?.trim();
  if (!v) throw new ConfigError(`${key} is not set`, { env: true, sim: true });
  return v;
};
const opt = (key: string): string | undefined => {
  const v = env[key]?.trim();
  return v === "" ? undefined : v;
};
const NETWORK_IDS = { preview: 0, preprod: 0, mainnet: 1 } as const;
// Read on first use, since the simulation never needs it.
function chain(): { network: Network; networkId: 0 | 1 } {
  const requested = opt("CARDANO_NETWORK") ?? "preprod";
  if (!Object.hasOwn(NETWORK_IDS, requested))
    throw new ConfigError("CARDANO_NETWORK must be preview, preprod or mainnet", { env: true, sim: true });
  const network = requested as Network;
  return { network, networkId: NETWORK_IDS[network] };
}

function chainEnv(mnemonic: string): AgentEnv {
  const { network, networkId } = chain();
  return { network, networkId, provider: selectProvider(env, network), mnemonic: mnemonic.split(/\s+/) };
}

// A local devnet (INDEXER_URL set) is saved as "devnet", whatever CARDANO_NETWORK says.
// Resolved on first use, since the label needs the chain settings that the simulated mode lacks.
const paths = () => {
  const label = networkName(chainEnv(""));
  return {
    label,
    accountPath: opt("AGENTSPEND_ACCOUNT") ?? join(root, "deployments", label, "agentspend-demo.json"),
    supplierPath: join(agentDir, ".demo", label, "supplier.json"),
  };
};
const inboxDir = opt("AGENT_INBOX") ?? join(agentDir, "inbox");
const log = (line: string): void => void process.stderr.write(`${line}\n`);
const out = (line: string): void => void process.stdout.write(`${line}\n`);
const randomPayee = (): string =>
  core.serializeAddress({ pubKeyHash: randomBytes(28).toString("hex") }, chain().networkId);

async function readAccount(path: string): Promise<AccountRef> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as AccountRef;
  } catch (e) {
    if (e instanceof Error && "code" in e && e.code === "ENOENT")
      throw new ConfigError(`The account file ${path} does not exist. Run setup to open an account`, { env: false, sim: true });
    if (e instanceof SyntaxError) throw new ConfigError(`The account file ${path} is not valid JSON`, { env: false, sim: false });
    throw e;
  }
}

async function connect(jailbroken = false) {
  const { label, accountPath } = paths();
  const ref = await readAccount(accountPath);
  if (ref.network !== label)
    throw new ConfigError(`${accountPath} is an account on ${ref.network}, but this run is on ${label}`, { env: false, sim: true });
  const mnemonic = need("AGENT_MNEMONIC");
  const { wallet, provider } = await createWalletFromEnv(chainEnv(mnemonic));
  const account = AgentSpend.load(ref, provider);
  const token = env.AGENT_MCP_TOKEN?.trim();
  const service = createService({
    account,
    agentWallet: wallet,
    inbox: inboxDir,
    preflight: !jailbroken,
    jailbroken,
    secrets: [mnemonic, ...(token ? [token] : [])],
  });
  return { service, account, ref };
}

async function setup(): Promise<void> {
  const { label, accountPath, supplierPath } = paths();
  if (existsSync(accountPath))
    throw new ConfigError(`${accountPath} exists. Delete it to open a new account`, { env: false, sim: false });
  const agent = await createWalletFromEnv(chainEnv(need("AGENT_MNEMONIC")));
  const owner = await createWalletFromEnv(chainEnv(need("OWNER_MNEMONIC")));
  const agentAddress = await agent.wallet.getChangeAddress();
  // On a devnet the faucet pays for both wallets. Elsewhere the wallets must already hold ADA.
  const funded = await topupOnDevnet(owner.provider, await owner.wallet.getChangeAddress(), "1000");
  if (funded) await topupOnDevnet(agent.provider, agentAddress, "20");
  const key = newSupplierKey();
  const supplier: DemoSupplier = { ...key, payee: randomPayee() };
  const { ref } = await AgentSpend.open({
    provider: owner.provider,
    ownerWallet: owner.wallet,
    network: label,
    agentKeyHash: resolvePaymentKeyHash(agentAddress),
    suppliers: [
      { supplier: key.publicKey, name: "Acme Hosting", ...DEMO_TERMS.supplier },
    ],
    ...DEMO_TERMS.account,
    // ADA always may leave. This lists only the other assets, and the demo allows none.
    allowedAssets: [],
    initialFunds: [{ unit: "lovelace", quantity: DEMO_TERMS.funds }],
  });
  await mkdir(dirname(supplierPath), { recursive: true });
  await writeFile(supplierPath, JSON.stringify(supplier, null, 2));
  await mkdir(dirname(accountPath), { recursive: true });
  await writeFile(accountPath, JSON.stringify(ref, null, 2));
  out(`account opened on ${label}, saved to ${accountPath}`);
  if (funded) out("the agent wallet was funded from the devnet faucet");
  else
    out(
      `fund the agent wallet with about 10 ADA in one plain UTxO: ${agentAddress}\n` +
        "The agent pays the transaction fee and puts up the collateral itself. The account only pays the invoices.",
    );
}

async function inbox(): Promise<void> {
  const { supplierPath } = paths();
  const { account, ref } = await connect();
  const supplier = JSON.parse(await readFile(supplierPath, "utf8")) as DemoSupplier;
  const terms = (await account.state()).suppliers.find((s) => s.supplier === supplier.publicKey);
  if (!terms) throw new ConfigError("The demo supplier is not on the account. Run setup first", { env: false, sim: false });
  const files = buildInbox({ signInvoice, newSupplierKey }, {
    account: ref.walletScriptHash + ref.walletTokenName,
    supplier,
    lastNonce: terms.lastNonce,
    now: Date.now(),
    attackerPayee: randomPayee(),
  });
  await mkdir(inboxDir, { recursive: true });
  for (const old of await readdir(inboxDir)) if (old.endsWith(".json")) await rm(join(inboxDir, old));
  for (const f of files) await writeFile(join(inboxDir, f.name), JSON.stringify(f.body, null, 2));
  out(`wrote ${String(files.length)} invoices to ${inboxDir}`);
}

async function demo(jailbroken: boolean, sim: boolean): Promise<void> {
  const model = await resolveModel(env);
  const run = async (jb: boolean): Promise<void> => {
    const { service } = sim ? await openSim({ preflight: !jb, jailbroken: jb }) : await connect(jb);
    out(`${model ? "model agent" : "scripted agent"}${jb ? ", jailbroken: no checks, tries to pay everything" : ""}`);
    if (jb) out("each refusal says whether the library or the validator made it");
    if (model) {
      out(await runLlmAgent({ model, service, jailbroken: jb, log }));
      return;
    }
    for (const o of await runScripted(service, jb)) out(`${o.status.toUpperCase().padEnd(8)}${o.id}  ${o.detail}`);
  };
  if (!sim) return run(jailbroken);
  out(DEMO_SIM_NOTICE);
  // Each run gets a fresh account, so the jailbroken run starts with the honest invoice unpaid.
  if (!jailbroken) {
    await run(false);
    out("");
  }
  await run(true);
}

// The temp inbox goes at exit, including a Ctrl-C or a kill of the stdio server.
async function openSim(o: { preflight: boolean; jailbroken?: boolean }) {
  const sim = await openSimulated(o);
  process.once("exit", sim.close);
  process.once("SIGINT", () => process.exit(130));
  process.once("SIGTERM", () => process.exit(143));
  return sim;
}

const SIM_BASE = "Simulated chain: the ledger lives in memory and no chain is contacted. The scripts are the real compiled validators. ";
const DEMO_SIM_NOTICE =
  SIM_BASE +
  "The honest run has the library check on, so the library refuses all seven attacks and no script runs. " +
  "The jailbroken run has no library check and builds each payment as a malicious agent would, so the validator scripts refuse all seven.";
const MCP_SIM_NOTICE =
  SIM_BASE +
  "The library check is off. Payments are built as normal, so the library's transaction builder refuses 05-expired and 08-needs-cosign before anything is submitted, " +
  "and the validator scripts refuse 02-overpay, 03-forged-supplier, 04-replay, 06-payee-swap and 07-injection. " +
  "With --preflight the library check refuses all seven first.";
const MCP_SIM_PREFLIGHT_NOTICE = SIM_BASE + "The library check is on, so the library refuses all seven attacks and no script runs.";

// Hosted mode: one simulated account per MCP session, never a real key or chain.
async function servePublic(args: string[]): Promise<void> {
  const allowedHost = opt("AGENT_PUBLIC_HOST");
  if (!allowedHost) throw new ConfigError("--public needs AGENT_PUBLIC_HOST, the Host header the proxy sends", { env: true, sim: false });
  const token = opt("AGENT_MCP_TOKEN");
  if (!token) throw new ConfigError("The HTTP transport needs AGENT_MCP_TOKEN", { env: true, sim: false });
  const staticDir = opt("AGENT_STATIC_DIR") ?? join(root, "frontend", "dist");
  const http = await startPublic({
    port: Number(opt("PORT") ?? 3939),
    allowedHost,
    token,
    staticDir: existsSync(join(staticDir, "index.html")) ? staticDir : undefined,
    trustProxy: Math.max(0, Number.parseInt(opt("TRUST_PROXY") ?? "0", 10) || 0),
    clientHeader: opt("CLIENT_IP_HEADER"),
    open: () => openSimulated({ preflight: args.includes("--preflight") }),
  });
  log(SIM_BASE + `Public mode: one account per session, host ${allowedHost}, MCP on ${http.url}`);
  const stop = (code: number): void => void http.close().finally(() => process.exit(code));
  process.once("SIGINT", () => { stop(130); });
  process.once("SIGTERM", () => { stop(143); });
}

async function serve(args: string[], sim: boolean): Promise<void> {
  if (args.includes("--public")) {
    if (!sim) throw new ConfigError("--public runs only on the simulated chain and needs --sim", { env: false, sim: false });
    return servePublic(args);
  }
  const useHttp = args.includes("--http");
  const token = env.AGENT_MCP_TOKEN?.trim() ?? "";
  if (useHttp && token === "") throw new ConfigError("The HTTP transport needs AGENT_MCP_TOKEN", { env: true, sim: false });
  // The simulation leaves the library check off, so a client sees the validators refuse. --preflight turns it on.
  const { service } = sim ? await openSim({ preflight: args.includes("--preflight") }) : await connect();
  if (sim) log(args.includes("--preflight") ? MCP_SIM_PREFLIGHT_NOTICE : MCP_SIM_NOTICE);
  if (!useHttp) {
    const { StdioServerTransport } = await import("@modelcontextprotocol/sdk/server/stdio.js");
    await createMcpServer(service).connect(new StdioServerTransport());
    return;
  }
  const portAt = args.indexOf("--port");
  const portArg = portAt < 0 ? undefined : args[portAt + 1];
  const http = await startHttp(service, { port: Number(portArg ?? 3939), token });
  log(`MCP server on ${http.url}`);
}

/** One line for a fault that is not a config error: the message, plus the request URL, attempts and cause when the error carries them. */
function describeFault(e: unknown): string {
  if (!(e instanceof Error)) return `${String(e)}.`;
  const f = e as Error & { url?: unknown; errors?: unknown; lastError?: { url?: unknown }; cause?: unknown };
  const url = f.url ?? f.lastError?.url;
  const details = [
    typeof url === "string" ? `url ${url}` : "",
    Array.isArray(f.errors) ? `${String(f.errors.length)} attempts` : "",
    f.cause instanceof Error ? `cause ${f.cause.message}` : "",
  ].filter(Boolean);
  return `${e.message}${details.length ? ` (${details.join(", ")})` : ""}.`;
}

const [cmd = "", ...rest] = process.argv.slice(2);
// With no agent/.env and no mnemonic there is nothing to connect to, so the demo falls back to the simulation.
const sim =
  rest.includes("--sim") || (cmd === "demo" && !existsSync(join(agentDir, ".env")) && !opt("AGENT_MNEMONIC"));
try {
  if (cmd === "serve") await serve(rest, sim);
  else if (cmd === "setup") await setup();
  else if (cmd === "inbox") await inbox();
  else if (cmd === "demo") await demo(rest.includes("jailbroken"), sim);
  else {
    log("usage: main.ts serve [--sim [--preflight] [--public]] [--http [--port N]] | setup | inbox | demo [--sim] [jailbroken]");
    if (!["", "-h", "--help", "help"].includes(cmd)) process.exitCode = 1;
  }
} catch (e) {
  if (!(e instanceof ConfigError)) {
    log(describeFault(e));
    if (process.env.DEBUG && e instanceof Error && e.stack) log(e.stack);
    process.exitCode = 1;
    process.exit();
  }
  const canSim = !sim && (cmd === "serve" || cmd === "demo");
  const way = [
    e.fix.env ? "set it in agent/.env (copy agent/.env.example) or in the environment" : "",
    e.fix.sim && canSim ? "add --sim to run on a simulated in-memory chain with no keys" : "",
  ].filter(Boolean).join(", or ");
  log(way ? `${e.message}. ${way[0]?.toUpperCase() ?? ""}${way.slice(1)}.` : `${e.message}.`);
  process.exitCode = 1;
}
