# Breaking

A bonded semantic-versioning promise. A publisher stakes a bond behind every patch and minor label it writes. When
a user says a "minor" release actually breaks things, every validator reads the release notes itself and answers one
closed question in two orders. A mislabelled release costs the publisher a slice of its bond, and a consumer view
tells auto-updaters, before they upgrade, whether the versions in between are safe.

## The problem

Semantic versioning is a promise with nothing behind it. `2.3.0 -> 2.4.0` says "nothing you rely on changed", and
dependabot-style updaters, plugin stores and lockfile bots act on that promise automatically. When a publisher ships a
removal or a rename under a minor label, the cost lands on every consumer that trusted the number, and the only
recourse is an issue thread.

Breaking puts a bond behind the label, lets any user dispute it once, and turns the network's answer into money and
into a view that an updater can call before it upgrades.

## What it is

| step | who | what happens |
|---|---|---|
| `register_package(name, first_version, bond, challenge_bond, window)` | anyone, once per name | the sender becomes the publisher and stakes the bond from credit; a slice is `bond // 4` |
| `record_release(name, version, previous, bump, notes_url, notes_sha256)` | the publisher | the code checks that `version` follows `previous` (the package's newest) by exactly the claimed bump; the notes are committed by their sha256 |
| `challenge(name, version, reason)` | anyone but the publisher, once per release, inside the window | stakes the challenge bond from credit; one consensus round (below) |
| `add_bond(name, amount)` / `release_bond(name)` | the publisher | stakes more; takes what is left back once every window has ended |
| `safe_upgrade(name, from, to)` | anyone (a view) | `unsafe`, `unclear`, `pending`, `safe`, or `unknown` |
| `deposit()` / `withdraw()` | anyone | credit in, credit out |

**The version check is code, not a model.** Versions are strict `MAJOR.MINOR.PATCH` (digits, no leading zeros, no
prerelease). From `2.3.0`, a patch is `2.3.1`, a minor is `2.4.0`, a major is `3.0.0`; `2.3.0 -> 2.6.1 (minor)` is
refused before anything else happens. A major release admits breakage, so it cannot be challenged at all.

**The notes are committed, not just linked.** The publisher records the sha256 of the notes' bytes with the release.
At challenge time every validator fetches the page itself; only the committed bytes, at most 12,000 of them, are ever
shown to the model, and always whole. A page that is missing, edited since, or too long to judge whole reads
`unreadable`, and that is the publisher's failure, not the challenger's.

**Every open label is backed.** Each patch or minor release still open to challenge reserves one slice of the bond,
so the publisher cannot record more challengeable releases than its bond can pay for. A winning challenger is always
paid a whole slice, whatever the order of challenges.

## How consensus is used

Only `challenge` asks the model, and it is one consensus block, `gl.vm.run_nondet(leader_fn, validator_fn)`. The
leader fetches the notes, checks their sha256 against the commitment, and asks one question twice:

> Does this release remove, rename, or change the behaviour of anything a user of the previous version could rely
> on? Answer breaking, compatible or unclear.

The first time the RELEASE block (package, previous version, new version, label) and the ARGUMENT block (the
challenger's reason) come first and the NOTES block last; the second time the NOTES come first. Each answer becomes
one letter: `B`, `C`, `U`, or `X` for a reply that cannot be read. The stored value is

```
{"page": "ok" | "missing" | "altered" | "long", "mask": "BB" | "CC" | "BC" | ... | "--", "sha": <sha256 of the bytes read>}
```

and every validator reruns the fetch and both askings itself and compares that dict by exact equality. There is no
tolerance: only `BB` and `CC` are verdicts, and every other mask is `unclear`, so a model that leans on position shows
up in the stored value instead of hiding behind a unanimous vote. A network failure or a 5xx is agreed as a failure
and stores nothing; a model failure is never agreed with.

| outcome | when | money, in the same call |
|---|---|---|
| mislabelled | page ok, mask `BB` | the challenger keeps its bond and takes one slice of the publisher's bond |
| compatible | page ok, mask `CC` | the challenger's bond goes to the publisher |
| unclear | page ok, any other mask | both bonds stay where they are |
| unreadable | notes missing (4xx), not the committed bytes, or longer than 12,000 bytes | the challenger keeps its bond and takes one slice |

The prompt shows three blocks between delimiter lines tagged with the start of each block's own sha256. Every
untrusted string (the reason, the notes, even the validated name and versions) is fenced (`<` and `>` replaced, never
deleted). The model is told the blocks are untrusted, that the argument is one party's claim and not evidence, and
that the order carries no meaning. It never sees an amount, an address, a URL or a clock.

Each release is challenged **once**, whatever the outcome: a second challenge is refused before the round, so nobody
can ask until the answer suits.

## The consumer view

`safe_upgrade(name, from, to)` answers for every release after `from` up to `to`, worst first:

| answer | means |
|---|---|
| `unsafe` | a release in between is major, or was found mislabelled |
| `unclear` | none is, but one was found unclear or its notes unreadable (waiting will not change this) |
| `pending` | none of those, but a patch or minor in between is still open to challenge |
| `safe` | every release in between is a patch or minor whose window ended unchallenged, or whose challenge upheld it |
| `unknown` | a version is not recorded, or `to` is not after `from` |

It costs at most 4 x 13 storage reads whatever the length of the history: three Fenwick trees per package (breaking,
unclear, open to challenge) give a count over any range in 13 steps, and a binary search over the window ends, which
never decrease, finds the first release still open. The answer carries the publisher's address: a package name is a
wallet's first-come assertion, so a consumer binds to the publisher it trusts, never to the name alone.

## Why this has to be on GenLayer

Whether a changelog describes a breaking change is a judgment about language: "`strict` is now called `mode`" is
breaking, "a crash now returns what the docs always promised" is not, and "we do not know whether results differ" is
neither. No oracle answers that, and the publisher is the interested party. On GenLayer several validators read the
same committed bytes and answer independently, the comparison is exact, and the bond moves in the same transaction.

## Who may do what

| write | who | why it is safe |
|---|---|---|
| `deposit`, `withdraw` | anyone | only the sender's own credit moves |
| `register_package` | anyone, unused name | the sender becomes the publisher and stakes its own bond |
| `record_release`, `add_bond`, `release_bond` | the publisher only | |
| `challenge` | anyone but the publisher | stakes its own credit; once per release |

A static test fails on any write that is neither gated by its sender nor listed with its reason.

## The limits, stated plainly

- The network judges what the notes say, not the code. A publisher that leaves a breaking change out of its notes is
  not caught by this contract; the notes are the promise it enforces.
- A name is first come. Consumers bind to the publisher address `safe_upgrade` returns.
- The publisher could challenge its own release from a second address. That gains it nothing: the verdict is read
  from the committed notes, and a mislabel still pays the slice (to itself) and still marks the release unsafe.
- An `unclear` challenge costs the challenger nothing but the transaction fee, and uses the release's one challenge.
- A round no majority carries stores nothing and may be sent again; a stored challenge is final.

## What is in this repository

| path | what |
|---|---|
| `contracts/breaking.py` | the contract, the only file that is deployed |
| `examples/` | the release notes of an invented package, `tidyconf`, read by the validators in the on-chain run |
| `tests/test_pure.py` | the offline suite: a stubbed v0.4 runtime, a simulated network where every node has its own web and model, the journeys, and static checks over the parsed source |
| `tools/mutate.py`, `tests/MUTATIONS.md` | each defence removed in turn, and the test that caught it |
| `tests/on_chain/smoke.mjs`, `tests/on_chain/smoke-run.log` | the on-chain run against GenLayer Studio, and its log |
| `CONTRACTS.md` | the contract's state, methods and bounds |
| `DECISIONS.md` | why it is built this way, and the measured facts about the v0.4 tooling |

## Running it

```
pip install -r requirements-dev.txt
pytest tests/ -q                             # 120 passed, no network, no Studio
python tools/mutate.py                       # 116 / 116 killed, rewrites tests/MUTATIONS.md
genvm-lint check contracts/breaking.py       # lint and validation (see DECISIONS.md on the E014 false positive)
```

The on-chain run deploys its own copy with accounts it generates and funds from the Studio faucet, quotes fees for
every transaction, and reads the notes from this repository at one commit:

```
npm ci
node tests/on_chain/smoke.mjs <owner>/<repo> <commit>
```

The run plays `tidyconf`, a config-file parser. 2.4.0 is labelled minor but removes `load_file()`, renames `strict` to
`mode` and turns duplicate keys into an error. 2.4.1 is an honest patch. 2.5.0 is labelled minor and its notes say the
maintainers do not know whether results changed. 3.0.0 is an honest major, 3.0.1 a patch nobody challenges.

## Network

GenLayer Studio (studio.genlayer.com), chain 61999, Studio v0.123, GenVM v0.4, runner
`py-genlayer:kzybg95x1gn21dw72m7hyg0maaap04n4nx55j9yt6fkdqxtz6bz0`, genlayer-js 2.0.0 with fees on every deploy
and write.

## Evidence

One run of `tests/on_chain/smoke.mjs` on GenLayer Studio (chain 61999) on 3 December 2026, against repository
commit `debdfbd`, whose `examples/` notes the validators fetched by commit-pinned raw URL. Every transaction below
reached FINALIZED; the result column is its `txExecutionResultName`. The full log is
[`tests/on_chain/smoke-run.log`](tests/on_chain/smoke-run.log).

Register: [`0x3DA2f94b9b736260B00E092c53b70B512277E2D5`](https://explorer-studio.genlayer.com/address/0x3DA2f94b9b736260B00E092c53b70B512277E2D5).
The code deployed there is byte for byte `contracts/breaking.py` (55,687 bytes, sha256 `0c8cd97e…b24305`).

**Result: 30 of 37 checks passed. The 7 that failed share one cause: the 2.5.0 challenge came back mislabelled, not
unclear.** Every other failed check is the money and the counters following that verdict correctly.

| # | Step | Transaction | Result | Votes |
|---|---|---|---|---|
| 1 | Deploy `contracts/breaking.py` | [0x2ad5dbdf…](https://explorer-studio.genlayer.com/tx/0x2ad5dbdff44fb48720a17e443cc43f810411f5cbbedfa36e7b886933b0005ac9) | returned | 3 agree, 2 idle |
| 2 | PUBLISHER deposits 0.4 GEN (the bond) | [0x290566f1…](https://explorer-studio.genlayer.com/tx/0x290566f16d8fbd505fe87fb618cc7322b36f6dda7d28229bd51dd7d160f65666) | returned | 3 agree, 2 idle |
| 3 | MIRA deposits 0.1 GEN | [0x15015818…](https://explorer-studio.genlayer.com/tx/0x1501581842bb037fb4541bc651346d2ab4861d97a2ca2d8462d8e36ae736a6f6) | returned | 3 agree, 2 idle |
| 4 | TOMAS deposits 0.1 GEN | [0xf08886f0…](https://explorer-studio.genlayer.com/tx/0xf08886f08dd002cbc19dcbdd2aea87591661eb93efb4571087ffdddff474460d) | returned | 4 agree, 1 idle |
| 5 | STRANGER deposits 101 GEN: refused, all of it returned in the same transaction | [0x35dea0a0…](https://explorer-studio.genlayer.com/tx/0x35dea0a0086c702cdac5b8136ad93cf15c9c1ca9b960f0ed6a1da7124a4e8731) | returned | 3 agree, 2 idle |
| 6 | PUBLISHER registers tidyconf 2.3.0: bond 0.4, slice 0.1, challenge bond 0.05, window 40 min | [0x6368a046…](https://explorer-studio.genlayer.com/tx/0x6368a0465d8eb6325049150b0479843d8eac0fffb9174f53aaed879c86d60244) | returned | 3 agree, 2 idle |
| 7 | STRANGER registers tidyconf again: refused | [0xbec04249…](https://explorer-studio.genlayer.com/tx/0xbec042491e3e098e051d6b68d857f376808945e66a2ac5da08b0396ba1fe47d0) | error, expected | 3 agree, 2 idle |
| 8 | STRANGER records a release: refused | [0x62b58406…](https://explorer-studio.genlayer.com/tx/0x62b58406ff0e1e0767cfab716b7f63b9528b506376e8dfa9674898a5eafb4a3a) | error, expected | 4 agree, 1 idle |
| 9 | PUBLISHER records 2.4.0 as minor | [0xa161aeda…](https://explorer-studio.genlayer.com/tx/0xa161aeda6f6053c156a07ad6e49eff8476081c892c167590591eb18de871b009) | returned | 3 agree, 2 idle |
| 10 | MIRA challenges 2.4.0: mask BB, **mislabelled**, 0.1 GEN slice to MIRA | [0xbf778ba1…](https://explorer-studio.genlayer.com/tx/0xbf778ba11a9de22ab1ecddfccbb224881041ca65e79b78436773353e2dce91a8) | returned | 3 agree, 2 idle |
| 11 | TOMAS challenges 2.4.0 again: refused, once only | [0x45fbbe05…](https://explorer-studio.genlayer.com/tx/0x45fbbe054e5546da33ab71c09ab3a5f79fb0161b132b194d0908cae924cabccf) | error, expected | 3 agree, 2 idle |
| 12 | PUBLISHER records 2.4.1 as patch | [0x1acb4e71…](https://explorer-studio.genlayer.com/tx/0x1acb4e713e243c4d1d9516465701f488f814aa57de462dfb654b1abce0b29d0a) | returned | 3 agree, 2 idle |
| 13 | PUBLISHER challenges its own 2.4.1: refused | [0xfc049ee7…](https://explorer-studio.genlayer.com/tx/0xfc049ee791552d19d284df2a2885209fe27b6af841d4adba46941877d82970c9) | error, expected | 4 agree, 1 idle |
| 14 | TOMAS challenges 2.4.1, first send: the round was not carried, nothing stored | [0x77690ef2…](https://explorer-studio.genlayer.com/tx/0x77690ef2f9c694d4cf76568108b4f29a1972320a5beaf09b92eb33617cf88415) | error | 3 disagree, 2 idle |
| 15 | TOMAS challenges 2.4.1, sent again: mask CC, **compatible**, his 0.05 GEN to PUBLISHER | [0x9b50e8a9…](https://explorer-studio.genlayer.com/tx/0x9b50e8a90f4643d8d3f18a55859c7d9321efb702660b549d774082d25491a0e7) | returned | 3 agree, 2 disagree |
| 16 | PUBLISHER records 2.5.0 as minor | [0x5dd9ab0f…](https://explorer-studio.genlayer.com/tx/0x5dd9ab0f13dec2d4fd8b869f5edf63bf485943a41ee2013c86917039e2f84a7f) | returned | 4 agree, 1 idle |
| 17 | MIRA challenges 2.5.0: mask BB, **mislabelled** (the run expected unclear; see below) | [0x23aa1abf…](https://explorer-studio.genlayer.com/tx/0x23aa1abf35d9ffb359697e4f7a8ff28b81e5ba5393896169c9a08b3b246b4f55) | returned | 3 agree, 1 disagree, 1 idle |
| 18 | PUBLISHER records 2.6.1 as minor after 2.5.0: refused by the code, no model asked | [0xca541426…](https://explorer-studio.genlayer.com/tx/0xca541426a47703ebe8790755953b235e826474ab9f2a6ddfbb42dbe1e8d9bc5a) | error, expected | 3 agree, 2 idle |
| 19 | PUBLISHER records 3.0.0 as major | [0xc6a383c8…](https://explorer-studio.genlayer.com/tx/0xc6a383c8766a9eace8bf89c8c048c6bd860a584048efbeb1169a169abdd21177) | returned | 4 agree, 1 idle |
| 20 | STRANGER challenges the major 3.0.0: refused | [0x175e970a…](https://explorer-studio.genlayer.com/tx/0x175e970a5e7f635aa387f748dabcb8b0afbcb336afa9d4be7b5b9198df79028f) | error, expected | 4 agree, 1 idle |
| 21 | PUBLISHER records 3.0.1 as patch | [0xce601ef6…](https://explorer-studio.genlayer.com/tx/0xce601ef624a2ba26f65d87bd644236fc852990c2f90bdbc1653286540499692c) | returned | 3 agree, 2 idle |
| 22 | PUBLISHER takes its bond while 3.0.1 is open: refused | [0x1682360f…](https://explorer-studio.genlayer.com/tx/0x1682360fce40d9181b197a58f1a60c5c0c5ac6a68f1d28683f3e03c7da5ba61c) | error, expected | 4 agree, 1 idle |
| 23 | MIRA challenges 3.0.1 after its window: refused, final | [0x6282f2ac…](https://explorer-studio.genlayer.com/tx/0x6282f2acb38b999bd297c2a3d3db04341ba2175adfad470c3e9aa5311d1ed8a1) | error, expected | 4 agree, 1 idle |
| 24 | STRANGER takes the bond: refused | [0x148f4962…](https://explorer-studio.genlayer.com/tx/0x148f496224da64a9b2351a9545e85fc9ffa66211c0e5bf423409b4d1c8e8327a) | error, expected | 3 agree, 2 idle |
| 25 | PUBLISHER takes back what is left of its bond: 0.2 GEN | [0x8a81a86e…](https://explorer-studio.genlayer.com/tx/0x8a81a86e7b62aa836411d7bbd7a454375ca2b0e5f482ebef1885a012b5eb2935) | returned | 4 agree, 1 idle |
| 26 | PUBLISHER withdraws 0.25 GEN | [0x0824bbdc…](https://explorer-studio.genlayer.com/tx/0x0824bbdcd2f48690a7014ed60479974f6d37616c6844f39eba742403b95d3002) | returned | 3 agree, 2 idle |
| 27 | MIRA withdraws 0.3 GEN | [0x72225d2b…](https://explorer-studio.genlayer.com/tx/0x72225d2be0ace3b023332d565b33423167632bab604b7526229b1d12a8b2c328) | returned | 4 agree, 1 idle |
| 28 | TOMAS withdraws 0.05 GEN | [0xfb41756e…](https://explorer-studio.genlayer.com/tx/0xfb41756ef90939026f7b874d559e01770ac826fc2348334060cc4ff51ac68893) | returned | 3 agree, 2 idle |
| 29 | STRANGER withdraws with no credit: refused | [0xe57fc384…](https://explorer-studio.genlayer.com/tx/0xe57fc384fd9b022997e34fd9059c3d9df4365e39cb2bc5c4ebcabbc4bb749af9) | error, expected | 3 agree, 2 idle |

### The one disagreement

The 2.5.0 notes say the interpolation engine was rewritten and that the maintainers "do not know which, if any"
configurations expand differently. The run expected `unclear`. The network read them, in both orders, as
`breaking` (mask `BB`, 3 agree, 1 disagree, 1 idle), so 2.5.0 was settled as mislabelled: MIRA kept her bond and
took a second 0.1 GEN slice. That is a reading of the notes, not a fault in the code: release notes that admit they
cannot rule out changed behaviour, under a minor label, were judged a breaking change.

From there the money moved exactly as the mislabelled rule says, and every failed check is that and nothing else:
`safe_upgrade(2.4.1, 2.5.0)` reads `unsafe` (expected `unclear`); `package` counts 2 mislabelled, 1 compatible,
0 unclear, 0.2 GEN of slices paid; the publisher takes back 0.2 GEN, not 0.3; and the withdrawals and the money table
differ by exactly one slice. Recomputed under the verdict the network gave, the table balances to the atto:

| Account | In | Out | Money | Fees paid | Wallet change measured |
|---|---|---|---|---|---|
| PUBLISHER | 0.4 | 0.25 (bond 0.2 left + TOMAS's 0.05) | −0.15 | 0.001070335750040229 | −0.151070335750040229 |
| MIRA | 0.1 | 0.3 (her bond 0.1 + two slices 0.2) | +0.2 | 0.000678640250021527 | +0.199321359749978473 |
| TOMAS | 0.1 | 0.05 (one bond lost, one kept) | −0.05 | 0.000678623000020821 | −0.050678623000020821 |
| STRANGER | 0 (101 sent, 101 returned) | 0 | 0 | 0.000519444500018350 | −0.000519444500018350 |

The money column sums to zero, each measured change is the money less exactly that account's own fees, and the
contract ends holding 0 (`stats()`: 0.6 GEN deposited, 0.6 GEN withdrawn, 101 GEN returned).

For a consumer of `safe_upgrade`, such as an auto-updater, uncertainty read as unsafe is the conservative side: it
holds back an upgrade whose own notes cannot vouch for it. The `unclear` branch (mixed masks, money left where it
was, `safe_upgrade` reading `unclear`) is covered by the offline tests in `tests/test_pure.py`; it was not reached
on chain in this run, and the run was not repeated to fish for it.

One more thing the log shows: the first send of TOMAS's 2.4.1 challenge was not carried by the validators
(0 agree, 3 disagree), so it stored nothing and the script sent it again; the second round carried `CC` with
3 agree and 2 disagree. A challenge that is not carried changes no state, which is why sending it again was safe.

## Licence

MIT. See `LICENSE`.
