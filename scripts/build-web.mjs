// Builds the site into dist/. Contract code comes straight from artifacts/, so the demo runs what was tested.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { build } from 'esbuild';
import poseidonSolidity from 'poseidon-solidity';

const at = (p) => new URL(`../${p}`, import.meta.url);
const json = (p) => JSON.parse(readFileSync(at(p)));
const pick = ({ abi, bytecode }) => ({ abi, bytecode });
const contracts = {
  vault: pick(json('artifacts/contracts/openfour/BlackballTaxVault.sol/BlackballTaxVault.json')),
  token: pick(json('artifacts/contracts/mocks/PlayToken.sol/PlayToken.json')),
  funder: pick(json('artifacts/contracts/mocks/Funder.sol/Funder.json')),
  verifier: pick(json('artifacts/@semaphore-protocol/contracts/base/SemaphoreVerifier.sol/SemaphoreVerifier.json')),
  poseidon: `0x${poseidonSolidity.PoseidonT3.data.slice(66)}`,
};
const virtual = {
  name: 'virtual',
  setup(b) {
    b.onResolve({ filter: /^virtual:/ }, ({ path }) => ({ path, namespace: 'virtual' }));
    b.onLoad({ filter: /.*/, namespace: 'virtual' }, ({ path }) => ({
      loader: 'json',
      contents: JSON.stringify(path === 'virtual:contracts' ? contracts : {
        vault: contracts.vault.abi,
        portal: json('artifacts/contracts/flap/vendor/IPortal.sol/IPortal.json').abi,
        factory: json('artifacts/contracts/flap/BlackballFlapVaultFactory.sol/BlackballFlapVaultFactory.json').abi,
      }),
    }));
  },
};
rmSync(at('dist'), { recursive: true, force: true });
mkdirSync(at('dist'));
const { metafile } = await build({
  entryPoints: { app: 'web/app.mjs', live: 'web/live.mjs', launch: 'web/launch.mjs', sandbox: 'web/sandbox.worker.mjs' },
  absWorkingDir: at('.').pathname, outdir: 'dist', bundle: true, format: 'esm', splitting: false, minify: true, target: 'es2022',
  platform: 'browser', plugins: [virtual], metafile: true, define: { 'process.env.NODE_DEBUG': 'undefined', global: 'globalThis' }, logLevel: 'warning',
});
for (const f of ['index.html', 'live.html', 'launch.html', 'style.css', 'icon.svg', 'deployments.json', 'zk']) cpSync(at(`web/${f}`), at(`dist/${f}`), { recursive: true });
const evidence = Object.fromEntries(['flap-testnet', 'openfour-testnet', 'flap-fork', 'openfour-fork']
  .filter((n) => existsSync(at(`docs/evidence/${n}.json`))).map((n) => [n, json(`docs/evidence/${n}.json`)]));
writeFileSync(at('dist/evidence.json'), JSON.stringify(evidence));
writeFileSync(at('dist/.nojekyll'), '');
if (existsSync(at('docs/demo.mp4'))) cpSync(at('docs/demo.mp4'), at('dist/demo.mp4'));
// The built files travel with their licenses: snarkjs is GPL-3.0.
for (const [from, to] of [['LICENSE', 'LICENSE'], ['NOTICE.md', 'NOTICE.md'], ['node_modules/snarkjs/COPYING', 'COPYING']]) cpSync(at(from), at(`dist/${to}`));
for (const [file, { bytes }] of Object.entries(metafile.outputs)) console.log(file, `${Math.round(bytes / 1024)} KB`);
