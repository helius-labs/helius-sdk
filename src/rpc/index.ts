import {
  createDefaultRpcTransport,
  createRpc,
  createSolanaRpcApi,
  DEFAULT_RPC_CONFIG,
} from "@solana/kit";

import { getSDKHeaders, type AllowedRpcHeaders } from "../http.js";

import { wrapAutoSend } from "./wrapAutoSend.js";
import type { WebhookClient } from "../webhooks/client.js";
import type {
  CreateWebhookRequest,
  UpdateWebhookRequest,
  Webhook,
} from "../types/webhooks.js";
import { defineLazyMethod, defineLazyNamespace } from "./lazy.js";
import { makeRpcCaller } from "./caller.js";
import type { GetAssetFn } from "./methods/getAsset.js";
import type { GetAssetBatchFn } from "./methods/getAssetBatch.js";
import type { GetAssetProofFn } from "./methods/getAssetProof.js";
import type { GetAssetProofBatchFn } from "./methods/getAssetProofBatch.js";
import type { GetAssetsByAuthorityFn } from "./methods/getAssetsByAuthority.js";
import type { GetAssetsByCreatorFn } from "./methods/getAssetsByCreator.js";
import type { GetAssetsByGroupFn } from "./methods/getAssetsByGroup.js";
import type { GetPriorityFeeEstimateFn } from "./methods/getPriorityFeeEstimate.js";
import type { GetAssetsByOwnerFn } from "./methods/getAssetsByOwner.js";
import type { GetNftEditionsFn } from "./methods/getNftEditions.js";
import type { GetSignaturesForAssetFn } from "./methods/getSignaturesForAsset.js";
import type { GetTokenAccountsFn } from "./methods/getTokenAccounts.js";
import type { SearchAssetsFn } from "./methods/searchAssets.js";
import type { GetProgramAccountsV2Fn } from "./methods/getProgramAccountsV2.js";
import type { GetAllProgramAccountsFn } from "./methods/getAllProgramAccounts.js";
import type { GetTokenAccountsByOwnerV2Fn } from "./methods/getTokenAccountsByOwnerV2.js";
import type { GetAllTokenAccountsByOwnerFn } from "./methods/getAllTokenAccountsByOwner.js";
import type { GetTransactionsForAddressFn } from "./methods/getTransactionsForAddress.js";
import type { GetTransfersByAddressFn } from "./methods/getTransfersByAddress.js";
import type { GetHistoricalAccountInfoFn } from "./methods/getHistoricalAccountInfo.js";
import type { GetHistoricalTokenAccountsByOwnerFn } from "./methods/getHistoricalTokenAccountsByOwner.js";
import type { EnhancedTxClientLazy } from "../enhanced/index.js";
import { TxHelpersLazy } from "../transactions/index.js";
import type { ResolvedHeliusRpcApi } from "./heliusRpcApi.js";
import { makeWsAsync, WsAsync } from "../websockets/wsAsync.js";
import { StakeClientLazy } from "../staking/client.js";
import { makeGetUnstakeInstruction } from "../staking/getUnstakeInstruction.js";
import { makeGetWithdrawInstruction } from "../staking/getWithdrawInstruction.js";
import { loadKeypair } from "../auth/loadKeypair.js";
import { isSolanaRpcMethod } from "./solanaRpcMethods.js";
import { ZkClientLazy } from "../zk/client.js";
import type { WalletClient } from "../wallet/client.js";
import type { ParsedEventsClient } from "../parsedEvents/client.js";
import type { AdminClient } from "../admin/client.js";
import type { AuthClient } from "../auth/types.js";
import type { HeliusRpcAccess, HeliusRpcOptions } from "./types.js";
import type { AirdropFn } from "./methods/airdrop.js";
import type { RpcSubscriptions, SolanaRpcSubscriptionsApi } from "@solana/kit";
import {
  buildRpcUrl,
  resolveTransport,
  withSdkRequestId,
  type TransportHook,
} from "./transport.js";

export type { HeliusRpcOptions, TransportHook, HeliusRpcAccess };
export type { RpcTransport } from "@solana/kit";
export { HeliusRpcError } from "./caller.js";

/**
 * The main Helius SDK client. Provides access to all Helius and Solana RPC
 * methods, DAS (Digital Asset Standard) queries, priority fee estimation,
 * webhooks, Parsed Events transaction parsing, smart transaction helpers,
 * WebSocket subscriptions, staking, and ZK compression.
 *
 * All standard Solana RPC methods (e.g. `getBalance`, `getSlot`) are available
 * directly on this object via a Proxy that delegates to the underlying
 * `@solana/kit` RPC client and sends each request automatically. The
 * unwrapped kit client is available as `kitRpc`.
 *
 * Sub-clients (`webhooks`, `parsedEvents`, `enhanced`, `tx`, `ws`, `stake`, `zk`, `wallet`, `admin`)
 * are lazily loaded on first access to keep the initial bundle minimal.
 */
export type HeliusClient = ResolvedHeliusRpcApi &
  HeliusRpcAccess & {
    /**
     * The standard `@solana/kit` `RpcSubscriptions` client on this client's
     * Helius WebSocket endpoint (API key included), for kit helpers that need
     * one, such as `sendAndConfirmTransactionFactory`. Created on first call,
     * then the same client every time; the transaction helpers share it.
     *
     * Kit pools subscriptions over WebSockets it opens on demand and closes a
     * socket once every subscription on it has ended (its `abortSignal`
     * fired), so there is nothing to close.
     *
     * @example
     * ```ts
     * const sendAndConfirm = sendAndConfirmTransactionFactory({
     *   rpc: helius.kitRpc,
     *   rpcSubscriptions: await helius.getKitRpcSubscriptions(),
     * });
     * ```
     */
    getKitRpcSubscriptions(): Promise<
      RpcSubscriptions<SolanaRpcSubscriptionsApi>
    >;

    /**
     * Request a devnet SOL airdrop and wait until it reaches `commitment`
     * (default `"confirmed"`). Resolves with the airdrop's signature.
     *
     * Rejects without sending anything when the client is on mainnet
     * (`network: "mainnet"`, or a `mainnet.helius-rpc.com` `baseUrl`). The
     * devnet faucet is rate-limited.
     *
     * @example
     * ```ts
     * const helius = createHelius({ apiKey, network: "devnet" });
     * await helius.airdrop(wallet.address, 1_000_000_000n); // 1 SOL
     * ```
     */
    airdrop: AirdropFn;

    // ── DAS (Digital Asset Standard) ──────────────────────────────────

    /** Fetch a single asset by its ID (mint address). */
    getAsset: GetAssetFn;
    /** Fetch multiple assets by their IDs in a single batch request. */
    getAssetBatch: GetAssetBatchFn;
    /** Get the Merkle proof for a compressed asset. */
    getAssetProof: GetAssetProofFn;
    /** Get Merkle proofs for multiple compressed assets in a batch. */
    getAssetProofBatch: GetAssetProofBatchFn;
    /** List assets by their update authority address. */
    getAssetsByAuthority: GetAssetsByAuthorityFn;
    /** List assets created by a specific creator address. */
    getAssetsByCreator: GetAssetsByCreatorFn;
    /** List assets belonging to a specific group (e.g. a collection). */
    getAssetsByGroup: GetAssetsByGroupFn;
    /** List all assets owned by a wallet address. */
    getAssetsByOwner: GetAssetsByOwnerFn;
    /** Get transaction signatures related to an asset. */
    getSignaturesForAsset: GetSignaturesForAssetFn;
    /** Get print editions for an NFT master edition. */
    getNftEditions: GetNftEditionsFn;
    /** Get token accounts filtered by mint or owner. */
    getTokenAccounts: GetTokenAccountsFn;
    /** Search for assets using flexible filters (owner, creator, collection, etc.). */
    searchAssets: SearchAssetsFn;

    // ── Priority Fee API ──────────────────────────────────────────────

    /** Estimate priority fees for a transaction or set of account keys. */
    getPriorityFeeEstimate: GetPriorityFeeEstimateFn;

    // ── V2 RPC Methods ────────────────────────────────────────────────

    /** Paginated version of `getProgramAccounts` with cursor-based pagination. */
    getProgramAccountsV2: GetProgramAccountsV2Fn;
    /** Auto-paginating variant that fetches all program accounts across pages. */
    getAllProgramAccounts: GetAllProgramAccountsFn;
    /** Paginated version of `getTokenAccountsByOwner` with cursor-based pagination. */
    getTokenAccountsByOwnerV2: GetTokenAccountsByOwnerV2Fn;
    /** Auto-paginating variant that fetches all token accounts for an owner. */
    getAllTokenAccountsByOwner: GetAllTokenAccountsByOwnerFn;
    /** Get transactions for a specific address with rich filtering and pagination. */
    getTransactionsForAddress: GetTransactionsForAddressFn;
    /** Get parsed token and native SOL transfers for a specific address with rich filtering and pagination. */
    getTransfersByAddress: GetTransfersByAddressFn;

    // ── Historical Account State (beta) ───────────────────────────────

    /** Get an account as it was at a past slot or transaction. Mainnet only. */
    getHistoricalAccountInfo: GetHistoricalAccountInfoFn;
    /** Get a page of a wallet's token accounts as they were at a past slot or transaction. Mainnet only. */
    getHistoricalTokenAccountsByOwner: GetHistoricalTokenAccountsByOwnerFn;

    // ── Webhooks ──────────────────────────────────────────────────────

    /** Webhook management client. Requires an API key. */
    webhooks: {
      /** Create a new webhook subscription. */
      create(params: CreateWebhookRequest): Promise<Webhook>;
      /** Get a webhook by its ID. */
      get(webhookID: string): Promise<Webhook>;
      /** List all webhooks for the current API key. */
      getAll(): Promise<Webhook[]>;
      /** Update an existing webhook. */
      update(webhookID: string, params: UpdateWebhookRequest): Promise<Webhook>;
      /** Delete a webhook by its ID. */
      delete(webhookID: string): Promise<boolean>;
      /** Enable or disable a webhook without deleting it. Use this to re-enable auto-disabled webhooks or temporarily pause deliveries. */
      toggle(webhookID: string, active: boolean): Promise<Webhook>;
    } & WebhookClient;

    /**
     * Enhanced transaction parsing client. Requires an API key.
     *
     * @deprecated The Enhanced Transactions API is in maintenance mode. Use
     * `parsedEvents` instead: `getTransactions` → `parsedEvents.parseTransactions`,
     * `getTransactionsByAddress` → `parsedEvents.getTransactionHistory` (defaults
     * differ: `confirmed` commitment, 100-item pages, successful transactions
     * only unless `status: "any"`), or
     * `parsedEvents.scan` for a program address or
     * server-side filtering by instruction or mint. Parsed Events is
     * mainnet-only; devnet code can keep using this client. See
     * https://www.helius.dev/docs/parsed-events/guides/migrate-from-enhanced-transactions
     */
    enhanced: EnhancedTxClientLazy;

    /** Parsed Events client: decoded instructions, transfers, and summaries for transactions and address history, plus server-side history scans by program instruction or token mint. Requires an API key. Mainnet only. */
    parsedEvents: ParsedEventsClient;

    /** Smart transaction helpers for building, signing, and sending transactions with automatic compute budget and priority fees. */
    tx: TxHelpersLazy;

    /** WebSocket RPC subscriptions (logs, slots, signatures, programs, accounts). */
    ws: WsAsync;

    /** Close the client's WebSocket connections, the same as `ws.close()`. */
    close(): void;

    /** Helius native staking helpers (stake, unstake, withdraw to the Helius validator). */
    stake: StakeClientLazy;

    /** ZK compression RPC methods for Light Protocol compressed accounts and tokens. */
    zk: ZkClientLazy;

    /** Wallet API client. Requires an API key. */
    wallet: WalletClient;

    /** Admin API client. Requires an API key. */
    admin: AdminClient;

    /** Auth client for agentic signup, checkout, and account management. */
    auth: AuthClient;
  };

/**
 * Create a Helius SDK client.
 *
 * @example
 * ```ts
 * import { address } from "@solana/kit";
 * import { createHelius } from "helius-sdk";
 *
 * const helius = createHelius({ apiKey: "YOUR_API_KEY" });
 *
 * // Standard Solana RPC
 * const { value: balance } = await helius.getBalance(
 *   address("So11111111111111111111111111111111111111112")
 * );
 *
 * // DAS — fetch an asset
 * const asset = await helius.getAsset({ id: "MINT_ADDRESS" });
 *
 * // Smart transactions
 * const sig = await helius.tx.sendSmartTransaction({ signers, instructions });
 * ```
 */
export const createHelius = ({
  apiKey,
  network = "mainnet",
  rebateAddress,
  mevProtect,
  baseUrl,
  userAgent,
  transport: transportHook,
  parsedEventsUrl,
  parsedEventsTimeoutMs,
  senderUrl,
}: HeliusRpcOptions): HeliusClient => {
  const urlOptions = { baseUrl, network, apiKey, rebateAddress };
  const url = buildRpcUrl({ ...urlOptions, mevProtect });

  const solanaApi = createSolanaRpcApi(DEFAULT_RPC_CONFIG);
  const transport = resolveTransport(
    withSdkRequestId(
      createDefaultRpcTransport({
        url,
        headers: getSDKHeaders(userAgent) as AllowedRpcHeaders,
      })
    ),
    transportHook
  );

  const baseRpc = createRpc({ api: solanaApi, transport });
  const raw: ResolvedHeliusRpcApi = wrapAutoSend(baseRpc, isSolanaRpcMethod);

  // Subscriptions don't send transactions, so their URL leaves out mev-protect
  const wsUrl = new URL(buildRpcUrl(urlOptions));
  wsUrl.protocol = "wss:";

  // Build Enhanced WebSocket URL for Helius Enhanced WS subscriptions
  let enhancedWsUrl: string | undefined;
  let enhancedDisabledReason: string | undefined;

  const resolvedNetwork = (() => {
    if (baseUrl) {
      try {
        const host = new URL(baseUrl).hostname;
        if (host === "devnet.helius-rpc.com") return "devnet";
        if (host === "mainnet.helius-rpc.com") return "mainnet";
      } catch {
        // Malformed baseUrl — fall through to non-Helius path
      }
      return null; // non-Helius or unparseable host
    }
    return network;
  })();

  if (!apiKey) {
    enhancedDisabledReason =
      "An API key is required for Enhanced WebSocket subscriptions. Provide apiKey in createHelius() options.";
  } else if (resolvedNetwork === null) {
    enhancedDisabledReason = `Enhanced WebSocket subscriptions require a standard Helius endpoint (mainnet.helius-rpc.com or devnet.helius-rpc.com). Custom baseUrl '${baseUrl}' is not supported.`;
  } else {
    const net = resolvedNetwork === "devnet" ? "devnet" : "mainnet";
    enhancedWsUrl = `wss://${net}.helius-rpc.com/?api-key=${apiKey}`;
  }

  // One shared client, created on first use; a failure is retried
  let rpcSubscriptions:
    | Promise<RpcSubscriptions<SolanaRpcSubscriptionsApi>>
    | undefined;
  const getRpcSubscriptions = () =>
    (rpcSubscriptions ??= import("@solana/kit")
      .then((kit) => kit.createSolanaRpcSubscriptions(wsUrl.toString()))
      .catch((err) => {
        rpcSubscriptions = undefined;
        throw err;
      }));

  // Lightweight, no-PendingRpcRequest caller for custom DAS/webhook methods
  const call = makeRpcCaller(transport);

  // The object we’ll populate lazily
  const client: any = {
    kitRpc: baseRpc,
    raw,
    getKitRpcSubscriptions: getRpcSubscriptions,
  };

  defineLazyMethod<HeliusClient, AirdropFn>(client, "airdrop", async () => {
    const { makeAirdrop } = await import("./methods/airdrop.js");
    return makeAirdrop(
      baseRpc,
      getRpcSubscriptions,
      resolvedNetwork === "mainnet"
    );
  });

  // Not a lazy namespace, so close() is synchronous
  let ws: WsAsync | undefined;
  Object.defineProperty(client, "ws", {
    enumerable: true,
    get: () =>
      (ws ??= makeWsAsync(
        wsUrl.toString(),
        enhancedWsUrl,
        enhancedDisabledReason
      )),
  });
  // Via helius.ws, so a spy on its close() applies
  client.close = () => client.ws.close();

  defineLazyMethod<HeliusClient, GetAssetFn>(client, "getAsset", async () => {
    const { makeGetAsset } = await import("./methods/getAsset.js");
    return makeGetAsset(call);
  });

  defineLazyMethod<HeliusClient, GetAssetBatchFn>(
    client,
    "getAssetBatch",
    async () => {
      const { makeGetAssetBatch } = await import("./methods/getAssetBatch.js");
      return makeGetAssetBatch(call);
    }
  );

  defineLazyMethod<HeliusClient, GetAssetProofFn>(
    client,
    "getAssetProof",
    async () => {
      const { makeGetAssetProof } = await import("./methods/getAssetProof.js");
      return makeGetAssetProof(call);
    }
  );

  defineLazyMethod<HeliusClient, GetAssetProofBatchFn>(
    client,
    "getAssetProofBatch",
    async () => {
      const { makeGetAssetProofBatch } =
        await import("./methods/getAssetProofBatch.js");
      return makeGetAssetProofBatch(call);
    }
  );

  defineLazyMethod<HeliusClient, GetAssetsByAuthorityFn>(
    client,
    "getAssetsByAuthority",
    async () => {
      const { makeGetAssetsByAuthority } =
        await import("./methods/getAssetsByAuthority.js");
      return makeGetAssetsByAuthority(call);
    }
  );

  defineLazyMethod<HeliusClient, GetAssetsByCreatorFn>(
    client,
    "getAssetsByCreator",
    async () => {
      const { makeGetAssetsByCreator } =
        await import("./methods/getAssetsByCreator.js");
      return makeGetAssetsByCreator(call);
    }
  );

  defineLazyMethod<HeliusClient, GetAssetsByGroupFn>(
    client,
    "getAssetsByGroup",
    async () => {
      const { makeGetAssetsByGroup } =
        await import("./methods/getAssetsByGroup.js");
      return makeGetAssetsByGroup(call);
    }
  );

  defineLazyMethod<HeliusClient, GetAssetsByOwnerFn>(
    client,
    "getAssetsByOwner",
    async () => {
      const { makeGetAssetsByOwner } =
        await import("./methods/getAssetsByOwner.js");
      return makeGetAssetsByOwner(call);
    }
  );

  defineLazyMethod<HeliusClient, GetNftEditionsFn>(
    client,
    "getNftEditions",
    async () => {
      const { makeGetNftEditions } =
        await import("./methods/getNftEditions.js");
      return makeGetNftEditions(call);
    }
  );

  defineLazyMethod<HeliusClient, GetSignaturesForAssetFn>(
    client,
    "getSignaturesForAsset",
    async () => {
      const { makeGetSignaturesForAsset } =
        await import("./methods/getSignaturesForAsset.js");
      return makeGetSignaturesForAsset(call);
    }
  );

  defineLazyMethod<HeliusClient, GetTokenAccountsFn>(
    client,
    "getTokenAccounts",
    async () => {
      const { makeGetTokenAccounts } =
        await import("./methods/getTokenAccounts.js");
      return makeGetTokenAccounts(call);
    }
  );

  defineLazyMethod<HeliusClient, SearchAssetsFn>(
    client,
    "searchAssets",
    async () => {
      const { makeSearchAssets } = await import("./methods/searchAssets.js");
      return makeSearchAssets(call);
    }
  );

  defineLazyMethod<HeliusClient, GetPriorityFeeEstimateFn>(
    client,
    "getPriorityFeeEstimate",
    async () => {
      const { makeGetPriorityFeeEstimate } =
        await import("./methods/getPriorityFeeEstimate.js");
      return makeGetPriorityFeeEstimate(call);
    }
  );

  defineLazyMethod<HeliusClient, GetProgramAccountsV2Fn>(
    client,
    "getProgramAccountsV2",
    async () => {
      const { makeGetProgramAccountsV2 } =
        await import("./methods/getProgramAccountsV2.js");
      return makeGetProgramAccountsV2(call);
    }
  );

  defineLazyMethod<HeliusClient, GetAllProgramAccountsFn>(
    client,
    "getAllProgramAccounts",
    async () => {
      const { makeGetAllProgramAccounts } =
        await import("./methods/getAllProgramAccounts.js");
      return makeGetAllProgramAccounts(call);
    }
  );

  defineLazyMethod<HeliusClient, GetTokenAccountsByOwnerV2Fn>(
    client,
    "getTokenAccountsByOwnerV2",
    async () => {
      const { makeGetTokenAccountsByOwnerV2 } =
        await import("./methods/getTokenAccountsByOwnerV2.js");
      return makeGetTokenAccountsByOwnerV2(call);
    }
  );

  defineLazyMethod<HeliusClient, GetAllTokenAccountsByOwnerFn>(
    client,
    "getAllTokenAccountsByOwner",
    async () => {
      const { makeGetAllTokenAccountsByOwner } =
        await import("./methods/getAllTokenAccountsByOwner.js");
      return makeGetAllTokenAccountsByOwner(call);
    }
  );

  defineLazyMethod<HeliusClient, GetTransactionsForAddressFn>(
    client,
    "getTransactionsForAddress",
    async () => {
      const { makeGetTransactionsForAddress } =
        await import("./methods/getTransactionsForAddress.js");
      return makeGetTransactionsForAddress(call);
    }
  );

  defineLazyMethod<HeliusClient, GetTransfersByAddressFn>(
    client,
    "getTransfersByAddress",
    async () => {
      const { makeGetTransfersByAddress } =
        await import("./methods/getTransfersByAddress.js");
      return makeGetTransfersByAddress(call);
    }
  );

  defineLazyMethod<HeliusClient, GetHistoricalAccountInfoFn>(
    client,
    "getHistoricalAccountInfo",
    async () => {
      const { makeGetHistoricalAccountInfo } =
        await import("./methods/getHistoricalAccountInfo.js");
      return makeGetHistoricalAccountInfo(call);
    }
  );

  defineLazyMethod<HeliusClient, GetHistoricalTokenAccountsByOwnerFn>(
    client,
    "getHistoricalTokenAccountsByOwner",
    async () => {
      const { makeGetHistoricalTokenAccountsByOwner } =
        await import("./methods/getHistoricalTokenAccountsByOwner.js");
      return makeGetHistoricalTokenAccountsByOwner(call);
    }
  );

  defineLazyNamespace<HeliusClient, WebhookClient>(
    client,
    "webhooks",
    async () => {
      if (!apiKey) {
        throw new Error(
          "An API key is required to use webhooks/enhanced transactions. Provide apiKey in createHelius() options."
        );
      }
      // This one import is enough since the sub-methods in the webhook client
      // are themselves lazily imported inside makeWebhookClient
      const { makeWebhookClient } = await import("../webhooks/client.js");
      return makeWebhookClient(apiKey, userAgent);
    }
  );

  defineLazyNamespace<HeliusClient, EnhancedTxClientLazy>(
    client,
    "enhanced",
    async () => {
      if (!apiKey) {
        throw new Error(
          "An API key is required to use webhooks/enhanced transactions. Provide apiKey in createHelius() options."
        );
      }
      const { makeEnhancedTxClientLazy } = await import("../enhanced/index.js");
      return makeEnhancedTxClientLazy(apiKey, network, userAgent, baseUrl);
    }
  );

  defineLazyNamespace<HeliusClient, ParsedEventsClient>(
    client,
    "parsedEvents",
    async () => {
      if (!apiKey) {
        throw new Error(
          "An API key is required to use Parsed Events. Provide apiKey in createHelius() options."
        );
      }
      const { makeParsedEventsClientEager } =
        await import("../parsedEvents/client.eager.js");
      return makeParsedEventsClientEager(
        apiKey,
        { network, baseUrl, parsedEventsUrl, parsedEventsTimeoutMs },
        userAgent
      );
    }
  );

  defineLazyNamespace<HeliusClient, TxHelpersLazy>(client, "tx", async () => {
    const { makeTxHelpersLazy, resolveSenderAccess } =
      await import("../transactions/index.js");
    const { makeGetPriorityFeeEstimate } =
      await import("./methods/getPriorityFeeEstimate.js");
    const getPriorityFeeEstimate = makeGetPriorityFeeEstimate(call);

    return makeTxHelpersLazy(
      baseRpc,
      getPriorityFeeEstimate,
      await getRpcSubscriptions(),
      mevProtect,
      resolveSenderAccess(apiKey, resolvedNetwork, network, senderUrl)
    );
  });

  defineLazyNamespace<HeliusClient, StakeClientLazy>(
    client,
    "stake",
    async () => {
      const { makeStakeClientLazy } = await import("../staking/client.js");
      return makeStakeClientLazy(baseRpc);
    },
    {
      getUnstakeInstruction: makeGetUnstakeInstruction(),
      getWithdrawInstruction: makeGetWithdrawInstruction(),
    }
  );

  defineLazyNamespace<HeliusClient, ZkClientLazy>(client, "zk", async () => {
    const { makeZkClientLazy } = await import("../zk/client.js");
    return makeZkClientLazy(call);
  });

  defineLazyNamespace<HeliusClient, WalletClient>(
    client,
    "wallet",
    async () => {
      if (!apiKey) {
        throw new Error(
          "An API key is required to use the Wallet API. Provide apiKey in createHelius() options."
        );
      }
      const { makeWalletClient } = await import("../wallet/client.js");
      return makeWalletClient(apiKey, userAgent);
    }
  );

  defineLazyNamespace<HeliusClient, AdminClient>(client, "admin", async () => {
    if (!apiKey) {
      throw new Error(
        "An API key is required to use the Admin API. Provide apiKey in createHelius() options."
      );
    }
    const { makeAdminClient } = await import("../admin/client.js");
    return makeAdminClient(apiKey, userAgent);
  });

  defineLazyNamespace<HeliusClient, AuthClient>(
    client,
    "auth",
    async () => {
      const { makeAuthClient } = await import("../auth/client.js");
      return makeAuthClient(userAgent);
    },
    { loadKeypair }
  );

  // So we can send standard RPC calls
  const merged = new Proxy(client as any, {
    get(target, prop, receiver) {
      // Prefer helper / DAS / tx / webhooks / enhanced
      if (prop in target) return Reflect.get(target, prop, receiver);
      // Fallback to vanilla Solana RPC (already wrapped by wrapAutoSend)
      return Reflect.get(raw, prop, receiver);
    },
    has(target, prop) {
      return prop in target || prop in raw;
    },
  });

  return merged as HeliusClient;
};
