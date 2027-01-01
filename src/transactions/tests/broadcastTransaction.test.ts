import { broadcastTransactionFactory } from "../broadcastTransaction.js";
import type { Rpc, SolanaRpcApi } from "@solana/kit";
import type { Signature } from "@solana/kit";

// I think I might like this style better than what we were doing for the other tests
const buildMockRpc = (cfg: {
  heights: number[];
  statuses: (null | { confirmationStatus: string; err: any })[];
  lastValidBlockHeight?: number;
}): Rpc<SolanaRpcApi> => {
  let h = 0;
  let s = 0;

  return {
    sendTransaction: jest.fn(() => ({
      send: () =>
        Promise.resolve(
          "3U9JYc3QkWeSFX36zWYD4bMFheh1J2g1AEB7B1ohRvHC" as Signature
        ),
    })),

    getLatestBlockhash: jest.fn(() => ({
      send: () =>
        Promise.resolve({
          value: {
            lastValidBlockHeight: BigInt(cfg.lastValidBlockHeight ?? 101),
          },
        }),
    })),

    getBlockHeight: jest.fn(() => ({
      send: () =>
        Promise.resolve(cfg.heights[Math.min(h++, cfg.heights.length - 1)]),
    })),

    getSignatureStatuses: jest.fn(() => ({
      send: () =>
        Promise.resolve({
          value: [cfg.statuses[Math.min(s++, cfg.statuses.length - 1)]],
        }),
    })),
  } as unknown as Rpc<SolanaRpcApi>;
};

// Any base64 text is good
const TX64 = "AAAA";

describe("broadcastTransaction Tests", () => {
  it("Resolves when the signature is confirmed", async () => {
    const rpc = buildMockRpc({
      heights: [100, 100],
      statuses: [null, { confirmationStatus: "confirmed", err: null }],
    });

    const broadcast = broadcastTransactionFactory(rpc);
    const sig = await broadcast(TX64, { pollIntervalMs: 1 });

    expect(sig).toMatch(/[1-9A-HJ-NP-Za-km-z]{32,88}/);
    expect(rpc.sendTransaction).toHaveBeenCalled();
  });

  it("Throws when the status contains an on-chain error", async () => {
    const rpc = buildMockRpc({
      heights: [100],
      statuses: [
        {
          confirmationStatus: "confirmed",
          err: { InstructionError: [0n, { Custom: 6001n }] },
        },
      ],
    });

    const broadcast = broadcastTransactionFactory(rpc);
    // Also pins bigint-safe serialization of the kit-upcast err payload
    await expect(broadcast(TX64)).rejects.toThrow(
      /failed on-chain: .*"Custom":"6001"/
    );
  });

  it("Throws when the block height exceeds lastValidBlockHeight", async () => {
    const rpc = buildMockRpc({
      heights: [102],
      statuses: [null, null],
    });

    const broadcast = broadcastTransactionFactory(rpc);
    await expect(
      broadcast(TX64, { pollIntervalMs: 1, pollTimeoutMs: 50 })
    ).rejects.toThrow(/failed to land on-chain/i);
    expect(rpc.getSignatureStatuses).toHaveBeenCalledTimes(2);
  });

  it("Keeps polling when a height read lags behind the blockhash", async () => {
    // The blockhash came at height 1,000 and the first height read is 2 behind.
    // At 1,149 the tx is still valid
    const rpc = buildMockRpc({
      lastValidBlockHeight: 1150,
      heights: [998, 1149],
      statuses: [null, null, { confirmationStatus: "confirmed", err: null }],
    });

    const broadcast = broadcastTransactionFactory(rpc);
    await expect(broadcast(TX64, { pollIntervalMs: 1 })).resolves.toBe(
      "3U9JYc3QkWeSFX36zWYD4bMFheh1J2g1AEB7B1ohRvHC"
    );
  });

  it("Expires early with a lastValidBlockHeightOffset below 150", async () => {
    const rpc = buildMockRpc({
      lastValidBlockHeight: 1150,
      heights: [1000, 1051],
      statuses: [null],
    });

    const broadcast = broadcastTransactionFactory(rpc);
    await expect(
      broadcast(TX64, { pollIntervalMs: 1, lastValidBlockHeightOffset: 50 })
    ).rejects.toThrow(/exceeded lastValidBlockHeight/);
  });

  it("Resolves when the tx confirms on the re-check after expiry is first observed", async () => {
    // The tx lands at or before the expiry height while the tip moves past it,
    // so only a status read after the height read can see it
    const rpc = buildMockRpc({
      heights: [102],
      statuses: [null, { confirmationStatus: "confirmed", err: null }],
    });

    const broadcast = broadcastTransactionFactory(rpc);
    await expect(
      broadcast(TX64, { pollIntervalMs: 1, pollTimeoutMs: 50 })
    ).resolves.toBe("3U9JYc3QkWeSFX36zWYD4bMFheh1J2g1AEB7B1ohRvHC");
  });

  it("Throws failed on-chain when the re-check after expiry finds an error", async () => {
    const rpc = buildMockRpc({
      heights: [102],
      statuses: [
        null,
        {
          confirmationStatus: "confirmed",
          err: { InstructionError: [0n, { Custom: 6001n }] },
        },
      ],
    });

    const broadcast = broadcastTransactionFactory(rpc);
    await expect(
      broadcast(TX64, { pollIntervalMs: 1, pollTimeoutMs: 50 })
    ).rejects.toThrow(/failed on-chain/i);
  });

  it("Prefers the conclusive result over a timeout during the post-expiry re-check", async () => {
    const rpc = buildMockRpc({
      heights: [102],
      statuses: [null, { confirmationStatus: "confirmed", err: null }],
    });

    const nowSpy = jest
      .spyOn(Date, "now")
      .mockReturnValueOnce(0) // started
      .mockReturnValueOnce(0) // first iteration's timeout check
      .mockReturnValue(10_000); // deadline long past for any later read

    try {
      const broadcast = broadcastTransactionFactory(rpc);
      await expect(
        broadcast(TX64, { pollIntervalMs: 1, pollTimeoutMs: 50 })
      ).resolves.toBe("3U9JYc3QkWeSFX36zWYD4bMFheh1J2g1AEB7B1ohRvHC");
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("Resolves when the tx confirms during the wait that runs past the timeout", async () => {
    // The deadline passes while waiting between reads; a tx that confirmed
    // during that wait must be read before the timeout error is thrown
    const rpc = buildMockRpc({
      heights: [100],
      statuses: [null, { confirmationStatus: "confirmed", err: null }],
    });

    const nowSpy = jest
      .spyOn(Date, "now")
      .mockReturnValueOnce(0) // started
      .mockReturnValueOnce(0) // first iteration's timeout check
      .mockReturnValue(10_000); // deadline long past after the first wait

    try {
      const broadcast = broadcastTransactionFactory(rpc);
      await expect(
        broadcast(TX64, { pollIntervalMs: 1, pollTimeoutMs: 50 })
      ).resolves.toBe("3U9JYc3QkWeSFX36zWYD4bMFheh1J2g1AEB7B1ohRvHC");
    } finally {
      nowSpy.mockRestore();
    }

    expect(rpc.getSignatureStatuses).toHaveBeenCalledTimes(2);
  });

  it("Reports expiry rather than a timeout when both have passed", async () => {
    // Past the deadline with the blockhash expired, the caller gets the
    // definite expiry error (safe to resend), not the ambiguous timeout
    const rpc = buildMockRpc({
      heights: [102],
      statuses: [null, null],
    });

    const nowSpy = jest
      .spyOn(Date, "now")
      .mockReturnValueOnce(0) // started
      .mockReturnValue(10_000); // deadline long past for every check

    try {
      const broadcast = broadcastTransactionFactory(rpc);
      await expect(
        broadcast(TX64, { pollIntervalMs: 1, pollTimeoutMs: 50 })
      ).rejects.toThrow(/exceeded lastValidBlockHeight/);
    } finally {
      nowSpy.mockRestore();
    }

    expect(rpc.getSignatureStatuses).toHaveBeenCalledTimes(2);
  });

  it("Stops the last wait at the deadline instead of a full interval", async () => {
    // A full 60s interval would outlast Jest's test timeout
    const rpc = buildMockRpc({ heights: [100], statuses: [null] });

    const broadcast = broadcastTransactionFactory(rpc);
    await expect(
      broadcast(TX64, { pollIntervalMs: 60_000, pollTimeoutMs: 30 })
    ).rejects.toThrow(/timed-out/);

    // The final read runs at the deadline before the timeout is reported
    expect(rpc.getSignatureStatuses).toHaveBeenCalledTimes(2);
  });

  it("Ends at the deadline when the last wait's timer fires early", async () => {
    // Node timers can fire ~1 ms early by Date.now(); that must not add a wait and a read
    const rpc = buildMockRpc({ heights: [100], statuses: [null] });

    const nowSpy = jest
      .spyOn(Date, "now")
      .mockReturnValueOnce(0) // started
      .mockReturnValueOnce(0) // first check: wait the full 30 ms to the deadline
      .mockReturnValueOnce(29) // woke 1 ms early
      .mockReturnValue(31);

    try {
      const broadcast = broadcastTransactionFactory(rpc);
      await expect(
        broadcast(TX64, { pollIntervalMs: 60_000, pollTimeoutMs: 30 })
      ).rejects.toThrow(/timed-out/);
    } finally {
      nowSpy.mockRestore();
    }

    expect(rpc.getSignatureStatuses).toHaveBeenCalledTimes(2);
  });

  it("Throws on wall-clock timeout", async () => {
    const rpc = buildMockRpc({
      heights: [100, 100, 100, 100],
      statuses: [null, null, null, null],
    });

    const broadcast = broadcastTransactionFactory(rpc);
    await expect(
      broadcast(TX64, { pollIntervalMs: 5, pollTimeoutMs: 20 })
    ).rejects.toThrow(/timed-out/i);
  });

  it("Rejects a negative lastValidBlockHeightOffset", async () => {
    const rpc = buildMockRpc({
      heights: [100],
      statuses: [null],
    });

    const broadcast = broadcastTransactionFactory(rpc);
    await expect(
      broadcast(TX64, { lastValidBlockHeightOffset: -1 })
    ).rejects.toThrow(/must be a positive number/i);
  });
});
