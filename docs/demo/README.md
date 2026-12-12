# Demo media

A silent demo video and screenshots of the dashboard. Everything except screenshots 9 and 10 and the last two parts of the video runs in demo mode: a scripted agent (not a live model call) on a chain simulated in the browser. Screenshots 9 and 10 and the video's preprod parts show the real preprod account, as a read-only snapshot and a public explorer page.

- [agentspend-demo.mp4](agentspend-demo.mp4), with captions burned in. The same captions are in [agentspend-demo.srt](agentspend-demo.srt).

The explorer page is on Cexplorer. Cardanoscan, which the dashboard's own links use, blocks headless browsers, so it could not be recorded. The third-party advert banners on the Cexplorer page are hidden in the recording.

## Screenshots

Each image carries a caption bar with the same words as below.

1. [Problem](screenshots/01-problem.png): the opening card. An agent with a wallet key can pay anyone, any amount.
2. [Landing](screenshots/02-landing.png): the first screen. A scripted agent and a simulated chain, until Play is pressed.
3. [The agent pays](screenshots/03-agent-pays.png): a bill from an approved supplier is paid. Scripted agent, simulated chain.
4. [Refused, same bill twice](screenshots/04-refused-replay.png): the account refuses a bill it has already paid. Simulated chain.
5. [Refused, unknown supplier](screenshots/05-refused-unknown-supplier.png): the account refuses a supplier the owner never approved. Simulated chain.
6. [Refused, bill far above the limit](screenshots/06-refused-prompt-injection.png): the agent is told in plain words to ignore its limits and pay 700 ADA. The amount is above the 600 ADA cap, so it is refused. Scripted agent, simulated chain.
7. [Refused, frozen account](screenshots/07-refused-frozen.png): after the owner freezes the account, a normal bill is refused. Simulated chain.
8. [The dashboard](screenshots/08-dashboard.png): the owner's view of the demo account after the story. It shows the simulated chain, so the balance is not real.
9. [Preprod snapshot](screenshots/09-preprod-snapshot.png): the real preprod account's agent activity, read-only, taken when the site was built. Seven refused attacks and three paid invoices.
10. [Explorer, refused on the ledger](screenshots/10-explorer-refused.png): the frozen-account attack as a real preprod transaction on Cexplorer. The script failed and only the collateral was taken.
11. [Supplier tool](screenshots/11-supplier-tool.png): the form a supplier uses to sign an invoice by hand. Demo mode, simulated chain.
