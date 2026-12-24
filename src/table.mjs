// What a holder's client needs: the table of seats, read from the vault, and a proof made from it.
import { Group } from '@semaphore-protocol/group';
import { Identity } from '@semaphore-protocol/identity';
import { generateProof } from '@semaphore-protocol/proof';

export const TREE_DEPTH = 20;
export const BLACK = 1n;

/** What a wallet signs to get its seat's secret. The signature is the secret: it never goes on chain or to a server. */
export const seatMessage = (vault, chainId) => [
  'Blackball: my secret for one seat.',
  `Vault: ${vault.toLowerCase()}`,
  `Chain: ${chainId}`,
  'Sign this only on a Blackball page you trust. Whoever has this signature can see and cast your votes.',
].join('\n');

/** @param {(message: string) => Promise<string>} sign the wallet's personal_sign, which must be deterministic */
export async function seatIdentity(sign, vault, chainId) {
  return new Identity(await sign(seatMessage(vault, chainId)));
}

/**
 * The tree of seats, from `vault.table(0, size)`. Emptied seats are zero leaves.
 * For a ballot, use the size it was frozen at: `getAsk(id).size`, or `tableSize()` while `frozen` is false.
 * @param {{ commitment: bigint }[]} seats
 */
export function groupOf(seats) {
  const group = new Group();
  seats.forEach(({ commitment }, index) => {
    group.addMember(commitment || 1n); // Group refuses to add a zero, so add something and empty it.
    if (!commitment) group.removeMember(index);
  });
  return group;
}

/** The Merkle path `leaveSeat` asks for. */
export function pathOf(group, index) {
  return group.generateMerkleProof(index).siblings;
}

/**
 * Make a black ball. The result names the ask and nothing about the seat, so it can be handed to anyone to post.
 * @param {import('@semaphore-protocol/identity').Identity} identity
 * @param {Group} group the table exactly as it was when the ballot opened
 * @param {bigint} scope `vault.scope(askId)`
 * @param {{ wasm: any, zkey: any }} files
 */
export async function makeBall(identity, group, scope, files) {
  const index = group.indexOf(identity.commitment);
  if (index < 0) throw new Error('this secret has no seat at the table');
  const p = await generateProof(identity, group.generateMerkleProof(index), BLACK, scope, TREE_DEPTH, files);
  return { nullifier: BigInt(p.nullifier), proof: p.points.map(BigInt), root: BigInt(p.merkleTreeRoot) };
}
