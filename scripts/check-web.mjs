// Opens the built site in a headless browser and uses it: the demo round, every cheat, a real vault on a local chain, and a launch on a fork.
//   npm run web:build && npm run web:check [demo|live|launch]
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname } from 'node:path';
import puppeteer from 'puppeteer-core';
import { encodeAbiParameters, parseEther as eth } from 'viem';

const only = process.argv[2];
const shots = process.env.SHOTS; // a folder for screenshots, if wanted
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.wasm': 'application/wasm' };
const dist = new URL('../dist/', import.meta.url);
const site = createServer((req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/+/, '') || 'index.html';
  try {
    if (path.includes('..')) throw new Error('no');
    const body = readFileSync(new URL(path, dist));
    res.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'application/octet-stream' }).end(body);
  } catch { res.writeHead(404).end(); }
});
await new Promise((r) => site.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${site.address().port}/`;
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: true, args: ['--mute-audio', '--disable-gpu', '--no-first-run', ...(process.env.CI ? ['--no-sandbox'] : [])],
});
const problems = [];
async function page(width, height) {
  const p = await browser.newPage();
  await p.setViewport({ width, height });
  p.setDefaultTimeout(120_000);
  p.on('pageerror', (e) => problems.push(e.message));
  p.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
  const outside = [];
  p.on('request', (r) => { if (/^https?:/.test(r.url()) && !r.url().startsWith('http://127.0.0.1')) outside.push(r.url()); });
  return Object.assign(p, { outside, shot: (name) => shots && p.screenshot({ path: `${shots}/${name}.png` }), words: (s) => p.$eval(s, (e) => e.textContent) });
}
const fits = (p) => p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

async function demo() {
  for (const [width, height] of [[1280, 800], [390, 844]]) {
    const p = await page(width, height);
    await p.goto(base);
    assert.ok(await fits(p), `no sideways scroll at ${width}`);
    assert.ok(await p.$$eval('#table .drop', (balls) => balls.every((b) => b.getBoundingClientRect().bottom < window.innerHeight)), 'the black balls are on the first screen');
    assert.ok(await p.$eval('#object', (b) => b.getBoundingClientRect().bottom <= window.innerHeight), `the main button is on the first screen at ${width}`);
    await p.shot(`home-${width}`);
    assert.equal(await p.words('#first-click'), 'No wallet needed. This tab starts preparing the contract and proofs on load (~10 s, a few MB).', 'the first choice explains setup time, size and wallet requirements');
    const home = await p.$eval('body', (e) => e.textContent);
    assert.match(home, /enough black balls from holders block it \(three in this demo\)/);
    assert.match(home, /In our testnet rounds, five seats and three balls: a guess is right three times in five, and there is no relay yet\./);
    const from = Date.now();
    await p.click('#object');
    await p.waitForSelector('#after:not([hidden])');
    console.log(`demo at ${width}px: blocked after ${((Date.now() - from) / 1000).toFixed(1)} s; ${await p.words('#status')}`);
    assert.match(await p.words('#said'), /Blocked/);
    assert.equal((await p.$$('#txs tr')).length, 3);
    await p.click('[data-seat="6"]');
    assert.match(await p.words('#guess'), /Seat 7\? The chain cannot tell/);
    assert.ok(await p.evaluate(() => { const b = (s) => document.querySelector(s).getBoundingClientRect(); return b('#guess').bottom - b('#table').top < window.innerHeight; }), 'the table and the answer fit on one screen');
    await new Promise((r) => setTimeout(r, 900));
    await p.shot(`blocked-${width}`);
    // The visitor plays the creator, is refused, and then sees the other ending: once alone against it, once letting it pass.
    const press = (text) => p.evaluate((t) => [...document.querySelectorAll('#choices button')].find((b) => b.textContent.includes(t)).click(), text);
    const says = (pattern) => p.waitForFunction((s) => new RegExp(s).test(document.querySelector('#said').textContent), {}, pattern);
    await press('take it anyway');
    await says('Refused');
    assert.match(await p.words('#status'), /WrongStage/);
    assert.ok(await p.$eval('#choices button', (b) => { const r = b.getBoundingClientRect(); return r.top >= 0 && r.bottom <= window.innerHeight; }) || width < 800, 'the next step stays on screen');
    await p.shot(`refused-${width}`);
    await press('Skip three days');
    await says('now wants 0.4 BNB');
    await p.shot(`second-ask-${width}`);
    await press(width > 800 ? 'Let it pass' : 'Drop a black ball');
    await says('0.4 BNB went to the creator');
    assert.match(await p.words('#pot'), /^3\.8 BNB$/);
    assert.match(await p.words('#count'), width > 800 ? /Nobody objected/ : /One ball was not enough/);
    await p.shot(`paid-${width}`);
    console.log(`demo at ${width}px: the creator is refused, then a smaller ask is paid`);
    assert.equal((await p.$$('#flap a, #openfour a')).length, 12, 'every step on testnet has its transaction');
    if (width > 800) {
      const want = { take: 'WrongStage', twice: 'AlreadyDropped', late: 'BadProof', leave: 'BallotRunning', forge: 'BadProof' };
      for (const [name, error] of Object.entries(want)) {
        await p.click(`[data-try="${name}"]`);
        if (name === 'take') assert.match(await p.$eval(`[data-try="${name}"]`, (b) => b.nextElementSibling.textContent), /Preparing/, 'a cheat being prepared does not claim to be sending');
        await p.waitForFunction((n) => /\(\w+\)|went|Could/.test(document.querySelector(`[data-try="${n}"]`).nextElementSibling.textContent), {}, name);
        assert.match(await p.$eval(`[data-try="${name}"]`, (b) => b.nextElementSibling.textContent), new RegExp(`Refused.*${error}`), name);
      }
      console.log('demo: all five cheats refused by the contract');
    }
    assert.ok(await fits(p), `no sideways scroll at ${width} after the round`);
    if (shots) await p.screenshot({ path: `${shots}/full-${width}.png`, fullPage: true });
    assert.deepEqual(p.outside, [], 'the demo contacts nobody else');
    await p.close();
  }
  const p = await page(1280, 800);
  await p.goto(base);
  await p.click('#pass');
  await p.waitForFunction(() => /went to the creator/.test(document.querySelector('#said').textContent));
  assert.match(await p.words('#pot'), /^0\.4 BNB$/);
  await p.shot('passed');
  await p.close();
  console.log('demo: letting it pass pays the creator');
  // All five pressed at once, before their ballot exists: each still gets the contract's own answer.
  const q = await page(1280, 800);
  await q.goto(base);
  await q.$$eval('[data-try]', (buttons) => buttons.forEach((b) => b.click()));
  await q.waitForFunction(() => [...document.querySelectorAll('[data-try]')].every((b) => !b.disabled));
  for (const said of await q.$$eval('[data-try]', (buttons) => buttons.map((b) => b.nextElementSibling.textContent))) assert.match(said, /^Refused\./, said);
  await q.close();
  console.log('demo: five cheats pressed together are each refused');
}

/** The launch form says the terms that will actually be used, after rounding. */
async function launchForm() {
  const p = await page(1280, 900);
  await p.goto(`${base}launch.html`);
  await p.waitForFunction(() => /3 seats can block an ask/.test(document.querySelector('#summary').textContent));
  assert.match(await p.words('#summary'), /Tax: buys 3\.00%, sells 5\.00%, for 30 days after the launch; after that no new tax builds up for the vault\. You wait 72 hours \(259,200 seconds\)/);
  assert.match(await p.$eval('label[for="seat"]', (e) => e.textContent), /fractions allowed/);
  const set = (id, value) => p.$eval(id, (e, x) => { e.value = x; e.dispatchEvent(new Event('input', { bubbles: true })); }, value);
  await set('#buy', '3.14159'); // rounded to basis points before it is used
  assert.match(await p.words('#summary'), /Tax: buys 3\.14%, sells 5\.00%/);
  await set('#seat', '1000.5');
  assert.match(await p.words('#summary'), /locking 3,001\.5 tokens/);
  await set('#notice', '24.999'); // the hours are rounded for display; the seconds are exact
  assert.match(await p.words('#summary'), /\(262,796 seconds\)/);
  assert.deepEqual(p.outside, [], 'the launch form contacts nobody else');
  await p.close();
  console.log('launch form: the summary echoes the rounded tax, the exact wait and a fractional seat');
}

/** Switching accounts while a launch is on its way must not launch a token whose tax goes to the first one. */
async function launchSwitched() {
  const [first, second] = [`0x${'11'.repeat(20)}`, `0x${'22'.repeat(20)}`];
  const sent = [];
  let calls = 0;
  let asked;
  let release;
  const reading = new Promise((r) => { asked = r; });
  const held = new Promise((r) => { release = r; });
  // A stand-in node: plenty of test dollars and allowance, and it holds the second read until the account has changed.
  const { rpc, url } = await serve({ rpc: async (method) => {
    if (method === 'eth_chainId') return '0x61';
    if (method === 'eth_call') {
      if (++calls === 2) { asked(); await held; }
      return `0x${'f'.repeat(64)}`;
    }
    sent.push(method);
    throw new Error('not in this stand-in');
  } });
  const p = await page(375, 812);
  await inject(p, url, first);
  await p.goto(`${base}launch.html?factory=${first}&rpc=${encodeURIComponent(url)}`);
  assert.ok(await fits(p), 'no sideways scroll on the launch page at 375');
  await p.click('#connect');
  await p.waitForSelector('#go:not([disabled])');
  const logged = problems.length; // the page logs the refused launch to the console
  await p.click('#go');
  await reading;
  await p.evaluate((a) => window.ethereum.use(a), second);
  release();
  await p.waitForSelector('#go:not([disabled])');
  assert.match(await p.words('#status'), /account changed on the way, so nothing was launched/);
  assert.deepEqual(sent, [], 'nothing was sent for the launch');
  problems.length = logged;
  // The wallet locks or disconnects the site: the button to connect again has to come back.
  assert.ok(await p.$('#connect[hidden]'), 'no connect button while connected');
  await p.evaluate(() => window.ethereum.lock());
  await p.waitForSelector('#connect:not([hidden])', { timeout: 10_000 });
  assert.ok(await p.$('#go[disabled]'), 'nothing to launch with');
  await p.click('#connect');
  await p.waitForSelector('#go:not([disabled])');
  assert.ok(await p.$('#connect[hidden]'), 'connected again');
  assert.equal(await p.evaluate(() => window.ethereum.listeners()), 1, 'one listener after connecting twice');
  await p.close();
  // No node answers: say so in words, not as the library's "HTTP request failed."
  const q = await page(375, 812);
  await inject(q, url, first);
  await q.goto(`${base}launch.html?factory=${first}&rpc=${encodeURIComponent('http://127.0.0.1:1')}`);
  await q.click('#connect');
  await q.waitForSelector('#go:not([disabled])');
  const before = problems.length;
  await q.click('#go');
  await q.waitForFunction(() => /failed|reach/i.test(document.querySelector('#status').textContent));
  assert.equal(await q.words('#status'), 'Could not reach the node. Check your connection and press Launch again.');
  assert.ok(await q.$('#go:not([disabled])'), 'Launch can be pressed again');
  problems.length = before;
  await q.close();
  rpc.close();
  console.log('launch form: switching accounts mid-way stops the launch; a dead node is explained');
}

/** The local chain over HTTP, like a public node. */
async function serve(c) {
  const fail = new Set(); // methods the node refuses to answer
  const hold = new Map(); // methods the node answers only once the given promise settles
  const rpc = createServer(async (req, res) => {
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
    if (req.method === 'OPTIONS') return res.writeHead(204, cors).end();
    let body = '';
    for await (const x of req) body += x;
    const one = async ({ id, method, params }) => {
      await hold.get(method);
      await hold.get(params?.[0]?.data?.slice(0, 10)); // or one contract function, by its selector
      if (fail.has(method)) return { jsonrpc: '2.0', id, error: { code: -32000, message: 'the node is down' } };
      try { return { jsonrpc: '2.0', id, result: await c.rpc(method, ...(params ?? [])) }; } catch (e) {
        return { jsonrpc: '2.0', id, error: { code: e.code ?? -32000, message: e.message, data: e.data?.data ?? e.data } };
      }
    };
    const q = JSON.parse(body);
    res.writeHead(200, { ...cors, 'content-type': 'application/json' }).end(JSON.stringify(Array.isArray(q) ? await Promise.all(q.map(one)) : await one(q)));
  });
  await new Promise((r) => rpc.listen(0, '127.0.0.1', r));
  return { rpc, fail, hold, url: `http://127.0.0.1:${rpc.address().port}` };
}
/** A wallet extension that signs whatever it is asked to. `fresh`: it sits on another chain and, like MetaMask,
 *  has never heard of BNB Chain testnet until a page adds it. */
const inject = (p, url, account, fresh = false) => p.evaluateOnNewDocument((node, first, unknown) => {
    let account = first;
    let elsewhere = unknown;
    const heard = [];
    window.ethereum = {
      on: (name, f) => name === 'accountsChanged' && heard.push(f),
      removeListener: (name, f) => { const i = heard.indexOf(f); if (i >= 0) heard.splice(i, 1); },
      listeners: () => heard.length,
      lock: () => Promise.all(heard.map((f) => f([]))), // the pages see no account; asking again unlocks the same one
      use: (a) => { account = a; return Promise.all(heard.map((f) => f([a]))); },
      request: async ({ method, params }) => {
        if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [account];
        if (elsewhere && method === 'eth_chainId') return '0x1';
        if (elsewhere && method === 'wallet_switchEthereumChain') throw Object.assign(new Error('Unrecognized chain ID "0x61".'), { code: 4902 });
        if (method === 'wallet_addEthereumChain') {
          if (params[0].chainId !== '0x61' || !params[0].rpcUrls.length) throw new Error('wrong chain added');
          elsewhere = false;
          return null;
        }
        const r = await (await fetch(node, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json();
        if (r.error) throw Object.assign(new Error(r.error.message), r.error);
        return r.result;
      },
    };
  }, url, account, fresh);

async function live() {
  const { chain } = await import('../test/chain.mjs');
  const { groupOf, pathOf } = await import('../src/table.mjs');
  const c = await chain();
  const { url, rpc, fail, hold } = await serve(c);
  const [, creator, poster, h1, h2] = c.wallets;
  const token = await c.deploy('mocks/PlayToken');
  const wbnb = await c.deploy('mocks/PlayToken');
  const template = await c.deploy('openfour/BlackballTaxVault', [(await c.verifier()).address, 60, wbnb.address]);
  const funder = await c.deploy('mocks/Funder');
  const terms = encodeAbiParameters([{ type: 'tuple', components: ['address', 'uint256', 'uint32', 'uint32', 'uint32'].map((type) => ({ type })) }],
    [[creator.account.address, eth('1000'), 1, 600, 600]]);
  const opened = await c.sent(funder.write.open([template.address, token.address, wbnb.address, terms]));
  const vault = `0x${opened.logs.at(-1).data.slice(26)}`;
  const v = c.at(c.abi('openfour/BlackballTaxVault'), vault);
  await c.sent(c.wallets[0].sendTransaction({ to: vault, value: eth('2') }));
  await c.sent(token.write.mint([c.wallets[0].account.address, eth('1000000')]));
  await c.sent(token.write.transfer([h1.account.address, eth('1000')]));
  await c.sent(token.write.transfer([h2.account.address, eth('1000')]));

  const p = await page(1280, 900);
  p.on('dialog', (d) => { p.asked = d.message(); d.dismiss(); });
  await inject(p, url, h1.account.address, true);
  const be = (w) => p.evaluate((a) => window.ethereum.use(a), w.account.address);
  const until = (pattern) => p.waitForFunction((s) => new RegExp(s).test(document.querySelector('#status').textContent), { timeout: 60_000 }, pattern)
    .catch(async () => { throw new Error(`waited for "${pattern}", the page says "${await p.words('#status')}"`); });

  await p.goto(`${base}live.html?vault=${vault}&rpc=${encodeURIComponent(url)}`);
  await p.waitForSelector('#vault:not([hidden])');
  await p.click('#connect');
  await p.waitForSelector('#sit:not([hidden])');
  await p.evaluate(() => window.ethereum.lock());
  await p.waitForSelector('#connect:not([hidden])', { timeout: 10_000 });
  await p.click('#connect');
  await p.waitForSelector('#connect[hidden]');
  await p.waitForSelector('#sit:not([hidden])');
  // Pressed twice in a hurry: one allowance and one seat are sent, not two of each.
  const table = async () => v.read.table([0n, await v.read.tableSize()]);
  const seatOf = async (w) => (await table()).findIndex((s) => s.holder.toLowerCase() === w.account.address.toLowerCase());
  const pathOfSeat = async (i) => pathOf(groupOf(await table()), i);
  const sent = () => c.pub.getTransactionCount({ address: h1.account.address });
  const sentBefore = await sent();
  await p.$eval('#sit', (b) => { b.click(); b.click(); });
  await until('Take a seat: done');
  await new Promise((r) => setTimeout(r, 1000));
  assert.equal(await sent() - sentBefore, 2, 'a double press sent a transaction twice');
  assert.equal(await v.read.seatsTaken(), 1);

  // The wallet switches account while the node is silent: the first account's seat must not be shown as the second's.
  await p.waitForSelector('#leave:not([hidden])');
  const quiet = problems.length; // the failed read is logged to the console, as it should
  fail.add('eth_call');
  await be(h2);
  await until('Could not reach the node');
  assert.doesNotMatch(await p.words('#seat-text'), /holds seat/, 'the last account\u2019s seat stayed up');
  assert.ok(await p.$eval('#leave', (e) => e.hidden), 'Leave stayed up for an account whose seat was never read');
  fail.delete('eth_call');
  problems.length = quiet;
  await be(h1);
  await p.waitForSelector('#leave:not([hidden])');

  // The first account's balance is still on its way when the wallet switches and the new account's read fails:
  // what arrives late must not be shown as what the second account holds.
  let arrive;
  hold.set('0x70a08231', new Promise((r) => { arrive = r; })); // balanceOf(address)
  const first = be(h1); // starts a read for the first account, which stops at its balance
  // (the wallet call only returns once that read does, so it is not awaited yet)
  await new Promise((r) => setTimeout(r, 1500));
  hold.delete('0x70a08231');
  fail.add('eth_call');
  await p.$eval('#status', (e) => { e.textContent = ''; });
  await be(h2);
  await until('Could not reach the node');
  fail.delete('eth_call');
  arrive();
  await first;
  await p.waitForFunction(() => /no seat/.test(document.querySelector('#seat-text').textContent));
  assert.doesNotMatch(await p.words('#seat-text'), /It holds/, 'the last account\u2019s balance was shown as this one\u2019s');
  problems.length = quiet;
  await be(h1);
  await p.waitForSelector('#leave:not([hidden])');

  // A second holder sits down from another page: this one only gives the seat code and the allowance.
  await be(h2);
  await p.waitForSelector('#sit:not([hidden])');
  await p.click('#elsewhere summary');
  await p.click('#allow');
  await until('may now lock one seat');
  await p.click('#code');
  await until('Copy the seat code');
  const code = BigInt(await p.$eval('#seat-code', (e) => e.value));
  await c.sent(v.write.takeSeat([code], { account: h2.account }));
  assert.equal(await v.read.seatsTaken(), 2);
  // The code belongs to one vault and one account, so it goes away with either.
  await p.click('#open button');
  await p.waitForFunction(() => document.querySelector('#seat-code').value === '' && !document.querySelector('#vault').hidden);
  await p.click('#code');
  await p.waitForFunction((x) => document.querySelector('#seat-code').value === x, {}, String(code));
  await be(poster);
  await p.waitForFunction(() => document.querySelector('#seat-code').value === '');

  await be(creator);
  await p.waitForSelector('#asking:not([hidden])');
  await p.type('#amount', '1.5');
  await p.type('#reason', 'Marketing');
  await p.click('#asking button');
  await until('Ask: done');
  // The vault stores no reason, so the page has to read it from the ask's event.
  await p.waitForFunction(() => document.querySelector('#reason-given')?.textContent === 'Marketing', { timeout: 30_000 });
  await c.wait(601);
  await be(h1);
  await p.waitForSelector('#make:not([disabled])');
  await p.click('#make');
  await until('ball is ready');
  // The seat taken from outside can make a ball too, so its code was the right one.
  await be(h2);
  await p.waitForSelector('#make:not([disabled])');
  await p.$eval('#ball', (e) => { e.value = ''; });
  await p.click('#make');
  await p.waitForFunction(() => document.querySelector('#ball').value !== '');
  await be(h1);
  await p.waitForSelector('#make:not([disabled])');
  await p.$eval('#ball', (e) => { e.value = ''; });
  await p.click('#make');
  await p.waitForFunction(() => document.querySelector('#ball').value !== '');
  await p.shot('live');
  await p.click('#post');
  await until('Not posted');
  assert.match(p.asked, /everyone will assume/, 'posting from the seat’s own wallet is warned about');
  // The voter sends a link; somebody else opens it and posts the ball.
  await p.evaluate(() => { navigator.clipboard.writeText = async (s) => { window.copied = s; }; });
  await p.click('#link');
  await until('Link copied');
  const link = await p.evaluate(() => window.copied);
  assert.ok(!new URL(link).search.includes('proof') && link.includes('#ball='), 'the ball is not in the part of the address that a server sees');
  // Copying checks the ball first: garbage, an empty box and another ask's ball copy nothing.
  const refusedCopy = problems.length; // the page logs each refused copy to the console
  const put = (text) => p.$eval('#ball', (e, t) => { e.value = t; document.querySelector('#status').textContent = ''; }, text);
  await put('garbage-not-json');
  await p.click('#copy');
  await until('That is not a black ball');
  assert.equal(await p.evaluate(() => window.copied), link, 'garbage was copied');
  await put('garbage-not-json');
  await p.click('#link');
  await until('That is not a black ball');
  assert.equal(await p.evaluate(() => window.copied), link, 'garbage was copied as a link');
  await put('');
  await p.click('#copy');
  await until('There is no ball in the box');
  assert.equal(await p.evaluate(() => window.copied), link, 'an empty box was copied');
  const wrongAsk = JSON.parse(new URLSearchParams(new URL(link).hash.slice(1)).get('ball'));
  wrongAsk.ask = String(Number(wrongAsk.ask) + 1);
  await put(JSON.stringify(wrongAsk));
  await p.click('#copy');
  await until('another vault or ask');
  assert.equal(await p.evaluate(() => window.copied), link, 'another ask\'s ball was copied');
  problems.length = refusedCopy;
  await put('');
  const other = await page(375, 812);
  await inject(other, url, poster.account.address);
  // The link scrolls down to the ball. Scrolled smoothly, the button can move out from under the click on it.
  await other.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  await other.goto(link);
  await other.waitForFunction(() => /gave you a black ball/.test(document.querySelector('#status').textContent));
  await other.click('#connect');
  await other.waitForSelector('#post:not([disabled])');
  assert.ok(await fits(other), 'no sideways scroll, with a wallet connected');
  await other.shot('given');
  // Another vault is opened while the chain is still answering: the late "done" says which vault it is about,
  // and what has been put in the ball box since stays there.
  const more = await c.sent(funder.write.open([template.address, token.address, wbnb.address, terms]));
  const second = `0x${more.logs.at(-1).data.slice(26)}`;
  let answer;
  hold.set('eth_getTransactionReceipt', new Promise((r) => { answer = r; }));
  await other.click('#post');
  await other.waitForFunction(() => /Post the ball: waiting for the chain/.test(document.querySelector('#status').textContent));
  await other.$eval('#address', (e, a) => { e.value = a; }, second);
  await other.click('#open button');
  await other.waitForFunction(() => document.querySelector('#ball').value === '' && !document.querySelector('#vault').hidden);
  await other.$eval('#ball', (e) => { e.value = 'the next ball'; });
  answer();
  hold.clear();
  await other.waitForFunction(() => /Post the ball: done/.test(document.querySelector('#status').textContent));
  assert.match(await other.words('#status'), new RegExp(`done, on the vault at ${vault}, which is no longer the one open here`, 'i'));
  assert.equal(await other.$eval('#ball', (e) => e.value), 'the next ball', 'a late result cleared a ball put in the box since');
  await other.close();
  const stale = new URL(link);
  stale.hash = new URLSearchParams({ ball: JSON.stringify(wrongAsk) });
  const late = await page(375, 812);
  await late.goto(stale.href);
  await late.waitForFunction(() => /black ball for ask 2, but this vault is on ask 1/.test(document.querySelector('#status').textContent));
  assert.equal(await late.$eval('#ball', (e) => e.value), '', 'an expired ball was put in the box');
  await late.close();
  // Pasted where this vault is already open, the link changes only the part after the #, which loads nothing anew.
  const there = await page(375, 812);
  const bare = new URL(link);
  bare.hash = '';
  await there.goto(bare.href);
  await there.waitForSelector('#vault:not([hidden])');
  await there.evaluate(() => { window.kept = true; });
  await there.goto(link);
  await there.waitForFunction(() => /black ball (to post|for this ask)/.test(document.querySelector('#status').textContent), { timeout: 30_000 });
  assert.ok(await there.evaluate(() => window.kept), 'the page was loaded anew, so this did not test a change of the # alone');
  assert.equal(await there.$eval('#ball', (e) => e.value), new URLSearchParams(new URL(link).hash.slice(1)).get('ball'), 'a ball pasted as a link did not reach the box');
  await there.close();
  await p.waitForFunction(() => /blocked/.test(document.querySelector('#headline').textContent));
  assert.match(await p.words('#facts'), /Next asknot before \S/, 'a blocked vault says when the creator may ask again');
  console.log('live: sat down, asked, objected through a link that another wallet posted; the vault is at stage', await v.read.stage());

  await be(h1);
  await p.waitForSelector('#leave:not([hidden]):not([disabled])');
  // Another holder leaves between this page's last read and the press: the path out has to be the new one.
  const theirs = await seatOf(h2);
  await c.sent(v.write.leaveSeat([BigInt(theirs), await pathOfSeat(theirs)], { account: h2.account }));
  await p.click('#leave');
  await until('Leave: done');
  assert.equal(await token.read.balanceOf([h1.account.address]), eth('1000'));

  await c.wait(1300);
  await be(creator);
  await p.waitForSelector('#asking:not([hidden])');
  const refusedAmount = problems.length; // each refused amount is logged to the console
  const asks = await v.read.askCount();
  for (const bad of ['0', '', '-1', '1,5']) {
    await p.$eval('#amount', (e, x) => { e.value = x; document.querySelector('#status').textContent = ''; }, bad);
    await p.click('#asking button');
    await until('a number above zero');
  }
  assert.equal(await v.read.askCount(), asks);
  problems.length = refusedAmount;
  await p.$eval('#amount', (e) => { e.value = '0.5'; });
  await p.click('#asking button');
  await until('Ask: done');
  await c.wait(1201);
  await be(poster);
  await p.waitForSelector('#pay:not([hidden])');
  await p.click('#pay');
  await until('Pay: done');
  assert.equal(await v.read.pot(), eth('1.5'));
  console.log('live: left with every token, and an unopposed ask was paid');
  // Sent, then the node cannot say what became of it: the page must not leave that looking like nothing happened.
  await be(h1);
  await p.waitForSelector('#sit:not([hidden])');
  const logged = problems.length;
  fail.add('eth_getTransactionReceipt');
  await p.click('#allow');
  await until('sent, but the result could not be read[\\s\\S]*Check transaction 0x[0-9a-f]{64}');
  fail.clear();
  problems.length = logged;
  // A ball made for an ask whose ballot has since closed is refused by the page, not sent to the contract.
  await be(h1);
  await p.waitForSelector('#sit:not([hidden])');
  await p.click('#sit');
  await until('Take a seat: done');
  await be(creator);
  await p.waitForSelector('#asking:not([hidden])');
  await p.$eval('#amount', (e) => { e.value = '0.1'; });
  await p.click('#asking button');
  await until('Ask: done');
  await c.wait(601);
  await be(h1);
  await p.waitForSelector('#make:not([disabled])');
  await p.click('#make');
  await until('ball is ready');
  await be(poster);
  await p.waitForSelector('#post:not([disabled])');
  await c.wait(601); // the ballot closes while the page still shows it open
  const refusedPost = problems.length;
  await p.click('#post');
  await until('no longer open');
  assert.equal(Number((await v.read.getAsk([3n])).balls), 0, 'a ball was posted after the ballot closed');
  problems.length = refusedPost;
  await p.waitForFunction(() => /ball in the box cannot be posted/.test(document.querySelector('#status').textContent), { timeout: 30_000 });
  console.log('live: copy and link check the ball, posting rechecks the ask, and a stale ball is pointed out');

  // A transaction that went through stays "done" when the node then fails to answer the page's next read.
  await c.sent(v.write.pay());
  await be(creator);
  await p.waitForSelector('#asking:not([hidden])');
  await p.$eval('#amount', (e) => { e.value = '0.1'; });
  const unread = problems.length;
  fail.add('eth_getBlockByNumber');
  await p.click('#asking button');
  await until('Ask: done. The page could not read the vault again');
  fail.clear();
  assert.equal(await v.read.askCount(), 4n);
  problems.length = unread;

  // The ask moves on while the wallet is still signing: no ball is made for the one that was pressed for.
  await c.wait(601);
  await be(h1);
  await p.waitForSelector('#make:not([disabled])');
  await p.$eval('#ball', (e) => { e.value = ''; });
  let release;
  hold.set('personal_sign', new Promise((r) => { release = r; }));
  const moved = problems.length;
  await p.click('#make');
  await until('Sign the message');
  await c.wait(601);
  await c.sent(v.write.pay());
  await c.sent(v.write.ask([eth('0.1'), 'again'], { account: creator.account }));
  await be(h1); // the page reads the vault again
  release();
  hold.clear();
  await until('changed on the way, so no ball was made');
  assert.equal(await p.$eval('#ball', (e) => e.value), '', 'a ball was made for an ask that had moved on');
  problems.length = moved;

  // A seat taken from elsewhere while the button was still showing is not taken twice.
  await c.sent(v.write.leaveSeat([BigInt(await seatOf(h1)), await pathOfSeat(await seatOf(h1))], { account: h1.account }));
  await be(h1);
  await p.waitForSelector('#sit:not([hidden])');
  await c.sent(token.write.transfer([h1.account.address, eth('1000')]));
  await c.sent(token.write.approve([vault, eth('2000')], { account: h1.account }));
  await c.sent(v.write.takeSeat([123n], { account: h1.account }));
  const seats = await v.read.seatsTaken();
  await p.click('#sit');
  await until('already holds seat');
  assert.equal(await v.read.seatsTaken(), seats, 'a second seat was locked');
  console.log('live: an unread result stays done, a moved ask makes no ball, and a seat is not taken twice');
  // A read that began earlier and answers last must not put its older numbers back.
  await p.evaluate(() => {
    const real = window.fetch;
    window.fetch = async (...args) => {
      const answer = await real(...args);
      if (window.holdNext && String(args[1]?.body).includes('"eth_call"')) {
        window.holdNext = false;
        await new Promise((r) => { window.release = r; });
      }
      return answer;
    };
    window.holdNext = true;
  });
  const onScreen = () => p.$eval('#facts dd', (e) => e.textContent); // the first row: tax held
  const earlier = await onScreen();
  const slow = be(h1); // one answer of this read is held back until a later read is on screen
  await p.waitForFunction(() => window.release);
  await c.sent(c.wallets[0].sendTransaction({ to: vault, value: eth('5') }));
  await be(h1);
  const later = await onScreen();
  assert.notEqual(later, earlier, 'the later read shows the new tax');
  await p.evaluate(() => window.release());
  await slow; // the page has finished with the earlier read
  assert.equal(await onScreen(), later, 'an older read replaced newer numbers');
  console.log('live: a slow, older read does not replace newer numbers');
  await p.goto(`${base}live.html?vault=${token.address}&rpc=${encodeURIComponent(url)}`);
  await p.waitForFunction(() => /no Blackball vault/.test(document.querySelector('#error').textContent));
  // A vault on screen goes away when the next address turns out not to be one.
  const enter = async (address) => { await p.$eval('#address', (e, a) => { e.value = a; }, address); await p.click('#open button'); };
  const before = problems.length; // the page logs a refused address to the console, as it should
  await p.$eval('#ball', (e) => { e.value = 'a ball made for the vault on screen'; });
  await enter(vault);
  await p.waitForFunction(() => document.querySelector('#ball').value === '');
  for (const bad of [token.address, 'not an address']) {
    await p.$eval('#ball', (e) => { e.value = 'leftover'; });
    await enter(vault);
    await p.waitForSelector('#vault:not([hidden])');
    assert.equal(await p.$eval('#ball', (e) => e.value), '', 'the last ball stayed in the box after opening a vault');
    await p.$eval('#ball', (e) => { e.value = 'leftover'; document.querySelector('#seat-code').value = 'leftover'; document.querySelector('#status').textContent = 'Copied.'; });
    await enter(bad);
    await p.waitForFunction(() => document.querySelector('#error').textContent !== '');
    assert.equal(await p.$eval('#vault', (e) => e.hidden), true, `the old vault stayed up after ${bad}`);
    assert.equal(await p.$eval('#ball', (e) => e.value), '', `the last ball stayed in the box after ${bad}`);
    assert.equal(await p.words('#status'), '', `the last status stayed up after ${bad}`);
    assert.equal(await p.$eval('#seat-code', (e) => e.value), '', `the last seat code stayed up after ${bad}`);
  }
  problems.length = before;
  // A node that does not answer is not a vault that does not exist.
  const refused = problems.length;
  await p.goto(`${base}live.html?vault=${vault}&rpc=${encodeURIComponent('http://127.0.0.1:1')}`);
  await p.waitForFunction(() => /Could not reach the node.*press Open again/.test(document.querySelector('#error').textContent));
  assert.ok(await p.$eval('#vault', (e) => e.hidden), 'no vault is shown when no node answered');
  // Numbers that stop being refreshed say when they were read, and that the node is not answering.
  problems.length = refused;
  await p.goto(`${base}live.html?vault=${vault}&rpc=${encodeURIComponent(url)}`);
  await p.waitForSelector('#vault:not([hidden])');
  assert.match(await p.words('#freshness'), /Last updated/);
  const silent = problems.length; // the browser logs each refused connection, as it should
  rpc.close();
  await p.waitForFunction(() => /Last updated.*node is not answering/.test(document.querySelector('#freshness').textContent), { timeout: 45_000 });
  problems.length = silent;
  console.log('live: a silent node is not called a missing vault, and stale numbers say so');
}

/** The launch page against Flap's real Portal, on a local fork of BSC testnet. */
async function launch() {
  const { chain } = await import('../test/chain.mjs');
  const { generatePrivateKey, privateKeyToAddress } = await import('viem/accounts');
  const c = await chain(process.env.FORK_URL ?? 'https://bsc-testnet-rpc.publicnode.com');
  await c.rpc('evm_mine');
  const factory = await c.deploy('flap/BlackballFlapVaultFactory', [(await c.verifier()).address, 600]);
  const creator = await c.as(privateKeyToAddress(generatePrivateKey()));
  const { url, rpc } = await serve(c);
  for (const width of [375, 1280]) {
    const p = await page(width, 900);
    await inject(p, url, creator.account.address);
    await p.goto(`${base}launch.html?factory=${factory.address}&rpc=${encodeURIComponent(url)}`);
    await p.waitForFunction(() => /3 seats can block an ask, by locking 3,000 tokens, 0.3%/.test(document.querySelector('#summary').textContent));
    assert.ok(await fits(p), `no sideways scroll at ${width}`);
    await p.shot(`launch-${width}`);
    if (width < 800) { await p.close(); continue; }
    const set = (id, value) => p.$eval(id, (e, x) => { e.value = x; e.dispatchEvent(new Event('input', { bubbles: true })); }, value);
    await p.click('#connect');
    await p.waitForSelector('#go:not([disabled])');
    for (const [id, bad, good, why] of [['#seat', '20000', '1000', /Too expensive/], ['#balls', '1000000', '3', /from 1 to 20/]]) {
      await set(id, bad);
      assert.match(await p.words('#summary'), why);
      assert.ok(await p.$('#go[disabled]'), 'terms nobody could veto cannot be launched');
      await set(id, good);
    }
    await p.click('#go');
    await set('#seat', '1000');
    assert.ok(await p.$('#go[disabled]'), 'typing during a launch must not allow a second one');
    await p.waitForFunction(() => !document.querySelector('#done').hidden || !document.querySelector('#go').disabled)
      .then(async () => assert.ok(await p.$('#done:not([hidden])'), `launch stopped: ${await p.words('#status')}`));
    await p.shot('launched');
    const [token, vault] = await p.$$eval('#facts a', (l) => l.map((x) => x.textContent));
    assert.match(token, /7777$/);
    const portal = c.at(c.abi('flap/vendor/IPortal'), '0x000042108465206185A077Edc3F3fd2b49060000');
    assert.equal((await portal.read.getLaunchVault([token]))[0], vault, 'the Portal pays this vault');
    assert.equal((await c.at(c.abi('flap/BlackballFlapVault'), vault).read.terms()).payee, creator.account.address);
    await Promise.all([p.waitForNavigation(), p.click('#vault')]);
    await p.waitForSelector('#vault:not([hidden])');
    assert.match(await p.words('#facts'), /One seat1000 TRUST/);
    console.log('launch: a token launched from the page through Flap’s Portal, and its vault opens');

    // Someone who has none of the token: told so before anything is sent, then buys it on the page and sits down.
    const [, buyer] = c.wallets;
    await c.rpc('hardhat_setBalance', buyer.account.address, '0x56bc75e2d63100000');
    const q = await page(375, 812);
    await inject(q, url, buyer.account.address);
    await q.goto(`${base}live.html?vault=${vault}&rpc=${encodeURIComponent(url)}`);
    await q.waitForSelector('#vault:not([hidden])');
    await q.click('#connect');
    await q.waitForSelector('#buy:not([hidden])');
    await q.shot('no-tokens-375');
    const sent = () => c.pub.getTransactionCount({ address: buyer.account.address });
    const before = await sent();
    await q.click('#sit');
    await q.waitForFunction(() => /holds 0 TRUST.*Get test tokens/.test(document.querySelector('#status').textContent));
    assert.equal(await sent(), before, 'nothing was sent for a seat that cannot be paid for');
    await q.click('#buy');
    await q.waitForFunction(() => /Buy tokens: done|reverted|Error/.test(document.querySelector('#status').textContent));
    await q.waitForSelector('#buy[hidden]');
    await q.click('#sit');
    await q.waitForFunction(() => /Take a seat: done/.test(document.querySelector('#status').textContent));
    assert.equal(await c.at(c.abi('flap/BlackballFlapVault'), vault).read.seatsTaken(), 1);
    assert.ok(await fits(q), 'no sideways scroll on the vault page at 375');
    await q.shot('seated-375');
    await q.close();
    console.log('launch: a wallet without the token bought it on the vault page and took a seat');
  }
  rpc.close();
}

try {
  if (!only || only === 'launch') await launchForm();
  if (!only || only === 'launch') await launchSwitched();
  if (!only || only === 'demo') await demo();
  if (!only || only === 'live') await live();
  if (only === 'launch') await launch(); // needs a public node
  assert.deepEqual(problems, [], 'no errors in the browser console');
  console.log('ok');
} catch (e) {
  console.error(e, problems);
  process.exitCode = 1;
} finally {
  await browser.close();
  process.exit();
}
