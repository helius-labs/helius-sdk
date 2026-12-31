import { makeEnhancedWsClient } from "../enhancedWs.js";
import type { TransactionSubscribeConfig } from "../types.js";

// ── Mock WebSocket ──────────────────────────────────────────────────

type MessageHandler = (event: { data: string }) => void;

let mockInstances: MockWebSocket[] = [];

class MockWebSocket {
  static readonly OPEN = 1;
  static readonly CLOSED = 3;

  readyState = MockWebSocket.OPEN;
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: MessageHandler | null = null;
  sent: string[] = [];
  closeCallCount = 0;

  constructor(public url: string) {
    mockInstances.push(this);
    // Auto-open on next microtask
    Promise.resolve().then(() => {
      if (this.onopen) this.onopen();
    });
  }

  send(data: string) {
    this.sent.push(data);
  }

  close() {
    this.closeCallCount++;
    this.readyState = MockWebSocket.CLOSED;
    if (this.onclose) this.onclose();
  }

  // Helper for tests to simulate server messages
  _receive(data: unknown) {
    if (this.onmessage) this.onmessage({ data: JSON.stringify(data) });
  }
}

(globalThis as any).WebSocket = MockWebSocket;

// ── Helpers ──────────────────────────────────────────────────────────

const TEST_URL = "wss://mainnet.helius-rpc.com/?api-key=test-key";

const lastWs = (): MockWebSocket => mockInstances[mockInstances.length - 1];

/** Respond to the latest JSON-RPC request sent by the client. */
const respondToLatest = (ws: MockWebSocket, result: unknown) => {
  const lastSent = JSON.parse(ws.sent[ws.sent.length - 1]);
  ws._receive({ jsonrpc: "2.0", id: lastSent.id, result });
};

// ── Tests ────────────────────────────────────────────────────────────

describe("makeEnhancedWsClient", () => {
  beforeEach(() => {
    mockInstances = [];
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("sends correct JSON-RPC for transactionSubscribe", async () => {
    const client = makeEnhancedWsClient(TEST_URL);
    const filter = { accountInclude: ["abc"] };
    // No maxSupportedTransactionVersion: pins the omitted-field wire shape
    const config: TransactionSubscribeConfig = { commitment: "confirmed" };

    const subPromise = client.transactionSubscribe(filter, config);
    await jest.advanceTimersByTimeAsync(0); // Let WS connect
    respondToLatest(lastWs(), 42);
    const sub = await subPromise;

    const sent = JSON.parse(lastWs().sent[0]);
    expect(sent.method).toBe("transactionSubscribe");
    expect(sent.params).toEqual([filter, config]);
    expect(sub.subscriptionId).toBe(42);

    client.close();
  });

  it("forwards maxSupportedTransactionVersion to the wire, including a falsy 0", async () => {
    const client = makeEnhancedWsClient(TEST_URL);
    // Typed against the public config so the union is compile-checked
    const config: TransactionSubscribeConfig = {
      maxSupportedTransactionVersion: 0,
    };

    const subPromise = client.transactionSubscribe({}, config);
    await jest.advanceTimersByTimeAsync(0);
    respondToLatest(lastWs(), 7);
    await subPromise;

    const sent = JSON.parse(lastWs().sent[0]);
    expect(sent.params[1].maxSupportedTransactionVersion).toBe(0);

    client.close();
  });

  it("delivers notifications via AsyncIterable in order", async () => {
    const client = makeEnhancedWsClient(TEST_URL);
    const subPromise = client.transactionSubscribe({});
    await jest.advanceTimersByTimeAsync(0);
    respondToLatest(lastWs(), 1);
    const sub = await subPromise;

    const ws = lastWs();
    ws._receive({
      method: "transactionNotification",
      params: { subscription: 1, result: { signature: "s1", slot: 100 } },
    });
    ws._receive({
      method: "transactionNotification",
      params: { subscription: 1, result: { signature: "s2", slot: 101 } },
    });

    const iter = sub[Symbol.asyncIterator]();
    const n1 = await iter.next();
    const n2 = await iter.next();
    expect(n1.value.signature).toBe("s1");
    expect(n2.value.signature).toBe("s2");

    client.close();
  });

  it("delivers notifications dispatched right after the subscribe ack", async () => {
    const client = makeEnhancedWsClient(TEST_URL);
    const subPromise = client.transactionSubscribe({});
    await jest.advanceTimersByTimeAsync(0);
    const ws = lastWs();
    const notify = (signature: string) =>
      ws._receive({
        method: "transactionNotification",
        params: { subscription: 6, result: { signature, slot: 100 } },
      });

    respondToLatest(ws, 6);
    notify("s1");
    const sub = await subPromise;
    notify("s2");

    const iter = sub[Symbol.asyncIterator]();
    expect((await iter.next()).value.signature).toBe("s1");
    expect((await iter.next()).value.signature).toBe("s2");

    client.close();
  });

  it("transactionUnsubscribe sends JSON-RPC and completes iterator", async () => {
    const client = makeEnhancedWsClient(TEST_URL);
    const subPromise = client.transactionSubscribe({});
    await jest.advanceTimersByTimeAsync(0);
    respondToLatest(lastWs(), 5);
    const sub = await subPromise;

    const ws = lastWs();
    const unsubPromise = sub.unsubscribe();
    // Yield so sendRequest's `await connect()` resolves and the message is sent
    await jest.advanceTimersByTimeAsync(0);
    respondToLatest(ws, true);
    const result = await unsubPromise;

    expect(result).toBe(true);
    const unsubMsg = JSON.parse(ws.sent[ws.sent.length - 1]);
    expect(unsubMsg.method).toBe("transactionUnsubscribe");
    expect(unsubMsg.params).toEqual([5]);

    // Iterator should complete
    const iter = sub[Symbol.asyncIterator]();
    const next = await iter.next();
    expect(next.done).toBe(true);

    client.close();
  });

  it("accountSubscribe sends correct JSON-RPC params", async () => {
    const client = makeEnhancedWsClient(TEST_URL);
    const config = {
      encoding: "jsonParsed" as const,
      commitment: "confirmed" as const,
    };
    const subPromise = client.accountSubscribe("PubKey123", config);
    await jest.advanceTimersByTimeAsync(0);
    respondToLatest(lastWs(), 10);
    const sub = await subPromise;

    const sent = JSON.parse(lastWs().sent[0]);
    expect(sent.method).toBe("accountSubscribe");
    expect(sent.params).toEqual(["PubKey123", config]);
    expect(sub.subscriptionId).toBe(10);

    client.close();
  });

  it("accountUnsubscribe works correctly", async () => {
    const client = makeEnhancedWsClient(TEST_URL);
    const subPromise = client.accountSubscribe("PubKey123");
    await jest.advanceTimersByTimeAsync(0);
    respondToLatest(lastWs(), 7);
    const sub = await subPromise;

    const ws = lastWs();
    const unsubPromise = client.accountUnsubscribe(7);
    // Yield so sendRequest's `await connect()` resolves and the message is sent
    await jest.advanceTimersByTimeAsync(0);
    respondToLatest(ws, true);
    expect(await unsubPromise).toBe(true);

    const iter = sub[Symbol.asyncIterator]();
    const next = await iter.next();
    expect(next.done).toBe(true);

    client.close();
  });

  it("sends keepalive ping at 30s interval", async () => {
    const client = makeEnhancedWsClient(TEST_URL);
    const subPromise = client.transactionSubscribe({});
    await jest.advanceTimersByTimeAsync(0);
    respondToLatest(lastWs(), 1);
    await subPromise;

    const ws = lastWs();
    const countBefore = ws.sent.length;

    jest.advanceTimersByTime(30_000);

    // Should have sent a keepalive ping (JSON-RPC fallback with id=0)
    expect(ws.sent.length).toBe(countBefore + 1);
    const ping = JSON.parse(ws.sent[ws.sent.length - 1]);
    expect(ping.id).toBe(0);
    expect(ping.method).toBe("ping");

    client.close();
  });

  it("close() terminates all subscriptions and closes WS", async () => {
    const client = makeEnhancedWsClient(TEST_URL);
    const subPromise = client.transactionSubscribe({});
    await jest.advanceTimersByTimeAsync(0);
    respondToLatest(lastWs(), 1);
    const sub = await subPromise;

    const ws = lastWs();
    client.close();

    expect(ws.closeCallCount).toBeGreaterThanOrEqual(1);

    // Iterator should complete
    const iter = sub[Symbol.asyncIterator]();
    const next = await iter.next();
    expect(next.done).toBe(true);
  });

  it("unexpected close rejects a for-await loop waiting for the next notification", async () => {
    const client = makeEnhancedWsClient(TEST_URL);
    const subPromise = client.transactionSubscribe({});
    await jest.advanceTimersByTimeAsync(0);
    respondToLatest(lastWs(), 1);
    const sub = await subPromise;

    const ws = lastWs();
    const received: string[] = [];
    const consume = (async () => {
      for await (const notif of sub) received.push(notif.signature);
    })();

    ws._receive({
      method: "transactionNotification",
      params: { subscription: 1, result: { signature: "s1", slot: 100 } },
    });
    // Let the loop take s1 and wait in next() again
    await jest.advanceTimersByTimeAsync(0);

    // Server drops the connection; the client never called close()
    ws.onclose!();

    await expect(consume).rejects.toThrow(
      "Enhanced WebSocket connection closed unexpectedly"
    );
    expect(received).toEqual(["s1"]);
  });

  it("unsubscribes when a for-await loop exits early", async () => {
    const client = makeEnhancedWsClient(TEST_URL);
    const subPromise = client.transactionSubscribe({});
    await jest.advanceTimersByTimeAsync(0);
    respondToLatest(lastWs(), 3);
    const sub = await subPromise;

    const ws = lastWs();
    ws._receive({
      method: "transactionNotification",
      params: { subscription: 3, result: { signature: "s1", slot: 100 } },
    });

    for await (const notif of sub) {
      expect(notif.signature).toBe("s1");
      break;
    }
    await jest.advanceTimersByTimeAsync(0);

    const unsubMsg = JSON.parse(ws.sent[ws.sent.length - 1]);
    expect(unsubMsg.method).toBe("transactionUnsubscribe");
    expect(unsubMsg.params).toEqual([3]);
    respondToLatest(ws, true);

    // Already unsubscribed: a later unsubscribe() doesn't send it again
    expect(await sub.unsubscribe()).toBe(false);
    expect(ws.sent).toHaveLength(2);
    client.close();
  });

  it("lazy WebSocket creation — no connection until first subscribe", () => {
    makeEnhancedWsClient(TEST_URL);
    expect(mockInstances.length).toBe(0);
  });

  it("multiple subscriptions share one WebSocket connection", async () => {
    const client = makeEnhancedWsClient(TEST_URL);

    const sub1Promise = client.transactionSubscribe({});
    await jest.advanceTimersByTimeAsync(0);
    respondToLatest(lastWs(), 1);
    await sub1Promise;

    const sub2Promise = client.accountSubscribe("PubKey");
    await jest.advanceTimersByTimeAsync(0);
    respondToLatest(lastWs(), 2);
    await sub2Promise;

    expect(mockInstances.length).toBe(1);
    client.close();
  });

  it("server JSON-RPC error on subscribe rejects the promise", async () => {
    const client = makeEnhancedWsClient(TEST_URL);
    const subPromise = client.transactionSubscribe({});
    await jest.advanceTimersByTimeAsync(0);

    const ws = lastWs();
    const lastSent = JSON.parse(ws.sent[ws.sent.length - 1]);
    ws._receive({
      jsonrpc: "2.0",
      id: lastSent.id,
      error: { message: "Plan too low" },
    });

    await expect(subPromise).rejects.toThrow("Plan too low");
    client.close();
  });

  it("malformed JSON from server does not crash", async () => {
    const client = makeEnhancedWsClient(TEST_URL);
    const subPromise = client.transactionSubscribe({});
    await jest.advanceTimersByTimeAsync(0);

    const ws = lastWs();
    // Send malformed JSON
    ws.onmessage!({ data: "not json{{{" });

    respondToLatest(ws, 1);
    const sub = await subPromise;
    expect(sub.subscriptionId).toBe(1);
    client.close();
  });

  it("unknown subscription ID in notification does not crash", async () => {
    const client = makeEnhancedWsClient(TEST_URL);
    const subPromise = client.transactionSubscribe({});
    await jest.advanceTimersByTimeAsync(0);
    respondToLatest(lastWs(), 1);
    await subPromise;

    // Send notification for unknown subscription
    lastWs()._receive({
      method: "transactionNotification",
      params: { subscription: 999, result: {} },
    });

    // No crash — just ignored
    client.close();
  });

  it("close() during pending connect rejects in-flight subscribe", async () => {
    const client = makeEnhancedWsClient(TEST_URL);
    const subPromise = client.transactionSubscribe({});

    // Close before WebSocket connects
    client.close();

    // Attach the rejection handler BEFORE flushing microtasks to avoid
    // unhandled-rejection warnings in the test runner
    const assertion = expect(subPromise).rejects.toThrow("Enhanced WebSocket");

    // Flush microtasks so MockWebSocket.onopen fires and rejects
    await jest.advanceTimersByTimeAsync(0);
    await assertion;
  });

  it("buffer overflow drops oldest notifications when at capacity", async () => {
    const client = makeEnhancedWsClient(TEST_URL);
    const subPromise = client.transactionSubscribe({});
    await jest.advanceTimersByTimeAsync(0);
    respondToLatest(lastWs(), 1);
    const sub = await subPromise;

    const ws = lastWs();
    // Push 10001 notifications (buffer limit is 10000)
    for (let i = 0; i < 10_001; i++) {
      ws._receive({
        method: "transactionNotification",
        params: { subscription: 1, result: { signature: `s${i}`, slot: i } },
      });
    }

    // First item should be s1 (s0 was dropped)
    const iter = sub[Symbol.asyncIterator]();
    const first = await iter.next();
    expect(first.value.signature).toBe("s1");

    client.close();
  });

  it("settles both of two concurrently-pending next() calls", async () => {
    const client = makeEnhancedWsClient(TEST_URL);
    const subPromise = client.transactionSubscribe({});
    await jest.advanceTimersByTimeAsync(0);
    respondToLatest(lastWs(), 1);
    const sub = await subPromise;

    const iter = sub[Symbol.asyncIterator]();
    // Two next() calls are outstanding before any notification arrives
    const first = iter.next();
    const second = iter.next();

    const ws = lastWs();
    ws._receive({
      method: "transactionNotification",
      params: { subscription: 1, result: { signature: "s1", slot: 100 } },
    });
    ws._receive({
      method: "transactionNotification",
      params: { subscription: 1, result: { signature: "s2", slot: 101 } },
    });

    await jest.advanceTimersByTimeAsync(0);
    // The first next() must not be dropped by the second overwriting it
    const [a, b] = await Promise.all([first, second]);
    expect(a.value.signature).toBe("s1");
    expect(b.value.signature).toBe("s2");

    client.close();
  });

  describe("concurrent next() calls when a subscription ends", () => {
    const subscribeWithPendingReads = async () => {
      const client = makeEnhancedWsClient(TEST_URL);
      const subPromise = client.accountSubscribe("PubKey123");
      await jest.advanceTimersByTimeAsync(0);
      const ws = lastWs();
      respondToLatest(ws, 7);
      const sub = await subPromise;
      const first = sub[Symbol.asyncIterator]().next();
      const second = sub[Symbol.asyncIterator]().next();
      return { client, ws, sub, first, second };
    };

    it("completes both reads on client close", async () => {
      const { client, first, second } = await subscribeWithPendingReads();
      client.close();

      await expect(Promise.all([first, second])).resolves.toEqual([
        { value: undefined, done: true },
        { value: undefined, done: true },
      ]);
    });

    it("completes both reads before the unsubscribe acknowledgement", async () => {
      const { client, ws, sub, first, second } =
        await subscribeWithPendingReads();
      const unsub = sub.unsubscribe();

      await expect(Promise.all([first, second])).resolves.toEqual([
        { value: undefined, done: true },
        { value: undefined, done: true },
      ]);
      respondToLatest(ws, true);
      await expect(unsub).resolves.toBe(true);
      client.close();
    });

    it.each([
      ["onerror", "Enhanced WebSocket connection error"],
      ["onclose", "Enhanced WebSocket connection closed unexpectedly"],
    ] as const)("rejects both reads on %s", async (event, message) => {
      const { ws, first, second } = await subscribeWithPendingReads();
      ws[event]!();

      await Promise.all([
        expect(first).rejects.toThrow(message),
        expect(second).rejects.toThrow(message),
      ]);
    });
  });
});
