// Lean Proofs' page: the directory of programs and the proof bounties, both from the backend (server/); every
// transaction is built here with market.js and
// handed to the user's wallet to sign. Statement packages and archives are checked and hashed in the browser before
// they are uploaded or committed (pkg.js, the same rules the backend and the checker apply). No key, no custody.

import { Buffer } from "buffer";
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import { getWallets } from "@wallet-standard/app";
import * as M from "./market.js";
import * as V from "./verify.js";
import { readTar, checkPackage, checkArchive, LIMITS, isGzip } from "./pkg.js";
import { farmPage } from "./farmpage.js";
import * as FV from "./farmverify.js";
import { launchPage } from "./launchpage.js";
import * as LV from "./launchverify.js";
import { pathOfHash, viewOfPath, TITLES, LAUNCH_TITLE } from "./routes.js";

globalThis.Buffer = globalThis.Buffer || Buffer;
const cfg = window.LPM || {};
// launch.leanclient.app: the launch app on its own, mainnet only, every page a launch page; it asks no backend
// (the launch pages read and build from the nodes in config.js), and the directory's pages are on the proofs site
const LAUNCH_HOST = /^launch\./.test(location.hostname);
const PROOFS_SITE = (cfg.site || "https://proofs.leanclient.app").replace(/\/$/, "");
const API = (cfg.api || "").replace(/\/$/, "");
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const store = { get: (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => Math.floor(Date.now() / 1000);

let C = { cluster: cfg.cluster || "devnet", environments: [] }; // /api/config
let connection = new Connection(API + "/api/rpc", "confirmed");

async function getJson(path) {
  const r = await fetch(API + path, { signal: AbortSignal.timeout(20000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `the backend answered ${r.status}`);
  return j;
}
/** A JSON-RPC call through the relay, its result as the node sent it (no client-side schema). */
const rpcPath = (cluster) => `/api/rpc${cluster && cluster !== C.cluster ? `?cluster=${cluster}` : ""}`;
const connections = new Map();
/** The relay as a web3.js connection, for the market's cluster or the other one (the farm page's). */
const connectionOn = (cluster) => { if (!cluster || cluster === C.cluster) return connection; if (!connections.has(cluster)) connections.set(cluster, new Connection(API + rpcPath(cluster), "confirmed")); return connections.get(cluster); };
async function rawRpc(method, params, cluster = null) {
  const r = await fetch(API + rpcPath(cluster), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(20000) });
  const j = await r.json();
  if (j.error) throw new Error(j.error.message);
  return j.result;
}
async function postGzip(path, bytes, headers = {}) {
  const r = await fetch(API + path, { method: "POST", headers: { "Content-Type": "application/gzip", ...headers }, body: bytes, signal: AbortSignal.timeout(180000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `the backend answered ${r.status}`);
  return j;
}

// ------------------------------------------------------------------ formatting

const DEC = { sol: 9, lean: 6 }, SYM = { sol: "SOL", lean: "$LEAN" };
function fmt(units, kind, digits = 4) {
  if (units == null) return "–";
  const u = BigInt(units), d = DEC[kind], base = 10n ** BigInt(d), whole = u / base;
  const frac = (u % base).toString().padStart(d, "0").slice(0, whole >= 1000n ? 0 : digits).replace(/0+$/, "");
  return whole.toLocaleString("en-US") + (frac ? "." + frac : "");
}
const amount = (units, kind) => `${fmt(units, kind)} ${SYM[kind]}`;
function parseUnits(text, kind) {
  const t = String(text).trim().replace(/,/g, ""), d = DEC[kind];
  if (!/^\d*\.?\d*$/.test(t) || t === "" || t === ".") return null;
  const [w, f = ""] = t.split(".");
  if (f.length > d) return null;
  return BigInt(w || "0") * 10n ** BigInt(d) + BigInt((f + "0".repeat(d)).slice(0, d) || "0");
}
const short = (a) => (a ? `${a.slice(0, 4)}…${a.slice(-4)}` : "–");
const shortHash = (h) => (h ? `${h.slice(0, 8)}…${h.slice(-6)}` : "–");
function span(s) {
  s = Math.abs(s);
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
  return `${Math.floor(s / 86400)} d ${Math.floor((s % 86400) / 3600)} h`;
}
const rel = (t) => (t == null ? "–" : t > now() ? `in ${span(t - now())}` : `${span(now() - t)} ago`);
const date = (t) => (t ? new Date(t * 1000).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "–");
const clock = (t) => `<span data-until="${t}">${rel(t)}</span>`;
const explorer = (kind, id) => `https://solscan.io/${kind}/${id}${C.cluster === "devnet" ? "?cluster=devnet" : ""}`;
const acctLink = (a) => (a ? `<a href="${explorer("account", a)}" target="_blank" rel="noopener"><code>${short(a)}</code></a>` : "–");
const txLink = (s, text = "tx") => (s ? `<a href="${explorer("tx", s)}" target="_blank" rel="noopener">${text}</a>` : "");
const pill = (s) => `<span class="pill ${esc(s)}">${esc(s)}</span>`;
const kindChip = (subject) => (subject === "bytecode" ? `<span class="chip bytecode" title="About the deployed build">bytecode</span>`
  : subject === "source" ? `<span class="chip source" title="About the program's Lean source, not the deployed build">source level</span>` : `<span class="chip model" title="About a Lean model of the program">model-level</span>`);
const envName = (h) => C.environments?.find((e) => e.env_hash === h)?.name || (h ? shortHash(h) : "–");

const FLAGS = {
  TRIVIAL: ["bad", "Proved by simple automation within 120 s: a sponsor would pay for nothing."],
  REFUTED: ["bad", "Its negation was proved: no one can win this."],
  CHAIN_DIFFERS: ["bad", "The program on chain is not the pinned build."],
  BAD_ELF: ["bad", "program.so is not a readable ELF file."],
  NO_SANITY: ["", "No Bounty/Sanity.lean: nothing shows the hypotheses can hold."],
  NO_SATISFIABLE: ["", "Sanity.lean does not prove the hypotheses satisfiable."],
  UNMODELLED_SYSCALL: ["", "The build makes system calls the sBPF model does not know; a run through one stops, so statements about runs that finish say nothing of those paths."],
  NOT_SBPF_V3: ["", "The build is not sBPF v3, the version the kit's model describes."],
  CHAIN_NOT_CHECKED: ["", "The program on chain was not compared with the pinned build."],
};
function flagList(flags) {
  const shown = (flags || []).filter((f) => !f.startsWith("MODEL_LEVEL"));
  if (!shown.length) return `<div class="flags"><div><span class="flag" style="background:color-mix(in srgb,var(--ok) 14%,var(--paper));color:var(--ok-ink)">no flags</span><span>The preflight raised nothing.</span></div></div>`;
  return `<div class="flags">${shown.map((f) => { const [name, detail] = f.split(/:(.*)/); const [cls, text] = FLAGS[name] || ["", ""];
    return `<div><span class="flag ${cls}">${esc(name)}</span><span>${esc(text)}${detail ? ` <code>${esc(detail)}</code>` : ""}</span></div>`; }).join("")}</div>`;
}

// ------------------------------------------------------------------ toasts, the wallet, sending

function toast(title, text = "", kind = "", link = null, keep = false) {
  const t = document.createElement("div");
  t.className = `toast ${kind}`;
  t.innerHTML = `<b>${kind === "busy" ? '<span class="spin"></span>' : ""}${esc(title)}</b><span>${esc(text)}</span>`;
  if (link) t.insertAdjacentHTML("beforeend", `<a href="${link}" target="_blank" rel="noopener">View on Solscan ↗</a>`);
  $("toasts").append(t);
  if (!keep) setTimeout(() => t.remove(), kind === "bad" ? 14000 : 8000);
  return t;
}

let wallet = null, account = null, user = null;
const wallets = getWallets();
const chain = () => `solana:${C.cluster === "mainnet-beta" ? "mainnet" : C.cluster}`;
const usable = () => wallets.get().filter((w) => w.chains?.some((c) => c.startsWith("solana:")) && w.features["standard:connect"] && w.features["solana:signTransaction"]);
function showWallets() {
  const list = $("walletList"); list.innerHTML = "";
  const ws = usable();
  $("noWallet").hidden = ws.length > 0;
  for (const w of ws) {
    const b = document.createElement("button");
    b.className = "w"; b.type = "button";
    b.innerHTML = `<img alt="" src="${esc(w.icon)}"><span></span>`;
    b.querySelector("span").textContent = w.name;
    b.onclick = async () => {
      try {
        const r = await w.features["standard:connect"].connect();
        const acc = (r.accounts || w.accounts)[0];
        if (!acc) throw new Error("the wallet gave no account");
        wallet = w; account = acc; user = new PublicKey(acc.address);
        store.set("lpm.wallet", w.name);
        $("walletDialog").close();
        onWallet();
      } catch (e) { toast("Couldn't connect", e.message || String(e), "bad"); }
    };
    list.append(b);
  }
}
wallets.on("register", showWallets);
const askWallet = () => { showWallets(); $("walletDialog").showModal(); };
function onWallet() {
  const c = $("connect");
  c.classList.toggle("on", !!user);
  c.innerHTML = user ? `<span class="dot"></span>${short(user.toBase58())}` : "Connect";
  c.title = user ? "Disconnect" : "";
  loadInvited().then(() => { if (viewOf()[0] === "post") renderPost(); });
  route();
}

/** Is the connected wallet one the checker builds for? (true when checking is open to all; null when unknown) */
let invited = null;
async function loadInvited() {
  invited = null;
  if (C.checking !== "allow-list") { invited = true; return; }
  if (!user) return;
  try { invited = !!(await getJson(`/api/allowed?wallet=${user.toBase58()}`)).allowed; } catch {}
}
const WAITING = () => C.waiting_note || "waiting for the checker";
/** The headers that tie a statement upload to the connected wallet: its signature (signMessage) over
 * market.js uploadMessage. Null if there is no wallet, it cannot sign messages, or the user declines. */
async function uploadSignature(statementHash) {
  const f = wallet?.features["solana:signMessage"];
  if (!user || !f) return null;
  try {
    const [out] = await f.signMessage({ account, message: M.uploadMessage(C.cluster, statementHash) });
    return { "X-Wallet": user.toBase58(), "X-Signature": M.b58encode(out.signature) };
  } catch { return null; }
}

const toIx = (m) => new TransactionInstruction({ programId: new PublicKey(m.programId), keys: m.keys.map((k) => ({ pubkey: new PublicKey(k.pubkey), isSigner: k.isSigner, isWritable: k.isWritable })), data: Buffer.from(m.data) });
function explain(e) {
  const m = String(e?.message || e);
  if (/reject|denied|cancel/i.test(m)) return "You cancelled it in your wallet.";
  const c = /custom program error: 0x([0-9a-f]+)/i.exec(m);
  if (c && viewOf()[0] === "farm") {
    const n = parseInt(c[1], 16), why = FARM.explainError(n);
    return n === 1 ? "Refused with code 1: the token program found too few tokens in the account, or (the farm program's code 1) that vault is not this farm's." : why ? `The farm program refused it: ${why}.` : `Refused with code ${n} (the token program's, or a runtime check of the farm program).`;
  }
  if (c && viewOf()[0] === "launch") { const n = parseInt(c[1], 16), why = LAUNCH.explainError(n); return why ? `The launch program refused it: ${why}.` : `Refused with code ${n} (a token program's, or the launch program's runtime check).`; }
  if (c && M.MARKET_ERRORS[parseInt(c[1], 16)]) return `The market refused it: ${M.MARKET_ERRORS[parseInt(c[1], 16)]}.`;
  if (/insufficient (funds|lamports)/i.test(m)) return "Not enough SOL in the wallet.";
  return m.slice(0, 300);
}
/** Signs (the wallet, plus `extra` keypairs), sends and waits for confirmation: the signature. Through the backend's
 * relay, or with `direct` through the first node config.js names for the cluster (the relay passes on the market's and
 * the farm's transactions only; a launch's go to the node directly). */
const directs = new Map();
const directOn = (c) => { if (!directs.has(c)) directs.set(c, new Connection((cfg.verify?.[c] || [])[0] || API + rpcPath(c), "confirmed")); return directs.get(c); };
async function send(label, ixs, extra = [], cluster = null, direct = false, alt = null) {
  if (!user) { askWallet(); throw new Error("connect a wallet first"); }
  const on = cluster || C.cluster, connection = direct ? directOn(on) : connectionOn(cluster); // (the cluster this transaction is for)
  const busy = toast(label, "Waiting for your wallet to sign", "busy", null, true);
  try {
    const { blockhash } = await connection.getLatestBlockhash("confirmed");
    const all = ixs.map((x) => (x instanceof TransactionInstruction ? x : toIx(x)));
    let bytes; // a v0 transaction with the lookup table `alt` (a launch's Finalize), else a legacy one
    if (alt) { const vt = new VersionedTransaction(new TransactionMessage({ payerKey: user, recentBlockhash: blockhash, instructions: all }).compileToV0Message([alt])); if (extra.length) vt.sign(extra); bytes = vt.serialize(); }
    else { const tx = new Transaction({ feePayer: user, recentBlockhash: blockhash }).add(...all); if (extra.length) tx.partialSign(...extra); bytes = tx.serialize({ requireAllSignatures: false, verifySignatures: false }); }
    const [out] = await wallet.features["solana:signTransaction"].signTransaction({ transaction: bytes, account, chain: `solana:${on === "mainnet-beta" ? "mainnet" : on}` });
    const sig = await connection.sendRawTransaction(out.signedTransaction, { skipPreflight: false, maxRetries: 5 });
    busy.querySelector("span").textContent = "Sent. Waiting for the network to confirm";
    for (let i = 0; i < 60; i++) {
      const st = (await connection.getSignatureStatuses([sig])).value[0];
      if (st?.err) throw new Error(JSON.stringify(st.err));
      if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) { busy.remove(); toast(`${label}: done`, "", "ok", `https://solscan.io/tx/${sig}${on === "devnet" ? "?cluster=devnet" : ""}`); return sig; }
      await sleep(1500);
    }
    throw new Error("not confirmed within 90 s: check the explorer before trying again");
  } catch (e) { busy.remove(); toast(`${label} didn't go through`, explain(e), "bad"); throw e; }
}
async function runButton(btn, f) {
  const was = btn.textContent; btn.disabled = true;
  try { await f(); } catch {} finally { btn.disabled = false; btn.textContent = was; }
}

// ------------------------------------------------------------------ the market, by cluster (DESIGN.md §10)
// The backend indexes the market of one cluster (C.cluster) and names the market of each (C.markets): a cluster
// whose entry is null has no market yet, and nothing is sent there. On mainnet the funds are real.
const marketOn = (cluster) => C.markets?.[cluster] ?? (cluster === C.cluster && C.market_program ? { market_program: C.market_program, config: C.config } : null);
const realFunds = () => C.cluster === "mainnet-beta";
/** A line for the top of every page that moves funds: which cluster this is, and what holds on it. */
function marketNote() {
  if (!marketOn(C.cluster)) return `<div class="msg warn">The bounty market is not deployed on ${esc(clusterName(C.cluster))} yet: there is nothing to fund or post here.</div>`;
  if (realFunds()) return `<div class="msg warn"><b>Mainnet: real funds.</b> A vault pays whoever the checker's signed verdict names, after the veto window; what you put in cannot be withdrawn before the bounty ends. Read a bounty's terms before funding it.</div>`;
  return `<div class="msg"><b>Devnet: test funds only.</b> ${marketOn("mainnet-beta") ? "The market is also on mainnet; this page shows devnet's bounties." : "The market's programs are not on mainnet yet: nothing here can be sent to mainnet."}</div>`;
}
/** What a contributor is told before funding, with this bounty's own times. */
function fundTerms(b) {
  const end = b.refund_at ?? (b.grace != null ? b.expiry + b.grace : null);
  return `What you add goes into this bounty's vault with a receipt in your wallet's name. It <b>cannot be withdrawn before the bounty ends</b>. If the checker signs a verdict accepting a proof, the whole vault is paid to that proof's payee after a veto window of ${span(b.delay || 0)}${b.kind === "sol" ? " (5% of it to the fee vault)" : ""}. If no proof is awarded, anyone can send your refund from ${end ? date(end) : "the end of the grace period"} on (expiry plus ${span(b.grace || 0)} of grace): exactly what you put in, and the receipt's rent, back to your wallet. The expiry cannot be changed by anyone.`;
}

// ------------------------------------------------------------------ reading files in the browser

async function readFile(file, lim) {
  if (file.size > lim.gz) throw new Error(`over ${lim.gz >> 20} MB`);
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!isGzip(bytes)) throw new Error("not a .tar.gz file");
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip")).getReader();
  const parts = []; let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > lim.unpacked + (1 << 20)) { reader.cancel(); throw new Error(`over ${lim.unpacked >> 20} MB unpacked`); }
    parts.push(value);
  }
  const tar = new Uint8Array(size); let o = 0; for (const p of parts) { tar.set(p, o); o += p.length; }
  return { bytes, entries: readTar(tar, { max: lim.unpacked, files: lim.files }), sha256: M.hex(await M.sha256(bytes)) };
}
function dropZone(label, input, onFile) {
  input.onchange = () => input.files[0] && onFile(input.files[0]);
  label.ondragover = (e) => { e.preventDefault(); label.classList.add("over"); };
  label.ondragleave = () => label.classList.remove("over");
  label.ondrop = (e) => { e.preventDefault(); label.classList.remove("over"); if (e.dataTransfer.files[0]) onFile(e.dataTransfer.files[0]); };
}

// ------------------------------------------------------------------ browse

let bounties = [], loadedAt = 0;
const filters = { state: "open", kind: "", token: "", small: false, q: "" };
async function loadBounties(force = false) {
  if (!force && Date.now() - loadedAt < 8000) return bounties;
  bounties = (await getJson("/api/bounties")).bounties;
  loadedAt = Date.now();
  // "canonical" is the chain's to say, not the backend's: the chip shows once the page has read the accounts itself
  const live = bounties.filter((b) => b.canonical && !b.superseded && b.chain_state);
  for (const b of bounties) b.canonical = false;
  if (live.length && PIN.market) V.verifyBounties({ read: chainRead, market: PIN.market, config: PIN.config, items: live.slice(0, 100).map((b) => ({ address: b.address, claim: claimOf(b) })) })
    .then((m) => { for (const b of live) b.canonical = !!(m.get(b.address)?.ok && m.get(b.address).canonical); if (location.pathname === "/bounties") renderBrowse(); }).catch(() => {});
  return bounties;
}
/** What the backend's bounty view claims of the account, for the page's own check against the chain (verify.js):
 * its statement, its sponsor, its token, and the terms a contributor reads (expiry, grace, veto window). */
const claimOf = (b, canonical = false) => ({ kind: b.kind, sponsor: b.sponsor, program_id: b.program_id ?? null, build_hash: b.build_hash ?? null, statement_hash: b.statement_hash, env_hash: b.env_hash,
  ...(b.expiry != null ? { expiry: b.expiry } : {}), ...(b.grace != null ? { grace: b.grace } : {}), ...(b.delay != null ? { delay: b.delay } : {}), canonical });
/** The pinned market of this cluster (config.js `markets`): { market, config, mint }; market null when none is pinned. */
let PIN = { market: null, config: null, mint: null };
/** Reads accounts from nodes asked directly (config.js `verify`), not through the backend's relay: at least two must
 * answer and agree; on devnet config.js may allow one (`verifyMin`), on mainnet never fewer than two. */
const verifyNodes = () => cfg.verify?.[C.cluster] || [];
const verifyMin = () => (C.cluster === "mainnet-beta" ? 2 : Math.max(1, Number(cfg.verifyMin?.[C.cluster] ?? 2) || 2));
let reader = null;
const chainRead = (list) => (reader ??= V.rpcReader(verifyNodes(), fetch, { min: verifyMin() }))(list);
const readNote = () => { const l = reader?.last; return l ? `${l.answered.map((u) => new URL(u).host).join(" and ")}${l.answered.length < 2 ? " (one node only: this devnet page allows that; on mainnet two must agree)" : ", which agree"}` : "a node"; };
/** The bounty as the page read it from the chain: { ok, problems, onchain, canonical, files, record, via } (verify.js).
 * A bounty of a superseded program, or one whose account is gone, is not checked (the site builds nothing for those). */
async function chainCheck(b, st) {
  if (b.superseded || !b.chain_state) return null;
  try {
    const [c, a] = await chainRead([PIN.config, b.address]);
    const config = V.checkConfig(PIN, c);
    const v = V.checkBounty({ market: PIN.market, config: PIN.config, address: b.address, account: a, claim: claimOf(b, !!b.canonical) });
    const files = v.onchain && st?.files ? V.checkStatementFiles(st.files, v.onchain) : null;
    // the checker's preflight record: its signature against the checker key of the config on chain
    const pf = b.preflight || st?.preflight;
    const record = pf && v.onchain ? V.checkRecord({ text: pf.record, signature: pf.signature, config, statementHash: v.onchain.statementHash, kind: "preflight", onchain: v.onchain, cluster: C.cluster }) : null;
    return { ...v, files, record, config, via: readNote() };
  } catch (e) { return { ok: false, problems: [e.message], onchain: null, canonical: false, files: null, record: null }; }
}
const titleOf = (b) => b.statement?.title || `Bounty ${short(b.address)}`;
const subjectOf = (b) => b.statement?.subject || (b.build_hash ? "bytecode" : "model");
function rowHtml(b) {
  const st = b.state === "closed" ? b.closed?.how || "closed" : b.state;
  const when = b.state === "open" ? (b.expiry > now() ? clock(b.expiry) : "submissions closed") : b.state === "awarded" ? `veto ends ${clock(b.award_time + (b.delay || 0))}` : rel(b.closed?.time);
  return `<a class="brow" href="/bounties/${esc(b.address)}">
    <div class="title"><b>${esc(titleOf(b))}</b><div class="meta">${kindChip(subjectOf(b))}${b.statement?.campaign ? `<span class="chip">${esc(b.statement.campaign)}</span>` : ""}
      ${b.canonical ? `<span class="chip" title="The one vault of this statement: its address follows from the statement">canonical vault</span>` : ""}${b.superseded ? `<span class="chip" title="A bounty of an earlier market program: it can still be paid out or refunded; nothing new is posted there">superseded</span>` : ""}
      ${b.program_id ? `<span>program <code>${short(b.program_id)}</code></span>` : ""}${(b.statement?.flags || []).filter((f) => /^(TRIVIAL|REFUTED|CHAIN_DIFFERS)/.test(f)).map((f) => `<span class="flag bad">${esc(f)}</span>`).join("")}</div></div>
    <div class="rw"><span class="k">vault</span><b class="num">${amount(b.reward, b.kind)}</b>${b.superseded ? "<small>superseded program</small>" : b.receipts ? `<small>${b.receipts} contributor${b.receipts === 1 ? "" : "s"}</small>` : b.listed ? "" : "<small>below the listing minimum</small>"}</div>
    <div><span class="k">${b.state === "open" ? "submissions close" : b.state === "awarded" ? "payout" : "closed"}</span><span class="num">${when}</span></div>
    <div><span class="k">submissions</span><span class="num">${b.submissions ?? 0}</span></div>
    <div><span class="k">state</span>${pill(st)}</div></a>`;
}
const headRow = `<div class="brow headrow" aria-hidden="true"><span>statement</span><span>vault</span><span>when</span><span>submissions</span><span>state</span></div>`;
function renderBrowse() {
  const sum = (list, kind) => list.filter((b) => b.kind === kind).reduce((n, b) => n + BigInt(b.reward || 0), 0n);
  const live = bounties.filter((b) => b.state !== "closed"), paid = bounties.filter((b) => b.closed?.how === "released");
  $("stOpen").textContent = bounties.filter((b) => b.state === "open").length;
  $("stEscrow").textContent = `${fmt(sum(live, "sol"), "sol", 2)} SOL` + (sum(live, "lean") ? ` · ${fmt(sum(live, "lean"), "lean", 0)} $LEAN` : "");
  $("stPaid").textContent = `${fmt(sum(paid, "sol"), "sol", 2)} SOL`;
  const q = filters.q.toLowerCase();
  const list = bounties.filter((b) => (!filters.state || b.state === filters.state) && (!filters.kind || subjectOf(b) === filters.kind) && (!filters.token || b.kind === filters.token)
    && (filters.small || b.listed || b.state !== "open") && (!q || [titleOf(b), b.program_id, b.statement?.campaign, b.address].some((x) => String(x || "").toLowerCase().includes(q))));
  $("blist").innerHTML = marketNote() + (list.length ? headRow + list.map(rowHtml).join("") : `<div class="empty-state">${loadedAt ? "No bounty matches these filters." : "Loading bounties…"}</div>`);
}
for (const [id, k] of [["fState", "state"], ["fKind", "kind"], ["fToken", "token"]]) {
  $(id).onclick = (e) => { const b = e.target.closest("button"); if (!b) return; filters[k] = b.dataset.v; for (const x of $(id).children) x.setAttribute("aria-pressed", String(x === b)); renderBrowse(); };
}
$("q").oninput = () => { filters.q = $("q").value; renderBrowse(); };
$("fSmall").onchange = () => { filters.small = $("fSmall").checked; renderBrowse(); };

// ------------------------------------------------------------------ one bounty

let cur = null; // { b, st }
async function loadBounty(addr) {
  const b = await getJson(`/api/bounties/${addr}`);
  let st = null;
  try { st = await getJson(`/api/statements/${b.statement_hash}`); } catch {}
  const chain = await chainCheck(b, st);
  b.canonical = !!(chain?.ok && chain.canonical); // (said only of an address the page derived from the account itself)
  // what the page prints of the terms is the account's own
  if (chain?.onchain) Object.assign(b, { expiry: chain.onchain.expiry, grace: chain.onchain.grace, delay: chain.onchain.delay, refund_at: chain.onchain.expiry + chain.onchain.grace });
  cur = { b, st, chain };
  return cur;
}
const osec = new Map();
async function verifiedBuild(program) {
  if (!program || C.cluster !== "mainnet-beta") return null;
  if (!osec.has(program)) osec.set(program, fetch(`https://verify.osec.io/status/${program}`, { signal: AbortSignal.timeout(8000) }).then((r) => r.json()).then((j) => !!j.is_verified).catch(() => null));
  return osec.get(program);
}

function renderBounty() {
  if (!cur) { $("bounty").innerHTML = `<div class="empty-state">Loading…</div>`; return; }
  const { b, st } = cur, pfRaw = b.preflight ? JSON.parse(b.preflight.record) : st?.preflight ? JSON.parse(st.preflight.record) : null;
  // the checker's preflight record counts as the checker's word only if this page checked its signature against the
  // checker key of the config on chain; else it is shown as what the backend gave
  const signed = !!cur.chain?.record?.ok, pf = signed ? cur.chain.record.record : pfRaw;
  const filesOk = !!cur.chain?.files?.ok, meta = filesOk ? cur.chain.files.meta : null;
  const by = (ok, yes, no) => `<small class="note" style="display:block">${ok ? yes : no}</small>`;
  const subject = (signed ? pf.subject || (pf.standard && pf.level === "source" ? "source" : pf.flags?.includes("MODEL_LEVEL") ? "model" : cur.chain.onchain.buildHash ? "bytecode" : "model") : null) || st?.subject || subjectOf(b), me = user?.toBase58();
  const state = b.state === "closed" ? b.closed?.how || "closed" : b.state;
  const files = st?.files || [];
  // the files first (their text hashes to the statement hash on chain: the page checked), the statement itself in front; the kernel's print last
  const tabs = [...files.filter((f) => f.text != null || f.path === "program.so").sort((x, y) => (x.path === "Bounty.lean" ? -1 : y.path === "Bounty.lean" ? 1 : x.path.localeCompare(y.path))).map((f) => [f.path, f.path]), ["kernel", signed ? "Kernel's view (checker's record)" : "Kernel's view (not checked)"]];
  const chainMatch = pf?.chain_match;
  const band = subject === "bytecode"
    ? `<div class="kindband"><span class="chip bytecode">bytecode</span><div><b>A statement about the deployed build.</b><p>It speaks of the exact <code>program.so</code> whose sha256 is pinned in the bounty (<code>${shortHash(b.build_hash)}</code>), under the kit's sBPF v3 model.
       ${chainMatch === "match" ? "At preflight the program on chain was this build, followed by zeros." : chainMatch === "differs" ? '<span class="bad">At preflight the program on chain was not this build.</span>' : "The program on chain was not compared at preflight."} An upgrade later does not change what the statement is about.</p></div></div>`
    : subject === "source" ? `<div class="kindband model"><span class="chip source">source level</span><div><b>A statement about the program's Lean source, not the deployed bytes.</b><p>A slot of the standard applied to a Lean source (<code>ofSource</code>). A proof shows the source has the property; it does not show that a compiled program does what the source says, and it never counts towards the top tier.
       ${b.build_hash ? `The package pins build <code>${shortHash(b.build_hash)}</code> beside it, so that the directory can say whether the program on chain is that build${chainMatch === "match" ? " (at preflight it was)" : chainMatch === "differs" ? ' (<span class="bad">at preflight it was not</span>)' : ""}.` : ""}</p></div></div>`
    : `<div class="kindband model"><span class="chip model">model-level</span><div><b>A statement about a Lean model, not the deployed bytes.</b><p>A proof shows the model has the property. Whether the model matches the program on chain is the sponsor's argument (see the README${st?.meta?.verify ? " and the verified build it links" : ""}); the checker does not check it.</p></div></div>`;
  const aw = b.award_time ? b.award_time + (b.delay || 0) : null;
  const clocks = b.state === "closed" ? `<div class="clock"><span>Closed</span><b>${date(b.closed?.time)} ${txLink(b.closed?.sig)}</b></div>` : [
    ["Submissions close", b.expiry], ["Awards possible until", b.grace != null ? b.expiry + b.grace : null],
    ...(b.state === "awarded" ? [["Veto window ends", aw]] : []),
    ...(b.state === "open" && b.grace != null ? [["Refunds open if unawarded", b.expiry + b.grace]] : []),
  ].filter(([, t]) => t).map(([l, t]) => `<div class="clock"><span>${l}</span><b>${t > now() ? clock(t) : `${date(t)}`}</b></div>`).join("");
  const isSponsor = me && me === b.sponsor;
  // on chain: open, awarded, refunding (receipts and the sponsor's part are being paid back), paid (receipts are being closed), or gone
  const live = b.chain_state, ended = b.grace != null && now() >= b.expiry + b.grace, receipts = b.receipt_list || [], nReceipts = b.receipts ?? 0;
  const myReceipts = me ? receipts.filter((r) => r.contributor === me) : [], myTotal = myReceipts.reduce((n, r) => n + BigInt(r.amount), 0n);
  const refundable = live === "refunding" || live === "paid" || (live === "open" && ended);
  const chain = cur.chain, oc = chain?.onchain, filesBad = chain?.files && !chain.files.ok;
  const fundable = live === "open" && b.expiry > now() && !b.superseded && !!marketOn(C.cluster) && !!chain?.ok && !filesBad;
  const acts = [];
  if (b.state === "open" && b.expiry > now() && !b.superseded) acts.push(`<button class="go" id="actSubmit">Submit a proof</button>`);
  if (b.superseded && live) acts.push(`<p class="note">A bounty of an earlier market program: this site builds no transaction for it; the market's crank releases and refunds it.</p>`);
  else if (b.state === "awarded" && aw && now() >= aw) acts.push(`<button class="go" id="actRelease">Release the payout</button>`);
  if (!b.superseded && live === "open" && ended) acts.push(`<button class="go ghost" id="actRefund">${nReceipts ? "Refund the sponsor's part" : "Refund to the sponsor"}</button>`);
  if (!b.superseded && (live === "refunding" || live === "paid") && nReceipts === 0) acts.push(`<button class="go ghost" id="actRefund">Close the vault (rent to the sponsor)</button>`);
  if (!b.superseded && live === "open" && !ended && isSponsor && (b.submissions ?? 0) === 0 && nReceipts === 0) acts.push(`<button class="go ghost" id="actCancel">Cancel and take the escrow back</button>`);
  const contributedNow = BigInt(b.contributed || 0), minFund = BigInt((b.kind === "lean" ? C.min_lean : C.min_sol) || 0);
  const vaultCard = `
          <div class="reward"><span class="tag" style="color:var(--accent);font-size:12px">${b.state === "closed" ? (b.closed?.how === "released" ? "paid out" : "returned") : "in the vault"}</span><span class="big num">${fmt(b.reward, b.kind)}</span><small>${SYM[b.kind]}${b.kind === "sol" && b.state !== "closed" ? " · the winner gets 95%, 5% goes to the fee vault" : b.kind === "lean" ? " · no fee" : ""}</small></div>
          ${live && live !== "paid" ? `<div class="facts"><div><span>Sponsor's part</span><b class="num">${b.sponsor_part != null ? amount(b.sponsor_part, b.kind) : "–"}</b></div>
            <div><span>Contributed</span><b class="num">${amount(contributedNow, b.kind)} · ${nReceipts} contributor${nReceipts === 1 ? "" : "s"}</b></div></div>` : live === "paid" ? `<p class="note">Paid to the winner. ${nReceipts} receipt${nReceipts === 1 ? "" : "s"} still to be closed (each returns its rent to its contributor); then the vault's rent goes back to the sponsor.</p>` : ""}
          ${fundable ? `<div class="topup"><input id="fundAmt" inputmode="decimal" placeholder="Amount (${SYM[b.kind]}${minFund ? `, at least ${fmt(minFund, b.kind)}` : ""})" autocomplete="off"><button id="fundGo">Fund this vault</button></div>
            <p class="note">${fundTerms(b)}${realFunds() ? " <b>Real funds.</b>" : " Test funds (devnet)."}</p>` : ""}
          ${live === "open" && !fundable && !ended ? `<p class="note">${b.superseded ? "A bounty of an earlier market program: it is not funded any more." : "Submissions have closed: this vault takes no more contributions."}</p>` : ""}
          ${myReceipts.length ? `<div class="msg">${live === "paid" ? `Your contribution of ${amount(myTotal, b.kind)} was paid to the winner. Closing your receipt returns its rent.` : `You put in <b>${amount(myTotal, b.kind)}</b>. ${refundable ? "It can be taken back now." : `It can be taken back from ${date(b.refund_at)} on if no proof is awarded.`}`}
            ${refundable ? myReceipts.map((r) => `<button class="smallbtn" data-receipt="${esc(r.address)}">${live === "paid" ? "Close your receipt" : `Take back ${amount(r.amount, b.kind)}`}</button>`).join(" ") : ""}</div>` : ""}
          ${refundable && live !== "paid" && receipts.length > myReceipts.length ? `<p class="note">${receipts.length - myReceipts.length} other receipt${receipts.length - myReceipts.length === 1 ? "" : "s"} can be refunded by anyone; the market's crank sends them${b.kind === "lean" ? " into a $LEAN account the contributor already has (it makes none: a contributor without one takes its refund back here, from its own wallet)" : ""}.</p>` : ""}`;
  const subs = b.submission_list || [];
  const myPending = JSON.parse(store.get("lpm.pending", "[]")).filter((p) => p.bounty === b.address);
  const subRows = subs.map((s) => {
    const mine = me && (s.prover === me || s.payee === me), canReveal = s.status === "committed" && s.reveal_by > now();
    return `<tr><td class="num">#${s.index}</td><td>${acctLink(s.payee)}${mine ? ' <span class="chip">you</span>' : ""}</td><td class="hide-s">${rel(s.time)}</td>
      <td>${pill(s.status)}${s.status === "committed" ? `<br><small class="note">reveal ${clock(s.reveal_by)}</small>` : ""}${s.waiting ? `<br><small class="note">${esc(s.waiting)}</small>` : ""}${s.verdict?.reason ? `<br><small class="note">${esc(s.verdict.reason)}</small>` : ""}</td>
      <td>${s.verdict ? `<button class="linkbtn" data-record="${s.verdict.hash}">record</button>${s.verdict.log_sha256 ? ` · <a href="${API}/api/logs/${s.verdict.log_sha256}" target="_blank" rel="noopener">log</a>` : ""}` : ""}
        ${canReveal && (mine || myPending.some((p) => p.index === s.index)) ? `<button class="smallbtn" data-reveal="${s.index}">Upload archive</button>` : ""}
        ${s.archive_sha256 && b.state === "closed" ? ` · <a href="${API}/api/archives/${s.archive_sha256}">archive</a>` : ""} ${txLink(s.sig)}</td></tr>`;
  }).join("");
  const events = [
    ...(b.events || []).map((e) => ({ t: e.time, html: { Post: "Posted", Submit: `Submission #${e.index} committed`, Award: `Awarded to #${e.index}`, Veto: "Award vetoed: open again", Release: `Paid out${e.paid ? `: ${amount(e.paid, b.kind)} to the winner${e.fee && e.fee !== "0" ? `, ${amount(e.fee, b.kind)} fee` : ""}` : ""}`,
      Refund: e.paid && e.paid !== "0" ? `Sponsor refunded: ${amount(e.paid, b.kind)}` : "Sponsor's refund / close", Contribute: `Funded with ${amount(e.amount ?? 0, b.kind)} by ${acctLink(e.contributor)}`,
      RefundContribution: e.amount && e.amount !== "0" ? `Contribution of ${amount(e.amount, b.kind)} refunded to ${acctLink(e.contributor)}` : `Receipt of ${acctLink(e.contributor)} closed` }[e.name] || e.name, sig: e.sig })),
    ...(b.topups || []).filter((e) => e.sig !== b.posted?.sig).map((e) => ({ t: e.time, html: `Plain transfer of ${amount(e.amount, b.kind)} from ${acctLink(e.from)} (no receipt: it counts as the sponsor's part)`, sig: e.sig })),
    ...(b.topups || []).filter((e) => e.sig === b.posted?.sig).map((e) => ({ t: e.time, html: `Funded with ${amount(e.amount, b.kind)}`, sig: e.sig })),
    ...(b.verdicts || []).map((r) => ({ t: JSON.parse(r.record).finished || r.at, html: `Checker: #${r.index} ${pill(r.result)}`, rec: r.hash })),
  ].sort((x, y) => (y.t ?? 0) - (x.t ?? 0));
  const cmd = `curl -fo statement.tar.gz ${API || location.origin}/api/statements/${b.statement_hash}/package\nchecker/local-check.sh statement.tar.gz solution.tar.gz`;
  $("bounty").innerHTML = `
    <a class="back" href="/bounties">← All bounties</a>
    ${marketNote()}
    ${chain && (!chain.ok || filesBad) ? `<div class="msg bad"><b>This page does not match the chain. Do not fund it.</b> ${[...chain.problems, ...(chain.files?.problems || [])].map(esc).join("; ")}. The page read the bounty's account itself; what the backend shows for it differs, so nothing can be sent from here.</div>` : ""}
    <div class="bhead"><h1>${esc(meta?.title || titleOf(b))}</h1>
      ${b.superseded || !b.chain_state ? "" : by(!!meta?.title, "The title is the statement package's own (its bounty.json, which the statement hash on chain covers).", "The title is as the backend gives it: this page could not check it against the statement on chain. Read the statement's files below.")}
      ${b.superseded || !b.chain_state || !pfRaw ? "" : by(signed, "Kind, flags, sanity results and the kernel's print are from the checker's preflight record: this page checked its signature against the checker key of the config on chain, and that it is about this statement hash.", "Kind, flags, sanity results and the kernel's print are as the backend gives them: this page could not check the checker's signature on them.")}
      <div class="row">${pill(state)}${kindChip(subject)}<span class="chip ${b.kind}">${SYM[b.kind]}</span>${b.canonical ? `<span class="chip" title="The one vault of this statement under the market's config: its address follows from the statement, so funding gathers here">canonical vault</span>` : ""}${b.superseded ? `<span class="chip">superseded program</span>` : ""}${st?.meta?.campaign ? `<span class="chip">${esc(st.meta.campaign)}</span>` : ""}</div>
      ${band}</div>
    <div class="bgrid">
      <div style="display:grid;gap:26px;min-width:0">
        <div class="card panel"><h3><span class="tag">statement</span>As the kernel sees it</h3>
          <div class="ftabs" id="ftabs">${tabs.map(([k, l], i) => `<button data-f="${esc(k)}" aria-pressed="${i === 0}">${esc(l)}</button>`).join("")}</div>
          <div id="fbody"></div>
          ${pf ? `${pf.result === "refused" ? `<div class="msg bad">The preflight refused this statement: ${esc(pf.reason)}</div>` : ""}
            <h3 style="margin-top:6px"><span class="tag">preflight</span>Flags</h3>${flagList(pf.flags)}
            <div class="row" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center"><span class="note">Sanity theorems:</span>${["satisfiable", "discriminates"].map((k) => `<span class="chip" style="${pf.sanity?.[k] ? "background:color-mix(in srgb,var(--ok) 16%,var(--paper));color:var(--ok-ink)" : ""}">${k} ${pf.sanity?.[k] ? "✓" : "–"}</span>`).join("")}
            <button class="linkbtn note" data-record="${b.preflight?.hash || st?.preflight?.hash}">the signed preflight record</button></div>`
            : `<div class="msg warn">${st ? (st.waiting ? `Not preflighted yet: ${esc(st.waiting)}.` : "Waiting for the checker's preflight.") : "This statement's package was not uploaded to this backend: only its hash is known."}</div>`}
        </div>
        <div class="card panel"><h3><span class="tag">proofs</span>Submissions</h3>
          ${subs.length ? `<table class="t"><thead><tr><th>#</th><th>payee</th><th class="hide-s">committed</th><th>status</th><th></th></tr></thead><tbody>${subRows}</tbody></table>` : `<p class="note">No submission yet.</p>`}
          <p class="note">The lowest index that passes wins, once every lower index is resolved (rejected, lapsed, or refused by a signed record). A commitment not revealed within ${span(b.reveal_window || C.reveal_window || 0)} lapses.${C.checking === "allow-list" ? " During the devnet beta the checker builds proofs from invited wallets only; a proof from any other wallet is stored and waits, and the indices after it wait with it." : ""}</p>
        </div>
        <div class="card panel"><h3><span class="tag">history</span>Timeline</h3>
          <ul class="tline">${events.map((e) => `<li><time>${e.t ? date(e.t) : "–"}</time><span>${e.html} ${e.sig ? txLink(e.sig) : ""}${e.rec ? `<button class="linkbtn note" data-record="${e.rec}">record</button>` : ""}</span></li>`).join("")}</ul>
        </div>
        <div class="card panel"><h3><span class="tag">locally</span>Run the check yourself</h3>
          <p class="note">The same pipeline the checker runs (build in the environment's sandbox, both kernels, the comparison), without signing, so you know the verdict before you commit.</p>
          <div class="cmd"><pre id="localCmd">${esc(cmd)}</pre><button class="copy" data-copy="localCmd">copy</button></div>
        </div>
      </div>
      <aside class="side">
        <div class="card panel">
          ${vaultCard}
          <div class="clocks">${clocks}</div>
          ${acts.length ? `<div class="acts">${acts.join("")}</div>` : ""}
          ${b.state === "awarded" ? `<div class="msg">The checker signed a verdict for submission #${b.award_index}: awarded to ${acctLink(b.winner)}. During the veto window (${span(b.delay || 0)}) the market's admin can send the award back; after it anyone can release the payout.</div>` : ""}
        </div>
        <div class="card panel"><h3><span class="tag">pinned</span>On chain</h3><div class="facts">
          <div><span>Bounty</span><b>${acctLink(b.address)}</b></div>
          <div><span>${b.canonical ? "Posted by" : "Sponsor"}</span><b>${acctLink(b.sponsor)}${isSponsor ? ' <span class="chip">you</span>' : ""}</b></div>
          ${b.superseded ? `<div><span>Market program</span><b>${acctLink(b.market)} (superseded)</b></div>` : ""}
          <div><span>Program</span><b>${b.program_id ? acctLink(b.program_id) : "none named"}</b></div>
          ${b.program_id ? `<div><span>In the directory</span><b><a href="/p/${esc(b.program_id)}/${esc(C.cluster)}">what is proven about it →</a></b></div>` : ""}
          ${b.program_id ? `<div><span>Verified build</span><b id="osec">${C.cluster === "mainnet-beta" ? "checking…" : "mainnet only"}</b></div>` : ""}
          ${oc ? `<div><span>Program id</span><b><code class="wrap">${oc.programId ? esc(oc.programId) : "none"}</code></b></div>
          <div><span>Build hash</span><b><code class="wrap">${oc.buildHash ? esc(oc.buildHash) : "none"}</code></b></div>
          <div><span>Statement hash</span><b><code class="wrap">${esc(oc.statementHash)}</code></b></div>
          <div><span>Environment hash</span><b><code class="wrap">${esc(oc.envHash)}</code> (${esc(envName(oc.envHash))})</b></div>
          <div><span>Read</span><b>from the bounty's account, by this page, through ${esc(chain.via || "a node")}: not from this site's backend${chain.canonical ? "; the address is the one these four fields derive (canonical)" : ""}${chain.files?.ok ? "; the files shown hash to this statement hash" : ""}</b></div>`
            : `<div><span>Build hash</span><b><code>${shortHash(b.build_hash)}</code></b></div>
          <div><span>Statement</span><b><code>${shortHash(b.statement_hash)}</code></b></div>
          <div><span>Environment</span><b><code>${esc(envName(b.env_hash))}</code></b></div>
          ${b.chain_state && !b.superseded ? `<div><span>Read</span><b>from the backend only: this page could not check the account on chain</b></div>` : ""}`}
          <div><span>Grace / veto window</span><b>${b.grace != null ? `${span(b.grace)} / ${span(b.delay)}` : "–"}</b></div>
          <div><span>Payout</span><b>by the checker's signed verdict</b></div>
          ${b.posted ? `<div><span>Posted</span><b>${date(b.posted.time)} ${txLink(b.posted.sig)}</b></div>` : ""}
        </div></div>
      </aside>
    </div>`;
  const fileBody = (k) => {
    if (k === "kernel") return pf?.kernel_print ? `<pre class="src kernel">${esc(pf.kernel_print)}</pre><p class="note">${signed ? "From the checker's signed preflight record (signature checked by this page)." : "<b>Not checked by this page</b>: as the backend gives it."} Printed by nanoda from the statement's own export: what the kernel checks a proof against. The sources are in the other tabs.</p>` : `<pre class="src">${st ? "The kernel's print arrives with the preflight." : "–"}</pre>`;
    const f = files.find((x) => x.path === k);
    if (k === "program.so") return `<div class="facts"><div><span>program.so</span><b>${(f.size / 1024).toFixed(1)} KiB</b></div><div><span>sha256</span><b><code>${esc(f.sha256)}</code></b></div></div><p class="note">The statement generates <code>Bounty/Built.lean</code> from these bytes (the kit's <code>spec-gen.mjs</code>).</p>`;
    return `<pre class="src">${esc(f?.text ?? "")}</pre>`;
  };
  $("fbody").innerHTML = fileBody("kernel");
  $("ftabs").onclick = (e) => { const t = e.target.closest("button"); if (!t) return; for (const x of $("ftabs").children) x.setAttribute("aria-pressed", String(x === t)); $("fbody").innerHTML = fileBody(t.dataset.f); };
  if (b.program_id && C.cluster === "mainnet-beta") verifiedBuild(b.program_id).then((v) => { if ($("osec")) $("osec").innerHTML = v ? '<span class="good">verified (OtterSec)</span>' : v === false ? "not verified" : "unknown"; });
  $("actSubmit") && ($("actSubmit").onclick = () => openSubmit(b));
  $("actRelease") && ($("actRelease").onclick = (e) => runButton(e.target, () => releaseOrRefund(b, "release")));
  $("actRefund") && ($("actRefund").onclick = (e) => runButton(e.target, () => releaseOrRefund(b, "refund")));
  $("actCancel") && ($("actCancel").onclick = (e) => runButton(e.target, () => releaseOrRefund(b, "cancel")));
  $("fundGo") && ($("fundGo").onclick = (e) => runButton(e.target, () => fundVault(b)));
  for (const x of document.querySelectorAll("[data-receipt]")) x.onclick = (e) => runButton(e.target, () => refundReceipt(b, x.dataset.receipt));
  if ($("fundAmt") && new URLSearchParams(location.search).has("fund")) $("fundAmt").focus();
  for (const x of document.querySelectorAll("[data-reveal]")) x.onclick = () => openSubmit(b, Number(x.dataset.reveal));
}

/** Release, the sponsor's Refund (or the close), or the sponsor's cancel: built from the bounty's account as this page
 * reads it from the chain now, with the pinned market, config and mint (verify.js): nothing of it is the backend's. */
async function releaseOrRefund(b, what) {
  if (!user) return askWallet();
  const me = user.toBase58();
  let built;
  try {
    built = what === "release" ? await V.releaseTx({ read: chainRead, pin: PIN, address: b.address, me })
      : await V.refundTx({ read: chainRead, pin: PIN, address: b.address, me, cancel: what === "cancel" });
  } catch (e) { toast("Not sent", e.message, "bad"); return refreshView(true); }
  // a payout below the rent of an empty account, into an account that holds nothing: the network refuses it unless
  // the account is topped up in the same transaction; the crank does not do that for small payouts, the sender does
  if (built.topUp > 0n && !confirm(`This payout is below the rent of an empty account (${fmt(M.rent(0), "sol", 6)} SOL), and the account it goes to holds nothing: the network refuses it alone.\n\nYour wallet adds ${fmt(built.topUp, "sol", 6)} SOL to it in the same transaction, which then goes through. The crank does not do this for small payouts.\n\nSend the Release with the top-up?`)) return;
  await send(what === "release" ? "Release" : what === "cancel" ? "Cancel" : "Refund", built.ixs);
  await refreshView(true);
}
/** Contribute: the amount into the vault, with a receipt for the connected wallet (made now, or the one it has). */
async function fundVault(b) {
  const amt = parseUnits($("fundAmt").value, b.kind);
  if (!amt) { toast("Enter an amount", "", "bad"); return; }
  if (!user) return askWallet();
  // what a contributor funds must be readable: the statement (Bounty.lean) shown, and every file shown hashing in
  if (cur?.b.address === b.address && !cur.chain?.files?.ok) { toast("Not sent", `The statement's files shown here are not the statement on chain, or Bounty.lean is not shown${cur.chain?.files?.problems?.length ? `: ${cur.chain.files.problems.join("; ")}` : ""}. Nothing is funded that cannot be read.`, "bad"); return; }
  const me = user.toBase58();
  // the wallet's earlier receipt, as the backend lists it: the builder checks it on chain before it is used
  let mine = null;
  try { mine = ((await getJson(`/api/bounties/${b.address}`)).receipt_list || []).find((r) => r.contributor === me) ?? null; } catch {}
  const receipt = mine ? null : Keypair.generate();
  // the instruction is built from the bounty's account as this page reads it from the chain now, with the pinned
  // market: if it is not what the page showed (its statement, its sponsor, its terms, canonical or not), nothing is sent
  let built;
  try {
    built = await V.fundTx({ read: chainRead, pin: PIN, address: b.address, claim: claimOf(b, !!b.canonical), contributor: me,
      receipt: receipt?.publicKey.toBase58() ?? null, existing: mine?.address ?? null, amount: amt });
  } catch (e) { toast("Not sent", e.message, "bad"); return refreshView(true); }
  await send("Fund", built.ixs, receipt ? [receipt] : []);
  $("fundAmt").value = "";
  await sleep(1500);
  await refreshView(true);
}
/** RefundContribution of one receipt (anyone may send it; it pays the receipt's contributor). */
async function refundReceipt(b, address) {
  if (!user) return askWallet();
  let built;
  try { built = await V.receiptTx({ read: chainRead, pin: PIN, address: b.address, receipt: address, me: user.toBase58() }); } catch (e) { toast("Not sent", e.message, "bad"); return refreshView(true); }
  await send(built.paid ? "Close receipt" : "Refund", built.ixs);
  await sleep(1500);
  await refreshView(true);
}

// ------------------------------------------------------------------ submit: commit, then reveal

const sub = { b: null, index: null, file: null, step: 0 };
function subStep(n) { sub.step = n; [...$("subSteps").children].forEach((li, i) => { li.className = i < n ? "done" : i === n ? "now" : ""; }); }
function openSubmit(b, index = null) {
  Object.assign(sub, { b, index, file: null });
  $("subTitle").textContent = index == null ? "Submit a proof" : `Upload the archive of #${index}`;
  $("arcInfo").innerHTML = ""; $("subInfo").innerHTML = ""; $("arcFile").value = "";
  $("payeeField").hidden = index != null;
  $("payee").value = user ? user.toBase58() : ""; // ($LEAN: the wallet whose $LEAN accounts the payout may go to)
  if (user && invited === false) $("subInfo").innerHTML = `<div class="msg warn">This wallet is not invited to the devnet beta's checker: your proof will be committed and stored, then it waits (${esc(WAITING())}).</div>`;
  subStep(0);
  renderSubmit();
  $("submitDialog").showModal();
}
function renderSubmit() {
  const go = $("subGo");
  if (!sub.file) { go.disabled = true; go.textContent = "Choose an archive"; return; }
  if (!user) { go.disabled = false; go.textContent = "Connect a wallet"; return; }
  go.disabled = false;
  go.textContent = sub.index == null ? "Commit on chain, then upload" : "Upload";
}
dropZone($("arcDrop"), $("arcFile"), async (file) => {
  try {
    const f = await readFile(file, LIMITS.archive);
    const files = checkArchive(f.entries);
    sub.file = f;
    $("arcInfo").innerHTML = `<div class="msg ok">${files.length} file${files.length > 1 ? "s" : ""}, ${(f.bytes.length / 1024).toFixed(1)} KiB · sha256 <code>${shortHash(f.sha256)}</code></div>
      <div class="filelist">${files.map((x) => `<div><span>${esc(x.path)}</span><span>${x.size} B</span></div>`).join("")}</div>`;
    subStep(1);
  } catch (e) { sub.file = null; $("arcInfo").innerHTML = `<div class="msg bad">${esc(e.message)}</div>`; }
  renderSubmit();
});
$("subGo").onclick = () => runButton($("subGo"), async () => {
  if (!user) return askWallet();
  const b = sub.b, f = sub.file;
  let index = sub.index;
  if (index == null) {
    const payee = $("payee").value.trim();
    if (!M.isKey(payee)) return toast("The payee is not an address", "", "bad");
    // built from the bounty as this page reads it from the chain now (verify.js): the pinned market, and a payee the
    // program will take (a $LEAN bounty's is a wallet, read from the chain: not a token account, not a program's)
    let built;
    try { built = await V.submitTx({ read: chainRead, pin: PIN, address: b.address, claim: claimOf(b), prover: user.toBase58(), payee, archiveSha256: f.sha256 }); } catch (e) { return toast("Not committed", e.message, "bad"); }
    subStep(2);
    const sig = await send("Commit", built.ixs);
    // the index: what the program logged (sol_log_64), read back from the transaction
    for (let i = 0; i < 10 && index == null; i++) {
      const tx = await rawRpc("getTransaction", [sig, { encoding: "json", commitment: "confirmed", maxSupportedTransactionVersion: 1 }]).catch(() => null);
      index = tx ? M.submitIndices(tx.meta?.logMessages)[0] ?? null : null;
      if (index == null) await sleep(1500);
    }
    if (index == null) return void ($("subInfo").innerHTML = `<div class="msg bad">Committed (${txLink(sig)}), but the index could not be read yet. Open the bounty again and use “Upload archive”.</div>`);
    const pend = JSON.parse(store.get("lpm.pending", "[]")).filter((p) => p.t > now() - 86400);
    pend.push({ bounty: b.address, index, sha256: f.sha256, t: now() });
    store.set("lpm.pending", JSON.stringify(pend));
    sub.index = index;
  } else {
    const s = (b.submission_list || []).find((x) => x.index === index);
    if (s && (M.hex(M.commitment(b.address, s.payee, f.sha256))) !== s.commitment) return void ($("subInfo").innerHTML = `<div class="msg bad">This is not the archive committed as #${index} (or it was committed with another payee).</div>`);
  }
  subStep(3);
  $("subInfo").innerHTML = `<div class="msg"><span class="spin"></span>Uploading #${index}…</div>`;
  for (let i = 0; ; i++) {
    try {
      const r = await postGzip(`/api/submissions/${b.address}/${index}/archive`, f.bytes);
      subStep(4);
      $("subInfo").innerHTML = r.waiting ? `<div class="msg warn">Revealed as #${index} at ${date(r.receipt.uploaded)} and stored: ${esc(r.waiting)}.</div>`
        : `<div class="msg ok">Revealed as #${index} at ${date(r.receipt.uploaded)}. The checker builds it next; its verdict appears on the bounty page.</div>`;
      $("subGo").hidden = true;
      setTimeout(() => { $("subGo").hidden = false; }, 4000);
      break;
    } catch (e) {
      if (i >= 4 || !/index yet|busy|try again/i.test(e.message)) { $("subInfo").innerHTML = `<div class="msg bad">Upload failed: ${esc(e.message)}. Committed as #${index}: upload again before the reveal window closes.</div>`; sub.index = index; renderSubmit(); throw e; }
      await sleep(2500);
    }
  }
  await refreshView(true);
});

// ------------------------------------------------------------------ post

const post = { file: null, pkg: null, statement: null, pf: null, waiting: null, signed: false, token: "sol", polling: 0, canonical: null, exists: null };
/** Is the bounty posted as its statement's canonical vault? The poster's choice, else yes for a standard-slot statement. */
const postCanonical = () => post.canonical ?? !!post.pf?.standard;
/** The canonical vault's address for the chosen package and token, and whether an account is there already. */
function canonicalOfPost() {
  const env = C.environments.find((e) => e.name === post.pkg?.meta.env);
  if (!post.pkg || !env?.env_hash || !PIN.market) return null;
  return M.canonicalBounty({ market: PIN.market, config: PIN.config, kind: post.token === "lean" ? M.LEAN : M.SOL, programId: post.pkg.meta.program, buildHash: post.pkg.buildHash, statementHash: post.pkg.statementHash, envHash: env.env_hash });
}
async function lookCanonical() {
  const c = canonicalOfPost();
  if (!c || post.exists?.address === c.address) return;
  post.exists = { address: c.address, there: null };
  try { const i = await connection.getAccountInfo(new PublicKey(c.address)); if (post.exists?.address === c.address) { post.exists.there = !!i && i.owner.toBase58() === PIN.market && !i.data.every((x) => x === 0); renderPost(); } } catch {}
}
function postStep(n) { [...$("postSteps").children].forEach((li, i) => { li.className = i < n ? "done" : i === n ? "now" : ""; }); }
dropZone($("pkgDrop"), $("pkgFile"), async (file) => {
  Object.assign(post, { file: null, pkg: null, statement: null, pf: null, waiting: null, signed: false });
  $("pfInfo").innerHTML = ""; $("terms").hidden = true;
  try {
    const f = await readFile(file, LIMITS.package);
    const pkg = await checkPackage(f.entries);
    if (pkg.meta.cluster !== C.cluster) throw new Error(`bounty.json names ${pkg.meta.cluster}; this market runs on ${C.cluster}`);
    if (!C.environments.some((e) => e.name === pkg.meta.env)) throw new Error(`bounty.json: unknown environment "${pkg.meta.env}"`);
    Object.assign(post, { file: f, pkg });
    $("pkgInfo").innerHTML = `<div class="msg ok">${pkg.files.length} files · statement <code>${shortHash(pkg.statementHash)}</code> · ${pkg.buildHash ? "pins <b>program.so</b>: a bytecode statement" : "no program.so: a model-level statement"}</div>
      <div class="filelist">${pkg.files.map((x) => `<div><span>${esc(x.path)}</span><span>${x.data.length} B</span></div>`).join("")}</div>`;
    postStep(1);
    await uploadPackage();
  } catch (e) { $("pkgInfo").innerHTML = `<div class="msg bad">${esc(e.message)}</div>`; }
  renderPost();
});
/** Uploads the chosen package, signed by the connected wallet when it can sign a message (that signature is what
 * ties the package to a wallet for the checker's allow-list), then follows its preflight. */
async function uploadPackage() {
  const f = post.file;
  $("pfInfo").innerHTML = `<div class="msg"><span class="spin"></span>${user && wallet?.features["solana:signMessage"] ? "Sign the upload in your wallet (a message, not a transaction)…" : "Uploading the package…"}</div>`;
  const headers = await uploadSignature(post.pkg.statementHash);
  const r = await postGzip("/api/statements", f.bytes, headers || {});
  post.statement = r.statement_hash; post.signed = !!headers; post.waiting = r.waiting || null;
  pollPreflight(++post.polling);
}
async function pollPreflight(n) {
  while (n === post.polling && post.statement) {
    try {
      const s = await getJson(`/api/statements/${post.statement}`);
      if (s.preflight) { post.pf = { ...JSON.parse(s.preflight.record), hash: s.preflight.hash, subject: s.subject }; post.waiting = null; break; }
      post.waiting = s.waiting || null;
      if (s.waiting) {
        $("pfInfo").innerHTML = `<div class="msg warn"><b>Stored, not preflighted:</b> ${esc(s.waiting)}. ${post.signed ? "Your wallet signed this upload, and it is not on the checker's list yet." : "The checker preflights a package only when an invited wallet has signed its upload."}
          You can still post the bounty: its statement will show as waiting, and proofs for it wait too.${!post.signed && user && wallet?.features["solana:signMessage"] ? ' <button class="smallbtn" id="pkgSign" type="button">Sign the upload</button>' : ""}</div>`;
        if ($("pkgSign")) $("pkgSign").onclick = () => uploadPackage().catch((e) => { $("pfInfo").innerHTML = `<div class="msg bad">${esc(e.message)}</div>`; });
        $("terms").hidden = false;
        renderPost();
      } else $("pfInfo").innerHTML = `<div class="msg"><span class="spin"></span>Waiting for the checker's preflight (${esc(s.job_state || "queued")}). It builds the statement, has both kernels check it, and probes it for 120 s each way: usually a few minutes.</div>`;
    } catch (e) { $("pfInfo").innerHTML = `<div class="msg bad">${esc(e.message)}</div>`; }
    await sleep(post.waiting ? 15000 : 4000);
  }
  renderPost();
}
function postBlock() {
  const pf = post.pf;
  if (!pf) return post.waiting ? null : "the preflight"; // a waiting statement can be posted without a preflight
  if (pf.result === "refused") return "refused";
  if (pf.subject === "bytecode" && pf.chain_match === "differs") return "chain";
  return null;
}
function renderPost() {
  const pf = post.pf, go = $("postGo");
  if (pf) {
    postStep(2);
    $("pfInfo").innerHTML = `<div class="msg ${pf.result === "refused" ? "bad" : "ok"}">${pf.result === "refused" ? `Refused: ${esc(pf.reason)}` : "Both kernels accept the statement."} ${kindChip(pf.subject)}</div>
      ${pf.kernel_print ? `<pre class="src kernel" style="max-height:200px">${esc(pf.kernel_print)}</pre>` : ""}${flagList(pf.flags)}
      ${pf.subject === "bytecode" && pf.chain_match === "differs" ? `<div class="msg bad">The program on chain is not the pinned build: a bytecode bounty needs a match to post.</div>` : ""}`;
    $("terms").hidden = !!postBlock();
  }
  if (!post.pkg) { go.disabled = true; go.textContent = "Choose a package"; return; }
  if (postBlock()) { go.disabled = true; go.textContent = postBlock() === "the preflight" ? "Waiting for the preflight" : "This statement cannot be posted"; return; }
  postStep(3);
  const amt = parseUnits($("tAmount").value, post.token), exp = Math.floor(new Date($("tExpiry").value).getTime() / 1000);
  const rent = M.BOUNTY_RENT + (post.token === "lean" ? 2_074_080 : 0), canon = postCanonical(), c = canon ? canonicalOfPost() : null;
  for (const x of $("tVault").children) x.setAttribute("aria-pressed", String((x.dataset.v === "canonical") === canon));
  $("tExpiryField").hidden = canon;
  if (canon) lookCanonical();
  const there = canon && post.exists?.address === c?.address ? post.exists.there : null;
  $("tFacts").innerHTML = `${canon ? `<div><span>Canonical vault</span><b>${c ? `<code title="${esc(c.address)}">${short(c.address)}</code>` : "–"}${there ? ` · <a href="/bounties/${esc(c.address)}?fund">already open: fund it →</a>` : ""}</b></div>
      <div><span>Expiry</span><b>${span(C.term || 0)} after posting (the market's term; not yours to choose)</b></div>` : ""}
    <div><span>Rent (bounty${post.token === "lean" ? " and vault" : ""})</span><b>${fmt(rent, "sol", 6)} SOL, returned to you when the bounty is closed</b></div>
    <div><span>Grace after expiry</span><b>${span(C.grace || 0)}</b></div><div><span>Veto window</span><b>${span(C.delay || 0)}</b></div>
    ${amt != null && BigInt(C.listing_min?.[post.token] || 0) > amt ? `<div><span class="warn">Below the listing minimum</span><b>${amount(C.listing_min[post.token], post.token)}</b></div>` : ""}`;
  $("tVaultNote").innerHTML = (canon ? `The one vault of this statement: its address follows from the statement, so everyone funding this statement funds the same vault. Whoever posts it has no say over its terms and can cancel only while nobody else has funded it or submitted.`
    : `A bounty account of your own, with the expiry you choose. Others can still fund it; the statement's canonical vault, if someone opens it, is a different one.`)
    + ` Anyone can add to an open bounty. Nothing can be withdrawn before it ends; a payout is decided by the checker's signed verdict and can be sent back by the market's admin during the veto window (${span(C.delay || 0)}).${realFunds() ? " <b>Real funds.</b>" : ""}`;
  const bad = !marketOn(C.cluster) ? `The market is not deployed on ${clusterName(C.cluster)}` : !user ? "Connect a wallet" : there ? "This statement's vault is already open" : !amt ? "Enter your stake" : canon ? null : !(exp > now() + 60) ? "Choose an expiry in the future" : exp > now() + M.TWO_YEARS ? "At most two years ahead" : null;
  go.disabled = !!bad && (!!user || !marketOn(C.cluster)); go.textContent = bad || `${canon ? "Open the vault" : "Post"} with ${amount(amt, post.token)}`;
  if (!user && marketOn(C.cluster)) go.disabled = false;
}
$("tToken").onclick = (e) => { const b = e.target.closest("button"); if (!b) return; post.token = b.dataset.v; for (const x of $("tToken").children) x.setAttribute("aria-pressed", String(x === b)); renderPost(); };
$("tAmount").oninput = renderPost; $("tExpiry").oninput = renderPost;
$("tVault").onclick = (e) => { const b = e.target.closest("button"); if (!b) return; post.canonical = b.dataset.v === "canonical"; renderPost(); };
$("postGo").onclick = () => runButton($("postGo"), async () => {
  if (!user) return askWallet();
  const amt = parseUnits($("tAmount").value, post.token), expiry = Math.floor(new Date($("tExpiry").value).getTime() / 1000);
  const env = C.environments.find((e) => e.name === post.pkg.meta.env);
  if (!env?.env_hash) { toast("The environment's digest is not published yet", "", "bad"); return; }
  const lean = post.token === "lean", me = user.toBase58(), canon = postCanonical();
  // built against the pinned market, config and mint, from this page's own read of the chain (verify.js): the
  // statement is the package chosen here, hashed in this browser; the canonical address is derived here
  const bounty = canon ? null : Keypair.generate();
  let built;
  try {
    built = await V.postTx({ read: chainRead, pin: PIN, sponsor: me, kind: lean ? M.LEAN : M.SOL, canonical: canon, bounty: bounty?.publicKey.toBase58() ?? null, expiry, stake: amt,
      statement: { programId: post.pkg.meta.program, buildHash: post.pkg.buildHash, statementHash: post.pkg.statementHash, envHash: env.env_hash } });
  } catch (e) {
    toast("Not sent", e.message, "bad");
    if (canon && /open already/.test(e.message)) go(`/bounties/${canonicalOfPost().address}?fund`);
    return;
  }
  const address = built.bounty;
  await send(canon ? "Open the vault" : "Post", built.ixs, bounty ? [bounty] : []);
  go(`/bounties/${address}`);
});

// ------------------------------------------------------------------ mine, checker, treasury

async function renderMine() {
  if (!user) { $("mine").innerHTML = `<div class="empty-state">Connect a wallet to see your bounties and proofs. <button class="smallbtn" id="mineConnect">Connect</button></div>`; $("mineConnect").onclick = askWallet; return; }
  const list = (await getJson(`/api/bounties?wallet=${user.toBase58()}`)).bounties;
  for (const b of list) b.canonical = false; // (said only on the bounty's own page, after the page's check)
  const posted = list.filter((b) => b.mine.sponsor), claims = list.flatMap((b) => b.mine.claims.map((s) => ({ b, s })));
  const funded = list.flatMap((b) => (b.mine.receipts || []).map((r) => ({ b, r })));
  const fundedHtml = `<div class="sec" style="margin-top:0"><h2>Vaults you funded</h2><div class="card panel">${funded.length ? `<table class="t"><thead><tr><th>bounty</th><th>you put in</th><th>state</th><th></th></tr></thead><tbody>${funded.map(({ b, r }) => {
    const can = b.chain_state === "refunding" || b.chain_state === "paid" || (b.chain_state === "open" && b.refund_at != null && now() >= b.refund_at);
    return `<tr><td><a href="/bounties/${b.address}">${esc(titleOf(b))}</a></td><td class="num">${amount(r.amount, b.kind)}</td><td>${pill(b.chain_state || b.state)}</td>
      <td>${can ? `<a class="smallbtn" style="text-decoration:none" href="/bounties/${b.address}">${b.chain_state === "paid" ? "Close receipt" : "Take back"}</a>` : b.refund_at ? `<small class="note">refundable ${clock(b.refund_at)} if unawarded</small>` : ""}</td></tr>`; }).join("")}</tbody></table>`
    : `<p class="note">No open receipt for this wallet. When you fund a vault, what you put in is listed here until it is paid out or refunded.</p>`}</div></div>`;
  $("mine").innerHTML = `${marketNote()}${fundedHtml}<div class="sec"><h2>Bounties you posted</h2><div class="blist">${posted.length ? headRow + posted.map(rowHtml).join("") : `<div class="empty-state">None yet. <a href="/bounties/post" style="color:var(--accent)">Post one</a>.</div>`}</div></div>
    <div class="sec"><h2>Your proofs</h2><div class="card panel">${claims.length ? `<table class="t"><thead><tr><th>bounty</th><th>#</th><th class="hide-s">committed</th><th>status</th><th></th></tr></thead><tbody>${claims.map(({ b, s }) => `<tr>
      <td><a href="/bounties/${b.address}">${esc(titleOf(b))}</a></td><td class="num">#${s.index}</td><td class="hide-s">${rel(s.time)}</td><td>${pill(s.status)}${s.status === "committed" ? `<br><small class="note">reveal ${clock(s.reveal_by)}</small>` : ""}</td>
      <td>${s.status === "committed" && s.reveal_by > now() ? `<a class="smallbtn" style="text-decoration:none" href="/bounties/${b.address}">Upload</a>` : s.status === "awarded" || s.status === "paid" ? amount(b.reward, b.kind) : ""}</td></tr>`).join("")}</tbody></table>` : `<p class="note">You have not committed a proof from this wallet.</p>`}</div></div>`;
}

async function renderChecker() {
  const e0 = C.environments || [];
  $("ckFacts").innerHTML = `<div><span>Checker key</span><b>${acctLink(C.checker)}</b></div><div><span>Code</span><b><code>${esc(C.checker_commit || "–")}</code></b></div>
    ${C.checking === "allow-list" ? `<div><span>Checking</span><b>by invitation<br><small class="note">Devnet beta: uploads from other wallets are stored and wait${user ? `; this wallet is ${invited ? "invited" : invited === false ? "not invited" : "…"}` : ""}.</small></b></div>` : ""}
    <div><span>Reveal window</span><b>${span(C.reveal_window || 0)}</b></div><div><span>Grace / veto</span><b>${C.grace != null ? `${span(C.grace)} / ${span(C.delay)}` : "–"}</b></div>
    <div><span>Records</span><b>${C.records ?? "–"}</b></div>${e0.map((e) => `<div><span>Environment</span><b><code>${esc(e.name)}</code><br><small class="note"><code>${shortHash(e.env_hash)}</code></small></b></div>`).join("")}`;
  $("watchCmd").textContent = `node scripts/watch.mjs --rpc <your RPC URL> --api ${API || location.origin} --market ${C.market_program} --config ${C.config}${cfg.watchFrom ? ` --from ${cfg.watchFrom}` : ""} --once`;
  const [recs, list] = await Promise.all([getJson("/api/verdicts?limit=200"), loadBounties()]);
  const title = (a) => { const b = list.find((x) => x.address === a); return b ? titleOf(b) : short(a); };
  const stTitle = (h) => list.find((x) => x.statement_hash === h)?.statement?.title || `statement ${shortHash(h)}`;
  $("ckLog").innerHTML = recs.records.length ? `<table class="t"><thead><tr><th>when</th><th>kind</th><th>about</th><th>result</th><th></th></tr></thead><tbody>${recs.records.slice().reverse().map((r) => {
    const p = JSON.parse(r.record);
    return `<tr><td class="num">${date(p.finished || r.at)}</td><td><span class="chip">${esc(r.kind)}</span></td>
      <td>${r.kind === "check" ? `<a href="/bounties/${esc(r.bounty)}">${esc(title(r.bounty))}</a> #${r.index}` : esc(stTitle(r.statement_hash))}</td>
      <td>${r.kind === "preflight" ? (p.result === "ok" ? '<span class="pill accepted">ok</span>' : pill("refused")) : pill(r.result)}</td>
      <td><button class="linkbtn" data-record="${r.hash}"><code>${r.hash.slice(0, 10)}</code></button>${r.log_sha256 ? ` · <a href="${API}/api/logs/${r.log_sha256}" target="_blank" rel="noopener">log</a>` : ""}</td></tr>`; }).join("")}</tbody></table>` : `<p class="note">No records yet.</p>`;
}

async function renderTreasury() {
  const t = await getJson("/api/treasury");
  $("trFees").textContent = t.fees != null ? `${fmt(t.fees, "sol")} SOL` : "–";
  $("trLean").textContent = t.treasury ? fmt(t.treasury.lean, "lean", 0) : "–";
  $("trBuys").textContent = t.buybacks.length;
  $("trList").innerHTML = `<h3><span class="tag">buybacks</span>Fee SOL into $LEAN</h3>${t.buybacks.length ? `<table class="t"><thead><tr><th>when</th><th>SOL in</th><th class="hide-s">min out</th><th>$LEAN received</th><th></th></tr></thead><tbody>${t.buybacks.slice().reverse().map((x) =>
    `<tr><td>${date(x.time)}</td><td class="num">${fmt(x.amount, "sol", 6)}</td><td class="num hide-s">${fmt(x.min_out, "lean", 0)}</td><td class="num">${fmt(x.received, "lean", 0)}</td><td>${txLink(x.sig)}</td></tr>`).join("")}</tbody></table>` : `<p class="note">No buyback yet.</p>`}
    ${t.treasury ? `<div class="facts"><div><span>Max per buyback</span><b>${fmt(t.treasury.maxIn, "sol", 6)} SOL</b></div><div><span>Interval</span><b>${span(t.treasury.interval)}</b></div><div><span>Pool</span><b>${acctLink(t.treasury.pool)}</b></div><div><span>Treasury authority</span><b>${acctLink(t.treasury.admin)}</b></div></div>` : ""}`;
  $("trBounties").innerHTML = t.bounties.length ? headRow + t.bounties.map(rowHtml).join("") : `<div class="empty-state">No treasury bounty yet.</div>`;
}

// ------------------------------------------------------------------ the directory of programs (DESIGN.md §9)

let dir = { programs: [], standard: null, loaded: 0 };
const dfilters = { q: "", cluster: "" };
const TIER = { pure: "Pure", frozen_partly: "Frozen, partly proven", proven_upgradeable: "Proven, upgradeable", listed: "Listed, unproven" };
const clusterName = (c) => (c === "mainnet-beta" ? "mainnet" : c);
const explorerOn = (cluster, kind, id) => `https://solscan.io/${kind}/${id}${cluster === "devnet" ? "?cluster=devnet" : ""}`;
const acctOn = (cluster, a, text = null) => (a ? `<a href="${explorerOn(cluster, "account", a)}" target="_blank" rel="noopener"><code>${esc(text || short(a))}</code></a>` : "–");
const progHref = (p) => `/p/${p.address}${p.cluster === "devnet" ? "/devnet" : ""}`;
// The address is a program's identity. A name is whatever its lister typed: shown in quotes, marked self-described.
const mid = (a) => (a ? `${a.slice(0, 6)}…${a.slice(-6)}` : "–");
const selfName = (p) => (p.name ? `<span class="selfd">“${esc(p.name)}” <i>self-described</i></span>` : `<span class="selfd"><i>no name given</i></span>`);
const WARN = { names_upgradeable_program: "names upgradeable code", names_program_of_unknown_state: "names code of unknown state", slots_with_different_adapters: "slots use different adapters" };
const clusterChips = (c) => (c === "devnet" ? '<span class="chip" title="Devnet: test tokens only">devnet beta</span>' : `<span class="chip">${clusterName(c)}</span>`);
/** The frozen fact as [class, word, sentence]. */
function frozenFact(f) {
  if (!f) return ["none", "Not read yet", "The program's accounts have not been read yet."];
  if (f.frozen === "frozen") return ["good", "Frozen", f.loader === "upgradeable" ? "The program has no upgrade authority: no key can replace its code." : `No key can replace its code: ${f.note || "this loader has no upgrade instruction"}.`];
  if (f.frozen === "upgradeable") return ["warn", "Upgradeable", "Its upgrade authority can replace the code at any time. What is proven holds for the code that is there now."];
  if (f.frozen === "closed") return ["bad", "Closed", "The program's code was closed: it cannot run."];
  return ["none", "Unknown", f.note ? `Not decided here: ${f.note}.` : "This page could not decide whether the code can be changed."];
}
/** The build-match fact as [class, word, sentence]. */
function buildFact(p) {
  if (!p.records_here) return ["none", "No build to compare", `Proofs are checked on ${clusterName(C.cluster)} for now, so no build is pinned for a ${clusterName(p.cluster)} program yet.`];
  if (p.build_match === "match") return ["good", "Build match", "The bytes on chain are the build the statements pin, followed only by zeros."];
  if (p.build_match === "stale") return ["bad", "Stale", "The code on chain is not the build the proofs were checked against: it was upgraded since, or never was that build. Those proofs do not count."];
  if (p.build_match === "differs") return ["bad", "Differs", "Statements pin a build for this program, and the code on chain is not it."];
  return ["none", "No build pinned", "No statement pins a build for this program yet."];
}
const slotStrip = (p) => `<span class="slots">${Object.entries(p.slots || {}).map(([n, v]) => `<span class="slot ${v ? esc(v.level) : ""}" title="${esc(n)}: ${esc(dir.standard?.slots?.[n]?.title || "")}${v ? ` · proven (${v.level === "bytecode" ? "of the bytecode" : v.level === "source" ? "of the Lean source, not of the deployed bytes" : "model-level"})` : " · not proven"}">${esc(n)}</span>`).join("")}</span>`;
/** Is this row the reference farm's program (the one whose app is a page of this site)? A label, not evidence. */
const isRefFarm = (p) => !!p.address && cfg.farms?.[p.cluster]?.program === p.address; // (config.js's pin, not the backend's word)
/** …or an earlier program of the reference farm, which the one in force superseded? */
const isOldFarm = (p) => !!p.address && (cfg.farms?.[p.cluster]?.superseded || []).includes(p.address);
/** Is this row one of the pinned launch programs (config.js `launches`)? → its venue's name, or null. A label, not evidence. */
const launchVenue = (p) => { const k = Object.entries(cfg.launches?.[p.cluster] || {}).find(([, v]) => v?.program === p.address); return k ? { amm: "Lean AMM", cpmm: "Raydium CPMM", damm: "Meteora DAMM v2" }[k[0]] : null; };
const escrowText = (p) => [BigInt(p.escrow?.sol || 0) ? `${fmt(p.escrow.sol, "sol", 2)} SOL` : "", BigInt(p.escrow?.lean || 0) ? `${fmt(p.escrow.lean, "lean", 0)} $LEAN` : ""].filter(Boolean).join(" · ");

async function loadDir(force = false) {
  if (!force && Date.now() - dir.loaded < 8000) return dir;
  const j = await getJson("/api/programs");
  dir = { ...j, loaded: Date.now() };
  return dir;
}
function dirRow(p) {
  const [fc, fw] = frozenFact(p.facts), [bc, bw] = buildFact(p), n = p.counts?.slots ?? 0, custom = (p.counts?.bytecode ?? 0) + (p.counts?.source ?? 0) + (p.counts?.model ?? 0) - n;
  return `<a class="drow" href="${progHref(p)}">
    <div class="title"><b class="mono">${mid(p.address)}</b><div class="meta">${selfName(p)}${clusterChips(p.cluster)}${isRefFarm(p) ? '<span class="chip" title="The Lean Proofs reference farm: under review">reference farm · under review</span>' : ""}${isOldFarm(p) ? '<span class="chip" title="An earlier program of the Lean Proofs reference farm: frozen, superseded by a newer one">reference farm · superseded program</span>' : ""}${launchVenue(p) ? `<span class="chip" title="The Lean Proofs fair-presale launch program, its ${esc(launchVenue(p))} build">launch program · ${esc(launchVenue(p))}</span>` : ""}</div></div>
    <div><span class="k">tier</span><span class="tier ${esc(p.tier)}">${TIER[p.tier] || esc(p.tier)}</span></div>
    <div><span class="k">code</span><span class="fact ${fc}">${fw}</span>${(p.warnings || []).map((w) => `<small class="bad">${esc(WARN[w] || w)}</small>`).join("")}</div>
    <div><span class="k">build</span><span class="fact ${bc}">${bw}</span></div>
    <div><span class="k">proven</span>${slotStrip(p)}${custom > 0 ? `<small>+ ${custom} custom</small>` : ""}${p.counts?.stale ? `<small class="bad">${p.counts.stale} stale</small>` : ""}</div>
    <div><span class="k">open bounties</span><span class="num">${p.open_bounties || 0}</span>${escrowText(p) ? `<small class="num">${escrowText(p)}</small>` : ""}</div></a>`;
}
const dirHead = `<div class="drow headrow" aria-hidden="true"><span>program</span><span>tier</span><span>code</span><span>build</span><span>proven</span><span>open bounties</span></div>`;
function renderDir() {
  const all = dir.programs, q = dfilters.q.trim().toLowerCase();
  $("dsListed").textContent = dir.loaded ? all.length : "–";
  $("dsFrozen").textContent = dir.loaded ? all.filter((p) => p.facts?.frozen === "frozen").length : "–";
  $("dsProven").textContent = dir.loaded ? all.filter((p) => p.tier !== "listed").length : "–";
  const list = all.filter((p) => (!dfilters.cluster || p.cluster === dfilters.cluster) && (!q || [p.name, p.address, p.description].some((x) => String(x || "").toLowerCase().includes(q))));
  const proven = list.filter((p) => p.tier !== "listed"), rest = list.filter((p) => p.tier === "listed");
  $("dlist").innerHTML = proven.length ? dirHead + proven.map(dirRow).join("")
    : `<div class="empty-state">${!dir.loaded ? "Loading the directory…" : list.length ? "No listed program has a proof that applies to its code on chain yet. The listed ones are below; each shows the bounties open for it." : all.length ? "No program matches." : "No program is listed yet."}</div>`;
  $("dmore").hidden = !rest.length;
  $("dmoreN").textContent = rest.length ? `${rest.length} program${rest.length === 1 ? "" : "s"}: nothing proven that applies to the code on chain` : "";
  $("dlistUnproven").innerHTML = rest.map(dirRow).join("");
  if (!proven.length && rest.length) $("dmore").open = true;
  const s = dir.standard;
  if (s) {
    $("stdTitle").textContent = s.title;
    $("stdSlots").innerHTML = Object.entries(s.slots).map(([n, v]) => `<div><dt><span class="slot">${esc(n)}</span>${esc(v.title)}</dt><dd>${esc(v.text)}</dd></div>`).join("");
    $("stdPinned").textContent = s.pinned ? "" : "The standard's Lean files are not pinned in the checker yet, so no statement can fill a slot today.";
    $("stdPinned").hidden = !!s.pinned;
  }
}
$("dq").oninput = () => { dfilters.q = $("dq").value; renderDir(); };
$("dCluster").onclick = (e) => { const b = e.target.closest("button"); if (!b) return; dfilters.cluster = b.dataset.v; for (const x of $("dCluster").children) x.setAttribute("aria-pressed", String(x === b)); renderDir(); };
$("lpGo").onclick = (e) => runButton(e.target, async () => {
  const body = { address: $("lpAddr").value.trim(), cluster: $("lpCluster").value, name: $("lpName").value || null, url: $("lpUrl").value.trim() || null, description: $("lpDesc").value || null };
  const say = (cls, text) => { $("lpMsg").innerHTML = `<div class="msg ${cls}">${esc(text)}</div>`; };
  if (!M.isKey(body.address)) return say("bad", "That is not a program address (base58, 32 bytes).");
  say("", `Reading the program on ${clusterName(body.cluster)}…`);
  const r = await fetch(API + "/api/programs", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(60000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) return say("bad", j.error || `the backend answered ${r.status}`);
  say("ok", j.already ? "It is already listed." : "Listed.");
  dir.loaded = 0;
  go(progHref(j.program));
});

// ---- one program ----

let curProg = null; // { key, data } | { key, missing }
const progKey = (arg) => arg;
async function loadProgram(arg) {
  const [address, cluster] = arg.split("/");
  try { curProg = { key: arg, data: await getJson(`/api/programs/${address}${cluster ? `?cluster=${cluster}` : ""}`) }; }
  catch (e) { if (/not listed/.test(e.message)) curProg = { key: arg, missing: true, address, cluster }; else throw e; }
  if (curProg.data?.standard) dir.standard = curProg.data.standard;
  return curProg;
}
const readAt = (f) => (f ? `Read ${rel(f.read_at)}${f.read_slot ? `, at slot ${Number(f.read_slot).toLocaleString("en-US")}` : ""} · ${date(f.read_at)}` : "Not read yet");
function renderProgram() {
  if (!curProg) { $("program").innerHTML = `<div class="empty-state">Loading…</div>`; return; }
  const back = `<a class="back" href="/">← The directory</a>`;
  if (curProg.missing) {
    const ok = M.isKey(curProg.address);
    $("program").innerHTML = `${back}<div class="bhead"><h1>Not listed</h1></div><div class="card panel" style="max-width:720px">
      <p class="note">${ok ? `<code>${esc(curProg.address)}</code> is not in the directory${curProg.cluster ? ` on ${esc(clusterName(curProg.cluster))}` : ""}. Anyone can list it: the address is read from the chain and must be an executable program.` : "That is not a program address."}</p>
      ${ok ? `<a class="go" style="display:grid;place-items:center;text-decoration:none" href="/#list" id="listThis">List this program</a>` : ""}</div>`;
    if (ok) $("listThis").onclick = () => { $("lpAddr").value = curProg.address; if (curProg.cluster) $("lpCluster").value = curProg.cluster; };
    return;
  }
  const { program: p, also, standard } = curProg.data, f = p.facts, c = p.cluster;
  const [fc, fw, ft] = frozenFact(f), [bc, bw, bt] = buildFact(p);
  const counted = p.properties.filter((x) => x.counts).length;
  const current = p.properties.filter((x) => !x.superseded), old = p.properties.filter((x) => x.superseded);
  const slotNames = Object.keys(standard?.slots || {});
  const slotsOpen = slotNames.filter((n) => !p.slots[n]);
  const propRow = (x) => {
    const st = dir.standard?.slots?.[x.slot];
    const bad = x.flags.filter((fl) => /^(TRIVIAL|REFUTED)/.test(fl));
    return `<div class="prop"><span class="slot ${x.counts ? esc(x.subject) : ""}">${x.slot ? esc(x.slot) : "+"}</span>
      <div><b>${esc(x.title)}</b>${x.slot ? `<p>${esc(st?.text || "")}</p>` : x.superseded ? `<p>A statement of an earlier version of the standard, which the one in force replaced. It is shown for the record: it fills no slot and cannot count towards the top tier.</p>` : `<p>A custom property, in its sponsor's words. Read the statement for what it says.</p>`}
        ${(x.files || []).some((fl) => fl.path === "Bounty.lean") ? `<details class="file"><summary>The statement as written (<code>Bounty.lean</code>)${x.slot ? "" : ` and ${Math.max(0, x.files.length - 1)} more file${x.files.length === 2 ? "" : "s"}`}</summary>${(x.slot ? x.files.filter((fl) => fl.path === "Bounty.lean") : x.files).map((fl) => `<p class="note"><code>${esc(fl.path)}</code></p>${fl.text != null ? `<pre class="src">${esc(fl.text)}</pre>` : ""}`).join("")}</details>` : ""}
        <div class="links"><a href="/bounties/${esc(x.bounty)}">The statement and its bounty</a><button class="linkbtn" data-record="${esc(x.record)}">Signed record of the check</button><button class="linkbtn" data-record="${esc(x.preflight)}">Signed preflight</button>
          ${x.flags.map((fl) => `<span class="flag ${/^(TRIVIAL|REFUTED|CHAIN_DIFFERS)/.test(fl) ? "bad" : ""}" title="${esc((FLAGS[fl.split(":")[0]] || ["", ""])[1])}">${esc(fl.split(":")[0])}</span>`).join("")}</div>
        ${x.subject === "source" ? `<p><b>Source level.</b> This is proven of the program's Lean source, not of the deployed bytes: it does not count towards the top tier. ${x.build_hash ? `Its package pins build <code>${shortHash(x.build_hash)}</code>, which ${x.build === "match" ? "is the code on chain" : "is not the code on chain (so it does not count)"}; that this build does what the source says is not part of the proof.` : "Its package pins no build."}</p>` : ""}
        ${x.build === "stale" && x.subject !== "source" ? `<p class="bad">Stale: this was proven of build <code>${shortHash(x.build_hash)}</code>, and the code on chain is not that build. It does not count.</p>` : ""}
        ${bad.length ? `<p class="bad">The preflight flagged this statement (${esc(bad.join(", "))}). It does not count.</p>` : ""}</div>
      <div class="side2">${kindChip(x.subject)}${x.superseded ? '<span class="pill">superseded</span>' : x.build === "stale" ? '<span class="stale">stale</span>' : x.counts ? '<span class="pill accepted">proven</span>' : '<span class="pill">not counted</span>'}<small class="note">${x.proven_at ? date(x.proven_at) : ""}</small></div></div>`;
  };
  // the adapter: what the protocol told the standard (which account is the vault, how a position is read)
  const stdProps = p.properties.filter((x) => x.slot && x.adapter);
  const adapters = [...new Set(stdProps.map((x) => x.adapter))].map((hsh) => {
    const of = stdProps.filter((x) => x.adapter === hsh), files = new Map();
    for (const x of of) for (const fl of x.files || []) if (fl.path !== "Bounty.lean") files.set(fl.sha256 + fl.path, fl);
    return { hash: hsh, slots: of.map((x) => x.slot), files: [...files.values()], inPlace: ![...files.values()].length };
  });
  const fileBlock = (fl) => `<details class="file" open><summary><code>${esc(fl.path)}</code> <small class="note">sha256 ${esc(fl.sha256.slice(0, 16))}… · ${fl.size} bytes</small></summary>${fl.text != null ? `<pre class="src">${esc(fl.text)}</pre>` : `<p class="note">Too large to show here: it is in the statement package.</p>`}</details>`;
  const adapterHtml = adapters.length ? `<div class="sec"><h2>The adapter</h2><div class="card panel">
      <p class="note"><b>Read this before anything else.</b> The standard's statements are about whatever the protocol's <i>adapter</i> points them at: which account is the vault, how a position's stake is read. A filled slot means the standard holds <b>for this adapter</b>. If the adapter names the wrong vault, or reads a position in a way that leaves funds out, the proofs are true and say nothing about those funds. The checker does not judge an adapter; it is shown here in full so that anyone can.</p>
      ${p.adapters_differ ? `<div class="msg bad">The slots are proven with different adapters, so they are not properties of one thing. This program cannot be Pure until all of them use the same adapter.</div>` : ""}
      ${adapters.map((a) => `<div class="facts"><div><span>Adapter hash</span><b><code title="${esc(a.hash)}">${shortHash(a.hash)}</code></b></div><div><span>Used by</span><b>${esc(a.slots.sort().join(", "))}</b></div></div>
        <p class="note">The hash is in each of those slots' signed preflight records: the same hash means the same adapter files and the same named constants.</p>
        ${a.files.length ? a.files.map(fileBlock).join("") : `<p class="note">This adapter is written inside the statement itself (<code>Bounty.lean</code>): open the statement of each slot below.</p>`}`).join('<hr style="border:0;border-top:1px solid var(--paper-3);width:100%">')}
    </div></div>` : "";
  // what the code depends on from outside: the programs its build names, the mints named for it
  const d = p.depends, frz = (x) => (x == null ? '<span class="note">not read yet</span>' : x === "frozen" ? '<span class="good">frozen</span>' : x === "upgradeable" ? '<span class="bad">upgradeable</span>' : `<span class="warn">${esc(x)}</span>`);
  const mintRow = (m) => {
    if (!m.program) return `<tr><td>${acctOn(c, m.address)}</td><td colspan="3"><span class="note">${m.read_at ? "no longer a token mint" : "not read yet"}</span></td></tr>`;
    const flags = [m.freeze_authority ? `<span class="bad">Freeze authority ${acctOn(c, m.freeze_authority)}: it can freeze any account holding this token, a vault included.</span>` : `<span class="good">No freeze authority.</span>`,
      m.mint_authority ? `<span class="warn">Mint authority ${acctOn(c, m.mint_authority)}: it can make more of this token.</span>` : `<span class="good">No mint authority: the supply is fixed.</span>`,
      ...(m.risky_extensions || []).map((e) => `<span class="bad">Token-2022 extension: ${esc(e)}.</span>`)];
    return `<tr><td>${acctOn(c, m.address)}<br><small class="note">${m.program === "token-2022" ? "Token-2022" : "SPL Token"}${m.extensions?.length ? ` · ${esc(m.extensions.join(", "))}` : ""}</small></td><td>${flags.join("<br>")}</td><td class="hide-s"><small class="note">read ${rel(m.read_at)}</small></td></tr>`;
  };
  const dependsHtml = `<div class="sec"><h2>What the code depends on from outside</h2><div class="card panel">
      <p class="note">A frozen program can still be affected by what it calls and by the tokens it holds. These are read from the chain like the facts above. They do not change the tier; they are for you to weigh.</p>
      <h3><span class="tag">programs</span>Named in the code</h3>
      ${!d || d.cpi == null ? `<p class="note">The code has not been scanned yet.</p>` : `<p class="note">${d.cpi ? "The code makes cross-program calls." : "No cross-program call was found in the code."} ${d.calls.length ? "Addresses of known programs found among its constants:" : "No known program's address was found among its constants."}</p>
        ${d.calls.length ? `<table class="t"><thead><tr><th>program</th><th>can its code change?</th><th class="hide-s">read</th></tr></thead><tbody>${d.calls.map((x) => `<tr><td>${x.listed ? `<a href="/p/${esc(x.address)}/${esc(c)}"><code>${short(x.address)}</code></a>` : acctOn(c, x.address)}${x.known_as ? ` <small class="note">${esc(x.known_as)}</small>` : ""}</td>
          <td>${frz(x.frozen)}${x.authority ? ` by ${acctOn(c, x.authority)}` : ""}</td><td class="hide-s"><small class="note">${x.read_at ? rel(x.read_at) : "–"}</small></td></tr>`).join("")}</tbody></table>` : ""}
        <p class="note">This is a scan for the addresses of well-known and listed programs, not a proof: a program can also compute an address while it runs. What a proof assumes about calls is in its statement.</p>`}
      <h3 style="margin-top:8px"><span class="tag">tokens</span>Mints named for this program</h3>
      ${d?.mints?.length ? `<table class="t"><thead><tr><th>mint</th><th>who controls it</th><th class="hide-s">read</th></tr></thead><tbody>${d.mints.map(mintRow).join("")}</tbody></table>` : `<p class="note">No mint has been named.</p>`}
      <p class="note">Anyone can name a mint here; that this program uses it is the namer's word, not something derived from the proofs, and the list may be incomplete. What is shown about each mint is read from the chain.</p>
      <div class="topup"><input id="mintAddr" placeholder="A token mint's address" spellcheck="false" autocomplete="off"><button id="mintGo" type="button">Read this mint</button></div><div id="mintMsg"></div>
    </div></div>`;
  const tierLine = { pure: "Frozen, the code on chain is the build that was checked, and the standard's seven statements are proven of that bytecode for the adapter shown below. That is all it says.",
    frozen_partly: p.counts.slots_source && !p.counts.slots_bytecode ? "Frozen, with properties proven of the program's Lean source. Nothing here is proven of the deployed bytes yet, so this is not the top tier."
      : "Frozen, with some properties proven. The ones proven are listed below; nothing is known here about the rest.", proven_upgradeable: "Something is proven of the code on chain now, and an authority can replace that code at any time.",
    listed: "Nothing proven through the checker applies to the code on chain." }[p.tier];
  // each unproven slot with its vault (§10): the open bounties whose statement the checker tagged with the slot, the
  // canonical one first; funding is on the bounty's page, where its terms are
  const fundsNote = C.cluster === "mainnet-beta" ? "real funds" : `on ${clusterName(C.cluster)}: test funds`;
  const slotVault = (n, level = null) => {
    const vs = (p.slot_vaults?.[n] || []).filter((x) => !level || x.level === level), v = vs[0];
    if (!v) return marketOn(C.cluster) ? `<a class="smallbtn" style="text-decoration:none" href="/bounties/post" title="Post the bounty for this slot's statement as its canonical vault">Open this vault</a><small class="note">no vault yet</small>` : `<small class="note">no vault: the market is not on ${esc(clusterName(C.cluster))}</small>`;
    return `<a class="smallbtn" style="text-decoration:none" href="/bounties/${esc(v.address)}?fund">Fund this</a><small class="note"><a href="/bounties/${esc(v.address)}">${amount(v.reward, v.kind)} in the vault</a>${v.receipts ? ` · ${v.receipts} contributor${v.receipts === 1 ? "" : "s"}` : ""}${v.canonical ? " · canonical" : ""} · ${fundsNote}${vs.length > 1 ? ` · ${vs.length - 1} more bount${vs.length === 2 ? "y" : "ies"}` : ""}</small>`;
  };
  const wanted = slotNames.filter((n) => p.slots[n] && p.slots[n].level !== "bytecode").map((n) => `<div class="prop"><span class="slot ${esc(p.slots[n].level)}">${esc(n)}</span><div><b>${esc(standard.slots[n].title)}</b></div><div class="side2">${slotVault(n, "bytecode")}</div></div>`).join("");
  const missing = slotsOpen.map((n) => `<div class="prop"><span class="slot">${esc(n)}</span><div><b>${esc(standard.slots[n].title)}</b><p>${esc(standard.slots[n].text)}</p></div><div class="side2"><span class="pill">not proven</span>${slotVault(n)}</div></div>`).join("");
  const open = p.bounties.filter((b) => b.state === "open");
  $("program").innerHTML = `${back}
    <div class="bhead"><h1 class="addr">${esc(p.address)}</h1>
      <div class="row">${selfName(p)}</div>
      <div class="row"><span class="tier ${esc(p.tier)}">${TIER[p.tier] || esc(p.tier)}</span>${clusterChips(c)}${acctOn(c, p.address, "explorer")}${(p.warnings || []).map((w) => `<span class="stale">${esc(WARN[w] || w)}</span>`).join("")}${also?.length ? also.map((o) => `<a class="chip" style="text-decoration:none" href="/p/${esc(p.address)}/${esc(o)}">also on ${esc(clusterName(o))} →</a>`).join("") : ""}</div>
      <div class="kindband" style="border-left-color:var(--accent)"><div><b>${TIER[p.tier] || esc(p.tier)}</b><p>${esc(tierLine || "")} Names, descriptions and titles are not evidence and move nothing here.</p></div></div>
      ${p.description || p.url ? `<div class="kindband" style="border-left-color:var(--paper-3)"><div><b>From whoever listed it (self-described, not checked; the address above is the program's identity)</b><p>${esc(p.description || "")}${p.url ? ` <a href="${esc(p.url)}" target="_blank" rel="noopener nofollow ugc">${esc(p.url)}</a>` : ""}</p></div></div>` : ""}
      ${c === "devnet" ? `<div class="kindband" style="border-left-color:var(--warn)"><div><b>Devnet beta</b><p>This program is on devnet: test tokens only.</p></div></div>` : ""}
      ${isOldFarm(p) ? `<div class="kindband" style="border-left-color:var(--warn)"><div><b>An earlier program of the Lean Proofs reference farm: superseded</b><p>${c === "devnet" ? "Devnet beta, test tokens only." : "On mainnet: real funds."} The reference farm has a newer program; this one is frozen and still runs, so positions in its farms can claim and exit. What is proven below is about this program. <a href="/farms">The reference farm's farms →</a></p></div></div>` : ""}
      ${launchVenue(p) ? `<div class="kindband" style="border-left-color:var(--warn)"><div><b>The Lean Proofs launch program, its ${esc(launchVenue(p))} build: under review</b><p>${c === "devnet" ? "Devnet beta, test tokens only." : "On mainnet: real funds."} Fair presales: every term fixed at Announce, one price, exactly 5% at Finalize and the rest into a new pool on ${esc(launchVenue(p))}. The Fair Presale Standard's slots are stated and proven of its Lean source as far as the launch pages say; nothing is proven of its deployed bytes yet. The tier above is computed like every other row's. <a href="/launch">Launches on it →</a></p></div></div>` : ""}
      ${isRefFarm(p) ? `<div class="kindband" style="border-left-color:var(--warn)"><div><b>The Lean Proofs reference farm: under review</b><p>${c === "devnet" ? "Devnet beta, test tokens only." : "On mainnet: real funds."} The standard's seven properties are proven of its Lean source so far; the proof that the deployed bytes do what the source says is in progress, and P4 (exit) cannot be carried to bytecode by the standard yet, so this program cannot be Pure today. The tier above is computed like every other row's. <a href="/farms">Farms on this program →</a></p></div></div>` : ""}</div>
    <div class="fgrid">
      <div class="card fcard"><span class="tag">1 · can the code change?</span><div class="verdict ${fc}">${fw}</div><p>${esc(ft)}</p>
        <div class="facts">${f?.authority ? `<div><span>Upgrade authority</span><b>${acctOn(c, f.authority)}</b></div>` : f?.frozen === "frozen" && f.loader === "upgradeable" ? `<div><span>Upgrade authority</span><b>none</b></div>` : ""}
          ${f?.last_deploy_slot != null ? `<div><span>Last deployed at slot</span><b>${Number(f.last_deploy_slot).toLocaleString("en-US")}</b></div>` : ""}
          ${f?.loader ? `<div><span>Loader</span><b>${esc({ upgradeable: "upgradeable loader", v2: "loader v2", v1: "loader v1", v4: "loader v4", native: "built in" }[f.loader] || f.loader)}</b></div>` : ""}
          ${f?.programdata ? `<div><span>Program data</span><b>${acctOn(c, f.programdata)}</b></div>` : ""}</div>
        <div class="readat">${readAt(f)}</div></div>
      <div class="card fcard"><span class="tag">2 · is it the build that was checked?</span><div class="verdict ${bc}">${bw}</div><p>${esc(bt)}</p>
        <div class="facts">${f?.code_sha256 ? `<div><span>Code on chain (sha256, zeros trimmed)</span><b><code title="${esc(f.code_sha256)}">${shortHash(f.code_sha256)}</code></b></div><div><span>Size</span><b>${Number(f.code_length).toLocaleString("en-US")} bytes</b></div>` : ""}
          ${(p.builds || []).map((b) => `<div><span>Pinned build <code>${shortHash(b.build_hash)}</code></span><b class="${b.verdict === "match" ? "good" : "bad"}">${b.verdict === "match" ? "on chain now" : "not on chain"}</b></div>`).join("")}
          ${f?.code_changed_at ? `<div><span>Code last seen to change</span><b>${date(f.code_changed_at)}</b></div>` : ""}</div>
        <div class="readat">${readAt(f)}</div></div>
      <div class="card fcard"><span class="tag">3 · what is proven?</span><div class="verdict ${counted ? "good" : "none"}">${counted} propert${counted === 1 ? "y" : "ies"}</div>
        <p>${counted ? `Proven in Lean and accepted by the checker${p.counts.slots ? `; ${p.counts.slots_bytecode} of ${slotNames.length} slots of the standard at bytecode level${p.counts.slots_source ? `, ${p.counts.slots_source} at source level (of the Lean source, not of the deployed bytes)` : ""}` : ""}.` : p.records_here ? "No accepted proof applies to the code on chain." : `Proofs are checked on ${esc(clusterName(C.cluster))} for now; none can be recorded for a ${esc(clusterName(c))} program yet.`} Each proof holds under <a href="/#assumptions">these assumptions</a>.</p>
        <div>${slotStrip(p)}</div>
        <div class="readat">From the checker's signed record log${p.counts.stale ? ` · ${p.counts.stale} stale` : ""}</div></div>
    </div>
    <div class="sec"><h2>Proven properties</h2><div class="card panel">
      ${current.length ? current.map(propRow).join("") : `<p class="note">Nothing has been proven of this program through the checker${p.records_here ? "" : ` (it checks ${esc(clusterName(C.cluster))} statements for now)`}. Proofs made elsewhere are not shown: only the checker's signed records count here.</p>`}
      ${missing ? `<h3 style="margin-top:8px"><span class="tag">standard</span>Slots not proven</h3>${missing}` : ""}
      ${wanted ? `<h3 style="margin-top:8px"><span class="tag">vaults</span>Wanted: these slots proven of the deployed bytes</h3><p class="note">Proven of the Lean source so far. A vault here pays the first proof of the slot about the program's bytes on chain that the checker accepts; payout is by the checker's signed verdict, after the bounty's veto window.</p>${wanted}` : ""}
      ${old.length ? `<details class="more" style="margin-top:8px"><summary style="color:var(--ink);font-size:16px">Statements of a superseded standard <small style="color:var(--ink-3);font-weight:400">${old.length}, kept for the record: they count for nothing here</small></summary>${old.map(propRow).join("")}</details>` : ""}
      <p class="note">What a proof assumes (the sBPF model, the token specification, the runtime's behaviour at a call) and what it does not cover (price risk, among others): <a href="/#assumptions">how to read this</a>.</p>
    </div></div>
    ${adapterHtml}
    ${dependsHtml}
    <div class="sec"><h2>Bounties for this program</h2>
      <div class="blist">${p.bounties.length ? p.bounties.map((b) => `<a class="brow" style="grid-template-columns:minmax(0,1fr) 150px 96px" href="/bounties/${esc(b.address)}"><div class="title"><b>${esc(b.title || `Bounty ${short(b.address)}`)}</b><div class="meta">${kindChip(b.subject || "model")}</div></div>
        <div class="rw"><b class="num">${amount(b.reward, b.kind)}</b></div><div>${pill(b.state)}</div></a>`).join("") : `<div class="empty-state">No bounty names this program${p.records_here ? "" : ` on ${esc(clusterName(C.cluster))}, where the bounties run for now`}.</div>`}</div>
      <div class="card panel" style="margin-top:14px"><h3><span class="tag">fund</span>Pay for a proof</h3>
        <p class="note">${open.length ? `${open.length} bount${open.length === 1 ? "y is" : "ies are"} open: add to one from its page, or post another statement.` : "Post a bounty: freeze a property of this program as a Lean statement and escrow a reward for its proof."}${slotsOpen.length && standard?.pinned ? ` Slots of the standard still open: ${esc(slotsOpen.join(", "))}.` : ""} A bounty buys a proof if one exists; it buys no rank.</p>
        <a class="go" style="display:grid;place-items:center;text-decoration:none" href="/bounties/post">Fund a proof</a></div>
    </div>`;  $("mintGo").onclick = (e) => runButton(e.target, () => nameMint(p));
}

async function nameMint(p) {
  const mint = $("mintAddr").value.trim(), say = (cls, text) => { $("mintMsg").innerHTML = `<div class="msg ${cls}">${esc(text)}</div>`; };
  if (!M.isKey(mint)) return say("bad", "That is not an address.");
  const r = await fetch(`${API}/api/programs/${p.address}/mints`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ cluster: p.cluster, mint }), signal: AbortSignal.timeout(30000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) return say("bad", j.error || `the backend answered ${r.status}`);
  curProg = { key: curProg.key, data: j }; renderProgram();
}

/** The reference farm's own app (farmpage.js): the farms on the reference program, one farm, opening a farm. */
// the farm page's anchors are config.js's too: the farm programs (`farms`) and, per cluster, the nodes it asks directly
const readers = new Map(), clocks = new Map();
const minOn = (c) => (c === "mainnet-beta" ? 2 : Math.max(1, Number(cfg.verifyMin?.[c] ?? 2) || 2));
const readerOn = (c) => { if (!readers.has(c)) readers.set(c, V.rpcReader(cfg.verify?.[c] || [], fetch, { min: minOn(c) })); return readers.get(c); };
const clockOn = (c) => { if (!clocks.has(c)) clocks.set(c, FV.rpcClock(cfg.verify?.[c] || [], fetch, { min: minOn(c) })); return clocks.get(c); };
const FARM = farmPage({ $, esc, getJson, rawRpc, send, toast, askWallet, runButton, short, date, span, sleep, api: API, config: () => C, user: () => user, route: () => viewOf(), go: (href) => go(href),
  farmPins: cfg.farms || {}, readerOn, clockOn });

/** The fair-presale launches (launchpage.js): pinned programs (config.js `launches`), the same direct nodes. */
const readNoteOn = (c) => { const l = readers.get(c)?.last; return l ? `${l.answered.map((u) => new URL(u).host).join(" and ")}${l.answered.length < 2 ? " (one node only: this devnet page allows that; on mainnet two must agree)" : ", which agree"}` : "a node"; };
/** The transaction in words, before the wallet is asked: resolves true if the visitor goes on. */
function confirmTx(title, rows, note = "") {
  $("txTitle").textContent = title;
  $("txBody").innerHTML = `<div class="facts">${rows.map(([k, v]) => `<div><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join("")}</div>${note ? `<p class="note">${esc(note)}</p>` : ""}<p class="note">Built by this page from its own read of the chain, for the program pinned in this site's config. Your wallet shows the transaction itself next.</p>`;
  return new Promise((ok) => { const d = $("txDialog"); d.onclose = () => ok(d.returnValue === "go"); d.returnValue = ""; d.showModal(); });
}
/** A slot of a program's row, as this page checks it (not the backend's word): the check record and the preflight it
 * names, each signed by the checker key in force of the market config read from the chain (verify.js checkRecord);
 * the check accepted, the preflight tagging this slot, both about one statement and about `build` (the bytes pinned
 * for the program). → { ok, why }. */
async function verifySlot(prop, slot, build) {
  try {
    if (!PIN.market) return { ok: false, why: "no market is pinned to read the checker key from" };
    const [c] = await chainRead([PIN.config]), config = V.checkConfig(PIN, c), get = (h) => getJson(`/api/verdicts/${encodeURIComponent(h)}`);
    const [check, preflight] = await Promise.all([get(prop.record), get(prop.preflight)]);
    return LV.verifySlot({ check, preflight, config, cluster: C.cluster, slot, build });
  } catch (e) { return { ok: false, why: e.message }; }
}
const LAUNCH = launchPage({ $, esc, getJson: LAUNCH_HOST ? () => Promise.reject(new Error("no backend")) : getJson, rawRpc: LAUNCH_HOST ? () => Promise.reject(new Error("no backend")) : rawRpc,
  send, toast, askWallet, runButton, short, date, span, sleep, user: () => user, route: () => viewOf(), go: (href) => go(href),
  base: LAUNCH_HOST ? "" : "/launch", proofs: LAUNCH_HOST ? PROOFS_SITE : "",
  pins: LAUNCH_HOST ? { "mainnet-beta": cfg.launches?.["mainnet-beta"] ?? null } : cfg.launches || {}, readerOn, verifyOn: (c) => cfg.verify?.[c] || [], readNote: readNoteOn, confirmTx,
  slotOn: async (c) => (await directOn(c).getSlot("finalized")), verifySlot });

// ------------------------------------------------------------------ records

async function showRecord(hash) {
  const r = await getJson(`/api/verdicts/${hash}`);
  let pretty = r.record; try { pretty = JSON.stringify(JSON.parse(r.record), null, 2); } catch {}
  $("recTitle").textContent = `${r.kind === "preflight" ? "Preflight" : "Check"} record`;
  $("recBody").innerHTML = `<div class="facts"><div><span>sha256 (the verdict hash)</span><b><code>${esc(r.hash)}</code></b></div><div><span>Signature</span><b><code>${esc(String(r.signature).slice(0, 24))}…</code></b></div>
    <div><span>Signed by the checker key</span><b class="${r.signed ? "good" : "bad"}">${r.signed ? "yes (checked by the backend; the watchdog checks it on its own)" : "no"}</b></div></div>
    <pre class="src">${esc(pretty)}</pre><p class="note">The signature covers 0xff ‖ "lean-proof-market verdict v1\\n" ‖ sha256 of the record's exact bytes.</p>`;
  $("recordDialog").showModal();
}
document.addEventListener("click", (e) => {
  const r = e.target.closest("[data-record]"); if (r && r.dataset.record && r.dataset.record !== "undefined") { e.preventDefault(); showRecord(r.dataset.record).catch((x) => toast("Couldn't load the record", x.message, "bad")); }
  const c = e.target.closest("[data-copy]"); if (c) { navigator.clipboard?.writeText($(c.dataset.copy).textContent); c.textContent = "copied"; setTimeout(() => (c.textContent = "copy"), 1500); }
});

// ------------------------------------------------------------------ routing, chrome, start

// Pages are paths (routes.js); a link of this site is followed here, without loading the page again.
const viewOf = () => viewOfPath(location.pathname, location.hash.slice(1), LAUNCH_HOST);
/** A link posted before the pages had paths (`/#farm/…`, `/#b/…`) becomes the path it now is. */
function oldLink() { const p = !LAUNCH_HOST && location.pathname === "/" ? pathOfHash(location.hash.slice(1)) : null; if (p) history.replaceState(null, "", p); }
function arrived() { oldLink(); if (viewOf()[0] !== "dir" || !viewOf()[1]) scrollTo(0, 0); route(); }
function go(href) { history.pushState(null, "", href); arrived(); }
document.addEventListener("click", (e) => {
  const a = e.target.closest?.('a[href^="/"]');
  if (!a || a.target || e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault(); go(a.getAttribute("href"));
});
async function refreshView(force = false) {
  const [v, arg] = viewOf();
  try {
    if (v === "dir") { await loadDir(force); renderDir(); }
    if (v === "program") { if (!curProg || curProg.key !== arg || force) await loadProgram(arg); renderProgram(); }
    if (v === "farm") await FARM.show(arg, force);
    if (v === "launch") await LAUNCH.show(arg, force);
    if (v === "browse") { await loadBounties(force); renderBrowse(); }
    if (v === "bounty") { if (!cur || cur.b.address !== arg || force) await loadBounty(arg); renderBounty(); }
    if (v === "mine") await renderMine();
    if (v === "checker") await renderChecker();
    if (v === "treasury") await renderTreasury();
    if (v === "post") renderPost();
  } catch (e) {
    if (v === "bounty") $("bounty").innerHTML = `<a class="back" href="/bounties">← All bounties</a><div class="empty-state">${esc(e.message)}</div>`;
    else if (v === "program") $("program").innerHTML = `<a class="back" href="/">← The directory</a><div class="empty-state">${esc(e.message)}</div>`;
    else if (v === "launch") { if (!force) $("launch").innerHTML = `<a class="back" href="/launch">← Launches</a><div class="empty-state">${esc(e.message)}</div>`; }
    else if (v === "farm") { if (!force) $("farm").innerHTML = `<a class="back" href="/">← The directory</a><div class="empty-state">${esc(e.message)}</div>`; }
    else toast("The backend did not answer", e.message, "bad");
  }
}
function route() {
  const [v, arg] = viewOf();
  document.title = LAUNCH_HOST ? LAUNCH_TITLE : TITLES[v];
  for (const s of document.querySelectorAll(".view")) s.hidden = s.id !== `view-${v}`;
  const tab = LAUNCH_HOST ? ({ new: "lnew", mine: "lmine", check: "lcheck" }[String(arg || "").split("/")[0]] || "llist") : { bounty: "browse", program: "dir" }[v] || v;
  for (const a of document.querySelectorAll(".tabs a")) { if (a.dataset.view === tab) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current"); }
  if (v === "bounty" && cur?.b.address !== arg) { cur = null; renderBounty(); }
  if (v === "program" && curProg?.key !== arg) { curProg = null; renderProgram(); }
  if (v === "dir") renderDir();
  // the header names the cluster of what is shown: the market's, or on a farm page that farm's
  const chip = () => { if (viewOf()[0] === v) $("cluster").textContent = LAUNCH_HOST ? "mainnet" : (v === "farm" && FARM.shown(arg)) || (v === "launch" && LAUNCH.shown(arg)) || C.cluster; };
  chip();
  const done = v === "farm" ? FARM.show(arg, "nav").then(chip).catch((e) => { $("farm").innerHTML = `<a class="back" href="/">← The directory</a><div class="empty-state">${esc(e.message)}</div>`; })
    : v === "launch" ? LAUNCH.show(arg, "nav").then(chip).catch((e) => { $("launch").innerHTML = `<a class="back" href="/launch">← Launches</a><div class="empty-state">${esc(e.message)}</div>`; }) : refreshView();
  if (v === "dir" && arg) { const go = () => $(arg)?.scrollIntoView({ block: "start" }); go(); done.then(go); }
}
addEventListener("popstate", arrived);
setInterval(() => { for (const el of document.querySelectorAll("[data-until]")) el.textContent = rel(Number(el.dataset.until)); }, 1000);
setInterval(() => { if (document.visibilityState === "visible" && !document.querySelector("dialog[open]") && !["post"].includes(viewOf()[0]) && !(viewOf()[0] === "dir" && document.activeElement?.closest?.("#list")) && viewOf()[0] !== "program") refreshView(true); }, 20000);

$("connect").onclick = async () => {
  if (user) { try { await wallet.features["standard:disconnect"]?.disconnect(); } catch {} wallet = account = user = null; store.set("lpm.wallet", ""); onWallet(); return; }
  askWallet();
};
$("txGo").onclick = () => $("txDialog").close("go");
for (const d of document.querySelectorAll("dialog")) d.addEventListener("click", (e) => { if (e.target === d || e.target.closest("[data-close]")) d.close(); });
const root = document.documentElement;
$("theme").onclick = () => { root.dataset.theme = root.dataset.theme === "night" ? "blue" : "night"; store.set("theme", root.dataset.theme); };
addEventListener("scroll", () => $("nav").classList.toggle("scrolled", scrollY > 8), { passive: true });
$("tExpiry").value = new Date(Date.now() + 30 * 86400000 - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16);

/** The launch app's chrome: its name, its four pages, mainnet; the proofs site's pages are links out. */
function launchChrome() {
  document.documentElement.classList.add("launchapp");
  $("nav").querySelector(".beta").innerHTML = `<strong>Mainnet:</strong> real money. Every presale here is run by a frozen program; read <a href="/check">what is checked</a> before you buy.`;
  const brand = $("nav").querySelector(".brand"); brand.setAttribute("aria-label", "Lean Launch"); brand.querySelector("span").textContent = "Launch";
  $("nav").querySelector(".tabs").innerHTML = `<a href="/" data-view="llist">Presales</a><a href="/new" data-view="lnew">Launch a token</a><a href="/mine" data-view="lmine">My presales</a><a href="/check" data-view="lcheck">Check</a><a href="${esc(PROOFS_SITE)}/" class="minor hide-s">Proofs ↗</a>`;
  document.querySelector("footer .wrap > span").textContent = "Lean Launch · fair presales on Solana · open source";
  document.querySelector("footer nav").innerHTML = `<a href="/check">What is checked</a><a href="${esc(PROOFS_SITE)}/">Lean Proofs</a><a href="${esc(PROOFS_SITE)}/#assumptions">Assumptions</a><a href="https://github.com/Lean-Client/lean-proofs" target="_blank" rel="noopener">GitHub</a><a href="https://amm.leanclient.app" target="_blank" rel="noopener">Lean AMM</a>`;
  for (const v of document.querySelectorAll(".view")) if (v.id !== "view-launch") v.remove();
  C.cluster = "mainnet-beta";
}

(async () => {
  if (LAUNCH_HOST) { launchChrome(); $("cluster").textContent = "mainnet"; route(); setTimeout(reconnect, 400); return; }
  oldLink(); // before anything is asked of the backend: the address bar shows the path at once
  try { C = { ...C, ...(await getJson("/api/config")) }; } catch (e) { toast("The backend did not answer", e.message, "bad"); }
  // the cluster is this site's (config.js), not the backend's: a backend of another cluster is said, and not believed
  if (cfg.cluster && C.cluster !== cfg.cluster) { toast("The backend serves another cluster", `It says ${C.cluster}; this site is for ${cfg.cluster}. The pages read and send on ${cfg.cluster} only; what the backend lists may not be there.`, "bad"); C.cluster = cfg.cluster; }
  // the market, its config and the $LEAN mint are the ones pinned in this site's config.js, whatever the backend
  // names (verify.js); every transaction this page builds uses them and the chain, never the backend's values
  {
    const named = { ...C, markets: C.markets };
    C.markets = Object.fromEntries(["devnet", "mainnet-beta"].map((k) => { const p = V.pinnedMarket(cfg.markets, k, named); return [k, p.market ? { ...(named.markets?.[k]?.market_program === p.market ? named.markets[k] : {}), market_program: p.market, config: p.config } : null]; }));
    const pin = V.pinnedMarket(cfg.markets, C.cluster, named);
    PIN = { market: pin.market, config: pin.config, mint: pin.mint };
    C.market_program = pin.market; C.config = pin.config; if (pin.mint) C.lean_mint = pin.mint;
    if (pin.problem) toast("The backend and this site disagree about the market", `${pin.problem}. The pinned one is used; what the backend lists may be of another program and cannot be funded from here.`, "bad");
  }
  $("cluster").textContent = C.cluster;
  // with the reference farm on mainnet, "only read" would be untrue of its page: say what is so
  if (cfg.farms?.["mainnet-beta"]?.program) $("betaNote").textContent = cfg.launches?.["mainnet-beta"]?.amm
    ? "Mainnet programs are only read by the directory; the reference farm's and the launches' mainnet pages move real funds."
    : "Mainnet programs are only read by the directory; the reference farm's mainnet page moves real funds.";
  loadInvited();
  route();
  setTimeout(reconnect, 400);
})();
/** The wallet connected here before, silently, if it allows that. */
async function reconnect() {
  const w = usable().find((x) => x.name === store.get("lpm.wallet", ""));
  if (!w) return;
  try { const r = await w.features["standard:connect"].connect({ silent: true }); const acc = (r.accounts || w.accounts)[0]; if (acc) { wallet = w; account = acc; user = new PublicKey(acc.address); onWallet(); } } catch {}
}
