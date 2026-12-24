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

/** @param {() => any} changed called now and whenever the wallet switches accounts */
export async function connect(changed) {
  if (!window.ethereum) throw new Error('No browser wallet found. You can still try the demo without one.');
  const use = async ([a]) => {
    wallet.address = a && getAddress(a);
    wallet.client = a && createWalletClient({ account: wallet.address, chain: bscTestnet, transport: custom(window.ethereum) });
    await changed();
  };
  const accounts = await window.ethereum.request({ method: 'eth_requestAccounts' });
  if (Number(await window.ethereum.request({ method: 'eth_chainId' })) !== bscTestnet.id) {
    await window.ethereum.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x61' }] });
  }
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
  const receipt = await node.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') throw new Error('the transaction failed');
  return receipt;
}
