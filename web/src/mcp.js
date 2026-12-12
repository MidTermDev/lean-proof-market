// Lean Launch for agents: the tools of the MCP server (mcp/stdio.mjs locally, web/api/mcp.js at
// https://launch.leanclient.app/mcp). An agent reads and checks the presales, gets the commands that replay their
// proofs, plans a presale for someone, and gets UNSIGNED transactions for a wallet it names: to buy into a presale,
// claim, refund, finalize, claim trading fees, create a token, announce a presale. The same builders as the site
// (launchverify.js, launchmint.js), over the same reads.
//
// Hard rules: this server holds no wallet key, never signs with one and never sends. The only signatures it adds are
// of fresh keypairs it made for that one transaction (a new account's address: a receipt, a mint, a launch, a
// temporary wSOL account, an NFT mint), which have no power once the transaction lands and are forgotten. The agent
// signs as the wallet, after its own checks (CHECKLIST), with its own node.
import { Buffer } from "buffer";
import { Keypair, PublicKey, TransactionInstruction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import * as M from "./market.js";
import * as L from "./launch.js";
import * as LV from "./launchverify.js";
import * as LM from "./launchmint.js";
import { rpcReader } from "./verify.js";
import { SLOTS } from "./launchpage.js";

export const SITE = "https://launch.leanclient.app", PROOFS = "https://proofs.leanclient.app";
const VENUE = { raydium: LV.CPMM, meteora: LV.DAMM, lean_amm: LV.AMM }, VENUE_NAME = { 1: "lean_amm", 2: "raydium", 3: "meteora" };
const PHASES = ["notice", "open", "finalize", "claim", "refund", "reclaimed"];
const sol = (n) => Number(n) / 1e9, units = (v, d) => { const [a, b = ""] = String(v).split("."); if (!/^\d+$/.test(a || "0") || !/^\d*$/.test(b) || b.length > d) throw new Error(`not an amount with at most ${d} decimals: ${v}`); return BigInt(a || "0") * 10n ** BigInt(d) + BigInt((b + "0".repeat(d)).slice(0, d)); };
const tok = (n, d) => { const s = BigInt(n).toString().padStart(d + 1, "0"); return `${s.slice(0, -d || undefined)}${d ? `.${s.slice(-d)}`.replace(/\.?0+$/, "") : ""}`; };
const iso = (t) => (t ? new Date(Number(t) * 1000).toISOString() : null);
const clean = (s) => String(s?.message ?? s).replace(/https?:\/\/[^\s)"']+/g, "<node>"); // never a node's URL (some carry keys)
const toIx = (i) => (i instanceof TransactionInstruction ? i : new TransactionInstruction({ programId: new PublicKey(i.programId), keys: i.keys.map((k) => ({ pubkey: new PublicKey(k.pubkey), isSigner: !!k.isSigner, isWritable: !!k.isWritable })), data: Buffer.from(i.data) }));
const need = (ok, msg) => { if (!ok) throw new Error(msg); };
const key = (v, what) => { need(M.isKey(v), `${what}: not a Solana address`); return v; };

/** What an agent checks itself before it signs anything this server built: it does not have to trust this server. */
export const CHECKLIST = [
  "Decode the transaction yourself. The fee payer and the only signer you add is the wallet you named. Every other signature already on it is a fresh account key made for this transaction.",
  "Programs it calls: only ComputeBudget, System, SPL Token, Token-2022, Associated Token, the pinned launch program of the presale's venue, and (Finalize, LockLp, fees) that venue's own programs: Raydium CPMM and its locking program, Meteora DAMM v2, or the Lean AMM. Metaplex for a new SPL token's name.",
  "Simulate it with your own node. SOL leaving the wallet is at most the amount asked, plus fees and rent (and, on Finalize, a loan that comes back in the same transaction).",
  "Read the presale yourself: the launch account, its program frozen and of the published build (check_programs gives the hashes), the mint with no mint or freeze authority.",
  "Replay the proofs, or trust a replay by someone you choose: replay_proofs gives the commands. One honest replay is enough.",
  "Know what is not covered: price, the venues' own upgradeable programs, Token-2022 upgrades, the token's metadata, same-block bots at Finalize.",
];
export const NOT_COVERED = ["Price: nothing here says what a token is worth.", "The venues' own programs (Raydium CPMM and its locking program, Meteora DAMM v2) can be upgraded by their teams.",
  "Token-2022 can be upgraded by its maintainers.", "Metadata: the token's name, symbol and image are what its maker wrote.", "Same-block bots: Finalize is open to anyone; a bot can finalize and buy in one transaction.",
  "The compiled program: the rules are proven of the program's Lean source; the deployed bytes are tested, not proven.", "A pinned protocol program's own behaviour, when a presale hands part of itself to one."];

/** The tools. `pins`: config.js `launches`; `verify`: config.js `verify` (node URLs by cluster); `fetchFn`. */
export function launchTools({ pins, verify, fetchFn = fetch, allowCustomRpc = true }) {
  const pinOf = (c) => LV.pinnedLaunches(pins, c);
  const nodes = (c, rpc) => {
    if (rpc) { need(allowCustomRpc, "this server does not take a node URL"); const u = new URL(rpc); need(u.protocol === "https:" && !/^(localhost|\d+\.\d+\.\d+\.\d+|\[.*\]|.*\.internal|.*\.local)$/i.test(u.hostname), "rpc: an https URL of a public node"); return [rpc]; }
    return (verify?.[c] || []).filter((u) => /^https:\/\//.test(u));
  };
  const readerOf = (c, rpc) => rpcReader(nodes(c, rpc), fetchFn, { min: 1 });
  const cl = (a) => { const c = a?.cluster === "devnet" ? "devnet" : "mainnet-beta"; need(pinOf(c).programs.length, `no launch program is pinned on ${c}`); return c; };
  async function rpcCall(c, rpc, method, params) {
    let last;
    for (const u of nodes(c, rpc)) {
      try { const r = await fetchFn(u, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }); const j = await r.json(); if (j.error) throw new Error(j.error.message); return j.result; }
      catch (e) { last = e; }
    }
    throw new Error(`no node answered ${method} (${clean(last)})`);
  }

  // ---- presales as plain facts
  const tierCache = new Map();
  async function tierOf(c, read, l) { if (l.venue !== LV.CPMM || !l.terms.config) return null; const [a] = await read([l.terms.config]).catch(() => []); return a && LV.cpmmConfigOk(a, LV.netOf(c)) ? LV.cpmmTier(l.terms.config, a) : null; }
  function facts(r, c, extra = {}) {
    const l = r.l, now = r.now, ph = LV.phase(l, now), d = l.decimals ?? r.mint.decimals, s = LV.split(l), q = l.quote === LV.USDC ? "USDC" : "SOL", qd = l.quoteDecimals;
    const supply = l.tPresale + l.tPool + l.tTeam + l.tProtocol, used = l.state === L.FINALIZED ? l.used : s.used;
    const lp = l.terms.lpLock === 2 ? "burned at launch" : l.terms.lpLock === 0 ? `locked for ever at launch; its trading fees go to ${l.terms.lpDest}${l.lpToProtocol ? " (the pinned protocol program)" : ""}` : `sent UNLOCKED to ${l.terms.lpDest}, who can withdraw the pool's liquidity at any time`;
    const flags = [];
    if (l.terms.lpLock === 1) flags.push(`The LP is not locked: ${l.terms.lpDest} can pull the pool's liquidity.`);
    if (l.protocol) flags.push(`A protocol program (${l.protocol.program}) receives part of this launch${l.mintMode ? ", including the mint authority: it can mint more tokens" : ""}. What it does is its own code's, not covered by the launch program's proofs.`);
    if (l.tTeam) flags.push(`The team gets ${tok(l.tTeam, d)} tokens (${(Number(l.tTeam * 10000n / supply) / 100)}% of the supply), vested over 182.5 days from the pool's opening, to ${l.team}.`);
    if (r.mint.mintAuthority && !(l.mintMode && r.mint.mintAuthority === r.auth)) flags.push(`The mint has a mint authority: ${r.mint.mintAuthority}.`);
    if (r.mint.freezeAuthority) flags.push(`The mint has a freeze authority: ${r.mint.freezeAuthority}.`);
    return {
      presale: r.address, cluster: c, page: `${c === "devnet" ? PROOFS + "/launch" : SITE}/${r.address}${c === "devnet" ? "/devnet" : ""}`,
      token: { mint: l.mint, name: r.name?.name || null, symbol: r.name?.symbol || null, name_note: "as its maker wrote it", decimals: d, supply: tok(supply, d), token_program: r.mint.tokenProgram === M.TOKEN_2022 ? "Token-2022" : "SPL Token", mint_authority: r.mint.mintAuthority || null, freeze_authority: r.mint.freezeAuthority || null },
      phase: ph, what_now: { notice: "Not open yet.", open: "Open: anyone can buy in.", finalize: "Closed with its minimum reached: anyone can finalize to open the pool.", claim: "Launched: buyers claim their tokens.", refund: "Refunds open: every buyer can take back 100%.", reclaimed: "Cancelled by its creator: buyers take their money back." }[ph],
      program: r.program, venue: VENUE_NAME[l.venue], launcher: l.launcher,
      window: { announced: iso(l.announced), opens: iso(l.start), closes: iso(l.end), refunds_from_if_not_finalized: iso(l.deadline), now: iso(now) },
      raise: { currency: q, raised: tok(l.raised, qd), minimum: tok(l.soft, qd), maximum: tok(l.hard, qd), at_maximum: l.terms.fill ? "stops: first come, first served" : "keeps taking; everyone is scaled down and the excess sent back", full: l.terms.fill ? LV.full(l) : false },
      price_if_closed_now: used > 0n ? `${(Number(used) / 10 ** qd) / (Number(l.tPresale) / 10 ** d)} ${q} per token` : null,
      split: { tokens_to_buyers: tok(l.tPresale, d), tokens_to_pool: tok(l.tPool, d), tokens_to_team: tok(l.tTeam, d), tokens_to_protocol: tok(l.tProtocol, d), raise_to_pool_pct: Number(l.poolBps) / 100, fee_pct: 5, fee_split: "half to the Lean Proofs treasury, half buys back $LEAN" },
      pool: { venue: VENUE_NAME[l.venue], trading_fee: l.venue === LV.AMM ? "1%" : l.venue === LV.CPMM ? (extra.tier ? `${extra.tier.fee / 10000}% (Raydium config ${l.terms.config})` : `Raydium config ${l.terms.config}`) : `${Number(l.terms.cliff) / 1e7}%${l.terms.periods ? ` at the open, falling to ${Number(BigInt(l.terms.cliff) - BigInt(l.terms.reduction) * BigInt(l.terms.periods)) / 1e7}% over ${l.terms.periods * Number(l.terms.period) / 60} minutes` : ""}${l.terms.dynamicFee ? ", plus Meteora's dynamic fee" : ""}${l.terms.collect ? ", fees collected in SOL only" : ""}`, lp, opened: l.state === L.FINALIZED ? iso(l.opened) : null },
      flags, not_covered: NOT_COVERED,
    };
  }
  async function readOne(c, a, wallet = null, receipts = []) {
    const read = readerOf(c, a.rpc), pin = pinOf(c);
    const r = await LV.readLaunch({ read, pin, address: key(a.presale, "presale"), wallet, receipts });
    r.name = LV.selfName(r.mintData); await LM.addMetaplexNames(read, [r]).catch(() => {});
    return { r, read, pin };
  }
  async function walletReceipts(c, a, wallet, presale) {
    const pin = pinOf(c), filters = presale ? L.receiptFilters(presale, wallet) : [{ dataSize: L.RECEIPT_SIZE }, { memcmp: { offset: 40, bytes: wallet } }];
    return (await Promise.all(pin.programs.map((p) => LV.scan(nodes(c, a.rpc), fetchFn, p.program, filters).catch(() => [])))).flat();
  }

  // ---- transactions: unsigned for the wallet, the fresh keys' signatures only
  async function assemble(c, a, wallet, ixs, signers = [], altAddress = null, what = "") {
    const read = readerOf(c, a.rpc);
    const alts = altAddress ? [await LV.readAlt({ read, pin: pinOf(c), address: altAddress })] : [];
    const { value: bh } = await rpcCall(c, a.rpc, "getLatestBlockhash", [{ commitment: "confirmed" }]);
    const msg = new TransactionMessage({ payerKey: new PublicKey(wallet), recentBlockhash: bh.blockhash, instructions: ixs.map(toIx) }).compileToV0Message(alts);
    const tx = new VersionedTransaction(msg); if (signers.length) tx.sign(signers);
    const b64 = Buffer.from(tx.serialize()).toString("base64");
    const keys = msg.staticAccountKeys.map(String), programs = [...new Set(msg.compiledInstructions.map((i) => keys[i.programIdIndex]))];
    const before = await rpcCall(c, a.rpc, "getBalance", [wallet, { commitment: "confirmed" }]).then((x) => x.value).catch(() => null);
    const sim = await rpcCall(c, a.rpc, "simulateTransaction", [b64, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed", accounts: { encoding: "base64", addresses: [wallet] } }]).then((x) => x.value).catch((e) => ({ err: `not simulated: ${clean(e)}` }));
    const after = sim?.accounts?.[0]?.lamports;
    return { what, cluster: c, transaction_base64: b64, version: 0, fee_payer: wallet, must_sign: [wallet], already_signed_by_fresh_keys: signers.map((s) => s.publicKey.toBase58()),
      programs, instructions: msg.compiledInstructions.length, last_valid_block_height: bh.lastValidBlockHeight, expires: "about a minute: rebuild if it lapses",
      simulation: { error: sim?.err ?? null, compute_units: sim?.unitsConsumed ?? null, wallet_sol_change: before != null && after != null ? sol(BigInt(after) - BigInt(before)) : null, logs_tail: (sim?.logs || []).slice(-6) },
      check_before_signing: CHECKLIST };
  }
  const W = (a) => key(a.wallet, "wallet");

  // ---- planning a presale (the wizard's rules; Announce checks every one again on chain)
  async function plan(a) {
    const c = cl(a), pin = pinOf(c), net = LV.netOf(c), read = readerOf(c, a.rpc), problems = [], wallet = a.wallet ? W(a) : null;
    const venue = VENUE[a.venue || "raydium"]; need(venue, "venue: raydium, meteora or lean_amm");
    need(pin.programs.some((p) => p.venue === venue), `no launch program for ${a.venue} on ${c}`);
    // the token
    let mint = a.mint || null, supply, decimals, create = null;
    if (mint) {
      key(mint, "mint"); const t = await LV.readToken({ read, mint, launcher: wallet });
      need(t.mint?.program, "mint: not a token mint on this cluster");
      supply = t.mint.supply; decimals = t.mint.decimals; problems.push(...(wallet ? t.problems : t.problems.filter((p) => !/wallet/.test(p))));
    } else {
      need(a.token?.name && a.token?.symbol && a.token?.supply, "give mint (an existing token) or token { name, symbol, supply[, decimals, uri] } to create one");
      decimals = Number(a.token.decimals ?? 6); supply = units(String(a.token.supply), decimals);
      create = { name: String(a.token.name), symbol: String(a.token.symbol), uri: String(a.token.uri || ""), decimals, supply };
      problems.push(...LM.problems({ program: "2022", ...create }));
    }
    // the split
    const teamPct = Number(a.team_pct ?? 0); need(teamPct >= 0 && teamPct <= 10, "team_pct: 0 to 10");
    const tb = BigInt(Math.round(teamPct * 100)), solved = LV.solveTable(supply, (supply * tb) / 10000n, 0n, 9500);
    if (!solved) problems.push("These shares leave nothing for buyers or the pool.");
    if (solved && solved.team > supply / 10n) problems.push("The team's share is more than a tenth of the supply once rounded: lower it a little.");
    if (solved && solved.team > 0n && !M.isKey(a.team_wallet)) problems.push("team_wallet: name the wallet the team's tokens vest to.");
    if (solved && solved.presale < L.MIN_PRESALE) problems.push("The supply is too small: buyers must get at least 1,000,000 base units.");
    const table = solved ? [[LV.PRESALE, solved.presale], [LV.POOL, solved.pool], ...(solved.team ? [[LV.TEAM, solved.team]] : [])] : [];
    // the raise
    need(a.min_sol != null && a.max_sol != null, "min_sol and max_sol: the presale's minimum and maximum, in SOL");
    const soft = units(String(a.min_sol), 9), hard = units(String(a.max_sol), 9);
    if (soft > hard) problems.push("min_sol is more than max_sol.");
    // the window (the cluster's clock)
    const clock = LV.clockTime((await read([LV.CLOCK]))[0]) ?? Math.floor(Date.now() / 1000);
    const start = a.opens_at ? Math.floor((/^\d+$/.test(String(a.opens_at)) ? Number(a.opens_at) * 1000 : Date.parse(a.opens_at)) / 1000) : Math.ceil((clock + net.notice + 1800) / 3600) * 3600;
    need(Number.isFinite(start), "opens_at: an ISO time or unix seconds");
    const end = start + Math.round(Number(a.duration_days ?? 3) * 86400);
    if (start < clock + net.notice + 120) problems.push(`opens_at: at least ${net.notice >= 3600 ? `${net.notice / 3600} hours` : `${net.notice} seconds`} after it is announced, plus two minutes' margin.`);
    if (start > clock + Number(L.MAX_DELAY) - 300) problems.push("opens_at: within 30 days.");
    if (!(end > start) || end - start > Number(L.MAX_LEN)) problems.push("duration_days: more than 0, at most 30.");
    // the pool and the LP
    const lpLock = venue === LV.AMM ? (a.lp_locked === false ? 1 : 2) : a.lp_locked === false ? 1 : 0;
    const lpDest = lpLock === 2 ? null : a.lp_to && a.lp_to !== "launcher" ? key(a.lp_to, "lp_to") : wallet;
    if (lpLock !== 2 && !lpDest) problems.push("Name the wallet (wallet or lp_to) that receives the LP's fee rights.");
    const terms = { fill: a.stop_at_max ? 1 : 0, lpLock, lpDest };
    let tier = null;
    if (venue === LV.CPMM) {
      const tiers = await LV.cpmmTiers({ read, pin, addresses: net.cpmmTiers.map(String) }), want = Math.round(Number(a.raydium_fee_pct ?? 0.25) * 10000);
      tier = tiers.find((t) => t.fee === want); if (!tier) problems.push(`raydium_fee_pct: one of ${tiers.map((t) => t.fee / 10000).join(", ")}`); else terms.config = tier.address;
    }
    if (venue === LV.DAMM) {
      const base = units(String(a.meteora_fee_pct ?? 1), 7); terms.cliff = base; terms.collect = a.fees_in_sol_only === false ? 0 : 1;
      if (a.anti_sniper) { const st = units(String(a.anti_sniper.start_pct), 7), mins = Math.floor(Number(a.anti_sniper.minutes)); if (!(st > base && mins >= 1 && mins <= 1440)) problems.push("anti_sniper: start_pct above the fee, minutes 1 to 1440."); else Object.assign(terms, { cliff: st, periods: mins, period: 60, reduction: (st - base) / BigInt(mins) }); }
      if (a.dynamic_fee) Object.assign(terms, { dynamicFee: 1, ...L.dynamicFeeTerms(base) });
    }
    if (!problems.length && L.checkPoolTerms(venue, terms)) problems.push("The pool settings are out of bounds: a Meteora fee from 0.01% to 10%, an anti-sniper fee starting at most at 50% and lasting at most a day.");
    const warnings = [];
    if (soft && L.treasuryCut(soft) < M.rent(0)) warnings.push("At min_sol the treasury's cut is below an empty account's rent: Finalize fails if the treasury account were ever empty then (it is funded today).");
    const draft = { v: 1, cluster: c, ...(create ? { tm: { mode: "new", name: create.name, symbol: create.symbol, uri: create.uri, decimals: String(decimals), supply: String(a.token.supply) } } : { mint }),
      teamPct: String(teamPct), team: a.team_wallet || "", soft: String(a.min_sol), hard: String(a.max_sol), venue, start, end, fill: terms.fill, lp: lpLock,
      lpTo: lpLock === 2 ? "me" : a.lp_to && a.lp_to !== "launcher" ? "other" : "me", lpOther: a.lp_to && a.lp_to !== "launcher" ? a.lp_to : "",
      tier: tier?.address || null, dfee: String(a.meteora_fee_pct ?? 1), anti: !!a.anti_sniper, aStart: String(a.anti_sniper?.start_pct ?? 25), aMin: String(a.anti_sniper?.minutes ?? 10), dyn: !!a.dynamic_fee, qOnly: a.fees_in_sol_only !== false };
    const link = `${c === "devnet" ? PROOFS + "/launch" : SITE}/new${c === "devnet" ? "/devnet" : ""}#draft=${Buffer.from(JSON.stringify(draft)).toString("base64url")}`;
    const summary = solved ? [
      `${create ? `A new token, ${create.name} (${create.symbol}), ${a.token.supply} supply, no mint or freeze authority, its name fixed for ever.` : `The token ${mint}.`}`,
      `Buyers get ${tok(solved.presale, decimals)} tokens, the pool ${tok(solved.pool, decimals)}${solved.team ? `, the team ${tok(solved.team, decimals)} vested over six months to ${a.team_wallet}` : ""}.`,
      `Open from ${iso(start)} to ${iso(end)}, minimum ${a.min_sol} SOL, maximum ${a.max_sol} SOL${terms.fill ? ", stopping at the maximum (first come, first served)" : " (above it everyone is scaled down and the excess sent back)"}. Below the minimum, everyone gets 100% back.`,
      `At launch 95% of the raise goes into a new ${a.venue || "raydium"} pool with the pool's tokens; 5% is the fee.`,
      `The LP is ${lpLock === 2 ? "burned" : lpLock === 0 ? `locked for ever; its trading fees go to ${lpDest}` : `sent UNLOCKED to ${lpDest}, who can withdraw the liquidity`}.`] : [];
    return { ok: !problems.length, problems, warnings, cluster: c, summary, review_and_sign_link: link, link_note: "Opens the launch wizard filled in with these terms: the person checks every step and signs with their own wallet.",
      _built: { venue, pin, read, wallet, mint, create, decimals, supply, solved, table, soft, hard, start, end, terms, team: solved?.team ? a.team_wallet : LV.NO_TEAM, burn: solved?.burn || 0n } };
  }

  // ------------------------------------------------------------------ the tools
  const T = [];
  const tool = (name, description, properties, required, run) => T.push({ name, description, inputSchema: { type: "object", properties, required, additionalProperties: false }, run });
  const P = {
    cluster: { type: "string", enum: ["mainnet-beta", "devnet"], description: "Default mainnet-beta (real money). devnet: test tokens." },
    rpc: { type: "string", description: "Optional: your own node's https URL, so the reads do not rely on this server's nodes." },
    presale: { type: "string", description: "The presale's (launch account's) address." },
    wallet: { type: "string", description: "The wallet that will sign and pay. Its key never comes here." },
  };

  tool("about", "What Lean Launch is, how a presale works, what is proven and what you should check yourself. Start here.", { cluster: P.cluster }, [], async (a) => {
    const c = cl(a), pin = pinOf(c);
    return { what: "Fair presales on Solana run by a frozen program written in Lean. Every term is fixed at Announce (at least a day before it opens); everyone pays one price; at Finalize exactly 5% is the fee and the rest of the raise goes with the pool's tokens into a new pool on Raydium CPMM, Meteora DAMM v2 or the Lean AMM; the LP is locked (its trading fees to a named wallet) or burned; if the minimum is missed every buyer takes back 100%.",
      site: SITE, docs: `${SITE}/agents`, programs: pin.programs.map((p) => ({ venue: VENUE_NAME[p.venue], program: p.program, build_sha256: p.build, size: p.size })), lookup_table: pin.alt,
      server_rules: "This server holds no wallet key, signs only with fresh one-use account keys it made for that transaction, and sends nothing. You sign as the wallet after your own checks.",
      check_before_signing: CHECKLIST, not_covered: NOT_COVERED };
  });
  tool("list_presales", "Every presale of the pinned launch programs, read from the chain: phase, raise against its minimum and maximum, venue, LP, flags.", { cluster: P.cluster, phase: { type: "string", enum: PHASES }, rpc: P.rpc }, [], async (a) => {
    const c = cl(a), pin = pinOf(c), read = readerOf(c, a.rpc);
    const addrs = [...new Set((await Promise.all(pin.programs.map((p) => LV.scan(nodes(c, a.rpc), fetchFn, p.program, L.launchFilters())))).flat())];
    const got = addrs.length ? await LV.readLaunches({ read, pin, addresses: addrs }) : [];
    const ok = got.filter((r) => !r.error); for (const r of ok) r.name = LV.selfName(r.mintData); await LM.addMetaplexNames(read, ok).catch(() => {});
    const out = ok.map((r) => facts(r, c)).filter((f) => !a.phase || f.phase === a.phase)
      .map((f) => ({ presale: f.presale, token: f.token.name ? `${f.token.name} (${f.token.symbol})` : f.token.mint, phase: f.phase, raised: `${f.raise.raised} / min ${f.raise.minimum} / max ${f.raise.maximum} ${f.raise.currency}`, opens: f.window.opens, closes: f.window.closes, venue: f.venue, lp: f.pool.lp, flags: f.flags.length, page: f.page }));
    return { cluster: c, count: out.length, presales: out, unreadable: got.filter((r) => r.error).length };
  });
  tool("check_presale", "Everything about one presale, read from the chain now: its terms in plain words, phase, the raise, price so far, where the money and the LP go, its program frozen and of the published build, the mint's powers, red flags and what is not covered. Facts, not a verdict.", { presale: P.presale, cluster: P.cluster, rpc: P.rpc }, ["presale"], async (a) => {
    const c = cl(a), { r, read } = await readOne(c, a), pin = pinOf(c);
    const prog = pin.programs.find((p) => p.program === r.program), b = await LV.checkBuild({ read, prog });
    const f = facts(r, c, { tier: await tierOf(c, read, r.l) });
    const checks = [
      { check: "launch program frozen (no upgrade authority)", ok: !!b.frozen },
      { check: "launch program bytes are the published build", ok: b.match === true, build_sha256: prog.build },
      { check: "mint has no mint authority", ok: !r.mint.mintAuthority || (r.l.mintMode === 1 && r.mint.mintAuthority === r.auth), note: r.l.mintMode ? "handed to the pinned protocol at Finalize" : undefined },
      { check: "mint has no freeze authority", ok: !r.mint.freezeAuthority },
      { check: "the whole supply is in the launch's vault (before Finalize) ", ok: r.l.state === L.FINALIZED || BigInt(r.vault.amount) >= r.l.tPresale + r.l.tPool + r.l.tTeam + r.l.tProtocol },
      { check: "LP locked or burned", ok: r.l.terms.lpLock !== 1 },
      { check: "no protocol program receives part of it", ok: !r.l.protocol },
      { check: "at least a day's notice before it opened", ok: r.l.start - r.l.announced >= LV.netOf(c).notice },
    ];
    return { ...f, checks, proofs: `call proof_status; replay with replay_proofs` };
  });
  tool("check_programs", "The pinned launch programs (one per venue), read now: frozen or not, and whether their bytes on chain are the published build.", { cluster: P.cluster, rpc: P.rpc }, [], async (a) => {
    const c = cl(a), read = readerOf(c, a.rpc);
    return { cluster: c, programs: await Promise.all(pinOf(c).programs.map(async (p) => { const b = await LV.checkBuild({ read, prog: p }); return { venue: VENUE_NAME[p.venue], program: p.program, frozen: !!b.frozen, upgrade_authority: b.authority || null, published_build_sha256: p.build, size: p.size, bytes_match_build: b.match, proofs_page: `${PROOFS}/p/${p.program}${c === "devnet" ? "/devnet" : ""}` }; })) };
  });
  tool("proof_status", "The Fair Presale Standard's rules (slots), the Lean theorem behind each, and what is proven today and what is not.", {}, [], async () => ({
    standard: "Fair Presale Standard v1 (lean-launch standard/FairPresale/Standard.lean)",
    status: "Announce, Contribute, Claim, Refund, Reclaim and TeamClaim are proven of the program's Lean source on Lean's three standard axioms. Finalize and LockLp (the pool, the fee, the LP) are tested but NOT proven yet: the slots that depend on them hold only for the other instructions. Nothing is proven of the deployed bytes yet; they are compiled from that source and tested.",
    slots: SLOTS.map(([id, name, statement, theorem]) => ({ id, name, statement, theorem })),
    checked_records: `${PROOFS}: a slot counts as checked only from the checker's signed record; none is recorded yet.`,
  }));
  tool("replay_proofs", "The exact commands to rebuild the launch program, check it is the deployed build, and replay every proof yourself with Lean's kernel and a second independent kernel. One honest replay is enough.", { cluster: P.cluster }, [], async (a) => {
    const c = cl(a);
    return { steps: [
      { do: "Get the source at the deployed commit", run: ["git clone https://github.com/Lean-Client/lean-launch && cd lean-launch"], note: "If this repository is not public yet, ask the operator; the published build hashes below still let you check the chain." },
      { do: "The toolchain", run: ["cat lean-toolchain   # Lean 4 version pinned", "lake exe cache get || true"] },
      { do: "The program's bytes are the published build", run: ["make check-built   # the Lean definitions compile to build/*.so; sha256sum -c build/SHA256SUMS"], published: pinOf(c).programs.map((p) => ({ venue: VENUE_NAME[p.venue], program: p.program, sha256: p.build, size: p.size })) },
      { do: "Dump the deployed program and compare", run: pinOf(c).programs.map((p) => `solana program dump -u ${c === "devnet" ? "d" : "m"} ${p.program} ${VENUE_NAME[p.venue]}.so && head -c ${p.size} ${VENUE_NAME[p.venue]}.so | sha256sum   # expect ${p.build}`) },
      { do: "Build the proofs and list their axioms", run: ["lake build LeanLaunch", "lake env lean scripts/Axioms.lean   # each theorem: propext, Classical.choice, Quot.sound only"] },
      { do: "Re-check with independent kernels", run: ["lake env lean4export LeanLaunch.Proofs > slots.export", "leanchecker --from-export slots.export", "nanoda_bin slots.export"] },
    ], cost: "a few CPU-hours and ~20 GB of memory for the proofs; minutes for the build and hash checks" };
  });
  tool("my_presales", "A wallet's presales: the ones it bought into (its open receipts) and the ones it launched, with what it can do now.", { wallet: P.wallet, cluster: P.cluster, rpc: P.rpc }, ["wallet"], async (a) => {
    const c = cl(a), w = W(a), read = readerOf(c, a.rpc), keys = await walletReceipts(c, a, w), accs = keys.length ? await read(keys) : [], by = new Map();
    accs.forEach((x, i) => { const rc = x && L.decodeReceipt(x.data, keys[i]); if (rc && rc.contributor.toBase58() === w) { const k = rc.launch.toBase58(); by.set(k, (by.get(k) || 0n) + rc.amount); } });
    const out = [];
    for (const [p, amt] of by) { try { const { r } = await readOne(c, { ...a, presale: p }); const f = facts(r, c); out.push({ presale: p, token: f.token.name || f.token.mint, phase: f.phase, put_in_sol: sol(amt), next: { claim: "build_claim", refund: "build_refund", reclaimed: "build_refund", finalize: "build_finalize (anyone), then build_claim", open: "build_buy to add more" }[f.phase] || null }); } catch (e) { out.push({ presale: p, error: clean(e) }); } }
    return { wallet: w, cluster: c, bought_into: out };
  });

  tool("build_buy", "An unsigned transaction for the wallet to buy into an open presale (Contribute), with its simulation. amount_sol in SOL. On a stop-at-max presale only what fits is taken.", { presale: P.presale, wallet: P.wallet, amount_sol: { type: "number" }, cluster: P.cluster, rpc: P.rpc }, ["presale", "wallet", "amount_sol"], async (a) => {
    const c = cl(a), w = W(a), mine = await walletReceipts(c, a, w, a.presale), read = readerOf(c, a.rpc);
    const r0 = await LV.readLaunch({ read, pin: pinOf(c), address: a.presale, wallet: w, receipts: mine }), existing = r0.receipts[0]?.address || null, rc = existing ? null : Keypair.generate();
    const amount = units(String(a.amount_sol), 9), t = await LV.contributeTx({ read, pin: pinOf(c), address: a.presale, wallet: w, amount, receipt: rc?.publicKey.toBase58(), existing });
    const take = LV.takes(t.read.l, amount);
    return { ...(await assemble(c, a, w, t.ixs, rc ? [rc] : [], null, `Buy into ${a.presale} with ${a.amount_sol} SOL${take !== amount ? ` (only ${sol(take)} SOL fits under the maximum)` : ""}`)), receipt: existing || rc.publicKey.toBase58() };
  });
  const perReceipt = (kind) => async (a) => {
    const c = cl(a), w = W(a), read = readerOf(c, a.rpc), mine = await walletReceipts(c, a, w, a.presale), r = await LV.readLaunch({ read, pin: pinOf(c), address: key(a.presale, "presale"), wallet: w, receipts: mine });
    need(r.receipts.length, "This wallet has no open receipt in this presale.");
    const out = [];
    for (const x of r.receipts) { const t = await (kind === "claim" ? LV.claimTx : LV.refundTx)({ read, pin: pinOf(c), address: a.presale, wallet: w, receipt: x.address }); out.push(await assemble(c, a, w, t.ixs, [], null, `${kind === "claim" ? "Claim tokens" : "Refund"} of receipt ${x.address} (${sol(x.r.amount)} SOL put in)`)); }
    return { transactions: out };
  };
  tool("build_claim", "Unsigned transactions (one per receipt) for the wallet to claim its tokens from a launched presale.", { presale: P.presale, wallet: P.wallet, cluster: P.cluster, rpc: P.rpc }, ["presale", "wallet"], perReceipt("claim"));
  tool("build_refund", "Unsigned transactions (one per receipt) for the wallet to take back 100% of what it put in, when refunds are open.", { presale: P.presale, wallet: P.wallet, cluster: P.cluster, rpc: P.rpc }, ["presale", "wallet"], perReceipt("refund"));
  tool("build_finalize", "Unsigned transaction(s) for anyone to finalize a closed presale that reached its minimum: opens the pool and settles the LP. Raydium and Meteora presales; the wallet lends 1 SOL that comes back in the same transaction. A Lean AMM presale is finalized from its page.", { presale: P.presale, wallet: P.wallet, cluster: P.cluster, rpc: P.rpc }, ["presale", "wallet"], async (a) => {
    const c = cl(a), w = W(a), read = readerOf(c, a.rpc), pin = pinOf(c), alt = await LV.readAlt({ read, pin, address: pin.alt });
    const t = await LV.finalizeTx({ read, pin, address: key(a.presale, "presale"), wallet: w, alt });
    need(t.read.l.venue !== LV.AMM, `A Lean AMM presale is finalized in two steps from its page: ${SITE}/${a.presale}`);
    const out = [await assemble(c, a, w, t.ixs, t.signers, pin.alt, "Finalize: open the pool")];
    if (t.later) out.push({ note: "after the first lands, call build_lock_lp (the LP lock did not fit in one transaction)" });
    return { transactions: out };
  });
  tool("build_lock_lp", "Unsigned transaction for anyone to lock (or send) a finalized Raydium presale's LP, when Finalize's lock did not go in the same transaction.", { presale: P.presale, wallet: P.wallet, cluster: P.cluster, rpc: P.rpc }, ["presale", "wallet"], async (a) => {
    const c = cl(a), w = W(a), t = await LV.lockLpTx({ read: readerOf(c, a.rpc), pin: pinOf(c), address: key(a.presale, "presale"), wallet: w });
    return assemble(c, a, w, t.ixs, t.signers, null, "Lock the LP");
  });
  tool("build_claim_fees", "Unsigned transaction for the wallet holding a launched presale's fee key (Raydium) or position NFT (Meteora) to claim the pool's trading fees.", { presale: P.presale, wallet: P.wallet, cluster: P.cluster, rpc: P.rpc }, ["presale", "wallet"], async (a) => {
    const c = cl(a), w = W(a), t = await LV.feesTx({ read: readerOf(c, a.rpc), pin: pinOf(c), address: key(a.presale, "presale"), wallet: w });
    return assemble(c, a, w, t.ixs, [], null, "Claim the pool's trading fees");
  });

  const planProps = { cluster: P.cluster, rpc: P.rpc, wallet: { type: "string", description: "The launcher's wallet: holds the token's whole supply, signs Announce. Optional for plan_presale." },
    mint: { type: "string", description: "An existing token's mint (the wallet must hold its whole supply). Or give token." },
    token: { type: "object", description: "A new token to create first: { name (≤32), symbol (≤10), supply (whole tokens), decimals (default 6), uri (optional metadata JSON URL) }. Token-2022, no mint or freeze authority, name fixed.", properties: { name: { type: "string" }, symbol: { type: "string" }, supply: { type: ["string", "number"] }, decimals: { type: "number" }, uri: { type: "string" } } },
    venue: { type: "string", enum: ["raydium", "meteora", "lean_amm"], description: "Where it trades. Default raydium." },
    min_sol: { type: ["number", "string"], description: "The minimum raise in SOL: below it, everyone is refunded." }, max_sol: { type: ["number", "string"], description: "The maximum raise in SOL." },
    stop_at_max: { type: "boolean", description: "true: stop taking money at the maximum (first come, first served). Default false: everyone is scaled down." },
    opens_at: { type: ["string", "number"], description: "ISO time or unix seconds; at least a day after Announce. Default: the earliest, on the hour." }, duration_days: { type: "number", description: "Default 3, at most 30." },
    team_pct: { type: "number", description: "0 to 10 (% of the supply), vested over six months. Default 0." }, team_wallet: { type: "string" },
    raydium_fee_pct: { type: "number", description: "Raydium fee tier, e.g. 0.25 (default), 1, 2, 4." },
    meteora_fee_pct: { type: "number", description: "Meteora trading fee, 0.01 to 10 (default 1)." }, anti_sniper: { type: "object", description: "Meteora: { start_pct, minutes }: a higher fee at the open falling to meteora_fee_pct.", properties: { start_pct: { type: "number" }, minutes: { type: "number" } } },
    dynamic_fee: { type: "boolean" }, fees_in_sol_only: { type: "boolean", description: "Meteora: collect fees in SOL only (default true)." },
    lp_locked: { type: "boolean", description: "Default true: the LP is locked for ever (Raydium, Meteora) or burned (Lean AMM). false: sent unlocked (shown in red everywhere)." },
    lp_to: { type: "string", description: "Who gets the LP's trading fees: 'launcher' (default, the wallet) or another address." } };
  tool("plan_presale", "Check a presale's terms for someone and get a plain-words summary plus a link that opens the launch wizard already filled in, for the person to review and sign with their own wallet. Sends nothing.", planProps, ["min_sol", "max_sol"], async (a) => { const p = await plan(a); delete p._built; return p; });
  tool("build_create_token", "An unsigned transaction for the wallet to create a new token (Token-2022, whole supply to the wallet, no mint or freeze authority, name fixed for ever), ready to launch.", { wallet: P.wallet, name: { type: "string" }, symbol: { type: "string" }, supply: { type: ["string", "number"] }, decimals: { type: "number" }, uri: { type: "string" }, token_program: { type: "string", enum: ["token-2022", "spl"], description: "Default token-2022 (name on the mint); spl: SPL Token with a Metaplex name." }, cluster: P.cluster, rpc: P.rpc }, ["wallet", "name", "symbol", "supply"], async (a) => {
    const c = cl(a), w = W(a), d = Number(a.decimals ?? 6), mint = Keypair.generate();
    const t = LM.createToken({ launcher: w, mint: mint.publicKey.toBase58(), program: a.token_program === "spl" ? "spl" : "2022", name: String(a.name), symbol: String(a.symbol), uri: String(a.uri || ""), decimals: d, supply: units(String(a.supply), d) });
    return { ...(await assemble(c, a, w, t.ixs, [mint], null, `Create ${a.name} (${a.symbol})`)), mint: mint.publicKey.toBase58(), next: "after it lands, plan_presale / build_announce with this mint" };
  });
  tool("build_announce", "An unsigned Announce for the launcher's wallet: moves the token's whole supply into the presale's vault and fixes every term for ever. Same inputs as plan_presale (mint required: create the token first). Check the summary with the person first: nothing can be changed after it lands.", planProps, ["wallet", "mint", "min_sol", "max_sol"], async (a) => {
    const p = await plan(a); need(p.ok, `Not announceable: ${p.problems.join(" ")}`);
    const b = p._built, launch = Keypair.generate(), c = p.cluster;
    const t = await LV.announceTx({ read: b.read, pin: b.pin, venue: b.venue, launcher: b.wallet, launch: launch.publicKey.toBase58(), mint: b.mint,
      t: { quote: LV.SOL, start: b.start, end: b.end, soft: b.soft, hard: b.hard, bps: 9500, table: b.table, team: b.team, protocol: null, burn: b.burn, terms: b.terms } });
    return { ...(await assemble(c, a, b.wallet, t.ixs, [launch], null, "Announce the presale")), presale: launch.publicKey.toBase58(), summary: p.summary, page: `${c === "devnet" ? PROOFS + "/launch" : SITE}/${launch.publicKey.toBase58()}${c === "devnet" ? "/devnet" : ""}` };
  });

  const byName = new Map(T.map((t) => [t.name, t]));
  return {
    list: () => T.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
    async call(name, args = {}) {
      const t = byName.get(name); if (!t) return { isError: true, content: [{ type: "text", text: `no tool ${name}` }] };
      try { const out = await t.run(args || {}); return { content: [{ type: "text", text: JSON.stringify(out, (k, v) => (typeof v === "bigint" ? v.toString() : v), 2) }] }; }
      catch (e) { return { isError: true, content: [{ type: "text", text: clean(e) }] }; }
    },
  };
}

/** One MCP JSON-RPC message → its answer (null for a notification). Stateless: the same for stdio and HTTP. */
export async function handleMcp(tools, msg) {
  const { id, method, params } = msg || {}, ok = (result) => ({ jsonrpc: "2.0", id, result });
  if (id === undefined || id === null) return null;
  if (method === "initialize") return ok({ protocolVersion: params?.protocolVersion || "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "lean-launch", version: "1.0.0" },
    instructions: "Lean Launch: fair presales on Solana by a frozen Lean program. Call `about` first. Read and check presales (list_presales, check_presale, check_programs, proof_status, replay_proofs); build unsigned transactions for a wallet you control or a person approves (build_buy, build_claim, build_refund, build_finalize, build_claim_fees, build_create_token, build_announce); or hand a person a filled-in wizard link (plan_presale). This server never holds keys and never sends. Decode and simulate every transaction yourself before signing (check_before_signing)." });
  if (method === "ping") return ok({});
  if (method === "tools/list") return ok({ tools: tools.list() });
  if (method === "tools/call") return ok(await tools.call(params?.name, params?.arguments));
  return { jsonrpc: "2.0", id, error: { code: -32601, message: `no method ${method}` } };
}
