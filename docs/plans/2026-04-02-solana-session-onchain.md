# Solana Session On-Chain Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Bring the channel program into spec-aligned on-chain compliance by adding `requestClose`, `withdraw`, `close`, shared tombstone finalization, and canonical voucher verification.

**Architecture:** Extend the current Anchor program with the remaining lifecycle instructions, move shared logic into reusable helpers, and make `settle` and `close` consume the same strict voucher verifier. Preserve the existing PDA and escrow model, but enforce a full finalized tombstone flow and grace-period exit path.

**Tech Stack:** Anchor, Rust, SPL Token / Token-2022 via `anchor_spl::token_interface`, TypeScript integration tests, Surfpool local RPC hooks

---

### Task 1: Shared Constants and Errors

**Files:**
- Modify: `programs/channel-mpp/src/constants.rs`
- Modify: `programs/channel-mpp/src/errors.rs`
- Test: `tests/channel-mpp.ts`

**Step 1: Write the failing test**

Add tests that expect:
- `withdraw` before grace expiry fails
- `requestClose` is required before `withdraw`

**Step 2: Run test to verify it fails**

Run: `yarn test -- --grep "withdraw"`
Expected: FAIL because instructions and errors do not exist.

**Step 3: Write minimal implementation**

Add:
- grace period constant
- close-state and finalization-related errors

**Step 4: Run test to verify it passes or progresses**

Run: `yarn test -- --grep "withdraw"`
Expected: still failing later on missing instruction code, but compile passes further.

**Step 5: Commit**

```bash
git add programs/channel-mpp/src/constants.rs programs/channel-mpp/src/errors.rs tests/channel-mpp.ts
git commit -m "feat: add close lifecycle constants and errors"
```

### Task 2: Shared Voucher and Finalization Helpers

**Files:**
- Modify: `programs/channel-mpp/src/voucher.rs`
- Create: `programs/channel-mpp/src/channel_ops.rs`
- Modify: `programs/channel-mpp/src/lib.rs`
- Test: `tests/channel-mpp.ts`

**Step 1: Write the failing test**

Add tests for malformed and non-canonical voucher byte rejection.

**Step 2: Run test to verify it fails**

Run: `yarn test -- --grep "canonical voucher"`
Expected: FAIL because the parser accepts only the current ad hoc shape.

**Step 3: Write minimal implementation**

Add:
- strict canonical voucher parser
- shared `ed25519` verification helper
- shared escrow transfer/refund/finalization helpers

**Step 4: Run test to verify it passes**

Run: `yarn test -- --grep "canonical voucher"`
Expected: PASS.

**Step 5: Commit**

```bash
git add programs/channel-mpp/src/voucher.rs programs/channel-mpp/src/channel_ops.rs programs/channel-mpp/src/lib.rs tests/channel-mpp.ts
git commit -m "feat: add canonical voucher and shared channel helpers"
```

### Task 3: requestClose Instruction

**Files:**
- Create: `programs/channel-mpp/src/instructions/request_close.rs`
- Modify: `programs/channel-mpp/src/instructions/mod.rs`
- Modify: `programs/channel-mpp/src/lib.rs`
- Test: `tests/channel-mpp.ts`

**Step 1: Write the failing test**

Add a test that `requestClose` sets `closeRequestedAt` to the current cluster time.

**Step 2: Run test to verify it fails**

Run: `yarn test -- --grep "requestClose"`
Expected: FAIL because the instruction does not exist.

**Step 3: Write minimal implementation**

Implement payer-only `request_close` with PDA validation and timestamp write.

**Step 4: Run test to verify it passes**

Run: `yarn test -- --grep "requestClose"`
Expected: PASS.

**Step 5: Commit**

```bash
git add programs/channel-mpp/src/instructions/request_close.rs programs/channel-mpp/src/instructions/mod.rs programs/channel-mpp/src/lib.rs tests/channel-mpp.ts
git commit -m "feat: add request close instruction"
```

### Task 4: withdraw Instruction

**Files:**
- Create: `programs/channel-mpp/src/instructions/withdraw.rs`
- Modify: `programs/channel-mpp/src/instructions/mod.rs`
- Modify: `programs/channel-mpp/src/lib.rs`
- Test: `tests/channel-mpp.ts`

**Step 1: Write the failing test**

Add tests for:
- rejection before grace expiry
- success after grace expiry
- tombstone write and refund behavior

**Step 2: Run test to verify it fails**

Run: `yarn test -- --grep "withdraw"`
Expected: FAIL because the instruction does not exist.

**Step 3: Write minimal implementation**

Implement payer-only `withdraw` using shared grace and finalization helpers.

**Step 4: Run test to verify it passes**

Run: `yarn test -- --grep "withdraw"`
Expected: PASS.

**Step 5: Commit**

```bash
git add programs/channel-mpp/src/instructions/withdraw.rs programs/channel-mpp/src/instructions/mod.rs programs/channel-mpp/src/lib.rs tests/channel-mpp.ts
git commit -m "feat: add withdraw instruction"
```

### Task 5: close Instruction

**Files:**
- Create: `programs/channel-mpp/src/instructions/close.rs`
- Modify: `programs/channel-mpp/src/instructions/mod.rs`
- Modify: `programs/channel-mpp/src/lib.rs`
- Modify: `programs/channel-mpp/src/instructions/settle.rs`
- Test: `tests/channel-mpp.ts`

**Step 1: Write the failing test**

Add tests for:
- close without a final voucher
- close with a higher final voucher
- finalization and tombstone behavior

**Step 2: Run test to verify it fails**

Run: `yarn test -- --grep "close"`
Expected: FAIL because the instruction does not exist.

**Step 3: Write minimal implementation**

Implement payee-only `close` with optional final voucher verification and atomic settle/refund/finalize semantics.

**Step 4: Run test to verify it passes**

Run: `yarn test -- --grep "close"`
Expected: PASS.

**Step 5: Commit**

```bash
git add programs/channel-mpp/src/instructions/close.rs programs/channel-mpp/src/instructions/mod.rs programs/channel-mpp/src/lib.rs programs/channel-mpp/src/instructions/settle.rs tests/channel-mpp.ts
git commit -m "feat: add cooperative close instruction"
```

### Task 6: Full Regression

**Files:**
- Modify: `tests/channel-mpp.ts`
- Test: `tests/channel-mpp.ts`

**Step 1: Run targeted suites**

Run:
- `yarn test -- --grep "requestClose"`
- `yarn test -- --grep "withdraw"`
- `yarn test -- --grep "close"`
- `yarn test -- --grep "voucher"`

Expected: PASS.

**Step 2: Run the full suite**

Run: `yarn test`
Expected: PASS.

**Step 3: Review spec alignment**

Check the program against:
- `docs/solana-session-spec.md`

Confirm the on-chain scope now covers:
- `open`
- `settle`
- `topUp`
- `requestClose`
- `withdraw`
- `close`
- tombstones
- grace period
- canonical voucher bytes

**Step 4: Commit**

```bash
git add tests/channel-mpp.ts docs/plans/2026-04-02-solana-session-onchain-design.md docs/plans/2026-04-02-solana-session-onchain.md
git commit -m "docs: record solana session on-chain implementation plan"
```
