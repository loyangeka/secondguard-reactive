// Resume deployment after the first run was interrupted by a service restart.
// On-chain state verified before writing this: faucet paid 1 lREACT, and
// MockPriceFeed is already deployed on Base Sepolia (CREATE address at nonce 22).
// This script deploys the remaining two contracts and wires them together.
import fs from "node:fs";
import { ethers } from "ethers";

const BASE_SEPOLIA_RPC = "https://sepolia.base.org";
const LASNA_RPC = "https://lasna-rpc.rnk.dev/";
const BASE_SEPOLIA_CALLBACK_PROXY = "0x476F44b11F5C942c58f4c8E3d0300E5710743585";
const FEED = "0x52bA61438099f150F8b5cDb5d1dE5EEc68778e7D";
const STOP_LOSS = 80;
const TAKE_PROFIT = 130;

// Lasna's Omni nodes reject transactions with a zero priority fee
// ("gas tip cap 0, minimum needed 1"), while fee estimation suggests 0.
// Pin explicit EIP-1559 fees for every Lasna transaction.
const LASNA_FEES = {
  maxPriorityFeePerGas: 1_000_000_000n, // 1 gwei
  maxFeePerGas: 200_000_000_000n, // 200 gwei cap; effective price is base + tip
};

function artifact(name) {
  const a = JSON.parse(fs.readFileSync(`out/${name}.sol/${name}.json`, "utf8"));
  return { abi: a.abi, bytecode: a.bytecode.object };
}

async function openWallet(provider) {
  const ks = fs.readFileSync(process.env.KEYSTORE_PATH, "utf8");
  const w = await ethers.Wallet.fromEncryptedJson(ks, process.env.KEYSTORE_PASSWORD);
  return w.connect(provider);
}

async function main() {
  const baseProvider = new ethers.JsonRpcProvider(BASE_SEPOLIA_RPC);
  const lasnaProvider = new ethers.JsonRpcProvider(LASNA_RPC);
  const baseWallet = await openWallet(baseProvider);
  const lasnaWallet = await openWallet(lasnaProvider);
  const deployer = baseWallet.address;
  console.log("deployer:", deployer);
  console.log("lasna lREACT:", ethers.formatEther(await lasnaProvider.getBalance(deployer)));
  console.log("base sepolia ETH:", ethers.formatEther(await baseProvider.getBalance(deployer)));

  const out = {
    deployer,
    chainIds: { baseSepolia: 84532, lasna: 5318007 },
    feed: FEED,
    txs: { feedDeploy: "(nonce 22, first run — interrupted before it could be recorded)" },
  };

  // Reactive guard on Lasna, funded with 0.5 lREACT.
  const rscArt = artifact("SecondGuardReactive");
  const rsc = await new ethers.ContractFactory(rscArt.abi, rscArt.bytecode, lasnaWallet).deploy(
    FEED,
    STOP_LOSS,
    TAKE_PROFIT,
    { value: ethers.parseEther("0.5"), ...LASNA_FEES }
  );
  await rsc.waitForDeployment();
  out.reactive = await rsc.getAddress();
  out.txs.reactiveDeploy = rsc.deploymentTransaction().hash;
  console.log("SecondGuardReactive:", out.reactive, out.txs.reactiveDeploy);

  // Vault on Base Sepolia, funded with ETH to pay for callbacks.
  const vaultArt = artifact("SecondGuardVault");
  const vault = await new ethers.ContractFactory(vaultArt.abi, vaultArt.bytecode, baseWallet).deploy(
    BASE_SEPOLIA_CALLBACK_PROXY,
    out.reactive,
    { value: ethers.parseEther("0.005") }
  );
  await vault.waitForDeployment();
  out.vault = await vault.getAddress();
  out.txs.vaultDeploy = vault.deploymentTransaction().hash;
  console.log("SecondGuardVault:", out.vault, out.txs.vaultDeploy);

  // Wire the recipient on the reactive contract.
  const setTx = await rsc.setRecipient(out.vault, LASNA_FEES);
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
