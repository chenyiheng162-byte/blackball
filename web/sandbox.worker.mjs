// The demo's chain: the compiled contracts, unmodified, in an Ethereum virtual machine inside this browser tab.
// Nothing here is a mock of the vault. What is simulated is the clock, the token, the tax and the other holders.
import { createEVM } from '@ethereumjs/evm';
import { SimpleStateManager } from '@ethereumjs/statemanager';
import { Common, Hardfork, Mainnet } from '@ethereumjs/common';
import { Account, createAddressFromString, hexToBytes } from '@ethereumjs/util';
import { Identity } from '@semaphore-protocol/identity';
import { bytesToHex, decodeErrorResult, decodeFunctionResult, encodeAbiParameters, encodeDeployData, encodeFunctionData, keccak256, parseEther as eth, toHex } from 'viem';
import contracts from 'virtual:contracts';
import { groupOf, makeBall, pathOf } from '../src/table.mjs';

const DAY = 86_400;
const SEATS = 9;
const YOU = 3;
const OTHERS = [6, 1]; // which of the holders we play object
const TAX = eth('4.2');
const ASK = eth('3.8');
const SMALLER_ASK = eth('0.4');
const address = (name) => `0x${keccak256(toHex(`blackball demo ${name}`)).slice(26)}`;
const holder = (i) => address(`holder ${i}`);
const zk = { wasm: new URL('zk/semaphore-20.wasm', self.location.href).href, zkey: new URL('zk/semaphore-20.zkey', self.location.href).href };

async function world() {
  const state = new SimpleStateManager();
  const evm = await createEVM({ common: new Common({ chain: Mainnet, hardfork: Hardfork.Cancun }), stateManager: state });
  const w = { time: 1_800_000_000, txs: [] };
  const run = async (from, to, data, value = 0n) => {
    const caller = createAddressFromString(from);
    const header = {
      number: 1n, timestamp: BigInt(w.time), coinbase: createAddressFromString(address('miner')), difficulty: 0n,
      prevRandao: new Uint8Array(32), gasLimit: 100_000_000n, baseFeePerGas: 0n, getBlobGasPrice: () => 1n,
    };
    const { createdAddress, execResult } = await evm.runCall({
      caller, origin: caller, to: to && createAddressFromString(to), data: hexToBytes(data), value, gasLimit: 90_000_000n, block: { header },
    });
    if (execResult.exceptionError) {
      const raw = bytesToHex(execResult.returnValue);
      let error = execResult.exceptionError.error;
      try { error = decodeErrorResult({ abi: contracts.vault.abi, data: raw }).errorName; } catch { /* keep the EVM's own word */ }
      throw Object.assign(new Error(error), { reverted: true });
    }
    return { created: createdAddress?.toString(), out: bytesToHex(execResult.returnValue), gas: Number(execResult.executionGasUsed) };
  };
  const deploy = async (c, args = []) => (await run(address('deployer'), undefined, encodeDeployData({ abi: c.abi, bytecode: c.bytecode, args }))).created;
  const at = (abi, to) => ({
    send: async (from, functionName, args = [], value = 0n) => {
      const r = await run(from, to, encodeFunctionData({ abi, functionName, args }), value);
      return r.out === '0x' ? undefined : decodeFunctionResult({ abi, functionName, data: r.out });
    },
  });

  await state.putAccount(createAddressFromString(address('tax')), new Account(0n, eth('100')));
  const poseidon = await deploy({ abi: [], bytecode: contracts.poseidon });
  const link = (c) => ({ ...c, bytecode: c.bytecode.replace(/__\$[0-9a-f]{34}\$__/g, poseidon.slice(2)) });
  const verifier = await deploy(contracts.verifier);
  const token = at(contracts.token.abi, w.token = await deploy(contracts.token));
  const wrapped = await deploy(contracts.token);
  const template = await deploy(link(contracts.vault), [verifier, 60, wrapped]);
  const funder = await deploy(contracts.funder);
  const terms = encodeAbiParameters([{ type: 'tuple', components: ['address', 'uint256', 'uint32', 'uint32', 'uint32'].map((type) => ({ type })) }],
    [[address('creator'), eth('1000'), 3, DAY, 2 * DAY]]);
  w.address = await at(contracts.funder.abi, funder).send(address('deployer'), 'open', [template, w.token, wrapped, terms]);
  w.vault = at(contracts.vault.abi, w.address);
  await run(address('tax'), w.address, '0x', TAX);
  await token.send(address('deployer'), 'mint', [address('deployer'), eth('1000000')]);
  w.ids = [];
  w.sit = async (i) => {
    await token.send(address('deployer'), 'mint', [holder(i), eth('1000')]);
    await token.send(holder(i), 'approve', [w.address, eth('1000')]);
    w.ids[i] = new Identity();
    await w.vault.send(holder(i), 'takeSeat', [w.ids[i].commitment]);
  };
  for (let i = 0; i < SEATS; i++) await w.sit(i);
  w.read = (name, args) => w.vault.send(address('reader'), name, args);
  w.group = async () => groupOf(await w.read('table', [0n, 1000n]));
  await w.vault.send(address('creator'), 'ask', [ASK, 'Marketing. Trust me.']);
  w.time += DAY;
  w.ball = async (i) => makeBall(w.ids[i], await w.group(), await w.read('scope', [await w.read('askCount')]), zk);
  w.post = async (ball) => {
    await w.vault.send(address('poster'), 'blackball', [ball.nullifier, ball.proof]);
    w.txs.push({ from: address('poster'), nullifier: toHex(ball.nullifier), proof: encodeAbiParameters([{ type: 'uint256[8]' }], [ball.proof]) });
  };
  w.view = async () => {
    const ask = await w.read('getAsk', [await w.read('askCount')]);
    return { stage: Number(await w.read('stage')), pot: await w.read('pot'), balls: ask.balls, seats: ask.seats || SEATS, amount: ask.amount, txs: w.txs, vault: w.address };
  };
  return w;
}

let game;
let cheat;
/** The five buttons share one ballot and can be pressed together; the machine takes one transaction at a time. */
let turn = Promise.resolve();
/** Runs a call that the contract should refuse, and says how it refused. */
async function refusal(call) {
  try {
    await call();
    return { refused: false };
  } catch (e) {
    if (!e.reverted) throw e;
    return { refused: true, error: e.message };
  }
}
/** Black balls already in the box when the visitor arrives. */
const start = () => (game = (async () => {
  const w = await world();
  for (const i of OTHERS) await w.post(await w.ball(i));
  return w;
})());

const tries = {
  // Each runs on its own copy of the ballot, where the visitor has already dropped one ball.
  twice: (w) => w.post(w.mine),
  take: (w) => w.vault.send(address('creator'), 'pay'),
  leave: async (w) => w.vault.send(holder(YOU), 'leaveSeat', [BigInt(YOU), pathOf(await w.group(), YOU)]),
  late: (w) => w.post(w.lateBall),
  forge: async (w) => w.post({ nullifier: w.mine.nullifier + 1n, proof: w.mine.proof }),
};

const api = {
  async setup() {
    start();
    const w = await game;
    return { ...await w.view(), holders: Array.from({ length: SEATS }, (_, i) => holder(i)), you: YOU, creator: address('creator') };
  },
  async object() {
    const w = await game;
    const from = performance.now();
    const ball = await w.ball(YOU);
    const proved = performance.now();
    await w.post(ball);
    return { ...await w.view(), proveMs: Math.round(proved - from), checkMs: Math.round(performance.now() - proved) };
  },
  async letPass() {
    const w = await game;
    w.time += 2 * DAY;
    await w.vault.send(address('poster'), 'pay');
    return w.view();
  },
  attempt(name, progress) {
    const run = async () => {
      cheat ??= (async () => {
        const w = await world();
        await w.post(w.mine = await w.ball(YOU));
        return w;
      })();
      const w = await cheat;
      // The late holder's seat and proof are preparation too; only the post is the dishonest transaction.
      if (name === 'late' && !w.lateBall) {
        if (!w.ids[SEATS]) await w.sit(SEATS);
        w.lateBall = await w.ball(SEATS);
      }
      progress?.('sending');
      return refusal(() => tries[name](w));
    };
    const result = turn.then(run);
    turn = result.catch(() => {}); // one that could not run must not stop the next
    return result;
  },
  /** The creator tries to collect the blocked ask, on the visitor's own ballot. */
  async takeAnyway() {
    const w = await game;
    return { ...await refusal(() => w.vault.send(address('creator'), 'pay')), ...await w.view() };
  },
  /** Three days later: a smaller ask, with its notice period already over. */
  async askLess() {
    const w = await game;
    w.time += 3 * DAY;
    await w.vault.send(address('creator'), 'ask', [SMALLER_ASK, 'Listing fee. The invoice is in the chat.']);
    w.time += DAY;
    return w.view();
  },
};

self.onmessage = async ({ data: { id, method, args } }) => {
  try {
    self.postMessage({ id, result: await api[method](...args, (progress) => self.postMessage({ id, progress })) });
  } catch (e) {
    self.postMessage({ id, error: String(e?.message ?? e) });
  }
};
