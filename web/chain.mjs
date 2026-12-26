// The wallet and the node, for the pages that use the real chain.
import { createPublicClient, createWalletClient, custom, getAddress, http } from 'viem';
import { bscTestnet } from 'viem/chains';

export const query = new URLSearchParams(location.search);
// Another node may be named only when it is on this computer: that is how the tests run these pages.
const wanted = query.get('rpc');
export const local = wanted && /^http:\/\/127\.0\.0\.1:\d+\/?$/.test(wanted) ? wanted : undefined;
export const node = createPublicClient({
  chain: bscTestnet, transport: http(local ?? 'https://bsc-testnet-rpc.publicnode.com', { timeout: 60_000 }), batch: { multicall: false },
});
export const wallet = { address: undefined, client: undefined };

/** Put the wallet on BNB Chain testnet. Many wallets, MetaMask among them, have to be told about it first. */
async function onTestnet() {
  const ask = (method, params) => window.ethereum.request({ method, params });
  const there = async () => Number(await ask('eth_chainId')) === bscTestnet.id;
  if (await there()) return;
  const chainId = `0x${bscTestnet.id.toString(16)}`;
  try {
    await ask('wallet_switchEthereumChain', [{ chainId }]);
  } catch (e) {
    if (e.code === 4001) throw e; // declined
    await ask('wallet_addEthereumChain', [{
      chainId, chainName: bscTestnet.name, nativeCurrency: bscTestnet.nativeCurrency,
      rpcUrls: ['https://bsc-testnet-rpc.publicnode.com'], blockExplorerUrls: [bscTestnet.blockExplorers.default.url],
    }]);
    // Adding a chain usually moves the wallet to it, but it need not.
    if (!await there()) await ask('wallet_switchEthereumChain', [{ chainId }]);
  }
}

/** @param {() => any} changed called now and whenever the wallet switches accounts */
export async function connect(changed) {
  if (!window.ethereum) throw new Error('No browser wallet found. You can still try the demo without one.');
  const use = async ([a]) => {
    wallet.address = a && getAddress(a);
    wallet.client = a && createWalletClient({ account: wallet.address, chain: bscTestnet, transport: custom(window.ethereum) });
    await changed();
  };
  const accounts = await window.ethereum.request({ method: 'eth_requestAccounts' });
  await onTestnet();
  await use(accounts);
  window.ethereum.on?.('accountsChanged', use);
}

/** Simulate first, so that a refusal costs nothing and comes with its reason. */
export async function send(say, what, address, abi, functionName, args = []) {
  say(`${what}: checking…`);
  const { request } = await node.simulateContract({ account: wallet.address, address, abi, functionName, args });
  say(`${what}: confirm it in your wallet.`);
  const hash = await wallet.client.writeContract(request);
  say(`${what}: waiting for the chain…`);
  let receipt;
  try {
    receipt = await node.waitForTransactionReceipt({ hash });
  } catch (e) {
    // It is out already. A bare read error would look like a failure and invite a second purchase or launch.
    throw new Error(`${what}: sent, but the result could not be read (${(e.shortMessage ?? e.message).split('\n')[0]}). It may still go through. Check transaction ${hash} before pressing again.`);
  }
  if (receipt.status !== 'success') throw new Error('the transaction failed');
  return receipt;
}
