import { fetchTipFloor75th } from "./fetchTipFloor.js";
import { solToLamports } from "./lamports.js";
import {
  DEFAULT_MAX_TIP_LAMPORTS,
  MIN_TIP_LAMPORTS_MAX,
  MIN_TIP_LAMPORTS_SWQOS,
} from "./types.js";

/**
 * Returns a lamport tip value, clamped to `[tier minimum, maxTipLamports]`:
 *  • current 75-percentile landed-tip floor, **or**
 *  • the Sender minimum for the chosen tier (whichever is higher),
 *  • never more than the ceiling.
 *
 * Tier minimums: Sender Max (`swqosOnly: false`) = 0.001 SOL; SWQOS-only
 * (`swqosOnly: true`) = 0.000005 SOL.
 *
 * The ceiling defaults to `DEFAULT_MAX_TIP_LAMPORTS` (0.01 SOL, 10x the
 * Sender Max minimum): the tip is read from a third-party feed and paid as a
 * real transfer, so it needs an upper bound as well as a lower one. Mirrors
 * the Rust SDK (`determine_tip_lamports_with_cap` in
 * `src/optimized_transaction.rs`).
 *
 * @throws if `maxTipLamports` is below the tier minimum — no tip satisfies
 * both bounds, and paying above the caller's ceiling would defeat setting
 * one. Validated before the feed is contacted.
 */
export const determineTipSol = async (
  swqosOnly: boolean,
  maxTipLamports: bigint = DEFAULT_MAX_TIP_LAMPORTS
): Promise<bigint> => {
  const minLamports = swqosOnly ? MIN_TIP_LAMPORTS_SWQOS : MIN_TIP_LAMPORTS_MAX;

  if (maxTipLamports < minLamports) {
    throw new Error(
      `maxTipLamports (${maxTipLamports}) is below the minimum tip for this tier ` +
        `(${minLamports} lamports, ${swqosOnly ? "SWQOS-only" : "Sender Max"}); ` +
        `raise the ceiling or switch tiers`
    );
  }

  const floorSol = await fetchTipFloor75th();

  const floorLamports =
    floorSol != null ? solToLamports(floorSol) : minLamports;

  if (floorLamports < minLamports) return minLamports;
  if (floorLamports > maxTipLamports) return maxTipLamports;
  return floorLamports;
};
