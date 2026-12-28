// The Flap factory's refusals, on an empty local chain: the Portal and the Guardian are impersonated.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { decodeErrorResult, decodeEventLog, encodeAbiParameters, parseEther as eth, zeroAddress } from 'viem';
import { FLAP, SUPPLY, launchArgs, termsData } from '../src/flap.mjs';
import { chain } from './chain.mjs';

const GUARDIAN = '0x00004d58290854c5E9880F4b5B1993c6Ad8b0000';
const SEAT = eth('1000');

let c, hub, guardian, creator, stranger, verifier, factory, factoryAbi, vaultAbi, portalAbi;
before(async () => {
  c = await chain();
  [creator, stranger] = c.wallets.map((w) => w.account.address);
  hub = await c.as(FLAP.portal);
  guardian = await c.as(GUARDIAN);
  verifier = (await c.verifier()).address;
  factory = (await c.deploy('flap/BlackballFlapVaultFactory', [verifier, 60])).address;
  factoryAbi = c.abi('flap/BlackballFlapVaultFactory');
  vaultAbi = c.abi('flap/BlackballFlapVault');
  portalAbi = c.abi('flap/vendor/IPortal');
});
after(() => setTimeout(() => process.exit(), 200).unref());

const terms = (over = {}) => ({ payee: creator, seat: SEAT, balls: 2, notice: 60, ballot: 60, ...over });
/** What the Portal hands `newVault`: the launch's own params and its Distribution. */
function params(over = {}, data, quoteToken = FLAP.dollar) {
  const [p, d] = launchArgs({
    factory, name: 'T', symbol: 'T', meta: '', salt: `0x${'11'.repeat(32)}`, buyTax: 300, sellTax: 500, terms: terms(over),
  });
  p.quoteToken = quoteToken;
  if (data) p.feeConfigs[0].configData = encodeAbiParameters(
    [{ type: 'tuple', components: [{ type: 'address' }, { type: 'bytes' }] }], [[factory, data]]);
  const launch = portalAbi.find((f) => f.name === 'launchTaxTokenV2');
  return encodeAbiParameters(launch.inputs.slice(0, 2), [p, d]);
}
let tokens = 0;
const freshToken = () => `0x${(++tokens).toString(16).padStart(40, '0')}`;
const create = (launch, wallet = hub, token = freshToken()) =>
  c.at(factoryAbi, factory, wallet).write.newVault([token, creator, 0, launch]);
/** The local node names only some custom errors, so decode the revert data ourselves. */
const refuses = (promise, error) => assert.rejects(promise, (e) => {
  const data = `${e.message} ${e.details ?? ''}`.match(/return data: (0x[0-9a-f]+)/)?.[1];
  const abi = [...factoryAbi, ...vaultAbi].filter((f) => f.type === 'error');
  const name = data ? decodeErrorResult({ abi, data }).errorName : `${e.message} ${e.details ?? ''}`;
  assert.match(name, new RegExp(error));
  return true;
});
async function made(launch, token) {
  const receipt = await c.sent(create(launch, hub, token));
  for (const log of receipt.logs) {
    try {
      const e = decodeEventLog({ abi: factoryAbi, ...log });
      if (e.eventName === 'BlackballVaultCreated') return e.args.vault;
    } catch {}
  }
  throw new Error('no vault was made');
}

test('only the Portal can make a vault', async () => {
  await refuses(create(params(), c.wallets[1]), 'NotHub');
});

test('a launch is refused when blocking would need more than 5% of the supply', async () => {
  const most = SUPPLY / 20n;
  await refuses(create(params({ seat: most / 2n + 1n })), 'BlockTooExpensive');
  await refuses(create(params({ seat: most + 1n, balls: 1 })), 'BlockTooExpensive');
  const vault = await made(params({ seat: most / 2n }));
  assert.ok(await c.pub.getCode({ address: vault }));
});

test('terms of the wrong size, or that the vault refuses, stop the launch', async () => {
  const good = termsData(terms());
  await refuses(create(params({}, `${good}${'00'.repeat(32)}`)), 'InvalidVaultData');
  await refuses(create(params({}, good.slice(0, -64))), 'InvalidVaultData');
  await refuses(create(params({ balls: 0 })), 'BadTerms');
  await refuses(create(params({ payee: zeroAddress })), 'BadTerms');
});

test('a vault takes its terms only from the factory, and only once', async () => {
  const t = { payee: stranger, seatSize: SEAT, ballsToBlock: 1, notice: 60, ballot: 60 };
  const vault = await made(params());
  await refuses(c.at(vaultAbi, vault).write.initialize([freshToken(), zeroAddress, t]), 'InvalidInitialization');
  const implementation = (await c.deploy('flap/BlackballFlapVault', [verifier, 60])).address;
  await refuses(c.at(vaultAbi, implementation).write.initialize([freshToken(), zeroAddress, t]), 'InvalidInitialization');
  const named = await c.pub.readContract({ abi: vaultAbi, address: vault, functionName: 'factory' });
  assert.equal(named.toLowerCase(), factory.toLowerCase());
});

test('only the Guardian can change the code, and its ask still pays the creator', async () => {
  // An ask reads the token's supply, so this one has to exist.
  const token = await c.deploy('mocks/PlayToken');
  await c.sent(token.write.mint([creator, SUPPLY]));
  const vault = await made(params({}, undefined, zeroAddress), token.address);
  const next = (await c.deploy('flap/BlackballFlapVault', [verifier, 61])).address;
  const upgrade = (wallet) => c.at(factoryAbi, factory, wallet).write.upgradeVaultImplementation([next]);
  await refuses(upgrade(c.wallets[0]), 'NotGuardian');
  await c.sent(upgrade(guardian));
  assert.equal(await c.pub.readContract({ abi: vaultAbi, address: vault, functionName: 'minWait' }), 61);

  await c.sent(c.wallets[0].sendTransaction({ to: vault, value: eth('1') }));
  await refuses(c.at(vaultAbi, vault, c.wallets[1]).write.ask([1n, 'mine']), 'NotPayee');
  await c.sent(c.at(vaultAbi, vault, guardian).write.ask([eth('1'), 'asked by the Guardian']));
  await c.wait(60);
  await c.wait(60);
  const had = await c.pub.getBalance({ address: creator });
  await c.sent(c.at(vaultAbi, vault, c.wallets[1]).write.pay());
  assert.equal(await c.pub.getBalance({ address: creator }) - had, eth('1'));
});
