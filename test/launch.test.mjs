// What the launch page says when it has no factory address. A stand-in page: no chain, no browser, no compiled contracts.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const { outputFiles: [bundle] } = await build({
  entryPoints: [fileURLToPath(new URL('../web/launch.mjs', import.meta.url))],
  bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'warning',
  plugins: [{
    name: 'virtual',
    setup(b) {
      b.onResolve({ filter: /^virtual:/ }, ({ path }) => ({ path, namespace: 'virtual' }));
      b.onLoad({ filter: /.*/, namespace: 'virtual' }, () => ({ loader: 'json', contents: '{"factory":[],"portal":[]}' }));
    },
  }],
});

let loads = 0;
/** Opens the page with this `fetch` and gives back the status line. */
async function open(fetch) {
  const elements = {};
  globalThis.document = { getElementById: (id) => (elements[id] ??= { value: '', textContent: '', addEventListener() {} }) };
  globalThis.location = { search: '' };
  globalThis.fetch = fetch;
  await import(`data:text/javascript,${encodeURIComponent(`${bundle.text}\n//${++loads}`)}`);
  return elements.status?.textContent ?? '';
}
const reply = (body, ok = true) => async () => ({ ok, json: async () => body });

test('addresses that did not load are not reported as a factory that is not deployed', async () => {
  for (const fetch of [async () => { throw new TypeError('fetch failed'); }, reply({}, false), async () => ({ ok: true, json: async () => JSON.parse('<html>') })]) {
    assert.match(await open(fetch), /could not load its contract addresses/);
  }
});

test('a list with no factory still says the factory is not deployed', async () => {
  assert.match(await open(reply({ vaults: {} })), /not on the public testnet yet/);
});

test('with a factory there is nothing to report', async () => {
  assert.equal(await open(reply({ flapFactory: `0x${'11'.repeat(20)}` })), '');
});
