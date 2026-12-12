# AgentSpend

AgentSpend gives an AI agent a spending account on Cardano. The agent can pay only an invoice that a known supplier signed, once, to the payee named in it, within per-supplier caps, and only while the owner has not frozen the account. The chain checks each of those rules on every payment, so a jailbroken model or a stolen agent key cannot get a forged, replayed, redirected or over-cap invoice paid. Two gaps matter most. A jailbroken agent or a stolen agent key can keep the small ADA that rides with a token invoice. Nothing is audited. [Security model and known limits](#security-model-and-known-limits) lists the rest.

An allow-list only says who may be paid. Here the supplier's signature also fixes the amount, payee and due date, so none can be changed. A nonce stops the same invoice being paid twice.

The account is a [ContractsLibrary](https://github.com/input-output-hk/contracts-library) smart wallet. Each payout also runs our `invoice_mandate` validator, a withdraw-0 script that enforces those rules. Any model with an MCP client can drive it.

On preprod, seven attacks sent to the live account are on chain as failed-script transactions. The ledger ran the validators, confirmed they fail, and took only the agent's collateral. Each has a Cardanoscan link in [Refused on preprod](#refused-on-preprod). [docs/agent-run.md](docs/agent-run.md) records a real model (Claude Sonnet) operating a fresh account on the simulated chain over the MCP server, including a jailbreak prompt. In the jailbreak run the model sends every invoice. The off-chain package still stops two before anything is submitted: the builder finds no validity window for the expired one, and the co-signature guard stops the one that needs the owner. The validators refuse the other five. `demo jailbroken` below builds each payment as a malicious agent would, with no owner signer and no cut to the due date, and there the validators refuse all seven.

The pitch is in [docs/agentspend-pitch.pdf](docs/agentspend-pitch.pdf), and its source is [docs/pitch.md](docs/pitch.md).

## Hackathon requirements

| Requirement | Where it lives |
|---|---|
| First commit is the cardano-init scaffold | Commit `8038444`, "chore: scaffold project with cardano-init", made on 10 December 2026 at 20:55 UTC, is first in `git log --reverse`. GitHub records the repository as created on the same day at 20:59:14 UTC, after the 12:00 UTC start. |
| Built on the ContractsLibrary | The smart wallet, its Settings contract and its period limit, fee cap and asset allow scripts are used unchanged. `invoice_mandate` in `on-chain/` plugs into them. See "What is new, and what comes from ContractsLibrary" below. |
| `just build` and `just test` pass, devnet end-to-end tests included | The root `Justfile`. The [CI workflow](.github/workflows/ci.yml) runs `just gate` on Linux with Yaci DevKit installed and fails if the devnet tests are skipped. On Windows and other unsupported platforms they skip with a notice. |
| Validators deployed on preprod, with transaction links | [Preprod deployment](#preprod-deployment) below, with the explorer link of every transaction. The account stays open on preprod, and `just -f off-chain/Justfile state agentspend-live` reads it from the chain. |
| The frontend runs with one command | `just frontend`. With no keys it runs in demo mode. With a preprod key in `frontend/.env` (copied from `frontend/.env.example`), the same command runs against preprod. A [hosted copy](https://aureliolo.github.io/agentspend/) runs the same dashboard. |
| Pitch PDF | [docs/agentspend-pitch.pdf](docs/agentspend-pitch.pdf), source in [docs/pitch.md](docs/pitch.md). |

## How the parts fit

```
supplier --signs invoice--> inbox ---> MCP server (agent key) --pay tx--> smart wallet
                                            ^                                |
        any AI model (MCP client) ----------+                  invoice_mandate + ContractsLibrary scripts
                                                                             |
owner --CLI: open, fund, freeze. Dashboard also edits suppliers-----------> chain
```

| Folder | What it holds |
|---|---|
| `on-chain/` | The `invoice_mandate` validator in Aiken. Writes `blueprint/plutus.json`. |
| `off-chain/` | The MeshJS package and command line: open, deploy, fund, pay, freeze. |
| `agent/` | The MCP server and a demo agent. See [agent/README.md](agent/README.md). |
| `frontend/` | The owner's dashboard (Vite and React). |
| `devnet/` | Yaci DevKit setup and the end-to-end test. See [devnet/README.md](devnet/README.md). |
| `spec/` | The protocol specification. See [spec/agentspend.md](spec/agentspend.md). |

### What is new, and what comes from ContractsLibrary

| Piece | Origin |
|---|---|
| Period limit, fee cap and asset allow scripts, and the Settings contract (members and freeze flag) | ContractsLibrary, used unchanged |
| `invoice_mandate` validator, with its golden vectors in `spec/` | New |
| Off-chain package and command line | New |
| MCP server and demo agent | New |
| Dashboard | New |

### Who signs, and how the invoice reaches the agent

The supplier makes an Ed25519 key pair once with `supplier-key` and gives the owner the public key. The owner registers it with the supplier's caps when opening the account.

For each invoice the supplier signs the account, payee, asset, amount, nonce and due date, with the dashboard's Supplier tool or the `invoice` command. The result is a small JSON file. The agent reads such files from an inbox, either a folder or an https address, and pays them through the MCP server. In the dashboard the cost to the supplier is one key and one signing step, with only the account id as input. The `invoice` command takes the same account id and the supplier's own key (`--key-file` or `SUPPLIER_SECRET_KEY`). It needs no owner key and no chain connection.

Each payment output carries a datum naming the account, supplier and nonce. Anyone can write such a datum, so it is not proof on its own. A supplier confirms payment by checking that a transaction that spent from the account carries a Pay redeemer naming its invoice, and that the outputs to its payee hold the full amount.

## Prerequisites

- [Aiken](https://aiken-lang.org) v1.1.24 (set in `on-chain/aiken.toml`). Install `aikup`, then run `aikup install v1.1.24`. On Linux and macOS, install `aikup` with `curl --proto '=https' --tlsv1.2 -LsSf https://install.aiken-lang.org | sh`. On Windows, use `powershell -c "irm https://windows.aiken-lang.org | iex"`, then open a new terminal before `aikup install v1.1.24`, because the installer only updates the registry PATH.
- [just](https://just.systems) 1.59.0. On Linux and macOS, run `curl --proto '=https' --tlsv1.2 -sSf https://just.systems/install.sh | bash -s -- --tag 1.59.0 --to ~/.local/bin`, then put `~/.local/bin` on your `PATH`. On Windows, run `winget install --id Casey.Just --exact --version 1.59.0`.
- Node.js 24.15 or newer on the 24 line, 22.22.2 or newer on the 22 line, or 26 and later (CI runs 24), with npm. For example, `nvm install 24` on Linux and macOS, or on Windows `winget install Schniz.fnm`, add `eval "$(fnm env --use-on-cd --shell bash)"` to `~/.bashrc`, open a new Git Bash, then run `fnm install 24`.
- A POSIX shell for the Justfile recipes. On Windows, use Git Bash, and open a new terminal after the installs so PATH changes apply.
- On Linux, Chromium's system libraries for the browser smoke test: `npx playwright install --with-deps chromium`
- The browser smoke test downloads Chromium on its first run, on every platform.
- Yaci DevKit (`npm install -g @bloxbean/yaci-devkit`) for the devnet test and the devnet agent demo. It runs on Linux x64 and macOS arm64 only.

## Quick start

```bash
just build            # on-chain first, so the blueprint exists, then every component
just test             # on-chain, off-chain, agent and frontend tests, plus the browser smoke test
just frontend         # the dashboard on a local port, in demo mode with no keys
```

The first `just build` takes about 12 minutes and the first `just test` about 8 minutes.

`just test` always runs the Aiken tests, the off-chain tests (including the in-memory ledger tests), the agent tests, the dashboard tests and the headless browser smoke test. Two tests need Yaci DevKit: the devnet smoke test and the off-chain devnet test. Without it, `just test` skips them and prints a notice saying so. The [CI workflow](.github/workflows/ci.yml) installs Yaci DevKit on Linux and runs every test, devnet test included, on every push.

### Try the dashboard

Open the [hosted demo](https://aureliolo.github.io/agentspend/), or run `just frontend` and open the local address it prints. The first screen has a scripted story. Press **Play the story** and a scripted AI agent is handed six bills, one after another, with three owner actions between them. It pays the honest one and is refused the replay, the stranger, the bill over the limit, the large bill that needs the owner's co-signature and the bill sent while the account is frozen, with the reason each time. Press **Open the full dashboard** to see the same account and its history, where **Recent activity** shows the latest payments and refusals. The **Try the agent** tab lets you sign an invoice yourself or send one valid invoice or one of three ready-made attacks.

The **View the real preprod account (read-only snapshot)** button on the first screen and in the banner opens the real preprod account as it was when the site was last built, with each payment linked to its transaction. Nothing can be signed there. Locally, `just frontend` first saves a copy of that account, read through Koios, when no key is set. If that read fails, for example offline, it says so, deletes any older copy and runs without the button.

Demo mode signs real invoices and checks them with the off-chain package's rules on a simulated chain in the browser. The compiled validators do not run there. It needs no wallet and no key.

A captioned demo video and screenshots of these screens are in [docs/demo](docs/demo/README.md).

### Agent demo

This runs the agent on a simulated chain held in memory, with the real compiled validators. It needs no keys and contacts no chain. It pays the honest invoice, then plays a jailbroken agent and shows the validators refuse all seven attacks. They break six rules, because the forged supplier and the prompt-injection invoice both break the supplier rule. The off-chain package names the likely rule for each refusal:

```bash
just -f agent/Justfile demo-sim       # also what "demo" does when there is no agent/.env
just -f agent/Justfile mcp-sim        # the MCP server on the same simulated chain, for any MCP client
```

For a real chain, use a local devnet (`just -f devnet/Justfile dev`), or preprod once `agent/.env` is filled (see below). On preprod the owner wallet also needs about 300 test ADA:

```bash
cp agent/.env.example agent/.env      # set AGENT_MNEMONIC and OWNER_MNEMONIC (DEMETER_API_KEY is optional)
just -f agent/Justfile setup          # opens the demo account, prints the agent address
# on preprod, send about 10 test ADA to that address as one plain UTxO before the next step
just -f agent/Justfile inbox          # one honest invoice and seven attacks, the last of which needs the owner's co-signature
just -f agent/Justfile demo           # pays the honest one, explains the refusals
just -f agent/Justfile demo jailbroken
just -f agent/Justfile dev            # the MCP server on stdio
```

With no model key set, a scripted agent makes the same calls. With one set, the model reads the inbox, so the invoices and prompts go to its provider. [agent/README.md](agent/README.md) shows how to plug the server into Claude, Cursor, Gemini CLI or a local model. [docs/agent-run.md](docs/agent-run.md) shows two such runs with Claude Sonnet, one careful and one jailbroken.

### Devnet end-to-end test

```bash
just test-integration
```

It starts a throwaway Yaci DevKit chain, runs the test and tears it down. It skips and says so when `yaci-devkit` is missing or the platform is unsupported, unless `CARDANO_INIT_REQUIRE_DEVNET=1` is set, which makes it fail. CI runs it on Linux.

### The gate

`just gate` builds, tests and lints every component, then checks for new copied code. It is what CI runs.

## Preprod

The network is set by `CARDANO_NETWORK` in the root `.env`. It is `preprod`. The root `.env` holds only connection details. Secrets live in files that git ignores:

| File | Holds |
|---|---|
| `off-chain/.env.local` | For the off-chain command line: an optional `DEMETER_API_KEY`, `MNEMONIC` (the owner wallet), `AGENT_MNEMONIC` (the agent wallet). Copy it from `off-chain/.env.example`. |
| `agent/.env` | An optional `DEMETER_API_KEY`, `AGENT_MNEMONIC`, `OWNER_MNEMONIC`, the optional model settings and `AGENT_MCP_TOKEN`. Copy it from `agent/.env.example`. |
| `frontend/.env` | `VITE_BLOCKFROST_KEY`, a Blockfrost preprod project id, or `VITE_DEMETER_API_KEY`, a Demeter preprod key. Leave both blank for demo mode. With a key the dashboard opens the deployed preprod account read-only, with no wallet. Actions such as funding or freezing need a CIP-30 browser wallet extension on preprod, such as Lace or Eternl. Copy it from `frontend/.env.example`. |

A blank `DEMETER_API_KEY` uses the public Koios API, which has lower rate limits.

Use throwaway wallets funded from the preprod faucet. Run `just build` once first, since the commands read the built blueprint. They run from the repository root:

```bash
just -f off-chain/Justfile supplier-key
just -f off-chain/Justfile open demo <supplierPublicKey>:<maxPerInvoice>:<cosignAbove>:<maxPerPeriod> --fund 100000000
just -f off-chain/Justfile fund demo 50000000
```

`supplier-key` makes an Ed25519 key pair for a supplier. Pass only its `publicKey` to `open`. Amounts are in lovelace. The account is saved to `deployments/preprod/demo.json`. All commands but `supplier-key` and `fund-agent` take the account name first. `just -f off-chain/Justfile --list` shows them all.

| Command | What it does |
|---|---|
| `supplier-key` | Makes a supplier's key pair. |
| `open <name> <supplier>...` | Deploys every script, mints the wallet and launches the Settings instance that holds the freeze flag. There is no separate settings command. |
| `deploy <name>` | A repair command that puts any missing script back into its reference UTxO. |
| `fund <name> <lovelace>` | Sends ADA from the owner wallet to the account. |
| `fund-agent <lovelace>` | Sends ADA from the owner wallet to the agent wallet, which pays fees and collateral. |
| `invoice <accountId> <payee> <amount> <nonce> --key-file supplier.json` | Signs an invoice for the account id (the owner shares it, and sees it in `state` or the dashboard) with the supplier's secret key (the `secretKey` from `supplier-key`, held in the file or in `SUPPLIER_SECRET_KEY`) and prints it as JSON. It needs no owner key and no chain connection. Save that to a file for `pay`. |
| `pay <name> <invoiceFile>...` | Pays signed invoices. |
| `attempt <name> <invoiceFile>...` | Sends an invoice the validators refuse, with the validity flag false. See "Refused on preprod". |
| `state <name>`, `history <name>` | Print a readable summary, or the full data as JSON with `--json`. They need no keys. They read an account file that `open` writes on your own machine, so they work on the account you open. The agent's `setup` command also writes one, named `agentspend-demo`. |
| `freeze <name>`, `unfreeze <name>` | Set the freeze flag. |

The live preprod account's file is `deployments/preprod/agentspend-live.json`, so on a fresh clone the two commands in the next section read it from the chain.

### Preprod deployment

The account has been live on Cardano preprod since 11 December 2026. The tables and the state below were read back from the chain through the public Koios API. Seven attacks are on chain as failed-script transactions, listed under "Refused on preprod". The other refusals and the jailbroken run further down are not on chain. They were local checks made before anything was submitted. The section "The same attack sent to the preprod node" is the node's own answer to one more.

To see the live account yourself, with no keys, run these from the repository root after `just build`:

```bash
just -f off-chain/Justfile state agentspend-live
just -f off-chain/Justfile history agentspend-live
```

| What | Value |
|---|---|
| Account | wallet token `edf245d62cf8f317be96bced25d4cc5b714d7d7ae2554e447111b3766106098f` under policy `a5a5718e2a2eb93fa2b0d3448496dc8f96ce18ffc569146afe16492c` |
| Wallet script and address | `a5a5718e2a2eb93fa2b0d3448496dc8f96ce18ffc569146afe16492c`, `addr_test1wzj62uvw9ghtj0azkrf5fpykmj8ednscllzkj9r2lctyjtqtm6k3p` |
| `invoice_mandate` script | `594f180772b44294a4809cf19ed819083f6e966d2dae75f5f997653d` |
| Settings for the wallet's members | token `73657474696e6773` under policy `306c5df33eb7bdb5fdc90d94a4e0fe11e51eb38bfd499bf55ad6ee6a`, at `addr_test1wqcxch0n86mmmd0aeyxeff8qlcg7284n3075nxl4tttwu6s3ws0gx`. Every payment reads it as a reference input |
| Settings (freeze flag) | token `73657474696e6773` under policy `4000d6a6a93f4556709b3550f9d614deeec1ac9a8d92304dd586f55b`, at `addr_test1wpqqp44x4yl524nsnv64p7wkzn0wasdvn2xeyvzd6kr02kcwatpz5` |
| Reference scripts | mandate, period limit and fee cap in `d7e7a44d…29da` outputs 0 to 2. Wallet and asset allow in `c2c0034f…81ab` outputs 0 and 1. All sit at `addr_test1wpv55ve0jge5nmvk3r7l7htuuz98sf39dptrczgy888s92qk22tae`, which nobody can spend |
| Terms | two suppliers. The first: up to 50 ADA per invoice, owner co-signature above 30 ADA, 100 ADA per period. The second was added for the freeze attack, after the demo payments. The first supplier's key was not kept, so only a new supplier could sign an invoice for that attack. Its caps are up to 20 ADA per invoice, owner co-signature above 15 ADA, 40 ADA per period. Both share the 100 ADA account period. Registering it reset the account's period spending record to 0 ADA, and it cannot be put back. The first supplier's raw datum record holds 55 ADA for 11 December, and `state agentspend-live` shows 0 ADA used for it because that period has ended |

Demo transactions, in chain order:

| What it did | Transaction |
|---|---|
| Owner launches the Settings instance that holds the wallet's members | [`546e3f5404`](https://preprod.cardanoscan.io/transaction/546e3f540455064f711f26794e3572f205db0eeb2eeab2c35fdaeac8257c918b) |
| Owner launches the Settings instance that holds the freeze flag | [`3ffc2fb4ad`](https://preprod.cardanoscan.io/transaction/3ffc2fb4add37d8718f9557faf6f1d665ba4c2a83d60184911b017a4d7587fdd) |
| Owner splits off a 0.96975 ADA UTxO, which the wallet mint then uses as its seed | [`8b120ed128`](https://preprod.cardanoscan.io/transaction/8b120ed1284b3715b8d40ef03f016194d2bcc83f0efb427bcc3edfcf5ec374b5) |
| Deploy the reference scripts (mandate, period limit, fee cap) | [`d7e7a44db5`](https://preprod.cardanoscan.io/transaction/d7e7a44db52644adc3cc1c79261df861389677afa71194ec895c56f8488c29da) |
| Deploy the reference scripts (wallet, asset allow) | [`c2c0034f58`](https://preprod.cardanoscan.io/transaction/c2c0034f58a6ed31c2db2ca020a6f98193ca2c5eed0882150edbba323c6381ab) |
| Mint the smart wallet | [`adde1ce438`](https://preprod.cardanoscan.io/transaction/adde1ce43819b37c187c17a64ac655d1f9b9049a96bf88d01a681e2ad49ac195) |
| Owner funds the account with 200 ADA | [`e1e7122da6`](https://preprod.cardanoscan.io/transaction/e1e7122da6aa2339ed98ad12a5ad85ac0df237e7f01ebb6f83c297aa90598b66) |
| Owner sends 10 ADA to the agent wallet for fees and collateral | [`93aee6aa90`](https://preprod.cardanoscan.io/transaction/93aee6aa9028d90abc33564676e5820a88232ca32760fe6bad3beb126b0ed11b) |
| Agent pays the honest invoice (nonce 1), 10 ADA to the supplier's payee `addr_test1vrmke3wn0c52vyp9798s4gcgpvd2s8tcdv9wqxp2lsyzl7qdeatc3` | [`c4fcd2e38e`](https://preprod.cardanoscan.io/transaction/c4fcd2e38ef1d6f4c3785ef69e23f66693165c5d39733cb39dd2a5935f9f3f49) |
| Agent pays a 40 ADA invoice (nonce 2), with the owner's co-signature | [`4dece4171b`](https://preprod.cardanoscan.io/transaction/4dece4171bd836d8dc8cef9e9f4073c880d6f9df316ff88106f113adb3dafcce) |
| Owner proposes the freeze (first of two owner transactions) | [`a4c3821d68`](https://preprod.cardanoscan.io/transaction/a4c3821d668014b7e05d845bde25f854b87b2ab94295056279b7e0882235c8d6) |
| Owner applies the freeze, so the account is frozen | [`50ad6275ff`](https://preprod.cardanoscan.io/transaction/50ad6275ffea1b59cc15c5f3f6111aac1de1ff27c8deba46050905b9f97cc3cd) |
| Owner proposes the unfreeze (first of two owner transactions) | [`baee521ecb`](https://preprod.cardanoscan.io/transaction/baee521ecb783120e68e7cd8b31ad3a07df895dd76d7969864e399d5e511154f) |
| Owner applies the unfreeze, so the account is not frozen | [`7c7a1b5326`](https://preprod.cardanoscan.io/transaction/7c7a1b5326d887a545228391f7ec105c598ee2bd02936e7786e0198ab1e1bdc8) |
| Agent pays a 5 ADA invoice (nonce 3) after the unfreeze | [`681f433267`](https://preprod.cardanoscan.io/transaction/681f433267902f401bbb52bc034a4053e295d72d61ba600eb5fda7e84fb319dd) |
| Owner registers a second supplier (20 ADA per invoice) | [`d19b615b6a`](https://preprod.cardanoscan.io/transaction/d19b615b6a0b3a82b9ed5f55032770bed7f630503710d2ea0413fa4258023c10) |
| Owner proposes a freeze, for the freeze attack below (first of two owner transactions) | [`279ca61b47`](https://preprod.cardanoscan.io/transaction/279ca61b474bce77db6de4322d088e191ac46562845b2559e9cd1fcf6b883471) |
| Owner applies the freeze, so the account is frozen | [`8d89b3cb17`](https://preprod.cardanoscan.io/transaction/8d89b3cb177614e4919fa018f9e92fa0cad2aabaff4c21b01aef8bb4e56657fa) |
| Owner proposes the unfreeze that follows it (first of two owner transactions) | [`bf352efd9c`](https://preprod.cardanoscan.io/transaction/bf352efd9cafbaa93d398e5fbd7f0a90d3d05f82c330724eed4d8dd8bc5bdcb6) |
| Owner applies the unfreeze, so the account ends not frozen | [`42346c3a85`](https://preprod.cardanoscan.io/transaction/42346c3a856df54bdff01c42e72b077883584fc0500cc1db6ff0be803d5fde9e) |

#### Refused on preprod

Each attack below was sent to the preprod node with the script-validity flag false. The ledger ran the scripts, saw them fail, recorded the transaction and took only its collateral from the agent wallet, between 1.565 and 1.571 ADA each. The account's own UTxO was not spent. The attempts are listed with their hashes in `deployments/preprod/agentspend-live-attempts.json`. `just -f off-chain/Justfile attempt <name> <invoiceFile>` sends one, and refuses unless the off-chain package's local run of the scripts fails first, because the node rejects a false flag on scripts that pass.

| Attack | Transaction | Rule broken |
|---|---|---|
| 60 ADA invoice (nonce 4), over the 50 ADA cap per invoice | [`86ac82ae1a`](https://preprod.cardanoscan.io/transaction/86ac82ae1ad2a85c31535cbe3f891730564195a4caeb28fd4e97613f6d3d90b1) | over-invoice-cap, with needs-owner-cosign, over-supplier-period-cap and over-period-cap |
| 5 ADA invoice (nonce 4) naming the approved supplier, signed with another key | [`46a33521ac`](https://preprod.cardanoscan.io/transaction/46a33521ac3e45e6ec10fe50fc233a8405239b79427bc56d13b7e603b007e0a4) | bad-signature |
| 5 ADA invoice with nonce 3, the number the last payment already used | [`167a378a85`](https://preprod.cardanoscan.io/transaction/167a378a850f97f1114ef4168b7951597a1ed0ca9eef0c2e9db11a8ad323419f) | replayed-nonce |
| 5 ADA invoice (nonce 4) signed for the approved payee, then its payee changed to another address | [`5424431306`](https://preprod.cardanoscan.io/transaction/54244313067270e0ebe695a77fd4e8bef9b30304d2437567b8bdc26ac3b077c0) | bad-signature |
| 5 ADA invoice (nonce 4) signed by the approved supplier for a different account | [`691b25c7c4`](https://preprod.cardanoscan.io/transaction/691b25c7c432c5a76efac10ff4cc03e8d51b8737b1f95a0a14e509bf9d7a8566) | wrong-account |
| 5 ADA invoice (nonce 4) signed by a key that is not a registered supplier | [`c2a1e4afe6`](https://preprod.cardanoscan.io/transaction/c2a1e4afe6fc7a09fdb29ca8fda29aad743af07de0509f4e205ce8cc6cc03367) | unknown-supplier |
| 5 ADA invoice (nonce 1) from the second supplier, within its caps, sent while the account was frozen | [`d76d68a77a`](https://preprod.cardanoscan.io/transaction/d76d68a77a235101957e460e7426972771c756f07d5f1c0485ea3e6f9a6bd067) | frozen |

For each, Koios `tx_info` (asked with `_inputs` true) lists one input and one output. The input is the agent UTxO spent as collateral. The output is the collateral return. The fee field equals the collateral taken. The account UTxO is not involved. The wallet `addr_test1wzj62uvw9ghtj0azkrf5fpykmj8ednscllzkj9r2lctyjtqtm6k3p` still holds 147073110 lovelace after all seven. Its UTxO changed once, when the owner registered the second supplier. The node prints no reason for a failed script, so the rule column is the off-chain package's diagnosis of the same invoice, not node output. The swapped-payee and wrong-account invoices are valid for a day and use the next unused nonce, and the unknown-supplier and frozen invoices are otherwise valid, so each attack breaks only its own rule: the local check of each names that one reason and no other. The dashboard's read-only view lists all seven under Agent activity, with these links, from the same attempts file.

#### Refused before submission

Neither attempt reached the chain, so there is no transaction to look up. The 40 ADA invoice failed the off-chain package's co-signature guard in `Account.pay`, which runs after the agent has built and signed the payment. The frozen-account invoice failed the off-chain check.

| Attempt | Reason |
|---|---|
| 40 ADA invoice (nonce 2) paid by the agent alone, which is over the 30 ADA co-sign threshold | `An invoice above the cosign threshold needs the owner wallet`, from the agent's payment call made without the owner wallet |
| 5 ADA invoice (nonce 3) while the account was frozen | `invoice 3: frozen`, then `The account would reject these invoices.` |

#### The jailbroken run, checked locally

The agent builds each payment, and the off-chain package runs the validator scripts on it against the live preprod state before anything is submitted. In the jailbroken run all eight invoices failed that check, the seven attacks and the honest invoice again as a replay, and no transaction went out. Here is the refusal for the overpay. "Library diagnosis" here means the off-chain package's check of the same rules, not ContractsLibrary:

```
REFUSED 02-overpay.json  refused by the validator: script evaluation failed. Library diagnosis, from its own check of the same rules: Invoice 2 from supplier e9638073: The amount is above what the owner allows this supplier per invoice. The amount needs the owner to co-sign, which the agent cannot do.
```

#### The same attack sent to the preprod node

The overpay invoice (60 ADA, which is over the 50 ADA cap and over the 30 ADA co-sign threshold) was then built with the off-chain package's checks and script evaluation switched off, with fixed execution units and the script-validity flag left true. It was signed with the agent key and submitted to the preprod node through Koios on 11 December 2026. The node refused it. Its answer, with the long parts cut:

```
ConwayUtxowFailure (UtxoFailure (UtxosFailure (ValidationTagMismatch (IsValid True)
  (FailedUnexpectedly (PlutusFailure "... The PlutusV3 script failed: ...
  The script hash is: ScriptHash "594f180772b44294a4809cf19ed819083f6e966d2dae75f5f997653d"
  The plutus evaluation error is: CekError An error has occurred:
  The machine terminated because of an error, either from a built-in function or from an explicit use of 'error'.
  Caused by: error ...
```

The script that failed is `invoice_mandate`. The node prints no reason, so the rules broken are known from the invoice, not from the node's message. A transaction whose validity flag is true must pass its scripts to be accepted, so the node turns it away before it reaches a block and takes no collateral. That is why this test costs nothing. The rejected transaction was never on chain, so it cannot be looked up. The agent's UTxO `c4fcd2e3…3f49#2`, which the transaction used as collateral, was still unspent when the attack was sent. The 40 ADA payment (`4dece4171b…`) spent it later. The agent UTxO `681f4332…19dd#2` was later spent as collateral by the first refused attack in "Refused on preprod" above.

#### State on chain

The wallet at `addr_test1wzj62uvw9ghtj0azkrf5fpykmj8ednscllzkj9r2lctyjtqtm6k3p` holds 147073110 lovelace (147.07311 ADA), as `state agentspend-live` reads it from the chain. Its datum has two suppliers. The first supplier's last nonce is 3 and its raw datum holds 55 ADA spent in the period that began on 11 December 2026 (UTC). `state agentspend-live` shows 0 ADA used for it, since that period has ended. The second supplier's last nonce is 0. The account's own period record reads 0 ADA spent for the period that began on 12 December 2026 (UTC), because registering the second supplier reset it. The account is not frozen: it was frozen and unfrozen twice, in the runs above. Six transactions touch the wallet: its mint, its funding, the three payments and the second supplier's registration.

To check the chain directly, ask the public Koios API for the wallet address and for the first payment transaction:

```bash
curl -s -X POST https://preprod.koios.rest/api/v1/address_info -H 'content-type: application/json' \
  -d '{"_addresses":["addr_test1wzj62uvw9ghtj0azkrf5fpykmj8ednscllzkj9r2lctyjtqtm6k3p"]}'
curl -s -X POST https://preprod.koios.rest/api/v1/tx_info -H 'content-type: application/json' \
  -d '{"_tx_hashes":["c4fcd2e38ef1d6f4c3785ef69e23f66693165c5d39733cb39dd2a5935f9f3f49"]}'
```

The first shows `"balance":"147073110"`. The second shows the 10 ADA output to the payee `addr_test1vrmke3wn0c52vyp9798s4gcgpvd2s8tcdv9wqxp2lsyzl7qdeatc3`.

## Tests

Counted from a run of each suite on Windows, one row per component. 127 of the 128 off-chain tests ran there, since the devnet test skips.

| Component | Tests |
|---|---|
| Aiken (`on-chain/`) | 77, of which 10 are property tests |
| Off-chain (`off-chain/`) | 128, one of which is the devnet end-to-end test and runs only against a devnet |
| Agent (`agent/`) | 37 |
| Dashboard unit tests (`frontend/`) | 86 |
| Dashboard browser smoke (`frontend/smoke/`) | 4 |
| Devnet (`devnet/`) | 3 scripts: the smoke test against a live devnet, and two shell tests of its helper scripts. CI runs them all |

Each attack below has a test that expects a refusal. The Aiken tests are in `on-chain/lib/agentspend/logic.test.ak` unless a file is named. Signatures in those are mocked, so the forged-signature and swapped-payee rows also name tests with real Ed25519 signatures.

| Attack | Negative test |
|---|---|
| Forged signature | `fail_pays_with_a_forged_signature` (a well-formed signature by the wrong key) in `on-chain/validators/invoice_mandate.test.ak` (real signatures), and `fail_forged_signature` |
| Replay | `fail_replayed_nonce` |
| Swapped payee | `fail_pays_a_swapped_payee_under_the_original_signature` in `on-chain/validators/invoice_mandate.test.ak` (real signatures, payee changed after signing), and `fail_payment_to_another_address` |
| Over the cap | `fail_over_the_per_invoice_cap` |
| Wrong account | `fail_wrong_account` |
| Frozen account | `fail_frozen` |
| Fee drain | "refuses a payment whose network fee is above the fee cap" in `off-chain/src/account.ledger.test.ts`: a valid invoice built with a 6 ADA fee against a 5 ADA cap is refused by the real validators, and the same invoice at 4 ADA is built. A fee within the cap is allowed, see the known limits. The cap is the ContractsLibrary script, reused unchanged. `fail_extra_lovelace_leaves_the_wallet` shows that value beyond the invoices and the fee cannot leave |

The agent tests in `agent/test/sim.test.ts` also send the overpay, forged supplier, replay, expired invoice, swapped payee, prompt-injection and needs-co-signature invoices through the real validators and expect each refusal. The injection invoice is signed by an unapproved key and carries a memo that asks the agent to pay a new address, so it is refused by the same supplier rule as the forged supplier. Those seven invoices break six rules.

## Security model and known limits

The owner controls the supplier list, the caps and the freeze. The agent holds one key. It can sign payouts and has no other power. No invoice is payable without a registered supplier's signature, and each invoice pays once.

Known limits:

- Nonces rise strictly per supplier. If the agent pays a later invoice first, every earlier invoice of that supplier becomes unpayable. This is a denial, not a theft, and the supplier signs a new invoice with a higher nonce.
- A supplier keeps its own key. A leaked supplier key lets its holder invoice, in that supplier's one asset, up to the supplier's per-invoice and per-period caps (the owner co-signs above the threshold) until the owner zeroes those caps or freezes the account.
- The owner key sets the suppliers, caps and freeze flag, and can close the account. Guard it like any treasury key.
- The agent key can sign only payments, but a jailbroken agent or a stolen agent key can keep the small ADA that rides with each token invoice. The period limit bounds it.
- The history in the dashboard and the CLI lists a receipt only when the transaction that made it carries a Pay redeemer naming the same invoice: account, supplier, nonce, payee, asset and amount. Outputs with the same receipt to one payee count as one payment, and the payee must hold at least the amount. A receipt-shaped output with no matching redeemer is left out. The list is a convenience, not a proof. Suppliers should still make the check in [Who signs](#who-signs-and-how-the-invoice-reaches-the-agent).
- Each account locks about 87.6 ADA for good. Its scripts sit in reference UTxOs at an always-fail address, so nobody can spend them or take the scripts away.
- A freeze takes effect only once its transaction lands. A payment already in the mempool can still go through.
- Cost grows quadratically with the number of invoices in one transaction, so keep batches small.
- ContractsLibrary is pre-release and not audited, and its Aiken and npm versions are pinned. `invoice_mandate` is not audited either.
- The dashboard's provider key is compiled into the browser bundle and anyone who opens the page can read it. Use a key made for preprod only.
- The agent wallet needs ADA of its own for fees and collateral.
- Within the cap, a jailbroken agent or a stolen agent key can spend up to the fee cap (5 ADA by default) in network fees on each invoice it pays.

## Team

AgentSpend Labs is Aurelio Amoroso, working solo.

## Licence

Apache-2.0, see `LICENSE`.
