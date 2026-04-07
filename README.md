# Channel MPP

`channel-mpp` is an Anchor-based Solana program for metered payment channels. It implements the on-chain channel state used by the Solana `session` payment flow, where a payer deposits funds into escrow and authorizes incremental off-chain spend with signed vouchers.

The program is intended to follow the MPP session specification work in [tempoxyz/mpp-specs#201](https://github.com/tempoxyz/mpp-specs/pull/201).

## What It Does

The program manages a unidirectional payment channel between a payer and a payee:

- `open` creates a channel, records the payer, payee, mint, deposit, and authorized voucher signer, and funds the escrow.
- `settle` verifies a voucher, transfers the newly authorized delta to the payee, and advances the cumulative settled amount.
- `top_up` adds more funds to an existing channel.
- `request_close` starts the forced-close grace period.
- `withdraw` lets the payer reclaim unsettled escrow after the forced-close grace period.
- `close` settles an optional final voucher, refunds the remaining balance, and closes the channel.

Vouchers are cumulative, not per-request deltas. For example, a voucher for `250` authorizes up to `250` total settled amount for the channel, not an additional `250` over the previous voucher.

## Repository Layout

- `programs/channel-mpp/src/` contains the Anchor program.
- `programs/channel-mpp/src/instructions/` contains the instruction handlers.
- `tests/channel-mpp.ts` contains the TypeScript Anchor tests.
- `docs/solana-session-spec.md` contains the local session specification draft.
- `scripts/run-anchor-tests.sh` starts Surfpool and runs the Anchor test suite.

## Local Development

Install dependencies:

```sh
yarn install
```

Run the full test flow:

```sh
yarn test
```

Run tests against an already-built program:

```sh
yarn test:surfpool
```

Start Surfpool manually:

```sh
yarn surfpool:start
```

Check formatting:

```sh
yarn lint
```

Format TypeScript files:

```sh
yarn lint:fix
```

## Notes

The default Anchor provider is localnet and the configured local program ID is:

```text
BpctvuhDQZDbdWp438Jo1ubLAKQyrbGfsN7Q7EmdZJ6
```

Tests expect a local Solana-compatible RPC started by Surfpool through `scripts/run-anchor-tests.sh`.
