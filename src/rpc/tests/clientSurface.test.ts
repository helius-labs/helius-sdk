import { generateKeyPairSigner, type RpcTransport } from "@solana/kit";
import { createHelius } from "../index.js";
import { createHeliusEager } from "../createHelius.eager.js";

// Uses the real @solana/kit; only the network is replaced, via the transport hook
const makeTransport = () =>
  jest.fn(async ({ payload }: { payload: unknown }) => {
    const { id } = payload as { id: string };
    return { jsonrpc: "2.0", id, result: 123 };
  });

const sentMethods = (transport: ReturnType<typeof makeTransport>) =>
  transport.mock.calls.map(
    ([req]) => (req.payload as { method: string }).method
  );

describe("createHelius client surface", () => {
  let transport: ReturnType<typeof makeTransport>;
  let helius: ReturnType<typeof createHelius>;

  beforeEach(() => {
    transport = makeTransport();
    helius = createHelius({
      apiKey: "test-api-key",
      transport: () => transport as unknown as RpcTransport,
    });
  });

  describe("Solana RPC fall-through", () => {
    it("still sends Solana RPC methods", async () => {
      await expect(helius.getSlot()).resolves.toBe(123n);
      expect(sentMethods(transport)).toEqual(["getSlot"]);
      expect("getSlot" in helius).toBe(true);
    });

    it("leaves other names undefined instead of sending them", () => {
      const client = helius as unknown as Record<string, unknown>;

      expect(client.getAssetByOwner).toBeUndefined(); // Typo of getAssetsByOwner
      expect(client.rpc).toBeUndefined(); // v1's helius.rpc namespace
      expect(client.toJSON).toBeUndefined();
      expect("getAssetByOwner" in helius).toBe(false);
      expect(sentMethods(transport)).toEqual([]);
    });

    it("leaves other names on helius.raw undefined too", () => {
      const raw = helius.raw as unknown as Record<string, unknown>;

      expect(typeof raw.getSlot).toBe("function");
      expect(raw.toJSON).toBeUndefined();
      expect(raw.getAssetByOwner).toBeUndefined();
      expect("getSlot" in raw).toBe(true);
      expect("toJSON" in raw).toBe(false);
    });

    it("serializes the eager client's raw without sending a request", async () => {
      const eager = createHeliusEager({
        apiKey: "test-api-key",
        transport: () => transport as unknown as RpcTransport,
      });

      JSON.stringify(eager.raw);
      await new Promise((resolve) => setImmediate(resolve));

      expect(sentMethods(transport)).toEqual([]);
    });

    it("serializes with JSON.stringify without sending a request", async () => {
      JSON.stringify({ client: helius });
      // Jest fails the test if a request's rejection goes unhandled meanwhile
      await new Promise((resolve) => setImmediate(resolve));

      expect(sentMethods(transport)).toEqual([]);
    });

    it("closes without sending a request before helius.ws is read", () => {
      const ws = helius.ws;
      const spy = jest.spyOn(ws, "close");

      expect(helius.close()).toBeUndefined();
      expect(spy).toHaveBeenCalledTimes(1);
      expect(sentMethods(transport)).toEqual([]);
    });
  });

  describe("methods typed synchronous return values on the first call", () => {
    it("stake.getUnstakeInstruction", async () => {
      const owner = await generateKeyPairSigner();
      const stake = await generateKeyPairSigner();

      const ix = helius.stake.getUnstakeInstruction(
        owner.address,
        stake.address
      );

      expect(ix).not.toBeInstanceOf(Promise);
      expect(ix.accounts[0].address).toBe(stake.address);
    });

    it("stake.getWithdrawInstruction", async () => {
      const owner = await generateKeyPairSigner();
      const stake = await generateKeyPairSigner();

      const ix = helius.stake.getWithdrawInstruction(
        owner.address,
        stake.address,
        owner.address,
        1_000n
      );

      expect(ix).not.toBeInstanceOf(Promise);
      expect(ix.accounts[0].address).toBe(stake.address);
    });

    it("auth.loadKeypair", () => {
      const bytes = new Uint8Array(64).fill(7);

      const keypair = helius.auth.loadKeypair(bytes);

      expect(keypair).not.toBeInstanceOf(Promise);
      expect(keypair.publicKey).toEqual(bytes.slice(32));
    });

    it("ws.close", () => {
      expect(helius.ws.close()).toBeUndefined();
    });

    it("keeps them synchronous once the namespace has loaded", async () => {
      const owner = await generateKeyPairSigner();
      await helius.stake.getHeliusStakeAccounts(owner.address).catch(() => {});

      const ix = helius.stake.getUnstakeInstruction(
        owner.address,
        owner.address
      );

      expect(ix).not.toBeInstanceOf(Promise);
    });
  });
});
