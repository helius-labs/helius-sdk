import { determineTipSol } from "../determineTip.js";
import * as tipFloor from "../fetchTipFloor.js";
import * as lamportsUtil from "../lamports.js";
import {
  DEFAULT_MAX_TIP_LAMPORTS,
  MIN_TIP_LAMPORTS_MAX,
  MIN_TIP_LAMPORTS_SWQOS,
} from "../types.js";

jest.mock("../fetchTipFloor.js");
jest.mock("../lamports.js");

const fetchTipFloor75th = tipFloor.fetchTipFloor75th as jest.MockedFunction<
  typeof tipFloor.fetchTipFloor75th
>;
const solToLamports = lamportsUtil.solToLamports as jest.MockedFunction<
  typeof lamportsUtil.solToLamports
>;

describe("determineTipSol Tests", () => {
  beforeEach(jest.resetAllMocks);

  it("Uses fetched tip floor when higher than the Sender Max minimum", async () => {
    fetchTipFloor75th.mockResolvedValue(0.002); // 0.002 SOL
    solToLamports.mockReturnValue(2_000_000n);

    const res = await determineTipSol(false);

    expect(res).toBe(2_000_000n);
    expect(solToLamports).toHaveBeenCalledWith(0.002);
  });

  it("Floors to the Sender Max minimum (0.001 SOL) when the floor is lower", async () => {
    fetchTipFloor75th.mockResolvedValue(0.0001); // below 0.001 SOL
    solToLamports.mockReturnValue(100_000n);

    const res = await determineTipSol(false);

    expect(res).toBe(MIN_TIP_LAMPORTS_MAX); // 1_000_000n
  });

  it("Floors to the SWQOS-only minimum (0.000005 SOL)", async () => {
    fetchTipFloor75th.mockResolvedValue(0.000001); // below 0.000005 SOL
    solToLamports.mockReturnValue(1_000n);

    const res = await determineTipSol(true);

    expect(res).toBe(MIN_TIP_LAMPORTS_SWQOS); // 5_000n
  });

  it("Falls back to the Sender Max minimum when the floor fetch fails", async () => {
    fetchTipFloor75th.mockResolvedValue(undefined);

    const res = await determineTipSol(false);

    expect(res).toBe(MIN_TIP_LAMPORTS_MAX); // 1_000_000n
    expect(solToLamports).not.toHaveBeenCalled();
  });

  it("Caps to the default ceiling (0.01 SOL) when the floor is higher", async () => {
    fetchTipFloor75th.mockResolvedValue(0.5); // 0.5 SOL
    solToLamports.mockReturnValue(500_000_000n);

    const res = await determineTipSol(false);

    expect(res).toBe(DEFAULT_MAX_TIP_LAMPORTS); // 10_000_000n
  });

  it("Caps to a caller-supplied ceiling", async () => {
    fetchTipFloor75th.mockResolvedValue(0.005); // 0.005 SOL
    solToLamports.mockReturnValue(5_000_000n);

    const res = await determineTipSol(false, 2_000_000n);

    expect(res).toBe(2_000_000n);
  });

  it("Caps to a caller-supplied ceiling on the SWQOS-only tier", async () => {
    fetchTipFloor75th.mockResolvedValue(0.001); // 0.001 SOL
    solToLamports.mockReturnValue(1_000_000n);

    const res = await determineTipSol(true, 100_000n);

    expect(res).toBe(100_000n);
  });

  it("Throws when the ceiling is below the tier minimum, before contacting the feed", async () => {
    await expect(determineTipSol(false, 500_000n)).rejects.toThrow(
      "maxTipLamports (500000) is below the minimum tip for this tier"
    );
    expect(fetchTipFloor75th).not.toHaveBeenCalled();
  });
});
