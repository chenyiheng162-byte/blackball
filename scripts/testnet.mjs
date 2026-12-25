// Runs the round on BSC testnet, one real transaction at a time. Safe to stop and start again: finished steps are kept.
//
//   KEYS_FILE=/path/keys.json node scripts/testnet.mjs flap
//   KEYS_FILE=/path/keys.json OPENFOUR_DEPLOYMENT=/path/fork-deployment.json node scripts/testnet.mjs openfour
//
// KEYS_FILE maps roles to private keys of testnet-only wallets:
//   { "deployer": "0x…", "creator": …, "poster": …, "h1": …, "h2": …, "h3": …, "h4": …, "h5": … }
// Only the deployer needs test BNB; it passes some on. With RPC_URL on 127.0.0.1 this is a rehearsal on a local fork:
// keys are made up and time is skipped.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, formatEther, http, parseAbi, parseEther as eth, toHex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { bscTestnet } from 'viem/chains';
import { flapRound, HOLDERS, openFourRound } from './round.mjs';

const which = process.argv[2];
if (!['flap', 'openfour'].includes(which)) throw new Error('say which: flap or openfour');
const url = process.env.RPC_URL ?? 'https://bsc-testnet-rpc.publicnode.com';
const rehearsal = /^http:\/\/127\.0\.0\.1[:/]/.test(url);
const at = (p) => new URL(`../${p}`, import.meta.url);
const load = (p) => JSON.parse(readFileSync(p));
mkdirSync(at('.testnet'), { recursive: true });
const stateFile = at(`.testnet/${which}${rehearsal ? '-rehearsal' : ''}.json`);
const state = existsSync(stateFile) ? load(stateFile) : { startedAt: new Date().toISOString(), tx: {}, notes: {} };
const save = () => writeFileSync(stateFile, `${JSON.stringify(state, null, 2)}\n`);

const roles = ['deployer', 'creator', 'poster', ...HOLDERS];
if (rehearsal) state.keys ??= Object.fromEntries(roles.map((r) => [r, generatePrivateKey()]));
const keys = rehearsal ? state.keys : load(process.env.KEYS_FILE);
const chain = bscTestnet;
const transport = http(url, { timeout: 60_000, retryCount: 5, retryDelay: 1_000 });
const pub = createPublicClient({ chain, transport, pollingInterval: rehearsal ? 50 : 1_000 });
if (await pub.getChainId() !== 97) throw new Error('this is not BSC testnet');
const wallets = Object.fromEntries(roles.map((r) => [r, createWalletClient({ account: privateKeyToAccount(keys[r]), chain, transport })]));
if (new Set(Object.values(wallets).map((w) => w.account.address)).size !== roles.length) throw new Error('each role needs its own wallet');
const rpc = (method, params) => pub.request({ method, params });
if (rehearsal) await rpc('hardhat_setBalance', [wallets.deployer.account.address, toHex(eth('10'))]);
save();

const ctx = {
  wait: 600,
  notes: state.notes,
  who: Object.fromEntries(roles.map((r) => [r, wallets[r].account.address])),
  read: (address, abi, functionName, args = []) => pub.readContract({ address, abi, functionName, args }),
  now: async () => Number((await pub.getBlock()).timestamp),
  done: (label) => Boolean(state.tx[label]?.block),
  hasCode: async (address) => Boolean(await pub.getCode({ address })),
  sign: (who, message) => wallets[who].signMessage({ message }),
  note: (k, v) => { state.notes[k] = v; save(); },
  until: async (t) => {
    let left = t - await ctx.now();
    if (left <= 0) return;
    console.log(`waiting ${left} s for the vault's clock`);
    if (rehearsal) { await rpc('evm_increaseTime', [toHex(left)]); await rpc('evm_mine', []); }
    while (left > 0) {
      await new Promise((r) => setTimeout(r, rehearsal ? 50 : Math.min(left, 15) * 1_000));
      left = t - await ctx.now();
    }
  },
  tx: async (label, who, request) => {
    const step = state.tx[label];
    if (!step?.hash) {
      // An estimate first: a refusal then costs nothing.
      const gas = request.data || request.to
        ? await pub.estimateGas({ account: wallets[who].account, ...request })
        : await pub.estimateContractGas({ account: wallets[who].account, ...request });
      const send = { ...request, gas: gas * 13n / 10n, gasPrice: 100_000_000n }; // some public nodes quote 0, which strands the transaction
      const hash = await (request.data || request.to ? wallets[who].sendTransaction(send) : wallets[who].writeContract(send));
      state.tx[label] = { hash, from: who };
      save();
    }
    const { hash } = state.tx[label];
    const receipt = await pub.waitForTransactionReceipt({ hash, timeout: 300_000, confirmations: rehearsal ? 1 : 3 });
    if (receipt.status !== 'success') throw new Error(`${label}: reverted, ${hash}. Remove this step from ${stateFile.pathname} to try it again.`);
    if (!step?.block) {
      Object.assign(state.tx[label], { block: Number(receipt.blockNumber), gas: Number(receipt.gasUsed) });
      save();
      console.log(`${label}  ${hash}`);
    }
    return receipt;
  },
};

const [each, creator] = which === 'flap' ? [eth('0.001'), eth('0.003')] : [eth('0.0006'), eth('0.001')];
for (const r of roles.slice(1)) {
  if (!state.tx[`fund ${r}`]) {
    // A fork charges ten times the testnet's gas price.
    const need = (r === 'creator' ? creator : each) * (rehearsal ? 10n : 1n);
    const have = await pub.getBalance({ address: ctx.who[r] });
    if (have < need) await ctx.tx(`fund ${r}`, 'deployer', { to: ctx.who[r], value: need - have });
  }
}
console.log(`deployer has ${formatEther(await pub.getBalance({ address: ctx.who.deployer }))} test BNB`);

if (which === 'flap') await flapRound(ctx);
else {
  const official = load(at('scripts/openfour.json'));
  let of = official;
  if (process.env.OPENFOUR_DEPLOYMENT) {
    const d = load(process.env.OPENFOUR_DEPLOYMENT);
    of = { ...official, core: d.addresses.core, tools: d.addresses.tools, presetId: d.presets.bondingTaxV1 ?? official.presetId };
  }
  const abi = parseAbi(['function signer() view returns (address)', 'function owner() view returns (address)', 'function setSigner(address)']);
  if (rehearsal && !process.env.OPENFOUR_DEPLOYMENT) {
    const owner = await ctx.read(of.core, abi, 'owner');
    await rpc('hardhat_impersonateAccount', [owner]);
    await rpc('hardhat_setBalance', [owner, toHex(eth('1'))]);
    const hash = await createWalletClient({ account: owner, chain, transport }).writeContract({ address: of.core, abi, functionName: 'setSigner', args: [ctx.who.deployer] });
    await pub.waitForTransactionReceipt({ hash });
  }
  if ((await ctx.read(of.core, abi, 'signer')).toLowerCase() !== ctx.who.deployer.toLowerCase()) {
    throw new Error('the deployer is not the signer of this OpenFour Core; set OPENFOUR_DEPLOYMENT to a copy that it owns');
  }
  ctx.note('core', of.core);
  await openFourRound(ctx, { ...of, presetId: BigInt(of.presetId) });
}

if (rehearsal) console.log('rehearsal complete', state.notes);
else {
  const name = which === 'flap' ? 'Flap' : 'Four.meme (our own copy of OpenFour)';
  mkdirSync(at('docs/evidence'), { recursive: true });
  writeFileSync(at(`docs/evidence/${which}-testnet.json`), `${JSON.stringify({
    note: 'BSC testnet. All wallets are ours, so nobody was really anonymous in this run.', startedAt: state.startedAt, wallets: ctx.who, ...state.notes, tx: state.tx,
  }, null, 2)}\n`);
  const file = at('web/deployments.json');
  writeFileSync(file, `${JSON.stringify({
    flapFactory: state.notes.factory ?? load(file).flapFactory, vaults: { ...load(file).vaults, [name]: state.notes.vault },
  }, null, 2)}\n`);
  console.log('complete. Now: npm run web:build');
}
process.exit();
