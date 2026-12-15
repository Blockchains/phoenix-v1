// Sol.College Phoenix (phoenix-v1) client helpers shared by the devnet scripts and the dApp.
// Trader instructions use the generated builders in @ellipsis-labs/phoenix-sdk with our program id and log authority passed explicitly
// (the SDK's MarketState helpers hard-code the mainnet program id, so they are not used). Market-authority instructions
// (InitializeMarket = 100, ChangeMarketStatus = 103, ChangeSeatStatus = 104, RequestSeatAuthorized = 105, CollectFees = 108)
// are not in the SDK and are encoded here from src/program/instruction.rs.
import { PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import * as sdk from "@ellipsis-labs/phoenix-sdk";

export { sdk };
export const PROGRAM = new PublicKey("BpRQBE5zcFpFCh6DzSbeJerj3YzQav86dUtyWrPYbFym");
const enc = (s) => new TextEncoder().encode(s);
export const LOG = PublicKey.findProgramAddressSync([enc("log")], PROGRAM)[0];
export const vaultPda = (market, mint) => PublicKey.findProgramAddressSync([enc("vault"), market.toBytes(), mint.toBytes()], PROGRAM)[0];
export const seatPda = (market, trader) => PublicKey.findProgramAddressSync([enc("seat"), market.toBytes(), trader.toBytes()], PROGRAM)[0];
export const ata = (owner, mint) => getAssociatedTokenAddressSync(mint, owner, true);
export const SEAT_SIZE = 128; // discriminant u64 + market + trader + approval_status u64 + 6 x u64 padding
export const SeatStatus = { NotApproved: 0, Approved: 1, Retired: 2 };
export const MarketStatus = { Uninitialized: 0, Active: 1, PostOnly: 2, Paused: 3, Closed: 4, Tombstoned: 5 };

// Market handle: { market, baseMint, quoteMint } as PublicKeys
export function marketCtx(d) {
  const market = new PublicKey(d.market), baseMint = new PublicKey(d.baseMint), quoteMint = new PublicKey(d.quoteMint);
  return { market, baseMint, quoteMint, baseVault: vaultPda(market, baseMint), quoteVault: vaultPda(market, quoteMint) };
}
const head = (m, trader) => ({ phoenixProgram: PROGRAM, logAuthority: LOG, market: m.market, trader });
const tokenAccts = (m, trader) => ({ baseAccount: ata(trader, m.baseMint), quoteAccount: ata(trader, m.quoteMint), baseVault: m.baseVault, quoteVault: m.quoteVault });

// ---------- trader instructions (SDK builders, explicit program id) ----------
export const swapIx = (m, trader, orderPacket) => sdk.createSwapInstruction({ ...head(m, trader), ...tokenAccts(m, trader) }, { orderPacket }, PROGRAM);
export const placeLimitIx = (m, trader, orderPacket) => sdk.createPlaceLimitOrderInstruction({ ...head(m, trader), seat: seatPda(m.market, trader), ...tokenAccts(m, trader) }, { orderPacket }, PROGRAM);
export const placeMultiplePostOnlyIx = (m, trader, multipleOrderPacket) => sdk.createPlaceMultiplePostOnlyOrdersInstruction({ ...head(m, trader), seat: seatPda(m.market, trader), ...tokenAccts(m, trader) }, { multipleOrderPacket }, PROGRAM);
export const requestSeatIx = (m, payer) => sdk.createRequestSeatInstruction({ phoenixProgram: PROGRAM, logAuthority: LOG, market: m.market, payer, seat: seatPda(m.market, payer) }, PROGRAM);
export const depositIx = (m, trader, quoteLotsToDeposit, baseLotsToDeposit) => sdk.createDepositFundsInstruction({ ...head(m, trader), seat: seatPda(m.market, trader), ...tokenAccts(m, trader) }, { depositFundsParams: { quoteLotsToDeposit, baseLotsToDeposit } }, PROGRAM);
export const withdrawIx = (m, trader, quoteLotsToWithdraw = null, baseLotsToWithdraw = null) => sdk.createWithdrawFundsInstruction({ ...head(m, trader), ...tokenAccts(m, trader) }, { withdrawFundsParams: { quoteLotsToWithdraw, baseLotsToWithdraw } }, PROGRAM);
export const cancelAllIx = (m, trader) => sdk.createCancelAllOrdersInstruction({ ...head(m, trader), ...tokenAccts(m, trader) }, PROGRAM);
export const cancelByIdIx = (m, trader, orders) => sdk.createCancelMultipleOrdersByIdInstruction({ ...head(m, trader), ...tokenAccts(m, trader) }, { params: { orders } }, PROGRAM);
export const reduceIx = (m, trader, side, priceInTicks, orderSequenceNumber, size) => sdk.createReduceOrderInstruction({ ...head(m, trader), ...tokenAccts(m, trader) }, { params: { baseParams: { side, priceInTicks, orderSequenceNumber }, size } }, PROGRAM);

// ---------- market-authority instructions (hand encoded) ----------
const u64 = (v) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt(v), true); return b; };
const u16 = (v) => { const b = new Uint8Array(2); new DataView(b.buffer).setUint16(0, v, true); return b; };
const cat = (...a) => { const n = a.reduce((s, x) => s + x.length, 0), o = new Uint8Array(n); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };
const meta = (pubkey, isWritable = false, isSigner = false) => ({ pubkey, isWritable, isSigner });
const ix = (keys, data) => new TransactionInstruction({ programId: PROGRAM, keys, data: Buffer.from(data) });
export function initializeMarketIx(m, creator, p) {
  const data = cat([100], u64(p.bidsSize), u64(p.asksSize), u64(p.numSeats), u64(p.numQuoteLotsPerQuoteUnit), u64(p.tickSizeInQuoteLotsPerBaseUnit), u64(p.numBaseLotsPerBaseUnit), u16(p.takerFeeBps), p.feeCollector.toBytes(), [0]);
  return ix([meta(PROGRAM), meta(LOG), meta(m.market, true), meta(creator, true, true), meta(m.baseMint), meta(m.quoteMint), meta(m.baseVault, true), meta(m.quoteVault, true), meta(SystemProgram.programId), meta(TOKEN_PROGRAM_ID)], data);
}
export const changeMarketStatusIx = (m, authority, status) => ix([meta(PROGRAM), meta(LOG), meta(m.market, true), meta(authority, false, true)], [103, status]);
export const changeSeatStatusIx = (m, authority, trader, status) => ix([meta(PROGRAM), meta(LOG), meta(m.market, true), meta(authority, false, true), meta(seatPda(m.market, trader), true)], [104, status]);
export const requestSeatAuthorizedIx = (m, authority, payer, trader) => ix([meta(PROGRAM), meta(LOG), meta(m.market, true), meta(authority, false, true), meta(payer, true, true), meta(trader), meta(seatPda(m.market, trader), true), meta(SystemProgram.programId)], [105]);
export const collectFeesIx = (m, sweeper, feeRecipientQuoteAccount) => ix([meta(PROGRAM), meta(LOG), meta(m.market, true), meta(sweeper, false, true), meta(feeRecipientQuoteAccount, true), meta(m.quoteVault, true), meta(TOKEN_PROGRAM_ID)], [108]);

// ---------- reading ----------
export function decodeMarket(data) { return sdk.deserializeMarketData(Buffer.from(data)); }
export function decodeSeat(data) { const v = new DataView(data.buffer, data.byteOffset, data.byteLength); return { market: new PublicKey(data.slice(8, 40)), trader: new PublicKey(data.slice(40, 72)), approvalStatus: Number(v.getBigUint64(72, true)) }; }
const num = (x) => Number(x.toString());
// Level-2 ladder in UI units. Units for this market: base lot = 0.001 SOL, quote lot = 0.00001 scUSDC, tick = 0.01 scUSDC per SOL.
export function ladder(md, depth = 8) {
  const q = md.header.quoteLotSize ? num(md.header.quoteLotSize) : 10, tickAtoms = num(md.header.tickSizeInQuoteAtomsPerBaseUnit), blpu = md.baseLotsPerBaseUnit;
  const agg = (list) => { const out = []; for (const [id, o] of list) { const t = num(id.priceInTicks), sz = num(o.numBaseLots); const last = out[out.length - 1]; if (last && last.ticks === t) last.lots += sz; else out.push({ ticks: t, lots: sz }); } return out.slice(0, depth); };
  const ui = (l) => ({ ...l, price: (l.ticks * tickAtoms) / 10 ** num(md.header.quoteParams.decimals), size: l.lots / blpu });
  return { bids: agg(md.bids).map(ui), asks: agg(md.asks).map(ui), q };
}
export function traderState(md, trader) {
  const t = md.traders.get(trader.toBase58()); if (!t) return null;
  return { quoteLotsFree: num(t.quoteLotsFree), quoteLotsLocked: num(t.quoteLotsLocked), baseLotsFree: num(t.baseLotsFree), baseLotsLocked: num(t.baseLotsLocked) };
}
export function ordersOf(md, trader) {
  const idx = md.traderPubkeyToTraderIndex.get(trader.toBase58()); if (idx === undefined) return [];
  const out = [];
  for (const [side, list] of [["bid", md.bids], ["ask", md.asks]]) for (const [id, o] of list) if (num(o.traderIndex) === idx) out.push({ side, priceInTicks: num(id.priceInTicks), orderSequenceNumber: id.orderSequenceNumber.toString(), lots: num(o.numBaseLots) });
  return out;
}
