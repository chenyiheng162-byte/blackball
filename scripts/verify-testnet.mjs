// Checks the recorded testnet rounds, and the deployed code, against the chain itself. Reads only: no wallet, no key, nothing is sent.
//   npm run verify:testnet        (RPC_URL=… to use another BSC testnet node)
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import poseidonSolidity from 'poseidon-solidity';
import { createPublicClient, formatUnits, getAddress, http, parseAbi, parseEventLogs, slice } from 'viem';
import { bscTestnet } from 'viem/chains';

const { PoseidonT3 } = poseidonSolidity;
const node = createPublicClient({ chain: bscTestnet, transport: http(process.env.RPC_URL ?? 'https://bsc-testnet-rpc.publicnode.com', { timeout: 30_000, retryCount: 5, retryDelay: 1_000 }) });
const vaultAbi = parseAbi([
  'event SeatTaken(uint256 indexed index, address indexed holder, uint256 commitment)',
  'event Blackballed(uint256 indexed id, uint32 balls, uint256 nullifier)',
  'event AskBlocked(uint256 indexed id, uint32 strikes, uint64 nextAskAt)',
  'event AskPaid(uint256 indexed id, uint256 amount)',
  'event Received(address indexed sender, uint256 amount)',
  'event Transfer(address indexed from, address indexed to, uint256 value)',
  'function askCount() view returns (uint256)',
  'function verifier() view returns (address)',
]);

for (const name of ['flap', 'openfour']) {
  const run = JSON.parse(readFileSync(new URL(`../docs/evidence/${name}-testnet.json`, import.meta.url)));
  const wallets = Object.fromEntries(Object.entries(run.wallets).map(([k, a]) => [k, getAddress(a)]));
  const events = [];
  let tax = 0n;
  const sentBy = [];
  for (const [label, t] of Object.entries(run.tx)) {
    const r = await node.getTransactionReceipt({ hash: t.hash });
    assert.equal(r.status, 'success', `${name}, ${label}`);
    assert.equal(getAddress(r.from), wallets[t.from], `${name}, ${label}: sender`);
    const own = r.logs.filter((l) => getAddress(l.address) === getAddress(run.vault));
    for (const e of parseEventLogs({ abi: vaultAbi, logs: own })) events.push({ ...e, from: getAddress(r.from) });
    for (const e of parseEventLogs({ abi: vaultAbi, logs: own, eventName: 'Received' })) tax += e.args.amount;
    sentBy.push(getAddress(r.from));
  }
  // On Flap the tax is a token, and it came in one transfer that another wallet set off. On OpenFour it is native coin, and came with several of ours.
  if (run.taxArrived) {
    const { logs } = await node.getTransactionReceipt({ hash: run.taxArrived.hash });
    for (const e of parseEventLogs({ abi: vaultAbi, logs, eventName: 'Transfer' })) if (getAddress(e.args.to) === getAddress(run.vault)) tax += e.args.value;
  }
  assert.equal(formatUnits(tax, 18), run.taxReceived, `${name}: tax that reached the vault`);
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
  console.log(`${name}: ${sentBy.length} transactions succeeded; ${run.taxReceived} of tax reached the vault; ${holders.length} seats, ${balls.length} balls from a wallet with no seat, ask 1 blocked, ${run.paid.amount} paid on ask 2; asks on the vault today: ${asks}`);
}

/** The code at `address` is what this repository compiles to. Skipped: values that a deployment fills in, and the hash of the
 *  compiler's notes at the very end. It never runs, and changes with how a build groups its files. */
async function sameCode(address, path) {
  const name = path.split('/').at(-1);
  const built = JSON.parse(readFileSync(new URL(`../artifacts/${path}.sol/${name}.json`, import.meta.url)));
  const there = Buffer.from((await node.getCode({ address }) ?? '0x').slice(2), 'hex');
  const filled = [...Object.values(built.immutableReferences ?? {}), ...Object.values(built.deployedLinkReferences ?? {}).flatMap(Object.values)].flat();
  const here = Buffer.from(built.deployedBytecode.slice(2).replace(/__\$\w{34}\$__/g, '0'.repeat(40)), 'hex');
  assert.equal(there.length, here.length, `${name}: code length`);
  // The one library linked in, poseidon-solidity's PoseidonT3: it is deployed with CREATE2, so its address stands for its code.
  for (const { start } of Object.values(built.deployedLinkReferences ?? {}).flatMap(Object.values).flat()) {
    assert.equal(getAddress(`0x${there.subarray(start, start + 20).toString('hex')}`), getAddress(PoseidonT3.address), `${name}: linked library`);
  }
  assert.equal(here.subarray(-53, -43).toString('hex'), 'a2646970667358221220', `${name}: the notes are where they should be`);
  for (const { start, length } of [...filled, { start: here.length - 43, length: 32 }]) { there.fill(0, start, start + length); here.fill(0, start, start + length); }
  assert.ok(there.equals(here), `${name}: code`);
  console.log(`${name} at ${address}: ${here.length} bytes, the same code as this repository compiles to (skipped: ${filled.length} places filled in at deployment, and the metadata hash)`);
}
const evidence = (name) => JSON.parse(readFileSync(new URL(`../docs/evidence/${name}-testnet.json`, import.meta.url)));
const { factory, vault: flapVault } = evidence('flap');
const { template, vault: openfourVault } = evidence('openfour');
const at = (address, signature, functionName) => node.readContract({ address, abi: parseAbi([signature]), functionName });
const beacon = await at(factory, 'function beacon() view returns (address)', 'beacon');
const implementation = await at(beacon, 'function implementation() view returns (address)', 'implementation');
// Where ERC-1967 proxies keep their beacon.
const slot = await node.getStorageAt({ address: flapVault, slot: '0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50' });
assert.equal(getAddress(slice(slot, 12)), beacon, 'the Flap vault runs the code its factory names');
assert.ok((await node.getCode({ address: openfourVault })).includes(template.slice(2).toLowerCase()), 'the OpenFour vault is a clone of the template');
await sameCode(factory, 'contracts/flap/BlackballFlapVaultFactory');
await sameCode(implementation, 'contracts/flap/BlackballFlapVault');
await sameCode(template, 'contracts/openfour/BlackballTaxVault');
for (const vault of [flapVault, openfourVault]) {
  await sameCode(await node.readContract({ address: vault, abi: vaultAbi, functionName: 'verifier' }), '@semaphore-protocol/contracts/base/SemaphoreVerifier');
}
console.log('ok: the recorded rounds and the deployed code match BSC testnet. All wallets in the rounds are ours, except the one that passed on the Flap tax.');
