// SecondGuard deployment script (testnet only).
//
// Deploys, in dependency order:
//   1. MockPriceFeed        on Base Sepolia  (origin: price events)
//   2. SecondGuardReactive  on Reactive Lasna (subscribes to the feed; funded with lREACT)
//   3. SecondGuardVault     on Base Sepolia  (destination: receives exit callbacks; funded with ETH)
// then wires the vault into the reactive contract via setRecipient().
//
// Before step 2 it tops the deployer up with lREACT from the Base Sepolia
// faucet contract (1 ETH -> 100 lREACT) if the Lasna balance is empty.
//
// Credentials come from the environment, never from this file:
//   KEYSTORE_PATH      path to an encrypted keystore JSON
//   KEYSTORE_PASSWORD  its password
//
// Usage: node script/deploy.mjs
import fs from "node:fs";
import { ethers } from "ethers";

const BASE_SEPOLIA_RPC = "https://sepolia.base.org";
const LASNA_RPC = "https://lasna-rpc.rnk.dev/";
const BASE_SEPOLIA_FAUCET = "0x2afaFD298b23b62760711756088F75B7409f5967";
const BASE_SEPOLIA_CALLBACK_PROXY = "0x476F44b11F5C942c58f4c8E3d0300E5710743585";

const STOP_LOSS = 80;
const TAKE_PROFIT = 130;

function artifact(name) {
  const a = JSON.parse(fs.readFileSync(`out/${name}.sol/${name}.json`, "utf8"));
  return { abi: a.abi, bytecode: a.bytecode.object };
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
  const deployer = baseWallet.address;
  console.log("deployer:", deployer);
  console.log("base sepolia ETH:", ethers.formatEther(await baseProvider.getBalance(deployer)));
  let lasnaBalance = await lasnaProvider.getBalance(deployer);
  console.log("lasna lREACT:", ethers.formatEther(lasnaBalance));

  // Step 0: lREACT top-up via the Base Sepolia faucet contract.
  if (lasnaBalance === 0n) {
    const faucet = new ethers.Contract(
      BASE_SEPOLIA_FAUCET,
      ["function request(address) external payable"],
      baseWallet
    );
    try {
      const tx = await faucet.request(deployer, { value: ethers.parseEther("0.01") });
      console.log("faucet request tx:", tx.hash);
      await tx.wait();
    } catch (e) {
      console.log("request() failed, trying plain transfer:", e.message.slice(0, 80));
      const tx = await baseWallet.sendTransaction({
        to: BASE_SEPOLIA_FAUCET,
        value: ethers.parseEther("0.01"),
      });
      console.log("faucet transfer tx:", tx.hash);
      await tx.wait();
    }
    for (let i = 0; i < 24 && lasnaBalance === 0n; i++) {
      await sleep(5000);
      lasnaBalance = await lasnaProvider.getBalance(deployer);
    }
    console.log("lasna lREACT after faucet:", ethers.formatEther(lasnaBalance));
    if (lasnaBalance === 0n) throw new Error("lREACT did not arrive");
  }

  const out = { deployer, chainIds: { baseSepolia: 84532, lasna: 5318007 }, txs: {} };

  // Step 1: price feed on Base Sepolia.
  const feedArt = artifact("MockPriceFeed");
  const feed = await new ethers.ContractFactory(feedArt.abi, feedArt.bytecode, baseWallet).deploy();
  await feed.waitForDeployment();
  out.feed = await feed.getAddress();
  out.txs.feedDeploy = feed.deploymentTransaction().hash;
  console.log("MockPriceFeed:", out.feed);

  // Step 2: reactive guard on Lasna, funded with 0.5 lREACT for reactive transactions.
  const rscArt = artifact("SecondGuardReactive");
  const rsc = await new ethers.ContractFactory(rscArt.abi, rscArt.bytecode, lasnaWallet).deploy(
    out.feed,
    STOP_LOSS,
    TAKE_PROFIT,
    { value: ethers.parseEther("0.5") }
  );
  await rsc.waitForDeployment();
  out.reactive = await rsc.getAddress();
  out.txs.reactiveDeploy = rsc.deploymentTransaction().hash;
  console.log("SecondGuardReactive:", out.reactive);

  // Step 3: vault on Base Sepolia, funded with ETH to pay for its callbacks.
  const vaultArt = artifact("SecondGuardVault");
  const vault = await new ethers.ContractFactory(vaultArt.abi, vaultArt.bytecode, baseWallet).deploy(
    BASE_SEPOLIA_CALLBACK_PROXY,
    out.reactive,
    { value: ethers.parseEther("0.005") }
  );
  await vault.waitForDeployment();
  out.vault = await vault.getAddress();
  out.txs.vaultDeploy = vault.deploymentTransaction().hash;
  console.log("SecondGuardVault:", out.vault);

  // Step 4: wire the recipient on the reactive contract.
  const setTx = await rsc.setRecipient(out.vault);
  await setTx.wait();
  out.txs.setRecipient = setTx.hash;
  console.log("setRecipient tx:", setTx.hash);

  fs.writeFileSync("deployments.json", JSON.stringify(out, null, 2));
  console.log("wrote deployments.json");
}

main().catch((e) => {
  console.error("FAILED:", e.message);
  process.exit(1);
});
