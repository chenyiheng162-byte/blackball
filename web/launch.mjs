import { formatEther, parseEther, parseEventLogs, toHex } from 'viem';
import { factory as factoryAbi, portal as portalAbi } from 'virtual:abi';
import { erc20, FLAP, launchArgs, MAX_BALLS, mineSalt, POOL, SUPPLY, TAX_DAYS } from '../src/flap.mjs';
import { connect, local, node, query, send as sendTx, unreachable, wallet } from './chain.mjs';

const $ = (id) => document.getElementById(id);
const say = (s) => { $('status').textContent = s; };
const send = (...args) => sendTx(say, ...args);
// `null`: the list of addresses did not arrive, which says nothing about whether the factory is deployed.
const known = await fetch('deployments.json').then((r) => (r.ok ? r.json() : null)).catch(() => null);
const factory = (local && query.get('factory')) || known?.flapFactory;

let launching = false;
/** What the form says, or an Error that explains what is wrong with it. */
function read() {
  const n = (id, name, least, most) => {
    const x = Number($(id).value.trim() || NaN);
    if (!(x >= least && x <= most)) throw new Error(`${name} must be from ${least} to ${most.toLocaleString('en')}.`);
    return x;
  };
  const name = $('name').value.trim();
  const symbol = $('symbol').value.trim();
  if (!name || !symbol) throw new Error('The token needs a name and a ticker.');
  const tax = (id, what) => Math.round(n(id, what, 0, 10) * 100);
  const [buyTax, sellTax] = [tax('buy', 'Tax on buys'), tax('sell', 'Tax on sells')];
  if (!buyTax && !sellTax) throw new Error('Without a tax there is nothing to hold.');
  const balls = n('balls', 'Black balls', 1, MAX_BALLS);
  if (!Number.isInteger(balls)) throw new Error('Black balls come whole.');
  const seat = parseEther(String(n('seat', 'Tokens for a seat', 1, 50_000)));
  if (seat * BigInt(balls) * 20n > SUPPLY) throw new Error('Too expensive to object: the seats needed for a block may lock at most 5% of the supply.');
  const seconds = (id, what) => Math.round(n(id, what, 0.17, 720) * 3600);
  return { name, symbol, buyTax, sellTax, seat, balls, notice: seconds('notice', 'Notice'), ballot: seconds('ballot', 'Voting') };
}
function refresh() {
  let ok = false;
  try {
    const f = read();
    const locked = f.seat * BigInt(f.balls);
    const hours = (f.notice + f.ballot) / 3600;
    // The tax rates and the wait are the ones that will be used, after rounding to basis points and seconds.
    const tax = (bps) => `${(bps / 100).toFixed(2)}%`;
    $('summary').textContent = `What holders will see: ${f.balls === 1 ? 'one seat' : `${f.balls} seats`} can block an ask, by locking ${Number(formatEther(locked)).toLocaleString('en')} tokens, ${Number(locked * 100_000n / SUPPLY) / 1000}% of the supply. Tax: buys ${tax(f.buyTax)}, sells ${tax(f.sellTax)}, for ${TAX_DAYS} days after the launch; after that no new tax builds up for the vault. You wait ${hours.toLocaleString('en', { maximumFractionDigits: 1 })} hours (${(f.notice + f.ballot).toLocaleString('en')} seconds) from asking to being paid.`;
    ok = true;
  } catch (e) { $('summary').textContent = e.message; }
  // Typing during a launch must not offer a second one.
  $('go').disabled = launching || !(ok && wallet.address && factory);
}
$('launch').addEventListener('input', refresh);
refresh();
if (!factory) say(known ? 'The Blackball factory is not on the public testnet yet, so this page cannot launch.'
  : 'The page could not load its contract addresses, so it cannot launch. Reload to try again.');

const REASON = {
  BadTerms: 'The vault refused these terms.', BlockTooExpensive: 'These terms make it too expensive to object.',
};
const explain = (e) => {
  console.error(e);
  if (e.code === 4001 || e.cause?.code === 4001) return say('You declined it in the wallet.');
  if (unreachable(e)) return say('Could not reach the node. Check your connection and press Launch again.');
  const name = e.walk?.((x) => x.data?.errorName)?.data?.errorName;
  say(REASON[name] ?? name ?? e.shortMessage ?? e.message);
};
$('connect').onclick = () => connect(() => {
  if (factory) say(wallet.address ? `Connected: ${wallet.address}` : '');
  $('connect').hidden = Boolean(wallet.address); // a locked or disconnected wallet needs the button again
  refresh();
}).catch(explain);

$('launch').addEventListener('submit', async (e) => {
  e.preventDefault();
  if ($('go').disabled) return;
  launching = true;
  $('go').disabled = true;
  $('done').hidden = true; // the last launch must not sit beside an error about this one
  try {
    const f = read();
    const me = wallet.address;
    const mine = (functionName, ...args) => node.readContract({ address: FLAP.dollar, abi: erc20, functionName, args });
    // The tax is paid to the account that pressed Launch. Carrying on from another one would launch a token that pays the first.
    const same = () => { if (wallet.address !== me) throw new Error('The account changed on the way, so nothing was launched. Press Launch again.'); };
    if (await mine('balanceOf', me) < POOL) await send('1 of 3, get test dollars', FLAP.dollar, erc20, 'mint', [me, POOL]);
    same();
    if (await mine('allowance', me, FLAP.portal) < POOL) await send('2 of 3, let Flap use them', FLAP.dollar, erc20, 'approve', [FLAP.portal, POOL]);
    say('Looking for a token address that ends in 7777, as Flap requires. This takes a few seconds…');
    const salt = await mineSalt(toHex(crypto.getRandomValues(new Uint8Array(16))));
    same();
    const receipt = await send('3 of 3, launch', FLAP.portal, [...portalAbi, ...factoryAbi.filter((x) => x.type === 'error')], 'launchTaxTokenV2', launchArgs({
      factory, name: f.name, symbol: f.symbol, meta: 'blackball-testnet', salt, buyTax: f.buyTax, sellTax: f.sellTax,
      terms: { payee: me, seat: f.seat, balls: f.balls, notice: f.notice, ballot: f.ballot },
    }));
    const [{ args: { vault, token } }] = parseEventLogs({ abi: factoryAbi, logs: receipt.logs, eventName: 'BlackballVaultCreated' });
    say('Your token is trading. Its tax goes to the vault.');
    $('facts').replaceChildren(...[['Token', token], ['Vault', vault], ['Transaction', receipt.transactionHash]].flatMap(([k, t]) => {
      const dd = document.createElement('dd');
      dd.append(Object.assign(document.createElement('a'), { href: `https://testnet.bscscan.com/${k === 'Transaction' ? 'tx' : 'address'}/${t}`, textContent: t }));
      return [Object.assign(document.createElement('dt'), { textContent: k }), dd];
    }));
    $('vault').href = `live.html?vault=${vault}${local ? `&rpc=${encodeURIComponent(local)}` : ''}`;
    $('done').hidden = false;
    $('done').scrollIntoView({ block: 'nearest' });
  } catch (err) { explain(err); }
  launching = false;
  refresh();
});
