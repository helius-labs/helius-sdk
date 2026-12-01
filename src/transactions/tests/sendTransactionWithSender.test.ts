import { determineTipSol } from "../determineTip.js";
import { makeSendTransactionWithSender } from "../sendTransactionWithSender.js";
import {
  MIN_TIP_LAMPORTS_MAX,
  MIN_TIP_LAMPORTS_SWQOS,
  resolveSenderAccess,
} from "../types.js";

const KEY = "test-key";
const senderAccess = resolveSenderAccess(KEY, "mainnet");

const mockCreateSmartTxWithTip = jest.fn();
const mockSendViaSender = jest.fn();
const mockPoll = jest.fn();

jest.mock("../sendViaSender.js", () => ({
  sendViaSender: (...args: any[]) => mockSendViaSender(...args),
}));
jest.mock("../pollTransactionConfirmation.js", () => ({
  makePollTransactionConfirmation: () => () => mockPoll(),
}));
jest.mock("@solana/kit", () => {
  const actual = jest.requireActual("@solana/kit");
  return {
    ...actual,
    getBase64EncodedWireTransaction: () => "TX64",
  };
});
jest.mock("../determineTip.js", () => ({
  determineTipSol: jest.fn().mockResolvedValue(1n), // Way below any floor
}));

describe("makeSendTransactionWithSender Tests", () => {
  const dummyRpc: any = {};
  const signed = {};
  const lifetime = { lastValidBlockHeight: 999n } as any;

  beforeEach(() => {
    jest.resetAllMocks();
    (
      determineTipSol as jest.MockedFunction<typeof determineTipSol>
    ).mockResolvedValue(1n);
    mockCreateSmartTxWithTip.mockResolvedValue({ signed, lifetime });
    mockSendViaSender.mockResolvedValue("sig-123");
  });

  it("Applies the Sender Max tip floor", async () => {
    const { send } = makeSendTransactionWithSender({
      raw: dummyRpc,
      createSmartTransactionWithTip: mockCreateSmartTxWithTip,
      senderAccess,
    });

    await send({
      swqosOnly: false,
      signers: [],
      instructions: [],
      version: 0,
    } as any);

    expect(mockCreateSmartTxWithTip).toHaveBeenCalledWith(
      expect.objectContaining({ tipAmount: Number(MIN_TIP_LAMPORTS_MAX) })
    );
    expect(mockSendViaSender).toHaveBeenCalledWith("TX64", {
      apiKey: KEY,
      swqosOnly: false,
      skipPreflight: true,
      mevProtect: false,
    });
    expect(mockPoll).toHaveBeenCalled();
  });

  it("Applies SWQoS tip floor", async () => {
    const { send } = makeSendTransactionWithSender({
      raw: dummyRpc,
      createSmartTransactionWithTip: mockCreateSmartTxWithTip,
      senderAccess,
    });

    await send({
      swqosOnly: true,
      signers: [],
      instructions: [],
      version: 0,
    } as any);

    expect(mockCreateSmartTxWithTip).toHaveBeenCalledWith(
      expect.objectContaining({ tipAmount: Number(MIN_TIP_LAMPORTS_SWQOS) })
    );
    expect(mockSendViaSender).toHaveBeenCalledWith("TX64", {
      apiKey: KEY,
      swqosOnly: true,
      skipPreflight: true,
      mevProtect: false,
    });
  });

  it("Uses the default tip ceiling when maxTipLamports is omitted", async () => {
    const { send } = makeSendTransactionWithSender({
      raw: dummyRpc,
      createSmartTransactionWithTip: mockCreateSmartTxWithTip,
      senderAccess,
    });

    await send({
      signers: [],
      instructions: [],
      version: 0,
    } as any);

    expect(determineTipSol).toHaveBeenCalledWith(false, undefined);
  });

  it("Passes maxTipLamports to determineTipSol as a bigint", async () => {
    const { send } = makeSendTransactionWithSender({
      raw: dummyRpc,
      createSmartTransactionWithTip: mockCreateSmartTxWithTip,
      senderAccess,
    });

    await send({
      swqosOnly: true,
      maxTipLamports: 100_000,
      signers: [],
      instructions: [],
      version: 0,
    } as any);

    expect(determineTipSol).toHaveBeenCalledWith(true, 100_000n);
  });

  it("Ignores maxTipLamports when tipAmount is set", async () => {
    const { send } = makeSendTransactionWithSender({
      raw: dummyRpc,
      createSmartTransactionWithTip: mockCreateSmartTxWithTip,
      senderAccess,
    });

    await send({
      tipAmount: 50_000_000,
      maxTipLamports: 2_000_000,
      signers: [],
      instructions: [],
      version: 0,
    } as any);

    expect(determineTipSol).not.toHaveBeenCalled();
    expect(mockCreateSmartTxWithTip).toHaveBeenCalledWith(
      expect.objectContaining({ tipAmount: 50_000_000 })
    );
  });

  it("Passes through skipPreflight = false", async () => {
    const { send } = makeSendTransactionWithSender({
      raw: dummyRpc,
      createSmartTransactionWithTip: mockCreateSmartTxWithTip,
      senderAccess,
    });

    await send({
      swqosOnly: false,
      skipPreflight: false,
      signers: [],
      instructions: [],
      version: 0,
    } as any);

    expect(mockSendViaSender).toHaveBeenCalledWith("TX64", {
      apiKey: KEY,
      swqosOnly: false,
      skipPreflight: false,
      mevProtect: false,
    });
  });

  it("Sends to senderUrl, without a key when the client has none", async () => {
    const { send } = makeSendTransactionWithSender({
      raw: dummyRpc,
      createSmartTransactionWithTip: mockCreateSmartTxWithTip,
      senderAccess: resolveSenderAccess(
        undefined,
        "mainnet",
        "mainnet",
        "https://proxy.example.com/sender"
      ),
    });

    await send({ signers: [], instructions: [], version: 0 });

    expect(mockSendViaSender).toHaveBeenCalledWith("TX64", {
      apiKey: undefined,
      url: "https://proxy.example.com/sender",
      swqosOnly: false,
      skipPreflight: true,
      mevProtect: false,
    });
  });

  it.each([
    ["client default off, no override", undefined, undefined, false],
    ["client default on", true, undefined, true],
    ["per-call override off", true, false, false],
    ["per-call override on", false, true, true],
  ])(
    "Passes mevProtect to Sender (%s)",
    async (_label, clientDefault, perCall, expected) => {
      const { send } = makeSendTransactionWithSender({
        raw: dummyRpc,
        createSmartTransactionWithTip: mockCreateSmartTxWithTip,
        mevProtect: clientDefault,
        senderAccess,
      });

      await send({
        mevProtect: perCall,
        signers: [],
        instructions: [],
        version: 0,
      });

      expect(mockSendViaSender).toHaveBeenCalledWith("TX64", {
        apiKey: KEY,
        swqosOnly: false,
        skipPreflight: true,
        mevProtect: expected,
      });
    }
  );

  it.each([
    ["no API key", undefined, "mainnet", /API key is required to use Sender/],
    ["an empty API key", "", "mainnet", /API key is required to use Sender/],
    ["a devnet client", KEY, "devnet", /available only on mainnet/],
  ] as const)(
    "Throws before building anything for %s",
    async (_label, apiKey, network, message) => {
      const { send } = makeSendTransactionWithSender({
        raw: dummyRpc,
        createSmartTransactionWithTip: mockCreateSmartTxWithTip,
        senderAccess: resolveSenderAccess(apiKey, network),
      });

      await expect(
        send({ signers: [], instructions: [], version: 0 } as any)
      ).rejects.toThrow(message);
      expect(determineTipSol).not.toHaveBeenCalled();
      expect(mockCreateSmartTxWithTip).not.toHaveBeenCalled();
      expect(mockSendViaSender).not.toHaveBeenCalled();
    }
  );
});
