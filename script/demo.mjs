// SecondGuard end-to-end demo: open a position, print two harmless prices,
// then crash the price through the stop-loss and watch the reactive guard
// close the position on its own. Records every tx hash + block timestamp
// into demo-run.json as submission evidence.
import fs from "node:fs";
import { ethers } from "ethers";

const BASE_SEPOLIA_RPC = "https://sepolia.base.org";
const LASNA_RPC = "https://lasna-rpc.rnk.dev/";
const D = JSON.parse(fs.readFileSync("deployments.json", "utf8"));

function artifact(name) {
  const a = JSON.parse(fs.readFileSync(`out/${name}.sol/${name}.json`, "utf8"));
  return a.abi;
}

async function openWallet(provider) {
  const ks = fs.readFileSync(process.env.KEYSTORE_PATH, "utf8");
  const w = await ethers.Wallet.fromEncryptedJson(ks, process.env.KEYSTORE_PASSWORD);
  return w.connect(provider);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const baseProvider = new ethers.JsonRpcProvider(BASE_SEPOLIA_RPC);
  const lasnaProvider = new ethers.JsonRpcProvider(LASNA_RPC);
  const baseWallet = await openWallet(baseProvider);

  const feed = new ethers.Contract(D.feed, artifact("MockPriceFeed"), baseWallet);
  const vault = new ethers.Contract(D.vault, artifact("SecondGuardVault"), baseWallet);
  const rsc = new ethers.Contract(D.reactive, artifact("SecondGuardReactive"), lasnaProvider);

  const run = { steps: [] };
  const note = (label, data) => {
    run.steps.push({ label, ...data });
    console.log(label, JSON.stringify(data));
  };

  // 1. Open the position at 100 and print the entry price.
  let tx = await vault.openPosition(100);
  await tx.wait();
  note("openPosition(100)", { tx: tx.hash });
  tx = await feed.setPrice(100);
  await tx.wait();
  note("setPrice(100) entry", { tx: tx.hash });

  // 2. A harmless wiggle: 101 stays inside the 80..130 band.
  tx = await feed.setPrice(101);
  await tx.wait();
  note("setPrice(101) inside band", { tx: tx.hash });

  // Give the reactive network a moment, then prove nothing fired.
  await sleep(20000);
  note("guard state after harmless prices", {
    reactions: Number(await rsc.reactions()),
    fired: await rsc.fired(),
    positionOpen: await vault.positionOpen(),
  });

  // 3. Crash through the stop-loss.
  const lasnaStartBlock = await lasnaProvider.getBlockNumber();
  const baseStartBlock = await baseProvider.getBlockNumber();
  tx = await feed.setPrice(79);
  const originReceipt = await tx.wait();
  const originBlock = await baseProvider.getBlock(originReceipt.blockNumber);
  note("setPrice(79) BREACH", { tx: tx.hash, originTimestamp: originBlock.timestamp });

  // 4. Poll for the autonomous exit.
  let closed = false;
  for (let i = 0; i < 36 && !closed; i++) {
    await sleep(5000);
    closed = !(await vault.positionOpen());
    if (i % 3 === 0) console.log(`poll ${i}: positionOpen=${!closed}`);
  }
  if (!closed) throw new Error("position never closed — callback did not arrive");

  const closedEvents = await vault.queryFilter(vault.filters.PositionClosed(), baseStartBlock);
  const triggerEvents = await rsc.queryFilter(rsc.filters.GuardTriggered(), lasnaStartBlock);
  const closedLog = closedEvents[closedEvents.length - 1];
  const closedBlock = await baseProvider.getBlock(closedLog.blockNumber);
  const triggerLog = triggerEvents[triggerEvents.length - 1];
  const triggerBlock = triggerLog ? await lasnaProvider.getBlock(triggerLog.blockNumber) : null;

  run.result = {
    exitPrice: Number(await vault.exitPrice()),
    exitReason: Number(await vault.exitReason()),
    latencySecondsVault: Number(await vault.lastLatencySeconds()),
    originTx: tx.hash,
    originTimestamp: originBlock.timestamp,
    guardTriggeredTx: triggerLog ? triggerLog.transactionHash : null,
    guardTriggeredTimestamp: triggerBlock ? triggerBlock.timestamp : null,
    callbackTx: closedLog.transactionHash,
    callbackTimestamp: closedBlock.timestamp,
    latencySecondsBlocks: closedBlock.timestamp - originBlock.timestamp,
  };
  console.log("RESULT", JSON.stringify(run.result, null, 2));
  fs.writeFileSync("demo-run.json", JSON.stringify(run, null, 2));
  console.log("wrote demo-run.json");
}

main().catch((e) => {
  console.error("FAILED:", e.message);
  process.exit(1);
});
