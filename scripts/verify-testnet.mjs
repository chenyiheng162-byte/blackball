// Checks the recorded testnet rounds against the chain itself. Reads only: no wallet, no key, nothing is sent.
//   npm run verify:testnet        (RPC_URL=… to use another BSC testnet node)
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createPublicClient, formatUnits, getAddress, http, parseAbi, parseEventLogs } from 'viem';
import { bscTestnet } from 'viem/chains';

const node = createPublicClient({ chain: bscTestnet, transport: http(process.env.RPC_URL ?? 'https://bsc-testnet-rpc.publicnode.com', { timeout: 30_000, retryCount: 5, retryDelay: 1_000 }) });
const vaultAbi = parseAbi([
  'event SeatTaken(uint256 indexed index, address indexed holder, uint256 commitment)',
  'event Blackballed(uint256 indexed id, uint32 balls, uint256 nullifier)',
  'event AskBlocked(uint256 indexed id, uint32 strikes, uint64 nextAskAt)',
  'event AskPaid(uint256 indexed id, uint256 amount)',
  'function askCount() view returns (uint256)',
]);

for (const name of ['flap', 'openfour']) {
  const run = JSON.parse(readFileSync(new URL(`../docs/evidence/${name}-testnet.json`, import.meta.url)));
  const wallets = Object.fromEntries(Object.entries(run.wallets).map(([k, a]) => [k, getAddress(a)]));
  const events = [];
  const sentBy = [];
  for (const [label, t] of Object.entries(run.tx)) {
    const r = await node.getTransactionReceipt({ hash: t.hash });
    assert.equal(r.status, 'success', `${name}, ${label}`);
    assert.equal(getAddress(r.from), wallets[t.from], `${name}, ${label}: sender`);
    const own = r.logs.filter((l) => getAddress(l.address) === getAddress(run.vault));
    for (const e of parseEventLogs({ abi: vaultAbi, logs: own })) events.push({ ...e, from: getAddress(r.from) });
    sentBy.push(getAddress(r.from));
  }
  const of = (eventName) => events.filter((e) => e.eventName === eventName);
  const holders = of('SeatTaken').map((e) => getAddress(e.args.holder));
  const balls = of('Blackballed');
  assert.equal(holders.length, run.blocked.seats, 'seats taken');
  assert.equal(balls.length, run.blocked.balls, 'balls dropped');
  assert.equal(new Set(balls.map((e) => e.args.nullifier)).size, balls.length, 'each ball has its own one-time code');
  for (const b of balls) assert.ok(!holders.includes(b.from), 'no ball was posted by a wallet that holds a seat');
  assert.equal(of('AskBlocked').length, 1, 'one ask blocked');
  assert.equal(of('AskBlocked')[0].args.id, 1n);
  const paid = of('AskPaid');
  assert.equal(paid.length, 1, 'one ask paid');
  assert.equal(formatUnits(paid[0].args.amount, 18), run.paid.amount, 'amount paid');
  assert.ok(await node.getCode({ address: run.vault }), 'the vault has code');
  const asks = await node.readContract({ address: run.vault, abi: vaultAbi, functionName: 'askCount' });
  console.log(`${name}: ${sentBy.length} transactions succeeded; ${holders.length} seats, ${balls.length} balls from a wallet with no seat, ask 1 blocked, ${run.paid.amount} paid on ask 2; asks on the vault today: ${asks}`);
}
console.log('ok: the recorded rounds match BSC testnet. All wallets in them are ours.');
