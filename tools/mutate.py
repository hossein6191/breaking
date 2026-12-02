"""Remove each defence of Breaking in turn, and record the test that killed it.

    python tools/mutate.py                 # writes tests/MUTATIONS.md; exit 1 if any mutant survives
    python tools/mutate.py --jobs 8        # run eight mutants at a time (default: the number of CPUs)
    python tools/mutate.py --only fence    # run only the mutants whose name contains "fence"; writes nothing

A passing count is a claim; this table is the evidence. Each mutant is written
to its own file (never over the source) and the suite runs against it with
bytecode caching off, so a stale .pyc can never attribute a kill to the wrong
code. The harness refuses to run over a failing baseline, refuses an anchor
that is not found exactly once, and treats a mutant that does not even import
as a broken anchor, never as a kill. A mutation is (name, before, after), or
(name, [(before, after), ...]) when moving a defence takes two edits.
"""
import argparse
import concurrent.futures
import os
import pathlib
import re
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[1]
SRC = (ROOT / "contracts" / "breaking.py").read_text(encoding="utf-8")
PYTEST = [sys.executable, "-m", "pytest", "-q", "-x", "--no-header", "-p", "no:cacheprovider",
          str(ROOT / "tests" / "test_pure.py")]

# against contracts/breaking.py
MUTATIONS = [
    # --- the prompt boundary
    ("the fence does nothing", 'return str(raw).replace("<", "(").replace(">", ")")', 'return str(raw)'),
    ("the fence deletes instead of replacing",
     'return str(raw).replace("<", "(").replace(">", ")")', 'return str(raw).replace("<", "").replace(">", "")'),
    ("the fence only replaces the opening bracket",
     'return str(raw).replace("<", "(").replace(">", ")")', 'return str(raw).replace("<", "(")'),
    ("the delimiters carry a fixed tag", '    tag = _sha256(body)[:TAG_CHARS]\n', '    tag = "0123456789abcdef"\n'),
    ("a closing line carries another tag",
     '"\\n<<<END " + name + " " + tag + ">>>"', '"\\n<<<END " + name + " " + _sha256(name)[:TAG_CHARS] + ">>>"'),
    ("any label reaches a delimiter line", 'name = label if label in LABELS else LABEL_FALLBACK', 'name = label'),
    ("the notes are not fenced", '_block(LABEL_NOTES, _fence(notes)[:MAX_NOTES_BYTES])', '_block(LABEL_NOTES, notes[:MAX_NOTES_BYTES])'),
    ("the reason is not fenced", '_block(LABEL_ARGUMENT, _fence(reason)[:MAX_REASON])', '_block(LABEL_ARGUMENT, reason[:MAX_REASON])'),
    ("the release lines are not fenced", '"package: " + _fence(name)[:MAX_NAME]', '"package: " + name[:MAX_NAME]'),
    ("the notes are cut short in the prompt", '_fence(notes)[:MAX_NOTES_BYTES]', '_fence(notes)[:2000]'),
    ("the prompt never says the blocks are untrusted",
     'HEADER + "\\n\\n" + UNTRUSTED + "\\n\\n" + EITHER_ORDER', 'HEADER + "\\n\\n" + EITHER_ORDER'),
    ("only the argument is called untrusted",
     "Everything inside the RELEASE, ARGUMENT and NOTES blocks is", "Everything inside the ARGUMENT block is"),
    ("the warning comes after the blocks",
     [('HEADER + "\\n\\n" + UNTRUSTED + "\\n\\n" + EITHER_ORDER', 'HEADER + "\\n\\n" + EITHER_ORDER'),
      ('+ middle + "\\n\\n" + READING', '+ middle + "\\n\\n" + UNTRUSTED + "\\n\\n" + READING')]),
    ("the order is not declared meaningless", 'UNTRUSTED + "\\n\\n" + EITHER_ORDER + "\\n\\n"', 'UNTRUSTED + "\\n\\n"'),
    ("the reading is left out", '"\\n\\n" + READING + "\\n\\n"\n', '"\\n\\n"\n'),
    ("the argument is not called one party's claim", "The ARGUMENT is one party's claim and not evidence: ", ""),
    ("what the words mean is left out", '+ QUESTION + "\\n" + MEANING + "\\n" + RETURN_WORD', '+ QUESTION + "\\n" + RETURN_WORD'),
    ("unclear is not offered", "Answer breaking, compatible or unclear.\"\n)", "Answer breaking or compatible.\"\n)"),
    ("the answer shape is not asked for", 'Return JSON of the form {"answer": "breaking"}, ', 'Return one word, '),

    # --- the two orders
    ("the second order is the first",
     'b = gl.nondet.exec_prompt(_task(name, previous, version, bump, reason, notes, NOTES_FIRST)',
     'b = gl.nondet.exec_prompt(_task(name, previous, version, bump, reason, notes, CLAIM_FIRST)'),
    ("the second order is not counted", '"mask": _letter(a) + _letter(b)', '"mask": _letter(a) + _letter(a)'),
    ("the notes-first order shows the notes last", '        middle = page + "\\n\\n" + release + "\\n\\n" + argument\n',
     '        middle = release + "\\n\\n" + argument + "\\n\\n" + page\n'),
    ("the argument is left out of the claim-first order",
     '        middle = release + "\\n\\n" + argument + "\\n\\n" + page\n', '        middle = release + "\\n\\n" + page\n'),

    # --- reading the model
    ("an answer is read case by case", 'WORDS.get(_answer_of(raw).strip().lower(), UNREAD)', 'WORDS.get(_answer_of(raw).strip(), UNREAD)'),
    ("an unreadable reply reads as unclear", 'WORDS.get(_answer_of(raw).strip().lower(), UNREAD)', 'WORDS.get(_answer_of(raw).strip().lower(), "U")'),
    ("an object is cut out of prose",
     '            table = _loads_answer(text)\n', '            table = _loads_answer(text[text.find("{"):text.rfind("}") + 1])\n'),
    ("a long reply is parsed", '        if len(text) > MAX_REPLY:\n            return ""', '        if False:\n            return ""'),
    ("a model's JSON may build floats",
     'json.loads(text, parse_float=_keep_text, parse_constant=_refuse_number)', 'json.loads(text)'),

    # --- the outcome
    ("one order is enough to mislabel", '    if page == PAGE_OK and mask == "BB":', '    if page == PAGE_OK and mask[:1] == "B":'),
    ("one order is enough to uphold", '    if page == PAGE_OK and mask == "CC":', '    if page == PAGE_OK and mask[:1] == "C":'),
    ("an unjudged page reads unclear", '    if page in PAGES and page != PAGE_OK:\n        return O_UNREADABLE',
     '    if False:\n        return O_UNREADABLE'),
    ("an unknown page code reads unreadable", '    if page in PAGES and page != PAGE_OK:', '    if page != PAGE_OK:'),
    ("unreadable pays no slice", 'PAID = (O_MISLABELLED, O_UNREADABLE)', 'PAID = (O_MISLABELLED,)'),
    ("unclear pays a slice", 'PAID = (O_MISLABELLED, O_UNREADABLE)', 'PAID = (O_MISLABELLED, O_UNREADABLE, O_UNCLEAR)'),

    # --- the page
    ("a 4xx is a transient failure", '        if 400 <= status <= 499:\n            return {"page": PAGE_MISSING',
     '        if False:\n            return {"page": PAGE_MISSING'),
    ("a 5xx is read as notes", '        if not 200 <= status <= 299 or not isinstance(body, (bytes, bytearray)):',
     '        if not isinstance(body, (bytes, bytearray)):'),
    ("a long page is judged", '        if len(raw) > MAX_NOTES_BYTES:\n', '        if False:\n'),
    ("a page of exactly the limit is refused", '        if len(raw) > MAX_NOTES_BYTES:\n', '        if len(raw) >= MAX_NOTES_BYTES:\n'),
    ("altered notes are judged", '        if sha != committed:\n            return {"page": PAGE_ALTERED', '        if False:\n            return {"page": PAGE_ALTERED'),
    ("the fetch failure escapes unclassified",
     '            raise gl.vm.UserError(ERROR_TRANSIENT + " the notes could not be fetched',
     '            raise RuntimeError(ERROR_TRANSIENT + " the notes could not be fetched'),
    ("a missing page carries the error body's hash", '{"page": PAGE_MISSING, "mask": UNJUDGED, "sha": ""}',
     '{"page": PAGE_MISSING, "mask": UNJUDGED, "sha": _sha256_bytes(bytes(body))}'),

    # --- the agreed value and the validator
    ("an ok page with other bytes is taken",
     'good = len(mask) == 2 and mask[0] in LETTERS and mask[1] in LETTERS and sha == committed',
     'good = len(mask) == 2 and mask[0] in LETTERS and mask[1] in LETTERS'),
    ("any mask is taken", 'good = len(mask) == 2 and mask[0] in LETTERS and mask[1] in LETTERS and sha == committed',
     'good = sha == committed'),
    ("an unjudged page may carry a mask", 'good = page in PAGES and mask == UNJUDGED and', 'good = page in PAGES and'),
    ("an unknown page code is taken", 'good = page in PAGES and mask == UNJUDGED and', 'good = mask == UNJUDGED and'),
    ("the validator only checks the shape", '        return theirs == mine\n', '        return isinstance(mine, dict)\n'),
    ("the validator compares the mask only", '        return theirs == mine\n', '        return theirs.get("mask") == mine.get("mask")\n'),
    ("the validator's own failure escapes", '            mine = leader_fn()\n        except Exception:\n            return False',
     '            mine = leader_fn()\n        except ZeroDivisionError:\n            return False'),
    ("the validator agrees with any failed leader",
     '        return _error_text(e).startswith(ERROR_TRANSIENT) and theirs_text.startswith(ERROR_TRANSIENT)',
     '        return True'),
    ("the validator agrees with a leader that failed when it did not",
     '        leader_fn()\n        return False\n', '        leader_fn()\n        return True\n'),

    # --- versions
    ("a leading zero is taken", 'or (len(part) > 1 and part[0] == "0")', ''),
    ("a version may have two parts", '    if len(parts) != 3:\n        return []', '    if len(parts) < 2:\n        return []'),
    ("a part may be any length", 'or len(part) > MAX_PART ', ''),
    ("a patch may skip numbers", 'if new == [previous[0], previous[1], previous[2] + 1]:', 'if new[:2] == previous[:2] and new[2] > previous[2]:'),
    ("a minor may keep the patch number", 'if new == [previous[0], previous[1] + 1, 0]:', 'if new[:2] == [previous[0], previous[1] + 1]:'),
    ("a major may keep the minor number", 'if new == [previous[0] + 1, 0, 0]:', 'if new[0] == previous[0] + 1:'),
    ("the bump is not checked", '        if _bump_of(_parse_version(previous), _parse_version(version)) != bump:', '        if not _parse_version(version):'),
    ("a release may follow an older version", '        if previous != str(pkg.latest):\n', '        if False:\n'),
    ("any bump word is taken", '        if bump not in BUMPS:\n', '        if False:\n'),

    # --- the doors
    ("any package name is taken", '    if raw[0] not in NAME_CHARS[:26] or any(ch not in NAME_CHARS for ch in raw[:MAX_NAME]):',
     '    if False:'),
    ("a name is registered twice", '        if not problem and name in self.packages:\n', '        if False:\n'),
    ("the notes address is not checked", '        problem = _url_problem(notes_url) or _sha_problem(notes_sha256, "the notes\' sha256")',
     '        problem = _sha_problem(notes_sha256, "the notes\' sha256")'),
    ("the notes hash is not checked", '        problem = _url_problem(notes_url) or _sha_problem(notes_sha256, "the notes\' sha256")',
     '        problem = _url_problem(notes_url)'),
    ("a query string is taken", '    return rest.isascii() and (bare == "" or bare.isalnum())', '    return rest.isascii()'),
    ("a dot-dot segment is taken", '    if "//" in rest or "/./" in "/" + path + "/" or "/../" in "/" + path + "/":', '    if "//" in rest:'),
    ("a reason on two lines is taken", '    if not (text.isascii() and text.isprintable()):\n        return "the reason', '    if False:\n        return "the reason'),
    ("a short reason is taken", '    if not (MIN_REASON <= len(text) <= MAX_REASON):', '    if len(text) > MAX_REASON:'),
    ("a bond below the minimum is taken", '        if not problem and not (MIN_BOND <= stake <= MAX_BOND):', '        if not problem and not (0 < stake <= MAX_BOND):'),
    ("a short window is taken", '        if not problem and not (MIN_WINDOW <= window <= MAX_WINDOW):', '        if not problem and not (0 < window <= MAX_WINDOW):'),
    ("register without credit for the bond", '        if held < stake:\n            _fail("registering', '        if False:\n            _fail("registering'),
    ("the release count is unbounded", '        if k > MAX_RELEASES:\n', '        if False:\n'),

    # --- the payable call
    ("a refused deposit keeps the value", '            _send(_low(sender), value)\n', ''),
    ("a deposit above the cap is taken", '        if value > MAX_DEPOSIT:\n', '        if False:\n'),

    # --- who may do what
    ("anyone records a release", '        if _low(gl.message.sender_address) != _low(pkg.publisher):\n            _fail("only the publisher of " + str(pkg.name) + " records',
     '        if False:\n            _fail("only the publisher of " + str(pkg.name) + " records'),
    ("the publisher is compared case by case", '        if _low(gl.message.sender_address) != _low(pkg.publisher):\n            _fail("only the publisher of " + str(pkg.name) + " records',
     '        if str(gl.message.sender_address) != str(pkg.publisher):\n            _fail("only the publisher of " + str(pkg.name) + " records'),
    ("anyone adds bond", '            _fail("only the publisher of " + str(pkg.name) + " adds to its bond")', '            pass'),
    ("anyone takes the bond back", '            _fail("only the publisher of " + str(pkg.name) + " takes its bond back")', '            pass'),
    ("the publisher challenges its own release", '            _fail("the publisher of " + str(pkg.name) + " may not challenge its own release")', '            pass'),
    ("the challenger is compared case by case", '        if who == _low(pkg.publisher):\n            _fail("the publisher of',
     '        if str(gl.message.sender_address) == str(pkg.publisher):\n            _fail("the publisher of'),

    # --- challenges
    ("a major release is challenged", '        if str(rel.bump) == MAJOR:\n            _fail(', '        if False:\n            _fail('),
    ("the first version is challenged", '        if str(rel.bump) == INITIAL:\n            _fail(', '        if False:\n            _fail('),
    ("a release is challenged twice", '        if str(rel.challenge_id) != "":', '        if False:'),
    ("a challenge after the window", '        if now >= int(rel.window_end):\n            _fail("the window of', '        if False:\n            _fail("the window of'),
    ("a challenge without credit for the bond", '        if held < bond:\n            _fail("a challenge on', '        if False:\n            _fail("a challenge on'),
    ("an upheld label costs the challenger nothing", '            self._take(who, bond)\n            self._give(publisher, bond)\n', '            pass\n'),
    ("a mislabel pays no slice", '            self._give(who, piece)\n', ''),
    ("the slice is not taken from the bond", '            pkg.bond_left = int(pkg.bond_left) - piece\n', ''),
    ("the slice may exceed the bond left", '            piece = min(int(pkg.slice), int(pkg.bond_left))', '            piece = int(pkg.slice)'),
    ("the challenge is not recorded on its release", '        rel.challenge_id = cid\n', ''),
    ("the outcome is not recorded on its release", '        rel.outcome = outcome\n', ''),
    ("the notes are judged against another hash", 'str(rel.url), str(rel.notes_sha))', 'str(rel.url), str(rel.url))'),

    # --- the bond
    ("the bond is released while a window is open", '        if now < int(pkg.last_window_end):\n', '        if False:\n'),
    ("the bond is released twice", '        pkg.bond_left = 0\n', ''),
    ("a patch label reserves no bond", '            if int(pkg.bond_left) < need:', '            if False:'),
    ("the open labels are not counted", 'need = (self._open_now(str(pkg.name), k - 1, now) + 1) * int(pkg.slice)',
     'need = int(pkg.slice)'),
    ("ended windows still reserve bond", '        lo = self._first_open(name, n, now) - 1\n', '        lo = 0\n'),
    ("a major label reserves bond", '        if bump != MAJOR:\n            need =', '        if True:\n            need ='),
    ("a window end may move back", 'window_end = max(now + int(pkg.window), int(pkg.last_window_end))', 'window_end = now + int(pkg.window)'),
    ("the last window end is not kept", '        pkg.last_window_end = window_end\n', ''),
    ("add_bond without credit", '        if held < value:\n            _fail("this address holds', '        if False:\n            _fail("this address holds'),

    # --- the trees and safe_upgrade
    ("a major is not counted as breaking", 'self._tree_add(str(pkg.name), T_BREAKING if bump == MAJOR else T_OPEN, k, 1)',
     'self._tree_add(str(pkg.name), T_OPEN, k, 1)'),
    ("a mislabel is not counted as breaking", '                self._tree_add(str(pkg.name), T_BREAKING, k, 1)\n', ''),
    ("an unreadable page is not counted", '                self._tree_add(str(pkg.name), T_UNCLEAR, k, 1)\n                pkg.n_unreadable', '                pkg.n_unreadable'),
    ("an unclear verdict is not counted", '            self._tree_add(str(pkg.name), T_UNCLEAR, k, 1)\n            pkg.n_unclear', '            pkg.n_unclear'),
    ("a challenged release stays open", '        self._tree_add(str(pkg.name), T_OPEN, k, -1)\n', ''),
    ("the tree update walks down", '            node += node & (-node)', '            node -= node & (-node)'),
    ("the tree sum walks up", '            node -= node & (-node)\n        return total', '            node += node & (-node)\n        return total'),
    ("the range forgets the lower end", '        return self._tree_prefix(name, tree, upto) - self._tree_prefix(name, tree, after)',
     '        return self._tree_prefix(name, tree, upto)'),
    ("the search finds the last open release", '            if int(self.release_rows[name + "|" + str(mid)].window_end) > now:',
     '            if int(self.release_rows[name + "|" + str(mid)].window_end) >= now:'),
    ("every release counts as open", '        lo = max(i, first_open - 1)', '        lo = i'),
    ("no release counts as open", '        lo = max(i, first_open - 1)', '        lo = j'),
    ("no clock reads everything final", '        if now < 0:\n            return 1', '        if now < 0:\n            return n + 1'),
    ("unclear outranks unsafe", '        if breaking > 0:\n            answer = A_UNSAFE\n        elif unclear > 0:\n            answer = A_UNCLEAR',
     '        if unclear > 0:\n            answer = A_UNCLEAR\n        elif breaking > 0:\n            answer = A_UNSAFE'),
    ("pending outranks unclear", '        elif unclear > 0:\n            answer = A_UNCLEAR\n        elif pending > 0:\n            answer = A_PENDING',
     '        elif pending > 0:\n            answer = A_PENDING\n        elif unclear > 0:\n            answer = A_UNCLEAR'),
    ("a downgrade is answered", '        if i == 0 or j == 0 or j <= i:', '        if i == 0 or j == 0 or j == i:'),

    # --- credit
    ("a withdrawal keeps the credit", '        self.balances[who] = 0\n', ''),
]


def _env(**extra):
    return dict(os.environ, PYTHONDONTWRITEBYTECODE="1", **extra)


def run(path: pathlib.Path) -> str:
    out = subprocess.run(PYTEST, env=_env(BREAKING_SOURCE=str(path)), capture_output=True, text=True, cwd=ROOT)
    if out.returncode == 0:
        return ""
    text = out.stdout + out.stderr
    if "error during collection" in text or "IndentationError" in text or "SyntaxError" in text:
        raise RuntimeError("the mutant does not even import; that is a broken anchor, not a killed defence:\n"
                           + text[-600:])
    m = re.search(r"FAILED tests/test_pure\.py::(\S+)", text)
    if not m:
        raise RuntimeError("a test failed but its name could not be read:\n" + text[-800:])
    return m.group(1)


def edits_of(rest):
    return rest[0] if len(rest) == 1 else [(rest[0], rest[1])]


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--jobs", type=int, default=os.cpu_count() or 4)
    parser.add_argument("--only", default="")
    args = parser.parse_args()
    names = [m[0] for m in MUTATIONS]
    if len(set(names)) != len(names):
        print("two mutants share a name")
        return 2
    chosen = [m for m in MUTATIONS if args.only in m[0]]
    texts = []
    for name, *rest in chosen:
        text = SRC
        for old, new in edits_of(rest):
            if SRC.count(old) != 1:
                print(f"  ! anchor found {SRC.count(old)} times, expected once: {name}")
                return 2
            text = text.replace(old, new)
        if text == SRC:
            print(f"  ! the mutant is the source itself: {name}")
            return 2
        texts.append((name, text))
    baseline = subprocess.run(PYTEST, env=_env(), capture_output=True, text=True, cwd=ROOT)
    if baseline.returncode != 0:
        print("the unmutated suite does not pass; a mutation table over a failing suite proves nothing")
        print((baseline.stdout + baseline.stderr)[-600:])
        return 3
    results = {}
    with tempfile.TemporaryDirectory() as tmp:
        paths = []
        for k, (name, text) in enumerate(texts):
            path = pathlib.Path(tmp) / f"breaking_{k}.py"
            path.write_text(text, encoding="utf-8")
            paths.append((name, path))
        with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, args.jobs)) as pool:
            futures = {pool.submit(run, path): name for name, path in paths}
            for future in concurrent.futures.as_completed(futures):
                name = futures[future]
                killer = future.result()
                results[name] = killer
                print(f"  {'killed ' if killer else 'ESCAPED'}  {name}" + (f"  <- {killer}" if killer else ""), flush=True)
    rows = [(name, results[name]) for name, _ in texts]
    escaped = [name for name, killer in rows if not killer]
    if escaped:
        print(f"\n{len(escaped)} mutant(s) escaped; no table written:")
        for name in escaped:
            print("  - " + name)
        return 1
    if args.only:
        print(f"\n{len(rows)} / {len(rows)} killed (a subset; tests/MUTATIONS.md left as it was)")
        return 0
    table = ["# Mutations", "",
             f"{len(rows)} defences in `contracts/breaking.py`, each removed or inverted in turn, and the test "
             "that failed because of it. Generated by `tools/mutate.py`; it refuses to write this file if any mutant "
             "survives, if an anchor is not found exactly once, or if the unmutated suite is not green.", "",
             "| defence removed | killed by |", "|---|---|"]
    table += [f"| {n} | `{k}` |" for n, k in rows] + [""]
    (ROOT / "tests" / "MUTATIONS.md").write_text("\n".join(table), encoding="utf-8")
    print(f"\n{len(rows)} / {len(rows)} killed - tests/MUTATIONS.md written")
    return 0


if __name__ == "__main__":
    sys.exit(main())
