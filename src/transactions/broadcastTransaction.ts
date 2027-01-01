import type {
  Rpc,
  SolanaRpcApi,
  Base64EncodedWireTransaction,
} from "@solana/kit";
import { BroadcastOptions } from "./types.js";
import { stringifyTxError } from "./pollTransactionConfirmation.js";

/** How many blocks a new blockhash stays valid. */
const BLOCKHASH_VALID_BLOCKS = 150;

export const broadcastTransactionFactory = (raw: Rpc<SolanaRpcApi>) => {
  return async function broadcastBase64(
    wireTx64: string,
    {
      lastValidBlockHeightOffset = 150,
      pollTimeoutMs = 60_000,
      pollIntervalMs = 2_000,
      skipPreflight = true,
      commitment = "confirmed",
      maxRetries = 0n,
    }: BroadcastOptions = {}
  ): Promise<string> {
    if (lastValidBlockHeightOffset < 0) {
      throw new Error("lastValidBlockHeightOffset must be a positive number");
    }

    const signature = await raw
      .sendTransaction(wireTx64 as Base64EncodedWireTransaction, {
        encoding: "base64",
        skipPreflight,
        preflightCommitment: commitment,
        maxRetries,
      })
      .send();

    const bhInfo = await raw.getLatestBlockhash({ commitment }).send();
    const lastValidBlockHeight = Number(bhInfo.value.lastValidBlockHeight);

    // The blockhash also gives the current height. A separate read can lag
    // behind it, which would end the poll while the tx can still land
    const chainHeight = lastValidBlockHeight - BLOCKHASH_VALID_BLOCKS;
    const expiry = Math.min(
      lastValidBlockHeight,
      chainHeight + lastValidBlockHeightOffset
    );

    // Poll signature status
    const started = Date.now();
    let expired = false;
    let lastRead = false;

    while (true) {
      const { value } = await raw
        .getSignatureStatuses([signature], { searchTransactionHistory: false })
        .send();
      const status = value[0];

      if (status) {
        if (status.err) {
          throw new Error(
            `Transaction failed on-chain: ${stringifyTxError(status.err)}`
          );
        }
        if (
          status.confirmationStatus === "confirmed" ||
          status.confirmationStatus === "finalized"
        ) {
          return signature;
        }
      }

      // Give up only after a status read fresher than the expiry height read
      if (expired) {
        throw new Error(
          "Block height exceeded lastValidBlockHeight, and the transaction failed to land on-chain"
        );
      }

      // Expiry before the deadline: past both, the definite error wins
      const blockHeight = Number(await raw.getBlockHeight().send());
      if (blockHeight > expiry) {
        expired = true;
        continue;
      }

      // Deadline after the status read, so a tx that landed during the last
      // wait (capped at the deadline) is not reported as timed out
      const remaining = started + pollTimeoutMs - Date.now();
      if (lastRead || remaining <= 0) {
        throw new Error("Transaction confirmation timed-out");
      }

      // A wait capped at the deadline ends it, even if the timer fires early
      lastRead = remaining <= pollIntervalMs;
      await new Promise((r) =>
        setTimeout(r, Math.min(pollIntervalMs, remaining))
      );
    }
  };
};
