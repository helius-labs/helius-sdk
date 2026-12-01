import { sendViaSender } from "../sendViaSender.js";
import { signature as toSignature } from "@solana/kit";

jest.mock("@solana/kit", () => {
  const actual = jest.requireActual("@solana/kit");
  return { ...actual, signature: jest.fn((s: string) => `SIG:${s}`) };
});

const g = global as any;
const mockSignature = toSignature as jest.MockedFunction<typeof toSignature>;
const tx64 = "dGVzdA==";
const KEY = "test-key";
const request = {
  apiKey: KEY,
  swqosOnly: false,
  skipPreflight: true,
  mevProtect: false,
};

describe("sendViaSender Tests", () => {
  afterEach(jest.resetAllMocks);

  it("Handles a bare-string JSON response", async () => {
    g.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve("abc123"),
    });

    const sig = await sendViaSender(tx64, request);
    expect(mockSignature).toHaveBeenCalledWith("abc123");
    expect(sig).toBe("SIG:abc123");
  });

  it("Handles JSON-RPC object response", async () => {
    g.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ result: "xyz789" }),
    });

    await sendViaSender(tx64, { ...request, swqosOnly: true });
    expect(mockSignature).toHaveBeenCalledWith("xyz789");
  });

  it("Throws nicely on an HTTP error", async () => {
    g.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 500,
      text: () => Promise.resolve("Internal error"),
      json: () => Promise.resolve({}),
    });

    await expect(sendViaSender(tx64, request)).rejects.toThrow(
      /Internal error/
    );
  });

  it.each([
    [false, false, `https://mainnet.helius-rpc.com/fast?api-key=${KEY}`],
    [
      true,
      false,
      `https://mainnet.helius-rpc.com/fast?swqos_only=true&api-key=${KEY}`,
    ],
    [
      false,
      true,
      `https://mainnet.helius-rpc.com/fast?mev-protect=true&api-key=${KEY}`,
    ],
    [
      true,
      true,
      `https://mainnet.helius-rpc.com/fast?swqos_only=true&mev-protect=true&api-key=${KEY}`,
    ],
  ])(
    "Builds the gateway Sender URL (swqosOnly=%s, mevProtect=%s)",
    async (swqosOnly, mevProtect, expected) => {
      g.fetch = jest.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({ result: "sig" }),
      });

      await sendViaSender(tx64, { ...request, swqosOnly, mevProtect });
      expect(g.fetch.mock.calls[0][0]).toBe(expected);
    }
  );

  it("Passes skipPreflight through and fixes maxRetries at 0", async () => {
    g.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ result: "sig" }),
    });

    await sendViaSender(tx64, { ...request, skipPreflight: false });
    const body = JSON.parse(g.fetch.mock.calls[0][1].body);
    expect(body.params).toEqual([
      tx64,
      { encoding: "base64", skipPreflight: false, maxRetries: 0 },
    ]);
  });

  it.each(["", "   "])(
    "Refuses to send without an API key (%j)",
    async (apiKey) => {
      g.fetch = jest.fn();

      await expect(sendViaSender(tx64, { ...request, apiKey })).rejects.toThrow(
        /API key is required to use Sender/
      );
      expect(g.fetch).not.toHaveBeenCalled();
    }
  );
});
