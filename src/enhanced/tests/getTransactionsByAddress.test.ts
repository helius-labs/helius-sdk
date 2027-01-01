import {
  type GetEnhancedTransactionsByAddressRequest,
  type GetEnhancedTransactionsByAddressResponse,
} from "../types.js";
import { makeEnhancedTxClientEager } from "../client.eager.js";

describe("Enhanced getTransactionsByAddress Tests", () => {
  const apiKey = "test-key";
  const client = makeEnhancedTxClientEager(apiKey);

  const fetchMock = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    (global as any).fetch = fetchMock;
  });

  it("Returns enhanced transactions for an address (happy path)", async () => {
    const mockResponse: GetEnhancedTransactionsByAddressResponse = [
      {
        signature: "0xJEDI123...",
        slot: 987654,
        timestamp: 1_700_000_100,
        type: "NFT_SALE",
        source: "MAGIC_EDEN",
        fee: 12345,
      },
    ];

    fetchMock.mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify(mockResponse),
    } as Response);

    const params: GetEnhancedTransactionsByAddressRequest = {
      address: "86xCnPeV69n6t3DnyGvkKobf9FdN2H9oiVDdaMpo2MMY",
      limit: 5,
      commitment: "finalized",
      type: "NFT_SALE",
      source: "MAGIC_EDEN",
      beforeSignature: "someSigBefore",
      afterSignature: "someSigAfter",
    };

    const result = await client.getTransactionsByAddress(params);

    expect(result).toEqual(mockResponse);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [url, init] = fetchMock.mock.calls[0];

    expect(typeof url).toBe("string");
    expect(url).toMatch(
      /\/addresses\/86xCnPeV69n6t3DnyGvkKobf9FdN2H9oiVDdaMpo2MMY\/transactions\?/
    );
    expect(url).toMatch(/api-key=test-key/);
    expect(url).toMatch(/limit=5/);
    expect(url).toMatch(/type=NFT_SALE/);
    expect(url).toMatch(/source=MAGIC_EDEN/);
    expect(url).toMatch(/commitment=finalized/);
    expect(url).toMatch(/before-signature=someSigBefore/);
    expect(url).toMatch(/after-signature=someSigAfter/);

    expect(init).toMatchObject({ method: "GET" });
  });

  it("Throws on non-2xx response", async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 500,
      statusText: "Internal",
      text: async () => JSON.stringify({ error: { message: "boom" } }),
    } as Response);

    await expect(
      client.getTransactionsByAddress({
        address: "bad-address",
        limit: 1,
      })
    ).rejects.toThrow("Helius HTTP 500: boom");
  });

  // HTTP/2 responses have no reason phrase, so `statusText` is ""
  it.each(["Not Found", ""])(
    "Keeps the continuation signature from a string error (statusText %j)",
    async (statusText) => {
      const error =
        "Failed to find events within the search period. To continue search, query the API again with the `before-signature` parameter set to someSig.";
      fetchMock.mockResolvedValue({
        ok: false,
        status: 404,
        statusText,
        text: async () => JSON.stringify({ error }),
      } as Response);

      await expect(
        client.getTransactionsByAddress({
          address: "some-address",
          type: "NFT_SALE",
        })
      ).rejects.toThrow(`Helius HTTP 404: ${error}`);
    }
  );

  it("Throws an HTTP error when the error body is not JSON", async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 503,
      statusText: "Service Unavailable",
      text: async () => "upstream connect error",
    } as Response);

    await expect(
      client.getTransactionsByAddress({
        address: "some-address",
        limit: 1,
      })
    ).rejects.toThrow("Helius HTTP 503: upstream connect error");
  });
});
