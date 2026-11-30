const TIMEOUT_MS = 2_000;
const TTL_MS = 15_000;
const FAIL_TTL_MS = 3_000;

/**
 * Largest tip-floor value, in SOL, accepted from the feed. Anything outside
 * this range is treated as malformed, so a broken or compromised feed cannot
 * propose an absurd tip in the first place. Mirrors the Rust SDK
 * (`MAX_PLAUSIBLE_TIP_FLOOR_SOL` in `src/optimized_transaction.rs`).
 */
const MAX_PLAUSIBLE_TIP_FLOOR_SOL = 1.0;

let cached: { value: number | undefined; expires: number } | undefined;

const get = async (signal: AbortSignal): Promise<number | undefined> => {
  try {
    const res = await fetch(
      "https://bundles.jito.wtf/api/v1/bundles/tip_floor",
      { cache: "no-store", signal }
    );

    const json = await res.json();
    const val = json?.[0]?.landed_tips_75th_percentile;

    // `typeof val === "number"` alone also accepts NaN, Infinity, negatives,
    // and absurd values; any of those must fall back to the tier minimum
    // instead of reaching `BigInt(...)` (which throws on Infinity) or being
    // paid as the tip.
    return Number.isFinite(val) &&
      val >= 0 &&
      val <= MAX_PLAUSIBLE_TIP_FLOOR_SOL
      ? val
      : undefined;
  } catch {
    return undefined;
  }
};

/**
 * Jito's 75th-percentile landed tip (in SOL), or `undefined` on failure or
 * after 2s. Cached 15s (3s after a failure).
 */
export const fetchTipFloor75th = async (): Promise<number | undefined> => {
  if (cached && Date.now() < cached.expires) return cached.value;

  // Own timer, so a fetch that ignores `signal` can't hang the send
  const ctrl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const value = await Promise.race([
    get(ctrl.signal),
    new Promise<undefined>((resolve) => {
      timer = setTimeout(() => {
        ctrl.abort();
        resolve(undefined);
      }, TIMEOUT_MS);
    }),
  ]);
  clearTimeout(timer);

  // A late failure doesn't replace a fresher floor
  if (value === undefined && cached && Date.now() < cached.expires)
    return cached.value;

  cached = {
    value,
    expires: Date.now() + (value === undefined ? FAIL_TTL_MS : TTL_MS),
  };
  return value;
};
