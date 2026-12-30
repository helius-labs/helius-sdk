# Helius TypeScript SDK

Machine-readable guide for AI agents using the Helius TypeScript SDK to build on Solana.

- Package: `helius-sdk` (npm/pnpm/yarn)
- Version: 5.x (uses @solana/kit, not @solana/web3.js)
- Runtime: Node.js 20+, browsers, Deno
- TypeScript: 5.8+
- License: MIT

## Getting an API Key

Get an API key from https://dashboard.helius.dev, or sign up programmatically via the Helius CLI. See the [CLI agent guide](https://dashboard.helius.dev/agents.md) for automated signup instructions.

## Quick Start

```typescript
import { createHelius } from "helius-sdk";

const helius = createHelius({
  apiKey: "your-api-key",
  network: "mainnet", // or "devnet"
});

// Get all NFTs owned by a wallet
const assets = await helius.getAssetsByOwner({
  ownerAddress: "wallet_address",
  page: 1,
  limit: 50,
});

// Get transaction history (with token account activity)
const txs = await helius.getTransactionsForAddress([
  "wallet_address",
  {
    limit: 100,
    transactionDetails: "full",
    maxSupportedTransactionVersion: 1,
    filters: { tokenAccounts: "balanceChanged" },
  },
]);

// Send a transaction via Helius Sender (ultra-low latency)
const sig = await helius.tx.sendTransactionWithSender({
  instructions: [transferInstruction],
  signers: [walletSigner],
});
```

## Client Options

```typescript
const helius = createHelius({
  apiKey: "your-api-key",       // Required for Sender (unless senderUrl), webhooks, parsed events, wallet API
  network: "mainnet",           // "mainnet" (default) or "devnet"
  baseUrl: "https://custom..",  // Override RPC URL (optional)
  senderUrl: "https://proxy..", // Send Sender traffic to a proxy that adds api-key (optional)
  rebateAddress: "wallet",      // Wallet for RPC rebates (optional)
  mevProtect: true,             // Route sends away from sandwich-linked validators (optional, default false)
  userAgent: "my-agent/1.0",   // Sent as X-Helius-Client header (does not override SDK User-Agent)
});
```

### Namespaces

| Namespace | Access | Purpose |
|-----------|--------|---------|
| DAS API | `helius.getAsset()`, `helius.getAssetsByOwner()`, etc. | Query NFTs, tokens, compressed assets |
| RPC V2 | `helius.getTransactionsForAddress()`, `helius.getProgramAccountsV2()` | Enhanced RPC with pagination & filters |
| Historical Account State (beta) | `helius.getHistoricalAccountInfo()`, `helius.getHistoricalTokenAccountsByOwner()` | Accounts as they were at a past slot or transaction |
| Transactions | `helius.tx.*` | Smart transactions & Helius Sender |
| Parsed Events | `helius.parsedEvents.*` | Parse transactions and address history into decoded instructions, transfers, summaries; scan history server-side by program instruction or token mint (mainnet only) |
| Enhanced (deprecated) | `helius.enhanced.*` | Legacy transaction parsing; use `parsedEvents` |
| Webhooks | `helius.webhooks.*` | Create/manage webhook subscriptions |
| WebSockets | `helius.ws.*` | Real-time blockchain data streams |
| Staking | `helius.stake.*` | Stake SOL to Helius validator |
| ZK Compression | `helius.zk.*` | Compressed accounts & proofs |
| Wallet API | `helius.wallet.*` | Balances, history, identity lookups |
| Standard RPC | `helius.getBalance()`, `helius.getSlot()`, etc. | All standard Solana RPC methods via proxy |
| Kit RPC | `helius.kitRpc` | The standard @solana/kit `Rpc` client, for kit helpers and third-party libraries (see below) |
| Kit subscriptions | `await helius.getKitRpcSubscriptions()` | The standard @solana/kit `RpcSubscriptions` client, for kit helpers such as `sendAndConfirmTransactionFactory` (see below) |
| Raw RPC | `helius.raw` | Auto-sending standard RPC methods, same as the proxy; not a kit `Rpc` (see below) |
| Devnet airdrop | `helius.airdrop(address, lamports)` | Request devnet SOL and wait for confirmation; rejects on mainnet |
| Auth | `helius.auth.*` | Agent signup, keypair gen, project/API key management |

### `helius.kitRpc` and `helius.raw` — @solana/kit RPC Access

Standard Solana RPC methods are available directly on `helius.*` via a Proxy and are sent automatically (e.g., `await helius.getBalance(addr)`, no `.send()`). `helius.raw` exposes the same auto-sending methods as a separate object.

To pass the client to @solana/kit helpers or third-party libraries that expect a standard `Rpc` object, use `helius.kitRpc`. It is the unwrapped kit `Rpc`: methods return a pending request and you call `.send()`. It shares the JSON-RPC transport of the client's other RPC methods (Helius URL, API key, SDK headers, and any `transport` hook).

```typescript
import { fetchEncodedAccount } from "@solana/kit";

// Via proxy (convenient, auto-sent)
const { value: balance } = await helius.getBalance(address);

// Via kitRpc (standard kit Rpc, call .send())
const { value: kitBalance } = await helius.kitRpc.getBalance(address).send();

// Pass helius.kitRpc to kit helpers and other libraries
const account = await fetchEncodedAccount(helius.kitRpc, address);
```

Kit helpers that confirm over WebSocket (`sendAndConfirmTransactionFactory`, `airdropFactory`) also take an `RpcSubscriptions`. Use `await helius.getKitRpcSubscriptions()`: kit's standard client on the Helius WebSocket URL with the API key, created on first call and reused. Don't build the `wss://` URL by hand. Kit pools subscriptions over sockets it opens on demand and closes a socket once every subscription on it has ended (its `abortSignal` fired), so there is nothing to close.

```typescript
const sendAndConfirm = sendAndConfirmTransactionFactory({
  rpc: helius.kitRpc,
  rpcSubscriptions: await helius.getKitRpcSubscriptions(),
});

// Devnet only: request SOL and wait for confirmation
await helius.airdrop(wallet.address, 1_000_000_000n);
```

Never pass `helius.raw` (or `helius` itself) to anything that expects a kit `Rpc`. Each call sends its request immediately and returns a Promise, so the helper's request (including a `sendTransaction`) has already gone out by the time its `.send()` call fails. Don't treat that error as "not sent".

v2 has no `helius.rpc` namespace. v1 code that calls `helius.rpc.<method>` should move to `helius.<method>` (DAS), `helius.tx.<method>` (transactions), or `helius.stake.<method>` (staking); see MIGRATION.md.

## Recommendations

### Use `getTransactionsForAddress` Instead of `getSignaturesForAddress` + `getTransaction`

`getTransactionsForAddress` combines signature lookup and transaction fetching into a single call with server-side filtering. It supports time/slot ranges, token account filtering, and pagination. This is always preferable to the two-step approach.

```typescript
// GOOD: Single call, server-side filtering
const txs = await helius.getTransactionsForAddress([
  "address",
  {
    transactionDetails: "full",
    maxSupportedTransactionVersion: 1,
    limit: 100,
    filters: {
      tokenAccounts: "balanceChanged",
      blockTime: { gte: oneDayAgo },
    },
  },
]);

// BAD: Two calls, client-side filtering, no token account support
const sigs = await helius.raw.getSignaturesForAddress(address);
const txs = await Promise.all(sigs.map(s => helius.raw.getTransaction(s.signature)));
```

### Use `sendSmartTransaction` for Standard Sends

It automatically simulates, estimates compute units, fetches priority fees, and confirms. Don't manually build ComputeBudget instructions.

```typescript
const sig = await helius.tx.sendSmartTransaction({
  instructions: [yourInstruction],
  signers: [walletSigner],
  commitment: "confirmed",
  priorityFeeCap: 100_000,   // Optional: cap fees in microlamports/CU
  bufferPct: 0.1,            // 10% compute unit headroom (default)
});
```

### Use Helius Sender for Ultra-Low Latency

For time-sensitive transactions (arbitrage, sniping, liquidations), reliability, and the fastest landing speeds on Solana, use `sendTransactionWithSender`. It sends through Helius Sender, which routes to validators and Jito in parallel.

```typescript
const sig = await helius.tx.sendTransactionWithSender({
  instructions: [yourInstruction],
  signers: [walletSigner],
  swqosOnly: true,            // Route through SWQOS only
  mevProtect: true,           // Avoid sandwich-linked validators (defaults to the client's mevProtect)
  pollTimeoutMs: 60_000,
  pollIntervalMs: 2_000,
});
```

Sender needs a mainnet client with an API key: it sends to `https://mainnet.helius-rpc.com/fast` (`?swqos_only=true` for SWQOS-only) with the client's key. On a devnet client, or one without `apiKey`, the Sender helpers throw before building anything. There are no regions to choose. In a browser, don't ship the key: set `senderUrl` to your own proxy, which adds `api-key` server-side (`apiKey` is then optional).

For swaps and other trades that can be sandwiched, enable MEV Protect: `createHelius({ apiKey, mevProtect: true })` covers every send through the client, or pass `mevProtect` per call to `sendTransactionWithSender` / `sendBundleWithSender`.

### Use Webhooks or WebSockets Instead of Polling

Don't poll `getTransactionsForAddress` or `getSignaturesForAddress` in a loop. For decoded, real-time transactions, use Parsed Streams (the successor to enhanced transaction webhooks). Use webhooks for server-to-server HTTP delivery, or WebSockets for raw real-time streaming.

```typescript
// Webhook: server receives POST on matching transactions
const webhook = await helius.webhooks.create({
  webhookURL: "https://your-server.com/webhook",
  webhookType: "enhanced",
  transactionTypes: ["TRANSFER", "NFT_SALE", "SWAP"],
  accountAddresses: ["address_to_monitor"],
  authHeader: "Bearer your-secret", // Store it: responses never include it
});

// Parsed Streams: decoded transactions, filtered server-side; reconnects on its own
import { makeParsedStreamsClient } from "helius-sdk/websockets/parsedStreams";
const streams = makeParsedStreamsClient(apiKey);
const sub = await streams.parsedTransactionSubscribe({ accounts: { include: ["address"] } });
for await (const { value } of sub) {
  console.log(value.transaction.signature, value.transaction.summary?.description);
}

// WebSocket: stream logs in real-time
const req = await helius.ws.logsNotifications({ mentions: ["address"] });
const stream = await req.subscribe({ abortSignal: controller.signal });
for await (const log of stream) {
  console.log(log);
}
```

### Use `getAssetBatch` for Multiple Assets

When fetching more than one asset, batch them. Don't call `getAsset` in a loop.

```typescript
// GOOD: Single request
const assets = await helius.getAssetBatch({
  ids: ["mint1", "mint2", "mint3"],
  options: { showFungible: true, showCollectionMetadata: true },
});

// BAD: N requests
const assets = await Promise.all(mints.map(id => helius.getAsset({ id })));
```

## Pagination

The SDK uses different pagination strategies depending on the method:

### Token/Cursor-Based (RPC V2 Methods)

```typescript
// getTransactionsForAddress — uses paginationToken
let paginationToken = null;
const allTxs = [];
do {
  const result = await helius.getTransactionsForAddress([
    "address",
    { limit: 100, paginationToken },
  ]);
  allTxs.push(...result.data);
  paginationToken = result.paginationToken;
} while (paginationToken);

// getProgramAccountsV2 — uses paginationKey
// getTokenAccountsByOwnerV2 also uses paginationKey, but its accounts are in result.value
let paginationKey = null;
do {
  const result = await helius.getProgramAccountsV2([
    programId,
    { limit: 1000, paginationKey },
  ]);
  // process result.accounts
  paginationKey = result.paginationKey;
} while (paginationKey);
```

### Page-Based (DAS API)

```typescript
let page = 1;
const allAssets = [];
while (true) {
  const result = await helius.getAssetsByOwner({ ownerAddress: "...", page, limit: 1000 });
  allAssets.push(...result.items);
  if (result.items.length < 1000) break;
  page++;
}
```

## tokenAccounts Filter

When querying `getTransactionsForAddress`, the `tokenAccounts` filter controls whether token account activity is included:

| Value | Behavior | Use When |
|-------|----------|----------|
| omitted / `"none"` | Only transactions directly involving the address | You only care about SOL transfers and program calls |
| `"balanceChanged"` | Also includes token transactions that changed a balance | **Recommended for most agents** — shows token sends/receives without noise |
| `"all"` | Includes all token account transactions | You need complete token activity (can return many results) |

For `parsedEvents.scan` of a wallet for a token mint, pass `tokenAccounts: "balanceChanged"` to include transfers that reference only the wallet's token accounts (see `ScanMintMatch`).

## `changedSinceSlot` — Incremental Account Fetching

`getProgramAccountsV2` and `getTokenAccountsByOwnerV2` (and their auto-paginating `getAll*` variants) support `changedSinceSlot`, a Helius-specific parameter that returns only accounts modified after a given slot. This is useful for syncing or indexing workflows where you've already fetched a baseline and only need the delta.

```typescript
// First fetch: get all accounts
const baseline = await helius.getProgramAccountsV2([programId, { limit: 10_000 }]);
const lastSlot = currentSlot; // save the slot you fetched at

// Later: only get accounts that changed since your last fetch
const updates = await helius.getProgramAccountsV2([
  programId,
  { limit: 10_000, changedSinceSlot: lastSlot },
]);
```

| Use `changedSinceSlot` when | Don't use it when |
|-----|------|
| Polling for account updates on a schedule | Doing a one-time full fetch |
| Building an indexer that tracks state changes | You need the complete set regardless of recency |
| Reducing response size on large programs (thousands of accounts) | The program has very few accounts |

## Historical Account State (Beta)

`getHistoricalAccountInfo` and `getHistoricalTokenAccountsByOwner` return accounts as they were at a past slot, or immediately after a specific transaction within that slot. Both take `[address, query?, config?]`. Mainnet only, Business plans and above, from slot 444959999 onward (earlier slots throw a `HeliusRpcError` with code `-32018`).

```typescript
// After the transaction at index 10 in slot 445000000. Get a transaction's
// slot and transactionIndex from getTransactionsForAddress.
const { value } = await helius.getHistoricalAccountInfo([
  "account_address",
  { slot: 445000000, transactionIndex: 10 },
  { encoding: "jsonParsed" },
]);

// Before it: the same slot with transactionIndex - 1, or { slot: slot - 1 } for index 0
```

- **`value: null`** means the account didn't exist at that position (not created yet, or closed). It's not an error.
- **`lastUpdatedAt`** is the `{ slot, transactionIndex }` of the write that produced the returned state. `transactionIndex: null` means a non-transaction write such as epoch rewards.
- **`context.slot`** is the latest slot Helius had indexed, not the slot you queried.
- **Paginating `getHistoricalTokenAccountsByOwner`**: pin `slot` on every page, and stop only when `paginationKey` is `null`. A short or empty page can still have more behind it.
- **`jsonParsed` data** falls back to `[data, "base64"]` for accounts that can't be parsed, so check `Array.isArray(account.data)`. `base58` and `processed` aren't supported.

## Rate Limits & Plans

| Feature | Free | Developer $49/mo | Business $499/mo | Professional $999/mo |
|---------|------|------------------|------------------|----------------------|
| Monthly Credits | 1M | 10M | 100M | 200M |
| RPC Rate Limit | 10 req/s | 50 req/s | 200 req/s | 500 req/s |
| DAS & Enhanced API | 2 req/s | 10 req/s | 50 req/s | 100 req/s |
| Helius Sender | 15/s | 15/s | 15/s | 15/s |
| Enhanced WebSockets | No | Yes | Yes | Yes |
| LaserStream gRPC (2 credits/0.1mb) | No | Devnet | Devnet + Mainnet | Devnet + Mainnet |

Monitor usage via the [Helius CLI](https://www.helius.dev/docs/api-reference/helius-cli) using the command `helius usage --json`. Verify current limits at https://docs.helius.dev — the table above may be outdated.

## Error Handling & Retries

```typescript
try {
  const result = await helius.getAsset({ id: "mint_address" });
} catch (error) {
  // Common HTTP status codes:
  // 401 = Invalid or missing API key
  // 429 = Rate limited (too many requests or out of credits)
  // 5xx = Server error (retry with backoff)
  console.error(error.message);
}
```

When a Helius JSON-RPC method called on the client or on `helius.zk` (DAS, ZK Compression, `getTransactionsForAddress`, `getPriorityFeeEstimate`, and similar) returns a JSON-RPC error, the SDK throws a `HeliusRpcError` with the failing `method`, the JSON-RPC `code`, and any `data` from the server:

```typescript
import { HeliusRpcError } from "helius-sdk";

try {
  await helius.getAsset({ id: "mint_address" });
} catch (error) {
  if (error instanceof HeliusRpcError) {
    console.error(error.method, error.code, error.data);
  }
}
```

### Retry Strategy

Retry on 429 and 5xx errors with exponential backoff. The SDK throws native `Error` objects with the HTTP status code embedded in the message string (e.g., `"API error (429): ..."` or `"HTTP error! status: 500 - ..."`). There is no `.status` property on the error object, so status detection requires message parsing:

```typescript
async function withRetry<T>(fn: () => Promise<T>, maxRetries = 3): Promise<T> {
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (error) {
      // JSON-RPC errors carry no HTTP status; don't parse numbers out of their messages
      if (error instanceof HeliusRpcError) throw error;
      // SDK errors embed status in message: "API error (429): ..." or "HTTP error! status: 500 - ..."
      const msg = error instanceof Error ? error.message : "";
      const status = msg.match(/\b(\d{3})\b/)?.[1];
      const retryable = status === "429" || (status && status.startsWith("5"));
      if (!retryable || attempt === maxRetries) throw error;
      await new Promise(r => setTimeout(r, 1000 * 2 ** attempt));
    }
  }
  throw new Error("Unreachable");
}
```

## Common Gotchas

1. **Don't forget `transactionDetails: "full"`** — By default, `getTransactionsForAddress` returns signatures only, not full transaction data. Set `transactionDetails: "full"` if you need transaction contents.

2. **Don't manually add ComputeBudget instructions with `sendSmartTransaction`** — The SDK adds them automatically. Adding your own will result in duplicate instructions and transaction failure.

3. **Priority fees are in microlamports per compute unit** — Not lamports. When using `getPriorityFeeEstimate`, the returned values are already in the right unit for `SetComputeUnitPrice`.

4. **DAS pagination is 1-indexed** — `page: 1` is the first page, not `page: 0`.

5. **`blockTime` is Unix seconds, not milliseconds** — When filtering by `blockTime` in `getTransactionsForAddress`, use seconds (e.g., `Math.floor(Date.now() / 1000)`).

6. **`getAsset` hides fungible tokens by default** — Pass `options: { showFungible: true }` to include them.

7. **WebSocket streams need cleanup** — Always use an AbortController signal and call `helius.ws.close()` when done to avoid connection leaks.

## API Quick Reference

### DAS API (Digital Asset Standard)

```typescript
helius.getAsset({ id })                                    // Single asset by mint
helius.getAssetBatch({ ids })                              // Multiple assets
helius.getAssetsByOwner({ ownerAddress, page, limit })     // Assets by wallet
helius.getAssetsByAuthority({ authorityAddress })            // Assets by update authority
helius.getAssetsByCreator({ creatorAddress })               // Assets by creator
helius.getAssetsByGroup({ groupKey, groupValue })           // Assets by collection
helius.searchAssets({ ownerAddress, tokenType, ... })       // Flexible search
helius.getAssetProof({ id })                                // Merkle proof (cNFTs)
helius.getAssetProofBatch({ ids })                          // Batch Merkle proofs
helius.getTokenAccounts({ owner })                          // Token accounts
helius.getNftEditions({ id })                               // Print editions
helius.getSignaturesForAsset({ id })                        // Transaction history for asset
```

### RPC V2 Methods

```typescript
helius.getTransactionsForAddress([address, config])         // Transaction history (paginationToken)
helius.getProgramAccountsV2([programId, config])            // Program accounts (paginationKey)
helius.getTokenAccountsByOwnerV2([owner, filter?, config?]) // Token accounts — accounts in `value`, paginationKey next to it
helius.getHistoricalAccountInfo([address, query?, config?]) // Account at a past slot/transaction (beta)
helius.getHistoricalTokenAccountsByOwner([owner, query?, config?]) // Token accounts at a past slot (beta, paginationKey)
helius.getPriorityFeeEstimate({ accountKeys, options })     // Fee estimates
```

### Transactions

```typescript
helius.tx.sendSmartTransaction({ instructions, signers })   // Auto-optimized send
helius.tx.createSmartTransaction({ instructions, signers }) // Build without sending
helius.tx.sendTransactionWithSender({ instructions, signers }) // Helius Sender (low latency; mainnet, needs apiKey or senderUrl)
```

### Parsed Events (replaces Enhanced Transactions)

```typescript
helius.parsedEvents.parseTransactions({ transactions })     // Parse by signatures (mainnet only)
helius.parsedEvents.getTransactionHistory({ address })      // Parse address history (mainnet only)
helius.parsedEvents.scan({ address, match })                // Search history by program/mint (mainnet only); entries count only when they involve `address` unless `scope: "transaction"`
helius.parsedEvents.scan(params, { signal })                // Every method takes per-call { signal }; createHelius({ parsedEventsTimeoutMs, parsedEventsUrl }) sets a time limit and host
helius.enhanced.getTransactions({ transactions })           // Deprecated: use parsedEvents.parseTransactions
helius.enhanced.getTransactionsByAddress({ address })       // Deprecated: use parsedEvents.getTransactionHistory (or parsedEvents.scan to search a program or filter by instruction/mint)
```

### Webhooks

```typescript
helius.webhooks.create({ webhookURL, transactionTypes, accountAddresses })
helius.webhooks.get(webhookID)
helius.webhooks.getAll()
helius.webhooks.update(webhookID, params)
helius.webhooks.delete(webhookID)
```

### WebSockets

```typescript
helius.ws.logsNotifications(filter, config)                 // Transaction logs
helius.ws.accountNotifications(address, config)             // Account changes
helius.ws.signatureNotifications(signature, config)         // Tx confirmation
helius.ws.slotNotifications()                               // Slot updates
helius.ws.programNotifications(programId, config)           // Program account changes
helius.ws.close()                                           // Clean up connections

// Enhanced WebSockets (Business+ plan)
helius.ws.transactionSubscribe(filter, config)               // Real-time transaction streaming
helius.ws.transactionUnsubscribe(subscriptionId)             // Unsubscribe from transactions
helius.ws.accountSubscribe(account, config)                  // Real-time account changes
helius.ws.accountUnsubscribe(subscriptionId)                 // Unsubscribe from account changes

// Parsed Streams (all plans): makeParsedStreamsClient(apiKey) from "helius-sdk/websockets/parsedStreams"
streams.parsedTransactionSubscribe(filter, { details })      // Decoded txs by program/instruction/account/role
streams.parsedTransactionUnsubscribe(subscriptionId)         // Unsubscribe (leaving for-await also does)
streams.describeProgram(programAddress)                      // Exact instruction and role names for filters
streams.close()                                              // Close and end every subscription
```

### Staking

```typescript
helius.stake.createStakeTransaction(owner, amountSol)                           // Stake SOL
helius.stake.createUnstakeTransaction(ownerSigner, stakeAccount)                 // Unstake
helius.stake.createWithdrawTransaction(withdrawAuth, stakeAcct, dest, lamports)  // Withdraw
helius.stake.getHeliusStakeAccounts(wallet)                  // List stake accounts
```

### Wallet API

```typescript
helius.wallet.getBalances({ wallet })                       // Token balances
helius.wallet.getBalanceAt({ wallet, mint, slot })          // Historical balance (time/datetime/slot)
helius.wallet.getHistory({ wallet })                        // Transaction history
helius.wallet.getTransfers({ wallet })                      // Transfer history
helius.wallet.getIdentity({ wallet })                       // Known identity lookup
helius.wallet.getBatchIdentity({ addresses })               // Batch identity (max 100)
helius.wallet.getFundedBy({ wallet })                       // Funding source
```

### ZK Compression

```typescript
helius.zk.getCompressedAccount({ address })                 // Single compressed account
helius.zk.getCompressedAccountsByOwner({ owner })           // By owner
helius.zk.getCompressedTokenAccountsByOwner({ owner })      // Compressed tokens
helius.zk.getCompressedAccountProof({ hash })               // Merkle proof
helius.zk.getCompressedBalance({ address })                 // Balance
helius.zk.getValidityProof({ hashes })                      // Validity proof
```

### Auth

The auth namespace is available on the main `HeliusClient` as `helius.auth.*`. It is used for programmatic agent signup flows. New accounts are created only through `signup` / `signupAndPay`, which require `email`, `firstName`, and `lastName`; the wallet is used to authenticate and pay. `createProject` and `payUSDC` are deprecated — the backend no longer creates projects for wallet-only sign-ins.

```typescript
const keypair = await helius.auth.generateKeypair();                             // Generate Ed25519 keypair

// Hosted checkout. Contact info is required when the wallet has no account yet.
const signupResult = await helius.auth.signup({
  secretKey: keypair.secretKey,
  plan: "agent",
  email: "you@example.com",
  firstName: "Jane",
  lastName: "Doe",
});
if (signupResult.kind === "payment_required") {
  // Open in a browser and pay with any wallet.
  console.log(signupResult.paymentLink.paymentUrl);
}

// Or the all-in-one shortcut (signs the auth message, creates a hosted
// checkout, auto-pays USDC + memo from the local keypair, polls activation):
const result = await helius.auth.signupAndPay({
  secretKey: keypair.secretKey,
  plan: "agent",
  email: "you@example.com",
  firstName: "Jane",
  lastName: "Doe",
});
// Discriminated by `result.kind`:
//   "completed"          — { jwt, walletAddress, projectId, apiKey | null, endpoints | null, txSignature, paymentIntentId }
//   "already_subscribed" — { jwt, walletAddress, projectId, apiKey | null, endpoints | null }
//   "upgrade_required"   — { jwt, walletAddress, currentPlan, ... }
//   "pending"            — poll timed out after payment; resume with the returned txSignature + paymentLink
//   "expired" / "failed" — payment never completed; inspect `paymentIntentId` (and `reason` for failed)

// Signup never creates an API key. On "completed" / "already_subscribed",
// `apiKey` and `endpoints` are null when the project has no key yet:
if (result.kind === "completed" || result.kind === "already_subscribed") {
  const apiKey =
    result.apiKey ??
    (await helius.auth.createApiKey(result.jwt, result.projectId, result.walletAddress)).keyId;
  const client = createHelius({ apiKey });
}
```

Recovering the API key for a wallet that already has an account (no contact info needed):

```typescript
const address = await helius.auth.getAddress(keypair);                           // Wallet address
const { message, signature } = await helius.auth.signAuthMessage(keypair.secretKey); // Sign auth message
const { token } = await helius.auth.walletSignup(message, signature, address);   // Get JWT
const [project] = await helius.auth.listProjects(token);                         // Existing project
const details = await helius.auth.getProject(token, project.id);                 // Includes apiKeys
const apiKey =
  details.apiKeys?.[0]?.keyId ??
  (await helius.auth.createApiKey(token, project.id, address)).keyId;            // Create one if none
```

## Documentation

- Full API Reference: https://docs.helius.dev
- LLM-Optimized Docs: https://www.helius.dev/docs/llms.txt
- Changelog: https://github.com/helius-labs/helius-sdk/blob/main/CHANGELOG.md
- @solana/kit Docs: https://www.solanakit.com
- Examples: https://github.com/helius-labs/helius-sdk/tree/main/examples
- Migration Guide (1.x to 2.x): https://github.com/helius-labs/helius-sdk/blob/main/MIGRATION.md

---

## Contributing

For AI agents contributing to this repository, see [CLAUDE.md](CLAUDE.md) for full details. Quick reference:

```bash
pnpm install          # Install dependencies
pnpm build            # Build ESM & CJS
pnpm test             # Run tests (65%+ coverage required)
pnpm format           # Format with Prettier
pnpm lint             # Lint with ESLint
pnpm check-bundle     # Verify tree-shakability & bundle sizes
pnpm check-consumer-types # Typecheck consumer fixtures and check exports (attw) against the build
```

Before submitting a PR: `pnpm format && pnpm lint && pnpm test && pnpm check-bundle && pnpm check-consumer-types`

Key architecture decisions, code style conventions, lazy loading patterns, and PR process are documented in [CLAUDE.md](CLAUDE.md) and [CONTRIBUTING.md](CONTRIBUTING.md).
