import {
  GetSignaturesForAssetRequest,
  GetSignaturesForAssetResponse,
} from "../../../types/das.js";
import { createHeliusEager as createHelius } from "../../createHelius.eager.js";

const transportMock = jest.fn();

jest.mock("@solana/kit", () => ({
  createSolanaRpcApi: jest.fn().mockReturnValue({}),
  DEFAULT_RPC_CONFIG: {},
  createDefaultRpcTransport: jest.fn(() => transportMock),
  createRpc: jest.fn().mockReturnValue({}),
}));

describe("getSignaturesForAsset Tests", () => {
  let rpc: ReturnType<typeof createHelius>;

  beforeEach(() => {
    jest.clearAllMocks();
    transportMock.mockReset();
    rpc = createHelius({ apiKey: "test-key" });
  });

  it("Fetches signatures that touched a Kyber crystal asset", async () => {
    const mockResponse: GetSignaturesForAssetResponse = {
      total: 2,
      limit: 1000,
      page: 1,
      items: [
        ["0xORDER66", "Execute"],
        ["0xKYBER1138", "Transfer"],
      ],
    };

    transportMock.mockResolvedValue({
      jsonrpc: "2.0",
      id: "1",
      result: mockResponse,
    });

    const params: GetSignaturesForAssetRequest = {
      id: "kyber-crystal-asset-id",
      page: 1,
      limit: 1000,
    };

    const result = await rpc.getSignaturesForAsset(params);

    expect(result).toEqual(mockResponse);
    expect(transportMock).toHaveBeenCalledWith(
      expect.objectContaining({
        payload: expect.objectContaining({
          method: "getSignaturesForAsset",
          params,
        }),
      })
    );
  });

  // The API rejects `page` combined with a cursor, so cursor requests must be able to omit it.
  it("Paginates by cursor without a page", async () => {
    transportMock.mockResolvedValue({
      jsonrpc: "2.0",
      id: "1",
      result: { total: 0, limit: 2, items: [] },
    });

    const params: GetSignaturesForAssetRequest = {
      id: "kyber-crystal-asset-id",
      limit: 2,
      before: "holocron-cursor",
    };

    await rpc.getSignaturesForAsset(params);

    const sent = transportMock.mock.calls[0][0].payload.params;
    expect(sent).toEqual(params);
    expect(sent).not.toHaveProperty("page");
  });

  it("Handles RPC errors", async () => {
    transportMock.mockResolvedValue({
      jsonrpc: "2.0",
      id: "1",
      error: { code: -32602, message: "Invalid params" },
    });

    await expect(
      rpc.getSignaturesForAsset({ id: "not-a-real-asset", page: 1 })
    ).rejects.toThrow(/Invalid params/);
  });
});
