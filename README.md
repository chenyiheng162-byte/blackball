# Blackball

**A secret veto for token holders over what a creator takes out of the trading tax.** For Flap and Four.meme (OpenFour) on BNB Chain.

Many meme tokens charge a tax on every trade, and that money goes to the creator. Holders can complain in the creator's own chat, where complaining gets people muted.

With Blackball the tax goes to a vault. To take any of it, the creator has to ask in public and wait. Holders who locked some tokens for a seat can each drop one black ball. Enough of them, and the money stays. A zero-knowledge proof shows that a ball came from *a* seat. It does not show which.

BNB Chain Privacy Hackathon, tracks: Flap (*Privacy-Powered Token Launches*) and Four.meme (*Private Moves, Public Memes*).

> Testnet project. Not audited. Not affiliated with Flap or Four.meme.

## Try it

Open the site and press **Drop a black ball**. No wallet is needed. The page runs the compiled vault contract in an Ethereum virtual machine inside the tab, and makes a real Semaphore proof on your device. The money, the clock and the other holders are simulated. Below the table are five ways to cheat; the contract refuses each one.

`launch.html` launches a token through Flap's Portal on testnet, with its tax going to a new Blackball vault. It refuses a block that needs more than 20 balls or seats worth more than 5% of the supply. It accepts notice and ballot periods as short as about 10 minutes, so holders must check them.

`live.html` is the page for a real vault on BNB Chain testnet: take a seat, object, post a ball for someone else, ask, pay, leave.

```sh
npm ci
npm test                 # 13 tests with real proofs, on a local chain
npm run test:fork        # both launchpads' real contracts, on a local fork of BSC testnet
npm run web:build        # the site, in dist/
npm run web:check        # uses the site in headless Chrome (set CHROME to its path if not on a Mac)
npm run web:check launch # launches a token from the launch page, on a local fork of BSC testnet
```

Node 22.13 or newer.

## How a round goes

1. **The tax arrives.** The token's own contract pays the vault.
2. **Holders take seats.** A seat locks a fixed number of tokens and stores a commitment to a secret. The tokens come back when the holder leaves.
3. **The creator asks** for an amount and gives a reason. A notice period starts, in which more holders can sit down.
4. **The ballot opens.** The set of seats is frozen. Nobody can leave, so nobody votes with borrowed tokens.
5. **Holders object, or do nothing.** Anyone can post a ball for a voter and pays the gas for it. The voter's own wallet never has to appear. The vault pays nothing for a ball: a reward would let the creator empty it with balls from seats of their own.
6. **The ask is blocked or paid.** Once blocked, the next ask must wait. The wait doubles with each refusal, up to 32 times the first, and each paid ask takes back one doubling. So a tiny ask, even of one wei, cannot wipe a long record. If the ballot ends without enough balls, anyone can trigger the payment, which can only go to the creator's fixed address.

Black balls are counted against a fixed number, not a share of the seats. A creator who fills the table with friends cannot stop a block. The seats needed for one can cost at most 5% of the supply, checked at every ask, and a vault can demand at most 20 balls.

## Who can see what

| | Everyone | Only the holder |
|---|---|---|
| Who has a seat | yes | |
| The amount asked for, and the reason | yes | |
| How many balls were dropped, when, and which wallet posted them | yes | |
| Which seat a ball came from | no | yes |
| Whether a given seat objected or stayed out | no | yes |

What anyone can check: the balls are valid and come from different seats, the set of voters was fixed before voting, and the money moved only as the rules allow.

## The two launchpads

| | Flap | Four.meme |
|---|---|---|
| What it is | a Pool Launch vault and its factory (`contracts/flap/`) | an OpenFour TaxVault template (`contracts/openfour/`) |
| How a creator chooses it | the factory's address in the launch's `VAULT` fee slot | the template's address under Unverified Royalty (`ForwardVault`) |
| Fee to us | none | none: `authorWallet()` is zero, which waives the 6% |
| Who can change the code | Flap's Guardian, as Flap's rules require | nobody |
| Who may ask | the creator, or Flap's Guardian. Only the creator's address is ever paid | the creator |

`npm run test:fork` runs a full round on each, on a local fork of BSC testnet:

- **Flap**: launches through the deployed Portal, trades in the real pool until the token turns its tax into dollars, and dispatches it to the vault.
- **OpenFour**: creates a tax token through the Core in OpenFour's developer deployment. The tax passes through the real `ForwardVault`. Core accepts only tokens that its signer approved, so the test makes one of its own wallets the signer on the fork.

In both, five holders sit down, three object, the ask for 90% is blocked, a later ask for 10% is paid, and a holder leaves with every token. The numbers are in [`docs/evidence/`](docs/evidence).

`scripts/testnet.mjs` runs the same code on public testnet and records every transaction.

## Not done, and limits

- **Public testnet: not run yet.** Until `docs/evidence/` has a `-testnet.json` file, everything above ran on local forks only.
- **You hide among the seats.** Three balls from five seats leave little doubt. The live page warns when a ballot has fewer than twice as many seats as balls needed.
- **The creator can take seats too**, through other wallets. The crowd you hide in is then smaller than it looks, and only the creator knows by how much.
- **Blocked money has no other way out.** It waits in the vault for an ask that holders let through. Nobody else gets it, so no holder gains by objecting. If every ask is blocked, it stays there for good.
- **Nobody is notified.** Holders have to watch the vault, or its `Asked` event, to know that a ballot is coming.
- **Your wallet can give you away.** A ball posted by the wallet that holds the seat names it. The live page warns about this. We run no relay service: use another wallet, or give the text to someone who will post it.
- **Network privacy is out of scope.** The RPC node sees your IP address. Balls posted soon after each other may look related.
- **A veto can be abused.** Whoever locks enough for the required seats can block every ask, for as long as they stay.
- **The secret is a wallet signature.** You can recover it on any device, and so can a fake site that gets you to sign the same message. It would learn how you voted and could vote for you. It could not take your tokens.
- **The creator still sets the terms**, and is paid if nobody objects. Holders must read the seat size and the periods before they rely on them.
- **Only the tax is covered**, not tokens the creator bought or received. The creator can also choose another vault for the next token.
- Neither launchpad has reviewed or listed these contracts. On BNB Chain mainnet, Flap must first enable a factory.

## Layout

`contracts/BlackballVault.sol` has all the rules. The two adapters add only setup and self-description. `src/table.mjs` is the voter's side: the tree of seats, the secret and the proof. `src/flap.mjs` builds a launch. Both are shared by the tests, the scripts and the site.

Proofs: [Semaphore](https://semaphore.pse.dev) v4, its verifier and its public trusted setup, unmodified. Every proof uses tree depth 20.

## AI use

Most of the code, tests and text was written with AI assistance (Claude) and checked by running the tests listed above.

MIT. See [NOTICE.md](NOTICE.md) for code by others, and for the license of the built site.
