// What the pages say when the wallet swaps a transaction for another one. A stand-in node: no chain, no browser.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, test } from 'node:test';
import { parseAbi } from 'viem';

const account = `0x${'11'.repeat(20)}`;
const target = `0x${'22'.repeat(20)}`;
const [sent, other] = [`0x${'aa'.repeat(32)}`, `0x${'bb'.repeat(32)}`];
const zero = `0x${'00'.repeat(32)}`;
const tx = (hash, to, input) => ({ hash, from: account, to, input, value: '0x0', nonce: '0x0', gas: '0x5208', gasPrice: '0x1', blockHash: zero, blockNumber: '0x1', transactionIndex: '0x0', type: '0x0', chainId: '0x61', v: '0x0', r: '0x1', s: '0x1' });
let height = 0;
let original; // the call the page asked for
let replacement; // what was mined in its place
const answer = (method, [first]) => ({
  eth_call: () => '0x',
  eth_chainId: () => '0x61',
  eth_blockNumber: () => `0x${(++height).toString(16)}`, // replacement is only looked for when a new block shows up
  eth_getTransactionByHash: () => ({ ...tx(sent, target, original), blockHash: null, blockNumber: null, transactionIndex: null }), // still waiting
  eth_getTransactionReceipt: () => (first === other
    ? { transactionHash: other, status: '0x1', blockNumber: '0x1', blockHash: zero, transactionIndex: '0x0', from: account, to: replacement.to, logs: [], logsBloom: `0x${'00'.repeat(256)}`, gasUsed: '0x5208', cumulativeGasUsed: '0x5208', effectiveGasPrice: '0x1', type: '0x0', contractAddress: null }
    : null),
  eth_getBlockByNumber: () => ({ number: '0x1', hash: zero, timestamp: '0x1', transactions: [replacement] }),
}[method]?.() ?? null);
const server = createServer(async (req, res) => {
  let body = '';
  for await (const x of req) body += x;
  const { id, method, params = [] } = JSON.parse(body);
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id, result: answer(method, params) }));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
after(() => server.close());
globalThis.location = { search: `?rpc=http://127.0.0.1:${server.address().port}` };
const { send, wallet } = await import('../web/chain.mjs');
const { encodeFunctionData } = await import('viem');
const abi = parseAbi(['function takeSeat(uint256)']);
original = encodeFunctionData({ abi, functionName: 'takeSeat', args: [1n] });
wallet.address = account;
wallet.client = { writeContract: async () => sent };
const press = () => send(() => {}, 'Take a seat', target, abi, 'takeSeat', [1n]);

test('a transaction cancelled in the wallet is not reported as done', { timeout: 60_000 }, async () => {
  replacement = tx(other, account, '0x');
  await assert.rejects(press, /cancelled in your wallet, so it did not happen/);
});

test('a sped-up copy of the same transaction still counts', { timeout: 60_000 }, async () => {
  replacement = tx(other, target, original);
  assert.equal((await press()).transactionHash, other);
});
