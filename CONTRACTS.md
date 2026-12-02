# Contracts

One file. `contracts/breaking.py`, class `Breaking`, is the contract. It is written for GenVM v0.4 (header
`# v0.4.0`, runner `py-genlayer:kzybg95x1gn21dw72m7hyg0maaap04n4nx55j9yt6fkdqxtz6bz0`), the runner Studio v0.123
ships.

## Breaking

### Purpose

A bonded semantic-versioning promise. A publisher registers a package with a first version, a bond (a slice is
`bond // 4`), a challenge bond and a challenge window (600 seconds to 30 days). For each release it records the new
version, the previous one, the claimed bump and the address and sha256 of its release notes. The code checks the bump.
Inside the window anyone but the publisher may challenge a patch or minor release once. `safe_upgrade` tells a
consumer whether the releases between two versions are safe to take.

### Consensus

One round, `_judge(name, previous, version, bump, reason, url, committed)`, and only `challenge()` runs it. It is
one `gl.vm.run_nondet(leader_fn, validator_fn)` block; its leader closure holds the file's only
`gl.nondet.web.get` and its only two `gl.nondet.exec_prompt(..., response_format="json")` calls. Nothing is nested.

The leader:

1. fetches the notes. A raised fetch or a status outside 2xx and 4xx raises `[TRANSIENT]` (nothing stored). A 4xx
   returns `{"page": "missing", "mask": "--", "sha": ""}`;
2. hashes the body. More than `MAX_NOTES_BYTES` (12,000) returns `long`; a sha256 other than the committed one
   returns `altered`; both with `mask "--"` and the sha256 read;
3. otherwise asks `_task(..., CLAIM_FIRST)` (RELEASE, ARGUMENT, NOTES) and `_task(..., NOTES_FIRST)` (NOTES,
   RELEASE, ARGUMENT), reads each reply strictly with `_letter` (a JSON object, or the text of one, of at most 2,000
   characters, whose `answer` is one of the three words, case and spacing aside: `B`, `C`, `U`; anything else `X`),
   and returns `{"page": "ok", "mask": <two letters>, "sha": <sha256 of the body>}`. A model failure raises
   `[LLM_ERROR]`.

`validator_fn` is `_agrees`: for a returned leader it reruns `leader_fn` inside try/except (its own failure is a
disagreement) and returns `theirs == mine`, the whole value. For a failed leader it agrees only when both sides
failed with `[TRANSIENT]`. `_clean_value` reads the agreed value back: an `ok` page must carry two letters of `BCUX`
and the committed sha256; any other page must carry `--`. Anything else reads unclear.

`_outcome(page, mask)`: `missing`, `altered` or `long` is `unreadable`; `ok` with `BB` is `mislabelled`, with `CC`
`compatible`; everything else `unclear`.

### Prompt

Every instruction line is a module constant (`HEADER`, `UNTRUSTED`, `EITHER_ORDER`, `READING`, `QUESTION`,
`MEANING`, `RETURN_WORD`). `_block(label, body)` prints only a contract label (else `BLOCK`) and tags both delimiter
lines with the first 16 hex characters of the body's own sha256. The reason, the notes and the four release lines are
fenced with `str(raw).replace("<", "(").replace(">", ")")`. The whole committed notes page reaches the prompt.

### State

| Field | What it holds |
|---|---|
| `packages: TreeMap[str, Package]` | name -> publisher, bond, slice, bond_left, challenge_bond, window, n_releases, latest, last_window_end, slices_paid, outcome counters |
| `release_rows: TreeMap[str, Release]` | `<name>|<k>` -> version, previous, bump, url, notes_sha, at, window_end, challenge_id, outcome |
| `version_index: TreeMap[str, u32]` | `<name>|<version>` -> k |
| `trees: TreeMap[str, u32]` | `<name>|<b, u or o>|<node>` -> Fenwick node over the releases |
| `challenge_rows: TreeMap[str, Challenge]` | `C<n>` -> release, challenger, reason, page, mask, sha, outcome, bond, slice |
| `index`, `counts` | paged lists: packages of an address, challenges of a package |
| `balances: TreeMap[str, u256]` | credit per lowercased address |
| totals | `credit_total`, `bonds_total`, deposited, withdrawn, returned, refused, outcome counters |

The contract holds exactly `credit_total + bonds_total`; the offline suite checks it after every journey and the
on-chain run checks it against the contract's balance.

### Key methods

| method | kind | notes |
|---|---|---|
| `deposit()` | payable write | never raises; a refusal returns `ok: false` and sends the value back |
| `withdraw()` | write | all of the sender's credit |
| `register_package(name, first_version, bond, challenge_bond, window_seconds)` | write | no model |
| `record_release(name, version, previous, bump, notes_url, notes_sha256)` | write, publisher | bump check; each open patch or minor reserves one slice |
| `challenge(name, version, reason)` | write, not the publisher | the one consensus round; nothing written before it |
| `add_bond(name, amount)`, `release_bond(name)` | write, publisher | release only when `now >= last_window_end` |
| `safe_upgrade(name, from_version, to_version)` | view | at most 4 x 13 reads |
| `package`, `release`, `release_at`, `challenge_of`, `challenges_of`, `packages_of`, `credit`, `stats`, `rules` | views | |

### Bounds

Every loop runs over a constant: `range(LOG)` (13) for the Fenwick walks and the binary search, `range(...)` over at
most 20 rows in a list view, and string walks capped by the size caps. `MAX_RELEASES` is 4,095 per package, so a
Fenwick walk never needs more than 12 steps. Nothing walks the packages, the releases or the challenges. A static test
fails on any loop it does not recognise and on any `while`.

### Reuse

The pieces travel: `_parse_version` + `_bump_of` (a strict semver bump check), the committed-bytes page rule (judge
only the bytes the author hashed, whole, else the author's failure), and the three-tree range view for any "is
anything bad between i and j" question over an append-only history.
