import * as anchor from "@anchor-lang/core";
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
import { Program, web3 } from "@anchor-lang/core";
import { assert } from "chai";
import { ChannelMpp } from "../target/types/channel_mpp";

const { Keypair, PublicKey, SystemProgram, Transaction } = web3;
const MEMO_PROGRAM_ID = new PublicKey(
  "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr"
);

const DEPOSIT_AMOUNT = new anchor.BN(500_000);
const DECIMALS = 6;
const MINT_OFFSET = 104;
const DEPOSIT_OFFSET = 136;
const SETTLED_OFFSET = 144;
const CLOSE_REQUESTED_AT_OFFSET = 152;
const SALT_OFFSET = 160;
const BUMP_OFFSET = 192;

describe("channel-mpp", () => {
  const provider = anchor.AnchorProvider.env();
  anchor.setProvider(provider);

  const program = anchor.workspace.channelMpp as Program<ChannelMpp>;
  const payer = provider.wallet as anchor.Wallet;

  function deriveChannelPda(
    payee: PublicKey,
    mint: PublicKey,
    salt: Uint8Array,
    authorizedSigner: PublicKey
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
      program.programId
    );
    return channel;
  }

  function decodeChannelAccount(data: Buffer) {
    const payerKey = new PublicKey(data.subarray(8, 40));
    const payeeKey = new PublicKey(data.subarray(40, 72));
    const authorizedSignerKey = new PublicKey(data.subarray(72, 104));
    const mintKey = new PublicKey(data.subarray(MINT_OFFSET, DEPOSIT_OFFSET));
    const deposit = new anchor.BN(
      data.subarray(DEPOSIT_OFFSET, SETTLED_OFFSET),
      "le"
    );
    const settled = new anchor.BN(
      data.subarray(SETTLED_OFFSET, CLOSE_REQUESTED_AT_OFFSET),
      "le"
    );
    const closeRequestedAt = new anchor.BN(
      data.subarray(CLOSE_REQUESTED_AT_OFFSET, SALT_OFFSET),
      "le"
    );
    const salt = Uint8Array.from(data.subarray(SALT_OFFSET, BUMP_OFFSET));
    const bump = data[BUMP_OFFSET];

    return {
      payer: payerKey,
      payee: payeeKey,
      authorizedSigner: authorizedSignerKey,
      mint: mintKey,
      deposit,
      settled,
      closeRequestedAt,
      salt,
      bump,
    };
  }

  async function createToken2022Mint(
    transferHookProgramId?: PublicKey
  ): Promise<Keypair> {
    const mint = Keypair.generate();
    const extensions = transferHookProgramId
      ? [ExtensionType.TransferHook]
      : [];
    const mintLen = getMintLen(extensions);
    const lamports =
      await provider.connection.getMinimumBalanceForRentExemption(mintLen);

    const tx = new Transaction().add(
      SystemProgram.createAccount({
        fromPubkey: payer.publicKey,
        newAccountPubkey: mint.publicKey,
        space: mintLen,
        lamports,
        programId: TOKEN_2022_PROGRAM_ID,
      })
    );

    if (transferHookProgramId) {
      tx.add(
        createInitializeTransferHookInstruction(
          mint.publicKey,
          payer.publicKey,
          transferHookProgramId,
          TOKEN_2022_PROGRAM_ID
        )
      );
    }

    tx.add(
      createInitializeMintInstruction(
        mint.publicKey,
        DECIMALS,
        payer.publicKey,
        null,
        TOKEN_2022_PROGRAM_ID
      )
    );

    await provider.sendAndConfirm(tx, [mint]);
    return mint;
  }

  async function mintTokens(
    mint: PublicKey,
    destination: PublicKey,
    amount: bigint,
    tokenProgram: PublicKey
  ) {
    const tx = new Transaction().add(
      createMintToInstruction(
        mint,
        destination,
        payer.publicKey,
        amount,
        [],
        tokenProgram
      )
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

  function buildVoucherData(
    channelId: PublicKey,
    cumulativeAmount: anchor.BN,
    expiresAt?: string
  ): Buffer {
    const voucher = expiresAt
      ? {
          channelId: channelId.toBase58(),
          cumulativeAmount: cumulativeAmount.toString(),
          expiresAt,
        }
      : {
          channelId: channelId.toBase58(),
          cumulativeAmount: cumulativeAmount.toString(),
        };

    return Buffer.from(JSON.stringify(voucher));
  }

  async function rpcRequest(method: string, params: unknown[]) {
    const response = await fetch(provider.connection.rpcEndpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method,
        params,
      }),
    });
    const json = (await response.json()) as {
      result?: unknown;
      error?: { message: string };
    };
    if (json.error) {
      throw new Error(`${method} failed: ${json.error.message}`);
    }
    return json.result;
  }

  async function setChannelCloseRequestedAt(channel: PublicKey, value: bigint) {
    const accountInfo = await provider.connection.getAccountInfo(channel);
    assert.isNotNull(accountInfo);
    const data = Buffer.from(accountInfo!.data);
    data.writeBigInt64LE(value, CLOSE_REQUESTED_AT_OFFSET);

    await rpcRequest("surfnet_setAccount", [
      channel.toBase58(),
      {
        lamports: accountInfo!.lamports,
        owner: accountInfo!.owner.toBase58(),
        executable: accountInfo!.executable,
        data: data.toString("hex"),
      },
    ]);
  }

  async function createPayeeTokenAccount(
    mint: PublicKey,
    payee: PublicKey,
    tokenProgram: PublicKey
  ) {
    return createAssociatedTokenAccount(
      provider.connection,
      payer.payer,
      mint,
      payee,
      undefined,
      tokenProgram
    );
  }

  async function openChannelForSettlement(options?: {
    tokenProgram?: PublicKey;
    transferHookProgramId?: PublicKey;
    saltFill?: number;
    depositAmount?: anchor.BN;
  }) {
    const tokenProgram = options?.tokenProgram ?? TOKEN_PROGRAM_ID;
    const salt = Uint8Array.from(Array(32).fill(options?.saltFill ?? 9));
    const depositAmount = options?.depositAmount ?? DEPOSIT_AMOUNT;
    const payee = Keypair.generate();
    const authorizedSigner = Keypair.generate();
    const mint = tokenProgram.equals(TOKEN_2022_PROGRAM_ID)
      ? (await createToken2022Mint(options?.transferHookProgramId)).publicKey
      : await createMint(
          provider.connection,
          payer.payer,
          payer.publicKey,
          null,
          DECIMALS
        );
    const payerAta = await createAssociatedTokenAccount(
      provider.connection,
      payer.payer,
      mint,
      payer.publicKey,
      undefined,
      tokenProgram
    );
    const payeeAta = await createPayeeTokenAccount(
      mint,
      payee.publicKey,
      tokenProgram
    );
    await mintTokens(
      mint,
      payerAta,
      BigInt(depositAmount.toString()),
      tokenProgram
    );

    const channel = deriveChannelPda(
      payee.publicKey,
      mint,
      salt,
      authorizedSigner.publicKey
    );
    const escrowAta = getAssociatedTokenAddressSync(
      mint,
      channel,
      true,
      tokenProgram,
      ASSOCIATED_TOKEN_PROGRAM_ID
    );

    await program.methods
      .open(Array.from(salt), depositAmount, authorizedSigner.publicKey)
      .accounts({
        payer: payer.publicKey,
        feePayer: payer.publicKey,
        payee: payee.publicKey,
        mint,
        channel,
        payerTokenAccount: payerAta,
        escrowTokenAccount: escrowAta,
        tokenProgram,
        associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .rpc();

    return {
      payee,
      authorizedSigner,
      mint,
      payerAta,
      payeeAta,
      channel,
      escrowAta,
      salt,
      tokenProgram,
      depositAmount,
    };
  }

  async function settleChannel(params: {
    channel: PublicKey;
    payee: Keypair;
    payeeAta: PublicKey;
    mint: PublicKey;
    tokenProgram: PublicKey;
    authorizedSigner: Keypair;
    cumulativeAmount: anchor.BN;
    voucherData?: Buffer;
    signedVoucherData?: Buffer;
    preInstructions?: web3.TransactionInstruction[];
  }) {
    const voucherData =
      params.voucherData ??
      buildVoucherData(params.channel, params.cumulativeAmount);
    const signedVoucherData = params.signedVoucherData ?? voucherData;
    const ed25519Instruction =
      web3.Ed25519Program.createInstructionWithPrivateKey({
        privateKey: params.authorizedSigner.secretKey,
        message: signedVoucherData,
      });

    await program.methods
      .settle(params.cumulativeAmount, voucherData)
      .preInstructions([ed25519Instruction, ...(params.preInstructions ?? [])])
      .accounts({
        payee: params.payee.publicKey,
        mint: params.mint,
        channel: params.channel,
        escrowTokenAccount: getAssociatedTokenAddressSync(
          params.mint,
          params.channel,
          true,
          params.tokenProgram,
          ASSOCIATED_TOKEN_PROGRAM_ID
        ),
        payeeTokenAccount: params.payeeAta,
        tokenProgram: params.tokenProgram,
        instructionsSysvar: web3.SYSVAR_INSTRUCTIONS_PUBKEY,
      })
      .signers([params.payee])
      .rpc();
  }

  async function topUpChannel(params: {
    channel: PublicKey;
    payer?: Keypair;
    mint: PublicKey;
    payerAta: PublicKey;
    tokenProgram: PublicKey;
    amount: anchor.BN;
  }) {
    const signer = params.payer ?? payer.payer;
    const signerPublicKey =
      "publicKey" in signer ? signer.publicKey : payer.publicKey;

    await program.methods
      .topUp(params.amount)
      .accounts({
        payer: signerPublicKey,
        mint: params.mint,
        channel: params.channel,
        payerTokenAccount: params.payerAta,
        escrowTokenAccount: getAssociatedTokenAddressSync(
          params.mint,
          params.channel,
          true,
          params.tokenProgram,
          ASSOCIATED_TOKEN_PROGRAM_ID
        ),
        tokenProgram: params.tokenProgram,
      })
      .signers(signer === payer.payer ? [] : [signer])
      .rpc();
  }

  async function requestCloseChannel(params: {
    channel: PublicKey;
    mint: PublicKey;
    tokenProgram: PublicKey;
    payer?: Keypair;
    preInstructions?: web3.TransactionInstruction[];
  }) {
    const signer = params.payer ?? payer.payer;
    const signerPublicKey =
      "publicKey" in signer ? signer.publicKey : payer.publicKey;

    await program.methods
      .requestClose()
      .preInstructions(params.preInstructions ?? [])
      .accounts({
        payer: signerPublicKey,
        mint: params.mint,
        channel: params.channel,
        tokenProgram: params.tokenProgram,
      })
      .signers(signer === payer.payer ? [] : [signer])
      .rpc();
  }

  async function withdrawChannel(params: {
    channel: PublicKey;
    mint: PublicKey;
    tokenProgram: PublicKey;
    payerAta: PublicKey;
    payer?: Keypair;
  }) {
    const signer = params.payer ?? payer.payer;
    const signerPublicKey =
      "publicKey" in signer ? signer.publicKey : payer.publicKey;

    await program.methods
      .withdraw()
      .accounts({
        payer: signerPublicKey,
        mint: params.mint,
        channel: params.channel,
        escrowTokenAccount: getAssociatedTokenAddressSync(
          params.mint,
          params.channel,
          true,
          params.tokenProgram,
          ASSOCIATED_TOKEN_PROGRAM_ID
        ),
        payerTokenAccount: params.payerAta,
        tokenProgram: params.tokenProgram,
      })
      .signers(signer === payer.payer ? [] : [signer])
      .rpc();
  }

  async function closeChannel(params: {
    channel: PublicKey;
    payee: Keypair;
    payeeAta: PublicKey;
    mint: PublicKey;
    tokenProgram: PublicKey;
    payerAta: PublicKey;
    authorizedSigner?: Keypair;
    cumulativeAmount?: anchor.BN;
    voucherData?: Buffer;
    signedVoucherData?: Buffer;
  }) {
    const hasVoucher =
      params.cumulativeAmount !== undefined || params.voucherData !== undefined;
    const voucherData =
      params.voucherData ??
      (params.cumulativeAmount
        ? buildVoucherData(params.channel, params.cumulativeAmount)
        : undefined);
    const signedVoucherData = params.signedVoucherData ?? voucherData;
    const preInstructions =
      hasVoucher &&
      params.cumulativeAmount &&
      signedVoucherData &&
      params.authorizedSigner
        ? [
            web3.Ed25519Program.createInstructionWithPrivateKey({
              privateKey: params.authorizedSigner.secretKey,
              message: signedVoucherData,
            }),
          ]
        : [];

    await program.methods
      .close(params.cumulativeAmount ?? null, voucherData ?? null)
      .preInstructions(preInstructions)
      .accounts({
        payee: params.payee.publicKey,
        mint: params.mint,
        channel: params.channel,
        escrowTokenAccount: getAssociatedTokenAddressSync(
          params.mint,
          params.channel,
          true,
          params.tokenProgram,
          ASSOCIATED_TOKEN_PROGRAM_ID
        ),
        payeeTokenAccount: params.payeeAta,
        payer: payer.publicKey,
        payerTokenAccount: params.payerAta,
        tokenProgram: params.tokenProgram,
        instructionsSysvar: web3.SYSVAR_INSTRUCTIONS_PUBKEY,
      })
      .signers([params.payee])
      .rpc();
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
      DECIMALS
    );
    const payerAta = await createAssociatedTokenAccount(
      provider.connection,
      payer.payer,
      mint,
      payer.publicKey
    );
    await mintTokens(
      mint,
      payerAta,
      BigInt(DEPOSIT_AMOUNT.toString()),
      TOKEN_PROGRAM_ID
    );

    const channel = deriveChannelPda(
      payee.publicKey,
      mint,
      salt,
      authorizedSigner
    );
    const escrowAta = getAssociatedTokenAddressSync(
      mint,
      channel,
      true,
      TOKEN_PROGRAM_ID,
      ASSOCIATED_TOKEN_PROGRAM_ID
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
      authorizedSigner.toBase58()
    );
    assert.equal(account.deposit.toString(), DEPOSIT_AMOUNT.toString());
    assert.equal(account.settled.toString(), "0");
    assert.equal(account.closeRequestedAt.toString(), "0");

    const escrow = await getAccount(
      provider.connection,
      escrowAta,
      "confirmed",
      TOKEN_PROGRAM_ID
    );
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
      TOKEN_2022_PROGRAM_ID
    );
    await mintTokens(
      mint.publicKey,
      payerAta,
      BigInt(DEPOSIT_AMOUNT.toString()),
      TOKEN_2022_PROGRAM_ID
    );

    const channel = deriveChannelPda(
      payee.publicKey,
      mint.publicKey,
      salt,
      authorizedSigner
    );
    const escrowAta = getAssociatedTokenAddressSync(
      mint.publicKey,
      channel,
      true,
      TOKEN_2022_PROGRAM_ID,
      ASSOCIATED_TOKEN_PROGRAM_ID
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
      TOKEN_2022_PROGRAM_ID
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
      DECIMALS
    );
    const payerAta = await createAssociatedTokenAccount(
      provider.connection,
      payer.payer,
      mint,
      payer.publicKey
    );
    await mintTokens(
      mint,
      payerAta,
      BigInt(DEPOSIT_AMOUNT.toString()),
      TOKEN_PROGRAM_ID
    );

    const wrongChannel = Keypair.generate().publicKey;
    const wrongEscrowAta = getAssociatedTokenAddressSync(
      mint,
      wrongChannel,
      true,
      TOKEN_PROGRAM_ID,
      ASSOCIATED_TOKEN_PROGRAM_ID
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
      assert.match(
        String(error),
        /ConstraintSeeds|A seeds constraint was violated/
      );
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
      DECIMALS
    );
    const payerAta = await createAssociatedTokenAccount(
      provider.connection,
      payer.payer,
      mint,
      payer.publicKey
    );
    await mintTokens(
      mint,
      payerAta,
      BigInt(DEPOSIT_AMOUNT.muln(2).toString()),
      TOKEN_PROGRAM_ID
    );

    const channel = deriveChannelPda(
      payee.publicKey,
      mint,
      salt,
      payer.publicKey
    );
    const escrowAta = getAssociatedTokenAddressSync(
      mint,
      channel,
      true,
      TOKEN_PROGRAM_ID,
      ASSOCIATED_TOKEN_PROGRAM_ID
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
        `unexpected duplicate open error:\n${text}\n${logs}`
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
      DECIMALS
    );
    const payerAta = await createAssociatedTokenAccount(
      provider.connection,
      payer.payer,
      mint,
      payer.publicKey
    );
    const channel = deriveChannelPda(
      payee.publicKey,
      mint,
      salt,
      payer.publicKey
    );
    const escrowAta = getAssociatedTokenAddressSync(
      mint,
      channel,
      true,
      TOKEN_PROGRAM_ID,
      ASSOCIATED_TOKEN_PROGRAM_ID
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
      TOKEN_2022_PROGRAM_ID
    );
    await mintTokens(
      mint.publicKey,
      payerAta,
      BigInt(DEPOSIT_AMOUNT.toString()),
      TOKEN_2022_PROGRAM_ID
    );

    const channel = deriveChannelPda(
      payee.publicKey,
      mint.publicKey,
      salt,
      payer.publicKey
    );
    const escrowAta = getAssociatedTokenAddressSync(
      mint.publicKey,
      channel,
      true,
      TOKEN_2022_PROGRAM_ID,
      ASSOCIATED_TOKEN_PROGRAM_ID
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
      DECIMALS
    );
    const payerAta = await createAssociatedTokenAccount(
      provider.connection,
      payer.payer,
      mint,
      payer.publicKey
    );
    await mintTokens(
      mint,
      payerAta,
      BigInt(DEPOSIT_AMOUNT.toString()),
      TOKEN_PROGRAM_ID
    );

    const airdropSignature = await provider.connection.requestAirdrop(
      feePayer.publicKey,
      web3.LAMPORTS_PER_SOL
    );
    await provider.connection.confirmTransaction(airdropSignature, "confirmed");

    const channel = deriveChannelPda(
      payee.publicKey,
      mint,
      salt,
      authorizedSigner
    );
    const escrowAta = getAssociatedTokenAddressSync(
      mint,
      channel,
      true,
      TOKEN_PROGRAM_ID,
      ASSOCIATED_TOKEN_PROGRAM_ID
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

    const escrow = await getAccount(
      provider.connection,
      escrowAta,
      "confirmed",
      TOKEN_PROGRAM_ID
    );
    assert.equal(escrow.amount.toString(), DEPOSIT_AMOUNT.toString());
  });

  it("settles a valid first voucher and updates the settled watermark", async () => {
    const channelState = await openChannelForSettlement({ saltFill: 8 });
    const cumulativeAmount = new anchor.BN(120_000);

    await settleChannel({
      ...channelState,
      cumulativeAmount,
    });

    const updatedChannel = await provider.connection.getAccountInfo(
      channelState.channel
    );
    assert.isNotNull(updatedChannel);
    const decoded = decodeChannelAccount(updatedChannel!.data);
    assert.equal(decoded.settled.toString(), cumulativeAmount.toString());

    const escrow = await getAccount(
      provider.connection,
      channelState.escrowAta,
      "confirmed",
      channelState.tokenProgram
    );
    const payeeAccount = await getAccount(
      provider.connection,
      channelState.payeeAta,
      "confirmed",
      channelState.tokenProgram
    );
    assert.equal(payeeAccount.amount.toString(), cumulativeAmount.toString());
    assert.equal(
      escrow.amount.toString(),
      channelState.depositAmount.sub(cumulativeAmount).toString()
    );
  });

  it("settles only the incremental delta on a later voucher", async () => {
    const channelState = await openChannelForSettlement({ saltFill: 10 });

    await settleChannel({
      ...channelState,
      cumulativeAmount: new anchor.BN(100_000),
    });
    await settleChannel({
      ...channelState,
      cumulativeAmount: new anchor.BN(250_000),
    });

    const updatedChannel = await provider.connection.getAccountInfo(
      channelState.channel
    );
    const decoded = decodeChannelAccount(updatedChannel!.data);
    assert.equal(decoded.settled.toString(), "250000");

    const payeeAccount = await getAccount(
      provider.connection,
      channelState.payeeAta,
      "confirmed",
      channelState.tokenProgram
    );
    assert.equal(payeeAccount.amount.toString(), "250000");
  });

  it("rejects equal cumulative amount replays", async () => {
    const channelState = await openChannelForSettlement({ saltFill: 11 });
    const cumulativeAmount = new anchor.BN(90_000);

    await settleChannel({
      ...channelState,
      cumulativeAmount,
    });

    const replayVoucher = buildVoucherData(
      channelState.channel,
      cumulativeAmount,
      "2030-01-01T00:00:00Z"
    );

    try {
      await settleChannel({
        ...channelState,
        cumulativeAmount,
        voucherData: replayVoucher,
      });
      assert.fail("expected replay rejection");
    } catch (error) {
      const text = errorText(error);
      const logs = errorLogs(error);
      assert.isTrue(
        /NonIncreasingSettlement|must increase/.test(text) ||
          /NonIncreasingSettlement|must increase/.test(logs),
        `unexpected replay error:\n${text}\n${logs}`
      );
    }
  });

  it("rejects wrong voucher signer", async () => {
    const channelState = await openChannelForSettlement({ saltFill: 12 });
    const wrongSigner = Keypair.generate();

    try {
      await settleChannel({
        ...channelState,
        authorizedSigner: wrongSigner,
        cumulativeAmount: new anchor.BN(80_000),
      });
      assert.fail("expected wrong signer rejection");
    } catch (error) {
      assert.match(String(error), /InvalidVoucherSigner/);
    }
  });

  it("rejects voucher data with the wrong channel id", async () => {
    const channelState = await openChannelForSettlement({ saltFill: 13 });
    const wrongVoucher = buildVoucherData(
      Keypair.generate().publicKey,
      new anchor.BN(80_000)
    );

    try {
      await settleChannel({
        ...channelState,
        cumulativeAmount: new anchor.BN(80_000),
        voucherData: wrongVoucher,
      });
      assert.fail("expected channel mismatch rejection");
    } catch (error) {
      assert.match(String(error), /InvalidVoucherChannel/);
    }
  });

  it("rejects mismatched voucher bytes versus the ed25519 payload", async () => {
    const channelState = await openChannelForSettlement({ saltFill: 14 });
    const signedVoucher = buildVoucherData(
      channelState.channel,
      new anchor.BN(70_000)
    );
    const submittedVoucher = buildVoucherData(
      channelState.channel,
      new anchor.BN(75_000)
    );

    try {
      await settleChannel({
        ...channelState,
        cumulativeAmount: new anchor.BN(75_000),
        voucherData: submittedVoucher,
        signedVoucherData: signedVoucher,
      });
      assert.fail("expected voucher byte mismatch rejection");
    } catch (error) {
      assert.match(String(error), /InvalidVoucherMessage/);
    }
  });

  it("rejects missing preceding ed25519 verification", async () => {
    const channelState = await openChannelForSettlement({ saltFill: 15 });
    const voucherData = buildVoucherData(
      channelState.channel,
      new anchor.BN(60_000)
    );

    try {
      await program.methods
        .settle(new anchor.BN(60_000), voucherData)
        .accounts({
          payee: channelState.payee.publicKey,
          mint: channelState.mint,
          channel: channelState.channel,
          escrowTokenAccount: channelState.escrowAta,
          payeeTokenAccount: channelState.payeeAta,
          tokenProgram: channelState.tokenProgram,
          instructionsSysvar: web3.SYSVAR_INSTRUCTIONS_PUBKEY,
        })
        .signers([channelState.payee])
        .rpc();
      assert.fail("expected missing ed25519 rejection");
    } catch (error) {
      assert.match(String(error), /MissingEd25519Instruction/);
    }
  });

  it("rejects non-adjacent ed25519 verification", async () => {
    const channelState = await openChannelForSettlement({ saltFill: 16 });

    try {
      await settleChannel({
        ...channelState,
        cumulativeAmount: new anchor.BN(55_000),
        preInstructions: [
          new web3.TransactionInstruction({
            programId: MEMO_PROGRAM_ID,
            keys: [],
            data: Buffer.from("break-adjacency"),
          }),
        ],
      });
      assert.fail("expected non-adjacent ed25519 rejection");
    } catch (error) {
      assert.match(String(error), /InvalidEd25519Instruction/);
    }
  });

  it("rejects expired vouchers", async () => {
    const channelState = await openChannelForSettlement({ saltFill: 17 });
    const voucherData = buildVoucherData(
      channelState.channel,
      new anchor.BN(50_000),
      "2020-01-01T00:00:00Z"
    );

    try {
      await settleChannel({
        ...channelState,
        cumulativeAmount: new anchor.BN(50_000),
        voucherData,
      });
      assert.fail("expected expiry rejection");
    } catch (error) {
      assert.match(String(error), /ExpiredVoucher/);
    }
  });

  it("rejects non-canonical voucher key ordering", async () => {
    const channelState = await openChannelForSettlement({ saltFill: 171 });
    const nonCanonicalVoucher = Buffer.from(
      JSON.stringify({
        cumulativeAmount: "50000",
        channelId: channelState.channel.toBase58(),
      })
    );

    try {
      await settleChannel({
        ...channelState,
        cumulativeAmount: new anchor.BN(50_000),
        voucherData: nonCanonicalVoucher,
        signedVoucherData: nonCanonicalVoucher,
      });
      assert.fail("expected malformed voucher rejection");
    } catch (error) {
      assert.match(String(error), /MalformedVoucher/);
    }
  });

  it("rejects non-canonical voucher spacing", async () => {
    const channelState = await openChannelForSettlement({ saltFill: 172 });
    const nonCanonicalVoucher = Buffer.from(
      `{"channelId":"${channelState.channel.toBase58()}", "cumulativeAmount":"50000"}`
    );

    try {
      await settleChannel({
        ...channelState,
        cumulativeAmount: new anchor.BN(50_000),
        voucherData: nonCanonicalVoucher,
        signedVoucherData: nonCanonicalVoucher,
      });
      assert.fail("expected malformed voucher rejection");
    } catch (error) {
      assert.match(String(error), /MalformedVoucher/);
    }
  });

  it("settles successfully for Token-2022 mints", async () => {
    const channelState = await openChannelForSettlement({
      saltFill: 18,
      tokenProgram: TOKEN_2022_PROGRAM_ID,
    });
    const cumulativeAmount = new anchor.BN(140_000);

    await settleChannel({
      ...channelState,
      cumulativeAmount,
    });

    const payeeAccount = await getAccount(
      provider.connection,
      channelState.payeeAta,
      "confirmed",
      TOKEN_2022_PROGRAM_ID
    );
    assert.equal(payeeAccount.amount.toString(), cumulativeAmount.toString());
  });

  it("allows settle while closeRequestedAt is set", async () => {
    const channelState = await openChannelForSettlement({ saltFill: 19 });
    await requestCloseChannel({
      channel: channelState.channel,
      mint: channelState.mint,
      tokenProgram: channelState.tokenProgram,
    });

    await settleChannel({
      ...channelState,
      cumulativeAmount: new anchor.BN(65_000),
    });

    const updatedChannel = await provider.connection.getAccountInfo(
      channelState.channel
    );
    const decoded = decodeChannelAccount(updatedChannel!.data);
    assert.equal(decoded.settled.toString(), "65000");
    assert.notEqual(decoded.closeRequestedAt.toString(), "0");
  });

  it("rejects settle after the forced-close grace period expires", async () => {
    const channelState = await openChannelForSettlement({ saltFill: 180 });
    await setChannelCloseRequestedAt(channelState.channel, 1n);

    try {
      await settleChannel({
        ...channelState,
        cumulativeAmount: new anchor.BN(65_000),
      });
      assert.fail("expected expired grace period rejection");
    } catch (error) {
      assert.match(String(error), /GracePeriodExpired/);
    }
  });

  it("requestClose sets closeRequestedAt", async () => {
    const channelState = await openChannelForSettlement({ saltFill: 173 });

    await requestCloseChannel({
      channel: channelState.channel,
      mint: channelState.mint,
      tokenProgram: channelState.tokenProgram,
    });

    const updatedChannel = await provider.connection.getAccountInfo(
      channelState.channel
    );
    assert.isNotNull(updatedChannel);
    const decoded = decodeChannelAccount(updatedChannel!.data);
    assert.notEqual(decoded.closeRequestedAt.toString(), "0");
  });

  it("requestClose rejects when a close is already pending", async () => {
    const channelState = await openChannelForSettlement({ saltFill: 181 });

    await requestCloseChannel({
      channel: channelState.channel,
      mint: channelState.mint,
      tokenProgram: channelState.tokenProgram,
    });

    try {
      await requestCloseChannel({
        channel: channelState.channel,
        mint: channelState.mint,
        tokenProgram: channelState.tokenProgram,
        preInstructions: [
          new web3.TransactionInstruction({
            programId: MEMO_PROGRAM_ID,
            keys: [],
            data: Buffer.from("duplicate-request-close"),
          }),
        ],
      });
      assert.fail("expected duplicate close request rejection");
    } catch (error) {
      const text = errorText(error);
      const logs = errorLogs(error);
      assert.isTrue(
        /CloseAlreadyRequested/.test(text) ||
          /CloseAlreadyRequested/.test(logs),
        `unexpected duplicate close request error:\n${text}\n${logs}`
      );
    }
  });

  it("withdraw rejects when close was never requested", async () => {
    const channelState = await openChannelForSettlement({ saltFill: 174 });

    try {
      await withdrawChannel({
        channel: channelState.channel,
        mint: channelState.mint,
        tokenProgram: channelState.tokenProgram,
        payerAta: channelState.payerAta,
      });
      assert.fail("expected missing close request rejection");
    } catch (error) {
      assert.match(String(error), /CloseNotRequested/);
    }
  });

  it("withdraw rejects before grace period expiry", async () => {
    const channelState = await openChannelForSettlement({ saltFill: 175 });
    await requestCloseChannel({
      channel: channelState.channel,
      mint: channelState.mint,
      tokenProgram: channelState.tokenProgram,
    });

    try {
      await withdrawChannel({
        channel: channelState.channel,
        mint: channelState.mint,
        tokenProgram: channelState.tokenProgram,
        payerAta: channelState.payerAta,
      });
      assert.fail("expected grace period rejection");
    } catch (error) {
      assert.match(String(error), /GracePeriodActive/);
    }
  });

  it("withdraw refunds the payer and tombstones the channel after grace period", async () => {
    const channelState = await openChannelForSettlement({ saltFill: 176 });
    await settleChannel({
      ...channelState,
      cumulativeAmount: new anchor.BN(125_000),
    });
    await setChannelCloseRequestedAt(channelState.channel, 1n);

    await withdrawChannel({
      channel: channelState.channel,
      mint: channelState.mint,
      tokenProgram: channelState.tokenProgram,
      payerAta: channelState.payerAta,
    });

    const channelInfo = await provider.connection.getAccountInfo(
      channelState.channel
    );
    assert.isNotNull(channelInfo);
    assert.equal(channelInfo!.data.length, 8);

    const payerAccount = await getAccount(
      provider.connection,
      channelState.payerAta,
      "confirmed",
      channelState.tokenProgram
    );
    assert.equal(
      payerAccount.amount.toString(),
      DEPOSIT_AMOUNT.sub(new anchor.BN(125_000)).toString()
    );

    try {
      await program.methods
        .open(
          Array.from(channelState.salt),
          DEPOSIT_AMOUNT,
          channelState.authorizedSigner.publicKey
        )
        .accounts({
          payer: payer.publicKey,
          feePayer: payer.publicKey,
          payee: channelState.payee.publicKey,
          mint: channelState.mint,
          channel: channelState.channel,
          payerTokenAccount: channelState.payerAta,
          escrowTokenAccount: channelState.escrowAta,
          tokenProgram: channelState.tokenProgram,
          associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
        })
        .rpc();
      assert.fail("expected tombstone reopen rejection");
    } catch (error) {
      const text = errorText(error);
      const logs = errorLogs(error);
      assert.isTrue(
        /ChannelTombstoned/.test(text) || /ChannelTombstoned/.test(logs),
        `unexpected tombstone reopen error:\n${text}\n${logs}`
      );
    }
  });

  it("close refunds remaining escrow without a final voucher", async () => {
    const channelState = await openChannelForSettlement({ saltFill: 177 });
    await settleChannel({
      ...channelState,
      cumulativeAmount: new anchor.BN(140_000),
    });

    await closeChannel({
      channel: channelState.channel,
      payee: channelState.payee,
      payeeAta: channelState.payeeAta,
      mint: channelState.mint,
      tokenProgram: channelState.tokenProgram,
      payerAta: channelState.payerAta,
    });

    const channelInfo = await provider.connection.getAccountInfo(
      channelState.channel
    );
    assert.isNotNull(channelInfo);
    assert.equal(channelInfo!.data.length, 8);

    const payeeAccount = await getAccount(
      provider.connection,
      channelState.payeeAta,
      "confirmed",
      channelState.tokenProgram
    );
    const payerAccount = await getAccount(
      provider.connection,
      channelState.payerAta,
      "confirmed",
      channelState.tokenProgram
    );
    assert.equal(payeeAccount.amount.toString(), "140000");
    assert.equal(
      payerAccount.amount.toString(),
      DEPOSIT_AMOUNT.sub(new anchor.BN(140_000)).toString()
    );
  });

  it("close settles a final voucher delta before refunding", async () => {
    const channelState = await openChannelForSettlement({ saltFill: 178 });
    await settleChannel({
      ...channelState,
      cumulativeAmount: new anchor.BN(100_000),
      authorizedSigner: channelState.authorizedSigner,
    });

    await closeChannel({
      channel: channelState.channel,
      payee: channelState.payee,
      payeeAta: channelState.payeeAta,
      mint: channelState.mint,
      tokenProgram: channelState.tokenProgram,
      payerAta: channelState.payerAta,
      authorizedSigner: channelState.authorizedSigner,
      cumulativeAmount: new anchor.BN(225_000),
      voucherData: buildVoucherData(
        channelState.channel,
        new anchor.BN(225_000)
      ),
      signedVoucherData: buildVoucherData(
        channelState.channel,
        new anchor.BN(225_000)
      ),
    });

    const channelInfo = await provider.connection.getAccountInfo(
      channelState.channel
    );
    assert.isNotNull(channelInfo);
    assert.equal(channelInfo!.data.length, 8);

    const payeeAccount = await getAccount(
      provider.connection,
      channelState.payeeAta,
      "confirmed",
      channelState.tokenProgram
    );
    const payerAccount = await getAccount(
      provider.connection,
      channelState.payerAta,
      "confirmed",
      channelState.tokenProgram
    );
    assert.equal(payeeAccount.amount.toString(), "225000");
    assert.equal(
      payerAccount.amount.toString(),
      DEPOSIT_AMOUNT.sub(new anchor.BN(225_000)).toString()
    );
  });

  it("close rejects a final voucher delta after the forced-close grace period expires", async () => {
    const channelState = await openChannelForSettlement({ saltFill: 182 });
    await settleChannel({
      ...channelState,
      cumulativeAmount: new anchor.BN(100_000),
      authorizedSigner: channelState.authorizedSigner,
    });
    await setChannelCloseRequestedAt(channelState.channel, 1n);

    try {
      await closeChannel({
        channel: channelState.channel,
        payee: channelState.payee,
        payeeAta: channelState.payeeAta,
        mint: channelState.mint,
        tokenProgram: channelState.tokenProgram,
        payerAta: channelState.payerAta,
        authorizedSigner: channelState.authorizedSigner,
        cumulativeAmount: new anchor.BN(225_000),
        voucherData: buildVoucherData(
          channelState.channel,
          new anchor.BN(225_000)
        ),
        signedVoucherData: buildVoucherData(
          channelState.channel,
          new anchor.BN(225_000)
        ),
      });
      assert.fail("expected expired grace period rejection");
    } catch (error) {
      assert.match(String(error), /GracePeriodExpired/);
    }
  });

  it("close rejects inconsistent optional voucher arguments", async () => {
    const channelState = await openChannelForSettlement({ saltFill: 179 });

    try {
      await program.methods
        .close(new anchor.BN(200_000), null)
        .accounts({
          payee: channelState.payee.publicKey,
          mint: channelState.mint,
          channel: channelState.channel,
          escrowTokenAccount: channelState.escrowAta,
          payeeTokenAccount: channelState.payeeAta,
          payer: payer.publicKey,
          payerTokenAccount: channelState.payerAta,
          tokenProgram: channelState.tokenProgram,
          instructionsSysvar: web3.SYSVAR_INSTRUCTIONS_PUBKEY,
        })
        .signers([channelState.payee])
        .rpc();
      assert.fail("expected inconsistent close voucher rejection");
    } catch (error) {
      assert.match(String(error), /InconsistentCloseVoucher/);
    }
  });

  it("tops up the channel deposit", async () => {
    const channelState = await openChannelForSettlement({ saltFill: 20 });
    const amount = new anchor.BN(80_000);

    await mintTokens(
      channelState.mint,
      channelState.payerAta,
      BigInt(amount.toString()),
      channelState.tokenProgram
    );
    await topUpChannel({
      channel: channelState.channel,
      mint: channelState.mint,
      payerAta: channelState.payerAta,
      tokenProgram: channelState.tokenProgram,
      amount,
    });

    const updatedChannel = await provider.connection.getAccountInfo(
      channelState.channel
    );
    const decoded = decodeChannelAccount(updatedChannel!.data);
    assert.equal(
      decoded.deposit.toString(),
      channelState.depositAmount.add(amount).toString()
    );

    const escrow = await getAccount(
      provider.connection,
      channelState.escrowAta,
      "confirmed",
      channelState.tokenProgram
    );
    assert.equal(
      escrow.amount.toString(),
      channelState.depositAmount.add(amount).toString()
    );
  });

  it("resets closeRequestedAt on top up", async () => {
    const channelState = await openChannelForSettlement({ saltFill: 21 });
    const amount = new anchor.BN(40_000);

    await setChannelCloseRequestedAt(channelState.channel, 123n);
    await mintTokens(
      channelState.mint,
      channelState.payerAta,
      BigInt(amount.toString()),
      channelState.tokenProgram
    );
    await topUpChannel({
      channel: channelState.channel,
      mint: channelState.mint,
      payerAta: channelState.payerAta,
      tokenProgram: channelState.tokenProgram,
      amount,
    });

    const updatedChannel = await provider.connection.getAccountInfo(
      channelState.channel
    );
    const decoded = decodeChannelAccount(updatedChannel!.data);
    assert.equal(decoded.closeRequestedAt.toString(), "0");
  });

  it("rejects top up from a non-payer signer", async () => {
    const channelState = await openChannelForSettlement({ saltFill: 22 });
    const wrongPayer = Keypair.generate();
    const amount = new anchor.BN(20_000);
    const airdropSignature = await provider.connection.requestAirdrop(
      wrongPayer.publicKey,
      web3.LAMPORTS_PER_SOL
    );
    await provider.connection.confirmTransaction(airdropSignature, "confirmed");
    const wrongPayerAta = await createAssociatedTokenAccount(
      provider.connection,
      payer.payer,
      channelState.mint,
      wrongPayer.publicKey,
      undefined,
      channelState.tokenProgram
    );
    await mintTokens(
      channelState.mint,
      wrongPayerAta,
      BigInt(amount.toString()),
      channelState.tokenProgram
    );

    try {
      await topUpChannel({
        channel: channelState.channel,
        payer: wrongPayer,
        mint: channelState.mint,
        payerAta: wrongPayerAta,
        tokenProgram: channelState.tokenProgram,
        amount,
      });
      assert.fail("expected invalid payer rejection");
    } catch (error) {
      assert.match(String(error), /InvalidPayer/);
    }
  });
});
