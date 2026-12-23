import type { SolanaRpcApi } from "@solana/kit";
import { isSolanaRpcMethod, SOLANA_RPC_METHODS } from "../solanaRpcMethods.js";

// Type-level check, enforced by `pnpm typecheck` (Jest doesn't type-check):
// fails when kit's API gains a method the list lacks. `satisfies` in the
// module covers the other direction.
type Missing = Exclude<keyof SolanaRpcApi, (typeof SOLANA_RPC_METHODS)[number]>;
const complete: [Missing] extends [never] ? true : Missing = true;

describe("SOLANA_RPC_METHODS", () => {
  it("lists every method once", () => {
    expect(complete).toBe(true);
    expect(new Set(SOLANA_RPC_METHODS).size).toBe(SOLANA_RPC_METHODS.length);
  });

  it("recognizes only kit's method names", () => {
    expect(isSolanaRpcMethod("getBalance")).toBe(true);
    expect(isSolanaRpcMethod("getAsset")).toBe(false);
    expect(isSolanaRpcMethod("toJSON")).toBe(false);
    expect(isSolanaRpcMethod(Symbol.iterator)).toBe(false);
  });
});
