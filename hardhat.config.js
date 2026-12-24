import { defineConfig } from 'hardhat/config';

const settings = { optimizer: { enabled: true, runs: 200 }, evmVersion: 'cancun', viaIR: true };

export default defineConfig({
  solidity: {
    profiles: { default: { version: '0.8.28', settings } },
    npmFilesToBuild: ['@semaphore-protocol/contracts/base/SemaphoreVerifier.sol'],
  },
  networks: { local: { type: 'edr-simulated', chainType: 'l1', chainId: 97 } },
});
