import {
  Address,
  TransactionSigner,
  Instruction,
  Blockhash,
  Commitment,
  TransactionMessage,
  TransactionMessageWithFeePayer,
  TransactionVersion,
  Rpc,
  SolanaRpcApi,
  signTransactionMessageWithSigners,
  RpcSubscriptions,
  SolanaRpcSubscriptionsApi,
  Signature,
  Base64EncodedWireTransaction,
} from "@solana/kit";

import { GetPriorityFeeEstimateFn } from "../rpc/methods/getPriorityFeeEstimate.js";
import { GetComputeUnitsFn } from "./getComputeUnits.js";

/**
 * A transaction version the SDK can build: `"legacy"`, `0`, or `1`.
 *
 * Version `1` (SIMD-0385) raises the size limit from 1,232 to 4,096 bytes
 * (SIMD-0296). It carries its compute-unit limit and priority fee in a header
 * config rather than in `ComputeBudgetProgram` instructions, and it does not
 * support address lookup tables.
 */
export type SupportedTxVersion = TransactionVersion;

/** Options for the compute-unit simulation step. */
export interface GetComputeUnitsOpts {
  /**
   * Minimum CU floor for very small transactions. Defaults to 1,000. The
   * result is clamped to [1, 1.4M]: a 0-CU limit is literal on version `1`
   * (SIMD-0385) and fails on-chain, and 1.4M is the protocol's request cap.
   */
  min?: number;
  /** Buffer percentage added on top of simulated CU. Defaults to 0.1 (10%). */
  bufferPct?: number;
}

/** A fully signed transaction ready to be sent over the wire. */
export type SignedTx = Awaited<
  ReturnType<typeof signTransactionMessageWithSigners>
>;

/** A blockhash and its expiry height, used as a transaction lifetime. */
export type BlockhashLifetime = Readonly<{
  blockhash: Blockhash;
  lastValidBlockHeight: bigint;
}>;

/**
 * Input for building a raw transaction message.
 *
 * Generic over the version so a v1 caller gets a message typed as v1, which is
 * what kit's v1-only helpers (such as `setTransactionMessagePriorityFeeLamports`)
 * require.
 */
export type CreateTxMessageInput<
  TVersion extends SupportedTxVersion = SupportedTxVersion,
> = Readonly<{
  version: TVersion;
  feePayer: Address | TransactionSigner<string>;
  lifetime?: BlockhashLifetime;
  instructions: readonly Instruction<string, readonly any[]>[];
}>;

/**
 * Input for `createSmartTransaction`. The SDK automatically simulates
 * compute units and fetches priority fees before signing.
 *
 * On `"legacy"` and `0` the compute-unit limit and price are prepended as
 * `ComputeBudgetProgram` instructions. On version `1` they are written to the
 * transaction's header config instead — no compute-budget instructions are
 * emitted, since SIMD-0385 makes them no-ops that still cost bytes and CUs.
 */
export type CreateSmartTxInput = Readonly<{
  /** All required signers. First signer is the default fee-payer. */
  signers: readonly TransactionSigner<string>[];
  /**
   * Program instructions. Compute-budget instructions are stripped and
   * replaced by the SDK's own budget — including any data-size-limit ix, so
   * use the `loadedAccountsDataSizeLimit` option rather than passing one.
   */
  instructions: readonly Instruction<string, readonly any[]>[];
  /** Optional fee-payer override (Address or TransactionSigner). */
  feePayer?: Address | TransactionSigner<string>;
  /** Tx version. Default: 0. Pass `1` for the 4,096-byte limit. */
  version?: SupportedTxVersion;
  /**
   * Optional cap (microlamports per CU) applied to Helius' recommendation.
   * Applies to every version — on version `1` the capped rate is what gets
   * converted into the total lamport fee.
   */
  priorityFeeCap?: number;
  /**
   * Optional cap on the *total* priority fee in lamports.
   *
   * Version `1` pays a total amount rather than a per-CU rate, so this is the
   * natural unit to budget in. It is applied after `priorityFeeCap` by clamping
   * the per-CU rate, so it constrains legacy and v0 transactions too.
   */
  priorityFeeLamportsCap?: number | bigint;
  /**
   * Requested loaded-accounts-data-size limit in bytes. Validated: an integer
   * from 1 to the 64 MiB maximum, `MAX_LOADED_ACCOUNTS_DATA_SIZE_BYTES`.
   *
   * Version `1` always writes this to the header config (see that constant for
   * why an absent field cannot be allowed), defaulting to the maximum; request
   * less to reserve less under the v1 cost model. On `"legacy"` and `0` a
   * value emits the corresponding `ComputeBudgetProgram` instruction, while
   * unset adds nothing and keeps the protocol's implicit 64 MiB default.
   */
  loadedAccountsDataSizeLimit?: number;
  /** CU floor & simulation buffer. Defaults: 1_000 / 10%. */
  minUnits?: number;
  bufferPct?: number;
  /** Commitment for fetching the blockhash. Default: "confirmed". */
  commitment?: Commitment;
}>;

/** Result from `createSmartTransaction` — a signed transaction with metadata. */
export type CreateSmartTxResult = Readonly<{
  /** Final signed transaction (ready to send). */
  signed: SignedTx;
  /** Base-64 wire transaction of the final signed tx. */
  base64: string;
  /** Final compute-unit limit set by the SDK. */
  units: number;
  /** Final microLamports-per-CU rate the SDK settled on, after any caps. */
  priorityFee: number;
  /**
   * Total priority fee in lamports.
   *
   * On version `1` this is the literal value carried in the transaction header.
   * On `"legacy"` and `0` it is the equivalent total implied by `priorityFee`
   * over `units`, since the runtime charges the per-CU rate against the
   * requested limit.
   */
  priorityFeeLamports: bigint;
  /** Final blockhash + lastValidBlockHeight used for the message. */
  lifetime: BlockhashLifetime;
  /** Final message, with the compute budget applied for its version. */
  message: TransactionMessage & TransactionMessageWithFeePayer;
}>;

/** Internal dependencies for `createSmartTransaction`. */
export type CreateSmartTxDeps = Readonly<{
  raw: Rpc<SolanaRpcApi>;
  getComputeUnits: GetComputeUnitsFn;
  getPriorityFeeEstimate: GetPriorityFeeEstimateFn;
}>;

/** Build, simulate, and sign a smart transaction. */
export type CreateSmartTransactionFn = (
  args: CreateSmartTxInput
) => Promise<CreateSmartTxResult>;

/**
 * Input for `sendSmartTransaction`. Extends `CreateSmartTxInput` with
 * send-and-confirm options.
 */
export type SendSmartTransactionInput = CreateSmartTxInput & {
  /** Confirmation commitment for the send+confirm step. Defaults to `"confirmed"`. */
  confirmCommitment?: Commitment; // "processed" | "confirmed" | "finalized"
  /** Maximum number of automatic retry attempts. Should be `0n` for Sender. */
  maxRetries?: bigint;
  /** Bypasses preflight transaction validation for faster submission. Caller-controlled passthrough for Sender (no longer required to be `true`). Defaults to `true`. */
  skipPreflight?: boolean;
};

/** Build, sign, send, and confirm a smart transaction. Returns the signature. */
export type SendSmartTransactionFn = (
  args: SendSmartTransactionInput
) => Promise<string>;

/** Internal dependencies for `sendSmartTransaction`. */
export type SendSmartTxDeps = Readonly<{
  raw: Rpc<SolanaRpcApi>;
  /** Optional but recommended — enables WS-backed confirmation */
  rpcSubscriptions?: RpcSubscriptions<SolanaRpcSubscriptionsApi>;
  /** We compose on top of the creator to reuse your smart build/sign logic */
  createSmartTransaction: CreateSmartTransactionFn;
}>;

/** Options for `broadcastTransaction` — submit to the Helius Sender and poll for confirmation. */
export interface BroadcastOptions {
  /** Number of slots to add to the current block height when computing the transaction expiry. */
  lastValidBlockHeightOffset?: number;
  /** Overall polling timeout in milliseconds. Defaults to 60,000. */
  pollTimeoutMs?: number;
  /** Polling cadence in milliseconds. Defaults to 2,000. */
  pollIntervalMs?: number;
  /**
   * Bypasses Solana's preflight transaction validation for faster submission.
   * Caller-controlled passthrough when submitting via Helius Sender (no longer
   * required to be `true`). Defaults to `true`.
   */
  skipPreflight?: boolean;
  /** Maximum number of automatic retry attempts. Should be set to `0` for Sender. */
  maxRetries?: bigint;
  /** Confirmation commitment level to wait for. */
  commitment?: "processed" | "confirmed" | "finalized";
  /**
   * When `true`, routes exclusively through SWQOS-only mode (lower 0.000005 SOL
   * minimum tip). When `false` (default), uses **Sender Max**: routes across
   * multiple high-speed pathways and enters a priority auction (0.001 SOL
   * minimum tip).
   */
  swqosOnly?: boolean;
}

/** Options for polling transaction confirmation status. */
export interface PollTxOptions {
  /** Commitment levels to poll for. */
  confirmationStatuses?: ("processed" | "confirmed" | "finalized")[];
  /** Timeout in milliseconds before giving up. */
  timeout?: number;
  /** Polling interval in milliseconds. */
  interval?: number;
  /** Stop polling if the block height exceeds this. */
  lastValidBlockHeight?: bigint | number;
}

/** Poll for a transaction's confirmation status. Returns the signature once confirmed. */
export type PollTransactionConfirmationFn = (
  signature: Signature,
  options?: PollTxOptions
) => Promise<Signature>;

/** Broadcast a base-64 wire transaction and poll until confirmed. */
export type BroadcastTransactionFn = (
  wireTx64: string | Base64EncodedWireTransaction,
  options?: BroadcastOptions
) => Promise<string>;

/**
 * The Helius Sender endpoint. Sender Max and SWQOS-only both send to `/fast`;
 * SWQOS-only adds `swqos_only=true`. An API key is required.
 */
export const SENDER_FAST_URL = "https://mainnet.helius-rpc.com/fast";

/** Thrown when a Sender helper runs on a client without an API key. */
export const SENDER_API_KEY_REQUIRED_MESSAGE =
  "An API key is required to use Sender. Provide apiKey in createHelius() options.";

/** Thrown when a Sender helper runs on a devnet client. */
export const SENDER_MAINNET_ONLY_MESSAGE =
  'Sender is available only on mainnet. Create the client with network: "mainnet" to use Sender.';

/** Query options for a Sender `/fast` URL. */
export interface SenderUrlOptions {
  /** Helius API key. The endpoint rejects requests without one. */
  apiKey: string;
  /** Route only through SWQOS-only mode (`swqos_only=true`). */
  swqosOnly: boolean;
  /** Opt in to MEV Protect (`mev-protect=true`). */
  mevProtect: boolean;
}

/**
 * Build the Sender `/fast` URL: `?swqos_only=true` for SWQOS-only, nothing for
 * Sender Max, then `mev-protect=true` and `api-key`. Throws on an empty key.
 */
export const senderFastUrl = ({
  apiKey,
  swqosOnly,
  mevProtect,
}: SenderUrlOptions): string => {
  if (apiKey.trim() === "") {
    throw new Error(SENDER_API_KEY_REQUIRED_MESSAGE);
  }
  const url = new URL(SENDER_FAST_URL);
  if (swqosOnly) url.searchParams.set("swqos_only", "true");
  if (mevProtect) url.searchParams.set("mev-protect", "true");
  url.searchParams.set("api-key", apiKey);
  return url.toString();
};

/**
 * Whether this client can send through Sender. Resolved once by
 * `createHelius`; the Sender helpers throw `reason` when called on an
 * unavailable client, so clients that never use Sender are unaffected.
 */
export type SenderAccess =
  | { status: "available"; apiKey: string }
  | { status: "unavailable"; reason: string };

/** Throws the reason Sender is unavailable, or returns the API key to send with. */
export const requireSenderApiKey = (access: SenderAccess): string => {
  if (access.status === "unavailable") throw new Error(access.reason);
  return access.apiKey;
};

/**
 * Decide whether a client can use Sender. Sender is mainnet-only and needs an
 * API key. A non-Helius `baseUrl` (`network: null`) is allowed: Sender always
 * goes to `SENDER_FAST_URL`, not to `baseUrl`.
 */
export const resolveSenderAccess = (
  apiKey: string | undefined,
  network: "mainnet" | "devnet" | null
): SenderAccess => {
  if (network === "devnet") {
    return { status: "unavailable", reason: SENDER_MAINNET_ONLY_MESSAGE };
  }
  if (apiKey === undefined || apiKey.trim() === "") {
    return { status: "unavailable", reason: SENDER_API_KEY_REQUIRED_MESSAGE };
  }
  return { status: "available", apiKey };
};

/** Input for `createSmartTransactionWithTip` — adds a Sender tip instruction. */
export interface CreateSmartTxWithTipInput extends CreateSmartTxInput {
  /** Tip amount in lamports. Defaults to the Sender Max minimum (1,000,000 = 0.001 SOL). */
  tipAmount?: number;
}

/** Build a smart transaction that includes a tip instruction. */
export type CreateSmartTransactionWithTipFn = (
  args: CreateSmartTxWithTipInput
) => Promise<CreateSmartTxResult>;

/** Options for `sendTransactionWithSender` — route through Helius sender infra. */
export interface SendViaSenderOptions {
  /** Route only through SWQOS-only mode (lower 0.000005 SOL minimum tip). */
  swqosOnly?: boolean;
  /**
   * Route away from validators statistically linked to sandwich attacks
   * ([MEV Protect](https://www.helius.dev/docs/sending-transactions/mev-protect)).
   * Defaults to the client's `mevProtect` option (`false` unless set).
   */
  mevProtect?: boolean;
  /**
   * Skip Solana's preflight checks. Caller-controlled passthrough — Sender no
   * longer requires this to be `true`. Defaults to `true`.
   */
  skipPreflight?: boolean;
  /** Overall polling timeout in milliseconds. */
  pollTimeoutMs?: number;
  /** Polling cadence in milliseconds. */
  pollIntervalMs?: number;
  /** Explicit lamport tip override. */
  tipAmount?: number;
}

/** Build, tip, and send a transaction via the Helius sender infrastructure. */
export type SendTransactionWithSenderFn = (
  args: Omit<CreateSmartTxWithTipInput, "tipAmount"> & SendViaSenderOptions
) => Promise<string>;

/** Internal dependencies for `sendTransactionWithSender`. */
export interface SendSmartTxSenderDeps {
  raw: Rpc<SolanaRpcApi>;
  /** Whether this client can use Sender, and the API key to send with. */
  senderAccess: SenderAccess;
  /** Client-level MEV Protect default. */
  mevProtect?: boolean;
  createSmartTransactionWithTip: (
    i: CreateSmartTxWithTipInput
  ) => Promise<CreateSmartTxResult>;
}

/** Tip account addresses used by the Helius sender infrastructure. */
export const SENDER_TIP_ACCOUNTS: Address[] = [
  "4ACfpUFoaSD9bfPdeu6DBt89gB6ENTeHBXCAi87NhDEE" as Address,
  "D2L6yPZ2FmmmTKPgzaMKdhu6EWZcTpLy1Vhx8uvZe7NZ" as Address,
  "9bnz4RShgq1hAnLnZbP8kbgBg1kEmcJBYQq3gQbmnSta" as Address,
  "5VY91ws6B2hMmBFRsXkoAAdsPHBJwRfBht4DXox3xkwn" as Address,
  "2nyhqdwKcJZR2vcqCyrYsaPVdAnFoJjiksCXJ7hfEYgD" as Address,
  "2q5pghRs6arqVjRvT5gfgWfWcHWmw1ZuCzphgd5KfWGJ" as Address,
  "wyvPkWjVZz1M8fHQnMMCDTQDbkManefNNhweYk5WkcF" as Address,
  "3KCKozbAaF75qEU33jtzozcJ29yJuaLJTy2jFdzUY8bT" as Address,
  "4vieeGHPYPG2MmyPRcYjdiDmmhN3ww7hsFNap8pVN3Ey" as Address,
  "4TQLFNWK8AovT1gFvda5jfw2oJeRMKEmw7aH6MGBJ3or" as Address,
] as const;

/**
 * Minimum tip for **Sender Max** submission — 0.001 SOL.
 *
 * Sender Max (`swqosOnly: false`) routes across multiple high-speed pathways
 * and enters a priority auction; tip more to land first. The same tier handles
 * both single transactions and bundles.
 */
export const MIN_TIP_LAMPORTS_MAX = 1_000_000n;
/**
 * @deprecated Renamed to {@link MIN_TIP_LAMPORTS_MAX} (Sender Max). The former
 * non-SWQOS tier has been removed; this alias now resolves to 0.001 SOL.
 */
export const MIN_TIP_LAMPORTS_DUAL = MIN_TIP_LAMPORTS_MAX;
/** Minimum tip for SWQOS-only submission — 0.000005 SOL. */
export const MIN_TIP_LAMPORTS_SWQOS = 5_000n;

/** Options for the low-level `sendTransaction` helper. */
export interface HeliusSendOptions {
  skipPreflight?: boolean;
  maxRetries?: number;
  minContextSlot?: number;
  preflightCommitment?: string;
  validatorAcls?: string[];
}

/** A transaction in any supported format that can be sent. */
export type SendableTransaction =
  | Base64EncodedWireTransaction
  | { serialize(): Uint8Array }
  | { base64: string }
  | { signed: unknown };

/** Send a pre-signed transaction. Returns the signature. */
export type SendTransactionFn = (
  tx: SendableTransaction,
  opts?: HeliusSendOptions
) => Promise<Signature>;

/** URL for the SFDP rejects list. */
export const SFDP_REJECTS_URL =
  "https://helius-docs.s3.us-east-2.amazonaws.com/sfdp_rejects.json";
