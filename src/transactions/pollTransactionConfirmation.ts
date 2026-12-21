import type { Rpc, Signature, SolanaRpcApi } from "@solana/kit";
import { PollTxOptions } from "./types.js";

/**
 * Serializes a transaction error for error messages. @solana/kit upcasts
 * integers in getSignatureStatuses responses to bigint (no numeric-keypath
 * exemption), which JSON.stringify cannot serialize natively.
 */
export const stringifyTxError = (err: unknown): string =>
  JSON.stringify(err, (_key, value) =>
    typeof value === "bigint" ? String(value) : value
  );

export const makePollTransactionConfirmation = (raw: Rpc<SolanaRpcApi>) => {
  return async function poll(
    signature: Signature,
    {
      confirmationStatuses = ["confirmed", "finalized"],
      timeout = 60_000,
      interval = 2_000,
      lastValidBlockHeight,
    }: PollTxOptions = {}
  ): Promise<Signature> {
    if (lastValidBlockHeight !== undefined) {
      const chainHeight = Number(await raw.getBlockHeight().send());

      if (Number(lastValidBlockHeight) - chainHeight > 150) {
        throw new Error(
          `Provided lastValidBlockHeight (${lastValidBlockHeight}) is more than 150 blocks ahead of current height (${chainHeight})`
        );
      }
    }

    const started = Date.now();
    let expiredAtHeight: number | undefined;
    let lastRead = false;

    // eslint-disable-next-line no-constant-condition
    while (true) {
      const { value } = await raw
        .getSignatureStatuses([signature], { searchTransactionHistory: false })
        .send();

      const status = value[0];
      if (status?.err) {
        throw new Error(
          `Transaction ${signature} failed on-chain: ${stringifyTxError(
            status.err
          )}`
        );
      }

      if (
        status?.confirmationStatus &&
        confirmationStatuses.includes(status.confirmationStatus)
      ) {
        return signature;
      }

      // Expiry is terminal only after a status fetched *after* the expiry was
      // observed came back inconclusive: a tx can still confirm (or fail) in a
      // block at or before lastValidBlockHeight while the chain tip moves past
      // it, so the final status read must be fresher than the height read
      if (expiredAtHeight !== undefined) {
        throw new Error(
          `Block height (${expiredAtHeight}) exceeded lastValidBlockHeight (${lastValidBlockHeight}) and tx not found in a confirmed block`
        );
      }

      // Expiry is checked before the deadline so a caller past both gets the
      // definite expiry error (safe to resend), not the ambiguous timeout
      if (lastValidBlockHeight !== undefined) {
        const blockHeight = Number(await raw.getBlockHeight().send());
        if (blockHeight > Number(lastValidBlockHeight)) {
          expiredAtHeight = blockHeight;
          continue;
        }
      }

      // Check the deadline after the status read, not before it: a tx that
      // confirmed (or failed) during the last wait would otherwise be
      // reported as not confirmed. The wait stops at the deadline, so the
      // last read lands there rather than up to a full interval past it
      const remaining = started + timeout - Date.now();
      if (lastRead || remaining <= 0) {
        throw new Error(
          `Transaction ${signature} not confirmed within ${timeout} ms`
        );
      }

      // A wait capped at the deadline ends it, even if the timer fires early
      lastRead = remaining <= interval;
      await new Promise((r) => setTimeout(r, Math.min(interval, remaining)));
    }
  };
};
