import type { SolanaRpcApi } from "@solana/kit";

/**
 * The methods of `@solana/kit`'s `SolanaRpcApi`, which `createHelius` serves
 * directly on the client. Kit's `Rpc` proxy turns any property name into a
 * request, so the client forwards only these names to it, and its types
 * offer only these. A type test fails if this list and kit's API differ.
 */
export const SOLANA_RPC_METHODS = [
  "getAccountInfo",
  "getBalance",
  "getBlock",
  "getBlockCommitment",
  "getBlockHeight",
  "getBlockProduction",
  "getBlockTime",
  "getBlocks",
  "getBlocksWithLimit",
  "getClusterNodes",
  "getEpochInfo",
  "getEpochSchedule",
  "getFeeForMessage",
  "getFirstAvailableBlock",
  "getGenesisHash",
  "getHealth",
  "getHighestSnapshotSlot",
  "getIdentity",
  "getInflationGovernor",
  "getInflationRate",
  "getInflationReward",
  "getLargestAccounts",
  "getLatestBlockhash",
  "getLeaderSchedule",
  "getMaxRetransmitSlot",
  "getMaxShredInsertSlot",
  "getMinimumBalanceForRentExemption",
  "getMultipleAccounts",
  "getProgramAccounts",
  "getRecentPerformanceSamples",
  "getRecentPrioritizationFees",
  "getSignatureStatuses",
  "getSignaturesForAddress",
  "getSlot",
  "getSlotLeader",
  "getSlotLeaders",
  "getStakeMinimumDelegation",
  "getSupply",
  "getTokenAccountBalance",
  "getTokenAccountsByDelegate",
  "getTokenAccountsByOwner",
  "getTokenLargestAccounts",
  "getTokenSupply",
  "getTransaction",
  "getTransactionCount",
  "getVersion",
  "getVoteAccounts",
  "isBlockhashValid",
  "minimumLedgerSlot",
  "requestAirdrop",
  "sendTransaction",
  "simulateTransaction",
] as const satisfies readonly (keyof SolanaRpcApi)[];

/** A method of kit's `SolanaRpcApi` that `createHelius` serves. */
export type SolanaRpcMethod = (typeof SOLANA_RPC_METHODS)[number];

/** Whether `prop` names a method of kit's `SolanaRpcApi`. */
export const isSolanaRpcMethod = (prop: PropertyKey): boolean =>
  (SOLANA_RPC_METHODS as readonly PropertyKey[]).includes(prop);
