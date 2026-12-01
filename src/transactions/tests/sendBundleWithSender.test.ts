import { makeSendBundleWithSender } from "../sendBundleWithSender.js";
import { makeTxHelpersLazy } from "../client.js";
import {
  resolveSenderAccess,
  SENDER_ACCESS_NOT_PROVIDED_MESSAGE,
} from "../types.js";

const KEY = "test-key";
const senderAccess = resolveSenderAccess(KEY, "mainnet");

const mockPoll = jest.fn();

jest.mock("../pollTransactionConfirmation.js", () => ({
  makePollTransactionConfirmation:
    () =>
    (...args: any[]) =>
      mockPoll(...args),
}));

jest.mock("@solana/kit", () => {
  const actual = jest.requireActual("@solana/kit");
  return {
    ...actual,
    getBase64EncodedWireTransaction: (tx: any) => `B64:${tx.id}`,
    getSignatureFromTransaction: (tx: any) => `SIG:${tx.id}`,
  };
});

const g = global as any;

const fakeTx = (id: string, lastValidBlockHeight?: bigint): any => ({
  id,
  messageBytes: new Uint8Array(),
  signatures: {},
  ...(lastValidBlockHeight !== undefined
    ? { lifetimeConstraint: { blockhash: "bh", lastValidBlockHeight } }
    : {}),
});

describe("makeSendBundleWithSender", () => {
  const dummyRpc: any = {};

  beforeEach(() => {
    jest.resetAllMocks();
    mockPoll.mockResolvedValue(undefined);
  });

  it("POSTs sendBundle with base64-encoded txs and tracks each signature", async () => {
    let captured: any;
    g.fetch = jest.fn().mockImplementation((_url: string, init: any) => {
      captured = JSON.parse(init.body);
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve({ result: "bundleId" }),
      });
    });

    const { sendBundle } = makeSendBundleWithSender({
      raw: dummyRpc,
      senderAccess,
    });
    const txs = [fakeTx("a", 100n), fakeTx("b", 90n)];

    const sigs = await sendBundle(txs);

    // Correct JSON-RPC shape: [[base64Tx, ...], { encoding: "base64" }]
    expect(captured.method).toBe("sendBundle");
    expect(captured.params).toEqual([
      ["B64:a", "B64:b"],
      { encoding: "base64" },
    ]);
    // Endpoint is the gateway's /fast with the key (Sender Max — no swqos_only).
    expect((g.fetch as jest.Mock).mock.calls[0][0]).toBe(
      `https://mainnet.helius-rpc.com/fast?api-key=${KEY}`
    );

    // Returns signatures and polls each by signature with the min lastValidBlockHeight.
    expect(sigs).toEqual(["SIG:a", "SIG:b"]);
    expect(mockPoll).toHaveBeenCalledTimes(2);
    expect(mockPoll).toHaveBeenNthCalledWith(
      1,
      "SIG:a",
      expect.objectContaining({ lastValidBlockHeight: 90n })
    );
    expect(mockPoll).toHaveBeenNthCalledWith(
      2,
      "SIG:b",
      expect.objectContaining({ lastValidBlockHeight: 90n })
    );
  });

  it.each([
    [undefined, undefined, false],
    [true, undefined, true],
    [true, false, false],
    [undefined, true, true],
  ])(
    "adds mev-protect per the client default (%s) and per-call option (%s)",
    async (clientDefault, perCall, expected) => {
      g.fetch = jest.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ result: "bundleId" }),
      });

      const { sendBundle } = makeSendBundleWithSender({
        raw: dummyRpc,
        mevProtect: clientDefault,
        senderAccess,
      });
      await sendBundle([fakeTx("a", 100n)], { mevProtect: perCall });

      expect((g.fetch as jest.Mock).mock.calls[0][0]).toBe(
        expected
          ? `https://mainnet.helius-rpc.com/fast?mev-protect=true&api-key=${KEY}`
          : `https://mainnet.helius-rpc.com/fast?api-key=${KEY}`
      );
    }
  );

  it("threads the client-level mevProtect through makeTxHelpersLazy", async () => {
    g.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ result: "bundleId" }),
    });

    const tx = makeTxHelpersLazy(
      dummyRpc,
      jest.fn(),
      undefined,
      true,
      senderAccess
    );
    await tx.sendBundleWithSender([fakeTx("a", 100n)]);

    expect((g.fetch as jest.Mock).mock.calls[0][0]).toBe(
      `https://mainnet.helius-rpc.com/fast?mev-protect=true&api-key=${KEY}`
    );
  });

  it("sends to senderUrl without a key when the client has none", async () => {
    g.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ result: "bundleId" }),
    });
    const { sendBundle } = makeSendBundleWithSender({
      raw: dummyRpc,
      senderAccess: resolveSenderAccess(
        undefined,
        "mainnet",
        "mainnet",
        "https://proxy.example.com/sender"
      ),
    });

    await sendBundle([fakeTx("a", 100n)]);

    expect((g.fetch as jest.Mock).mock.calls[0][0]).toBe(
      "https://proxy.example.com/sender"
    );
  });

  it("rejects without sending when makeTxHelpersLazy gets no senderAccess", async () => {
    g.fetch = jest.fn();
    // A 4.x-style call: (rpc, getPriorityFeeEstimate, rpcSubscriptions, mevProtect).
    const tx = makeTxHelpersLazy(dummyRpc, jest.fn(), undefined, true);

    await expect(tx.sendBundleWithSender([fakeTx("a", 100n)])).rejects.toThrow(
      SENDER_ACCESS_NOT_PROVIDED_MESSAGE
    );
    expect(g.fetch).not.toHaveBeenCalled();
  });

  it.each([
    ["no API key", undefined, "mainnet", /API key is required to use Sender/],
    ["a devnet client", KEY, "devnet", /available only on mainnet/],
  ] as const)(
    "rejects without sending for %s",
    async (_label, apiKey, network, message) => {
      g.fetch = jest.fn();
      const { sendBundle } = makeSendBundleWithSender({
        raw: dummyRpc,
        senderAccess: resolveSenderAccess(apiKey, network),
      });

      await expect(sendBundle([fakeTx("a", 100n)])).rejects.toThrow(message);
      expect(g.fetch).not.toHaveBeenCalled();
    }
  );

  it("rejects an empty bundle", async () => {
    const { sendBundle } = makeSendBundleWithSender({
      raw: dummyRpc,
      senderAccess,
    });
    await expect(sendBundle([])).rejects.toThrow(/at least one transaction/i);
  });

  it("rejects more than 5 transactions", async () => {
    const { sendBundle } = makeSendBundleWithSender({
      raw: dummyRpc,
      senderAccess,
    });
    const txs = [1, 2, 3, 4, 5, 6].map((n) => fakeTx(String(n)));
    await expect(sendBundle(txs)).rejects.toThrow(/at most 5/i);
  });

  it("throws on an HTTP error", async () => {
    g.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 500,
      text: () => Promise.resolve("Internal error"),
    });
    const { sendBundle } = makeSendBundleWithSender({
      raw: dummyRpc,
      senderAccess,
    });
    await expect(sendBundle([fakeTx("a")])).rejects.toThrow(/Internal error/);
  });

  it("throws on a JSON-RPC error in the response body", async () => {
    g.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ error: { message: "bad bundle" } }),
    });
    const { sendBundle } = makeSendBundleWithSender({
      raw: dummyRpc,
      senderAccess,
    });
    await expect(sendBundle([fakeTx("a")])).rejects.toThrow(/bad bundle/);
  });
});
