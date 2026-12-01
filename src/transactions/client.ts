import type {
  Rpc,
  RpcSubscriptions,
  SolanaRpcApi,
  SolanaRpcSubscriptionsApi,
} from "@solana/kit";
import {
  makeGetComputeUnits,
  type GetComputeUnitsFn,
} from "./getComputeUnits.js";
import {
  SendTransactionFn,
  SendTransactionWithSenderFn,
  type BroadcastTransactionFn,
  type SenderAccess,
  type CreateSmartTransactionFn,
  type PollTransactionConfirmationFn,
  type SendSmartTransactionFn,
} from "./types.js";
import { makeCreateSmartTransaction } from "./createSmartTransaction.js";
import { GetPriorityFeeEstimateFn } from "../rpc/methods/getPriorityFeeEstimate.js";
import { makeSendSmartTransaction } from "./sendSmartTransaction.js";
import { makePollTransactionConfirmation } from "./pollTransactionConfirmation.js";
import { broadcastTransactionFactory } from "./broadcastTransaction.js";
import { makeCreateSmartTransactionWithTip } from "./createSmartTransactionWithTip.js";
import { makeSendTransactionWithSender } from "./sendTransactionWithSender.js";
import {
  makeSendBundleWithSender,
  type SendBundleOptions,
  type SignedBundleTransaction,
} from "./sendBundleWithSender.js";
import { makeSendTransaction } from "./sendTransaction.js";

/**
 * Transaction helper methods available on `helius.tx`.
 *
 * Provides utilities for simulating compute units, building smart
 * transactions with automatic priority fees, sending via the Helius
 * sender infrastructure, and polling for confirmations.
 */
export interface TxHelpersLazy {
  /** Simulate a transaction and return the compute units consumed. */
  getComputeUnits: GetComputeUnitsFn;
  /** Poll the RPC until a transaction reaches the desired confirmation status. */
  pollTransactionConfirmation: PollTransactionConfirmationFn;
  /** Submit a base-64 wire transaction and poll until confirmed. */
  broadcastTransaction: BroadcastTransactionFn;
  /** Build, simulate, and sign a smart transaction with automatic compute budget and priority fees. */
  createSmartTransaction: CreateSmartTransactionFn;
  /** Build, sign, send, and confirm a smart transaction in one call. */
  sendSmartTransaction: SendSmartTransactionFn;
  /** Build and send a single transaction via the Helius Sender (Sender Max by default; set `swqosOnly` for the SWQOS-only tier). */
  sendTransactionWithSender: SendTransactionWithSenderFn;
  /**
   * Submit a bundle of up to 5 pre-signed transactions to Sender Max via
   * `sendBundle`. Include only the 0.001 SOL Sender tip in ≥1 transaction;
   * Helius adds any pathway tips. Landing is tracked per-transaction by signature.
   */
  sendBundleWithSender: (
    transactions: readonly SignedBundleTransaction[],
    options?: SendBundleOptions
  ) => Promise<string[]>;
  /** Send a pre-signed transaction (any supported format). */
  sendTransaction: SendTransactionFn;
}

export const makeTxHelpersLazy = (
  rpc: Rpc<SolanaRpcApi>,
  getPriorityFeeEstimate: GetPriorityFeeEstimateFn,
  /** Whether the Sender helpers can send, from `resolveSenderAccess`. */
  senderAccess: SenderAccess,
  rpcSubscriptions?: RpcSubscriptions<SolanaRpcSubscriptionsApi>,
  /** Client-level MEV Protect default for the Sender helpers. */
  mevProtect?: boolean
): TxHelpersLazy => {
  const getComputeUnits = makeGetComputeUnits(rpc);

  const { create } = makeCreateSmartTransaction({
    raw: rpc,
    getComputeUnits,
    getPriorityFeeEstimate,
  });

  const { create: createSmartTransactionWithTip } =
    makeCreateSmartTransactionWithTip(create);

  const pollTransactionConfirmation = makePollTransactionConfirmation(rpc);

  const broadcastTransaction = broadcastTransactionFactory(rpc);

  const { send } = makeSendSmartTransaction({
    raw: rpc,
    rpcSubscriptions,
    createSmartTransaction: create,
  });

  const { send: sendWithSender } = makeSendTransactionWithSender({
    raw: rpc,
    createSmartTransactionWithTip,
    mevProtect,
    senderAccess,
  });

  const { sendBundle: sendBundleWithSender } = makeSendBundleWithSender({
    raw: rpc,
    mevProtect,
    senderAccess,
  });

  const { send: sendTransaction } = makeSendTransaction(rpc);

  return {
    getComputeUnits,
    pollTransactionConfirmation,
    broadcastTransaction,
    createSmartTransaction: create,
    sendSmartTransaction: send,
    sendTransactionWithSender: sendWithSender,
    sendBundleWithSender,
    sendTransaction,
  };
};
