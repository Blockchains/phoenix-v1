// Sol.College Devnet app for Phoenix (phoenix-v1). Every instruction goes to Sol.College's own deployment of the program;
// the order book, seats and free balances are decoded from the market account on every refresh.
import "./polyfill";
import "./style.css";
import { Connection, PublicKey, Transaction, TransactionInstruction, ComputeBudgetProgram, SystemProgram } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, createSyncNativeInstruction, createCloseAccountInstruction, NATIVE_MINT } from "@solana/spl-token";
import { getWallets } from "@wallet-standard/app";
import bs58 from "bs58";
import * as P from "../../lib/phoenix.mjs";
import D from "./deployment.json";

const { sdk } = P;
const RPC = "https://api.devnet.solana.com", CHAIN = "solana:devnet";
const conn = new Connection(RPC, "confirmed");
const m = P.marketCtx(D), USDC = m.quoteMint, WSOL = NATIVE_MINT;
const EXPLORER = (k: string, t = "address") => "https://explorer.solana.com/" + t + "/" + k + "?cluster=devnet";
const $ = (id: string) => document.getElementById(id)!;
const tid = (t: string) => document.querySelector('[data-testid="' + t + '"]') as HTMLElement;
const short = (s: string) => s.slice(0, 4) + "…" + s.slice(-4);
// market units: base lot 0.001 SOL, quote lot 0.00001 scUSDC (10 atoms), tick 0.01 scUSDC per SOL
const LOTS_PER_SOL = 1000, QLOTS_PER_USDC = 100000, TICK = 0.01;

let me: PublicKey | null = null, wallet: any = null, account: any = null, sell = true, bidSide = true;
let md: any = null, book: any = { bids: [], asks: [] }, bal = { sol: 0, usdc: 0 }, seat: any = null, orders: any[] = [], ts: any = null;

function parse(str: string, dec: number): number | null {
  const t = str.trim(); if (!/^\d*\.?\d*$/.test(t) || t === "" || t === ".") return null;
  const d = t.split(".")[1] || ""; if (d.length > dec) return null; const v = Number(t); return v > 0 ? v : null;
}
const f = (v: number, d = 4) => v.toLocaleString("en-US", { maximumFractionDigits: d });
const tokenBal = async (a: PublicKey) => { try { return Number((await conn.getTokenAccountBalance(a)).value.uiAmount || 0); } catch { return 0; } };
const feeBps = () => (md ? Number(md.takerFeeBps) : 10);

async function loadMarket() {
  const info = await conn.getAccountInfo(m.market); if (!info) throw new Error("market account not found");
  md = P.decodeMarket(info.data); book = P.ladder(md, 8);
  const bb = book.bids[0], ba = book.asks[0];
  tid("best-bid").textContent = bb ? f(bb.price, 2) + " · " + f(bb.size, 3) + " SOL" : "none";
  tid("best-ask").textContent = ba ? f(ba.price, 2) + " · " + f(ba.size, 3) + " SOL" : "none";
  tid("spread").textContent = bb && ba ? f(ba.price - bb.price, 2) + " scUSDC" : "n/a";
  tid("fee").textContent = feeBps() / 100 + "% of the quote, paid by the taker";
  tid("seats").textContent = md.traders.size + " of 128";
  const rows = [...book.asks.slice().reverse().map((l: any) => '<tr class="ask"><td>' + l.price.toFixed(2) + "</td><td>" + f(l.size, 3) + "</td><td>ask</td></tr>"),
    ...book.bids.map((l: any) => '<tr class="bid"><td>' + l.price.toFixed(2) + "</td><td>" + f(l.size, 3) + "</td><td>bid</td></tr>")];
  $("book").innerHTML = rows.join("") || '<tr><td colspan="3">The book is empty.</td></tr>';
}
async function loadWallet() {
  if (!me) return;
  const [lam, usdc, seatInfo] = await Promise.all([conn.getBalance(me), tokenBal(P.ata(me, USDC)), conn.getAccountInfo(P.seatPda(m.market, me))]);
  bal = { sol: lam / 1e9, usdc }; tid("wallet").textContent = me.toBase58(); tid("bal-sol").textContent = f(bal.sol, 9); tid("bal-usdc").textContent = f(usdc, 6);
  seat = seatInfo ? P.decodeSeat(seatInfo.data) : null; ts = P.traderState(md, me); orders = P.ordersOf(md, me);
  const st = !seat ? "No seat yet." : seat.approvalStatus === 1 ? "Approved: you can place resting orders." : seat.approvalStatus === 0 ? "Requested, waiting for the market authority to approve it." : "Retired.";
  tid("seat-status").textContent = st; $("request-seat").hidden = !!seat;
  $("order-card").hidden = !(seat && seat.approvalStatus === 1); $("funds-card").hidden = !ts;
  if (ts) {
    tid("free-sol").textContent = f(ts.baseLotsFree / LOTS_PER_SOL, 3) + " · " + f(ts.baseLotsLocked / LOTS_PER_SOL, 3);
    tid("free-usdc").textContent = f(ts.quoteLotsFree / QLOTS_PER_USDC, 5) + " · " + f(ts.quoteLotsLocked / QLOTS_PER_USDC, 5);
  }
  renderOrders();
}
const refresh = async () => { await loadMarket(); await loadWallet(); quote(); loQuote(); };

// Walk the book: sells hit bids, buys lift asks. Phoenix takes the taker fee in scUSDC.
function walk(sellSol: boolean, amount: number) {
  const fee = feeBps() / 10000; let got = 0, left = amount, worst = 0;
  if (sellSol) { for (const l of book.bids) { const q = Math.min(left, l.size); got += q * l.price; left -= q; worst = l.price; if (left <= 1e-12) break; } return { out: got * (1 - fee), filled: amount - left, worst }; }
  let budget = amount / (1 + fee);
  for (const l of book.asks) { const cost = l.size * l.price; if (cost <= budget) { got += l.size; budget -= cost; } else { got += budget / l.price; budget = 0; } worst = l.price; if (budget <= 1e-9) break; }
  return { out: got, filled: amount - budget * (1 + fee), worst };
}
let swapQ: any = null;
function quote() {
  const el = $("quote"), amt = parse(($("swap-amt") as HTMLInputElement).value, sell ? 3 : 5);
  swapQ = null; if (!amt) { el.textContent = "Enter an amount to see the fill against the book."; return; }
  const w = walk(sell, amt);
  if (w.filled + 1e-9 < amt) { el.textContent = "The book only has liquidity for " + f(w.filled, 4) + (sell ? " SOL" : " scUSDC") + " of that."; return; }
  swapQ = { amt, out: w.out, min: w.out * 0.99 };
  el.textContent = sell ? "You receive about " + f(w.out, 4) + " scUSDC (at least " + f(swapQ.min, 4) + "), worst price " + w.worst.toFixed(2) + "." : "You receive about " + f(w.out, 3) + " SOL (at least " + f(swapQ.min, 3) + "), worst price " + w.worst.toFixed(2) + ".";
}
function loQuote() {
  const el = $("lo-quote"), price = parse(($("lo-price") as HTMLInputElement).value, 2), size = parse(($("lo-size") as HTMLInputElement).value, 3);
  if (!price || !size) { el.textContent = "Enter a price (2 decimals) and a size (3 decimals)."; return null; }
  const crosses = bidSide ? book.asks[0] && price >= book.asks[0].price : book.bids[0] && price <= book.bids[0].price;
  el.textContent = (bidSide ? "Locks " + f(price * size, 5) + " scUSDC" : "Locks " + f(size, 3) + " SOL") + (crosses ? ". This price crosses the book, so part of it trades now as a taker." : ". It rests on the book until someone trades against it.");
  return { price, size };
}
function renderOrders() {
  const el = $("orders"); if (!orders.length) { el.innerHTML = '<p class="small">No open orders.</p>'; return; }
  el.innerHTML = ""; for (const o of orders) {
    const d = document.createElement("div"); d.className = "pos";
    d.innerHTML = '<dl class="grid"><dt>Side</dt><dd class="mono">' + o.side + '</dd><dt>Price</dt><dd class="mono">' + (o.priceInTicks * TICK).toFixed(2) + '</dd><dt>Size</dt><dd class="mono" data-testid="order-size">' + f(o.lots / LOTS_PER_SOL, 3) + ' SOL</dd></dl><div class="row"><button class="btn alt" data-act="half">Reduce by half</button><button class="btn" data-act="cancel">Cancel</button></div>';
    (d.querySelector('[data-act="half"]') as HTMLButtonElement).onclick = () => reduce(o);
    (d.querySelector('[data-act="cancel"]') as HTMLButtonElement).onclick = () => cancel(o);
    el.appendChild(d);
  }
}

// ---------- sending ----------
function status(html: string, cls = "") { const s = $("status"); s.className = "break small " + cls; s.innerHTML = html; }
function setBusy(b: boolean) { document.querySelectorAll("main button.btn").forEach((x) => { if ((x as HTMLButtonElement).id !== "connect") (x as HTMLButtonElement).disabled = b; }); }
async function sendIxs(label: string, ixs: TransactionInstruction[]) {
  if (!me) return; setBusy(true);
  try {
    const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }), ...ixs);
    tx.feePayer = me; tx.recentBlockhash = (await conn.getLatestBlockhash()).blockhash;
    const sim = await conn.simulateTransaction(tx);
    if (sim.value.err) { const logs = sim.value.logs || []; const why = logs.filter((l) => /Program log: (?!PhoenixInstruction|Discriminant)/.test(l)).pop() || logs.filter((l) => /failed/.test(l)).pop() || JSON.stringify(sim.value.err); throw new Error(why.replace("Program log: ", "").split("\n")[0]); }
    const bytes = tx.serialize({ requireAllSignatures: false, verifySignatures: false });
    status(label + ": waiting for wallet…");
    let sig: string; const st = wallet.features["solana:signTransaction"];
    if (st) { const [{ signedTransaction }] = await st.signTransaction({ account, chain: CHAIN, transaction: bytes }); sig = await conn.sendRawTransaction(signedTransaction, { skipPreflight: true }); }
    else { const [{ signature }] = await wallet.features["solana:signAndSendTransaction"].signAndSendTransaction({ account, chain: CHAIN, transaction: bytes }); sig = bs58.encode(signature); }
    status(label + ': sent, confirming… <a href="' + EXPLORER(sig, "tx") + '" target="_blank" rel="noopener">/tx/' + short(sig) + "</a>");
    const r = await conn.confirmTransaction(sig, "confirmed"); if (r.value.err) throw new Error("transaction failed: " + JSON.stringify(r.value.err));
    status(label + ' confirmed · <a href="' + EXPLORER(sig, "tx") + '" target="_blank" rel="noopener">/tx/' + sig + "</a>", "ok");
    await refresh();
  } catch (e: any) { status(label + " failed: " + String(e?.message || e).slice(0, 240), "err"); }
  finally { setBusy(false); }
}
const wsolAta = () => createAssociatedTokenAccountIdempotentInstruction(me!, P.ata(me!, WSOL), me!, WSOL);
const usdcAta = () => createAssociatedTokenAccountIdempotentInstruction(me!, P.ata(me!, USDC), me!, USDC);
const wrap = (sol: number) => [wsolAta(), SystemProgram.transfer({ fromPubkey: me!, toPubkey: P.ata(me!, WSOL), lamports: Math.round(sol * 1e9) }), createSyncNativeInstruction(P.ata(me!, WSOL))];
const unwrap = () => createCloseAccountInstruction(P.ata(me!, WSOL), me!, me!);
const ioc = (o: any) => ({ __kind: "ImmediateOrCancel", priceInTicks: null, numBaseLots: 0, numQuoteLots: 0, minBaseLotsToFill: 0, minQuoteLotsToFill: 0, selfTradeBehavior: sdk.SelfTradeBehavior.Abort, matchLimit: null, clientOrderId: 0, useOnlyDepositedFunds: false, lastValidSlot: null, lastValidUnixTimestampInSeconds: null, ...o });

async function doSwap() {
  if (!me) return; await loadMarket(); quote();
  if (!swapQ) { status("Enter a swap amount the book can fill.", "err"); return; }
  if (sell ? swapQ.amt > bal.sol - 0.01 : swapQ.amt > bal.usdc) { status("Not enough " + (sell ? "SOL" : "scUSDC") + " for that swap.", "err"); return; }
  if (sell) await sendIxs("Sell " + swapQ.amt + " SOL", [...wrap(swapQ.amt), usdcAta(), P.swapIx(m, me, ioc({ side: sdk.Side.Ask, numBaseLots: Math.round(swapQ.amt * LOTS_PER_SOL), minQuoteLotsToFill: Math.floor(swapQ.min * QLOTS_PER_USDC) })), unwrap()]);
  else await sendIxs("Buy SOL with " + swapQ.amt + " scUSDC", [wsolAta(), usdcAta(), P.swapIx(m, me, ioc({ side: sdk.Side.Bid, numQuoteLots: Math.round(swapQ.amt * QLOTS_PER_USDC), minBaseLotsToFill: Math.floor(swapQ.min * LOTS_PER_SOL) })), unwrap()]);
}
async function requestSeat() { await sendIxs("Request a seat", [P.requestSeatIx(m, me!)]); }
async function place() {
  if (!me) return; await loadMarket(); const q = loQuote(); if (!q) { status("Enter a price (2 decimals) and a size (3 decimals).", "err"); return; }
  if (bidSide ? q.price * q.size > bal.usdc : q.size > bal.sol - 0.01) { status("Not enough " + (bidSide ? "scUSDC" : "SOL") + " for that order.", "err"); return; }
  const post = ($("lo-post") as HTMLInputElement).checked, side = bidSide ? sdk.Side.Bid : sdk.Side.Ask, priceInTicks = Math.round(q.price / TICK), numBaseLots = Math.round(q.size * LOTS_PER_SOL);
  const packet = post ? { __kind: "PostOnly", side, priceInTicks, numBaseLots, clientOrderId: Date.now(), rejectPostOnly: true, useOnlyDepositedFunds: false, lastValidSlot: null, lastValidUnixTimestampInSeconds: null, failSilentlyOnInsufficientFunds: false }
    : { __kind: "Limit", side, priceInTicks, numBaseLots, selfTradeBehavior: sdk.SelfTradeBehavior.CancelProvide, matchLimit: null, clientOrderId: Date.now(), useOnlyDepositedFunds: false, lastValidSlot: null, lastValidUnixTimestampInSeconds: null, failSilentlyOnInsufficientFunds: false };
  const ixs = [...(bidSide ? [wsolAta()] : wrap(q.size)), usdcAta(), P.placeLimitIx(m, me, packet), unwrap()];
  await sendIxs((post ? "Post-only " : "Limit ") + (bidSide ? "bid " : "ask ") + q.size + " SOL at " + q.price.toFixed(2), ixs);
}
async function reduce(o: any) {
  const half = Math.floor(o.lots / 2); if (half < 1) { status("This order is one lot; cancel it instead.", "err"); return; }
  await sendIxs("Reduce " + o.side + " at " + (o.priceInTicks * TICK).toFixed(2) + " by " + half / LOTS_PER_SOL + " SOL", [wsolAta(), usdcAta(), P.reduceIx(m, me!, o.side === "bid" ? sdk.Side.Bid : sdk.Side.Ask, o.priceInTicks, o.orderSequenceNumber, half), unwrap()]);
}
async function cancel(o: any) { await sendIxs("Cancel " + o.side + " at " + (o.priceInTicks * TICK).toFixed(2), [wsolAta(), usdcAta(), P.cancelByIdIx(m, me!, [{ side: o.side === "bid" ? sdk.Side.Bid : sdk.Side.Ask, priceInTicks: o.priceInTicks, orderSequenceNumber: o.orderSequenceNumber }]), unwrap()]); }
async function cancelAll() { if (!orders.length) { status("You have no open orders.", "err"); return; } await sendIxs("Cancel all orders", [wsolAta(), usdcAta(), P.cancelAllIx(m, me!), unwrap()]); }
async function withdraw() { if (!ts || (ts.baseLotsFree === 0 && ts.quoteLotsFree === 0)) { status("Nothing free to withdraw.", "err"); return; } await sendIxs("Withdraw free funds", [wsolAta(), usdcAta(), P.withdrawIx(m, me!), unwrap()]); }

// ---------- wallet (Wallet Standard: Phantom, Solflare, Backpack…) ----------
const { get, on } = getWallets();
const solWallets = () => get().filter((w: any) => w.chains.some((c: string) => c.startsWith("solana:")) && w.features["standard:connect"] && (w.features["solana:signTransaction"] || w.features["solana:signAndSendTransaction"]));
function showList() {
  const ws = solWallets(); const list = $("wallet-list"); list.innerHTML = ""; list.hidden = false;
  if (!ws.length) { list.innerHTML = '<p class="small">No Solana wallet found. Install Phantom or Solflare, switch it to Devnet, then reload.</p>'; return; }
  for (const w of ws) { const b = document.createElement("button"); b.innerHTML = '<img alt="" src="' + w.icon + '"> ' + w.name; b.onclick = () => connect(w); list.appendChild(b); }
}
async function connect(w: any) {
  try {
    const { accounts } = await w.features["standard:connect"].connect(); if (!accounts?.length) return;
    wallet = w; account = accounts[0]; me = new PublicKey(account.address);
    $("connect-area").hidden = true; $("account").hidden = false; $("swap-card").hidden = false; $("seat-card").hidden = false;
    status("Connected " + w.name + " " + short(me.toBase58()) + " on Devnet."); await refresh();
  } catch (e: any) { status("Could not connect: " + String(e?.message || e), "err"); }
}
on("register", () => { if (!$("wallet-list").hidden) showList(); });
$("connect").onclick = showList;
$("dir-sell").onclick = () => { sell = true; $("dir-sell").classList.add("on"); $("dir-buy").classList.remove("on"); $("swap-unit").textContent = "You pay (SOL)"; ($("swap-amt") as HTMLInputElement).placeholder = "e.g. 0.1"; quote(); };
$("dir-buy").onclick = () => { sell = false; $("dir-buy").classList.add("on"); $("dir-sell").classList.remove("on"); $("swap-unit").textContent = "You pay (scUSDC)"; ($("swap-amt") as HTMLInputElement).placeholder = "e.g. 10"; quote(); };
$("side-bid").onclick = () => { bidSide = true; $("side-bid").classList.add("on"); $("side-ask").classList.remove("on"); loQuote(); };
$("side-ask").onclick = () => { bidSide = false; $("side-ask").classList.add("on"); $("side-bid").classList.remove("on"); loQuote(); };
$("swap-amt").oninput = quote; $("lo-price").oninput = loQuote; $("lo-size").oninput = loQuote;
$("swap").onclick = doSwap; $("request-seat").onclick = requestSeat; $("place").onclick = place; $("cancel-all").onclick = cancelAll; $("withdraw").onclick = withdraw;
const pl = $("prog-link") as HTMLAnchorElement; pl.href = EXPLORER(P.PROGRAM.toBase58()); pl.textContent = short(P.PROGRAM.toBase58());
const ml = $("market-link") as HTMLAnchorElement; ml.href = EXPLORER(m.market.toBase58()); ml.textContent = short(m.market.toBase58());
loadMarket().catch((e) => status("Could not read the market: " + e.message, "err"));
setInterval(() => { if (!document.hidden) (me ? refresh() : loadMarket()).catch(() => {}); }, 15000);
