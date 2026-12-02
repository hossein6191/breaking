/* Breaking against GenLayer Studio (chain 61999, Studio v0.123, GenVM v0.4), with throwaway accounts. Deploys its own copy.
 *
 *   npm ci                                                          # genlayer-js 2.0.0, pinned by package-lock.json
 *   node tests/on_chain/smoke.mjs <owner>/<repo> <commit>           # the whole run, about an hour and a half
 *   RESUME=1 node tests/on_chain/smoke.mjs <owner>/<repo> <commit>  # continue a run that was cut off
 *   STATE=/some/dir/run.json ...                                    # the state file: keys, address, every step
 *   FRESH=1 ...                                                     # start over even though a saved run exists
 *
 * The validators read the release notes from raw.githubusercontent.com, pinned to one commit, so the bytes every
 * node fetches are the bytes the publisher committed. Push the repository first and pass that commit; the script
 * fetches every notes file itself before it deploys anything, and stops if one is not served exactly as it is in
 * this checkout.
 *
 * Studio v0.123 charges fees: every deploy and write carries the distribution and fee value quoted by
 * estimateTransactionFees() (leader and validator time units 600), and every transaction is checked for both its
 * status (FINALIZED) and its execution result (FINISHED_WITH_RETURN or FINISHED_WITH_ERROR). What a transaction cost
 * its sender is read from its own fee accounting (paid less refunded), so every wallet is checked to the atto.
 *
 * Four accounts the script generates and funds itself: PUBLISHER registers tidyconf and records its releases; MIRA
 * and TOMAS use it and challenge; STRANGER takes no part and is refused everywhere it tries.
 *
 *   A  deploy; deposits; STRANGER deposits 101 GEN, over the cap: refused, every atto back in the same transaction.
 *      PUBLISHER registers tidyconf 2.3.0 with a 0.4 GEN bond (slices of 0.1), a 0.05 GEN challenge bond and a
 *      40-minute window. STRANGER registers the same name, and records a release for it: both refused.
 *   B  one release at a time, each challenged inside its window, one consensus round per challenge:
 *        2.4.0 minor  notes that remove, rename and change   MIRA challenges: mislabelled, her bond back + 0.1
 *        2.4.1 patch  an honest fix                          TOMAS challenges: compatible, his 0.05 to PUBLISHER
 *        2.5.0 minor  notes that cannot tell                 MIRA challenges: unclear, both bonds stay
 *      TOMAS challenges 2.4.0 again and PUBLISHER challenges its own 2.4.1: refused. PUBLISHER records 2.6.1 as a
 *      minor after 2.5.0: refused by the code, no model asked. 3.0.0 major: STRANGER's challenge refused. 3.0.1
 *      patch, never challenged. safe_upgrade answers unsafe, safe, unclear, unsafe, pending. PUBLISHER tries to
 *      take its bond back while a window is open: refused.
 *   C  once the last window has passed by the chain's own clock: 3.0.1 reads final and safe_upgrade(3.0.0, 3.0.1)
 *      safe; MIRA's challenge of it is refused; STRANGER's release_bond refused; PUBLISHER takes its 0.3 GEN bond
 *      back. The deployed code is compared with contracts/breaking.py byte for byte, the contract's balance with
 *      what it owes, every credit is withdrawn, and every wallet ends where the money table says, fees included.
 *
 * Every refusal is a signed transaction. A round the validators do not carry stores nothing; it is sent again and
 * both transactions are kept. Every step is saved as it is made, so a run cut off continues with RESUME=1.
 */
import { createClient, createAccount, generatePrivateKey } from "genlayer-js";
import { studionet } from "genlayer-js/chains";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const RPC = "https://studio.genlayer.com/api";
const EXPLORER = "https://explorer-studio.genlayer.com";
const STATE = process.env.STATE || join(tmpdir(), "breaking-smoke-state.json");
const RECORD = process.env.RECORD || STATE.replace(/\.json$/, "") + "-record.json";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = () => new Date().toISOString().slice(11, 19);
const rpc = async (m, p) => {
  let last;
  for (let i = 0; i < 90; i++) {
    try {
      const r = await fetch(RPC, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: m, params: p }) });
      const j = await r.json();
      if (j.error && (j.error.code === -32029 || j.error.code === -32429 || r.status === 429)) { await sleep(((j.error.data?.retry_after_seconds) || 20) * 1000); continue; }
      if (j.error) { last = new Error(m + ": " + JSON.stringify(j.error).slice(0, 200)); await sleep(6000); continue; }
      return j.result;
    } catch (e) { last = e; await sleep(4000); }
  }
  throw last;
};
let pass = 0, fail = 0;
const ok = (n, c, d = "") => { c ? pass++ : fail++; console.log(`${c ? "PASS" : "FAIL"}  ${n}${d ? "  - " + d : ""}`); return !!c; };
const GEN = 10n ** 18n;
const tally = (v) => `${v.agree} agree, ${v.disagree} disagree, ${v.idle} idle`;
const sha = (x) => createHash("sha256").update(x).digest("hex");
const FILE = readFileSync(new URL("../../contracts/breaking.py", import.meta.url));

// ---------- state ----------
if (existsSync(STATE) && !process.env.RESUME && !process.env.FRESH) {
  console.log("A saved run exists. RESUME=1 continues it; FRESH=1 starts over; STATE=<path> keeps another.");
  process.exit(2);
}
const st = existsSync(STATE) && process.env.RESUME && !process.env.FRESH ? JSON.parse(readFileSync(STATE, "utf8")) : {};
st.keys = st.keys || {}; st.steps = st.steps || {}; st.views = st.views || {}; st.order = st.order || []; st.fees = st.fees || {};
const save = () => {
  writeFileSync(STATE, JSON.stringify(st, null, 1));
  const { keys, ...shown } = st;       // the record carries no key
  writeFileSync(RECORD, JSON.stringify(shown, null, 1));
};
const ROLES = ["publisher", "mira", "tomas", "stranger"];
for (const k of ROLES) st.keys[k] = st.keys[k] || generatePrivateKey();
const acct = {}, client = {};
for (const k of ROLES) { acct[k] = createAccount(st.keys[k]); client[k] = createClient({ chain: studionet, account: acct[k] }); }
const rd = createClient({ chain: studionet });
st.accounts = Object.fromEntries(ROLES.map((k) => [k, acct[k].address]));
save();
const A = (k) => st.accounts[k];

const balance = async (a) => BigInt(await rpc("eth_getBalance", [a, "latest"]) || "0x0");
const nonceOf = async (a) => Number(BigInt(await rpc("eth_getTransactionCount", [a, "latest"]) || "0x0"));
const fundOnce = async (k, whole) => {
  st.funded = st.funded || {};
  if (st.funded[k]) return;
  await rpc("sim_fundAccount", { account_address: A(k), amount: whole * 1e18 });
  for (let i = 0; i < 20 && (await balance(A(k))) === 0n; i++) await sleep(3000);
  st.funded[k] = String(await balance(A(k))); save();
};

// ---------- fees: quoted before every transaction, and read back from every transaction ----------
const quote = async (who) => {
  for (let i = 0; ; i++) {
    try {
      const q = await client[who].estimateTransactionFees({ leaderTimeunitsAllocation: 600n, validatorTimeunitsAllocation: 600n });
      if (!q?.policy?.enabled || !q?.distribution || !(q.feeValue > 0n)) throw new Error("no usable fee quote: " + JSON.stringify(q, (k, v) => (typeof v === "bigint" ? String(v) : v)).slice(0, 200));
      return { distribution: q.distribution, feeValue: q.feeValue };
    } catch (e) { if (i >= 8) throw e; await sleep(10000); }
  }
};
const feeOf = async (tx) => {
  for (let i = 0; i < 30; i++) {
    const t = await rpc("eth_getTransactionByHash", [tx]);
    const fa = t?.data?.fee_accounting;
    if (fa && fa.status === "settled" && fa.paid_fee_value !== undefined) return BigInt(fa.paid_fee_value) - BigInt(fa.total_refunded || 0);
    await sleep(4000);
  }
  return null;
};

// ---------- transactions ----------
const errText = (e) => String(e?.details || e?.shortMessage || e?.cause?.message || e?.message || e);
const sendRaw = async (who, what, make) => {
  const addr = A(who);
  for (let i = 0; ; i++) {
    const n0 = await nonceOf(addr);
    try { return await make(); } catch (e) {
      const text = errText(e);
      if (i >= 8) throw e;
      console.log(`      ${what} was not taken (${text.slice(0, 70)}); looking again in 20s`);
      await sleep(20000);
      if ((await nonceOf(addr)) > n0) {
        const list = await rpc("sim_getTransactionsForAddress", [addr]);
        const hit = (list || []).find((t) => String(t.from_address).toLowerCase() === addr.toLowerCase() && Number(t.nonce) === n0);
        if (hit?.hash) return hit.hash;
        throw new Error(what + " landed but its hash could not be read back");
      }
    }
  }
};
const countVotes = (t) => { let a = 0, d = 0, idl = 0; for (const k in (t.consensus_data?.votes || {})) { const v = t.consensus_data.votes[k]; if (v === "agree") a++; else if (v === "disagree") d++; else idl++; } return { agree: a, disagree: d, idle: idl }; };
const wait = async (tx) => {
  let stuck = 0;
  for (let i = 0; i < 900; i++) {
    await sleep(4000);
    const t = await rpc("eth_getTransactionByHash", [tx]);
    if (t?.status === "FINALIZED") {
      const lr = t.consensus_data?.leader_receipt, one = Array.isArray(lr) ? lr[0] : lr;
      let msg = "";
      try { msg = Buffer.from(one.result, "base64").toString("utf8").replace(/[^\x20-\x7e]/g, " ").trim(); } catch (e) {}
      const v = countVotes(t);
      return { tx, msg, status: t.status, exec: t.txExecutionResultName || "", leader: one?.execution_result || "", result: t.result_name || "", votes: v, applied: t.result_name === "MAJORITY_AGREE" || v.agree * 2 > v.agree + v.disagree + v.idle, address: t.data?.contract_address || t.to_address || "" };
    }
    if (t?.status === "UNDETERMINED" && (stuck = stuck + 1) > 150) return { tx, msg: "UNDETERMINED", status: t.status, exec: "", leader: "", result: "", votes: countVotes(t), applied: false, address: "" };
    if (t?.status === "CANCELED") return { tx, msg: "CANCELED", status: t.status, exec: "", leader: "", result: "", votes: { agree: 0, disagree: 0, idle: 0 }, applied: false, address: "" };
    if (i > 0 && i % 75 === 0) console.log(`      [${stamp()}] still ${t?.status || "unknown"} after ${Math.round(i * 4 / 60)} minutes: ${tx}`);
  }
  return { tx, msg: "TIMEOUT", status: "TIMEOUT", exec: "", leader: "", result: "", votes: { agree: 0, disagree: 0, idle: 0 }, applied: false, address: "" };
};
const jsonOf = (msg) => { const b = String(msg).indexOf("{"); if (b === -1) return null; try { return JSON.parse(String(msg).slice(b)); } catch (e) { return null; } };
const settleBalance = async (a, before, want) => { for (let i = 0; i < 60; i++) { const b = await balance(a); if (b - before === want) return b; await sleep(4000); } return await balance(a); };

// One step: a signed transaction with quoted fees, its status, execution result and tally, what it returned, and
// what it cost its sender. opt.value is sent with it; opt.money is the change the sender's wallet should show
// apart from the fee, once every transfer has landed (a refund emitted by the call lands a moment after it).
const call = async (id, who, fn, args = [], opt = {}) => {
  if (!st.steps[id]) { st.steps[id] = { id, who, fn, args: args.map((x) => (Array.isArray(x) ? JSON.stringify(x) : String(x))), value: String(opt.value || 0n), tries: [] }; st.order.push(id); }
  const rec = st.steps[id];
  if (!rec.done) {
    if (rec.before === undefined) { rec.before = String(await balance(A(who))); save(); }
    let r;
    for (;;) {
      if (!rec.pending) {
        const fees = await quote(who);
        rec.pending = await sendRaw(who, fn, () => client[who].writeContract({ address: st.contract, functionName: fn, args, fees, ...(opt.value ? { value: opt.value } : {}) }));
        save();
      }
      r = await wait(rec.pending);
      const fee = await feeOf(r.tx);
      st.fees[who] = String(BigInt(st.fees[who] || "0") + (fee ?? 0n));
      rec.tries.push({ tx: r.tx, status: r.status, exec: r.exec, leader: r.leader, result: r.result, votes: r.votes, applied: r.applied, fee: fee === null ? null : String(fee), msg: r.msg, at: stamp() });
      rec.pending = null; save();
      console.log(`      [${stamp()}] ${who.toUpperCase()} ${fn}(${args.map((x) => String(x).slice(0, 26)).join(", ")})${opt.value ? " +" + Number(opt.value) / 1e18 + " GEN" : ""}  ${r.tx}  ${r.status} ${r.exec}  ${tally(r.votes)}  fee ${fee}`);
      if (r.msg === "TIMEOUT" || rec.tries.length >= 4) break;
      if (!r.applied) { console.log("      the validators did not carry that round (" + tally(r.votes) + "), so nothing was stored; sending it again"); continue; }
      break;
    }
    if (opt.money !== undefined) {
      const spent = rec.tries.reduce((s, t) => s + BigInt(t.fee || "0"), 0n);
      const want = (typeof opt.money === "function" ? opt.money(jsonOf(r.msg)) : opt.money) - spent;
      const before = BigInt(rec.before);
      const now = await settleBalance(A(who), before, want);
      rec.delta = String(now - before); rec.want = String(want);
    }
    rec.done = true; save();
  }
  const last = rec.tries[rec.tries.length - 1];
  return { ...last, j: jsonOf(last.msg), tries: rec.tries, delta: rec.delta, want: rec.want };
};
const fine = (r) => r.status === "FINALIZED" && r.exec === "FINISHED_WITH_RETURN";
const refused = (r, words) => r.status === "FINALIZED" && r.exec === "FINISHED_WITH_ERROR" && r.msg.includes(words);
const moved = (r) => r.delta !== undefined && r.delta === r.want;
const votes = (r) => r.tries.map((t) => tally(t.votes)).join(", then ");

const deploy = async (id, who) => {
  if (!st.steps[id]) { st.steps[id] = { id, who, fn: "deploy breaking.py", args: [], value: "0", tries: [] }; st.order.push(id); }
  const rec = st.steps[id];
  if (!rec.done) {
    for (;;) {
      if (!rec.pending) { const fees = await quote(who); rec.pending = await sendRaw(who, "deploy", () => client[who].deployContract({ code: FILE.toString("utf8"), args: [], fees })); save(); }
      const r = await wait(rec.pending);
      const fee = await feeOf(r.tx);
      st.fees[who] = String(BigInt(st.fees[who] || "0") + (fee ?? 0n));
      rec.tries.push({ tx: r.tx, status: r.status, exec: r.exec, result: r.result, votes: r.votes, applied: r.applied, fee: fee === null ? null : String(fee), msg: r.msg.slice(0, 300), at: stamp() });
      rec.address = r.address; rec.pending = null; save();
      console.log(`      [${stamp()}] ${who.toUpperCase()} deploy breaking.py  ${r.tx}  ${r.status} ${r.exec}  ${tally(r.votes)}  ${r.address}`);
      if (r.applied || r.msg === "TIMEOUT" || rec.tries.length >= 3) break;
    }
    rec.done = true; save();
  }
  return rec;
};

// ---------- reads ----------
let lastRead = 0;
const read = async (fn, args = []) => {
  for (let i = 0; i < 30; i++) {
    const gap = 3500 - (Date.now() - lastRead);
    if (gap > 0) await sleep(gap);
    lastRead = Date.now();
    try { return JSON.parse(String(await rd.readContract({ address: st.contract, functionName: fn, args }))); } catch (e) {
      if (i === 29) return { error: "VIEW ERROR " + fn + ": " + errText(e).slice(0, 100) };
      await sleep(/rate|429|limit/i.test(errText(e)) ? 25000 : 10000);
    }
  }
};
const seen = async (id, fn, args = []) => { if (!st.views[id]) { st.views[id] = { fn, args, at: stamp(), out: await read(fn, args) }; save(); } return st.views[id].out; };
// ---------- where the validators will read the notes ----------
const REPO = String(process.argv[2] || process.env.REPO || "").trim();
const COMMIT = String(process.argv[3] || process.env.COMMIT || "").trim();
if (!/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(REPO) || !/^[0-9a-f]{40}$/.test(COMMIT)) {
  console.log("usage: node tests/on_chain/smoke.mjs <owner>/<repo> <commit>   (the commit examples/ was pushed in, 40 hex)");
  process.exit(2);
}
const PREFIX = `https://raw.githubusercontent.com/${REPO.toLowerCase()}/${COMMIT}/examples/`;
const VERSIONS = ["2.4.0", "2.4.1", "2.5.0", "3.0.0", "3.0.1"];
const URL_OF = Object.fromEntries(VERSIONS.map((v) => [v, PREFIX + "tidyconf-" + v + ".md"]));
const LOCAL = Object.fromEntries(VERSIONS.map((v) => [v, readFileSync(new URL("../../examples/tidyconf-" + v + ".md", import.meta.url))]));
const NOTES_SHA = Object.fromEntries(VERSIONS.map((v) => [v, sha(LOCAL[v])]));
for (const v of VERSIONS) {
  let there = null;
  try { const r = await fetch(URL_OF[v]); there = r.ok ? Buffer.from(await r.arrayBuffer()) : null; } catch (e) { there = null; }
  if (!there || Buffer.compare(there, LOCAL[v]) !== 0) { console.log(`${URL_OF[v]}\ndoes not serve examples/tidyconf-${v}.md as it is in this checkout. Push the repository and pass that commit.`); process.exit(2); }
}
if (st.commit && st.commit !== COMMIT) { console.log(`This saved run used commit ${st.commit}; continue it with that commit, or start with FRESH=1.`); process.exit(2); }
st.commit = COMMIT; st.repo = REPO; st.prefix = PREFIX; save();

// wait, by the chain's own clock, until the package's last window has passed
const untilPast = async () => {
  for (;;) {
    const p = await read("package", [NAME]);
    if (p.error || !(Number(p.last_window_end) > 0)) { console.log(`      [${stamp()}] package(${NAME}) could not be read; reading again in 30 s`); await sleep(30000); continue; }
    const now = Number(p.now > 0 ? p.now : Math.floor(Date.now() / 1000));
    const left = Number(p.last_window_end) - now;
    if (left < -5) return;
    console.log(`      [${stamp()}] waiting ${left + 20} s, by the chain clock, for the last window of ${NAME} to end`);
    await sleep(Math.min(left + 20, 600) * 1000);
  }
};

// ---------- the demonstration: the same notes and reasons as tests/test_pure.py ----------
const NAME = "tidyconf";
const BUMP = { "2.4.0": "minor", "2.4.1": "patch", "2.5.0": "minor", "3.0.0": "major", "3.0.1": "patch" };
const PREV = { "2.4.0": "2.3.0", "2.4.1": "2.4.0", "2.5.0": "2.4.1", "3.0.0": "2.5.0", "3.0.1": "3.0.0" };
const REASON = {
  "2.4.0": "load_file() was removed and strict was renamed to mode; that breaks callers of 2.3.0.",
  "2.4.1": "The empty-file fix changes what parse() returns, so this is not a patch.",
  "2.5.0": "The interpolation engine was rewritten and the notes admit results may differ.",
};
const BOND = (4n * GEN) / 10n, SLICE = BOND / 4n, CBOND = GEN / 20n, WINDOW = 2400;
const DEP = { publisher: BOND, mira: GEN / 10n, tomas: GEN / 10n };
const OVER = 101n * GEN;
const g = (v) => Number(v) / 1e18;

await fundOnce("publisher", 3); await fundOnce("mira", 3); await fundOnce("tomas", 3); await fundOnce("stranger", 103);
if (!st.start) { st.start = {}; for (const k of ROLES) st.start[k] = String(await balance(A(k))); st.started = new Date().toISOString(); save(); }
console.log(`[${stamp()}] ${ROLES.map((k) => k.toUpperCase().padEnd(9) + " " + A(k)).join("\n           ")}\n           notes under ${PREFIX}`);

// ================================================================ phase A
console.log(`\n[${stamp()}] ---- phase A: deploy, credit, the package, and the refusals code can make`);
const dep = await deploy("deploy", "publisher");
st.contract = dep.address; save();
ok(`PUBLISHER deploys contracts/breaking.py with quoted fees: ${dep.tries.at(-1).status}, ${dep.tries.at(-1).exec}`, dep.tries.at(-1).status === "FINALIZED" && dep.tries.at(-1).exec === "FINISHED_WITH_RETURN" && /^0x[0-9a-fA-F]{40}$/.test(st.contract), `${tally(dep.tries.at(-1).votes)}  ${st.contract}`);
for (const k of ["publisher", "mira", "tomas"]) {
  const d = await call("deposit_" + k, k, "deposit", [], { value: DEP[k], money: -DEP[k] });
  ok(`${k.toUpperCase()} deposits ${g(DEP[k])} GEN of credit${k === "publisher" ? ", the bond" : ", two challenge bonds"}`, fine(d) && d.j?.credit === String(DEP[k]) && moved(d), `${votes(d)}`);
}
const over = await call("depositOver", "stranger", "deposit", [], { value: OVER, money: 0n });
ok("STRANGER deposits 101 GEN, over the 100 GEN cap: refused, every atto back in the same transaction", fine(over) && over.j?.ok === false && over.j?.returned === String(OVER) && moved(over), `${votes(over)}  ${over.j?.reason}`);
const reg = await call("register", "publisher", "register_package", [NAME, "2.3.0", BOND, CBOND, WINDOW]);
ok(`PUBLISHER registers ${NAME} 2.3.0: a 0.4 GEN bond in slices of 0.1, a 0.05 GEN challenge bond, a 40-minute window`, fine(reg) && reg.j?.ok === true && reg.j?.slice === String(SLICE) && reg.j?.credit === "0", `${votes(reg)}  ${reg.msg.slice(0, 160)}`);
const squat = await call("registerStranger", "stranger", "register_package", [NAME, "9.0.0", BOND, CBOND, WINDOW]);
ok(`STRANGER registers ${NAME} again: refused, a name is registered once`, refused(squat, "registered already"), `${votes(squat)}  ${squat.msg.slice(0, 110)}`);
const sRec = await call("recordStranger", "stranger", "record_release", [NAME, "2.4.0", "2.3.0", "minor", URL_OF["2.4.0"], NOTES_SHA["2.4.0"]]);
ok(`STRANGER records a release of ${NAME}: refused, only the publisher records`, refused(sRec, "only the publisher of tidyconf records its releases"), `${votes(sRec)}  ${sRec.msg.slice(0, 110)}`);

// ================================================================ phase B
console.log(`\n[${stamp()}] ---- phase B: releases, one challenge round each, and the consumer view`);
const rec = async (v) => {
  const r = await call("record_" + v, "publisher", "record_release", [NAME, v, PREV[v], BUMP[v], URL_OF[v], NOTES_SHA[v]]);
  ok(`PUBLISHER records ${v} as a ${BUMP[v]} release${BUMP[v] === "major" ? ", which cannot be challenged" : ", open to challenge for 40 minutes"}`, fine(r) && r.j?.ok === true && r.j?.version === v && r.j?.challengeable === (BUMP[v] !== "major"), `${votes(r)}  ${r.msg.slice(0, 140)}`);
  return r;
};
const out = {};
await rec("2.4.0");
const c1 = await call("challenge_2.4.0", "mira", "challenge", [NAME, "2.4.0", REASON["2.4.0"]]);
out["2.4.0"] = c1.j;
ok(`MIRA challenges 2.4.0 (load_file removed, strict renamed, duplicate keys now an error): mask ${c1.j?.mask}, mislabelled, her bond kept and a 0.1 GEN slice`, fine(c1) && c1.applied && c1.j?.page === "ok" && c1.j?.mask === "BB" && c1.j?.outcome === "mislabelled" && c1.j?.sha === NOTES_SHA["2.4.0"] && c1.j?.slice === String(SLICE) && c1.j?.credit === String(DEP.mira + SLICE), `${votes(c1)}  ${JSON.stringify({ page: c1.j?.page, mask: c1.j?.mask, outcome: c1.j?.outcome })}`);
const again = await call("challengeAgain", "tomas", "challenge", [NAME, "2.4.0", "The duplicate-key change alone breaks configs written for 2.3.0."]);
ok("TOMAS challenges 2.4.0 again: refused, each release is challenged once", refused(again, "was challenged already, in C1"), `${votes(again)}  ${again.msg.slice(0, 120)}`);
await rec("2.4.1");
const own = await call("challengeOwn", "publisher", "challenge", [NAME, "2.4.1", "I want this patch on the record as checked."]);
ok("PUBLISHER challenges its own 2.4.1: refused", refused(own, "may not challenge its own release"), `${votes(own)}  ${own.msg.slice(0, 120)}`);
const c2 = await call("challenge_2.4.1", "tomas", "challenge", [NAME, "2.4.1", REASON["2.4.1"]]);
out["2.4.1"] = c2.j;
ok(`TOMAS challenges the honest 2.4.1: mask ${c2.j?.mask}, compatible, his 0.05 GEN bond to PUBLISHER`, fine(c2) && c2.applied && c2.j?.page === "ok" && c2.j?.mask === "CC" && c2.j?.outcome === "compatible" && c2.j?.sha === NOTES_SHA["2.4.1"] && c2.j?.credit === String(DEP.tomas - CBOND), `${votes(c2)}  ${JSON.stringify({ page: c2.j?.page, mask: c2.j?.mask, outcome: c2.j?.outcome })}`);
await rec("2.5.0");
const c3 = await call("challenge_2.5.0", "mira", "challenge", [NAME, "2.5.0", REASON["2.5.0"]]);
out["2.5.0"] = c3.j;
ok(`MIRA challenges 2.5.0, whose notes say they do not know: mask ${c3.j?.mask}, unclear, both bonds stay`, fine(c3) && c3.applied && c3.j?.page === "ok" && c3.j?.outcome === "unclear" && c3.j?.slice === "0" && c3.j?.credit === String(DEP.mira + SLICE), `${votes(c3)}  ${JSON.stringify({ page: c3.j?.page, mask: c3.j?.mask, outcome: c3.j?.outcome })}`);
const skip = await call("recordSkip", "publisher", "record_release", [NAME, "2.6.1", "2.5.0", "minor", PREFIX + "tidyconf-2.6.1.md", "0".repeat(64)]);
ok("PUBLISHER records 2.6.1 as a minor release after 2.5.0: refused by the code, no model asked", refused(skip, "2.6.1 does not follow 2.5.0 as a minor release"), `${votes(skip)}  ${skip.msg.slice(0, 120)}`);
await rec("3.0.0");
const cMajor = await call("challengeMajor", "stranger", "challenge", [NAME, "3.0.0", "load() returns an object now, so callers that index a dict break."]);
ok("STRANGER challenges the major 3.0.0: refused, a major release admits breakage", refused(cMajor, "3.0.0 is a major release"), `${votes(cMajor)}  ${cMajor.msg.slice(0, 120)}`);
await rec("3.0.1");
const ask = async (id, a, b) => { const r = await read("safe_upgrade", [NAME, a, b]); st.views[id] = { fn: "safe_upgrade", args: [NAME, a, b], at: stamp(), out: r }; save(); return r; };
{
  const want = [["2.3.0", "2.4.0", "unsafe"], ["2.4.0", "2.4.1", "safe"], ["2.4.1", "2.5.0", "unclear"], ["2.5.0", "3.0.0", "unsafe"], ["3.0.0", "3.0.1", "pending"], ["2.3.0", "3.0.1", "unsafe"]];
  const got = [];
  for (const [a, b] of want) got.push((await ask(`safe_${a}_${b}`, a, b)).answer);
  ok(`safe_upgrade reads ${want.map(([a, b, w]) => `${a}->${b} ${w}`).join(", ")}`, want.every(([, , w], i) => got[i] === w), got.join(", "));
}
const early = await call("releaseBondEarly", "publisher", "release_bond", [NAME]);
ok("PUBLISHER takes its bond back while 3.0.1 is open to challenge: refused", refused(early, "is open to challenge until"), `${votes(early)}  ${early.msg.slice(0, 120)}`);

// ================================================================ phase C
console.log(`\n[${stamp()}] ---- phase C: the last window ends, the bond, the code read back, the money`);
await untilPast();
{
  const r = await ask("safe_3.0.0_3.0.1_after", "3.0.0", "3.0.1");
  const rel = await read("release", [NAME, "3.0.1"]);
  st.views.release301 = { fn: "release", args: [NAME, "3.0.1"], at: stamp(), out: rel }; save();
  ok("after its window, 3.0.1 reads final and safe_upgrade(3.0.0, 3.0.1) reads safe", r.answer === "safe" && rel.status === "final", JSON.stringify({ answer: r.answer, status: rel.status }));
}
const late = await call("challengeLate", "mira", "challenge", [NAME, "3.0.1", "The README typo fix might hide a code change; the notes are thin."]);
ok("MIRA challenges 3.0.1 after its window: refused, it is final", refused(late, "the window of 3.0.1 ended"), `${votes(late)}  ${late.msg.slice(0, 120)}`);
const sBond = await call("releaseBondStranger", "stranger", "release_bond", [NAME]);
ok("STRANGER takes the bond: refused", refused(sBond, "only the publisher of tidyconf takes its bond back"), `${votes(sBond)}  ${sBond.msg.slice(0, 120)}`);
const rb = await call("releaseBond", "publisher", "release_bond", [NAME]);
ok("PUBLISHER takes back what is left of its bond: 0.3 GEN into credit", fine(rb) && rb.j?.released === String(BOND - SLICE), `${votes(rb)}  ${rb.msg.slice(0, 120)}`);
{
  const chain = Buffer.from(String(await rpc("gen_getContractCode", [st.contract])), "base64");
  st.code = { address: st.contract, bytes: chain.length, sha256: sha(chain), file_bytes: FILE.length, file_sha256: sha(FILE), identical: Buffer.compare(chain, FILE) === 0 };
  save();
  ok(`the code deployed at ${st.contract} is byte for byte contracts/breaking.py`, st.code.identical, `${chain.length} bytes, sha256 ${st.code.sha256}`);
  const p = await seen("package", "package", [NAME]);
  ok(`package(${NAME}): six releases, latest 3.0.1, one each mislabelled, compatible and unclear, 0.1 GEN of slices paid, no bond left`, p.releases === 6 && p.latest === "3.0.1" && p.mislabelled === 1 && p.compatible === 1 && p.unclear === 1 && p.slices_paid === String(SLICE) && p.bond_left === "0" && p.publisher === A("publisher").toLowerCase(), JSON.stringify(p));
  const ch = await seen("challenge1", "challenge_of", ["C1"]);
  ok("challenge_of(C1) keeps MIRA's reason word for word, the mask and the sha256 of the notes the validators read", ch.reason === REASON["2.4.0"] && ch.mask === "BB" && ch.sha === NOTES_SHA["2.4.0"] && ch.challenger === A("mira").toLowerCase(), JSON.stringify({ mask: ch.mask, sha: ch.sha, outcome: ch.outcome }));
  const rules = await seen("rules", "rules", []);
  ok("rules() publishes the question word for word and the comparison", rules.challenge?.question === "Does this release remove, rename, or change the behaviour of anything a user of the previous version could rely on? Answer breaking, compatible or unclear." && String(rules.compared).includes("exact equality"), "");
  const owed = { publisher: BOND - SLICE + CBOND, mira: DEP.mira + SLICE, tomas: DEP.tomas - CBOND };
  const statsBefore = await read("stats", []);
  let heldBefore = await balance(st.contract);
  for (let i = 0; i < 10 && heldBefore !== BigInt(statsBefore.held); i++) { await sleep(4000); heldBefore = await balance(st.contract); }
  ok("before the withdrawals the contract holds exactly the credit it owes, no bond left", heldBefore === BigInt(statsBefore.held) && statsBefore.bonds_total === "0" && BigInt(statsBefore.credit_total) === Object.values(owed).reduce((a, b) => a + b, 0n), `${heldBefore} held, stats ${JSON.stringify({ credit_total: statsBefore.credit_total, bonds_total: statsBefore.bonds_total })}`);
  for (const k of ["publisher", "mira", "tomas"]) {
    const w = await call("withdraw_" + k, k, "withdraw", [], { money: owed[k] });
    ok(`${k.toUpperCase()} withdraws ${g(owed[k])} GEN of credit, and its wallet shows it, less the fee`, fine(w) && w.j?.withdrawn === String(owed[k]) && moved(w), `${votes(w)}  delta ${w.delta}, want ${w.want}`);
  }
  const none = await call("withdrawStranger", "stranger", "withdraw", []);
  ok("STRANGER withdraws with no credit: refused", refused(none, "this address holds no credit"), `${votes(none)}  ${none.msg.slice(0, 100)}`);
  let held = await balance(st.contract);
  for (let i = 0; i < 30 && held !== 0n; i++) { await sleep(4000); held = await balance(st.contract); }
  const stats = await seen("stats", "stats", []);
  ok("the contract ends holding nothing, and stats() agrees", held === 0n && stats.held === "0" && stats.refused_payments === 1 && stats.returned === String(OVER) && stats.challenges === 3, `${held} held, ${JSON.stringify({ held: stats.held, deposited: stats.deposited_total, withdrawn: stats.withdrawn_total, returned: stats.returned })}`);
  st.end = {}; for (const k of ROLES) st.end[k] = String(await balance(A(k)));
  st.ended = new Date().toISOString(); save();
  const net = (k) => BigInt(st.end[k]) - BigInt(st.start[k]);
  // the money table: what each account put in (its bonds), what it took out, and the difference
  const put = { publisher: DEP.publisher, mira: DEP.mira, tomas: DEP.tomas, stranger: 0n };
  const want = Object.fromEntries(ROLES.map((k) => [k, (owed[k] || 0n) - put[k]]));
  st.money = Object.fromEntries(ROLES.map((k) => [k, { deposited: String(put[k]), withdrawn: String(owed[k] || 0n), money: String(want[k]), fees: String(st.fees[k] || "0"), wallet: String(net(k)) }])); save();
  ok("every wallet ends where the money table says, less exactly the fees its own transactions paid: PUBLISHER -0.05 (in 0.4, out 0.35), MIRA +0.1 (in 0.1, out 0.2), TOMAS -0.05 (in 0.1, out 0.05), STRANGER 0", ROLES.every((k) => net(k) === want[k] - BigInt(st.fees[k] || "0")), ROLES.map((k) => `${k.toUpperCase()} ${g(net(k))} (money ${g(want[k])}, fees ${g(BigInt(st.fees[k] || "0"))})`).join("  "));
}

st.checks = { pass, fail }; save();
console.log(`\n${pass} passed, ${fail} failed`);
console.log(`Breaking: ${st.contract}  ${EXPLORER}/address/${st.contract}`);
console.log("transactions:", st.order.reduce((n, id) => n + st.steps[id].tries.length, 0), "in", st.order.length, "steps; sent a second time:", st.order.filter((id) => st.steps[id].tries.length > 1).join(", ") || "none");
for (const id of st.order) { const s = st.steps[id]; console.log(`${id.padEnd(20)} ${s.tries.map((t) => t.tx + " " + t.status + " " + t.exec + " " + tally(t.votes)).join(" | ")}`); }
process.exit(fail ? 1 : 0);
