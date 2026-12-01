import { makeTxHelpersLazy } from "../../transactions/index.js";
import { createHelius } from "../index.js";

jest.mock("../../transactions/index.js", () => ({
  ...jest.requireActual("../../transactions/index.js"),
  makeTxHelpersLazy: jest.fn(() => ({ sendTransactionWithSender: jest.fn() })),
}));

const txHelpers = makeTxHelpersLazy as jest.MockedFunction<
  typeof makeTxHelpersLazy
>;

/** The `senderAccess` createHelius resolved for the `tx` namespace. */
const senderAccessFor = async (options: Parameters<typeof createHelius>[0]) => {
  const helius = createHelius(options);
  await helius.tx.sendTransactionWithSender(
    {} as Parameters<typeof helius.tx.sendTransactionWithSender>[0]
  );
  // (rpc, getPriorityFeeEstimate, rpcSubscriptions, mevProtect, senderAccess)
  return txHelpers.mock.calls[0][4];
};

describe("createHelius Sender access", () => {
  beforeEach(() => jest.clearAllMocks());

  it("passes the client's key on mainnet", async () => {
    await expect(senderAccessFor({ apiKey: "k" })).resolves.toEqual({
      status: "available",
      apiKey: "k",
    });
  });

  it.each([
    ["network: devnet", { apiKey: "k", network: "devnet" as const }],
    [
      "a devnet baseUrl",
      { apiKey: "k", baseUrl: "https://devnet.helius-rpc.com" },
    ],
    [
      "network: devnet behind a custom baseUrl",
      {
        apiKey: "k",
        network: "devnet" as const,
        baseUrl: "https://rpc-proxy.example.com",
      },
    ],
  ])("makes Sender unavailable for %s", async (_label, options) => {
    await expect(senderAccessFor(options)).resolves.toEqual({
      status: "unavailable",
      reason: expect.stringMatching(/available only on mainnet/),
    });
  });

  it("keeps Sender available behind a custom mainnet baseUrl", async () => {
    await expect(
      senderAccessFor({ apiKey: "k", baseUrl: "https://rpc-proxy.example.com" })
    ).resolves.toEqual({ status: "available", apiKey: "k" });
  });

  it("sends through senderUrl without an API key", async () => {
    await expect(
      senderAccessFor({
        baseUrl: "https://rpc-proxy.example.com",
        senderUrl: "https://rpc-proxy.example.com/sender",
      })
    ).resolves.toEqual({
      status: "available",
      url: "https://rpc-proxy.example.com/sender",
    });
  });

  it("keeps senderUrl mainnet-only", async () => {
    await expect(
      senderAccessFor({
        network: "devnet",
        senderUrl: "https://rpc-proxy.example.com/sender",
      })
    ).resolves.toEqual({
      status: "unavailable",
      reason: expect.stringMatching(/available only on mainnet/),
    });
  });

  it("makes Sender unavailable without an API key", async () => {
    await expect(senderAccessFor({})).resolves.toEqual({
      status: "unavailable",
      reason: expect.stringMatching(/API key is required to use Sender/),
    });
  });
});
