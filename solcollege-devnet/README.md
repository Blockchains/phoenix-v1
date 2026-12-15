# Sol.College devnet deployment of Phoenix

This folder holds Sol.College's devnet deployment of Phoenix (Ellipsis Labs' on-chain central limit order book), the scripted lab, and the browser app at https://sol.college/dapps/phoenix-v1/. The lesson is at https://sol.college/explore/phoenix-v1/.

## What differs from upstream

- `solcollege-devnet` Cargo feature (off by default): swaps in this deployment's program id `BpRQBE5zcFpFCh6DzSbeJerj3YzQav86dUtyWrPYbFym` and its log-authority PDA `2xEPHXwoaKsfX7hh75rX2UP46WFUS93geAXcxBVEb2aQ` in `src/lib.rs`. Matching logic is unchanged.
- Dependencies: `solana-program` 1.14.9 → 1.18.26, `spl-token` 4.0, `spl-associated-token-account` 2.3, `borsh` 0.10, with the exact `=` pins relaxed. Devnet now rejects new SBPF v0–v2 deployments (feature SIMD-0500), so the program has to be built as SBPF v3 with platform-tools v1.54. With solana-program 1.14, a v3 build deploys but every CPI fails with `invalid program argument`, because 1.14 hands the runtime a Rust `Vec` whose field order newer compilers changed. solana-program 1.16+ passes `StableInstruction` instead. The upstream integration tests (`ellipsis-client` 0.2 and `phoenix-sdk` 0.4 on Solana 1.14) are not ported on this branch, so `[dev-dependencies]` is empty here.

## Build and deploy

```
cargo-build-sbf --tools-version v1.54 --arch v3 --features solcollege-devnet   # Solana CLI 3.1.10
solana program deploy target/deploy/phoenix.so --program-id <program keypair> -u devnet   # Solana CLI 4.1.2
```

## Market

SOL/scUSDC market `58esNamVq5WCr3XiJhpT3JvKGfWYqA7exL2vW6CG1tNN`: 512 bids, 512 asks, 128 seats. The base lot is 0.001 SOL, the quote lot is 0.00001 scUSDC, the tick is 0.01 scUSDC, and the taker fee is 10 bps. The market authority is `G3aPkKeH2usJM3M3Fa3RFfJF7oet79L3bzsw7SEZvV7g`, a devnet-only key. It approves seat requests from the `phoenix-seat-approver` workflow in Blockchains/sol-college.

## Scripts

- `npm ci`, then `node scripts/bootstrap.mjs all`: funds the practice identities, creates and activates the market, approves seats, posts a maker ladder, and runs every trader flow, including expected rejections. Keys stay in `~/.config/solcollege-phoenix`, outside the repo. Logs go to `scripts/logs/`.
- `npm run build`: builds the app (`app/`, Vite + TypeScript) for `/dapps/phoenix-v1/`. Shared client code is in `lib/phoenix.mjs`. Trader instructions use the generated builders in `@ellipsis-labs/phoenix-sdk` 2.0.3, with this program id passed in explicitly. Market-authority instructions (100, 103, 104, 105, 108) are encoded in `lib/phoenix.mjs`.

## Reset

Delete `~/.config/solcollege-phoenix/market.json` and `scripts/state.json`, then run `node scripts/bootstrap.mjs market seats ladder` to create a fresh market.
