# Blackball

**A secret veto for token holders over what a creator takes out of the trading tax.** For Flap and Four.meme (OpenFour) on BNB Chain.

Many meme tokens charge a tax on every trade, and that money goes to the creator. Holders can complain in the creator's own chat, where complaining gets people muted.

With Blackball the tax goes to a vault. To take any of it, the creator has to ask in public and wait. Holders who locked some tokens for a seat can each drop one black ball. Enough of them, and the money stays. A zero-knowledge proof shows that a ball came from *a* seat. It does not show which.

BNB Chain Privacy Hackathon, tracks: Flap (*Privacy-Powered Token Launches*) and Four.meme (*Private Moves, Public Memes*).

> Testnet project. Not audited. Not affiliated with Flap or Four.meme.

## Try it

Open the site and press **Drop a black ball**. No wallet is needed. The page runs the compiled vault contract in an Ethereum virtual machine inside the tab, and makes a real Semaphore proof on your device. The money, the clock and the other holders are simulated. Below the table are five ways to cheat; the contract refuses each one.

`launch.html` launches a token through Flap's Portal on testnet, with its tax going to a new Blackball vault. It refuses a block that needs more than 20 balls or seats worth more than 5% of the supply. It accepts notice and ballot periods as short as about 10 minutes, so holders must check them.

`live.html` is the page for a real vault on BNB Chain testnet: take a seat, object, post a ball for someone else (they can send it to you as a link), ask, pay, leave. If another page takes the seat, such as a launchpad's page for the vault, `live.html` gives the seat code (`takeSeat`'s `commitment`) and sets the token allowance.

```sh
npm ci
npm test                 # 13 tests with real proofs, on a local chain
npm run test:fork        # both launchpads' real contracts, on a local fork of BSC testnet
npm run web:build        # the site, in dist/
npm run web:check        # uses the site in headless Chrome (set CHROME to its path if not on a Mac)
npm run web:check launch # launches a token from the launch page, on a local fork of BSC testnet
npm run verify:testnet   # checks the recorded testnet rounds, and that the deployed code is this code; read only, no wallet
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

## On BSC testnet

Both rounds ran on the public testnet on 2026-12-24. All eight wallets are ours, so nobody was really anonymous.

### Flap

- Factory [`0x5aeffa0fcceb09d0d9fe3f870d4524ecb4376802`](https://testnet.bscscan.com/address/0x5aeffa0fcceb09d0d9fe3f870d4524ecb4376802)
- Token launched through Flap's Portal [`0xc4522767F55D9090c4Eb534829D89c4336a97777`](https://testnet.bscscan.com/address/0xc4522767F55D9090c4Eb534829D89c4336a97777)
- Its vault [`0x900fEfA7587CaEE77426AFf89b47cC34D6DDE229`](https://testnet.bscscan.com/address/0x900fEfA7587CaEE77426AFf89b47cC34D6DDE229)

[Launch](https://testnet.bscscan.com/tx/0xcf4e3d08696cc2c7867cf57eb5d3256620b93407e6cb8cddb5cb277b2f7ce794), [tax dispatched to the vault](https://testnet.bscscan.com/tx/0x2a220c1caf4e599c4ff7c862e337bdb95dfbc4e5c72141f990a6958558e6b652) (161.33 test dollars), five seats taken, [ask for 90%](https://testnet.bscscan.com/tx/0x70d432d252172cf2ca49ccb490cc8fd98b959ca4440000af7a95a7758c10dce2), three black balls posted by a wallet with no seat ([1](https://testnet.bscscan.com/tx/0x57adf62b052c7392528a73464a8c7b0ef900fa3f27267ba3e0c42d5928184c1d), [2](https://testnet.bscscan.com/tx/0x8c72e37cfbea68627f1ddafc8533d2bcf4819708299d11cc3fa4df97aa35684e), [3](https://testnet.bscscan.com/tx/0xe1eec0661227a51c86ac52d7d6052e9ffc0a0187867af9c9c19579e87a53bc75)), which blocked it. Then [ask for 10%](https://testnet.bscscan.com/tx/0x3bf9a4cd2170c0e810e3fb4f6f5ce4eef498b14fdeeb4e5417e8828fc1555d75), nobody objected, [paid](https://testnet.bscscan.com/tx/0xd327212e17b1d4c0c98249ebf1f1e0f4d15c89963093bc7beb6d0b0b6d808604) (16.13 test dollars), and [one holder left](https://testnet.bscscan.com/tx/0xa36a206cb95e39649b21e88d8c66222b9e707c9f629f88dd4216a1191743844f) with every token. All of them are listed in [`docs/evidence/flap-testnet.json`](docs/evidence/flap-testnet.json).

### Four.meme (OpenFour)

This ran on **our own copy of OpenFour**, not on Four.meme's deployment: new proxies that we own, using the implementation code and the ForwardVault that OpenFour already has on testnet. Core creates only tokens that its signer approved, and on our copy we are the signer. The amounts are tiny, because test BNB is scarce.

- Our copy of Core [`0x659E680A8E47b2e51119637621495F8761D9D278`](https://testnet.bscscan.com/address/0x659E680A8E47b2e51119637621495F8761D9D278)
- Vault template [`0x75a80e4585d3a1d7db68def96912d3374a7c4445`](https://testnet.bscscan.com/address/0x75a80e4585d3a1d7db68def96912d3374a7c4445)
- Token [`0xeB515A51Ea2E0CB96597Ac9d064220346eDc3101`](https://testnet.bscscan.com/address/0xeB515A51Ea2E0CB96597Ac9d064220346eDc3101)
- Its vault [`0xA9826bc6a5826b520Fe1700b6Bf5C4019874aff4`](https://testnet.bscscan.com/address/0xA9826bc6a5826b520Fe1700b6Bf5C4019874aff4)

[Token created through Core](https://testnet.bscscan.com/tx/0xc5d88d496611627398bd4b0754a377ed22b6203db8cdcfe10274ef8d6cb1b0c0), [tax passed to the vault](https://testnet.bscscan.com/tx/0xfbf794bd52729dad79948b909a7058d3be6baa57b115e3a1b3566020b9563477) (0.000212 test BNB), [ask for 90%](https://testnet.bscscan.com/tx/0x5c45b910070679e3591e8a6d0e347d37e196df95d59983eacf69eeb5e0a9f737), three black balls ([1](https://testnet.bscscan.com/tx/0xe3d21ba1be5f8cd6996ae023d2d1ed92b33918801f2fd396eca9fa17ad2b2217), [2](https://testnet.bscscan.com/tx/0x95179c1700945a8a13ce6c51f5ad80ca7e0642bb74ffa3971db62875aeb58974), [3](https://testnet.bscscan.com/tx/0xa6b9f4ec2cd4c24859e4230badbb542cdaef399694dbf6b151f02cc271cf33df)) blocked it. Then [ask for 10%](https://testnet.bscscan.com/tx/0x34d496332f73de5a093690a5c341c2fa41458e211bd72305b34e3735c0b7f8e4), [paid](https://testnet.bscscan.com/tx/0xaebea6da9f7934275f3d734b01d90865388435b02abdd5f25f7dbbea7387f767) (0.000021 test BNB), and [one holder left](https://testnet.bscscan.com/tx/0xd7c47ad2f23ae9239b4461a6fb0c1eede7b6e9f1554cd1e7d2393cf9f192f9e6). All in [`docs/evidence/openfour-testnet.json`](docs/evidence/openfour-testnet.json).

## Not done, and limits

- **Not run on Four.meme's own deployment.** Its Core needs Four.meme's signature to create a token, so the public testnet round used our own copy of OpenFour.
- **You hide among the seats.** Three balls from five seats leave little doubt. The live page warns when a ballot has fewer than twice as many seats as balls needed.
- **The creator can take seats too**, through other wallets. The crowd you hide in is then smaller than it looks, and only the creator knows by how much.
- **Blocked money has no other way out.** It waits in the vault for an ask that holders let through. Nobody else gets it, so no holder gains by objecting. If every ask is blocked, it stays there for good.
- **Nobody is notified.** Holders have to watch the vault, or its `Asked` event, to know that a ballot is coming.
- **Your wallet can give you away.** A ball posted by the wallet that holds the seat names it. The live page warns about this. We run no relay service: use another wallet, or send the ball as a link to someone who will post it. That person learns that it came from you.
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
