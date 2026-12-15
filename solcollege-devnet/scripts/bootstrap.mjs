// Sol.College devnet bootstrap and scripted lab for Phoenix (phoenix-v1) program BpRQBE5z…
// Creates the SOL/scUSDC market, seats, a maker ladder, and runs every trader flow with real transactions,
// including expected on-chain rejections. Prints one JSON line per step. Keys live outside the repo (~/.config/solcollege-phoenix).
// Usage: node bootstrap.mjs <step...>   steps: fund market seats ladder trader fees all
import fs from "fs"; import os from "os"; import path from "path";
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, ComputeBudgetProgram, sendAndConfirmTransaction, LAMPORTS_PER_SOL } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, createSyncNativeInstruction, createMintToInstruction, NATIVE_MINT, getAccount } from "@solana/spl-token";
import * as P from "../lib/phoenix.mjs";
const { sdk } = P;
const HOME = os.homedir(), KEYS = path.join(HOME, ".config/solcollege-phoenix");
const rpc = fs.readFileSync(path.join(HOME, ".config/solana/cli/config.yml"), "utf8").match(/json_rpc_url:\s*"?([^"\n]+)/)[1].trim();
const conn = new Connection(rpc, "confirmed");
const kp = (f) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(f, "utf8"))));
const key = (n) => { const f = path.join(KEYS, n + ".json"); if (!fs.existsSync(f)) fs.writeFileSync(f, JSON.stringify(Array.from(Keypair.generate().secretKey)), { mode: 0o600 }); return kp(f); };
const deployer = kp(path.join(HOME, ".config/solana/id.json")), authority = key("market-authority"), mm = key("market-maker"), t1 = key("trader-1"), ui = key("ui-tester"), marketKp = key("market");
const SCUSDC = new PublicKey("8i2keWjdoHm1ZHzSqkrSXUHxRW1nxmhQZEitnmBAz5hb");
const STATE = path.join(path.dirname(new URL(import.meta.url).pathname), "state.json");
const LOGF = path.join(path.dirname(new URL(import.meta.url).pathname), "logs", "phoenix-" + new Date().toISOString().slice(0, 10) + ".jsonl");
fs.mkdirSync(path.dirname(LOGF), { recursive: true });
const log = (o) => { const s = JSON.stringify(o); console.log(s); fs.appendFileSync(LOGF, s + "\n"); };
const m = P.marketCtx({ market: marketKp.publicKey.toBase58(), baseMint: NATIVE_MINT.toBase58(), quoteMint: SCUSDC.toBase58() });
const PARAMS = { bidsSize: 512, asksSize: 512, numSeats: 128, numQuoteLotsPerQuoteUnit: 100000, tickSizeInQuoteLotsPerBaseUnit: 1000, numBaseLotsPerBaseUnit: 1000, takerFeeBps: 10, feeCollector: deployer.publicKey };
const MARKET_BYTES = 576 + 84368;
const TICK = 0.01, ticks = (price) => Math.round(price / TICK), lots = (sol) => Math.round(sol * 1000), qlots = (usdc) => Math.round(usdc * 100000);

async function send(label, ixs, signers, expectFail = null) {
  const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1_000_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 2000 }), ...ixs);
  try {
    const sig = await sendAndConfirmTransaction(conn, tx, signers, { commitment: "confirmed", skipPreflight: !!expectFail });
    if (expectFail) { log({ step: label, unexpected: "succeeded", sig }); throw new Error("expected failure did not happen: " + label); }
    log({ step: label, sig }); return sig;
  } catch (e) {
    if (!expectFail) { log({ step: label, error: String(e.message || e).slice(0, 400), logs: (e.logs || e.transactionLogs || []).slice(-6) }); throw e; }
    let logs = e.logs || e.transactionLogs || []; const sig = e.signature || (String(e.message).match(/[1-9A-HJ-NP-Za-km-z]{80,90}/) || [])[0];
    if (!logs.length && sig) { for (let i = 0; i < 10 && !logs.length; i++) { const t = await conn.getTransaction(sig, { maxSupportedTransactionVersion: 0, commitment: "confirmed" }); logs = t?.meta?.logMessages || []; if (!logs.length) await new Promise((r) => setTimeout(r, 1500)); } }
    const reason = logs.filter((l) => /failed|error|Error|insufficient|Invalid|not /i.test(l)).slice(-4);
    log({ step: label, expected_rejection: expectFail, sig, reason, err: String(e.message || e).slice(0, 200) }); return null;
  }
}
const wrapIxs = (o, lamports) => [createAssociatedTokenAccountIdempotentInstruction(o, P.ata(o, NATIVE_MINT), o, NATIVE_MINT), ...(lamports ? [SystemProgram.transfer({ fromPubkey: o, toPubkey: P.ata(o, NATIVE_MINT), lamports }), createSyncNativeInstruction(P.ata(o, NATIVE_MINT))] : [])];
const usdcAtaIx = (payer, o) => createAssociatedTokenAccountIdempotentInstruction(payer, P.ata(o, SCUSDC), o, SCUSDC);
async function market() { return P.decodeMarket((await conn.getAccountInfo(m.market)).data); }
async function bal(o) { const g = async (mint) => { try { return Number((await getAccount(conn, P.ata(o, mint))).amount); } catch { return 0; } }; return { sol: (await conn.getBalance(o)) / 1e9, wsol: (await g(NATIVE_MINT)) / 1e9, usdc: (await g(SCUSDC)) / 1e6 }; }
const ioc = (side, o) => sdk.getImmediateOrCancelOrderPacket ? null : null;
const iocPacket = ({ side, numBaseLots = 0, numQuoteLots = 0, minBaseLotsToFill = 0, minQuoteLotsToFill = 0, priceInTicks = null }) => ({ __kind: "ImmediateOrCancel", side, priceInTicks, numBaseLots, numQuoteLots, minBaseLotsToFill, minQuoteLotsToFill, selfTradeBehavior: sdk.SelfTradeBehavior.Abort, matchLimit: null, clientOrderId: 0, useOnlyDepositedFunds: false, lastValidSlot: null, lastValidUnixTimestampInSeconds: null });
const limitPacket = ({ side, price, size, clientOrderId = 1 }) => ({ __kind: "Limit", side, priceInTicks: ticks(price), numBaseLots: lots(size), selfTradeBehavior: sdk.SelfTradeBehavior.CancelProvide, matchLimit: null, clientOrderId, useOnlyDepositedFunds: false, lastValidSlot: null, lastValidUnixTimestampInSeconds: null, failSilentlyOnInsufficientFunds: false });
const postOnlyPacket = ({ side, price, size, reject = true }) => ({ __kind: "PostOnly", side, priceInTicks: ticks(price), numBaseLots: lots(size), clientOrderId: 7, rejectPostOnly: reject, useOnlyDepositedFunds: false, lastValidSlot: null, lastValidUnixTimestampInSeconds: null, failSilentlyOnInsufficientFunds: false });

const steps = {
  async fund() {
    const b = await bal(deployer.publicKey); log({ step: "deployer balance before", ...b });
    const tx = [
      SystemProgram.transfer({ fromPubkey: deployer.publicKey, toPubkey: authority.publicKey, lamports: 2 * LAMPORTS_PER_SOL }),
      SystemProgram.transfer({ fromPubkey: deployer.publicKey, toPubkey: mm.publicKey, lamports: 22 * LAMPORTS_PER_SOL }),
      SystemProgram.transfer({ fromPubkey: deployer.publicKey, toPubkey: t1.publicKey, lamports: 4 * LAMPORTS_PER_SOL }),
      SystemProgram.transfer({ fromPubkey: deployer.publicKey, toPubkey: ui.publicKey, lamports: 1.5 * LAMPORTS_PER_SOL }),
      usdcAtaIx(deployer.publicKey, mm.publicKey), usdcAtaIx(deployer.publicKey, t1.publicKey), usdcAtaIx(deployer.publicKey, deployer.publicKey),
      createMintToInstruction(SCUSDC, P.ata(mm.publicKey, SCUSDC), deployer.publicKey, 6000e6), createMintToInstruction(SCUSDC, P.ata(t1.publicKey, SCUSDC), deployer.publicKey, 600e6),
    ];
    await send("fund market authority 2 SOL, market maker 22 SOL + 6,000 scUSDC, trader-1 4 SOL + 600 scUSDC, ui-tester 1.5 SOL", tx, [deployer]);
  },
  async market() {
    const rent = await conn.getMinimumBalanceForRentExemption(MARKET_BYTES);
    await send("InitializeMarket SOL/scUSDC: 512 bids, 512 asks, 128 seats; base lot 0.001 SOL, quote lot 0.00001 scUSDC, tick 0.01 scUSDC, taker fee 10 bps (market " + m.market.toBase58() + ", rent " + rent / 1e9 + " SOL)",
      [SystemProgram.createAccount({ fromPubkey: authority.publicKey, newAccountPubkey: m.market, lamports: rent, space: MARKET_BYTES, programId: P.PROGRAM }), P.initializeMarketIx(m, authority.publicKey, PARAMS)], [authority, marketKp]);
    let md = await market(); log({ step: "market header", status: Number(md.header.status), authority: md.header.authority.toBase58(), baseLotSize: md.header.baseLotSize.toString(), quoteLotSize: md.header.quoteLotSize.toString(), tickAtoms: md.header.tickSizeInQuoteAtomsPerBaseUnit.toString(), fee: md.takerFeeBps });
    await send("swap before the market is Active (expected rejection)", [...wrapIxs(t1.publicKey, 0), P.swapIx(m, t1.publicKey, iocPacket({ side: sdk.Side.Ask, numBaseLots: 10 }))], [t1], "market status is not Active");
    if (Number(md.header.status) !== P.MarketStatus.Active) await send("ChangeMarketStatus -> Active", [P.changeMarketStatusIx(m, authority.publicKey, P.MarketStatus.Active)], [authority]);
  },
  async seats() {
    await send("market maker: RequestSeat (status NotApproved)", [P.requestSeatIx(m, mm.publicKey)], [mm]);
    await send("market maker: PlaceLimitOrder with an unapproved seat (expected rejection)", [...wrapIxs(mm.publicKey, 0.01e9), P.placeLimitIx(m, mm.publicKey, limitPacket({ side: sdk.Side.Bid, price: 140, size: 0.01 }))], [mm], "seat not approved");
    await send("market authority: ChangeSeatStatus market maker -> Approved", [P.changeSeatStatusIx(m, authority.publicKey, mm.publicKey, P.SeatStatus.Approved)], [authority]);
    await send("trader-1: ChangeSeatStatus by a non-authority signer (expected rejection)", [P.changeSeatStatusIx(m, t1.publicKey, t1.publicKey, P.SeatStatus.Approved)], [t1], "only the market authority can approve seats");
  },
  async ladder() {
    const bids = [149.5, 149, 148.5, 148, 147.5].map((p) => ({ priceInTicks: ticks(p), sizeInBaseLots: lots(2), lastValidSlot: null, lastValidUnixTimestampInSeconds: null }));
    const asks = [150.5, 151, 151.5, 152, 152.5].map((p) => ({ priceInTicks: ticks(p), sizeInBaseLots: lots(2), lastValidSlot: null, lastValidUnixTimestampInSeconds: null }));
    await send("market maker: wrap 10.5 SOL and PlaceMultiplePostOnlyOrders: 5 bids 147.50-149.50 and 5 asks 150.50-152.50, 2 SOL each",
      [...wrapIxs(mm.publicKey, 10.5e9), P.placeMultiplePostOnlyIx(m, mm.publicKey, { bids, asks, clientOrderId: 1, failedMultipleLimitOrderBehavior: sdk.FailedMultipleLimitOrderBehavior.FailOnInsufficientFundsAndFailOnCross })], [mm]);
    const L = P.ladder(await market()); log({ step: "book after ladder", bids: L.bids.map((x) => x.price + " x " + x.size), asks: L.asks.map((x) => x.price + " x " + x.size) });
  },
  async trader() {
    const me = t1.publicKey; log({ step: "trader-1 before", ...(await bal(me)) });
    await send("trader-1: Swap buy SOL with 100 scUSDC (IOC, quote budget, min 0.6 SOL)", [...wrapIxs(me, 0), P.swapIx(m, me, iocPacket({ side: sdk.Side.Bid, numQuoteLots: qlots(100), minBaseLotsToFill: lots(0.6) }))], [t1]);
    log({ step: "trader-1 after buy", ...(await bal(me)) });
    await send("trader-1: Swap sell 0.5 SOL (IOC, min 74 scUSDC)", [...wrapIxs(me, 0.5e9), P.swapIx(m, me, iocPacket({ side: sdk.Side.Ask, numBaseLots: lots(0.5), minQuoteLotsToFill: qlots(74) }))], [t1]);
    log({ step: "trader-1 after sell", ...(await bal(me)) });
    await send("trader-1: Swap sell 0.5 SOL demanding at least 80 scUSDC (slippage guard, expected rejection)", [...wrapIxs(me, 0.5e9), P.swapIx(m, me, iocPacket({ side: sdk.Side.Ask, numBaseLots: lots(0.5), minQuoteLotsToFill: qlots(80) }))], [t1], "fill below minQuoteLotsToFill");
    await send("trader-1: PlaceLimitOrder without a seat (expected rejection)", [P.placeLimitIx(m, me, limitPacket({ side: sdk.Side.Bid, price: 146, size: 1 }))], [t1], "no seat account");
    await send("market authority: RequestSeatAuthorized for trader-1 (the authority pays the seat rent; the seat still starts NotApproved)", [P.requestSeatAuthorizedIx(m, authority.publicKey, authority.publicKey, me)], [authority]);
  },
  async orders() {
    const me = t1.publicKey;
    await send("trader-1: PlaceLimitOrder while the seat is NotApproved (expected rejection)", [P.placeLimitIx(m, me, limitPacket({ side: sdk.Side.Bid, price: 146, size: 1 }))], [t1], "Seat must be approved");
    await send("market authority: ChangeSeatStatus trader-1 -> Approved", [P.changeSeatStatusIx(m, authority.publicKey, me, P.SeatStatus.Approved)], [authority]);
    await send("trader-1: PlaceLimitOrder bid 1 SOL at 146.00 (rests below the book)", [P.placeLimitIx(m, me, limitPacket({ side: sdk.Side.Bid, price: 146, size: 1, clientOrderId: 11 }))], [t1]);
    await send("trader-1: PlaceLimitOrder ask 3 SOL at 149.20 (takes the 149.50 bid for 2 SOL, rests 1 SOL at 149.20)", [...wrapIxs(me, 3e9), P.placeLimitIx(m, me, limitPacket({ side: sdk.Side.Ask, price: 149.2, size: 3, clientOrderId: 12 }))], [t1]);
    await send("trader-1: PostOnly ask at 147.00 with rejectPostOnly (would cross the bids, expected rejection)", [P.placeLimitIx(m, me, postOnlyPacket({ side: sdk.Side.Ask, price: 147, size: 0.5 }))], [t1], "post-only order would cross");
    let md = await market(); let mine = P.ordersOf(md, me); log({ step: "trader-1 resting orders", orders: mine, state: P.traderState(md, me) });
    const ask = mine.find((o) => o.side === "ask"), bid = mine.find((o) => o.side === "bid");
    await send("trader-1: ReduceOrder ask at 149.20 by 0.4 SOL", [P.reduceIx(m, me, sdk.Side.Ask, ask.priceInTicks, ask.orderSequenceNumber, lots(0.4))], [t1]);
    await send("trader-1: CancelMultipleOrdersById the 146.00 bid", [P.cancelByIdIx(m, me, [{ side: sdk.Side.Bid, priceInTicks: bid.priceInTicks, orderSequenceNumber: bid.orderSequenceNumber }])], [t1]);
    md = await market(); log({ step: "trader-1 after reduce and cancel", orders: P.ordersOf(md, me), state: P.traderState(md, me) });
    await send("market maker: Swap buy 0.3 SOL from the 149.20 ask (IOC base size, max price 150)", [P.swapIx(m, mm.publicKey, iocPacket({ side: sdk.Side.Bid, numBaseLots: lots(0.3), priceInTicks: ticks(150), minBaseLotsToFill: lots(0.3) }))], [mm]);
    await send("trader-1: CancelAllOrders", [P.cancelAllIx(m, me)], [t1]);
    md = await market(); log({ step: "trader-1 free funds before withdraw", state: P.traderState(md, me) });
    await send("trader-1: WithdrawFunds (all free base and quote back to the wallet)", [P.withdrawIx(m, me)], [t1]);
    md = await market(); log({ step: "trader-1 after withdraw", state: P.traderState(md, me), ...(await bal(me)) });
    await send("market maker: WithdrawFunds (fills credited to the seat)", [P.withdrawIx(m, mm.publicKey)], [mm]);
  },
  // market maker lifts asks up to <price> for <size> SOL (used by the UI test to fill a student's resting ask)
  async take() {
    const [price, size] = process.argv.slice(3).map(Number);
    await send("market maker: Swap buy " + size + " SOL up to " + price + " (fills resting asks at or below that price)", [P.swapIx(m, mm.publicKey, iocPacket({ side: sdk.Side.Bid, numBaseLots: lots(size), priceInTicks: ticks(price), minBaseLotsToFill: lots(size) }))], [mm]);
  },
  // market maker re-quotes: cancel everything, withdraw, and post the 5 + 5 ladder again
  async refresh() {
    await send("market maker: CancelAllOrders and WithdrawFunds before re-quoting", [...wrapIxs(mm.publicKey, 0), P.cancelAllIx(m, mm.publicKey), P.withdrawIx(m, mm.publicKey)], [mm]);
    const w = await bal(mm.publicKey); log({ step: "market maker balances", ...w });
    await steps.ladder();
  },
  async fees() {
    let md = await market(); log({ step: "fees before collect (quote lots)", unclaimed: md.unclaimedQuoteLotFees, collected: md.collectedQuoteLotFees });
    await send("CollectFees to the fee collector's scUSDC account", [P.collectFeesIx(m, deployer.publicKey, P.ata(deployer.publicKey, SCUSDC))], [deployer]);
    md = await market(); log({ step: "fees after collect (quote lots)", unclaimed: md.unclaimedQuoteLotFees, collected: md.collectedQuoteLotFees });
    const L = P.ladder(md); log({ step: "final book", bids: L.bids.map((x) => x.price + " x " + x.size), asks: L.asks.map((x) => x.price + " x " + x.size) });
  },
};
const run = process.argv[2] === "take" ? ["take"] : process.argv.slice(2); const order = run.includes("all") ? ["fund", "market", "seats", "ladder", "trader", "orders", "fees"] : run;
for (const s of order) await steps[s]();
fs.writeFileSync(STATE, JSON.stringify({ program: P.PROGRAM.toBase58(), logAuthority: P.LOG.toBase58(), market: m.market.toBase58(), baseMint: NATIVE_MINT.toBase58(), quoteMint: SCUSDC.toBase58(), baseVault: m.baseVault.toBase58(), quoteVault: m.quoteVault.toBase58(), marketAuthority: authority.publicKey.toBase58(), feeCollector: deployer.publicKey.toBase58(), marketMaker: mm.publicKey.toBase58(), trader1: t1.publicKey.toBase58(), uiTester: ui.publicKey.toBase58(), params: { ...PARAMS, feeCollector: deployer.publicKey.toBase58() } }, null, 1));
