import {
  decodePreconfEvent,
  decodePreconfFrame,
  makePreconfWsClient,
  makePreconfWsClientForApiKey,
  PRECONF_SLOT_WIRE_VERSION,
  PRECONF_WEBSOCKET_URL,
  PreconfSlotStatus,
  PreconfStatus,
  PreconfV2Scheme,
  type PreconfFilter,
} from "../preconfWs.js";
import { createTxMessage } from "../../transactions/createTxMessage.js";
import {
  generateKeyPairSigner,
  getTransactionEncoder,
  signTransactionMessageWithSigners,
  type Address,
  type Blockhash,
} from "@solana/kit";
import bs58 from "bs58";

// ── Build a real wire-format transaction payload ──
// `@solana/kit`'s transaction codec is byte-compatible with a Solana
// bincode-serialized signed transaction: shortvec(signatures) + message.
const buildTxBytes = (): Uint8Array => {
  // 1 signature, header(1 req sig, 0 ro-signed, 1 ro-unsigned), 2 account keys,
  // 32-byte blockhash, 0 instructions.
  return new Uint8Array([
    0x01,
    ...new Array(64).fill(0),
    0x01,
    0x00,
    0x01,
    0x02,
    ...new Array(32).fill(7),
    ...new Array(32).fill(9),
    ...new Array(32).fill(0),
    0x00,
  ]);
};

const buildFrame = (
  slot: bigint,
  idx: bigint,
  txBytes: Uint8Array,
  status = 1,
  version = 1
): Uint8Array => {
  const buf = new Uint8Array(18 + txBytes.length);
  const view = new DataView(buf.buffer);
  view.setUint8(0, version);
  view.setBigUint64(1, slot, true);
  view.setBigUint64(9, idx, true);
  view.setUint8(17, status);
  buf.set(txBytes, 18);
  return buf;
};

const buildSlotFrame = (slot: bigint, status: number): Uint8Array => {
  const buf = new Uint8Array(10);
  const view = new DataView(buf.buffer);
  view.setUint8(0, PRECONF_SLOT_WIRE_VERSION);
  view.setBigUint64(1, slot, true);
  view.setUint8(9, status);
  return buf;
};

// ── decodePreconfFrame unit tests ────────────────────────────────────

describe("decodePreconfFrame", () => {
  it("decodes version, slot, transactionIndex, status, and transaction", () => {
    const txBytes = buildTxBytes();
    const frame = buildFrame(123n, 7n, txBytes, PreconfStatus.Success);

    const notif = decodePreconfFrame(frame);

    expect(notif.version).toBe(1);
    expect(notif.slot).toBe(123n);
    expect(notif.transactionIndex).toBe(7n);
    expect(notif.status).toBe(PreconfStatus.Success);
    expect(notif.transactionBytes).toEqual(txBytes);
    // Decoded into the kit Transaction shape.
    expect(Object.keys(notif.transaction)).toEqual(
      expect.arrayContaining(["messageBytes", "signatures"])
    );
  });

  it("decodes each status variant (out-of-range falls back to Unknown)", () => {
    const tx = buildTxBytes();
    expect(decodePreconfFrame(buildFrame(1n, 0n, tx, 0)).status).toBe(
      PreconfStatus.Failed
    );
    expect(decodePreconfFrame(buildFrame(1n, 0n, tx, 1)).status).toBe(
      PreconfStatus.Success
    );
    expect(decodePreconfFrame(buildFrame(1n, 0n, tx, 2)).status).toBe(
      PreconfStatus.Unknown
    );
    expect(decodePreconfFrame(buildFrame(1n, 0n, tx, 9)).status).toBe(
      PreconfStatus.Unknown
    );
  });

  it("throws on an unknown wire version", () => {
    const frame = buildFrame(1n, 0n, buildTxBytes(), 1, 2);
    expect(() => decodePreconfFrame(frame)).toThrow(
      /unsupported preconf wire version/i
    );
  });

  it("handles large slot and index (u64)", () => {
    const frame = buildFrame(
      18446744073709551615n, // u64::MAX
      18446744073709551614n,
      buildTxBytes()
    );
    const notif = decodePreconfFrame(frame);
    expect(notif.slot).toBe(18446744073709551615n);
    expect(notif.transactionIndex).toBe(18446744073709551614n);
  });

  it("throws on a frame shorter than the header", () => {
    expect(() => decodePreconfFrame(new Uint8Array(18))).toThrow(/too short/i);
    expect(() => decodePreconfFrame(new Uint8Array(0))).toThrow(/too short/i);
  });

  it("throws on an undecodable transaction payload", () => {
    const frame = buildFrame(1n, 0n, new Uint8Array([0xff, 0xff, 0xff, 0xff]));
    expect(() => decodePreconfFrame(frame)).toThrow();
  });

  // Preconfirmations carry Solana wire format, which can be version 1
  it("decodes a version 1 transaction payload", async () => {
    const feePayer = await generateKeyPairSigner();
    // Built the way the SDK builds v1 transactions, header config included
    const message = createTxMessage({
      version: 1,
      feePayer,
      lifetime: {
        blockhash: "11111111111111111111111111111111" as Blockhash,
        lastValidBlockHeight: 1n,
      },
      instructions: [],
    });
    const signed = await signTransactionMessageWithSigners(message);
    const txBytes = new Uint8Array(getTransactionEncoder().encode(signed));

    const notif = decodePreconfFrame(buildFrame(5n, 0n, txBytes));
    expect(Object.keys(notif.transaction.signatures)).toEqual([
      feePayer.address,
    ]);
    expect(notif.transactionBytes).toEqual(txBytes);
  });

  // Sanity: kit encoder/decoder round-trips our hand-built bytes.
  it("round-trips through the kit transaction codec", () => {
    const txBytes = buildTxBytes();
    const notif = decodePreconfFrame(buildFrame(9n, 1n, txBytes));
    const reEncoded = getTransactionEncoder().encode(notif.transaction);
    expect(new Uint8Array(reEncoded)).toEqual(txBytes);
  });

  it("tags transaction notifications", () => {
    expect(decodePreconfFrame(buildFrame(1n, 0n, buildTxBytes())).type).toBe(
      "transaction"
    );
  });

  it("throws on a slot frame, as before slot events existed", () => {
    expect(() =>
      decodePreconfFrame(buildSlotFrame(1n, PreconfSlotStatus.BankCreated))
    ).toThrow(/too short/i);
  });
});

describe("decodePreconfEvent", () => {
  it("decodes slot events", () => {
    expect(
      decodePreconfEvent(
        buildSlotFrame(18446744073709551615n, PreconfSlotStatus.BankCreated)
      )
    ).toEqual({
      type: "slot",
      version: 128,
      slot: 18446744073709551615n,
      status: PreconfSlotStatus.BankCreated,
    });
    expect(
      decodePreconfEvent(buildSlotFrame(5n, PreconfSlotStatus.BankFrozen))
    ).toMatchObject({ type: "slot", slot: 5n, status: 1 });
  });

  it("decodes transaction frames like decodePreconfFrame", () => {
    const frame = buildFrame(3n, 2n, buildTxBytes());
    expect(decodePreconfEvent(frame)).toEqual(decodePreconfFrame(frame));
  });

  it("throws on a slot event with an unknown status", () => {
    expect(() => decodePreconfEvent(buildSlotFrame(1n, 2))).toThrow(
      /unknown preconf slot status 2/
    );
  });

  it("throws on a slot event of the wrong length", () => {
    const frame = buildSlotFrame(1n, 0);
    expect(() => decodePreconfEvent(frame.subarray(0, 9))).toThrow(
      /slot frame has 9 bytes/
    );
    const long = new Uint8Array(11);
    long.set(frame);
    expect(() => decodePreconfEvent(long)).toThrow(/slot frame has 11 bytes/);
  });
});

describe("PreconfFilter", () => {
  it("rejects includeSource combined with includeBam at compile time", () => {
    // @ts-expect-error includeBam and includeSource can't be combined
    const both: PreconfFilter = { includeSource: ["helius"], includeBam: true };
    const source: PreconfFilter = { includeSource: [], failed: false };
    const bam: PreconfFilter = { includeBam: false, failed: false };
    expect([both, source, bam]).toHaveLength(3);
  });
});

// ── Mock WebSocket (supports text + binary frames) ───────────────────

let mockInstances: MockWebSocket[] = [];

class MockWebSocket {
  static readonly OPEN = 1;
  static readonly CLOSED = 3;

  readyState = MockWebSocket.OPEN;
  binaryType = "nodebuffer";
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  sent: string[] = [];
  closeCallCount = 0;

  constructor(public url: string) {
    mockInstances.push(this);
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

  _receiveJson(data: unknown) {
    if (this.onmessage) this.onmessage({ data: JSON.stringify(data) });
  }

  _receiveBinary(bytes: Uint8Array) {
    if (this.onmessage) this.onmessage({ data: bytes });
  }
}

(globalThis as any).WebSocket = MockWebSocket;

const TEST_URL = "wss://beta.helius-rpc.com/?api-key=test-key";
const lastWs = (): MockWebSocket => mockInstances[mockInstances.length - 1];
const respondToLatest = (ws: MockWebSocket, result: unknown) => {
  const lastSent = JSON.parse(ws.sent[ws.sent.length - 1]);
  ws._receiveJson({ jsonrpc: "2.0", id: lastSent.id, result });
};

// ── makePreconfWsClient tests ────────────────────────────────────────

describe("makePreconfWsClient", () => {
  beforeEach(() => {
    mockInstances = [];
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("sends preconfSubscribe with NO params and returns the subscription id", async () => {
    const client = makePreconfWsClient(TEST_URL);
    const subPromise = client.preconfSubscribe();
    await jest.advanceTimersByTimeAsync(0);
    respondToLatest(lastWs(), 42);
    const sub = await subPromise;

    const sent = JSON.parse(lastWs().sent[0]);
    expect(sent.method).toBe("preconfSubscribe");
    expect(sent.params).toBeUndefined(); // streams all — no filters
    expect(sub.subscriptionId).toBe(42);

    client.close();
  });

  it("delivers decoded binary notifications via AsyncIterable in order", async () => {
    const client = makePreconfWsClient(TEST_URL);
    const subPromise = client.preconfSubscribe();
    await jest.advanceTimersByTimeAsync(0);
    respondToLatest(lastWs(), 1);
    const sub = await subPromise;

    const ws = lastWs();
    ws._receiveBinary(buildFrame(100n, 0n, buildTxBytes()));
    ws._receiveBinary(buildFrame(101n, 3n, buildTxBytes()));

    const iter = sub[Symbol.asyncIterator]();
    const n1 = await iter.next();
    const n2 = await iter.next();
    expect(n1.value.slot).toBe(100n);
    expect(n1.value.transactionIndex).toBe(0n);
    expect(n2.value.slot).toBe(101n);
    expect(n2.value.transactionIndex).toBe(3n);

    client.close();
  });

  it("with slots: true, delivers slot events interleaved with transactions and drops bad slot frames", async () => {
    const client = makePreconfWsClient(TEST_URL);
    const subPromise = client.preconfSubscribe(undefined, { slots: true });
    await jest.advanceTimersByTimeAsync(0);
    respondToLatest(lastWs(), 1);
    const sub = await subPromise;

    const ws = lastWs();
    ws._receiveBinary(buildSlotFrame(300n, PreconfSlotStatus.BankCreated));
    ws._receiveBinary(buildFrame(300n, 0n, buildTxBytes()));
    ws._receiveBinary(buildSlotFrame(300n, 7)); // unknown status — dropped
    ws._receiveBinary(buildSlotFrame(300n, PreconfSlotStatus.BankFrozen));

    const iter = sub[Symbol.asyncIterator]();
    const events = [
      (await iter.next()).value,
      (await iter.next()).value,
      (await iter.next()).value,
    ];
    expect(events.map((e) => e.type)).toEqual(["slot", "transaction", "slot"]);
    expect(events[0]).toMatchObject({ slot: 300n, status: 0 });
    expect(events[1]).toMatchObject({ slot: 300n, transactionIndex: 0n });
    expect(events[2]).toMatchObject({ slot: 300n, status: 1 });

    client.close();
  });

  it("never yields slot events without slots: true", async () => {
    const client = makePreconfWsClient(TEST_URL);
    const subPromise = client.preconfSubscribe({ failed: false });
    await jest.advanceTimersByTimeAsync(0);
    respondToLatest(lastWs(), 1);
    const sub = await subPromise;

    const ws = lastWs();
    ws._receiveBinary(buildSlotFrame(400n, PreconfSlotStatus.BankCreated));
    ws._receiveBinary(buildFrame(400n, 5n, buildTxBytes()));
    ws._receiveBinary(buildSlotFrame(400n, PreconfSlotStatus.BankFrozen));
    ws._receiveBinary(buildFrame(401n, 0n, buildTxBytes()));

    const iter = sub[Symbol.asyncIterator]();
    const first = (await iter.next()).value;
    const second = (await iter.next()).value;
    // Typed as transactions without narrowing
    expect([first.transactionIndex, second.transactionIndex]).toEqual([5n, 0n]);
    expect([first.type, second.type]).toEqual(["transaction", "transaction"]);

    client.close();
  });

  it("delivers slot events when slots is a runtime boolean", async () => {
    const client = makePreconfWsClient(TEST_URL);
    const slots: boolean = [true][0];
    const subPromise = client.preconfSubscribe({}, { slots });
    await jest.advanceTimersByTimeAsync(0);
    respondToLatest(lastWs(), 1);
    const sub = await subPromise;

    lastWs()._receiveBinary(buildSlotFrame(500n, PreconfSlotStatus.BankFrozen));
    const event = (await sub[Symbol.asyncIterator]().next()).value;
    expect(event.type === "slot" && event.slot).toBe(500n);

    client.close();
  });

  it("ignores malformed binary frames without tearing down the stream", async () => {
    const client = makePreconfWsClient(TEST_URL);
    const subPromise = client.preconfSubscribe();
    await jest.advanceTimersByTimeAsync(0);
    respondToLatest(lastWs(), 1);
    const sub = await subPromise;

    const ws = lastWs();
    ws._receiveBinary(new Uint8Array(4)); // too short — dropped
    ws._receiveBinary(buildFrame(200n, 1n, buildTxBytes())); // valid

    const iter = sub[Symbol.asyncIterator]();
    const n1 = await iter.next();
    expect(n1.value.slot).toBe(200n);

    client.close();
  });

  it("unsubscribe closes the connection and completes the iterator", async () => {
    const client = makePreconfWsClient(TEST_URL);
    const subPromise = client.preconfSubscribe();
    await jest.advanceTimersByTimeAsync(0);
    respondToLatest(lastWs(), 5);
    const sub = await subPromise;

    const ws = lastWs();
    await expect(sub.unsubscribe()).resolves.toBe(true);
    // Closing the connection removes its only subscription server-side
    expect(ws.closeCallCount).toBe(1);

    const iter = sub[Symbol.asyncIterator]();
    const next = await iter.next();
    expect(next.done).toBe(true);

    client.close();
  });

  it("close() closes the socket", async () => {
    const client = makePreconfWsClient(TEST_URL);
    const subPromise = client.preconfSubscribe();
    await jest.advanceTimersByTimeAsync(0);
    respondToLatest(lastWs(), 1);
    await subPromise;

    const ws = lastWs();
    client.close();
    expect(ws.closeCallCount).toBeGreaterThan(0);
  });

  /** Subscribe and acknowledge on the socket the subscription opened. */
  const subscribeWith = async (
    client: ReturnType<typeof makePreconfWsClient>,
    id: number,
    filter?: Parameters<typeof client.preconfSubscribe>[0]
  ) => {
    const promise = client.preconfSubscribe(filter);
    await jest.advanceTimersByTimeAsync(0);
    const ws = lastWs();
    respondToLatest(ws, id);
    return { sub: await promise, ws };
  };

  it("sends the filter as the first param", async () => {
    const client = makePreconfWsClient(TEST_URL);
    const filter = {
      includeSource: ["helius" as const],
      failed: false,
      regionInclude: ["ewr" as const, "fra" as const],
      accountInclude: ["9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM"],
      instructions: [
        {
          programId: "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P",
          memcmp: [
            { offset: 0, bytes: "66063d1201daebea", encoding: "hex" as const },
          ],
        },
      ],
    };
    const { ws } = await subscribeWith(client, 7, filter);

    expect(JSON.parse(ws.sent[0])).toEqual({
      jsonrpc: "2.0",
      id: 1,
      method: "preconfSubscribe",
      params: [filter],
    });
    client.close();
  });

  it("rejects with the server's error for an invalid filter", async () => {
    const client = makePreconfWsClient(TEST_URL);
    const promise = client.preconfSubscribe({
      regionInclude: ["xyz" as never],
    });
    await jest.advanceTimersByTimeAsync(0);
    const ws = lastWs();
    ws._receiveJson({
      jsonrpc: "2.0",
      id: 1,
      error: { code: -32602, message: "invalid region code: xyz" },
    });

    await expect(promise).rejects.toMatchObject({
      message: "invalid region code: xyz",
      code: -32602,
    });
    expect(ws.closeCallCount).toBe(1);
    client.close();
  });

  it("gives each subscription its own connection so frames reach the right one", async () => {
    const client = makePreconfWsClient(TEST_URL);
    const a = await subscribeWith(client, 1, { includeBam: false });
    const b = await subscribeWith(client, 2, { failed: true });
    expect(a.ws).not.toBe(b.ws);

    a.ws._receiveBinary(buildFrame(10n, 0n, buildTxBytes()));
    b.ws._receiveBinary(buildFrame(20n, 0n, buildTxBytes()));

    expect((await a.sub[Symbol.asyncIterator]().next()).value.slot).toBe(10n);
    expect((await b.sub[Symbol.asyncIterator]().next()).value.slot).toBe(20n);
    client.close();
  });

  it("preconfUnsubscribe(id) stops that subscription only", async () => {
    const client = makePreconfWsClient(TEST_URL);
    const a = await subscribeWith(client, 1);
    const b = await subscribeWith(client, 2);

    await expect(client.preconfUnsubscribe(1)).resolves.toBe(true);
    expect(a.ws.closeCallCount).toBe(1);
    expect(b.ws.closeCallCount).toBe(0);

    await expect(client.preconfUnsubscribe(404)).resolves.toBe(false);
    client.close();
  });

  it("unsubscribe closes right away and leaves no timers behind", async () => {
    const client = makePreconfWsClient(TEST_URL);
    const { sub, ws } = await subscribeWith(client, 3);

    await expect(sub.unsubscribe()).resolves.toBe(true);
    expect(ws.sent).toHaveLength(1); // Only the subscribe; the close does the rest
    expect(ws.closeCallCount).toBe(1);
    expect(jest.getTimerCount()).toBe(0); // Nothing left to keep Node alive
    client.close();
  });

  it("close() also closes a subscribe still waiting for its ack", async () => {
    const client = makePreconfWsClient(TEST_URL);
    const promise = client.preconfSubscribe();
    await jest.advanceTimersByTimeAsync(0);
    const ws = lastWs();

    client.close();
    await expect(promise).rejects.toThrow(/closed/);
    expect(ws.closeCallCount).toBe(1);
  });

  it("fails the stream when the connection drops", async () => {
    const client = makePreconfWsClient(TEST_URL);
    const { sub, ws } = await subscribeWith(client, 4);
    ws.readyState = MockWebSocket.CLOSED;
    ws.onclose?.();

    await expect(sub[Symbol.asyncIterator]().next()).rejects.toThrow(
      /closed unexpectedly/
    );
    client.close();
  });

  it("unsubscribes when a for-await loop exits early", async () => {
    const client = makePreconfWsClient(TEST_URL);
    const { sub, ws } = await subscribeWith(client, 6);
    ws._receiveBinary(buildFrame(1n, 0n, buildTxBytes()));

    for await (const event of sub) {
      expect(event.slot).toBe(1n);
      break;
    }

    expect(ws.closeCallCount).toBe(1);
    client.close();
  });

  it("resolves false for an unsubscribe of a subscription that already ended", async () => {
    const client = makePreconfWsClient(TEST_URL);
    const { sub, ws } = await subscribeWith(client, 8);

    const [first, second] = await Promise.all([
      sub.unsubscribe(),
      client.preconfUnsubscribe(8),
    ]);
    expect([first, second]).toEqual([true, false]);
    expect(ws.closeCallCount).toBe(1);
    client.close();
  });

  it("ends cleanly when a close event follows an unsubscribe", async () => {
    const client = makePreconfWsClient(TEST_URL);
    const { sub, ws } = await subscribeWith(client, 9);
    const it = sub[Symbol.asyncIterator]();

    await sub.unsubscribe();
    ws.onclose?.(); // The close event arrives after the stream already ended

    await expect(it.next()).resolves.toEqual({ value: undefined, done: true });
    client.close();
  });

  it("times out a subscribe that is never acknowledged", async () => {
    const client = makePreconfWsClient(TEST_URL);
    const promise = client.preconfSubscribe();
    const assertion = expect(promise).rejects.toThrow(
      "preconfSubscribe timed out"
    );
    await jest.advanceTimersByTimeAsync(10_000);
    await assertion;
    expect(lastWs().closeCallCount).toBe(1);
    client.close();
  });

  it("throws rather than guess when several live subscriptions report one id", async () => {
    const client = makePreconfWsClient(TEST_URL);
    const a = await subscribeWith(client, 1);
    const b = await subscribeWith(client, 1);

    await expect(client.preconfUnsubscribe(1)).rejects.toThrow(
      /matches 2 subscriptions/
    );
    expect(a.ws.closeCallCount + b.ws.closeCallCount).toBe(0);

    // The handle always targets its own connection
    await expect(b.sub.unsubscribe()).resolves.toBe(true);
    expect(a.ws.closeCallCount).toBe(0);
    expect(b.ws.closeCallCount).toBe(1);
    client.close();
  });

  it("rejects a consumer parked on next() when the connection drops", async () => {
    const client = makePreconfWsClient(TEST_URL);
    const { sub, ws } = await subscribeWith(client, 2);
    const parked = sub[Symbol.asyncIterator]().next(); // Waiting for a frame

    ws.readyState = MockWebSocket.CLOSED;
    ws.onclose?.();
    await expect(parked).rejects.toThrow(/closed unexpectedly/);
    client.close();
  });

  it("settles every concurrent consumer", async () => {
    const client = makePreconfWsClient(TEST_URL);
    const { sub, ws } = await subscribeWith(client, 2);
    const first = sub[Symbol.asyncIterator]().next();
    const second = sub[Symbol.asyncIterator]().next();

    ws._receiveBinary(buildFrame(1n, 0n, buildTxBytes()));
    ws._receiveBinary(buildFrame(2n, 0n, buildTxBytes()));
    expect((await first).value.slot).toBe(1n);
    expect((await second).value.slot).toBe(2n);

    const third = sub[Symbol.asyncIterator]().next();
    const fourth = sub[Symbol.asyncIterator]().next();
    client.close();
    await expect(third).resolves.toEqual({ value: undefined, done: true });
    await expect(fourth).resolves.toEqual({ value: undefined, done: true });
  });

  it.each([
    ["no result", { jsonrpc: "2.0", id: 1 }],
    ["a null result", { jsonrpc: "2.0", id: 1, result: null }],
    ["a string result", { jsonrpc: "2.0", id: 1, result: "24040" }],
  ])("rejects and closes on an ack with %s", async (_label, ack) => {
    const client = makePreconfWsClient(TEST_URL);
    const promise = client.preconfSubscribe();
    await jest.advanceTimersByTimeAsync(0);
    const ws = lastWs();
    ws._receiveJson(ack);

    await expect(promise).rejects.toThrow(
      "preconfSubscribe returned no subscription id"
    );
    expect(ws.closeCallCount).toBe(1); // Nothing left billing
    client.close();
  });

  it("routes an id:null error to the pending subscribe", async () => {
    const client = makePreconfWsClient(TEST_URL);
    const promise = client.preconfSubscribe();
    await jest.advanceTimersByTimeAsync(0);
    lastWs()._receiveJson({
      jsonrpc: "2.0",
      id: null,
      error: { code: -32005, message: "rate limited" },
    });
    await expect(promise).rejects.toMatchObject({
      message: "rate limited",
      code: -32005,
    });
    client.close();
  });

  it("rejects an unserializable filter without opening a connection", async () => {
    const client = makePreconfWsClient(TEST_URL);
    const promise = client.preconfSubscribe({
      instructions: [{ programId: "P", dataSize: 8n as unknown as number }],
    });
    await expect(promise).rejects.toThrow(/BigInt/);
    expect(mockInstances).toHaveLength(0);
    client.close();
  });

  it("sends the filter as it was when subscribe was called", async () => {
    const client = makePreconfWsClient(TEST_URL);
    const filter = { accountInclude: ["A"] };
    const promise = client.preconfSubscribe(filter);
    filter.accountInclude = []; // Reused or reset before the socket opens
    await jest.advanceTimersByTimeAsync(0);
    const ws = lastWs();
    expect(JSON.parse(ws.sent[0]).params).toEqual([{ accountInclude: ["A"] }]);
    respondToLatest(ws, 1);
    await promise;
    client.close();
  });

  it("drops buffered notifications on unsubscribe", async () => {
    const client = makePreconfWsClient(TEST_URL);
    const { sub, ws } = await subscribeWith(client, 2);
    ws._receiveBinary(buildFrame(1n, 0n, buildTxBytes()));

    await sub.unsubscribe();
    await expect(sub[Symbol.asyncIterator]().next()).resolves.toEqual({
      value: undefined,
      done: true,
    });
    client.close();
  });

  it("keeps buffered notifications readable after a connection error", async () => {
    const client = makePreconfWsClient(TEST_URL);
    const { sub, ws } = await subscribeWith(client, 2);
    ws._receiveBinary(buildFrame(7n, 0n, buildTxBytes()));
    ws.readyState = MockWebSocket.CLOSED;
    ws.onclose?.();

    const it = sub[Symbol.asyncIterator]();
    expect((await it.next()).value.slot).toBe(7n);
    await expect(it.next()).rejects.toThrow(/closed unexpectedly/);
    client.close();
  });

  it("falls back to a JSON-RPC ping when the socket has no ping()", async () => {
    const client = makePreconfWsClient(TEST_URL);
    const { ws } = await subscribeWith(client, 2);
    await jest.advanceTimersByTimeAsync(30_000);
    expect(JSON.parse(ws.sent[ws.sent.length - 1])).toEqual({
      jsonrpc: "2.0",
      id: 0,
      method: "ping",
    });
    client.close();
  });

  it("ignores non-object JSON frames", async () => {
    const client = makePreconfWsClient(TEST_URL);
    const promise = client.preconfSubscribe();
    await jest.advanceTimersByTimeAsync(0);
    const ws = lastWs();
    ws.onmessage?.({ data: "null" }); // Must not throw
    respondToLatest(ws, 3);
    await expect(promise).resolves.toMatchObject({ subscriptionId: 3 });
    client.close();
  });

  it("times out a subscribe whose handshake never completes", async () => {
    const client = makePreconfWsClient(TEST_URL);
    const promise = client.preconfSubscribe();
    const ws = lastWs();
    ws.onopen = null; // Drop the open event before the mock fires it
    const assertion = expect(promise).rejects.toThrow(
      "preconfSubscribe timed out"
    );
    await jest.advanceTimersByTimeAsync(10_000);
    await assertion;
    expect(ws.sent).toHaveLength(0);
    expect(ws.closeCallCount).toBe(1);
    client.close();
  });

  it("uses an injected WebSocket implementation", async () => {
    const opened: string[] = [];
    class Injected extends MockWebSocket {
      constructor(url: string) {
        super(url);
        opened.push(url);
      }
    }
    const client = makePreconfWsClientForApiKey("k", { WebSocket: Injected });
    const promise = client.preconfSubscribe();
    await jest.advanceTimersByTimeAsync(0);
    respondToLatest(lastWs(), 1);
    await promise;
    expect(opened).toEqual([`${PRECONF_WEBSOCKET_URL}k`]);
    client.close();
  });

  it("explains how to supply a WebSocket when none is available", async () => {
    const saved = (globalThis as { WebSocket?: unknown }).WebSocket;
    delete (globalThis as { WebSocket?: unknown }).WebSocket;
    try {
      await expect(
        makePreconfWsClient(TEST_URL).preconfSubscribe()
      ).rejects.toThrow(/pass `WebSocket` from the `ws` package/);
    } finally {
      (globalThis as { WebSocket?: unknown }).WebSocket = saved;
    }
  });

  describe("getPreConfCoverage", () => {
    const coverage = {
      networkSharePercent: 45.84,
      coverageByRegion: { fra: 0.27, ams: 0.21 },
    };
    const fetchMock = jest.fn();

    beforeEach(() => {
      fetchMock.mockReset();
      (globalThis as any).fetch = fetchMock;
    });

    it("POSTs the JSON-RPC method over HTTPS to the subscription host", async () => {
      fetchMock.mockResolvedValue({
        ok: true,
        json: async () => ({ jsonrpc: "2.0", id: 1, result: coverage }),
      });

      const client = makePreconfWsClientForApiKey("abc123");
      await expect(client.getPreConfCoverage()).resolves.toEqual(coverage);

      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe("https://beta.helius-rpc.com/?api-key=abc123");
      expect(init.method).toBe("POST");
      expect(init.headers["User-Agent"]).toMatch(/^helius-node-sdk\//);
      expect(JSON.parse(init.body)).toEqual({
        jsonrpc: "2.0",
        id: 1,
        method: "getPreConfCoverage",
      });
    });

    it("rewrites an upper-case WSS scheme to HTTPS", async () => {
      fetchMock.mockResolvedValue({
        ok: true,
        json: async () => ({ jsonrpc: "2.0", id: 1, result: coverage }),
      });
      await makePreconfWsClient(
        "WSS://beta.helius-rpc.com/?api-key=k"
      ).getPreConfCoverage();
      expect(fetchMock.mock.calls[0][0]).toBe(
        "https://beta.helius-rpc.com/?api-key=k"
      );
    });

    it("reads the message from a JSON error body", async () => {
      fetchMock.mockResolvedValue({
        ok: false,
        status: 401,
        statusText: "Unauthorized",
        text: async () =>
          JSON.stringify({
            jsonrpc: "2.0",
            error: { code: -32401, message: "invalid api key provided" },
          }),
      });
      await expect(
        makePreconfWsClient(TEST_URL).getPreConfCoverage()
      ).rejects.toThrow(
        "getPreConfCoverage HTTP 401: invalid api key provided"
      );
    });

    it("throws on an HTTP error", async () => {
      fetchMock.mockResolvedValue({
        ok: false,
        status: 401,
        text: async () => "Unauthorized",
      });
      await expect(
        makePreconfWsClient(TEST_URL).getPreConfCoverage()
      ).rejects.toThrow("getPreConfCoverage HTTP 401: Unauthorized");
    });

    it("throws on a JSON-RPC error", async () => {
      fetchMock.mockResolvedValue({
        ok: true,
        json: async () => ({
          jsonrpc: "2.0",
          id: 1,
          error: { code: -32601, message: "Method not found" },
        }),
      });
      await expect(
        makePreconfWsClient(TEST_URL).getPreConfCoverage()
      ).rejects.toMatchObject({ message: "Method not found", code: -32601 });
    });
  });

  it("unexpected close rejects a for-await loop waiting for the next notification", async () => {
    const client = makePreconfWsClient(TEST_URL);
    const subPromise = client.preconfSubscribe();
    await jest.advanceTimersByTimeAsync(0);
    respondToLatest(lastWs(), 1);
    const sub = await subPromise;

    const ws = lastWs();
    const slots: bigint[] = [];
    const consume = (async () => {
      for await (const notif of sub) slots.push(notif.slot);
    })();

    ws._receiveBinary(buildFrame(100n, 0n, buildTxBytes()));
    // Let the loop take slot 100 and wait in next() again
    await jest.advanceTimersByTimeAsync(0);

    // Server drops the connection; the client never called close()
    ws.onclose!();

    await expect(consume).rejects.toThrow(
      "Pre Confirmations WebSocket connection closed unexpectedly"
    );
    expect(slots).toEqual([100n]);
  });

  it("makePreconfWsClientForApiKey connects to the Gatekeeper endpoint", async () => {
    const client = makePreconfWsClientForApiKey("abc123");
    const subPromise = client.preconfSubscribe();
    await jest.advanceTimersByTimeAsync(0);
    respondToLatest(lastWs(), 1);
    await subPromise;

    expect(lastWs().url).toBe(`${PRECONF_WEBSOCKET_URL}abc123`);
    expect(lastWs().url).toBe("wss://beta.helius-rpc.com/?api-key=abc123");

    client.close();
  });
});

// Recorded on edgenet (solana-core 5.0.0-alpha.2), from the SolPQ compat set:
// https://github.com/0xNyk/solana-pq-readiness/blob/main/compat/wires.json (MIT).
// One ML-DSA-44 signer and one Ed25519 signer, 4,013 bytes, message 214 bytes.
const V2_WIRE_BASE64 =
  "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";

describe("decodePreconfFrame v2 transactions (SIMD-0759)", () => {
  const wire = new Uint8Array(Buffer.from(V2_WIRE_BASE64, "base64"));
  const MESSAGE_BYTES = 214;
  const ML_DSA_44_SIGNER_BYTES = 3734;
  const frame = (txBytes: Uint8Array = wire): Uint8Array =>
    buildFrame(11n, 3n, txBytes, PreconfStatus.Success);

  it("decodes a v2 wire with ML-DSA-44 and Ed25519 typed signatures", () => {
    const notif = decodePreconfFrame(frame());
    expect(notif.version).toBe(1);
    expect(notif.slot).toBe(11n);
    expect(notif.transactionIndex).toBe(3n);
    expect(notif.status).toBe(PreconfStatus.Success);
    expect(notif.transactionBytes).toEqual(wire);
    expect(notif.transaction.messageBytes).toHaveLength(MESSAGE_BYTES);
    expect(notif.transaction.messageBytes[0]).toBe(0x82);
    expect(notif.typedSignatures).toHaveLength(2);
    const [mlDsa, ed25519] = notif.typedSignatures!;
    expect(mlDsa.scheme).toBe(PreconfV2Scheme.MlDsa44);
    expect(mlDsa.bump).toBe(252);
    expect(mlDsa.publicKey).toHaveLength(1312);
    expect(mlDsa.signature).toHaveLength(2420);
    expect(ed25519.scheme).toBe(PreconfV2Scheme.Ed25519);
    expect(ed25519.bump).toBeNull();
    expect(ed25519.publicKey).toBeNull();
    expect(ed25519.signature).toHaveLength(64);
  });

  it("keys signatures by the message signer addresses in signer order", () => {
    const notif = decodePreconfFrame(frame());
    const firstAddress = bs58.encode(wire.subarray(42, 74));
    const secondAddress = bs58.encode(wire.subarray(74, 106));
    expect(Object.keys(notif.transaction.signatures)).toEqual([
      firstAddress,
      secondAddress,
    ]);
    expect(notif.transaction.signatures[firstAddress as Address]).toHaveLength(
      2420
    );
    expect(notif.transaction.signatures[secondAddress as Address]).toHaveLength(
      64
    );
    expect(notif.transaction.signatures[firstAddress as Address]).toEqual(
      notif.typedSignatures![0].signature
    );
  });

  it("leaves typedSignatures undefined for legacy, v0 and v1 payloads", () => {
    const notif = decodePreconfFrame(buildFrame(1n, 0n, buildTxBytes()));
    expect(notif.typedSignatures).toBeUndefined();
  });

  it("reports an all-zero v2 signature as null, like kit does", () => {
    const mutated = Uint8Array.from(wire);
    const ed25519SignatureOffset = MESSAGE_BYTES + ML_DSA_44_SIGNER_BYTES + 1;
    mutated.fill(0, ed25519SignatureOffset, ed25519SignatureOffset + 64);
    const notif = decodePreconfFrame(frame(mutated));
    const secondAddress = bs58.encode(wire.subarray(74, 106));
    expect(notif.transaction.signatures[secondAddress as Address]).toBeNull();
  });

  it("throws on a truncated v2 typed signature", () => {
    const truncated = wire.subarray(0, wire.length - 1);
    expect(() => decodePreconfFrame(frame(truncated))).toThrow(
      /v2 transaction ends while reading typed signature/
    );
  });

  it("throws on an unsupported v2 typed signature scheme", () => {
    const mutated = Uint8Array.from(wire);
    mutated[MESSAGE_BYTES] = 0x02;
    expect(() => decodePreconfFrame(frame(mutated))).toThrow(
      /unsupported typed signature scheme 0x02/
    );
  });

  it("throws on trailing bytes after the v2 typed signatures", () => {
    const longer = new Uint8Array(wire.length + 1);
    longer.set(wire);
    expect(() => decodePreconfFrame(frame(longer))).toThrow(
      /bytes follow the v2 typed signatures/
    );
  });
});
