import {
  requireSenderTarget,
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

  const PROXY = "https://proxy.example.com/sender?token=t";

  it.each([undefined, "", " "])(
    "sends to a custom url without a key (%j), keeping its query string",
    (apiKey) => {
      expect(
        senderFastUrl({ apiKey, url: PROXY, swqosOnly: true, mevProtect: true })
      ).toBe(
        "https://proxy.example.com/sender?token=t&swqos_only=true&mev-protect=true"
      );
    }
  );

  it("still appends the key to a custom url when there is one", () => {
    expect(
      senderFastUrl({
        apiKey: "k",
        url: PROXY,
        swqosOnly: false,
        mevProtect: false,
      })
    ).toBe("https://proxy.example.com/sender?token=t&api-key=k");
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

  it.each([
    ["a custom baseUrl", null],
    ["a mainnet baseUrl", "mainnet"],
  ] as const)(
    "is mainnet-only when the client asked for devnet behind %s",
    (_label, network) => {
      expect(resolveSenderAccess("k", network, "devnet")).toEqual({
        status: "unavailable",
        reason: SENDER_MAINNET_ONLY_MESSAGE,
      });
    }
  );

  it("is available when the client asked for mainnet behind a custom baseUrl", () => {
    expect(resolveSenderAccess("k", null, "mainnet")).toEqual({
      status: "available",
      apiKey: "k",
    });
  });

  it.each([undefined, "k"])(
    "is available through senderUrl, with or without a key (%j)",
    (apiKey) => {
      expect(
        resolveSenderAccess(
          apiKey,
          "mainnet",
          "mainnet",
          "https://proxy.example.com"
        )
      ).toEqual({
        status: "available",
        apiKey,
        url: "https://proxy.example.com",
      });
    }
  );

  it("keeps senderUrl mainnet-only", () => {
    expect(
      resolveSenderAccess(
        undefined,
        null,
        "devnet",
        "https://proxy.example.com"
      )
    ).toEqual({ status: "unavailable", reason: SENDER_MAINNET_ONLY_MESSAGE });
  });

  it("rejects an invalid senderUrl", () => {
    expect(resolveSenderAccess("k", "mainnet", "mainnet", "not a url")).toEqual(
      {
        status: "unavailable",
        reason: "Invalid senderUrl: not a url",
      }
    );
  });

  it("treats an empty senderUrl as unset", () => {
    expect(resolveSenderAccess(undefined, "mainnet", "mainnet", "")).toEqual({
      status: "unavailable",
      reason: SENDER_API_KEY_REQUIRED_MESSAGE,
    });
  });

  it("requireSenderTarget throws the reason or returns the key and url", () => {
    expect(requireSenderTarget(resolveSenderAccess("k", "mainnet"))).toEqual({
      apiKey: "k",
    });
    expect(
      requireSenderTarget(
        resolveSenderAccess(
          undefined,
          "mainnet",
          "mainnet",
          "https://p.example"
        )
      )
    ).toEqual({ url: "https://p.example" });
    expect(() =>
      requireSenderTarget(resolveSenderAccess("k", "devnet"))
    ).toThrow(SENDER_MAINNET_ONLY_MESSAGE);
  });
});
