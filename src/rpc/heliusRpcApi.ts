import type { Rpc, SolanaRpcApi } from "@solana/kit";
import { AutoSent } from "./wrapAutoSend.js";
import type { SolanaRpcMethod } from "./solanaRpcMethods.js";

// Concrete type: Matches createSolanaRpcApi(DEFAULT_RPC_CONFIG) → Rpc → AutoSent (unwrapped Promises).
// Limited to the methods the client serves, so a method a newer kit adds is
// absent from the type, as at runtime, rather than typed but undefined.
export type ResolvedHeliusRpcApi = AutoSent<
  Pick<Rpc<SolanaRpcApi>, SolanaRpcMethod>
>;
