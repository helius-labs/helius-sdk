import {
  requireSenderApiKey,
  resolveSenderAccess,
  SENDER_API_KEY_REQUIRED_MESSAGE,
  SENDER_FAST_URL,
  SENDER_MAINNET_ONLY_MESSAGE,
  senderFastUrl,
} from "../types.js";

describe("senderFastUrl", () => {
  it("targets /fast on the mainnet gateway, never a legacy Sender host", () => {
    expect(SENDER_FAST_URL).toBe("https://mainnet.helius-rpc.com/fast");
    for (const swqosOnly of [false, true]) {
      for (const mevProtect of [false, true]) {
        const url = new URL(
          senderFastUrl({ apiKey: "k", swqosOnly, mevProtect })
        );
        expect(url.origin).toBe("https://mainnet.helius-rpc.com");
        expect(url.pathname).toBe("/fast");
        expect(url.searchParams.get("api-key")).toBe("k");
      }
    }
  });

  it("selects SWQOS-only with the query parameter, not a different path", () => {
    expect(
      senderFastUrl({ apiKey: "k", swqosOnly: true, mevProtect: false })
    ).toBe("https://mainnet.helius-rpc.com/fast?swqos_only=true&api-key=k");
  });

  it("percent-encodes the key", () => {
    expect(
      senderFastUrl({ apiKey: "a&b=c", swqosOnly: false, mevProtect: false })
    ).toBe("https://mainnet.helius-rpc.com/fast?api-key=a%26b%3Dc");
  });

  it.each(["", " "])("throws on an empty key (%j)", (apiKey) => {
    expect(() =>
      senderFastUrl({ apiKey, swqosOnly: false, mevProtect: false })
    ).toThrow(SENDER_API_KEY_REQUIRED_MESSAGE);
  });
});

describe("resolveSenderAccess", () => {
  it("is available on mainnet with a key", () => {
    expect(resolveSenderAccess("k", "mainnet")).toEqual({
      status: "available",
      apiKey: "k",
    });
  });

  it("is available with a key on a non-Helius baseUrl (network null)", () => {
    expect(resolveSenderAccess("k", null)).toEqual({
      status: "available",
      apiKey: "k",
    });
  });

  it.each([undefined, "", "  "])("needs an API key (%j)", (apiKey) => {
    expect(resolveSenderAccess(apiKey, "mainnet")).toEqual({
      status: "unavailable",
      reason: SENDER_API_KEY_REQUIRED_MESSAGE,
    });
  });

  it("is mainnet-only, even with a key", () => {
    expect(resolveSenderAccess("k", "devnet")).toEqual({
      status: "unavailable",
      reason: SENDER_MAINNET_ONLY_MESSAGE,
    });
  });

  it("requireSenderApiKey throws the reason or returns the key", () => {
    expect(requireSenderApiKey(resolveSenderAccess("k", "mainnet"))).toBe("k");
    expect(() =>
      requireSenderApiKey(resolveSenderAccess("k", "devnet"))
    ).toThrow(SENDER_MAINNET_ONLY_MESSAGE);
  });
});
