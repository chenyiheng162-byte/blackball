// How to launch a token on Flap whose tax goes to a Blackball vault. Shared by the launch page, the scripts and the tests.
import { encodeAbiParameters, encodePacked, getContractAddress, keccak256, parseAbi, parseEther as eth, zeroAddress, zeroHash } from 'viem';

export const FLAP = {
  portal: '0x000042108465206185A077Edc3F3fd2b49060000',
  tokenImpl: '0x7777c57ff7dc441c1715b2e36fa581c48B782222',
  // Flap's own test dollar. Anyone can mint it.
  dollar: '0x190C989D5665a0e404B444b53CAE9AbCfb600157',
  router: '0xc9D63ddCB9549578057EAB6A83a543DdFEE2b8c3',
};
export const SUPPLY = eth('1000000');
/** Test dollars that go into the pool. Flap has a floor for this. */
export const POOL = eth('3500');
export const MAX_BALLS = 20;
/** How long a token launched here is taxed. Tax collected before then can still be waiting for the processor's dispatch(). */
export const TAX_DAYS = 30;

export const erc20 = parseAbi([
  'function mint(address,uint256)', 'function approve(address,uint256) returns (bool)', 'function deposit() payable',
  'function balanceOf(address) view returns (uint256)', 'function allowance(address,address) view returns (uint256)',
  'function totalSupply() view returns (uint256)', 'function symbol() view returns (string)', 'function decimals() view returns (uint8)',
]);

const TERMS = [{ type: 'tuple', components: ['address', 'uint256', 'uint32', 'uint32', 'uint32'].map((type) => ({ type })) }];
/** @param {{ payee: string, seat: bigint, balls: number, notice: number, ballot: number }} t */
export const termsData = (t) => encodeAbiParameters(TERMS, [[t.payee, t.seat, t.balls, t.notice, t.ballot]]);

/** Flap requires token addresses to end in 7777. This takes about 65,000 tries, so it lets the page breathe. */
export async function mineSalt(seed) {
  const bytecodeHash = keccak256(`0x3d602d80600a3d3981f3363d3d373d3d3d363d73${FLAP.tokenImpl.slice(2)}5af43d82803e903d91602b57fd5bf3`);
  for (let i = 0; ; i++) {
    const salt = keccak256(encodePacked(['string', 'uint256'], [seed, BigInt(i)]));
    if (getContractAddress({ opcode: 'CREATE2', from: FLAP.portal, salt, bytecodeHash }).endsWith('7777')) return salt;
    if (i % 1000 === 999) await new Promise((r) => setTimeout(r));
  }
}

/** The arguments of `launchTaxTokenV2` on Flap's Portal. All of the creator's tax goes to the vault `factory` makes. */
export function launchArgs({ factory, name, symbol, meta, salt, buyTax, sellTax, terms }) {
  return [{
    name, symbol, meta, totalSupply: SUPPLY, salt, quoteToken: FLAP.dollar, dexId: 0, poolQuote: POOL, poolToken: SUPPLY,
    buyTaxRate: buyTax, sellTaxRate: sellTax, taxDuration: TAX_DAYS * 86_400, antiFarmerDuration: 86_400,
    feeConfigs: [{ feeType: 4, bps: 10_000, configData: encodeAbiParameters(
      [{ type: 'tuple', components: [{ type: 'address' }, { type: 'bytes' }] }], [[factory, termsData(terms)]]) }],
    antiSniperMode: 0, exemptWindow: 0, exemptAddrs: [], creatorBuyQuote: 0n, extensionID: zeroHash, extensionData: '0x',
    commissionReceiver: zeroAddress,
  }, { target: 0, strategy: zeroAddress, amount: 0n, configData: '0x' }, { minOutputAmount: 0n, permitData: '0x' }];
}
