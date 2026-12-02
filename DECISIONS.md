# Decisions

The boundary first, then the question, the notes, the money, the consumer view, who may do what, the limits, then
what was measured on the v0.4 tooling and what is not verified.

## 1. The boundary: what the network agrees on

**Code decides everything code can decide.** The version string, the previous version, whether the bump fits, the
notes address and hash, the window, the bond, who is calling, whether the release was challenged before: all of it is
checked before any page is fetched. `2.3.0 -> 2.6.1` labelled minor never reaches a validator. A major release is
refused for challenge in code: it already admits breakage.

**The network agrees on one closed question about one committed page.** The stored value is
`{page, mask, sha}`: a page code from a closed set, two letters the contract wrote, and the sha256 of the bytes read.
That is the coarsest value that carries the judgment. A score, a quote or a reason in the model's words would put in
storage things honest nodes reach differently while agreeing on the verdict.

## 2. One question, two orders, one block

**One question with three words, each defined after it.** "Does this release remove, rename, or change the
behaviour of anything a user of the previous version could rely on?" An earlier contract of ours learned that a pair
of yes/no questions confuses models when the meaning of yes flips; one question whose three answers are spelled out
does not. `compatible` is defined to include a fix that makes the software do what its documentation already
promised, because the alternative (every bug fix is breaking) makes the patch label meaningless.

**Two orders in the same block.** The release and the argument first, then the notes first. A reader swayed by
position answers differently when the order flips and lands on `unclear`. The combine rule is two-of-two: only `BB`
and `CC` are verdicts. There is no majority over orders and no tolerance; the stored mask records both letters, so a
split is visible on chain.

**Unreadable is not agreement.** A reply counts only as one of the three words under `"answer"` in a JSON object of
at most 2,000 characters; nothing is fished out of prose. Anything else is `X`, which can never make a verdict.

## 3. The notes

**Committed by hash when the release is recorded.** A release-notes URL is mutable; a publisher could quietly edit
the page once a challenge is coming. So the publisher commits the sha256 of the notes' bytes with the release, and the
model only ever sees bytes with that hash. Every node therefore reads exactly the same text, and the evidence a
verdict rests on is pinned in the release row and the challenge row. This also needs no trust in any particular
host: a commit-pinned `raw.githubusercontent.com` file, an object store or a package registry's own page all work.

**Judged whole or not at all.** A cap on judged material is a finite probe: judging the first N characters and
asserting the whole lets breakage hide past the cap. Notes over 12,000 bytes are not judged in part; they read `long`.

**Who owns the URL owns the failure.** `missing` (a 4xx), `altered` (other bytes) and `long` are all things only the
publisher controls, so they read `unreadable` and pay the challenger a slice like a mislabel. Otherwise a publisher
could dodge a sure loss by breaking its own link. A network failure or a 5xx is not the publisher's doing: it raises
`[TRANSIENT]`, validators that also fail agree to fail, nothing is stored, no bond is taken, and the challenge may be
sent again. A model failure is never agreed with.

## 4. The money

**Credit, not value, in the judged call.** `challenge` is not payable: the bond comes from credit and settles in the
same call, so a round that fails stores nothing and strands nothing. The only payable call is `deposit`, and it never
raises: value sent with a call that raises is not returned on GenLayer, so a refusal returns `ok: false` and sends the
value straight back with `gl.chain.Account(sender).emit_transfer(value)`. A static test checks it.

| outcome | challenger's credit | publisher's credit | publisher's bond |
|---|---|---|---|
| mislabelled | + slice | | - slice |
| compatible | - challenge bond | + challenge bond | |
| unclear | | | |
| unreadable | + slice | | - slice |

**Every open label reserves one slice.** Recording a patch or minor release requires
`bond_left >= (open releases + 1) * slice`, where "open" means patch or minor, unchallenged, window not ended. So the
bond can always pay every challenger that wins, in any order; without this, a publisher with four slices could keep
ten challengeable releases open and the later winners would be paid nothing. A major release reserves nothing. When
windows end their slices are free again; `add_bond` stakes more; `release_bond` returns the rest once the last window
has ended (window ends never decrease, so that is one comparison).

**Why unclear moves nothing.** An unclear verdict is information, not a fault: the notes do not let anybody tell.
Charging the challenger would punish a fair question; charging the publisher would punish candour (2.5.0's notes in
the demo admit they do not know). The release is marked unclear for consumers, and that is its cost.

## 5. Once only

Each release is challenged at most once, whatever the outcome, refused before the round. A stored verdict cannot be
re-rolled, and a challenger cannot overwrite an earlier challenger's win. The publisher may not challenge its own
release; it could from a second address, which gains it nothing (section 8).

## 6. The consumer view

`safe_upgrade(name, from, to)` must not walk the history: a package with a long history would make the view cost
grow with it, and a consumer contract cannot afford that. A single "last breaking release" index does not answer an
arbitrary range, because a challenge can mark a release mislabelled after later releases exist. So each package keeps
three Fenwick trees over its release numbers:

- `b`: major releases and mislabelled ones,
- `u`: unclear and unreadable ones,
- `o`: patch and minor releases not challenged.

A count over any range is two prefix sums of at most 13 steps each. "Pending" also needs the window: window ends never
decrease with the release number (each is `max(now + window, previous end)`), so a binary search of at most 13 reads
finds the first release still open, and the `o` count from there to `to` is the pending count. The order of the
answers is unsafe, unclear, pending, safe: `unclear` outranks `pending` because waiting will not clear it. Without a
readable clock every open release counts as pending, the conservative side.

The answer carries the publisher's address. A name is a wallet's first-come assertion; the register never decides who
is authoritative for a name, and a consumer binds to the publisher it trusts.

## 7. Who may do what, and the doors

| write | who |
|---|---|
| `deposit`, `withdraw` | anyone, own credit |
| `register_package` | anyone, unused name; the sender becomes the publisher |
| `record_release`, `add_bond`, `release_bond` | the publisher |
| `challenge` | anyone but the publisher |

Addresses are compared lowercased. A name is 2 to 40 of `a-z 0-9 -`, starting with a letter. A version is strict
`MAJOR.MINOR.PATCH`, each part 1 to 6 digits, no leading zero, so one version has one spelling. The notes address is
https, a lowercase host with a dot, a path, no query, fragment, port, percent sign, empty, `.` or `..` segment, at
most 200 characters. The reason is printable ASCII on one line, 10 to 300 characters. Bonds are 0.01 to 50 GEN, one
deposit at most 100 GEN.

Every refused party has somewhere to go: a publisher refused for bond adds bond or waits for a window to end; a
refused bump is recorded with the right bump; a challenger refused for credit deposits; a challenge refused as late
is final by design, and the view says so.

## 8. The limits

- The network judges what the notes say, not the code. Omitting a breaking change from the notes is not caught here.
- A publisher could challenge its own release from a second address, before anyone else. The verdict is still read
  from the committed notes and the argument is declared one party's claim, so a weak argument does not buy a
  favourable verdict; a mislabel still pays the slice (to itself) and still marks the release unsafe for consumers.
- An `unclear` challenge costs the challenger only its transaction fee and uses up the release's one challenge.
- Versions with prerelease or build tags are out of scope; `0.y.z` is treated like any other line (stricter than the
  semver convention that anything may change before 1.0).

## 9. Measured on the v0.4 tooling (2 December 2026)

- *measured* `gen_getContractSchemaForCode` on Studio loads `contracts/breaking.py` with the v0.4 header and
  returns its schema (17 methods), the dry run the `write-contract` skill describes.
- *measured* `genvm-linter` 0.11.1rc2: `genvm-lint check contracts/breaking.py` reports "Lint failed" with three
  E014 warnings ("Class 'Package' used in storage needs @allow_storage decorator", and the same for `Release` and
  `Challenge`), and "Validation passed" (17 methods, 10 view, 7 write). This is the false positive the `genvm-lint`
  skill documents: `@allow_storage` does not exist on the v0.4 runner, and `@gl.storage.allow` is what it uses. E014
  is the only finding. An older `genvm-linter` in another environment failed validation outright with
  `Failed to load SDK: "filename 'runners/py-genlayer/kz/ybg95....tar' not found"`, as the skill says for 0.11.0.
- *measured* (from the Keyed and Corroborate runs, reused here) the generic `estimateTransactionFees()` of
  genlayer-js 2.0.0 works on Studio for deploys and writes, with leader and validator time-unit allocations of 600;
  `estimateTransactionFeesForWrite` fails for a payable write. What a transaction cost is
  `fee_accounting.paid_fee_value - total_refunded` once `fee_accounting.status` is `settled`.
- *measured* the on-chain run (3 December 2026, register `0x3DA2f94b9b736260B00E092c53b70B512277E2D5`): 30 of 37
  checks passed; every transaction reached FINALIZED. The deployed code is byte for byte `contracts/breaking.py`
  (55,687 bytes). Each verdict took one round of web fetch plus two prompts per validator, as designed.
- *measured* the 2.4.0 notes (removed function, renamed option, new error) were read `BB` by every validator that
  voted (3 agree): mislabelled. The honest 2.4.1 notes were read `CC`, but only on the second send: the first round
  was not carried (0 agree, 3 disagree) and stored nothing; the second carried with 3 agree, 2 disagree. The
  closed answer is stable for clear notes and less stable for a patch whose fix changes visible output.
- *measured* the 2.5.0 notes, which say the engine was rewritten and the maintainers do not know whether results
  changed, were read `BB` in both orders (3 agree, 1 disagree, 1 idle): mislabelled, not the `unclear` the run
  expected. The seven failed checks are all that one verdict followed through: `safe_upgrade(2.4.1, 2.5.0)` reads
  `unsafe`, two slices paid instead of one, 0.2 GEN of bond returned instead of 0.3, and the withdrawals and money
  table one slice apart. Recomputed under that verdict, every wallet ends at its money less its own fees to the
  atto, and the contract ends at 0. The run was not repeated. Kept as is: the question asks whether a consumer can
  rely on the label, and notes that cannot vouch for compatibility fail that test; for an auto-updater it is the
  conservative side. The `unclear` branch is verified offline only.
- *measured* the refusals (deposit over the cap, second registration, stranger's record, second challenge, own
  challenge, out-of-order version, challenge of a major, early and stranger bond release, late challenge, empty
  withdraw) each finished with the expected `UserError` and moved no money; the 101 GEN over-cap deposit came back in
  the same transaction.

## 10. Verified, and not verified

Verified: 120 offline tests, including a comparison of `safe_upgrade` with a plain walk over every range of a
19-release history; 116 of 116 mutants killed (`tests/MUTATIONS.md`); the on-chain run in the README (30 of 37 checks; the seven misses are the one 2.5.0 verdict, section 9).

Not verified: verdicts from other models than Studio's validators; notes much longer than the demo's (the limit is
12,000 bytes, judged whole); packages with thousands of releases on chain (the cost of every call is bounded by
construction and the tests check every loop).
