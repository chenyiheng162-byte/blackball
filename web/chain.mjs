// The wallet and the node, for the pages that use the real chain.
import { createPublicClient, createWalletClient, custom, fallback, getAddress, http } from 'viem';
import { bscTestnet } from 'viem/chains';

export const query = new URLSearchParams(location.search);
// Another node may be named only when it is on this computer: that is how the tests run these pages.
// A page must not take a node address from a link: whoever wrote the link could point it at a node
// that lies about the chain, and the page would show a vault that is not there.
const wanted = query.get('rpc');
export const local = wanted && /^http:\/\/127\.0\.0\.1:\d+\/?$/.test(wanted) ? wanted : undefined;
/** Public nodes for BNB Chain testnet, tried in this order when one does not answer. */
export const NODES = [
  'https://bsc-testnet-rpc.publicnode.com',
  'https://data-seed-prebsc-1-s1.bnbchain.org:8545',
  'https://data-seed-prebsc-2-s1.bnbchain.org:8545',
];
export const node = createPublicClient({
  chain: bscTestnet,
  // Each public node gets 15 s before the next is tried; a refusal from the contract is not retried elsewhere.
  transport: local ? http(local, { timeout: 60_000 }) : fallback(NODES.map((url) => http(url, { timeout: 15_000 })), { retryCount: 0 }),
  batch: { multicall: false },
});
export const wallet = { address: undefined, client: undefined };

/**
 * Whether an error means no node answered, as opposed to the chain answering "no".
 * A contract that reverts, or an address with no contract, is an answer; a failed
 * request, a timeout, or a node returning its own error is not.
 */
export function unreachable(error) {
  const chain = [];
  for (let e = error; e; e = e.cause) chain.push(e);
  if (chain.some((e) => ['ContractFunctionRevertedError', 'ContractFunctionZeroDataError'].includes(e.name)
    || e.data?.errorName || /execution reverted/i.test(e.message ?? ''))) return false;
  return chain.some((e) => ['HttpRequestError', 'TimeoutError', 'WebSocketRequestError', 'SocketClosedError', 'RpcRequestError'].includes(e.name)
    || /failed to fetch|fetch failed|networkerror|load failed/i.test(e.message ?? ''));
}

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
      rpcUrls: NODES, blockExplorerUrls: [bscTestnet.blockExplorers.default.url],
    }]);
    // Adding a chain usually moves the wallet to it, but it need not.
    if (!await there()) await ask('wallet_switchEthereumChain', [{ chainId }]);
  }
}

let listener; // what hears the wallet's account switches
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
  // The button comes back after a disconnect, so this can run again: one listener, not one per press.
  if (listener) window.ethereum.removeListener?.('accountsChanged', listener);
  window.ethereum.on?.('accountsChanged', listener = use);
}

/** Simulate first, so that a refusal costs nothing and comes with its reason. */
export async function send(say, what, address, abi, functionName, args = []) {
  say(`${what}: checking…`);
  const { request } = await node.simulateContract({ account: wallet.address, address, abi, functionName, args });
  say(`${what}: confirm it in your wallet.`);
  const hash = await wallet.client.writeContract(request);
  say(`${what}: waiting for the chain…`);
  let receipt;
  let replaced; // set when the wallet swapped this transaction for one that does something else
  try {
    // A faster copy of the same transaction is still this one; a cancel, or a different one, is not.
    receipt = await node.waitForTransactionReceipt({ hash, onReplaced: (r) => { if (r.reason !== 'repriced') replaced = r.reason; } });
  } catch (e) {
    // It is out already. A bare read error would look like a failure and invite a second purchase or launch.
    throw new Error(`${what}: sent, but the result could not be read (${(e.shortMessage ?? e.message).split('\n')[0]}). It may still go through. Check transaction ${hash} before pressing again.`);
  }
  // The receipt of a cancel says "success" too.
  if (replaced) throw new Error(`${what}: ${replaced === 'cancelled' ? 'cancelled' : 'replaced by another transaction'} in your wallet, so it did not happen.`);
  if (receipt.status !== 'success') throw new Error('the transaction failed');
  return receipt;
}
