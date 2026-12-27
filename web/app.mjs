import { formatEther } from 'viem';

const $ = (id) => document.getElementById(id);
let worker;
let stopped;
const waiting = new Map();
let calls = 0;
function receive({ data: { id, result, error, progress } }) {
  if (!waiting.has(id)) return;
  if (progress) return waiting.get(id)?.onProgress?.(progress);
  const { yes, no } = waiting.get(id);
  waiting.delete(id);
  if (error === undefined) yes(result);
  else no(new Error(error));
}
function stop(e) {
  stopped = new Error(e.message || 'the demo could not start');
  for (const { no } of waiting.values()) no(stopped);
  waiting.clear();
  fail(stopped); // the worker may also have stopped between clicks
}
const chain = (method, ...args) => new Promise((yes, no) => {
  if (stopped) return no(stopped);
  const onProgress = typeof args.at(-1) === 'function' ? args.pop() : undefined;
  waiting.set(++calls, { yes, no, onProgress });
  worker.postMessage({ id: calls, method, args });
});
const bnb = (wei) => `${Number(formatEther(wei)).toLocaleString('en', { maximumFractionDigits: 2 })} BNB`;
const short = (hex) => `${hex.slice(0, 8)}…${hex.slice(-4)}`;

// ─── The table ───
const NS = 'http://www.w3.org/2000/svg';
const el = (name, attrs, ...kids) => {
  const e = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  e.append(...kids);
  return e;
};
const SEATS = 9;
const YOU = 3;
const svg = $('table');
const SLOT = (i) => [234 + i * 46, 292];
let guessing = false;
function draw({ pot = '4.2 BNB', balls = 2 } = {}) {
  const seats = Array.from({ length: SEATS }, (_, i) => {
    const a = Math.PI / 2 + ((i - YOU) * 2 * Math.PI) / SEATS;
    const [x, y] = [280 + 222 * Math.cos(a), 226 + 180 * Math.sin(a)];
    const g = el('g', { class: `seat${i === YOU ? ' you' : ''}`, transform: `translate(${x} ${y})`, 'data-seat': i },
      el('circle', { class: 'chair', r: 29 }),
      el('text', { 'text-anchor': 'middle', y: 6, 'font-size': 17, 'font-weight': 700, fill: '#14211c' }, i === YOU ? 'You' : String(i + 1)));
    return g;
  });
  const places = [0, 1, 2].map((i) => el('circle', { cx: SLOT(i)[0], cy: SLOT(i)[1], r: 17, fill: '#0f3829' }));
  svg.replaceChildren(
    el('ellipse', { cx: 280, cy: 226, rx: 182, ry: 140, fill: '#164a38' }),
    ...seats,
    el('text', { x: 280, y: 156, 'text-anchor': 'middle', 'font-size': 16, fill: '#c4d8ce' }, 'Trading tax held'),
    el('text', { id: 'pot', x: 280, y: 200, 'text-anchor': 'middle', 'font-size': 42, 'font-weight': 700, fill: '#fff' }, pot),
    el('text', { id: 'count', x: 280, y: 246, 'text-anchor': 'middle', 'font-size': 16, fill: '#c4d8ce' }, `${balls} of 3 black balls`),
    ...places, ...Array.from({ length: balls }, (_, i) => marble(i)),
  );
}
const marble = (i) => el('g', { class: 'drop', transform: `translate(${SLOT(i)[0]} ${SLOT(i)[1]})` },
  el('circle', { r: 15, fill: '#0b0f0e' }), el('circle', { cx: -5, cy: -6, r: 4, fill: '#fff', opacity: 0.55 }));
draw();

function guess(target) {
  const seat = target.closest?.('.seat');
  if (!guessing || !seat || seat.classList.contains('you')) return;
  svg.querySelectorAll('.picked').forEach((s) => s.classList.remove('picked'));
  seat.classList.add('picked');
  $('guess').textContent = `Seat ${Number(seat.dataset.seat) + 1}? The chain cannot tell you if that is right. Two of these eight seats objected, so any guess is right one time in four.`;
}
svg.addEventListener('click', (e) => guess(e.target));
svg.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  e.preventDefault();
  guess(e.target);
});

// ─── The round ───
let failed = false;
function fail(e) {
  if (failed) return; // several pending clicks may receive the same error
  failed = true;
  console.error(e);
  $('first-click').hidden = true;
  $('status').textContent = 'The interactive demo stopped. Try reloading the page or watch the recording.';
  const video = Object.assign(document.createElement('a'), { href: 'demo.mp4', className: 'button', textContent: 'Watch the recorded demo' });
  $('choices').replaceChildren(video, again('Try again'));
}
async function setup() {
  try {
    worker = new Worker(new URL('sandbox.js', document.baseURI), { type: 'module' });
  } catch (e) {
    stopped = e;
    throw e;
  }
  worker.onmessage = receive;
  worker.onerror = stop;
  await chain('setup');
}
let isReady = false;
const ready = setup();
ready.then(() => { isReady = true; }, fail);
function busy(on) {
  $('object').disabled = $('pass').disabled = on;
  if (on) $('first-click').hidden = true; // the status line says what is happening now
}
async function wait() {
  if (!isReady) $('status').textContent = 'Setting the table: deploying the contract in this tab and making the other two proofs. About 10 s the first time…';
  await ready;
}

$('object').onclick = async () => {
  busy(true);
  try {
    await wait();
    $('status').textContent = 'Making a proof that you have a seat, without saying which…';
    const r = await chain('object');
    const drop = marble(2);
    drop.style.transform = 'translate(326px, 150px)';
    svg.append(drop);
    drop.getBoundingClientRect();
    drop.style.transform = `translate(${SLOT(2)[0]}px, ${SLOT(2)[1]}px)`;
    svg.querySelector('#count').textContent = 'Blocked';
    svg.querySelector('#pot').textContent = bnb(r.pot);
    $('said').innerHTML = '<strong>Blocked.</strong> The creator gets nothing.';
    $('situation').textContent = `The vault keeps all of the tax. The next ask has to wait three days, and that doubles each time.`;
    $('status').textContent = `Proof made in ${(r.proveMs / 1000).toFixed(1)} s on this device. The contract accepted it.`;
    $('choices').replaceChildren(button('Now be the creator: take it anyway', takeAnyway, 'main'));
    $('after').hidden = false;
    $('after-title').textContent = 'Who was it?';
    $('after-text').textContent = 'The creator is angry and wants names. Here is everything there is to look at.';
    $('txs').replaceChildren(...r.txs.map(({ from, nullifier }) => {
      const tr = document.createElement('tr');
      for (const t of [short(from), short(nullifier), 'not recorded']) tr.append(Object.assign(document.createElement('td'), { textContent: t }));
      return tr;
    }));
    guessing = true;
    $('guess').textContent = 'Two of the other seats objected too. Pick a seat if you think you know which.';
    svg.classList.add('guessing');
    svg.querySelectorAll('.seat:not(.you)').forEach((s) => {
      s.setAttribute('tabindex', 0);
      s.setAttribute('role', 'button');
      s.setAttribute('aria-label', `Guess seat ${Number(s.dataset.seat) + 1}`);
    });
  } catch (e) { fail(e); }
};

$('pass').onclick = async () => {
  busy(true);
  try {
    await wait();
    const r = await chain('letPass');
    draw({ pot: bnb(r.pot), balls: 2 });
    svg.querySelector('#count').textContent = 'Paid. Two balls were not enough';
    $('said').innerHTML = `<strong>${bnb(r.amount)} went to the creator.</strong>`;
    $('situation').textContent = 'Two days passed and the ballot closed one ball short. Whatever stays in the vault needs a new ask.';
    $('status').textContent = '';
    $('choices').replaceChildren(again('Go back and object'));
  } catch (e) { fail(e); }
};

function button(text, onclick, className = '') {
  return Object.assign(document.createElement('button'), { textContent: text, onclick, className });
}
const again = (text) => button(text, () => location.reload());

// After a block the visitor plays the creator, and is refused. Then a smaller ask shows the other ending.
const ifStuck = (f) => async () => {
  $('choices').querySelectorAll('button').forEach((b) => { b.disabled = true; });
  try { await f(); } catch (e) { fail(e); }
};
const takeAnyway = ifStuck(async () => {
  const { refused, error } = await chain('takeAnyway');
  if (!refused) throw new Error('the contract paid a blocked ask');
  $('said').innerHTML = '<strong class="no">Refused.</strong> The contract does not pay a blocked ask.';
  $('situation').textContent = 'The money stays where it is. After three days the creator may ask again.';
  $('status').textContent = `The contract’s answer: ${error}.`;
  $('choices').replaceChildren(button('Skip three days', askLess, 'main'));
});
const askLess = ifStuck(async () => {
  const r = await chain('askLess');
  draw({ pot: bnb(r.pot), balls: r.balls });
  stopGuessing();
  $('after-title').textContent = 'Who blocked the first ask?';
  $('pick').hidden = true;
  $('said').innerHTML = `The creator now wants <strong>${bnb(r.amount)}</strong>.<br>Reason given: “Listing fee. The invoice is in the chat.”`;
  $('situation').textContent = 'You hold seat 4 again. Nobody has objected so far.';
  $('status').textContent = '';
  $('choices').replaceChildren(button('Let it pass', () => finish(false), 'main'), button('Drop a black ball', () => finish(true)));
});
const finish = (object) => ifStuck(async () => {
  if (object) {
    $('status').textContent = 'Making a proof that you have a seat, without saying which…';
    await chain('object');
  }
  const r = await chain('letPass');
  draw({ pot: bnb(r.pot), balls: r.balls });
  svg.querySelector('#count').textContent = object ? 'Paid. One ball was not enough' : 'Paid. Nobody objected';
  $('said').innerHTML = `<strong>${bnb(r.amount)} went to the creator.</strong>`;
  $('situation').textContent = object
    ? 'You objected alone, and one holder cannot stop a payment that the others accept.'
    : 'A small ask with a good reason got through. The rest of the tax stays in the vault.';
  $('status').textContent = '';
  const proof = Object.assign(document.createElement('a'), { href: '#launchpads', className: 'button', textContent: 'See both endings on testnet' });
  $('choices').replaceChildren(proof, again('Play again'));
})();
function stopGuessing() {
  guessing = false;
  svg.classList.remove('guessing');
  $('guess').textContent = '';
}

// ─── Cheating ───
const WHY = {
  AlreadyDropped: 'This seat’s one-time code is already used.',
  WrongStage: 'The ballot is still open.',
  BadProof: 'The proof does not match the seats, or the code, that this ballot was opened with.',
  BallotRunning: 'Tokens stay locked until the ballot ends, so nobody votes with borrowed ones.',
};
document.querySelectorAll('[data-try]').forEach((button) => {
  const out = button.nextElementSibling;
  button.onclick = async () => {
    button.disabled = true;
    // Building the ballot and making proofs comes first; nothing is sent until the worker says so.
    out.textContent = 'Preparing the same ballot in this tab…';
    try {
      const { refused, error } = await chain('attempt', button.dataset.try,
        (stage) => { if (stage === 'sending') out.textContent = 'Sending the dishonest transaction…'; });
      out.className = refused ? '' : 'open';
      out.replaceChildren(Object.assign(document.createElement('strong'), { textContent: refused ? 'Refused. ' : 'It went through. ' }),
        refused ? `${WHY[error] ?? ''} (${error})` : 'That should not happen.');
    } catch (e) {
      out.textContent = `Could not run: ${e.message}`;
    }
    button.disabled = false;
  };
});

// ─── Evidence ───
fetch('deployments.json').then((r) => r.json()).then((d) => { $('launch').hidden = $('launch-here').hidden = !d.flapFactory; }).catch(() => {});
const evidence = await fetch('evidence.json').then((r) => r.json()).catch(() => ({}));
for (const [id, unit] of [['flap', 'test dollars'], ['openfour', 'test BNB']]) {
  const live = evidence[`${id}-testnet`];
  const e = live ?? evidence[`${id}-fork`];
  if (!e) continue;
  const n = (x) => `${Number(x).toLocaleString('en', { maximumSignificantDigits: 4 })} ${unit}`;
  const at = (kind, id) => `https://testnet.bscscan.com/${kind}/${id}`;
  const tx = (name) => live && at('tx', live.tx[name].hash);
  const rows = [
    ['Where', live ? (id === 'openfour' ? 'BNB Chain testnet, on our own copy of OpenFour' : 'BNB Chain testnet') : 'A local copy (fork) of BNB Chain testnet, with the launchpad’s real contracts'],
    ['Token made', id === 'openfour' ? 'through OpenFour’s Core code' : 'through Flap’s own Portal', tx(id === 'openfour' ? 'create the token through OpenFour Core' : 'launch through Flap Portal')],
    ['Tax earned', n(e.taxReceived) + (live && id === 'openfour' ? ', most of it in this' : ''), live && at('tx', live.taxArrived?.hash ?? live.tx['pass the tax on'].hash)],
    ['Blocked', `${n(e.blocked.amount)}, by ${e.blocked.balls} of ${e.blocked.seats} seats`, tx('black ball from one of the seats (3)')],
    ['Then paid', `${n(e.paid.amount)}, a smaller ask nobody objected to`, tx('pay the second ask')],
  ];
  $(id).replaceChildren(...rows.flatMap(([k, v, href]) => {
    const dd = document.createElement('dd');
    dd.append(v, ...(href ? [' ', Object.assign(document.createElement('a'), { href, textContent: 'transaction' })] : []));
    return [Object.assign(document.createElement('dt'), { textContent: k }), dd];
  }));
  if (live) {
    $(`${id}-proof`).href = tx('black ball from one of the seats (3)');
    $('proof').hidden = false;
  }
  if (live) {
    const a = Object.assign(document.createElement('a'), { href: `live.html?vault=${e.vault}`, textContent: 'Open this vault' });
    const dd = document.createElement('dd');
    dd.append(a, ' or ', Object.assign(document.createElement('a'), { href: at('address', e.vault), textContent: 'see its contract' }));
    $(id).append(Object.assign(document.createElement('dt'), { textContent: 'Vault' }), dd);
  }
}
