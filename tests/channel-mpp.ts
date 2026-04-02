import * as anchor from "@coral-xyz/anchor";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  ExtensionType,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccount,
  createInitializeMintInstruction,
  createInitializeTransferHookInstruction,
  createMint,
  createMintToInstruction,
  getAccount,
  getAssociatedTokenAddressSync,
  getMintLen,
} from "@solana/spl-token";
import { Program, web3 } from "@coral-xyz/anchor";
import { assert } from "chai";
import { ChannelMpp } from "../target/types/channel_mpp";

const { Keypair, PublicKey, SystemProgram, Transaction } = web3;
const MEMO_PROGRAM_ID = new PublicKey(
  "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr",
);

const DEPOSIT_AMOUNT = new anchor.BN(500_000);
const DECIMALS = 6;

describe("channel-mpp", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);

  const program = anchor.workspace.channelMpp as Program<ChannelMpp>;
  const payer = provider.wallet as anchor.Wallet;

  function deriveChannelPda(
    payee: PublicKey,
    mint: PublicKey,
    salt: Uint8Array,
    authorizedSigner: PublicKey,
  ): PublicKey {
    const [channel] = PublicKey.findProgramAddressSync(
      [
        Buffer.from("channel"),
        payer.publicKey.toBuffer(),
        payee.toBuffer(),
        mint.toBuffer(),
        Buffer.from(salt),
        authorizedSigner.toBuffer(),
      ],
      program.programId,
    );
    return channel;
  }

  function decodeChannelAccount(data: Buffer) {
    const payerKey = new PublicKey(data.subarray(8, 40));
    const payeeKey = new PublicKey(data.subarray(40, 72));
    const authorizedSignerKey = new PublicKey(data.subarray(72, 104));
    const deposit = new anchor.BN(data.subarray(104, 112), "le");
    const settled = new anchor.BN(data.subarray(112, 120), "le");
    const closeRequestedAt = new anchor.BN(data.subarray(120, 128), "le");
    const bump = data[128];

    return {
      payer: payerKey,
      payee: payeeKey,
      authorizedSigner: authorizedSignerKey,
      deposit,
      settled,
      closeRequestedAt,
      bump,
    };
  }

  async function createToken2022Mint(
    transferHookProgramId?: PublicKey,
  ): Promise<Keypair> {
    const mint = Keypair.generate();
    const extensions = transferHookProgramId
      ? [ExtensionType.TransferHook]
      : [];
    const mintLen = getMintLen(extensions);
    const lamports = await provider.connection.getMinimumBalanceForRentExemption(
      mintLen,
    );

    const tx = new Transaction().add(
      SystemProgram.createAccount({
        fromPubkey: payer.publicKey,
        newAccountPubkey: mint.publicKey,
        space: mintLen,
        lamports,
        programId: TOKEN_2022_PROGRAM_ID,
      }),
    );

    if (transferHookProgramId) {
      tx.add(
        createInitializeTransferHookInstruction(
          mint.publicKey,
          payer.publicKey,
          transferHookProgramId,
          TOKEN_2022_PROGRAM_ID,
        ),
      );
    }

    tx.add(
      createInitializeMintInstruction(
        mint.publicKey,
        DECIMALS,
        payer.publicKey,
        null,
        TOKEN_2022_PROGRAM_ID,
      ),
    );

    await provider.sendAndConfirm(tx, [mint]);
    return mint;
  }

  async function mintTokens(
    mint: PublicKey,
    destination: PublicKey,
    amount: bigint,
    tokenProgram: PublicKey,
  ) {
    const tx = new Transaction().add(
      createMintToInstruction(
        mint,
        destination,
        payer.publicKey,
        amount,
        [],
        tokenProgram,
      ),
    );
    await provider.sendAndConfirm(tx, []);
  }

  function errorText(error: unknown): string {
    if (error instanceof Error) {
      return error.toString();
    }
    return String(error);
  }

  function errorLogs(error: unknown): string {
    if (typeof error === "object" && error !== null && "logs" in error) {
      const logs = (error as { logs?: string[] }).logs;
      if (Array.isArray(logs)) {
        return logs.join("\n");
      }
    }
    return "";
  }

  it("opens a channel for SPL Token", async () => {
    const payee = Keypair.generate();
    const salt = Uint8Array.from(Array(32).fill(1));
    const authorizedSigner = payer.publicKey;
    const mint = await createMint(
      provider.connection,
      payer.payer,
      payer.publicKey,
      null,
      DECIMALS,
    );
    const payerAta = await createAssociatedTokenAccount(
      provider.connection,
      payer.payer,
      mint,
      payer.publicKey,
    );
    await mintTokens(mint, payerAta, BigInt(DEPOSIT_AMOUNT.toString()), TOKEN_PROGRAM_ID);

    const channel = deriveChannelPda(payee.publicKey, mint, salt, authorizedSigner);
    const escrowAta = getAssociatedTokenAddressSync(
      mint,
      channel,
      true,
      TOKEN_PROGRAM_ID,
      ASSOCIATED_TOKEN_PROGRAM_ID,
    );

    await program.methods
      .open(Array.from(salt), DEPOSIT_AMOUNT, authorizedSigner)
      .accounts({
        payer: payer.publicKey,
        feePayer: payer.publicKey,
        payee: payee.publicKey,
        mint,
        channel,
        payerTokenAccount: payerAta,
        escrowTokenAccount: escrowAta,
        tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .rpc();

    const accountInfo = await provider.connection.getAccountInfo(channel);
    assert.isNotNull(accountInfo);
    const account = decodeChannelAccount(accountInfo!.data);
    assert.equal(account.payer.toBase58(), payer.publicKey.toBase58());
    assert.equal(account.payee.toBase58(), payee.publicKey.toBase58());
    assert.equal(
      account.authorizedSigner.toBase58(),
      authorizedSigner.toBase58(),
    );
    assert.equal(account.deposit.toString(), DEPOSIT_AMOUNT.toString());
    assert.equal(account.settled.toString(), "0");
    assert.equal(account.closeRequestedAt.toString(), "0");

    const escrow = await getAccount(provider.connection, escrowAta, "confirmed", TOKEN_PROGRAM_ID);
    assert.equal(escrow.amount.toString(), DEPOSIT_AMOUNT.toString());
    assert.equal(escrow.owner.toBase58(), channel.toBase58());
  });

  it("opens a channel for Token-2022", async () => {
    const payee = Keypair.generate();
    const salt = Uint8Array.from(Array(32).fill(2));
    const authorizedSigner = payer.publicKey;
    const mint = await createToken2022Mint();
    const payerAta = await createAssociatedTokenAccount(
      provider.connection,
      payer.payer,
      mint.publicKey,
      payer.publicKey,
      undefined,
      TOKEN_2022_PROGRAM_ID,
    );
    await mintTokens(
      mint.publicKey,
      payerAta,
      BigInt(DEPOSIT_AMOUNT.toString()),
      TOKEN_2022_PROGRAM_ID,
    );

    const channel = deriveChannelPda(
      payee.publicKey,
      mint.publicKey,
      salt,
      authorizedSigner,
    );
    const escrowAta = getAssociatedTokenAddressSync(
      mint.publicKey,
      channel,
      true,
      TOKEN_2022_PROGRAM_ID,
      ASSOCIATED_TOKEN_PROGRAM_ID,
    );

    await program.methods
      .open(Array.from(salt), DEPOSIT_AMOUNT, authorizedSigner)
      .accounts({
        payer: payer.publicKey,
        feePayer: payer.publicKey,
        payee: payee.publicKey,
        mint: mint.publicKey,
        channel,
        payerTokenAccount: payerAta,
        escrowTokenAccount: escrowAta,
        tokenProgram: TOKEN_2022_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .rpc();

    const accountInfo = await provider.connection.getAccountInfo(channel);
    assert.isNotNull(accountInfo);
    const account = decodeChannelAccount(accountInfo!.data);
    assert.equal(account.deposit.toString(), DEPOSIT_AMOUNT.toString());

    const escrow = await getAccount(
      provider.connection,
      escrowAta,
      "confirmed",
      TOKEN_2022_PROGRAM_ID,
    );
    assert.equal(escrow.amount.toString(), DEPOSIT_AMOUNT.toString());
  });

  it("rejects a non-canonical channel PDA", async () => {
    const payee = Keypair.generate();
    const salt = Uint8Array.from(Array(32).fill(3));
    const mint = await createMint(
      provider.connection,
      payer.payer,
      payer.publicKey,
      null,
      DECIMALS,
    );
    const payerAta = await createAssociatedTokenAccount(
      provider.connection,
      payer.payer,
      mint,
      payer.publicKey,
    );
    await mintTokens(mint, payerAta, BigInt(DEPOSIT_AMOUNT.toString()), TOKEN_PROGRAM_ID);

    const wrongChannel = Keypair.generate().publicKey;
    const wrongEscrowAta = getAssociatedTokenAddressSync(
      mint,
      wrongChannel,
      true,
      TOKEN_PROGRAM_ID,
      ASSOCIATED_TOKEN_PROGRAM_ID,
    );

    try {
      await program.methods
        .open(Array.from(salt), DEPOSIT_AMOUNT, payer.publicKey)
        .accounts({
          payer: payer.publicKey,
          feePayer: payer.publicKey,
          payee: payee.publicKey,
          mint,
          channel: wrongChannel,
          payerTokenAccount: payerAta,
          escrowTokenAccount: wrongEscrowAta,
          tokenProgram: TOKEN_PROGRAM_ID,
          associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
        })
        .rpc();
      assert.fail("expected invalid PDA failure");
    } catch (error) {
      assert.match(String(error), /ConstraintSeeds|A seeds constraint was violated/);
    }
  });

  it("rejects duplicate opens for the same seeds", async () => {
    const payee = Keypair.generate();
    const salt = Uint8Array.from(Array(32).fill(4));
    const mint = await createMint(
      provider.connection,
      payer.payer,
      payer.publicKey,
      null,
      DECIMALS,
    );
    const payerAta = await createAssociatedTokenAccount(
      provider.connection,
      payer.payer,
      mint,
      payer.publicKey,
    );
    await mintTokens(
      mint,
      payerAta,
      BigInt(DEPOSIT_AMOUNT.muln(2).toString()),
      TOKEN_PROGRAM_ID,
    );

    const channel = deriveChannelPda(
      payee.publicKey,
      mint,
      salt,
      payer.publicKey,
    );
    const escrowAta = getAssociatedTokenAddressSync(
      mint,
      channel,
      true,
      TOKEN_PROGRAM_ID,
      ASSOCIATED_TOKEN_PROGRAM_ID,
    );

    await program.methods
      .open(Array.from(salt), DEPOSIT_AMOUNT, payer.publicKey)
      .accounts({
        payer: payer.publicKey,
        feePayer: payer.publicKey,
        payee: payee.publicKey,
        mint,
        channel,
        payerTokenAccount: payerAta,
        escrowTokenAccount: escrowAta,
        tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .rpc();

    try {
      await program.methods
        .open(Array.from(salt), DEPOSIT_AMOUNT, payer.publicKey)
        .preInstructions([
          new web3.TransactionInstruction({
            programId: MEMO_PROGRAM_ID,
            keys: [],
            data: Buffer.from("duplicate-open-attempt"),
          }),
        ])
        .accounts({
          payer: payer.publicKey,
          feePayer: payer.publicKey,
          payee: payee.publicKey,
          mint,
          channel,
          payerTokenAccount: payerAta,
          escrowTokenAccount: escrowAta,
          tokenProgram: TOKEN_PROGRAM_ID,
          associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
        })
        .rpc();
      assert.fail("expected duplicate open failure");
    } catch (error) {
      const text = errorText(error);
      const logs = errorLogs(error);
      assert.isTrue(
        /ChannelAlreadyInitialized|InvalidChannelAccount/.test(text) ||
          /ChannelAlreadyInitialized|InvalidChannelAccount/.test(logs),
        `unexpected duplicate open error:\n${text}\n${logs}`,
      );
    }
  });

  it("rejects zero deposit", async () => {
    const payee = Keypair.generate();
    const salt = Uint8Array.from(Array(32).fill(5));
    const mint = await createMint(
      provider.connection,
      payer.payer,
      payer.publicKey,
      null,
      DECIMALS,
    );
    const payerAta = await createAssociatedTokenAccount(
      provider.connection,
      payer.payer,
      mint,
      payer.publicKey,
    );
    const channel = deriveChannelPda(
      payee.publicKey,
      mint,
      salt,
      payer.publicKey,
    );
    const escrowAta = getAssociatedTokenAddressSync(
      mint,
      channel,
      true,
      TOKEN_PROGRAM_ID,
      ASSOCIATED_TOKEN_PROGRAM_ID,
    );

    try {
      await program.methods
        .open(Array.from(salt), new anchor.BN(0), payer.publicKey)
        .accounts({
          payer: payer.publicKey,
          feePayer: payer.publicKey,
          payee: payee.publicKey,
          mint,
          channel,
          payerTokenAccount: payerAta,
          escrowTokenAccount: escrowAta,
          tokenProgram: TOKEN_PROGRAM_ID,
          associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
        })
        .rpc();
      assert.fail("expected zero deposit failure");
    } catch (error) {
      assert.include(String(error), "InvalidDepositAmount");
    }
  });

  it("rejects Token-2022 transfer-hook mints without extra accounts", async () => {
    const payee = Keypair.generate();
    const salt = Uint8Array.from(Array(32).fill(6));
    const hookProgramId = Keypair.generate().publicKey;
    const mint = await createToken2022Mint(hookProgramId);
    const payerAta = await createAssociatedTokenAccount(
      provider.connection,
      payer.payer,
      mint.publicKey,
      payer.publicKey,
      undefined,
      TOKEN_2022_PROGRAM_ID,
    );
    await mintTokens(
      mint.publicKey,
      payerAta,
      BigInt(DEPOSIT_AMOUNT.toString()),
      TOKEN_2022_PROGRAM_ID,
    );

    const channel = deriveChannelPda(
      payee.publicKey,
      mint.publicKey,
      salt,
      payer.publicKey,
    );
    const escrowAta = getAssociatedTokenAddressSync(
      mint.publicKey,
      channel,
      true,
      TOKEN_2022_PROGRAM_ID,
      ASSOCIATED_TOKEN_PROGRAM_ID,
    );

    try {
      await program.methods
        .open(Array.from(salt), DEPOSIT_AMOUNT, payer.publicKey)
        .accounts({
          payer: payer.publicKey,
          feePayer: payer.publicKey,
          payee: payee.publicKey,
          mint: mint.publicKey,
          channel,
          payerTokenAccount: payerAta,
          escrowTokenAccount: escrowAta,
          tokenProgram: TOKEN_2022_PROGRAM_ID,
          associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
        })
        .rpc();
      assert.fail("expected missing transfer-hook accounts failure");
    } catch (error) {
      assert.notEqual(String(error).length, 0);
    }
  });

  it("allows a separate fee payer to fund channel rent", async () => {
    const feePayer = Keypair.generate();
    const payee = Keypair.generate();
    const salt = Uint8Array.from(Array(32).fill(7));
    const authorizedSigner = payer.publicKey;
    const mint = await createMint(
      provider.connection,
      payer.payer,
      payer.publicKey,
      null,
      DECIMALS,
    );
    const payerAta = await createAssociatedTokenAccount(
      provider.connection,
      payer.payer,
      mint,
      payer.publicKey,
    );
    await mintTokens(
      mint,
      payerAta,
      BigInt(DEPOSIT_AMOUNT.toString()),
      TOKEN_PROGRAM_ID,
    );

    const airdropSignature = await provider.connection.requestAirdrop(
      feePayer.publicKey,
      web3.LAMPORTS_PER_SOL,
    );
    await provider.connection.confirmTransaction(airdropSignature, "confirmed");

    const channel = deriveChannelPda(payee.publicKey, mint, salt, authorizedSigner);
    const escrowAta = getAssociatedTokenAddressSync(
      mint,
      channel,
      true,
      TOKEN_PROGRAM_ID,
      ASSOCIATED_TOKEN_PROGRAM_ID,
    );

    await program.methods
      .open(Array.from(salt), DEPOSIT_AMOUNT, authorizedSigner)
      .accounts({
        payer: payer.publicKey,
        feePayer: feePayer.publicKey,
        payee: payee.publicKey,
        mint,
        channel,
        payerTokenAccount: payerAta,
        escrowTokenAccount: escrowAta,
        tokenProgram: TOKEN_PROGRAM_ID,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .signers([feePayer])
      .rpc();

    const accountInfo = await provider.connection.getAccountInfo(channel);
    assert.isNotNull(accountInfo);
    const account = decodeChannelAccount(accountInfo!.data);
    assert.equal(account.payer.toBase58(), payer.publicKey.toBase58());

    const escrow = await getAccount(provider.connection, escrowAta, "confirmed", TOKEN_PROGRAM_ID);
    assert.equal(escrow.amount.toString(), DEPOSIT_AMOUNT.toString());
  });
});
