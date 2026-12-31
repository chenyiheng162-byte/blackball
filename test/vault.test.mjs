import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { Identity } from '@semaphore-protocol/identity';
import { encodeAbiParameters, parseEther as eth, zeroAddress } from 'viem';
import { groupOf, makeBall, pathOf } from '../src/table.mjs';
import { chain, zk } from './chain.mjs';

const DAY = 86_400;
const SEAT = eth('1000');
const TERMS = [{ type: 'tuple', components: [
  { type: 'address' }, { type: 'uint256' }, { type: 'uint32' }, { type: 'uint32' }, { type: 'uint32' },
] }];
const STAGE = { none: 0, notice: 1, ballot: 2, passed: 3, blocked: 4, paid: 5 };

let c, creator, poster, holders, token, wbnb, quote, funder, template, abi;
before(async () => {
  c = await chain();
  [, creator, poster, ...holders] = c.wallets;
  token = await c.deploy('mocks/PlayToken');
  wbnb = await c.deploy('mocks/PlayToken');
  quote = await c.deploy('mocks/PlayToken');
  funder = await c.deploy('mocks/Funder');
  const verifier = await c.verifier();
  template = await c.deploy('openfour/BlackballTaxVault', [verifier.address, 60, wbnb.address]);
  abi = c.abi('openfour/BlackballTaxVault');
  await c.sent(token.write.mint([c.wallets[0].account.address, eth('1000000')]));
  for (const h of holders) await c.sent(token.write.transfer([h.account.address, SEAT * 40n]));
});
after(() => setTimeout(() => process.exit(), 200).unref());

const terms = (over = {}) => {
  const t = { payee: creator.account.address, seat: SEAT, balls: 2, notice: DAY, ballot: 2 * DAY, ...over };
  return encodeAbiParameters(TERMS, [[t.payee, t.seat, t.balls, t.notice, t.ballot]]);
};

async function open(over, asset = wbnb, seatToken = token) {
  const r = await c.sent(funder.write.open([template.address, seatToken.address, asset.address, terms(over)]));
  const address = `0x${r.logs.at(-1).data.slice(26)}`;
  const vault = c.at(abi, address);
  const by = (wallet) => c.at(abi, address, wallet).write;
  const seats = [];
  /** Each holder keeps one identity per seat. */
  const sit = async (wallet, id = new Identity()) => {
    await c.sent(c.at(token.abi, seatToken.address, wallet).write.approve([address, SEAT]));
    await c.sent(by(wallet).takeSeat([id.commitment]));
    seats.push(id);
    return id;
  };
  const table = async (size = 1000n) => groupOf(await vault.read.table([0n, size]));
  const ball = async (id, ask) => makeBall(id, await table(), await vault.read.scope([ask]), zk);
  const drop = (b, wallet = poster) => c.sent(by(wallet).blackball([b.nullifier, b.proof]));
  const fund = (amount) => c.sent(c.wallets[0].sendTransaction({ to: address, value: amount }));
  return { vault, address, by, sit, table, ball, drop, fund, stage: () => vault.read.stage() };
}
const refuses = (promise, error) => assert.rejects(promise, (e) => {
  assert.match(`${e.message} ${e.details ?? ''}`, new RegExp(error));
  return true;
});

describe('money', () => {
  test('an ask nobody objects to is paid, to the payee only, after the ballot', async () => {
    const v = await open();
    await v.fund(eth('5'));
    await refuses(v.by(poster).ask([eth('1'), 'mine']), 'NotPayee');
    await refuses(v.by(creator).ask([eth('5.1'), 'more than it holds']), 'NotEnough');
    await c.sent(v.by(creator).ask([eth('4'), 'listing fee']));
    assert.equal(await v.stage(), STAGE.notice);
    await refuses(v.by(creator).ask([1n, 'second']), 'AskRunning');
    await refuses(v.by(creator).pay(), 'WrongStage');
    await c.wait(DAY);
    assert.equal(await v.stage(), STAGE.ballot);
    await refuses(v.by(creator).pay(), 'WrongStage');
    await c.wait(2 * DAY);
    assert.equal(await v.stage(), STAGE.passed);
    const had = await c.pub.getBalance({ address: creator.account.address });
    await c.sent(v.by(poster).pay());
    assert.equal(await c.pub.getBalance({ address: creator.account.address }) - had, eth('4'));
    await refuses(v.by(poster).pay(), 'WrongStage');
    assert.equal(await v.vault.read.pot(), eth('1'));
  });

  test('terms that price holders out of a veto cannot be used to ask', async () => {
    const v = await open({ seat: eth('25001') });
    await v.fund(eth('1'));
    await refuses(v.by(creator).ask([1n, '']), 'BlockTooExpensive');
  });

  test('bad terms are refused', async () => {
    // The last one is cheap in tokens, yet no crowd could ever drop a million balls.
    for (const bad of [{ payee: zeroAddress }, { seat: 0n }, { balls: 0 }, { balls: 21 }, { seat: 1n, balls: 1_000_000 }, { notice: 59 }, { ballot: 59 }, { notice: 31 * DAY }, { ballot: 31 * DAY }]) {
      await refuses(open(bad), 'BadTerms|reverted');
    }
  });

  test('a vault with no token, its own tax as the seat token, or itself as payee, is refused', async () => {
    await refuses(open({}, wbnb, { address: zeroAddress }), 'BadTerms|reverted');
    await refuses(open({}, token, token), 'BadTerms|reverted');
    const { result: next } = await c.pub.simulateContract({
      address: funder.address, abi: funder.abi, functionName: 'open', account: creator.account,
      args: [template.address, token.address, wbnb.address, terms()],
    });
    await refuses(open({ payee: next }), 'BadTerms|reverted');
    // The same address takes ordinary terms, so it was the payee that was refused.
    assert.equal((await open()).address.toLowerCase(), next.toLowerCase());
  });

  test('ERC-20 tax is held and paid the same way', async () => {
    const v = await open({}, quote);
    await c.sent(quote.write.mint([v.address, eth('7')]));
    await c.sent(v.by(creator).ask([eth('7'), 'dev']));
    await c.wait(3 * DAY);
    await c.sent(v.by(poster).pay());
    assert.equal(await quote.read.balanceOf([creator.account.address]), eth('7'));
    await refuses(v.by(poster).onERC20TaxReceived([quote.address, 1n]), 'NotFunder');
  });

  test('tax in any coin but the launch quote is refused, from the funder and the token alike', async () => {
    const v = await open({}, quote);
    for (const sender of [funder.address, token.address]) {
      const wallet = await c.as(sender);
      await refuses(v.by(wallet).onERC20TaxReceived([wbnb.address, 1n]), 'WrongAsset');
      await c.sent(v.by(wallet).onERC20TaxReceived([quote.address, 1n]));
    }
  });
});

describe('black balls', () => {
  test('enough of them block the ask; a third party posts them and the vault pays nothing', async () => {
    const v = await open();
    await v.fund(eth('5'));
    const ids = [];
    for (let i = 0; i < 4; i++) ids.push(await v.sit(holders[i]));
    await c.sent(v.by(creator).ask([eth('4'), 'marketing']));
    const early = await v.ball(ids[0], 1n);
    await refuses(v.drop(early), 'WrongStage');
    await c.wait(DAY);

    const first = await c.sent(v.by(poster).blackball([early.nullifier, early.proof]));
    assert.equal(await v.stage(), STAGE.ballot);

    // What the chain now holds about that ball names no seat.
    const tx = await c.pub.getTransaction({ hash: first.transactionHash });
    const seen = (tx.input + first.logs.map((l) => l.topics.join('') + l.data).join('')).toLowerCase();
    for (const [i, id] of ids.entries()) {
      assert.ok(!seen.includes(id.commitment.toString(16)), `commitment ${i} leaked`);
      assert.ok(!seen.includes(holders[i].account.address.slice(2).toLowerCase()), `holder ${i} leaked`);
    }

    await refuses(v.drop(early), 'AlreadyDropped');
    const again = await v.ball(ids[0], 1n);
    assert.equal(again.nullifier, early.nullifier, 'a fresh proof from the same seat has the same nullifier');
    await refuses(v.drop({ ...again, nullifier: again.nullifier + 1n }), 'BadProof');

    const had = await c.pub.getBalance({ address: v.address });
    await v.drop(await v.ball(ids[2], 1n));
    assert.equal(await v.stage(), STAGE.blocked);
    assert.equal(await c.pub.getBalance({ address: v.address }), had);
    assert.equal(await v.vault.read.pot(), eth('5'), 'no ball takes anything out');
    await refuses(v.drop(await v.ball(ids[3], 1n)), 'WrongStage');
    await c.wait(9 * DAY);
    await refuses(v.by(creator).pay(), 'WrongStage');

    // A ball counts for one ask. The next one needs a new proof.
    await c.sent(v.by(creator).ask([eth('1'), 'smaller']));
    await c.wait(DAY);
    await refuses(v.drop(early), 'BadProof');
  });

  test('each refusal in a row doubles the wait, and a paid ask takes back only one doubling', async () => {
    const v = await open({ balls: 1 });
    await v.fund(eth('5'));
    const id = await v.sit(holders[0]);
    for (const [ask, days] of [[1n, 3], [2n, 6]]) {
      await c.sent(v.by(creator).ask([eth('1'), '']));
      await c.wait(DAY);
      await v.drop(await v.ball(id, ask));
      await refuses(v.by(creator).ask([eth('1'), '']), 'TooSoon');
      await c.wait(days * DAY - 60);
      await refuses(v.by(creator).ask([eth('1'), '']), 'TooSoon');
      await c.wait(61);
    }
    assert.equal(await v.vault.read.strikes(), 2);
    // Asking for next to nothing, which nobody bothers to block, does not wipe the slate.
    await c.sent(v.by(creator).ask([1n, '']));
    await c.wait(3 * DAY);
    await c.sent(v.by(creator).pay());
    assert.equal(await v.vault.read.strikes(), 1);
  });

  test('the wait stops doubling at 32 times the first, and a long record outlasts one paid ask', async () => {
    const v = await open({ balls: 1 });
    await v.fund(eth('5'));
    const id = await v.sit(holders[0]);
    const block = async (ask) => {
      await c.sent(v.by(creator).ask([eth('1'), '']));
      await c.wait(DAY);
      const { blockNumber } = await v.drop(await v.ball(id, ask));
      const { timestamp } = await c.pub.getBlock({ blockNumber });
      const waits = Number(await v.vault.read.nextAskAt() - timestamp);
      await c.wait(waits + 1);
      return waits / (3 * DAY);
    };
    const waits = [];
    for (let ask = 1n; ask <= 8n; ask++) waits.push(await block(ask));
    assert.deepEqual(waits, [1, 2, 4, 8, 16, 32, 32, 32]);

    await c.sent(v.by(creator).ask([1n, '']));
    await c.wait(3 * DAY);
    await c.sent(v.by(creator).pay());
    assert.equal(await v.vault.read.strikes(), 7);
    assert.equal(await block(10n), 32);
  });

  test('balls from a seat of dust take nothing out of the vault', async () => {
    const v = await open({ seat: 1n, balls: 1 });
    await v.fund(eth('5'));
    const id = await v.sit(holders[0]);
    await c.sent(v.by(creator).ask([1n, '']));
    await c.wait(DAY);
    await v.drop(await v.ball(id, 1n));
    assert.equal(await v.vault.read.pot(), eth('5'));
  });

  test('friendly seats do not dilute the veto', async () => {
    const v = await open();
    await v.fund(eth('5'));
    const a = await v.sit(holders[0]);
    const b = await v.sit(holders[1]);
    for (let i = 2; i < 8; i++) await v.sit(holders[i]);
    await c.sent(v.by(creator).ask([eth('5'), '']));
    await c.wait(DAY);
    await v.drop(await v.ball(a, 1n));
    await v.drop(await v.ball(b, 1n));
    assert.equal(await v.stage(), STAGE.blocked);
  });
});

describe('seats', () => {
  test('taken after the ballot opens, a seat has no say; during it, nobody can leave', async () => {
    const v = await open();
    await v.fund(eth('5'));
    const early = await v.sit(holders[0]);
    await c.sent(v.by(creator).ask([eth('1'), '']));
    await c.wait(DAY);
    const late = await v.sit(holders[1]);
    await refuses(v.drop(await v.ball(late, 1n)), 'BadProof');
    const group = await v.table();
    await refuses(v.by(holders[0]).leaveSeat([0n, pathOf(group, 0)]), 'BallotRunning');

    // The early seat proves against the table as it was when the ballot opened.
    const frozen = await v.table(BigInt((await v.vault.read.getAsk([1n])).size));
    assert.equal((await v.vault.read.getAsk([1n])).root, frozen.root);
    await v.drop(await makeBall(early, frozen, await v.vault.read.scope([1n]), zk));
    assert.equal((await v.vault.read.getAsk([1n])).balls, 1);
  });

  test('leaving returns exactly what was locked and ends the say', async () => {
    const v = await open();
    await v.fund(eth('5'));
    const [w0, w1] = holders;
    const gone = await v.sit(w0);
    const stays = await v.sit(w1);
    const group = await v.table();
    await refuses(v.by(w1).leaveSeat([0n, pathOf(group, 0)]), 'NotYourSeat');
    await refuses(v.by(w1).leaveSeat([1n, pathOf(group, 0)]), 'WrongSiblingNodes|0x|reverted');
    const had = await token.read.balanceOf([w0.account.address]);
    await c.sent(v.by(w0).leaveSeat([0n, pathOf(group, 0)]));
    assert.equal(await token.read.balanceOf([w0.account.address]) - had, SEAT);
    await refuses(v.by(w0).leaveSeat([0n, pathOf(group, 0)]), 'NotYourSeat');
    const now = await v.table();
    assert.equal(now.root, await v.vault.read.tableRoot());
    assert.equal(await v.vault.read.seatsTaken(), 1);

    await c.sent(v.by(creator).ask([eth('1'), '']));
    await c.wait(DAY);
    const scope = await v.vault.read.scope([1n]);
    await refuses(v.drop(await makeBall(gone, group, scope, zk)), 'BadProof');
    await v.drop(await makeBall(stays, now, scope, zk));
  });

  test('one secret holds one seat, and tokens that arrive short buy none', async () => {
    const v = await open();
    const id = await v.sit(holders[0]);
    await refuses(v.sit(holders[1], id), 'LeafAlreadyExists|reverted');
    const cut = await c.deploy('mocks/PlayToken');
    await c.sent(cut.write.mint([holders[0].account.address, SEAT]));
    await c.sent(cut.write.setCut([100n]));
    const w = await open({}, wbnb, cut);
    await refuses(w.sit(holders[0]), 'ShortTransfer');
  });

  test('locked tokens always cover every seat, whatever order people come and go in', async () => {
    const v = await open();
    let rand = 20270115;
    const next = (n) => (rand = (rand * 48271) % 2147483647) % n;
    const sitting = new Map();
    for (let i = 0; i < 30; i++) {
      const w = holders[next(6)];
      const group = await v.table();
      const mine = [...sitting].filter(([, s]) => s.w === w);
      if (mine.length && next(2)) {
        const [index, s] = mine[0];
        await c.sent(v.by(w).leaveSeat([BigInt(index), pathOf(group, index)]));
        sitting.delete(index);
      } else if (mine.length < 2) {
        sitting.set(group.size, { w, id: await v.sit(w) });
      }
      assert.equal(await token.read.balanceOf([v.address]), SEAT * BigInt(sitting.size));
      assert.equal(await v.vault.read.seatsTaken(), sitting.size);
      const now = await v.table();
      assert.equal(await v.vault.read.tableRoot(), now.size ? now.root : 0n);
    }
    assert.ok(sitting.size > 0);
  });
});

test('the template itself is locked, and a clone opens once', async () => {
  const args = [token.address, wbnb.address, creator.account.address, [], terms()];
  await refuses(template.write.initialize(args), 'InvalidInitialization|reverted');
  const v = await open();
  await refuses(v.by(creator).initialize(args), 'InvalidInitialization|reverted');
});
