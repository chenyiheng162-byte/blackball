import { createPublicClient, createWalletClient, custom, formatUnits, getAddress, http, isAddress, parseAbi, parseUnits, zeroAddress } from 'viem';
import { bscTestnet } from 'viem/chains';
import { vault as vaultAbi } from 'virtual:abi';
import { groupOf, makeBall, pathOf, seatIdentity } from '../src/table.mjs';

const $ = (id) => document.getElementById(id);
const query = new URLSearchParams(location.search);
// Another node may be named only when it is on this computer: that is how the tests run this page.
const wanted = query.get('rpc');
const local = wanted && /^http:\/\/127\.0\.0\.1:\d+\/?$/.test(wanted) ? wanted : undefined;
const node = createPublicClient({ chain: bscTestnet, transport: http(local ?? 'https://bsc-testnet-rpc.publicnode.com'), batch: { multicall: false } });
const erc20 = parseAbi([
  'function symbol() view returns (string)', 'function decimals() view returns (uint8)', 'function balanceOf(address) view returns (uint256)',
  'function allowance(address,address) view returns (uint256)', 'function approve(address,uint256) returns (bool)',
]);
const STAGE = ['Nobody has asked for anything', 'An ask is waiting for its ballot', 'Voting is open', 'The ask went through', 'The ask was blocked', 'The last ask was paid'];
const zk = { wasm: new URL('zk/semaphore-20.wasm', document.baseURI).href, zkey: new URL('zk/semaphore-20.zkey', document.baseURI).href };

let v; // what the open vault looks like
let me; // connected address
let wallet;
const read = (functionName, args = []) => node.readContract({ address: v.address, abi: vaultAbi, functionName, args });
const text = (e) => {
  if (e.code === 4001 || e.cause?.code === 4001) return 'You declined it in the wallet.';
  const name = e.walk?.((x) => x.data?.errorName)?.data?.errorName;
  const known = {
    AlreadyDropped: 'This seat has already dropped a ball on this ask.', WrongStage: 'This is not possible at this stage. Reload to see where the ask stands.',
    BadProof: 'The contract did not accept this ball. It may be for another ask or vault.', BallotRunning: 'Seats are closed while voting is open.',
    TooSoon: 'After a blocked ask there is a waiting time.', NotEnough: 'The vault holds less than that plus the tips it keeps back.',
    BlockTooExpensive: 'This vault’s terms ask holders for more than 5% of the supply, so it never pays out.', AskRunning: 'There is already an open ask.',
  };
  return known[name] ?? name ?? e.shortMessage ?? e.message;
};
const say = (s) => { $('status').textContent = s; };
const when = (t) => new Date(Number(t) * 1000).toLocaleString();

async function refresh() {
  const [stage, pot, terms, askCount, seats, now] = await Promise.all([
    read('stage'), read('pot'), read('terms'), read('askCount'), read('seatsTaken'), node.getBlock(),
  ]);
  const ask = askCount ? await read('getAsk', [askCount]) : undefined;
  const size = await read('tableSize');
  const table = [];
  for (let i = 0n; i < size; i += 200n) table.push(...await read('table', [i, i + 200n]));
  Object.assign(v, { stage, pot, terms, askCount, ask, size, table, now: now.timestamp });
  const money = (x) => `${formatUnits(x, v.asset.decimals)} ${v.asset.symbol}`;
  $('headline').textContent = STAGE[stage];
  const rows = [
    ['Tax held', money(pot)],
    ['Paid to', terms.payee],
    ['One seat', `${formatUnits(terms.seatSize, v.token.decimals)} ${v.token.symbol}`],
    ['Seats taken', String(seats)],
  ];
  if (ask) {
    rows.push(['Asked for', money(ask.amount)], ['Black balls', `${ask.balls} of ${terms.ballsToBlock}`]);
    if (stage === 1) rows.push(['Voting opens', when(ask.ballotOpens)]);
    if (stage === 2) rows.push(['Voting ends', when(ask.ballotCloses)]);
    const crowd = ask.frozen ? ask.seats : seats;
    if (stage === 2 && crowd < 2 * terms.ballsToBlock) rows.push(['Careful', `Only ${crowd} seats can vote. In a crowd that small, a guess about you may be right.`]);
  }
  $('facts').replaceChildren(...rows.flatMap(([k, t]) => [Object.assign(document.createElement('dt'), { textContent: k }), Object.assign(document.createElement('dd'), { textContent: t })]));
  $('pay').hidden = !(stage === 3 && me);
  const mine = table.findIndex((s) => me && s.holder.toLowerCase() === me.toLowerCase());
  v.mine = mine;
  $('sit').hidden = !me || mine >= 0;
  $('leave').hidden = mine < 0;
  $('leave').disabled = stage === 2;
  $('seat-text').textContent = !me ? 'Connect a wallet to take a seat.'
    : mine < 0 ? `This wallet has no seat. One seat locks ${formatUnits(terms.seatSize, v.token.decimals)} ${v.token.symbol}; you get them back when you leave.`
      : `This wallet holds seat ${mine + 1}.${stage === 2 ? ' It is locked while voting is open.' : ''}`;
  $('make').disabled = !(stage === 2 && mine >= 0 && mine < (ask.frozen ? ask.size : Number(size)));
  $('post').disabled = !(stage === 2 && me);
  $('asking').hidden = !(me && me.toLowerCase() === terms.payee.toLowerCase() && [0, 4, 5].includes(stage));
}

async function open(address) {
  $('error').textContent = '';
  if (!isAddress(address)) throw new Error('That is not an address.');
  v = { address: getAddress(address) };
  let token;
  let asset;
  try {
    [token, asset] = await Promise.all([read('seatToken'), read('asset')]);
  } catch {
    v = undefined;
    throw new Error('There is no Blackball vault at that address on BNB Chain testnet.');
  }
  const about = async (a) => (a === zeroAddress ? { symbol: 'tBNB', decimals: 18 } : {
    address: a, symbol: await node.readContract({ address: a, abi: erc20, functionName: 'symbol' }),
    decimals: await node.readContract({ address: a, abi: erc20, functionName: 'decimals' }),
  });
  [v.token, v.asset] = await Promise.all([about(token), about(asset)]);
  await refresh();
  $('vault').hidden = false;
}

/** Simulate first, so that a refusal costs nothing and comes with its reason. */
async function send(what, address, abi, functionName, args = []) {
  say(`${what}: checking…`);
  const { request } = await node.simulateContract({ account: me, address, abi, functionName, args });
  say(`${what}: confirm it in your wallet.`);
  const hash = await wallet.writeContract(request);
  say(`${what}: waiting for the chain…`);
  const { status } = await node.waitForTransactionReceipt({ hash });
  if (status !== 'success') throw new Error('the transaction failed');
  await refresh();
  say(`${what}: done.`);
}
const act = (id, f) => {
  const target = $(id);
  const event = target.tagName === 'FORM' ? 'submit' : 'click';
  target.addEventListener(event, async (e) => {
    e.preventDefault();
    try { await f(); } catch (err) {
      console.error(err);
      if (v && !$('vault').hidden) say(text(err));
      else $('error').textContent = text(err);
    }
  });
};

act('open', () => open($('address').value.trim()));
act('connect', async () => {
  if (!window.ethereum) throw new Error('No browser wallet found. You can still try the demo without one.');
  const use = async ([a]) => {
    me = a && getAddress(a);
    wallet = me && createWalletClient({ account: me, chain: bscTestnet, transport: custom(window.ethereum) });
    $('who').textContent = me ? `Connected: ${me}` : '';
    await refresh();
  };
  const accounts = await window.ethereum.request({ method: 'eth_requestAccounts' });
  if (Number(await window.ethereum.request({ method: 'eth_chainId' })) !== bscTestnet.id) {
    await window.ethereum.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x61' }] });
  }
  await use(accounts);
  $('connect').hidden = true;
  window.ethereum.on?.('accountsChanged', use);
});
const secret = () => seatIdentity((message) => wallet.signMessage({ message }), v.address, bscTestnet.id);
act('sit', async () => {
  say('Sign the message in your wallet. The signature is the secret for your seat.');
  const id = await secret();
  // A wallet that signs the same message differently each time would lose its vote.
  say('Sign the same message once more, to check that your wallet can repeat it.');
  if ((await secret()).commitment !== id.commitment) throw new Error('This wallet does not sign the same way twice, so it could not vote later. Use another wallet.');
  const allowance = await node.readContract({ address: v.token.address, abi: erc20, functionName: 'allowance', args: [me, v.address] });
  if (allowance < v.terms.seatSize) await send('Allow one seat of tokens', v.token.address, erc20, 'approve', [v.address, v.terms.seatSize]);
  await send('Take a seat', v.address, vaultAbi, 'takeSeat', [id.commitment]);
});
act('leave', () => send('Leave', v.address, vaultAbi, 'leaveSeat', [BigInt(v.mine), pathOf(groupOf(v.table), v.mine)]));
act('make', async () => {
  await refresh();
  say('Sign the message in your wallet. Nothing is sent.');
  const id = await secret();
  if (id.commitment !== v.table[v.mine].commitment) throw new Error('This seat was taken with another secret.');
  say('Making the proof on this device…');
  const size = v.ask.frozen ? v.ask.size : v.table.length;
  const ball = await makeBall(id, groupOf(v.table.slice(0, size)), await read('scope', [v.askCount]), zk);
  $('ball').value = JSON.stringify({ vault: v.address, ask: String(v.askCount), nullifier: String(ball.nullifier), proof: ball.proof.map(String) });
  say('The ball is ready. Switch your wallet to another account before you post it.');
});
act('copy', async () => { await navigator.clipboard.writeText($('ball').value); say('Copied.'); });
act('post', async () => {
  let b;
  try { b = JSON.parse($('ball').value); } catch { throw new Error('There is no ball in the box.'); }
  if (b?.vault?.toLowerCase() !== v.address.toLowerCase() || b.ask !== String(v.askCount)) throw new Error('This ball is for another vault or ask.');
  await refresh();
  if (v.mine >= 0 && !window.confirm(`This wallet holds seat ${v.mine + 1}. If it posts the ball, everyone will assume that the ball is yours. Post it anyway?`)) return say('Not posted. Switch to another account.');
  await send('Post the ball', v.address, vaultAbi, 'blackball', [BigInt(b.nullifier), b.proof.map(BigInt)]);
});
act('asking', () => send('Ask', v.address, vaultAbi, 'ask', [parseUnits($('amount').value.trim(), v.asset.decimals), $('reason').value.trim()]));
act('pay', () => send('Pay', v.address, vaultAbi, 'pay'));

const known = await fetch('deployments.json').then((r) => r.json()).catch(() => ({}));
const links = Object.entries(known).map(([name, address]) => Object.assign(document.createElement('a'), { href: `?vault=${address}`, textContent: name }));
$('known').replaceChildren(...(links.length ? ['Known vaults: ', ...links.flatMap((a, i) => (i ? [', ', a] : [a]))] : []));
const first = query.get('vault') ?? Object.values(known)[0];
if (first) {
  $('address').value = first;
  await open(first).catch((e) => { $('error').textContent = text(e); });
}
setInterval(() => { if (v && !document.hidden && !$('vault').hidden) refresh().catch(() => {}); }, 15_000);
