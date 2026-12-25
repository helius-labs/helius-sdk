import type {
  BlockhashLifetime,
  CreateSmartTxDeps,
  CreateSmartTxInput,
  CreateSmartTxResult,
  SignedTx,
} from "./types.js";
import type {
  Address,
  Blockhash,
  Instruction,
  TransactionMessage,
  TransactionMessageWithFeePayer,
  TransactionSigner,
} from "@solana/kit";

import {
  addSignersToInstruction,
  compileTransaction,
  compileTransactionMessage,
  getBase64EncodedWireTransaction,
  pipe,
  prependTransactionMessageInstructions,
  appendTransactionMessageInstructions,
  setTransactionMessageComputeUnitLimit,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  setTransactionMessageLoadedAccountsDataSizeLimit,
  setTransactionMessagePriorityFeeLamports,
  signTransactionMessageWithSigners,
} from "@solana/kit";

import {
  getSetComputeUnitLimitInstruction,
  getSetComputeUnitPriceInstruction,
} from "@solana-program/compute-budget";

import { createEmptyTxMessage } from "./createTxMessage.js";
import { resolvePriorityFee } from "./priorityFee.js";
import {
  assertNoAddressLookupsOnV1,
  assertValidLoadedAccountsDataSizeLimit,
  assertWithinSizeLimit,
  MAX_LOADED_ACCOUNTS_DATA_SIZE_BYTES,
} from "./validateTxMessage.js";

const COMPUTE_BUDGET_PROGRAM_ADDRESS =
  "ComputeBudget111111111111111111111111111111" as Address;

/** The version 1 arm of kit's `TransactionMessage` union. */
type V1TransactionMessage = Extract<TransactionMessage, { version: 1 }>;

// Draft-only: simulation swaps in a current blockhash (replaceRecentBlockhash)
const DRAFT_LIFETIME: BlockhashLifetime = {
  blockhash: "11111111111111111111111111111111" as Blockhash,
  lastValidBlockHeight: 0n,
};

const ignore = () => {};

const isComputeBudgetIx = (ix: Instruction<string, readonly any[]>) =>
  ix.programAddress === COMPUTE_BUDGET_PROGRAM_ADDRESS;

/**
 * Every account address a message references, deduplicated, as the fee API's
 * `accountKeys` expects. Compiling is what resolves the fee payer, program IDs,
 * and instruction accounts into one ordered list.
 */
const getAccountKeys = (
  message: TransactionMessage & TransactionMessageWithFeePayer
): string[] => [...compileTransactionMessage(message).staticAccounts];

const firstSigner = (
  signers: readonly TransactionSigner<string>[]
): TransactionSigner<string> => {
  if (!signers.length)
    throw new Error("createSmartTransaction: expected at least one signer.");
  return signers[0];
};

const resolveFeePayerSigner = (
  signers: readonly TransactionSigner<string>[],
  feePayer?: CreateSmartTxInput["feePayer"]
): TransactionSigner<string> => {
  if (!feePayer) return firstSigner(signers);

  if (typeof feePayer !== "string") {
    // Already a TransactionSigner
    return feePayer as TransactionSigner<string>;
  }

  // Fee payer is an Address — find matching signer
  const s = signers.find((s) => s.address === feePayer);

  if (!s) {
    throw new Error(
      `createSmartTransaction: feePayer address (${feePayer}) was provided but no matching TransactionSigner found in 'signers'.`
    );
  }

  return s;
};

export const makeCreateSmartTransaction = ({
  raw,
  getComputeUnits,
  getPriorityFeeEstimate,
}: CreateSmartTxDeps) => {
  const create = async ({
    signers,
    instructions,
    version = 0,
    priorityFeeCap,
    priorityFeeLamportsCap,
    loadedAccountsDataSizeLimit,
    minUnits = 1_000,
    bufferPct = 0.1,
    commitment = "confirmed",
    feePayer,
  }: CreateSmartTxInput): Promise<CreateSmartTxResult> => {
    const feePayerSigner = resolveFeePayerSigner(signers, feePayer);
    // One signer per address, fee payer first
    const seen = new Set<string>();
    const ixSigners = [feePayerSigner, ...signers].filter(
      (s) => !seen.has(s.address) && !!seen.add(s.address)
    );
    const userIxs = instructions
      .filter((ix) => !isComputeBudgetIx(ix))
      .map((ix) => addSignersToInstruction(ixSigners, ix));

    // Fail before spending any RPC calls on a transaction that can't be built
    assertNoAddressLookupsOnV1(version, userIxs);
    assertValidLoadedAccountsDataSizeLimit(loadedAccountsDataSizeLimit);

    // Always written on v1 — an absent header field is a 0-byte budget under
    // SIMD-0385 — and applied to the draft too, so the simulation runs against
    // the budget the transaction will carry. Legacy/v0 opt in explicitly; kit's
    // setter dispatches per version (v1 → header config, legacy/v0 →
    // ComputeBudget ix) and no-ops on undefined.
    const resolvedDataSizeLimit =
      loadedAccountsDataSizeLimit ??
      (version === 1 ? MAX_LOADED_ACCOUNTS_DATA_SIZE_BYTES : undefined);

    // Draft message for CU estimation & fee sampling; never sent
    const draftMsg = pipe(
      createEmptyTxMessage(version),
      (m) => setTransactionMessageFeePayerSigner(feePayerSigner, m),
      (m) => setTransactionMessageLifetimeUsingBlockhash(DRAFT_LIFETIME, m),
      (m) =>
        setTransactionMessageLoadedAccountsDataSizeLimit(
          resolvedDataSizeLimit,
          m
        ),
      (m) => appendTransactionMessageInstructions(userIxs, m)
    );

    // Legacy/v0 also send a price ix, which uses CUs whatever its rate
    const simulationMsg =
      version === 1
        ? draftMsg
        : prependTransactionMessageInstructions(
            [getSetComputeUnitPriceInstruction({ microLamports: 0 })],
            draftMsg
          );

    // The final message only grows from here, so an oversized draft is already
    // doomed. Checking now fails before the caller is asked for any signature.
    assertWithinSizeLimit(simulationMsg);

    /**
     * The fee API reads the v0 wire format, so version 1 is priced by account
     * key; others send the draft compiled but unsigned (zeroed signatures),
     * since the API only reads its accounts. The draft is never signed, so a
     * wallet only prompts for the final transaction.
     */
    const feeRequest =
      version === 1
        ? {
            accountKeys: getAccountKeys(draftMsg),
            options: { recommended: true },
          }
        : {
            transaction: getBase64EncodedWireTransaction(
              compileTransaction(draftMsg)
            ),
            options: {
              transactionEncoding: "base64" as const,
              recommended: true,
            },
          };

    // Simulation, fee estimate, and the final blockhash run concurrently. Each
    // gets a no-op handler as it starts (errors are rethrown by the awaits
    // below), so a request that fails while another is still awaited, or a
    // later call that throws synchronously, can't leave a rejection unhandled.
    const lifetimeTask = raw.getLatestBlockhash({ commitment }).send();
    lifetimeTask.catch(ignore);
    const unitsTask = getComputeUnits(simulationMsg, {
      min: minUnits,
      bufferPct,
    });
    unitsTask.catch(ignore);
    const feeTask = getPriorityFeeEstimate(feeRequest);
    feeTask.catch(ignore);

    // Awaited in order, so a simulation error surfaces as soon as it happens
    // and wins over a fee or blockhash error
    const units = await unitsTask;
    const { priorityFeeEstimate } = await feeTask;
    const { value: finalLifetime } = await lifetimeTask;

    if (priorityFeeEstimate == null) {
      throw new Error(
        "Priority fee estimate not available. Error creating smart transaction."
      );
    }

    const { rate: priorityFee, lamports: priorityFeeLamports } =
      resolvePriorityFee({
        estimate: priorityFeeEstimate,
        units: Number(units),
        rateCap: priorityFeeCap,
        lamportsCap: priorityFeeLamportsCap,
      });

    /**
     * Applies the compute budget in the form the transaction's version expects.
     *
     * Version 1 carries the limit and the total priority fee in its header
     * config; emitting `ComputeBudgetProgram` instructions there would be a
     * no-op that still consumes bytes and compute units (SIMD-0385). Legacy and
     * v0 keep the prepended price-then-limit instruction pair.
     */
    const applyComputeBudget = <TMessage extends TransactionMessage>(
      m: TMessage
    ): TMessage => {
      if (version === 1) {
        return pipe(
          m,
          (msg) => setTransactionMessageComputeUnitLimit(Number(units), msg),
          // `version` is only known at runtime here, so the compiler can't
          // narrow the union down to the v1 variant this setter requires.
          (msg) => msg as unknown as V1TransactionMessage,
          (msg) =>
            setTransactionMessagePriorityFeeLamports(priorityFeeLamports, msg)
        ) as unknown as TMessage;
      }

      return prependTransactionMessageInstructions(
        [
          getSetComputeUnitPriceInstruction({
            microLamports: Number(priorityFee),
          }),
          getSetComputeUnitLimitInstruction({ units: Number(units) }),
        ] as const,
        m
      ) as TMessage;
    };

    // Build the final message (fee payer → lifetime → compute budget → user ixs)
    const finalMsg = pipe(
      createEmptyTxMessage(version),
      (m) => setTransactionMessageFeePayerSigner(feePayerSigner, m),
      (m) => setTransactionMessageLifetimeUsingBlockhash(finalLifetime, m),
      (m) => applyComputeBudget(m),
      (m) =>
        setTransactionMessageLoadedAccountsDataSizeLimit(
          resolvedDataSizeLimit,
          m
        ),
      (m) => appendTransactionMessageInstructions(userIxs, m)
    );

    // Surface an oversized transaction here rather than at the wallet prompt
    assertWithinSizeLimit(finalMsg);

    // Final sign & return
    const finalSigned = await signTransactionMessageWithSigners(finalMsg);
    const base64 = getBase64EncodedWireTransaction(finalSigned);

    return {
      signed: finalSigned as SignedTx,
      base64,
      units: Number(units),
      priorityFee: Number(priorityFee),
      priorityFeeLamports,
      lifetime: finalLifetime as BlockhashLifetime,
      message: finalMsg,
    };
  };

  return { create };
};
