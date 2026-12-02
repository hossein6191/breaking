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

The on-chain run of `tests/on_chain/smoke.mjs` is recorded here once it has finished.

## Licence

MIT. See `LICENSE`.
