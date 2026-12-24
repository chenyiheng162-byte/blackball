import { readFileSync } from 'node:fs';
import hre from 'hardhat';
import poseidonSolidity from 'poseidon-solidity';
import { createPublicClient, createWalletClient, custom, encodeDeployData, getAddress, getContract, toHex } from 'viem';
import { bscTestnet } from 'viem/chains';

const { PoseidonT3 } = poseidonSolidity;
// The package ships calldata for a CREATE2 deployer: a 32-byte salt, then the code.
const poseidonCode = `0x${PoseidonT3.data.slice(66)}`;
const ROOT = new URL('../artifacts/', import.meta.url);
export const artifact = (path) => JSON.parse(readFileSync(new URL(path, ROOT)));
const own = (file, name = file.split('/').pop()) => artifact(`contracts/${file}.sol/${name}.json`);

export const zk = {
  wasm: new URL('../web/zk/semaphore-20.wasm', import.meta.url).pathname,
  zkey: new URL('../web/zk/semaphore-20.zkey', import.meta.url).pathname,
};

/** A local chain with ID 97, empty or forked. */
export async function chain(forkUrl) {
  const { provider } = await hre.network.create({
    network: 'local',
    override: forkUrl ? { forking: { url: forkUrl } } : {},
  });
  const transport = custom(provider);
  const pub = createPublicClient({ chain: bscTestnet, transport, pollingInterval: 20, cacheTime: 0 });
  const accounts = await provider.request({ method: 'eth_accounts' });
  const wallets = accounts.map((account) =>
    createWalletClient({ account: getAddress(account), chain: bscTestnet, transport, pollingInterval: 20 }));
  const rpc = (method, ...params) => provider.request({ method, params });

  /** Send, wait, and fail loudly on a revert. */
  const sent = async (hashPromise) => {
    const receipt = await pub.waitForTransactionReceipt({ hash: await hashPromise });
    if (receipt.status !== 'success') throw new Error('transaction reverted');
    return receipt;
  };
  const at = (abi, address, wallet = wallets[0]) => getContract({ abi, address, client: { public: pub, wallet } });

  let poseidon;
  async function deploy(file, args = [], wallet = wallets[0]) {
    const a = own(file);
    let bytecode = a.bytecode;
    if (Object.keys(a.linkReferences ?? {}).length) {
      // PoseidonT3 sits at the same address on every chain. BNB Chain and its testnet already have it.
      if (!poseidon && await pub.getCode({ address: PoseidonT3.address })) poseidon = PoseidonT3.address;
      if (!poseidon) poseidon = (await sent(wallet.sendTransaction({ data: poseidonCode, gas: 15_000_000n }))).contractAddress;
      bytecode = bytecode.replace(/__\$[0-9a-f]{34}\$__/g, poseidon.slice(2).toLowerCase());
    }
    const { contractAddress } = await sent(wallet.sendTransaction({
      data: encodeDeployData({ abi: a.abi, bytecode, args }), gas: 16_000_000n,
    }));
    return at(a.abi, contractAddress, wallet);
  }
  const verifier = async () => {
    const a = artifact('@semaphore-protocol/contracts/base/SemaphoreVerifier.sol/SemaphoreVerifier.json');
    const { contractAddress } = await sent(wallets[0].sendTransaction({ data: a.bytecode, gas: 16_000_000n }));
    return at(a.abi, contractAddress);
  };
  const wait = async (seconds) => {
    await rpc('evm_increaseTime', toHex(seconds));
    await rpc('evm_mine');
  };
  const as = async (address) => {
    await rpc('hardhat_impersonateAccount', address);
    await rpc('hardhat_setBalance', address, toHex(10n ** 20n));
    return createWalletClient({ account: address, chain: bscTestnet, transport, pollingInterval: 20 });
  };
  return { pub, wallets, sent, at, deploy, verifier, wait, as, rpc, abi: (f) => own(f).abi };
}
