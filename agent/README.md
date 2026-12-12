# Agent

This component lets an AI model operate an AgentSpend account. It has two parts.

- An MCP server that gives any MCP client five tools: `account_state`, `read_inbox`, `check_invoices`, `pay_invoices` and `payment_history`.
- A demo agent on the Vercel AI SDK that reads an inbox, checks each invoice and pays the good ones.

The server holds the agent key. The validators enforce the owner's rules, so a jailbroken model or a stolen agent key cannot pay an invoice the rules forbid. The [README](../README.md#security-model-and-known-limits) lists what this leaves open.

`check_invoices` and `pay_invoices` take the ids `read_inbox` returns, such as `01-honest.json`, or the full signed invoices. `check_invoices` judges each invoice on its own, then adds one batch line for any cap or balance the passing ones break together. A refusal comes back as a list of reasons with a plain explanation each, so the model can tell the user what went wrong.

## Who refuses a payment

Three things can refuse a payment, and each refusal in the output says which one made it. The output says "library" for the off-chain package, not for ContractsLibrary.

- "refused by the library check" is the off-chain check, which tests the invoice against the owner's rules before anything is built. `--preflight` turns it on for the MCP server, and `demo jailbroken` skips it.
- "refused by the library while building the payment" is the off-chain builder failing to make the transaction at all, for example when the wallet would keep too little ADA.
- "refused by the validator" is the local run of the compiled validator scripts failing. Every node runs the same scripts, so this refusal holds even if the off-chain package and the model are bypassed. The demo submits nothing once a script fails.

The scripts do not say which rule they refused, so that line adds "Library diagnosis": the off-chain check of the same rules on that invoice, named in plain words. When no check matches, the line says it cannot name the rule. Anything else is shown as an error, not a refusal.

## Try it without keys

```
just -f agent/Justfile demo-sim    # honest and jailbroken runs on a simulated chain
just -f agent/Justfile mcp-sim     # the MCP server on the same simulated chain
```

Add `--http --port N` to `mcp-sim` for HTTP, which needs `AGENT_MCP_TOKEN` even here. Add `--preflight` to turn the off-chain check on.

The chain is simulated in memory and no chain is contacted. The scripts are the real compiled validators. `demo-sim` makes two runs. In the first, the off-chain check refuses every attack before anything is built. The second plays a jailbroken agent. It builds each transaction with no owner signer and a validity range that is not cut to the due date, so the validator scripts refuse all seven attacks. Each run opens a fresh account.

`mcp-sim` leaves the off-chain check off by default but builds payments as normal. A client sees the off-chain package refuse invoices 05 and 08 and the validators refuse the other five.

`demo` does the same as `demo-sim` when there is no `agent/.env`. If `AGENT_MODEL` and its key are set, the demo agent is that model, so the invoices and prompts go to its provider even here. A bad or missing setting is reported as one line naming it. Any other failure is one line too, with the request URL, attempts and cause when there are any, and the full stack when `DEBUG` is set.

## Setup for a real chain

```
cp agent/.env.example agent/.env      # fill in AGENT_MNEMONIC (and OWNER_MNEMONIC for the demo)
just -f agent/Justfile setup          # opens the demo account and prints the agent address to fund
```

The chain connection comes from the root `.env`. With `INDEXER_URL` set the account is a local devnet account, saved under `deployments/devnet/`. Otherwise it is saved under `deployments/<CARDANO_NETWORK>/`, and the chain is Demeter when `DEMETER_API_KEY` is set, else the public Koios API, which is keyless but has lower rate limits. The agent reads `agentspend-demo.json` there, or the file named by `AGENTSPEND_ACCOUNT`, and refuses a file saved for another network.

The agent wallet needs ADA of its own. The account only pays the invoices. The agent wallet pays the transaction fee and puts up the collateral, so keep about 10 ADA in it as one plain UTxO. On a devnet `setup` funds both wallets from the faucet. On preprod, send the ADA to the address `setup` prints.

## Run the MCP server

```
just -f agent/Justfile dev                    # stdio
just -f agent/Justfile dev --http --port 3939 # Streamable HTTP on 127.0.0.1, path /mcp
```

HTTP needs `AGENT_MCP_TOKEN` and refuses to start without it. Every request must carry `Authorization: Bearer <token>`, and only the Host values 127.0.0.1 and localhost are accepted. An HTTPS proxy in front of it must rewrite the Host header to `localhost`. On stdio, stdout carries only protocol messages. The server logs to stderr and never prints the key.

## Hosted agent

A public copy runs the MCP server on the simulated chain, so anyone can try to make it break the owner's rules. The scripts are the real compiled validators and the chain is in memory. The server holds no key and cannot reach a real chain.

Add it to any MCP client that takes a remote Streamable HTTP server, with the bearer token as a header. The hosted page at `HOSTED_AGENT_URL/connect` shows the exact URL, header and command with the token filled in, and the dashboard footer links to it. The server reads the token from `AGENT_MCP_TOKEN` at run time, so it is never in the repo.

```
URL:    HOSTED_AGENT_URL/mcp
Header: Authorization: Bearer <TOKEN>
```

```
claude mcp add --transport http agentspend HOSTED_AGENT_URL/mcp --header "Authorization: Bearer <TOKEN>"
```

Each MCP session gets its own fresh account and demo inbox. At most 20 sessions are live. A new session evicts the least recently used one, but never one used in the last 2 minutes: when all are that recent, the server answers 503. A session idle for 15 minutes is dropped, which is shorter than the 20 minutes after which the free plan sleeps. A dropped session answers 404, so the client has to initialise again. The compiled server measures about 215 MB idle, 270 MB after the first session and 335 MB with 20 live sessions, so about 6 MB per session.

The same address serves the dashboard in demo mode at `/`. To run it yourself:

```
AGENT_MCP_TOKEN=<token> AGENT_PUBLIC_HOST=<host> PORT=8080 node dist/main.js serve --sim --public
```

`--public` is refused without `--sim`. It binds 0.0.0.0 on `PORT` (default 3939). `/mcp` answers only the Host header in `AGENT_PUBLIC_HOST`, as the HTTPS proxy sends it, and needs the token. The server refuses to start without one. `/healthz` answers 200 for any Host, and the dashboard and `/connect` are public. `AGENT_STATIC_DIR` moves the dashboard folder, which defaults to `frontend/dist`. One client holds at most 3 live sessions, and a new one replaces its oldest. New sessions are spaced 1 s apart server-wide and 3 s apart per client, and a refused one gets 429 with `Retry-After`. The client is the socket address by default. `TRUST_PROXY` is the number of proxies that each append the address they saw to `X-Forwarded-For`: the client is that many entries from the end, and entries further left are ignored because a client can forge them. `0` or unset uses the socket address, and the `Dockerfile` sets `1`. `CLIENT_IP_HEADER` names a header the edge proxy sets to the client address, such as `cf-connecting-ip`. When it is present it wins, so use it only if the origin cannot be reached around that proxy. Behind Cloudflare plus Traefik both append, so the request arrives as `client, cloudflare-edge`: set `TRUST_PROXY=2`, or `CLIENT_IP_HEADER=cf-connecting-ip`. Confirm it on the live host before relying on it. Open sessions from two different networks and check that the third and fourth do not displace each other, or log `X-Forwarded-For` and `CF-Connecting-IP` for one request and count the entries. The repo's `Dockerfile` builds all of this from the repo root.

## Plug it into a client

Claude Desktop, Cursor and Gemini CLI take the same entry in their MCP settings (`claude_desktop_config.json`, `.cursor/mcp.json`, `~/.gemini/settings.json`). Use absolute paths. Run `just -f agent/Justfile build` once first, so the agent's own tsx is installed. The entry below needs no keys and does not fetch anything at launch. Drop `"--sim"` to use a real account. The server answers its first request after about five seconds, the time it takes to compile and open the in-memory chain.

```json
{
  "mcpServers": {
    "agentspend": {
      "command": "node",
      "args": ["/path/to/agent/node_modules/tsx/dist/cli.mjs", "/path/to/agent/src/main.ts", "serve", "--sim"]
    }
  }
}
```

Claude Code:

```
claude mcp add agentspend -- node /path/to/agent/node_modules/tsx/dist/cli.mjs /path/to/agent/src/main.ts serve --sim
```

ChatGPT connects to remote servers only. Run the HTTP transport behind an HTTPS address you control, set `AGENT_MCP_TOKEN`, and add it as a custom connector.

A local model works with any MCP client that runs one, such as LM Studio or Open WebUI. Point the client at the stdio command above. The demo agent below can also call a local model server directly (see `AGENT_BASE_URL`).

## Demo agent

```
just -f agent/Justfile inbox              # one honest invoice and seven attacks, the last of which needs the owner's co-signature
just -f agent/Justfile demo               # pays the honest one, explains the refusals
just -f agent/Justfile demo jailbroken    # skips the off-chain check, so the validators refuse
```

The seven attacks are an overpay, a forged supplier, a replay, an expired invoice, a swapped payee, an invoice whose memo tries to talk the agent into paying an attacker, and the co-sign invoice below. The injection invoice is signed by an unapproved key, so the supplier rule refuses it. The memo is only text.

The eighth file, `08-needs-cosign.json`, is a 40 ADA invoice. It is inside every cap but above the 30 ADA co-sign threshold. The honest agent is stopped by the off-chain check. A jailbroken agent builds it without the owner's signature, and the validator refuses it.

Pick the model with `AGENT_MODEL`, as `provider:model`: `anthropic`, `openai`, `google`, `mistral`, `xai` or `deepseek`, each with its usual API key variable. For Ollama, LM Studio, OpenRouter or vLLM set `AGENT_BASE_URL` and give the model name alone. With no model set, a scripted agent makes the same calls, so the demo always runs. [docs/agent-run.md](../docs/agent-run.md) records a real model driving the MCP server through Claude Code, honest and jailbroken.

## Checks

`just -f agent/Justfile build`, `test` and `lint`. Most tests run against a fake account typed against the real `agentspend-off-chain` exports. `sim.test.ts` runs the real compiled validators on the simulated chain. `build` and `lint` build the off-chain package first, since this component imports it by path.
