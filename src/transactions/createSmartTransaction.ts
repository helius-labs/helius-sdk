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
  getTransactionMessageHeapSize,
  pipe,
  prependTransactionMessageInstructions,
  appendTransactionMessageInstructions,
  setTransactionMessageComputeUnitLimit,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageHeapSize,
  setTransactionMessageLifetimeUsingBlockhash,
  setTransactionMessageLoadedAccountsDataSizeLimit,
  setTransactionMessagePriorityFeeLamports,
  signTransactionMessageWithSigners,
} from "@solana/kit";

import {
  MAX_COMPUTE_UNIT_LIMIT,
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

const computeBudgetInstructions = (microLamports: number, units: number) =>
  [
    getSetComputeUnitPriceInstruction({ microLamports }),
    getSetComputeUnitLimitInstruction({ units }),
  ] as const;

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

    // Stripped with the compute-budget ixs above, but not replaced by the SDK
    const heapSize = getTransactionMessageHeapSize({
      version: 0,
      instructions,
    });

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
      (m) => setTransactionMessageHeapSize(heapSize, m),
      (m) => appendTransactionMessageInstructions(userIxs, m)
    );

    // Match the final size and order. A zero price costs the same CUs,
    // and Kit reuses the limit here instead of appending one.
    const simulationMsg =
      version === 1
        ? draftMsg
        : prependTransactionMessageInstructions(
            computeBudgetInstructions(0, MAX_COMPUTE_UNIT_LIMIT),
            draftMsg
          );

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

    // v1 carries the limit and total priority fee in its header. Compute
    // budget instructions would be paid no-ops there (SIMD-0385).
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
        computeBudgetInstructions(priorityFee, units),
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
      (m) => setTransactionMessageHeapSize(heapSize, m),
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
