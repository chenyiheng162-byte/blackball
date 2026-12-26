# Code by others

- `contracts/flap/vendor/`: interfaces and base contracts from Flap's [FlapPoolLaunchVaultExample](https://github.com/flap-sh/FlapPoolLaunchVaultExample) at `29334f6`, MIT by their SPDX headers. Only import paths were changed.
- `contracts/openfour/vendor/`: interfaces and types from [openfour-docs](https://github.com/four-meme-community/openfour-docs) at `079a45e`, MIT by their SPDX headers. `scripts/openfour.json` holds ABIs and testnet addresses from the same repository.
- `web/zk/`: Semaphore v4 proving files for tree depth 20, unmodified. See `web/zk/README.md`.
- From npm: Semaphore (MIT), zk-kit LeanIMT (MIT), poseidon-solidity (MIT), Solady (MIT), viem (MIT), ethereumjs (MPL-2.0) and snarkjs (GPL-3.0).

The source here is MIT. The built site bundles snarkjs, so the files in `dist/` as a whole are distributed under GPL-3.0.
