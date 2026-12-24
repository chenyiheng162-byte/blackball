// Real launchpads, nothing mocked: a local fork of BSC testnet with Flap's Portal and OpenFour's contracts on it.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { parseAbi, parseEventLogs } from 'viem';
import { FLAP, flapRound, HOLDERS, openFourRound } from '../scripts/round.mjs';
import { chain } from './chain.mjs';

const FORK_URL = process.env.FORK_URL ?? 'https://bsc-testnet-rpc.publicnode.com';
// OpenFour's own developer deployment on testnet, with its real tax token and ForwardVault.
const openfour = JSON.parse(readFileSync(new URL('../scripts/openfour.json', import.meta.url)));

async function forkCtx() {
  const c = await chain(FORK_URL);
  const roles = ['deployer', 'creator', 'poster', ...HOLDERS];
  // Hardhat's own accounts carry code or history on testnet. Use fresh wallets that only this fork knows.
  const { generatePrivateKey, privateKeyToAccount } = await import('viem/accounts');
  const { createWalletClient, custom } = await import('viem');
  const wallets = {};
  for (const r of roles) {
    const account = privateKeyToAccount(generatePrivateKey());
    await c.rpc('hardhat_setBalance', account.address, '0x56bc75e2d63100000');
    wallets[r] = createWalletClient({ account, chain: c.pub.chain, transport: custom({ request: ({ method, params }) => c.rpc(method, ...(params ?? [])) }) });
  }
  const start = await c.pub.getBlockNumber();
  await c.rpc('evm_mine'); // Hardhat runs calls only on blocks of its own when it does not know a chain's hardforks.
  const labels = new Set();
  const notes = {};
  let gas = 0n;
  const ctx = {
    wait: 600, notes,
    who: Object.fromEntries(roles.map((r) => [r, wallets[r].account.address])),
    read: (address, abi, functionName, args = []) => c.pub.readContract({ address, abi, functionName, args }),
    now: async () => Number((await c.pub.getBlock()).timestamp),
    done: () => false,
    hasCode: async (address) => Boolean(await c.pub.getCode({ address })),
    sign: (who, message) => wallets[who].signMessage({ message }),
    note: (k, v) => { notes[k] = v; },
    until: async (t) => {
      const now = await ctx.now();
      if (t > now) await c.wait(t - now);
    },
    tx: async (label, who, request) => {
      assert.ok(!labels.has(label), `label used twice: ${label}`);
      labels.add(label);
      try {
        const hash = request.data
          ? await wallets[who].sendTransaction(request)
          : await wallets[who].writeContract(request);
        const r = await c.sent(Promise.resolve(hash));
        gas += r.gasUsed;
        return r;
      } catch (e) {
        throw new Error(`${label}: ${e.shortMessage ?? e.message}`, { cause: e });
      }
    },
    gas: () => gas,
  };
  return { c, ctx, start };
}
const save = (name, ctx, block) => writeFileSync(new URL(`../docs/evidence/${name}`, import.meta.url), `${JSON.stringify({
  note: 'A local fork of BSC testnet. These contracts and transactions exist on no public chain.', forkedAtBlock: Number(block), gasUsed: Number(ctx.gas()), ...ctx.notes,
}, null, 2)}\n`);
after(() => setTimeout(() => process.exit(), 200).unref());

test('Flap: launch through the Portal, real tax, one ask blocked, one paid', async () => {
  const { ctx, start } = await forkCtx();
  const { vault, vaultAbi } = await flapRound(ctx);
  assert.ok(Number(ctx.notes.blocked.potAfter) > Number(ctx.notes.blocked.amount), 'the money stayed');
  assert.match(await ctx.read(vault, vaultAbi, 'description'), /object in secret; 3 black balls/);
  assert.equal((await ctx.read(vault, vaultAbi, 'vaultUISchema')).vaultType, 'BlackballVault');
  assert.ok(FLAP.portal);
  save('flap-fork.json', ctx, start);
});

test('OpenFour: create through Core, tax arrives through the real ForwardVault, one ask blocked, one paid', async () => {
  const { c, ctx, start } = await forkCtx();
  // Core only accepts tokens approved by its signer. On this fork, make that signer one of our wallets.
  const abi = parseAbi(['function owner() view returns (address)', 'function setSigner(address)']);
  const owner = await c.as(await ctx.read(openfour.core, abi, 'owner'));
  await c.sent(owner.writeContract({ address: openfour.core, abi, functionName: 'setSigner', args: [ctx.who.deployer] }));
  await openFourRound(ctx, { ...openfour, presetId: BigInt(openfour.presetId) });
  assert.ok(Number(ctx.notes.blocked.potAfter) > Number(ctx.notes.blocked.amount), 'the money stayed');
  save('openfour-fork.json', ctx, start);
});
