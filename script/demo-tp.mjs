// SecondGuard take-profit run: re-arm the guard, open a fresh position,
// print an in-band price (no fire), then rally through the take-profit
// level and watch the guard close the position on its own.
// Evidence saved to demo-run-tp.json.
import fs from "node:fs";
import { ethers } from "ethers";

const BASE_SEPOLIA_RPC = "https://sepolia.base.org";
const LASNA_RPC = "https://lasna-rpc.rnk.dev/";
const D = JSON.parse(fs.readFileSync("deployments.json", "utf8"));
const LASNA_FEES = { maxPriorityFeePerGas: 1_000_000_000n, maxFeePerGas: 200_000_000_000n };

function artifact(name) {
  return JSON.parse(fs.readFileSync(`out/${name}.sol/${name}.json`, "utf8")).abi;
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
  const lasnaWallet = await openWallet(lasnaProvider);

  const feed = new ethers.Contract(D.feed, artifact("MockPriceFeed"), baseWallet);
  const vault = new ethers.Contract(D.vault, artifact("SecondGuardVault"), baseWallet);
  const rscRead = new ethers.Contract(D.reactive, artifact("SecondGuardReactive"), lasnaProvider);
  const rscWrite = new ethers.Contract(D.reactive, artifact("SecondGuardReactive"), lasnaWallet);

  const run = { steps: [] };
  const note = (label, data) => {
    run.steps.push({ label, ...data });
    console.log(label, JSON.stringify(data));
  };

  let tx = await rscWrite.rearm(LASNA_FEES);
  await tx.wait();
  note("rearm()", { tx: tx.hash });

  tx = await vault.openPosition(100);
  await tx.wait();
  note("openPosition(100)", { tx: tx.hash });

  tx = await feed.setPrice(100);
  await tx.wait();
  note("setPrice(100) in band", { tx: tx.hash });

  await sleep(20000);
  note("guard state after in-band price", {
    reactions: Number(await rscRead.reactions()),
    fired: await rscRead.fired(),
    positionOpen: await vault.positionOpen(),
  });

  const lasnaStartBlock = await lasnaProvider.getBlockNumber();
  const baseStartBlock = await baseProvider.getBlockNumber();
  tx = await feed.setPrice(131);
  const originReceipt = await tx.wait();
  const originBlock = await baseProvider.getBlock(originReceipt.blockNumber);
  note("setPrice(131) BREACH TP", { tx: tx.hash, originTimestamp: originBlock.timestamp });

  let closed = false;
  for (let i = 0; i < 36 && !closed; i++) {
    await sleep(5000);
    closed = !(await vault.positionOpen());
    if (i % 3 === 0) console.log(`poll ${i}: positionOpen=${!closed}`);
  }
  if (!closed) throw new Error("position never closed — callback did not arrive");

  const closedEvents = await vault.queryFilter(vault.filters.PositionClosed(), baseStartBlock);
  const triggerEvents = await rscRead.queryFilter(rscRead.filters.GuardTriggered(), lasnaStartBlock);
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
  fs.writeFileSync("demo-run-tp.json", JSON.stringify(run, null, 2));
  console.log("wrote demo-run-tp.json");
}

main().catch((e) => {
  console.error("FAILED:", e.message);
  process.exit(1);
});
