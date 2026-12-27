// Exercise the home page with a worker that cannot start or stops between clicks.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';

async function page(t, Worker, scenario) {
  const elements = new Map();
  const element = () => ({
    setAttribute() {}, append() {}, addEventListener() {},
    replaceChildren(...children) { this.children = children; },
  });
  const get = (id) => {
    if (!elements.has(id)) elements.set(id, element());
    return elements.get(id);
  };
  t.mock.method(console, 'error', () => {});
  t.mock.method(globalThis, 'fetch', async () => ({ json: async () => ({}) }));
  const attempt = Object.assign(get('attempt'), { dataset: { try: 'take' }, nextElementSibling: element() });
  globalThis.document = {
    baseURI: 'https://example.invalid/blackball/', getElementById: get,
    createElementNS: element, createElement: element, querySelectorAll: (selector) => selector === '[data-try]' ? [attempt] : [],
  };
  globalThis.Worker = Worker;
  t.after(() => { delete globalThis.document; delete globalThis.Worker; });
  await import(`../web/app.mjs?${scenario}`);
  return get;
}

function checkRecovery(get) {
  assert.match(get('status').textContent, /demo stopped/i);
  assert.equal(get('first-click').hidden, true);
  const choices = get('choices').children;
  assert.ok(choices.some((item) => item.href === 'demo.mp4'));
  assert.ok(choices.some((item) => /try again/i.test(item.textContent) && typeof item.onclick === 'function'));
}

test('a browser that blocks workers still offers the recorded round', async (t) => {
  const get = await page(t, class { constructor() { throw new Error('Worker blocked'); } }, 'blocked');
  checkRecovery(get);
});

test('a worker that stops after setup cannot leave the next click waiting forever', async (t) => {
  let worker;
  const get = await page(t, class {
    postMessage({ id, method }) {
      assert.equal(method, 'setup');
      worker = this;
      this.onmessage({ data: { id, result: {} } });
    }
  }, 'stopped');
  worker.onerror({ message: 'Worker stopped' });
  checkRecovery(get);
});

test('a crash during setup releases a waiting click and all later requests', { timeout: 2000 }, async (t) => {
  let worker;
  const get = await page(t, class {
    postMessage({ method }) {
      assert.equal(method, 'setup');
      worker = this;
    }
  }, 'waiting');
  const vote = get('object').onclick();
  worker.onerror({ message: 'Worker stopped' });
  await vote;
  checkRecovery(get);
  const attempt = get('attempt');
  await attempt.onclick();
  assert.match(attempt.nextElementSibling.textContent, /Worker stopped/);
  assert.equal(attempt.disabled, false);
});

const source = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');

test('the first choice says that setup starts on load and needs no wallet', () => {
  const hint = source('web/index.html').match(/id="first-click">([^<]+)</)?.[1];
  assert.match(hint, /No wallet needed.*contract and proofs.*on load.*~10 s, a few MB/);
});

test('the seat form and the guide explain the cutoff before a holder locks tokens', () => {
  const seatForm = source('web/live.html').split('id="seat"')[1].split('id="sit"')[0];
  assert.match(seatForm, /after voting opens.*cannot vote.*cannot leave until voting ends/);
  const guide = source('README.md');
  assert.match(guide, /Seats taken after voting opens cannot vote on this ask/);
  assert.doesNotMatch(guide, /or sit down after voting began \| the contract refuses/);
});

test('the demo explains when a holder can leave without claiming to prevent all borrowing', async (t) => {
  const get = await page(t, class {
    postMessage({ id, method }) {
      const result = method === 'attempt' ? { refused: true, error: 'BallotRunning' } : {};
      this.onmessage({ data: { id, result } });
    }
  }, 'leave');
  const attempt = get('attempt');
  attempt.dataset.try = 'leave';
  await attempt.onclick();
  const [, explanation] = attempt.nextElementSibling.children;
  assert.match(explanation, /Tokens stay locked while voting is open/);
  assert.doesNotMatch(explanation, /nobody votes with borrowed/);
});

test('a stale leave request reports the voting lock without saying new seats are closed', () => {
  const live = source('web/live.mjs');
  assert.equal(live.match(/BallotRunning: '([^']+)'/)?.[1], 'You cannot leave your seat while voting is open.');
});
