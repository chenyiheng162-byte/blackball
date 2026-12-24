// One full round on a real launchpad: launch, earn tax, take seats, block one ask in secret, let the next one through.
// `testnet.mjs` runs it on BSC testnet and `test/fork.test.mjs` on a local fork of it, so what is rehearsed is what runs.
import { readFileSync } from 'node:fs';
import {
  encodeAbiParameters, encodeDeployData, encodePacked, formatUnits, getContractAddress, keccak256, maxUint256,
  parseAbi, parseEther as eth, parseEventLogs, parseUnits, toHex, zeroAddress, zeroHash,
} from 'viem';
import poseidonSolidity from 'poseidon-solidity';
import { groupOf, makeBall, pathOf, seatIdentity } from '../src/table.mjs';

const file = (path) => JSON.parse(readFileSync(new URL(`../artifacts/${path}`, import.meta.url)));
const own = (path) => file(`contracts/${path}.sol/${path.split('/').pop()}.json`);
const zk = {
  wasm: new URL('../web/zk/semaphore-20.wasm', import.meta.url).pathname,
  zkey: new URL('../web/zk/semaphore-20.zkey', import.meta.url).pathname,
};

export const FLAP = {
  portal: '0x000042108465206185A077Edc3F3fd2b49060000',
  tokenImpl: '0x7777c57ff7dc441c1715b2e36fa581c48B782222',
  // Flap's own test dollar. Anyone can mint it.
  dollar: '0x190C989D5665a0e404B444b53CAE9AbCfb600157',
  router: '0xc9D63ddCB9549578057EAB6A83a543DdFEE2b8c3',
};
const WBNB = '0xae13d989daC2f0dEbFf460aC112a837C89BAa7cd';
const FORWARD_VAULT = keccak256(toHex('SafuSkill.ForwardVault.v1'));

const erc20 = parseAbi([
  'function mint(address,uint256)', 'function approve(address,uint256) returns (bool)',
  'function balanceOf(address) view returns (uint256)', 'function allowance(address,address) view returns (uint256)',
  'function totalSupply() view returns (uint256)', 'function deposit() payable',
]);
const router = parseAbi([
  'function swapExactTokensForTokensSupportingFeeOnTransferTokens(uint256,uint256,address[],address,uint256)',
]);
const taxToken = parseAbi(['function taxProcessor() view returns (address)']);
const processor = parseAbi([
  'function dispatch()', 'function feeQuoteBalance() view returns (uint256)', 'function marketQuoteBalance() view returns (uint256)',
  'function pendingDividendQuoteTokenBalance() view returns (uint256)', 'function lpQuoteBalance() view returns (uint256)',
]);

const SEAT = eth('1000');
export const HOLDERS = ['h1', 'h2', 'h3', 'h4', 'h5'];
const OBJECTORS = ['h2', 'h3', 'h5'];
const TERMS = [{ type: 'tuple', components: ['address', 'uint256', 'uint32', 'uint32', 'uint32', 'uint96'].map((type) => ({ type })) }];
const termsData = (o) => encodeAbiParameters(TERMS, [[o.payee, o.seat, o.balls, o.wait, o.wait, o.tip]]);

/**
 * @typedef {object} Ctx
 * @prop {(address, abi, fn, args?) => Promise<any>} read
 * @prop {(label: string, who: string, request: object) => Promise<any>} tx sends once per label, returns the receipt
 * @prop {(timestamp: number) => Promise<void>} until
 * @prop {Record<string, string>} who addresses by role
 * @prop {(who: string, message: string) => Promise<string>} sign
 * @prop {(address) => Promise<boolean>} hasCode
 * @prop {(key: string, value: any) => void} note
 * @prop {object} notes everything noted so far
 * @prop {(label: string) => boolean} done whether a transaction was already sent
 * @prop {() => Promise<number>} now the chain's time
 * @prop {number} wait seconds of notice, and of ballot
 */

const deploy = async (ctx, label, artifact, args = []) => {
  let { bytecode } = artifact;
  if (Object.keys(artifact.linkReferences ?? {}).length) {
    const { address } = poseidonSolidity.PoseidonT3;
    if (!await ctx.hasCode(address)) throw new Error('PoseidonT3 is not on this chain');
    bytecode = bytecode.replace(/__\$[0-9a-f]{34}\$__/g, address.slice(2).toLowerCase());
  }
  const { contractAddress } = await ctx.tx(label, 'deployer', { data: encodeDeployData({ abi: artifact.abi, bytecode, args }) });
  return contractAddress;
};
const verifierOf = (ctx) => deploy(ctx, 'deploy Semaphore verifier',
  file('@semaphore-protocol/contracts/base/SemaphoreVerifier.sol/SemaphoreVerifier.json'));

/** Flap requires token addresses to end in 7777. */
export function mineSalt(seed) {
  const bytecode = `0x3d602d80600a3d3981f3363d3d373d3d3d363d73${FLAP.tokenImpl.slice(2)}5af43d82803e903d91602b57fd5bf3`;
  for (let i = 0; ; i++) {
    const salt = keccak256(encodePacked(['string', 'uint256'], [seed, BigInt(i)]));
    if (getContractAddress({ opcode: 'CREATE2', from: FLAP.portal, salt, bytecode }).endsWith('7777')) return salt;
  }
}

export async function flapRound(ctx) {
  const portalAbi = own('flap/vendor/IPortal').abi;
  const vaultAbi = own('flap/BlackballFlapVault').abi;
  const factory = await deploy(ctx, 'deploy BlackballFlapVaultFactory', own('flap/BlackballFlapVaultFactory'), [await verifierOf(ctx), ctx.wait]);
  ctx.note('factory', factory);

  // An ordinary launch. All of the creator's tax goes to the vault that our factory makes for this token.
  const pool = eth('3500');
  await ctx.tx('creator: mint test dollars', 'creator', { address: FLAP.dollar, abi: erc20, functionName: 'mint', args: [ctx.who.creator, pool] });
  await ctx.tx('creator: approve Portal', 'creator', { address: FLAP.dollar, abi: erc20, functionName: 'approve', args: [FLAP.portal, pool] });
  const vaultData = termsData({ payee: ctx.who.creator, seat: SEAT, balls: 3, wait: ctx.wait, tip: eth('0.05') });
  const supply = eth('1000000');
  const launched = await ctx.tx('launch through Flap Portal', 'creator', {
    address: FLAP.portal, abi: portalAbi, functionName: 'launchTaxTokenV2', args: [{
      name: 'Blackball Demo', symbol: 'BALL', meta: 'blackball-testnet', totalSupply: supply,
      salt: mineSalt(`blackball ${factory}`), quoteToken: FLAP.dollar, dexId: 0, poolQuote: pool, poolToken: supply,
      buyTaxRate: 300, sellTaxRate: 500, taxDuration: 30 * 86_400, antiFarmerDuration: 86_400,
      feeConfigs: [{ feeType: 4, bps: 10_000, configData: encodeAbiParameters(
        [{ type: 'tuple', components: [{ type: 'address' }, { type: 'bytes' }] }], [[factory, vaultData]]) }],
      antiSniperMode: 0, exemptWindow: 0, exemptAddrs: [], creatorBuyQuote: 0n, extensionID: zeroHash, extensionData: '0x',
      commissionReceiver: zeroAddress,
    }, { target: 0, strategy: zeroAddress, amount: 0n, configData: '0x' }, { minOutputAmount: 0n, permitData: '0x' }],
  });
  const [{ args: { vault, token } }] = parseEventLogs({ abi: own('flap/BlackballFlapVaultFactory').abi, logs: launched.logs, eventName: 'BlackballVaultCreated' });
  ctx.note('token', token);
  ctx.note('vault', vault);
  const [recorded] = await ctx.read(FLAP.portal, portalAbi, 'getLaunchVault', [token]);
  if (recorded.toLowerCase() !== vault.toLowerCase()) throw new Error('the Portal does not know this vault');

  const swap = async (label, who, from, to, amount) => {
    const at = (await ctx.now()) + 3600;
    return ctx.tx(label, who, {
      address: FLAP.router, abi: router, functionName: 'swapExactTokensForTokensSupportingFeeOnTransferTokens',
      args: [amount, 0n, [from, to], ctx.who[who], BigInt(at)],
    });
  };
  for (const h of HOLDERS) {
    await ctx.tx(`${h}: mint test dollars`, h, { address: FLAP.dollar, abi: erc20, functionName: 'mint', args: [ctx.who[h], eth('20')] });
    await ctx.tx(`${h}: approve router`, h, { address: FLAP.dollar, abi: erc20, functionName: 'approve', args: [FLAP.router, maxUint256] });
    await swap(`${h}: buy from the pool`, h, FLAP.dollar, token, eth('20'));
  }

  // Trade until the token has turned its tax into dollars, then pass it on.
  const proc = await ctx.read(token, taxToken, 'taxProcessor');
  await ctx.tx('trader: mint test dollars', 'deployer', { address: FLAP.dollar, abi: erc20, functionName: 'mint', args: [ctx.who.deployer, eth('6000')] });
  await ctx.tx('trader: approve dollars', 'deployer', { address: FLAP.dollar, abi: erc20, functionName: 'approve', args: [FLAP.router, maxUint256] });
  await ctx.tx('trader: approve token', 'deployer', { address: token, abi: erc20, functionName: 'approve', args: [FLAP.router, maxUint256] });
  await swap('trader: buy 0', 'deployer', FLAP.dollar, token, eth('3000'));
  const liquidated = async () => (await Promise.all(['feeQuoteBalance', 'marketQuoteBalance', 'pendingDividendQuoteTokenBalance', 'lpQuoteBalance']
    .map((f) => ctx.read(proc, processor, f)))).some((x) => x > 0n);
  for (let i = 1; !ctx.done('dispatch tax to the vault') && !await liquidated(); i++) {
    if (i > 40) throw new Error('the token never liquidated its tax');
    await swap(`trader: sell ${i}`, 'deployer', token, FLAP.dollar, (await ctx.read(token, erc20, 'balanceOf', [ctx.who.deployer])) * 3n / 10n);
    if (await liquidated()) break;
    await swap(`trader: buy ${i}`, 'deployer', FLAP.dollar, token, (await ctx.read(FLAP.dollar, erc20, 'balanceOf', [ctx.who.deployer])) * 3n / 10n);
  }
  await ctx.tx('dispatch tax to the vault', 'poster', { address: proc, abi: processor, functionName: 'dispatch', args: [] });

  return ballots(ctx, { vault, vaultAbi, token, asset: FLAP.dollar });
}

/**
 * @param {{ core: string, tools: string, presetId: bigint, coreAbi: any[], toolsAbi: any[] }} of an OpenFour deployment whose signer is `deployer`
 */
export async function openFourRound(ctx, of) {
  const vaultAbi = own('openfour/BlackballTaxVault').abi;
  const template = await deploy(ctx, 'deploy BlackballTaxVault template', own('openfour/BlackballTaxVault'), [await verifierOf(ctx), ctx.wait, WBNB]);
  ctx.note('template', template);

  const schemas = await ctx.read(of.tools, of.toolsAbi, 'getPresetEncodeSchemas', [of.presetId]);
  const inner = termsData({ payee: ctx.who.creator, seat: SEAT, balls: 3, wait: ctx.wait, tip: eth('0.00002') });
  const form = {
    founder: ctx.who.creator, buyFeeRate: '500', sellFeeRate: '500', rateFounder: '100', rateHolder: '0', rateBurn: '0', rateLiquidity: '0',
    minShare: '10000', taxVaultTypeId: FORWARD_VAULT,
    taxVaultInitParams: encodeAbiParameters([{ type: 'tuple', components: [{ type: 'address' }, { type: 'bytes' }] }], [[template, inner]]),
  };
  const params = (schema) => {
    if (!schema.params.length) return '0x';
    const values = schema.params.map((p) => {
      const raw = String(form[p.name] ?? p.defaultValue ?? '').trim();
      if (p.abiType === 'bool') return raw === 'true' || raw === '1';
      if (p.abiType === 'address') return raw || zeroAddress;
      if (p.abiType === 'string') return raw;
      if (p.abiType === 'bytes32') return raw || zeroHash;
      if (p.abiType === 'bytes') return raw || '0x';
      return Number(p.decimals) > 0 ? parseUnits(raw || '0', Number(p.decimals)) : BigInt(raw || '0');
    });
    return encodeAbiParameters([{ type: 'tuple', components: schema.params.map((p) => ({ type: p.abiType })) }], [values]);
  };
  const args = [
    BigInt(template), of.presetId, BigInt((await ctx.now()) + 3600), 0n, 0n, false, zeroAddress,
    ['Blackball Demo', 'BALL', '', eth('1000000'), eth('800000'), eth('0.1'), WBNB, zeroHash, ...schemas.map(params)],
  ];
  const createArgs = encodeAbiParameters([{ type: 'tuple', components: [
    ...['uint256', 'uint256', 'uint256', 'uint256', 'uint256', 'bool', 'address'].map((type) => ({ type })),
    { type: 'tuple', components: ['string', 'string', 'string', 'uint256', 'uint256', 'uint256', 'address', 'bytes32',
      'bytes', 'bytes', 'bytes', 'bytes', 'bytes', 'bytes'].map((type) => ({ type })) },
  ] }], [args]);
  // On Four.meme its backend signs this. Here the signer is ours, because the Core is our own copy.
  const digest = keccak256(encodePacked(['string', 'uint256', 'address', 'bytes32'],
    ['createOpenFourToken', 97n, ctx.who.creator, keccak256(createArgs)]));
  const created = await ctx.tx('create the token through OpenFour Core', 'creator', {
    address: of.core, abi: of.coreAbi, functionName: 'createToken', args: [createArgs, await ctx.sign('deployer', { raw: digest })],
  });
  const [{ args: { token } }] = parseEventLogs({ abi: of.coreAbi, logs: created.logs, eventName: 'TokenCreated' });
  // ForwardVault announces the clone it made of our template.
  const [{ args: { clonedVault: vault }, address: forwardVault }] = parseEventLogs({
    abi: parseAbi(['event VaultCloned(address indexed template, address indexed clonedVault)']), logs: created.logs,
  });
  ctx.note('token', token);
  ctx.note('forwardVault', forwardVault);
  ctx.note('vault', vault);

  // Holders buy on the bonding curve. Each buy pays 5% tax. Anyone can then have the token pass the tax on.
  for (const h of [...HOLDERS, 'deployer']) {
    const spend = h === 'deployer' ? eth('0.03') : eth('0.003');
    await ctx.tx(`${h}: wrap test BNB`, h, { address: WBNB, abi: erc20, functionName: 'deposit', args: [], value: spend });
    await ctx.tx(`${h}: approve Core`, h, { address: WBNB, abi: erc20, functionName: 'approve', args: [of.core, maxUint256] });
    await ctx.tx(`${h}: buy on the curve`, h, { address: of.core, abi: of.coreAbi, functionName: 'buyByBudget', args: [token, spend, 0n, 0n, '0x'] });
  }
  if ((await ctx.read(token, parseAbi(['function feeAccumulated() view returns (uint256)']), 'feeAccumulated')) >= eth('0.001')) {
    await ctx.tx('pass the tax on', 'poster', { address: token, abi: parseAbi(['function dispatchTax()']), functionName: 'dispatchTax', args: [] });
  }
  return ballots(ctx, { vault, vaultAbi, token, asset: null });
}

/** The part that is ours, the same on both launchpads. */
async function ballots(ctx, { vault, vaultAbi, token, asset }) {
  const read = (fn, args) => ctx.read(vault, vaultAbi, fn, args);
  const call = (label, who, functionName, args = []) => ctx.tx(label, who, { address: vault, abi: vaultAbi, functionName, args });
  // Notes survive a restart; the balance will have moved on by then.
  if (!ctx.notes.taxReceived) ctx.note('taxReceived', formatUnits(await read('pot'), 18));
  const earned = parseUnits(ctx.notes.taxReceived, 18);
  if (earned === 0n) throw new Error('no tax reached the vault');

  const secrets = {};
  for (const h of HOLDERS) {
    secrets[h] = await seatIdentity((m) => ctx.sign(h, m), vault, 97);
    await ctx.tx(`${h}: approve one seat`, h, { address: token, abi: erc20, functionName: 'approve', args: [vault, SEAT] });
    await call(`${h}: take a seat`, h, 'takeSeat', [secrets[h].commitment]);
  }

  // First ask: nearly everything. Three of five object, and one wallet that holds nothing posts all three balls.
  const big = earned * 9n / 10n;
  const small = earned / 10n;
  await call('creator asks for 90%', 'creator', 'ask', [big, 'Marketing. Trust me.']);
  let ask = await read('getAsk', [1n]);
  await ctx.until(Number(ask.ballotOpens));
  for (const h of OBJECTORS) {
    if (ctx.done(`black ball from one of the seats (${OBJECTORS.indexOf(h) + 1})`)) continue;
    const group = groupOf(await read('table', [0n, 1000n]));
    const ball = await makeBall(secrets[h], group, await read('scope', [1n]), zk);
    await call(`black ball from one of the seats (${OBJECTORS.indexOf(h) + 1})`, 'poster', 'blackball', [ball.nullifier, ball.proof]);
  }
  ask = await read('getAsk', [1n]);
  if (!ask.blocked) throw new Error('three balls did not block the ask');
  if (!ctx.notes.blocked) ctx.note('blocked', { amount: formatUnits(big, 18), balls: ask.balls, seats: ask.seats, potAfter: formatUnits(await read('pot'), 18) });

  // Second ask: a tenth. Nobody objects. Anyone can have it paid.
  await ctx.until(Number(await read('nextAskAt')));
  await call('creator asks for 10%', 'creator', 'ask', [small, 'Audit fee, invoice linked.']);
  ask = await read('getAsk', [2n]);
  await ctx.until(Number(ask.ballotCloses));
  const paid = await call('pay the second ask', 'poster', 'pay');
  const [event] = parseEventLogs({ abi: vaultAbi, logs: paid.logs, eventName: 'AskPaid' });
  if (event.args.amount !== small) throw new Error('wrong amount paid');
  if (!ctx.notes.paid) ctx.note('paid', { amount: formatUnits(small, 18), potAfter: formatUnits(await read('pot'), 18) });

  // h1 leaves and gets every token back.
  const group = groupOf(await read('table', [0n, 1000n]));
  await call('h1: leave the seat', 'h1', 'leaveSeat', [0n, pathOf(group, 0)]);
  return { vault, token, asset, earned, big, small, vaultAbi };
}
