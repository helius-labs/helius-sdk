import { getBase64EncodedWireTransaction } from "@solana/kit";
import { makePollTransactionConfirmation } from "./pollTransactionConfirmation.js";
import {
  MIN_TIP_LAMPORTS_MAX,
  MIN_TIP_LAMPORTS_SWQOS,
  type SendTransactionWithSenderFn,
  type SendSmartTxSenderDeps,
} from "./types.js";
import { sendViaSender } from "./sendViaSender.js";
import { determineTipSol } from "./determineTip.js";

const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_POLL_MS = 2_000;

export const makeSendTransactionWithSender = (deps: SendSmartTxSenderDeps) => {
  const { raw, createSmartTransactionWithTip, mevProtect: mevDefault } = deps;
  const poll = makePollTransactionConfirmation(raw);

  const send: SendTransactionWithSenderFn = async ({
    region,
    swqosOnly = false,
    mevProtect = mevDefault,
    skipPreflight = true,
    pollTimeoutMs = DEFAULT_TIMEOUT_MS,
    pollIntervalMs = DEFAULT_POLL_MS,
    tipAmount,
    maxTipLamports,
    ...builderArgs
  }) => {
    if (!region) throw new Error("Sender region must be specified");

    let tipLamports =
      tipAmount != null
        ? BigInt(tipAmount)
        : await determineTipSol(
            swqosOnly,
            maxTipLamports != null ? BigInt(maxTipLamports) : undefined
          );

    const floor = swqosOnly ? MIN_TIP_LAMPORTS_SWQOS : MIN_TIP_LAMPORTS_MAX;
    if (tipLamports < floor) tipLamports = floor;

    const { signed, lifetime } = await createSmartTransactionWithTip({
      ...builderArgs,
      tipAmount: Number(tipLamports),
    });

    const sig = await sendViaSender(
      getBase64EncodedWireTransaction(signed),
      region,
      swqosOnly,
      skipPreflight,
      mevProtect
    );

    await poll(sig, {
      timeout: pollTimeoutMs,
      interval: pollIntervalMs,
      lastValidBlockHeight: lifetime.lastValidBlockHeight,
    });

    return sig;
  };

  return { send };
};
