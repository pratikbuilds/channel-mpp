# Solana Session On-Chain Design

**Goal:** Bring the Anchor program into close alignment with the Solana Session spec for the on-chain channel lifecycle, while deferring the HTTP/server layer.

**Scope:**
- Add `requestClose`, `withdraw`, and `close`.
- Introduce spec-aligned grace-period handling and channel tombstones.
- Tighten voucher verification around deterministic canonical voucher bytes.
- Expand tests for the full on-chain lifecycle.

**Out of Scope:**
- HTTP challenge/credential handling
- Receipt generation
- Server-side metering, idempotency, and persistence

## Program Design

### Channel lifecycle

- `open` keeps the current deterministic PDA model bound to payer, payee, mint, salt, and authorized signer.
- `requestClose` sets `closeRequestedAt` to the current Unix timestamp.
- `settle` remains callable by the payee at any time before finalization, including during a pending forced-close grace period.
- `withdraw` becomes the payer-only forced-close exit after the grace period. It refunds `deposit - settled`, writes the `ClosedChannel` tombstone, and returns excess channel rent to the payer.
- `close` becomes the payee-only cooperative close path. It optionally verifies and settles a final voucher delta, refunds the remaining escrow to the payer, then tombstones the channel and returns excess rent.

### Voucher verification

- The program will use one shared voucher verifier for both `settle` and `close`.
- Voucher bytes must represent the exact canonical voucher object:
  - `{"channelId":"<base58>","cumulativeAmount":"<decimal>"}`
  - `{"channelId":"<base58>","cumulativeAmount":"<decimal>","expiresAt":"<rfc3339>"}`
- The parser will reject malformed layout, unknown fields, wrong field ordering, and non-canonical formatting.
- Signature verification remains instruction-introspection based with the native `ed25519` verifier immediately preceding the consuming instruction.

### Finalization

- Finalization is shared between `withdraw` and `close`.
- The channel account must not be deallocated. Instead:
  - transfer any remaining escrow as required by the instruction;
  - shrink the channel account to 8 bytes;
  - write the `ClosedChannel` discriminator;
  - refund excess rent to the payer while preserving the 8-byte tombstone rent minimum.

### Testing

- Add coverage for:
  - `requestClose` timestamp updates
  - `withdraw` rejection before grace expiry
  - `withdraw` success after grace expiry
  - `close` with no final voucher
  - `close` with a higher final voucher
  - tombstone reopen rejection after `withdraw` and `close`
  - canonical voucher acceptance
  - malformed/non-canonical voucher rejection
