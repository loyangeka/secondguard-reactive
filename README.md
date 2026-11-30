# SecondGuard — a reactive stop-loss that fires in about a second

**Track: Every Second Counts — Reactive Omni Buildathon**

SecondGuard is an autonomous stop-loss / take-profit guard for an on-chain
position. A reactive contract on **Reactive Lasna (Omni)** subscribes to price
events on **Base Sepolia**. The moment a price breaches the guard's threshold,
the reactive contract requests a callback that closes the position on Base
Sepolia — no keeper, no bot, no user transaction, and nobody's server that has
to stay awake. In the live testnet runs below, the full loop — origin event →
reaction on Reactive → callback on Base Sepolia — completed in **1 second**
(stop-loss) and **2 seconds** (take-profit), measured with block timestamps
on-chain.

## Why seconds count

Stop-losses are only useful if they execute while the market is still near
the trigger price. The usual implementations depend on off-chain keepers or
the user's own wallet being online: they poll, they race for block space,
they go down. A reactive contract inverts that — the network itself watches
the event stream and delivers the reaction as a first-class transaction.
Omni's ~1-second blocks with instant finality are what make this practical:
on the previous ~7-second architecture, the same guard would routinely exit
several percent later.

## How it works

```
Base Sepolia                              Reactive Lasna (Omni)              Base Sepolia
┌────────────────┐   PriceUpdated    ┌───────────────────────┐  callback  ┌──────────────────┐
│ MockPriceFeed  │ ────────────────▶ │ SecondGuardReactive   │ ───────────▶ │ SecondGuardVault │
│ (price events) │   event log       │ react(): breach?      │ executeExit  │ (the position)   │
└────────────────┘                   └───────────────────────┘              └──────────────────┘
```

1. `MockPriceFeed` stands in for a market data source. Every `setPrice()`
   emits `PriceUpdated(int256 price, uint256 updatedAt)`. (The reactive
   pattern is source-agnostic — a DEX `Sync`/swap event or an oracle update
   would subscribe exactly the same way.)
2. `SecondGuardReactive` subscribes to that event in its constructor via the
   Omni system contract (`0x8888…8888`). Every matching log arrives at
   `react()` as a reactive transaction paid for from the contract's own
   lREACT balance. In-band prices are counted and ignored; a breach sets a
   one-shot flag and calls `SYSTEM.requestCallbackV_1_0(...)`.
3. `SecondGuardVault` holds the position. Its `executeExit()` can only be
   reached through the chain's callback proxy (`onlyServiceProvider`) and
   only with this guard's address in the callback's first payload slot
   (`onlyCallbackSender`) — a direct call from any EOA or any other reactive
   contract reverts. It records the exit price, the reason, and the latency
   (`block.timestamp − originTimestamp`) on-chain, so the reaction time is
   provable from the destination chain itself.

Safety properties:

- **Authenticated end to end.** The proxy overwrites the first 160 bits of
  the payload with the requesting reactive contract's address; the vault
  checks both the proxy and that address.
- **One-shot.** After firing, the guard stays spent until the owner re-arms
  it for the next position, so a flapping price cannot spam exits (or
  callback fees).
- **Self-funded, debt-aware.** The reactive contract pays for its reactions
  in lREACT; the vault pays for its callbacks in Base Sepolia ETH. Both
  expose `coverDebt()`; a contract in debt receives nothing, by design.

## Deployed contracts (testnet)

| Contract | Chain | Address |
| --- | --- | --- |
| MockPriceFeed | Base Sepolia (84532) | `0x52bA61438099f150F8b5cDb5d1dE5EEc68778e7D` |
| SecondGuardReactive | Reactive Lasna (5318007) | `0xbd476a67871fa811ACA7F0a66267a35Bb463F6d8` |
| SecondGuardVault | Base Sepolia (84532) | `0x131F8B164d582396A2b71b24e05EF33599Ef0B0b` |

Explorers: [Base Sepolia (Basescan)](https://sepolia.basescan.org) ·
[Lasna (Reactscan)](https://lasna-omni.reactscan.net)

Guard configuration: entry 100, stop-loss 80, take-profit 130.

## Evidence — two complete loops, on-chain

### Run 1 — stop-loss (latency: 1 second)

| Step | Tx |
| --- | --- |
| Position opened @100 | `0xe23550d7ddcd167bfc878dc29c241aef3ac2e92459e06e38a9b16bb0bf6fbebf` |
| Price 100 (in band, ignored) | `0xb551f1603091a2f08d67feb353b004bcc64392aba11e1d9953eefefb3d088138` |
| Price 101 (in band, ignored) | `0x79de2c31ecbb73edcd9a6ac1aa81e69ea3222e4a416200308ecb181e1b194c20` |
| **Price 79 — breach** (22:46:25 UTC) | `0x027ea19630f504c9c707ef35925893bdee681aa25dae4fac5288d3f26cad6803` |
| Guard reacts on Lasna (`GuardTriggered`) | `0xc10b35cc3843b6c973727f21c43efc6f1bc5420d5793ce74411bcf117c59b9f1` |
| **Callback closes position (`PositionClosed`)** (22:46:26 UTC) | `0xa6d6ffeb9adbe6a262e0b71480d1afe2635529118fbd7fd0624bdef55af41cac` |

Vault state after run 1: `exitPrice = 79`, `exitReason = 1` (stop-loss),
`lastLatencySeconds = 1`.

### Run 2 — take-profit (latency: 2 seconds)

| Step | Tx |
| --- | --- |
| Guard re-armed + position opened @100 | `0x9d2b4dd520e0c1aaf55d343e132d1838a814626552e17a7a513e457151a4729a` |
| Price 100 (in band, ignored) | `0x09a7ea65bb00b8f60454020c688c3456ab5e76cdc49b08ce2f107f3431636453` |
| **Price 131 — breach** (22:47:43 UTC) | `0x68a0eb51fe65c2b20027744a7e784ed8c19ae8b8a079672ae2f154e6f0af345e` |
| Guard reacts on Lasna (`GuardTriggered`) | `0x05d989874c8ed7169ea371a4fd44f981ddcd0e3f4218c61832f7b65cdd4b6d2e` |
| **Callback closes position (`PositionClosed`)** (22:47:45 UTC) | `0xc80b655144d456368c14f87a58a7bc7268044dde62499f2009191f0a3129e9a8` |

Vault state after run 2: `exitPrice = 131`, `exitReason = 2` (take-profit),
`lastLatencySeconds = 2`. Full machine-readable logs: `demo-run.json`,
`demo-run-tp.json`; all deployment data: `deployments.json`.

## Reproduce it

Prerequisites: Foundry, Node.js 18+, a wallet funded on Base Sepolia
(test ETH) — the Lasna side is funded from the Base Sepolia lREACT faucet
contract (`0x2afaFD298b23b62760711756088F75B7409f5967`, 1 ETH → 100 lREACT)
by the deploy script itself.

```bash
forge install Reactive-Network/reactive-lib-omni
forge build

export KEYSTORE_PATH=/path/to/keystore.json
export KEYSTORE_PASSWORD=…

node script/deploy.mjs   # faucet top-up → feed → reactive → vault → wiring
node script/demo.mjs     # the stop-loss run above, end to end
```

`script/resume.mjs` and `script/demo-tp.mjs` are kept as-is from the build
session: the first deployment attempt was interrupted mid-run by a machine
restart, reconstructed from on-chain nonces, and resumed — the resume script
and the take-profit run are the record of that.

## Implementation notes

- **Omni, not legacy.** The guard uses the current architecture: no RVM,
  subscriptions and callbacks go through the system contract at
  `0x8888…8888`, `react(LogRecord)` is guarded by `onlySystem`, and
  callbacks use `requestCallbackV_1_0`. Base contracts come from the
  official `reactive-lib-omni` library (installed as a dependency, below).
- **Lasna fee floor.** Lasna's Omni nodes reject transactions whose
  priority fee is 0 (`gas tip cap 0, minimum needed 1`) while fee
  estimation suggests exactly 0 — the scripts pin explicit EIP-1559 fees
  for every Lasna transaction.
- **Timestamps, not block counts.** Per the buildathon ground rules, all
  timing (including the latency proof) uses timestamps: Base Sepolia's
  200 ms blocks make block-count timing meaningless.
- **Event shape.** `PriceUpdated` has no indexed parameters, so the
  subscription matches on topic0 alone and `react()` decodes
  `(int256, uint256)` from the log data (`opCode == 1`).

## Layout

```
src/
  MockPriceFeed.sol        origin-chain price event source (Base Sepolia)
  SecondGuardReactive.sol  the reactive guard (Reactive Lasna)
  SecondGuardVault.sol     callback-guarded position (Base Sepolia)
script/
  deploy.mjs               full deployment, in dependency order
  demo.mjs                 stop-loss run (evidence generator)
  demo-tp.mjs              take-profit run (evidence generator)
  resume.mjs               session record: post-restart deployment resume
lib/reactive-lib-omni/     official Reactive Omni Solidity library (dependency, via forge install)
deployments.json           addresses + deployment tx hashes
demo-run.json, demo-run-tp.json   full run logs with timestamps
```

MIT licensed. Built for the Reactive Omni Buildathon on DoraHacks.
