// Every method that puts a caller-supplied value in a URL path must encode it
// as one segment and reject dot segments, so the value can't move the request
// to another endpoint or replace the api-key query parameter.
import { getProjectUsage } from "../admin/getProjectUsage.js";
import { getPaymentIntent } from "../auth/checkout.js";
import { createApiKey } from "../auth/createApiKey.js";
import { getPaymentStatus } from "../auth/getPaymentStatus.js";
import { getProject } from "../auth/getProject.js";
import { buildPaymentUrl } from "../auth/paymentUrl.js";
import { makeEnhancedTxClientEager } from "../enhanced/client.eager.js";
import { getBalanceAt } from "../wallet/getBalanceAt.js";
import { getBalances } from "../wallet/getBalances.js";
import { getFundedBy } from "../wallet/getFundedBy.js";
import { getHistory } from "../wallet/getHistory.js";
import { getIdentity } from "../wallet/getIdentity.js";
import { getTransfers } from "../wallet/getTransfers.js";
import { deleteWebhook } from "../webhooks/deleteWebhook.js";
import { getWebhook } from "../webhooks/getWebhook.js";
import { toggleWebhook } from "../webhooks/toggleWebhook.js";
import { updateWebhook } from "../webhooks/updateWebhook.js";

const mockFetch = jest.fn();
global.fetch = mockFetch as jest.Mock;

const MALICIOUS = "../../v1/x?api-key=attacker#";
const ENCODED = "..%2F..%2Fv1%2Fx%3Fapi-key%3Dattacker%23";

type Case = {
  name: string;
  param: string;
  call: (value: string) => Promise<unknown>;
  /** Path that must surround the encoded value, `{}` marking where it goes */
  path: string;
};

const enhanced = makeEnhancedTxClientEager("test-key");

const cases: Case[] = [
  {
    name: "getWebhook",
    param: "webhookID",
    call: (v) => getWebhook("test-key", v),
    path: "/v0/webhooks/{}",
  },
  {
    name: "updateWebhook",
    param: "webhookID",
    call: (v) => updateWebhook("test-key", v, {}),
    path: "/v0/webhooks/{}",
  },
  {
    name: "deleteWebhook",
    param: "webhookID",
    call: (v) => deleteWebhook("test-key", v),
    path: "/v0/webhooks/{}",
  },
  {
    name: "toggleWebhook",
    param: "webhookID",
    call: (v) => toggleWebhook("test-key", v, true),
    path: "/v0/webhooks/{}",
  },
  {
    name: "wallet.getIdentity",
    param: "wallet",
    call: (v) => getIdentity("test-key", { wallet: v }),
    path: "/v1/wallet/{}/identity",
  },
  {
    name: "wallet.getBalances",
    param: "wallet",
    call: (v) => getBalances("test-key", { wallet: v }),
    path: "/v1/wallet/{}/balances",
  },
  {
    name: "wallet.getHistory",
    param: "wallet",
    call: (v) => getHistory("test-key", { wallet: v }),
    path: "/v1/wallet/{}/history",
  },
  {
    name: "wallet.getTransfers",
    param: "wallet",
    call: (v) => getTransfers("test-key", { wallet: v }),
    path: "/v1/wallet/{}/transfers",
  },
  {
    name: "wallet.getFundedBy",
    param: "wallet",
    call: (v) => getFundedBy("test-key", { wallet: v }),
    path: "/v1/wallet/{}/funded-by",
  },
  {
    name: "wallet.getBalanceAt",
    param: "wallet",
    call: (v) => getBalanceAt("test-key", { wallet: v, mint: "m", slot: 1 }),
    path: "/v1/wallet/{}/balance-at",
  },
  {
    name: "auth.getProject",
    param: "id",
    call: (v) => getProject("jwt", v),
    path: "/projects/{}",
  },
  {
    name: "auth.createApiKey",
    param: "projectId",
    call: (v) => createApiKey("jwt", v, "wallet"),
    path: "/projects/{}/add-key",
  },
  {
    name: "auth.getPaymentStatus",
    param: "paymentIntentId",
    call: (v) => getPaymentStatus("jwt", v),
    path: "/checkout/{}/status",
  },
  {
    name: "auth.getPaymentIntent",
    param: "paymentIntentId",
    call: (v) => getPaymentIntent("jwt", v),
    path: "/checkout/{}",
  },
  {
    name: "admin.getProjectUsage",
    param: "projectId",
    call: (v) => getProjectUsage("test-key", v),
    path: "/admin/projects/{}/usage",
  },
  {
    name: "enhanced.getTransactionsByAddress",
    param: "address",
    call: (v) => enhanced.getTransactionsByAddress({ address: v }),
    path: "/addresses/{}/transactions",
  },
];

describe.each(cases)("$name path segment", ({ param, call, path }) => {
  beforeEach(() => {
    mockFetch.mockReset();
    mockFetch.mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers({ "content-type": "application/json" }),
      json: async () => ({}),
      text: async () => "{}",
    });
  });

  it("encodes /, ? and # so the value stays one segment", async () => {
    await call(MALICIOUS);

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const url = new URL(mockFetch.mock.calls[0][0]);
    expect(url.pathname.endsWith(path.replace("{}", ENCODED))).toBe(true);
    expect(url.search).not.toContain("attacker");
    expect(url.hash).toBe("");
  });

  it("encodes percent-encoded dots instead of letting them resolve", async () => {
    await call("%2e%2e");

    const url = new URL(mockFetch.mock.calls[0][0]);
    expect(url.pathname.endsWith(path.replace("{}", "%252e%252e"))).toBe(true);
  });

  it.each(["", ".", ".."])("rejects %j without sending", async (value) => {
    await expect(call(value)).rejects.toThrow(`Invalid ${param}`);
    expect(mockFetch).not.toHaveBeenCalled();
  });
});

describe("buildPaymentUrl path segment", () => {
  it("encodes the payment intent id", () => {
    expect(buildPaymentUrl(MALICIOUS, "https://pay.example")).toBe(
      `https://pay.example/pay/${ENCODED}`
    );
  });

  // The id comes from our own API after the intent exists, so encode but
  // never throw: a throw here would lose the created intent
  it("does not throw on a dot-segment id", () => {
    expect(buildPaymentUrl("..", "https://pay.example")).toBe(
      "https://pay.example/pay/.."
    );
  });
});
