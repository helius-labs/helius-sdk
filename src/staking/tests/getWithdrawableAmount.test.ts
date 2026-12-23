import { address } from "@solana/kit";

import { makeGetWithdrawableAmount } from "../getWithdrawableAmount.js";
import { STAKE_STATE_LEN, U64_MAX } from "../types.js";

const stakeAccount = address("4RiZvuXvR5dr6VtUCaQhyE355sWJ5kJy7N8PwegmnPHS");

const makeAccInfo = (
  lamports: bigint,
  deactivationEpoch: bigint,
  activationEpoch = 50n
) => ({
  lamports,
  data: {
    parsed: {
      info: {
        meta: { type: "stake" },
        stake: {
          delegation: {
            activationEpoch: activationEpoch.toString(),
            deactivationEpoch: deactivationEpoch.toString(),
          },
        },
      },
    },
  },
});

const rentExemptLamports = 2_000_000n; // 0.002 SOL

const mockRpcBase = () => {
  const rpc: any = {};
  rpc.getAccountInfo = jest.fn();
  rpc.getEpochInfo = jest
    .fn()
    .mockReturnValue({ send: () => ({ epoch: 100n }) });
  rpc.getMinimumBalanceForRentExemption = jest
    .fn()
    .mockReturnValue({ send: () => rentExemptLamports });
  return rpc;
};

describe("getWithdrawableAmount Tests", () => {
  beforeEach(() => jest.clearAllMocks());

  it("Returns 0 when stake is still active", async () => {
    const rpc = mockRpcBase();
    rpc.getAccountInfo.mockReturnValue({
      send: () => ({ value: makeAccInfo(5_000_000n, U64_MAX) }),
    });

    const fn = makeGetWithdrawableAmount({ rpc });
    const amt = await fn(stakeAccount);

    expect(amt).toBe(0);
    expect(rpc.getMinimumBalanceForRentExemption).not.toHaveBeenCalled();
  });

  it("Returns 0 when bootstrap stake is still active", async () => {
    const rpc = mockRpcBase();
    rpc.getAccountInfo.mockReturnValue({
      send: () => ({ value: makeAccInfo(5_000_000n, U64_MAX, U64_MAX) }),
    });

    const fn = makeGetWithdrawableAmount({ rpc });
    const amt = await fn(stakeAccount);

    expect(amt).toBe(0);
  });

  it("Returns lamports minus rent when inactive", async () => {
    const rpc = mockRpcBase();
    rpc.getAccountInfo.mockReturnValue({
      send: () => ({ value: makeAccInfo(5_000_000n, 80n) }), // Deactivated at epoch 80 < current 100
    });

    const fn = makeGetWithdrawableAmount({ rpc });
    const amt = await fn(stakeAccount);

    expect(rpc.getMinimumBalanceForRentExemption).toHaveBeenCalledWith(
      BigInt(STAKE_STATE_LEN)
    );
    expect(amt).toBe(Number(5_000_000n - rentExemptLamports));
  });

  it("Returns full balance when includeRentExempt = true", async () => {
    const rpc = mockRpcBase();
    rpc.getAccountInfo.mockReturnValue({
      send: () => ({ value: makeAccInfo(5_000_000n, 80n) }),
    });

    const fn = makeGetWithdrawableAmount({ rpc });
    const amt = await fn(stakeAccount, true);

    expect(amt).toBe(5_000_000);
  });

  it("Treats an initialized (undelegated) account as fully withdrawable", async () => {
    const rpc = mockRpcBase();
    rpc.getAccountInfo.mockReturnValue({
      send: () => ({
        value: {
          lamports: 5_000_000n,
          data: {
            parsed: {
              type: "initialized",
              info: {
                meta: {
                  rentExemptReserve: rentExemptLamports.toString(),
                  authorized: {
                    staker: stakeAccount,
                    withdrawer: stakeAccount,
                  },
                  lockup: {
                    unixTimestamp: 0,
                    epoch: 0,
                    custodian: stakeAccount,
                  },
                },
              },
            },
          },
        },
      }),
    });

    const fn = makeGetWithdrawableAmount({ rpc });
    const amt = await fn(stakeAccount);

    expect(amt).toBe(Number(5_000_000n - rentExemptLamports));
  });

  it("Returns 0 when deactivationEpoch equals currentEpoch (still deactivating)", async () => {
    const rpc = mockRpcBase();
    rpc.getAccountInfo.mockReturnValue({
      send: () => ({ value: makeAccInfo(5_000_000n, 100n) }), // deactivationEpoch === currentEpoch (100)
    });

    const fn = makeGetWithdrawableAmount({ rpc });
    const amt = await fn(stakeAccount);

    expect(amt).toBe(0);
    expect(rpc.getMinimumBalanceForRentExemption).not.toHaveBeenCalled();
  });

  it("Returns lamports minus rent when staked and unstaked in the current epoch", async () => {
    const rpc = mockRpcBase();
    rpc.getAccountInfo.mockReturnValue({
      send: () => ({ value: makeAccInfo(5_000_000n, 100n, 100n) }),
    });

    const fn = makeGetWithdrawableAmount({ rpc });
    const amt = await fn(stakeAccount);

    expect(amt).toBe(Number(5_000_000n - rentExemptLamports));
  });

  it("Returns lamports minus rent once currentEpoch exceeds deactivationEpoch by one", async () => {
    const rpc = mockRpcBase();
    rpc.getAccountInfo.mockReturnValue({
      send: () => ({ value: makeAccInfo(5_000_000n, 99n) }), // deactivationEpoch 99 < currentEpoch 100
    });

    const fn = makeGetWithdrawableAmount({ rpc });
    const amt = await fn(stakeAccount);

    expect(amt).toBe(Number(5_000_000n - rentExemptLamports));
  });
});
