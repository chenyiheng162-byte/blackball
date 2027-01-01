import { formatUnits, getAddress, isAddress, parseAbi, parseUnits, zeroAddress } from 'viem';
import { bscTestnet } from 'viem/chains';
import { vault as vaultAbi } from 'virtual:abi';
import { erc20, FLAP } from '../src/flap.mjs';
import { groupOf, makeBall, pathOf, seatIdentity } from '../src/table.mjs';
import { connect, node, query, send as sendTx, unreachable, wallet } from './chain.mjs';

const $ = (id) => document.getElementById(id);
/** A Flap token that trades against the test dollar can be bought here: anyone may mint that dollar. */
const router = parseAbi([
  'function getAmountsIn(uint256,address[]) view returns (uint256[])',
  'function swapExactTokensForTokensSupportingFeeOnTransferTokens(uint256,uint256,address[],address,uint256)',
]);
/** At most six decimals on screen, unless that would show nothing. */
const amountText = (x, decimals) => {
  const all = formatUnits(x, decimals);
  const short = all.replace(/(\.\d{6})\d+$/, '$1').replace(/\.?0+$/, (z) => (z.startsWith('.') ? '' : z));
  return x && !Number(short) ? all : short;
};
const STAGE = ['Nobody has asked for anything', 'An ask is waiting for its ballot', 'Voting is open', 'The ask went through', 'The ask was blocked', 'The last ask was paid'];
const zk = { wasm: new URL('zk/semaphore-20.wasm', document.baseURI).href, zkey: new URL('zk/semaphore-20.zkey', document.baseURI).href };

let v; // what the open vault looks like
let staleSaid = ''; // the stale ball already pointed out, so the status line is not overwritten every refresh
let given = new URLSearchParams(location.hash.slice(1)).get('ball'); // a ball that arrived in the link, if any
let me; // connected address
const read = (functionName, args = []) => node.readContract({ address: v.address, abi: vaultAbi, functionName, args });
const text = (e) => {
  if (e.code === 4001 || e.cause?.code === 4001) return 'You declined it in the wallet.';
  if (unreachable(e)) return 'Could not reach the node. Check your connection and try again.';
  const name = e.walk?.((x) => x.data?.errorName)?.data?.errorName;
  const known = {
    AlreadyDropped: 'This seat has already dropped a ball on this ask.', WrongStage: 'This is not possible at this stage. Reload to see where the ask stands.',
    BadProof: 'The contract did not accept this ball. It may be for another ask or vault.', BallotRunning: 'You cannot leave your seat while voting is open.',
    TooSoon: 'After a blocked ask there is a waiting time.', NotEnough: 'The vault holds less than that.',
    BlockTooExpensive: 'This vault’s terms ask holders for more than 5% of the supply, so it never pays out.', AskRunning: 'There is already an open ask.',
  };
  return known[name] ?? name ?? e.shortMessage ?? e.message;
};
const say = (s) => { $('status').textContent = s; };
const when = (t) => new Date(Number(t) * 1000).toLocaleString();

/** Why the creator asked, by ask number. The vault does not store it: it is only in the `Asked` event. `null` is "not found". */
let reasons = new Map();
async function readReason(address, id, asked) {
  // The block of the ask is the first one stamped with its time. Step back from the newest, then halve.
  const stamp = async (n) => (await node.getBlock({ blockNumber: n })).timestamp;
  const head = await node.getBlockNumber({ cacheTime: 0 });
  let low = head;
  let high = head;
  for (let step = 1000n; low > 0n && await stamp(low) >= asked; step *= 2n) {
    high = low;
    low = low > step ? low - step : 0n;
  }
  while (low < high) {
    const mid = (low + high) / 2n;
    if (await stamp(mid) < asked) low = mid + 1n;
    else high = mid;
  }
  const to = low + 20n < head ? low + 20n : head;
  const [event] = await node.getContractEvents({ address, abi: vaultAbi, eventName: 'Asked', args: { id }, fromBlock: low, toBlock: to });
  return event?.args.reason ?? null;
}
function reasonText(id) {
  const r = reasons.get(id);
  if (r === undefined) return 'Reading it from the chain…';
  if (r === null) return 'The node did not return it. It is in the Asked event of the transaction that made this ask. Open the vault again to retry.';
  return r.trim() ? (r.length > 500 ? `${r.slice(0, 500)}…` : r) : 'None given';
}
function findReason(shown, id, asked) {
  if (reasons.has(id)) return;
  const found = reasons;
  found.set(id, undefined);
  readReason(shown.address, id, asked)
    .catch((e) => { console.warn(e); return null; })
    .then((r) => {
      found.set(id, r);
      // Only the vault and ask still on screen get it.
      if (reasons === found && v === shown && v.askCount === id) $('reason-given').textContent = reasonText(id);
    });
}

let updated; // when the numbers on screen were read
let missed = 0; // refreshes in a row that no node answered
let begun = 0; // refreshes started
let shownRead = 0; // the latest of them whose numbers reached the screen

async function refresh() {
  const shown = v;
  if (!shown?.token) return; // nothing is open, or it is still being opened
  // Every read is of the vault that was open when this refresh began, so a vault
  // opened meanwhile cannot have the last one's numbers written into it.
  const here = (functionName, args = []) => node.readContract({ address: shown.address, abi: vaultAbi, functionName, args });
  const read = ++begun;
  const who = me; // and for one account
  let stage, pot, terms, askCount, seats, now, ask, size, table, balance, nextAskAt;
  try {
    [stage, pot, terms, askCount, seats, now, nextAskAt] = await Promise.all([
      here('stage'), here('pot'), here('terms'), here('askCount'), here('seatsTaken'), node.getBlock(), here('nextAskAt'),
    ]);
    ask = askCount ? await here('getAsk', [askCount]) : undefined;
    size = await here('tableSize');
    table = [];
    for (let i = 0n; i < size; i += 200n) table.push(...await here('table', [i, i + 200n]));
    balance = who ? await node.readContract({ address: shown.token.address, abi: erc20, functionName: 'balanceOf', args: [who] }) : 0n;
  } catch (e) {
    // The old numbers stay up, but after the node has missed twice they say so.
    if (v === shown && read > shownRead && updated && ++missed >= 2) {
      $('freshness').textContent = `Last updated ${updated.toLocaleTimeString()} — the node is not answering, so these numbers may be out of date.`;
    }
    throw e;
  }
  // A slower refresh that began before the one on screen would put older numbers back.
  if (v !== shown || read < shownRead) return;
  // The balance is the account's the wallet has left: read again for the one it is on now.
  if (who !== me) return refresh();
  shownRead = read;
  missed = 0;
  updated = new Date();
  $('freshness').textContent = `Last updated ${updated.toLocaleTimeString()}.`;
  Object.assign(v, { stage, pot, terms, askCount, ask, size, table, balance, now: now.timestamp });
  const money = (x) => `${amountText(x, v.asset.decimals)} ${v.asset.symbol}`;
  $('headline').textContent = STAGE[stage];
  const rows = [
    ['Tax held', money(pot)],
    ['Paid to', terms.payee],
    ['One seat', `${formatUnits(terms.seatSize, v.token.decimals)} ${v.token.symbol}`],
    ['Seats taken', String(seats)],
  ];
  if (ask) {
    findReason(shown, askCount, ask.ballotOpens - BigInt(terms.notice));
    rows.push(['Asked for', money(ask.amount)], ['Reason given', reasonText(askCount), 'reason-given'], ['Black balls', `${ask.balls} of ${terms.ballsToBlock}`]);
    if (stage === 1) rows.push(['Voting opens', when(ask.ballotOpens)]);
    if (stage === 2) rows.push(['Voting ends', when(ask.ballotCloses)]);
    const crowd = ask.frozen ? ask.seats : seats;
    if (stage === 2 && crowd < 2 * terms.ballsToBlock) rows.push(['Careful', `Only ${crowd} seats can vote. In a crowd that small, a guess about you may be right.`]);
  }
  // A block makes the creator wait; without the time, the form below looks usable when it is not.
  if (nextAskAt > now.timestamp) rows.push(['Next ask', `not before ${when(nextAskAt)}`]);
  $('facts').replaceChildren(...rows.flatMap(([k, t, id = '']) => [Object.assign(document.createElement('dt'), { textContent: k }), Object.assign(document.createElement('dd'), { textContent: t, id })]));
  $('pay').hidden = !(stage === 3 && me);
  const mine = table.findIndex((s) => me && s.holder.toLowerCase() === me.toLowerCase());
  v.mine = mine;
  $('sit').hidden = !me || mine >= 0;
  $('leave').hidden = mine < 0;
  const short = Boolean(me) && mine < 0 && balance < terms.seatSize;
  $('buy').hidden = !(short && v.asset.address === FLAP.dollar);
  $('leave').disabled = stage === 2;
  $('seat-text').textContent = !me ? 'Connect a wallet to take a seat.'
    : mine < 0 ? `This wallet has no seat. One seat locks ${formatUnits(terms.seatSize, v.token.decimals)} ${v.token.symbol}; you get them back when you leave.${short ? ` It holds ${amountText(balance, v.token.decimals)}.` : ''}`
      : `This wallet holds seat ${mine + 1}.${stage === 2 ? ' It is locked while voting is open.' : ''}`;
  $('make').disabled = !(stage === 2 && mine >= 0 && mine < (ask.frozen ? ask.size : Number(size)));
  $('post').disabled = !(stage === 2 && me);
  $('asking').hidden = !(me && me.toLowerCase() === terms.payee.toLowerCase() && [0, 4, 5].includes(stage));
}

let opening = 0; // which attempt to open a vault is the latest

async function open(address) {
  const attempt = ++opening;
  $('error').textContent = '';
  // The last vault goes off the screen first: after a bad address it must not look like the answer.
  $('vault').hidden = true;
  v = undefined;
  updated = undefined;
  missed = 0;
  staleSaid = '';
  reasons = new Map();
  $('freshness').textContent = '';
  // The ball, the status line and the ask form were the last vault's too.
  $('ball').value = '';
  $('seat-code').value = '';
  $('amount').value = '';
  $('reason').value = '';
  say('');
  if (!isAddress(address)) throw new Error('That is not an address.');
  const next = { address: getAddress(address) };
  v = next;
  const here = (functionName) => node.readContract({ address: next.address, abi: vaultAbi, functionName });
  try {
    const [token, asset] = await Promise.all([here('seatToken'), here('asset')]);
    const about = async (a) => (a === zeroAddress ? { symbol: 'tBNB', decimals: 18 } : {
      address: a, symbol: await node.readContract({ address: a, abi: erc20, functionName: 'symbol' }),
      decimals: await node.readContract({ address: a, abi: erc20, functionName: 'decimals' }),
    });
    [next.token, next.asset] = await Promise.all([about(token), about(asset)]);
    if (attempt !== opening) return; // a newer address was opened meanwhile
    await refresh();
  } catch (e) {
    if (attempt !== opening) return;
    if (v === next) v = undefined;
    // No answer from a node is not the same as an answer of "no vault here".
    if (unreachable(e)) throw new Error('Could not reach the node. Check your connection and press Open again.');
    throw new Error('There is no Blackball vault at that address on BNB Chain testnet.');
  }
  if (attempt !== opening) return;
  $('vault').hidden = false;
}

async function send(what, ...call) {
  const where = v;
  await sendTx(say, what, ...call);
  // Another vault may have been opened while the chain was answering: "done" alone would read as being about that one.
  const done = () => (v?.address === where.address ? `${what}: done.` : `${what}: done, on the vault at ${where.address}, which is no longer the one open here.`);
  // It happened. A node that then fails to answer must not turn that into "try again".
  try { await refresh(); } catch (e) {
    console.error(e);
    return say(`${done()} The page could not read the vault again, so what it shows may be out of date for a moment.`);
  }
  say(done());
}
/** Presses still being carried out. A second one would sign or send the same thing again. */
const running = new Set();
/** A ball as text, checked for shape only: which vault and ask it belongs to is checked against the open one. */
function parseBall(raw) {
  const text = String(raw ?? '').trim();
  if (!text) throw new Error('There is no ball in the box.');
  let b;
  try { b = JSON.parse(text); } catch { throw new Error('That is not a black ball. Paste the whole text you were given.'); }
  const decimal = (x) => typeof x === 'string' && /^\d+$/.test(x) && BigInt(x) < 2n ** 256n;
  const ask = typeof b?.ask === 'number' && Number.isInteger(b.ask) ? String(b.ask) : b?.ask;
  if (!b || typeof b !== 'object' || !isAddress(b.vault ?? '') || !/^[1-9]\d*$/.test(ask ?? '')
    || !decimal(b.nullifier) || !Array.isArray(b.proof) || b.proof.length !== 8 || !b.proof.every(decimal)) {
    throw new Error('That is not a black ball. Paste the whole text you were given.');
  }
  return { vault: getAddress(b.vault), ask, nullifier: b.nullifier, proof: b.proof };
}
function ballForThisVault(b) {
  if (b.vault.toLowerCase() !== v.address.toLowerCase() || b.ask !== String(v.askCount)) {
    throw new Error('This ball is for another vault or ask.');
  }
}
/** After a refresh, say once if the ball in the box can no longer be posted here. */
function markStaleBall() {
  if (!v || $('vault').hidden) return;
  const raw = $('ball').value.trim();
  if (!raw) return;
  let b;
  try { b = parseBall(raw); } catch { return; } // half-pasted text is not pointed out
  const key = `${raw}|${v.askCount}|${v.stage}`;
  if (key === staleSaid) return;
  if (b.vault.toLowerCase() !== v.address.toLowerCase()) say('The ball in the box is for another vault. It cannot be posted here.');
  else if (b.ask !== String(v.askCount)) say(`The ball in the box is for ask ${b.ask}; this vault is on ask ${v.askCount}. That ball has expired.`);
  else if (v.stage !== 2) say(v.stage < 2
    ? 'Voting is not open on this vault yet, so the ball in the box cannot be posted.'
    : 'The ballot for this ask is no longer open, so the ball in the box cannot be posted.');
  else return;
  staleSaid = key;
}

const act = (id, f) => {
  const target = $(id);
  const event = target.tagName === 'FORM' ? 'submit' : 'click';
  target.addEventListener(event, async (e) => {
    e.preventDefault();
    // Opening is safe to repeat, and the last address entered has to win.
    if (running.has(id)) return;
    if (id !== 'open') running.add(id);
    try { await f(); } catch (err) {
      console.error(err);
      if (v && !$('vault').hidden) say(text(err));
      else $('error').textContent = text(err);
    } finally { running.delete(id); }
  });
};

act('open', async () => { await open($('address').value.trim()); offerGiven(); });
act('connect', async () => {
  await connect(async () => {
    me = wallet.address;
    $('seat-code').value = '';
    $('who').textContent = me ? `Connected: ${me}` : '';
    $('connect').hidden = Boolean(me); // a locked or disconnected wallet needs the button again
    // The seat panel and the buttons were about the last account. They stay off until this one has been read.
    $('seat-text').textContent = me ? 'Reading what this wallet holds…' : 'Connect a wallet to take a seat.';
    for (const id of ['sit', 'leave', 'buy', 'pay', 'asking']) $(id).hidden = true;
    $('make').disabled = $('post').disabled = true;
    // A silent node must not leave the wallet half connected: the next refresh fills the numbers in.
    await refresh().catch((e) => { console.error(e); say(text(e)); });
  });
});
const secret = () => seatIdentity((message) => wallet.client.signMessage({ message }), v.address, bscTestnet.id);
/** Remembers the account and vault, and stops if either was switched meanwhile: a seat taken with another one's code could never vote. */
function pinned() {
  const [who, where] = [me, v];
  return () => { if (me !== who || v !== where) throw new Error('The account or the vault changed on the way. Start again.'); };
}
/** The secret, asked for twice: a wallet that signs the same message differently each time would lose its vote. */
async function repeatableSecret() {
  const same = pinned();
  say('Sign the message in your wallet. The signature is the secret for your seat.');
  const id = await secret();
  say('Sign the same message once more, to check that your wallet can repeat it.');
  const again = await secret();
  same();
  if (again.commitment !== id.commitment) throw new Error('This wallet does not sign the same way twice, so it could not vote later. Use another wallet.');
  return id;
}
/** Let the vault lock one seat of tokens, unless it already may. */
async function allowSeat() {
  const allowance = await node.readContract({ address: v.token.address, abi: erc20, functionName: 'allowance', args: [me, v.address] });
  if (allowance < v.terms.seatSize) await send('Allow one seat of tokens', v.token.address, erc20, 'approve', [v.address, v.terms.seatSize]);
}
/** Buys a little more than one seat of tokens with freshly minted test dollars. It costs test BNB for gas only. */
act('buy', async () => {
  const same = pinned();
  const path = [FLAP.dollar, v.token.address];
  const seat = v.terms.seatSize;
  // 15% over, because the token takes its tax out of what is bought.
  const [cost] = await node.readContract({ address: FLAP.router, abi: router, functionName: 'getAmountsIn', args: [seat * 115n / 100n, path] });
  const dollars = (functionName, ...args) => node.readContract({ address: FLAP.dollar, abi: erc20, functionName, args });
  if (await dollars('balanceOf', me) < cost) await send('Get test dollars', FLAP.dollar, erc20, 'mint', [me, cost]);
  same();
  if (await dollars('allowance', me, FLAP.router) < cost) await send('Let the exchange use them', FLAP.dollar, erc20, 'approve', [FLAP.router, cost]);
  same();
  const { timestamp } = await node.getBlock();
  await send('Buy tokens', FLAP.router, router, 'swapExactTokensForTokensSupportingFeeOnTransferTokens', [cost, seat, path, me, timestamp + 3600n]);
});
act('sit', async () => {
  const same = pinned();
  await refresh();
  // Taken in another tab or from another page since this one last looked: a second press would lock a second seat.
  if (v.mine >= 0) return say(`This wallet already holds seat ${v.mine + 1}.`);
  if (v.balance < v.terms.seatSize) {
    // Said before any signature or approval, which would cost gas for nothing.
    return say(`This wallet holds ${amountText(v.balance, v.token.decimals)} ${v.token.symbol}, and a seat locks ${formatUnits(v.terms.seatSize, v.token.decimals)}.${$('buy').hidden ? ' Get the token on its launchpad first.' : ' Press “Get test tokens” first.'}`);
  }
  const id = await repeatableSecret();
  await allowSeat();
  same();
  await send('Take a seat', v.address, vaultAbi, 'takeSeat', [id.commitment]);
});
act('code', async () => {
  if (!me) throw new Error('Connect a wallet first.');
  $('seat-code').value = String((await repeatableSecret()).commitment);
  say('Copy the seat code into the other page. Nothing was sent.');
});
act('allow', async () => {
  if (!me) throw new Error('Connect a wallet first.');
  await allowSeat();
  say('The vault may now lock one seat of tokens from this wallet.');
});
act('leave', async () => {
  const same = pinned();
  // The path out depends on every other seat, and others may have sat down or left since the last read.
  await refresh();
  same();
  if (v.mine < 0) return say('This wallet has no seat here any more.');
  await send('Leave', v.address, vaultAbi, 'leaveSeat', [BigInt(v.mine), pathOf(groupOf(v.table), v.mine)]);
});
act('make', async () => {
  await refresh();
  if (!(v.stage === 2 && v.mine >= 0)) throw new Error('There is no open ballot for a seat of this wallet.');
  // The ball is for the vault, ask and seat on screen at the press. Signing and proving take a while.
  const [where, askId, seat] = [v, v.askCount, v.table[v.mine]];
  const seats = v.table.slice(0, v.ask.frozen ? v.ask.size : v.table.length);
  const same = () => { if (v !== where || v.askCount !== askId || v.stage !== 2) throw new Error('The vault or the ask changed on the way, so no ball was made.'); };
  say('Sign the message in your wallet. Nothing is sent.');
  const id = await secret();
  same();
  if (id.commitment !== seat.commitment) throw new Error('This seat was taken with another secret.');
  say('Making the proof on this device…');
  const ball = await makeBall(id, groupOf(seats), await read('scope', [askId]), zk);
  same();
  $('ball').value = JSON.stringify({ vault: where.address, ask: String(askId), nullifier: String(ball.nullifier), proof: ball.proof.map(String) });
  staleSaid = '';
  say('The ball is ready. Switch your wallet to another account before you post it.');
});
act('copy', async () => {
  ballForThisVault(parseBall($('ball').value));
  await navigator.clipboard.writeText($('ball').value.trim());
  say('Copied.');
});
/** The ball travels after the #, a part of the address that browsers do not send to the site. */
act('link', async () => {
  ballForThisVault(parseBall($('ball').value));
  const to = new URL(location.href);
  to.search = new URLSearchParams({ vault: v.address, ...(query.get('rpc') && { rpc: query.get('rpc') }) });
  to.hash = new URLSearchParams({ ball: $('ball').value.trim() });
  await navigator.clipboard.writeText(to.href);
  say('Link copied. Whoever opens it can post the ball from their own wallet, and learns that it came from you.');
});
act('post', async () => {
  const b = parseBall($('ball').value);
  const same = pinned();
  // Read the vault again first, then check the ball against where the ask stands now:
  // it may have moved on since this page last looked.
  await refresh();
  same();
  ballForThisVault(b);
  if (v.stage !== 2) throw new Error(v.stage < 2
    ? 'Voting is not open on this vault yet, so this ball cannot be posted.'
    : 'The ballot for this ask is no longer open, so this ball cannot be posted.');
  if (v.mine >= 0 && !window.confirm(`This wallet holds seat ${v.mine + 1}. If it posts the ball, everyone will assume that the ball is yours. Post it anyway?`)) return say('Not posted. Switch to another account.');
  const posted = $('ball').value;
  await send('Post the ball', v.address, vaultAbi, 'blackball', [BigInt(b.nullifier), b.proof.map(BigInt)]);
  // A posted ball is spent; leaving it in the box invites posting it again. Anything put there since is not it.
  if ($('ball').value !== posted) return;
  $('ball').value = '';
  staleSaid = '';
});
act('asking', () => {
  const raw = $('amount').value.trim();
  const amount = /^(\d+(\.\d*)?|\.\d+)$/.test(raw) ? parseUnits(raw, v.asset.decimals) : 0n;
  // Zero would reach the contract and come back as "the vault holds less than that", which is not what is wrong.
  if (!amount) throw new Error('Write the amount as a number above zero, with a dot for decimals, such as 0.5.');
  return send('Ask', v.address, vaultAbi, 'ask', [amount, $('reason').value.trim()]);
});
act('pay', () => send('Pay', v.address, vaultAbi, 'pay'));

const known = await fetch('deployments.json').then((r) => r.json()).catch(() => ({}));
const links = Object.entries(known.vaults ?? {}).map(([name, address]) => Object.assign(document.createElement('a'), { href: `?vault=${address}`, textContent: name }));
$('known').replaceChildren(...(links.length ? ['Known vaults: ', ...links.flatMap((a, i) => (i ? [', ', a] : [a]))] : []));
/** A ball that arrived in the link: only invite a post if it is for this vault and the ask now open. */
function offerGiven() {
  if (!given || !v) return;
  const raw = given;
  given = null; // offered once; if the first open failed, pressing Open again still offers it
  let b;
  try { b = parseBall(raw); } catch {
    say('This link carries something that is not a black ball, so there is nothing to post.');
    return $('objecting').scrollIntoView();
  }
  if (b.vault.toLowerCase() !== v.address.toLowerCase()) {
    say('This link carries a black ball for another vault, so it cannot be posted here.');
  } else if (b.ask !== String(v.askCount)) {
    say(`This link carries a black ball for ask ${b.ask}, but this vault is on ask ${v.askCount}. That ball has expired.`);
  } else {
    $('ball').value = raw;
    say(v.stage === 2 ? 'Someone gave you a black ball to post. Connect a wallet, then press “Post this ball”. You pay the gas.' : 'This link carries a black ball for this ask, but no ballot is open on this vault now.');
  }
  $('objecting').scrollIntoView();
}
// A link pasted where this vault is already open changes only the part after the #, which loads nothing anew.
window.addEventListener('hashchange', async () => {
  const ball = new URLSearchParams(location.hash.slice(1)).get('ball');
  if (!ball) return;
  given = ball;
  if (!v || $('vault').hidden) return; // whatever opens a vault next offers it
  // The ask on screen can be some seconds old, and the ball may be for a newer one.
  try { await refresh(); } catch (e) { console.error(e); return say(text(e)); }
  if (!$('vault').hidden) offerGiven(); // another vault may have been opened meanwhile
});
const first = query.get('vault') ?? Object.values(known.vaults ?? {})[0];
if (first) {
  $('address').value = first;
  await open(first).catch((e) => { $('error').textContent = text(e); });
  offerGiven();
}
// Read the vault again every 15 s, sooner after a miss so the page can say the node is not answering.
let wait = 15_000;
(function again() {
  setTimeout(async () => {
    wait = 15_000;
    if (v && !document.hidden && !$('vault').hidden) {
      try { await refresh(); markStaleBall(); } catch { wait = 5_000; }
    }
    again();
  }, wait);
})();
