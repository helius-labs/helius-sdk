import {
  address,
  type Address,
  type Instruction,
  type TransactionSigner,
  generateKeyPairSigner,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
  getTransactionMessageHeapSize,
  getTransactionMessageLoadedAccountsDataSizeLimit,
  getTransactionMessageSize,
} from "@solana/kit";
import { MAX_LOADED_ACCOUNTS_DATA_SIZE_BYTES } from "../validateTxMessage.js";
import {
  getRequestHeapFrameInstruction,
  getSetComputeUnitLimitInstruction,
  getSetComputeUnitPriceInstruction,
} from "@solana-program/compute-budget";

// Mocks for @solana/kit bits used by createSmartTransaction
// We only override what the SUT uses: sign + base64 encoder
// Everything else falls back to the real module
const mockSign = jest.fn(async (msg: any) => ({ signed: true, msg }));
const mockBase64 = jest.fn();

jest.mock("@solana/kit", () => {
  const actual = jest.requireActual("@solana/kit");
  return {
    ...actual,
    // SUT calls sign(msg) and getBase64(signedTx): we stub that exact shape
    signTransactionMessageWithSigners: (msg: any) => mockSign(msg),
    getBase64EncodedWireTransaction: (tx: any) => mockBase64(tx),
  };
});

import { makeCreateSmartTransaction } from "../createSmartTransaction.js";
import { makeGetComputeUnits } from "../getComputeUnits.js";
import type { CreateSmartTxDeps } from "../types.js";

// Minimal no-op instruction that satisfies @solana/kit’s shape
const makeNoopIx = (program: Address): Instruction<string, readonly any[]> => ({
  programAddress: program,
  accounts: [],
  data: new Uint8Array(),
});

// Extract program addresses from a compilable message
const programAddrs = (msg: any): string[] =>
  (msg.instructions ?? []).map((ix: any) => ix.programAddress);

// Dummy signer (no private key needed because we stub signing)
const feePayerSigner: TransactionSigner<string> = {
  address: address("FEEoAYErFEEPAYeR111111111111111111111111111"),
} as any;

const CB_ADDR = getSetComputeUnitLimitInstruction({ units: 1 }).programAddress;

const lifetimeA = {
  blockhash: "HyPerSpAceHashAaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as any,
  lastValidBlockHeight: 123n,
};

const lifetimeB = {
  blockhash: "HyPerSpAceHashBbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" as any,
  lastValidBlockHeight: 456n,
};

describe("createSmartTransaction Tests", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("Builds, signs, estimates, caps fees, fetches one blockhash, and prepends compute-budget ixs", async () => {
    const sendLatest = jest.fn().mockResolvedValue({ value: lifetimeB });
    const getLatestBlockhash = jest.fn().mockReturnValue({ send: sendLatest });

    const raw: any = { getLatestBlockhash };

    const getComputeUnits = jest.fn().mockResolvedValue(42_000);

    const getPriorityFeeEstimate = jest
      .fn()
      .mockResolvedValue({ priorityFeeEstimate: 10_000 });

    mockBase64
      .mockReturnValueOnce("BASE64_DRAFT_TX")
      .mockReturnValueOnce("BASE64_FINAL_TX");

    const { create } = makeCreateSmartTransaction({
      raw,
      getComputeUnits,
      getPriorityFeeEstimate,
    });

    const userIx = makeNoopIx(address("11111111111111111111111111111111"));
    const userSuppliedBudgetIx = getSetComputeUnitPriceInstruction({
      microLamports: 999,
    });
    const instructions = [userIx, userSuppliedBudgetIx];

    const result = await create({
      signers: [feePayerSigner],
      instructions,
      version: 0,
      commitment: "confirmed",
      priorityFeeCap: 7_000, // Cap below recommendation → should clamp
    });

    // Only the final transaction's blockhash is fetched; the draft uses a placeholder
    expect(getLatestBlockhash).toHaveBeenCalledTimes(1);
    expect(sendLatest).toHaveBeenCalledTimes(1);
    expect(getComputeUnits).toHaveBeenCalledTimes(1);
    expect(getComputeUnits.mock.calls[0][0].lifetimeConstraint.blockhash).toBe(
      "11111111111111111111111111111111"
    );

    // Only the final transaction is signed; the fee API gets the draft compiled
    // but unsigned
    expect(mockSign).toHaveBeenCalledTimes(1);
    expect(mockSign.mock.calls[0][0].lifetimeConstraint).toEqual(lifetimeB);
    const draftWire = mockBase64.mock.calls[0][0];
    expect(draftWire.messageBytes).toBeInstanceOf(Uint8Array);
    expect(Object.values(draftWire.signatures)).toEqual([null]);
    expect(getPriorityFeeEstimate).toHaveBeenCalledWith({
      transaction: "BASE64_DRAFT_TX",
      options: { transactionEncoding: "base64", recommended: true },
    });
    expect(result.priorityFee).toBe(7_000);

    const addrs = programAddrs(result.message);
    expect(addrs.length).toBe(1 /* user ix */ + 2 /* our CB ixs */);
    expect(addrs[0]).toBe(CB_ADDR); // Price
    expect(addrs[1]).toBe(CB_ADDR); // Limit
    expect(addrs[2]).toBe(userIx.programAddress); // User's ix

    // Lifetime is the fetched blockhash, not the draft placeholder
    expect(result.lifetime).toEqual(lifetimeB);
    expect((result.message as any).lifetimeConstraint).toEqual(lifetimeB);

    // Final is signed and encoded to base64 returned to caller
    expect(result.base64).toBe("BASE64_FINAL_TX");
    expect(result.units).toBe(42_000);
  });

  it.each(["legacy", 0] as const)(
    "Requests enough compute units for every instruction it sends on version %s",
    async (version) => {
      // Native programs, ComputeBudget included, use 150 CUs per instruction
      const CUS_PER_IX = 150;
      let simulatedOrder: (number | undefined)[] = [];
      const simulateTransaction = jest.fn((wire: string) => {
        const { messageBytes } = getTransactionDecoder().decode(
          getBase64Encoder().encode(wire)
        );
        const decoded =
          getCompiledTransactionMessageDecoder().decode(messageBytes);
        if (decoded.version === 1) throw new Error("Expected legacy or v0");
        const { instructions } = decoded;
        simulatedOrder = instructions.map((ix) => ix.data?.[0]);
        const unitsConsumed = BigInt(instructions.length * CUS_PER_IX);

        return {
          send: async () => ({ value: { err: null, unitsConsumed } }),
        };
      });
      const raw: any = {
        getLatestBlockhash: () => ({
          send: async () => ({ value: lifetimeB }),
        }),
        simulateTransaction,
      };
      const { create } = makeCreateSmartTransaction({
        raw,
        getComputeUnits: makeGetComputeUnits(raw),
        getPriorityFeeEstimate: jest
          .fn()
          .mockResolvedValue({ priorityFeeEstimate: 1_000 }),
      });

      // The 10% buffer hides a missing instruction above this range, and the
      // 1,000 CU floor hides it below
      for (const count of [5, 6, 7, 8]) {
        const { message, units } = await create({
          signers: [feePayerSigner],
          instructions: Array.from({ length: count }, () =>
            makeNoopIx(address("11111111111111111111111111111111"))
          ),
          version,
        });

        // Compare instruction discriminators, ignoring the estimated values.
        expect(simulatedOrder).toEqual(
          message.instructions.map((ix) => ix.data?.[0])
        );
        const needed = message.instructions.length * CUS_PER_IX;
        expect(units).toBeGreaterThanOrEqual(needed);
      }
    }
  );

  describe("request scheduling", () => {
    // A promise plus the handles to settle it from the test
    const deferred = <T>() => {
      let resolve!: (v: T) => void;
      let reject!: (e: unknown) => void;
      const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      return { promise, resolve, reject };
    };

    // Lets every already-queued continuation run
    const flush = () => new Promise((r) => setImmediate(r));

    const setup = () => {
      const blockhash = deferred<{ value: typeof lifetimeB }>();
      const units = deferred<number>();
      const fee = deferred<{ priorityFeeEstimate?: number }>();

      const raw: any = {
        getLatestBlockhash: jest
          .fn()
          .mockReturnValue({ send: () => blockhash.promise }),
      };
      const getComputeUnits = jest.fn(() => units.promise);
      const getPriorityFeeEstimate = jest.fn(() => fee.promise);

      const { create } = makeCreateSmartTransaction({
        raw,
        getComputeUnits,
        getPriorityFeeEstimate,
      });

      return {
        create,
        raw,
        getComputeUnits,
        getPriorityFeeEstimate,
        blockhash,
        units,
        fee,
      };
    };

    const ix = () => makeNoopIx(address("11111111111111111111111111111111"));

    it.each(["legacy", 0, 1] as const)(
      "starts the simulation, fee estimate, and blockhash fetch together on version %s",
      async (version) => {
        const s = setup();
        mockBase64.mockReturnValue("BASE64_TX");

        const pending = s.create({
          signers: [feePayerSigner],
          instructions: [ix()],
          version,
        });

        await flush();

        // All three are in flight before any has answered, and nothing has
        // been signed yet
        expect(s.getComputeUnits).toHaveBeenCalledTimes(1);
        expect(s.getPriorityFeeEstimate).toHaveBeenCalledTimes(1);
        expect(s.raw.getLatestBlockhash).toHaveBeenCalledTimes(1);
        expect(mockSign).not.toHaveBeenCalled();

        s.units.resolve(42_000);
        s.fee.resolve({ priorityFeeEstimate: 10_000 });
        s.blockhash.resolve({ value: lifetimeB });

        await expect(pending).resolves.toMatchObject({
          units: 42_000,
          lifetime: lifetimeB,
        });
        // One signature per build: the final transaction's
        expect(mockSign).toHaveBeenCalledTimes(1);
      }
    );

    it("never asks for a signature when simulation fails", async () => {
      const s = setup();
      mockBase64.mockReturnValue("BASE64_TX");

      const pending = s.create({
        signers: [feePayerSigner],
        instructions: [ix()],
        version: 0,
      });

      s.units.reject(new Error("simulation failed"));
      s.fee.resolve({ priorityFeeEstimate: 10_000 });
      s.blockhash.resolve({ value: lifetimeB });

      await expect(pending).rejects.toThrow("simulation failed");
      expect(mockSign).not.toHaveBeenCalled();
    });

    it("fails as soon as simulation fails, without waiting on the other requests", async () => {
      const s = setup();
      const pending = s.create({
        signers: [feePayerSigner],
        instructions: [ix()],
        version: 1,
      });

      // The fee estimate and blockhash never answer
      s.units.reject(new Error("simulation failed"));

      await expect(pending).rejects.toThrow("simulation failed");
    });

    describe("unhandled rejections", () => {
      const unhandled = jest.fn();
      beforeEach(() => {
        unhandled.mockReset();
        process.on("unhandledRejection", unhandled);
      });
      afterEach(() => {
        process.off("unhandledRejection", unhandled);
      });

      it("leaves none when the fee estimate fails while simulation is in flight", async () => {
        const s = setup();
        const pending = s.create({
          signers: [feePayerSigner],
          instructions: [ix()],
          version: 1,
        });

        s.fee.reject(new Error("fee API down"));
        s.blockhash.resolve({ value: lifetimeB });
        await flush();
        await flush();
        s.units.resolve(42_000);

        await expect(pending).rejects.toThrow("fee API down");
        await flush();
        expect(unhandled).not.toHaveBeenCalled();
      });

      it("leaves none when a dependency throws synchronously after a request started", async () => {
        const blockhash = deferred<{ value: typeof lifetimeB }>();
        const { create } = makeCreateSmartTransaction({
          raw: {
            getLatestBlockhash: () => ({ send: () => blockhash.promise }),
          } as any,
          getComputeUnits: () => {
            throw new Error("estimator misconfigured");
          },
          getPriorityFeeEstimate: jest.fn(),
        });

        await expect(
          create({
            signers: [feePayerSigner],
            instructions: [ix()],
            version: 1,
          })
        ).rejects.toThrow("estimator misconfigured");

        // The blockhash request already went out; its failure must be handled
        blockhash.reject(new Error("blockhash unavailable"));
        await flush();
        await flush();
        expect(unhandled).not.toHaveBeenCalled();
      });
    });

    it("reports a simulation failure over a fee failure that happened first", async () => {
      const s = setup();
      const pending = s.create({
        signers: [feePayerSigner],
        instructions: [ix()],
        version: 1,
      });

      s.fee.reject(new Error("fee API down"));
      s.blockhash.resolve({ value: lifetimeB });
      await flush();
      s.units.reject(new Error("simulation failed"));

      await expect(pending).rejects.toThrow("simulation failed");
    });

    it("surfaces a blockhash failure when the estimates succeed", async () => {
      const s = setup();
      const pending = s.create({
        signers: [feePayerSigner],
        instructions: [ix()],
        version: 1,
      });

      s.units.resolve(42_000);
      s.fee.resolve({ priorityFeeEstimate: 10_000 });
      s.blockhash.reject(new Error("blockhash unavailable"));

      await expect(pending).rejects.toThrow("blockhash unavailable");
    });
  });

  it("Resolves fee payer override given as Address to the matching signer", async () => {
    const sendOnce = jest.fn().mockResolvedValue({ value: lifetimeA });
    const raw: any = {
      getLatestBlockhash: jest.fn().mockReturnValue({ send: sendOnce }),
    };
    const getComputeUnits = jest.fn().mockResolvedValue(1_000);
    const getPriorityFeeEstimate = jest
      .fn()
      .mockResolvedValue({ priorityFeeEstimate: 500 });

    const { create } = makeCreateSmartTransaction({
      raw,
      getComputeUnits,
      getPriorityFeeEstimate,
    });

    const altSigner = await generateKeyPairSigner();

    const result = await create({
      signers: [altSigner],
      feePayer: altSigner.address,
      instructions: [makeNoopIx(address("11111111111111111111111111111111"))],
    });

    const addrs = programAddrs(result.message);
    expect(addrs.length).toBe(3); // 2 CB + 1 user
  });

  it("Carries the compute budget in the header config on version 1, emitting no compute-budget ixs", async () => {
    const sendOnce = jest.fn().mockResolvedValue({ value: lifetimeA });
    const raw: any = {
      getLatestBlockhash: jest.fn().mockReturnValue({ send: sendOnce }),
    };
    const getComputeUnits = jest.fn().mockResolvedValue(42_000);
    const getPriorityFeeEstimate = jest
      .fn()
      .mockResolvedValue({ priorityFeeEstimate: 10_000 });

    const { create } = makeCreateSmartTransaction({
      raw,
      getComputeUnits,
      getPriorityFeeEstimate,
    });

    const userIx = makeNoopIx(address("11111111111111111111111111111111"));

    const result = await create({
      signers: [feePayerSigner],
      // A user-supplied compute-budget ix is still stripped: on v1 it would be
      // a no-op that costs bytes and CUs
      instructions: [
        userIx,
        getSetComputeUnitPriceInstruction({ microLamports: 999 }),
      ],
      version: 1,
    });

    const msg = result.message as any;

    expect(programAddrs(msg)).toEqual([userIx.programAddress]);
    expect(programAddrs(msg)).not.toContain(CB_ADDR);

    // 10_000 microLamports/CU * 42_000 CU = 420_000_000 microLamports = 420 lamports
    expect(msg.config).toEqual({
      computeUnitLimit: 42_000,
      // SIMD-0385: an absent field is a 0-byte budget that fails account
      // loading, so the SDK always writes the 64 MiB protocol maximum
      loadedAccountsDataSizeLimit: MAX_LOADED_ACCOUNTS_DATA_SIZE_BYTES,
      priorityFeeLamports: 420n,
    });
    expect(result.priorityFee).toBe(10_000);
    expect(result.priorityFeeLamports).toBe(420n);
  });

  it("Writes a caller-supplied loaded-accounts-data-size limit into the v1 header", async () => {
    const sendOnce = jest.fn().mockResolvedValue({ value: lifetimeA });
    const raw: any = {
      getLatestBlockhash: jest.fn().mockReturnValue({ send: sendOnce }),
    };

    const { create } = makeCreateSmartTransaction({
      raw,
      getComputeUnits: jest.fn().mockResolvedValue(42_000),
      getPriorityFeeEstimate: jest
        .fn()
        .mockResolvedValue({ priorityFeeEstimate: 10_000 }),
    });

    const result = await create({
      signers: [feePayerSigner],
      instructions: [makeNoopIx(address("11111111111111111111111111111111"))],
      version: 1,
      loadedAccountsDataSizeLimit: 512 * 1024,
    });

    expect(
      getTransactionMessageLoadedAccountsDataSizeLimit(result.message)
    ).toBe(512 * 1024);
  });

  it("Applies the data-size limit to the simulated draft, not just the final message", async () => {
    const sendOnce = jest.fn().mockResolvedValue({ value: lifetimeA });
    const raw: any = {
      getLatestBlockhash: jest.fn().mockReturnValue({ send: sendOnce }),
    };
    const getComputeUnits = jest.fn().mockResolvedValue(42_000);

    const { create } = makeCreateSmartTransaction({
      raw,
      getComputeUnits,
      getPriorityFeeEstimate: jest
        .fn()
        .mockResolvedValue({ priorityFeeEstimate: 10_000 }),
    });

    await create({
      signers: [feePayerSigner],
      instructions: [makeNoopIx(address("11111111111111111111111111111111"))],
      version: 1,
    });

    // Simulation performs account loading, so the draft must carry the same
    // budget the final message will — an absent v1 field is a 0-byte budget
    const draft = getComputeUnits.mock.calls[0][0];
    expect(getTransactionMessageLoadedAccountsDataSizeLimit(draft)).toBe(
      MAX_LOADED_ACCOUNTS_DATA_SIZE_BYTES
    );
  });

  it.each(["legacy", 0, 1] as const)(
    "Rejects duplicate RequestHeapFrame instructions before RPC or signing on version %s",
    async (version) => {
      const getLatestBlockhash = jest.fn().mockReturnValue({
        send: async () => ({ value: lifetimeA }),
      });
      const getComputeUnits = jest.fn().mockResolvedValue(42_000);
      const getPriorityFeeEstimate = jest
        .fn()
        .mockResolvedValue({ priorityFeeEstimate: 10_000 });
      const { create } = makeCreateSmartTransaction({
        raw: { getLatestBlockhash } as unknown as CreateSmartTxDeps["raw"],
        getComputeUnits,
        getPriorityFeeEstimate,
      });

      const heap = getRequestHeapFrameInstruction({ bytes: 64 * 1024 });
      const userIx = makeNoopIx(address("11111111111111111111111111111111"));
      for (const bytes of [64 * 1024, 256 * 1024]) {
        await expect(
          create({
            signers: [feePayerSigner],
            instructions: [
              heap,
              userIx,
              getRequestHeapFrameInstruction({ bytes }),
            ],
            version,
          })
        ).rejects.toThrow(/duplicate RequestHeapFrame/i);
      }
      expect(getLatestBlockhash).not.toHaveBeenCalled();
      expect(getComputeUnits).not.toHaveBeenCalled();
      expect(getPriorityFeeEstimate).not.toHaveBeenCalled();
      expect(mockSign).not.toHaveBeenCalled();

      // A different program can use the same instruction data.
      const { message } = await create({
        signers: [feePayerSigner],
        instructions: [heap, { ...userIx, data: heap.data }],
        version,
      });
      expect(programAddrs(message)).toContain(userIx.programAddress);
    }
  );

  it("Rejects an invalid loadedAccountsDataSizeLimit before any RPC round-trip", async () => {
    const sendOnce = jest.fn();
    const raw: any = {
      getLatestBlockhash: jest.fn().mockReturnValue({ send: sendOnce }),
    };

    const { create } = makeCreateSmartTransaction({
      raw,
      getComputeUnits: jest.fn(),
      getPriorityFeeEstimate: jest.fn(),
    });

    const args = {
      signers: [feePayerSigner],
      instructions: [makeNoopIx(address("11111111111111111111111111111111"))],
      version: 1,
    } as const;

    // 0 is the exact footgun the default exists to prevent
    await expect(
      create({ ...args, loadedAccountsDataSizeLimit: 0 })
    ).rejects.toThrow(/loadedAccountsDataSizeLimit/);
    // Above the protocol maximum and non-integers fail kit/runtime opaquely
    await expect(
      create({
        ...args,
        loadedAccountsDataSizeLimit: MAX_LOADED_ACCOUNTS_DATA_SIZE_BYTES + 1,
      })
    ).rejects.toThrow(/loadedAccountsDataSizeLimit/);
    await expect(
      create({ ...args, loadedAccountsDataSizeLimit: 1024.5 })
    ).rejects.toThrow(/loadedAccountsDataSizeLimit/);

    expect(raw.getLatestBlockhash).not.toHaveBeenCalled();
  });

  it("Emits the data-size-limit instruction on v0 only when explicitly requested", async () => {
    const sendOnce = jest.fn().mockResolvedValue({ value: lifetimeA });
    const raw: any = {
      getLatestBlockhash: jest.fn().mockReturnValue({ send: sendOnce }),
    };

    const { create } = makeCreateSmartTransaction({
      raw,
      getComputeUnits: jest.fn().mockResolvedValue(42_000),
      getPriorityFeeEstimate: jest
        .fn()
        .mockResolvedValue({ priorityFeeEstimate: 10_000 }),
    });

    const args = {
      signers: [feePayerSigner],
      instructions: [makeNoopIx(address("11111111111111111111111111111111"))],
      version: 0,
    } as const;

    const USER_PROGRAM = address("11111111111111111111111111111111");

    // Unset: v0 output is untouched (protocol default applies implicitly)
    const unset = await create({ ...args });
    expect(
      getTransactionMessageLoadedAccountsDataSizeLimit(unset.message)
    ).toBeUndefined();
    expect(programAddrs(unset.message)).toEqual([
      CB_ADDR, // Price
      CB_ADDR, // Limit
      USER_PROGRAM,
    ]);

    // Explicit: the corresponding ComputeBudget instruction is emitted,
    // and every compute-budget ix stays ahead of user instructions
    const explicit = await create({
      ...args,
      loadedAccountsDataSizeLimit: 512 * 1024,
    });
    expect(
      getTransactionMessageLoadedAccountsDataSizeLimit(explicit.message)
    ).toBe(512 * 1024);
    expect(programAddrs(explicit.message)).toEqual([
      CB_ADDR, // Price
      CB_ADDR, // Limit
      CB_ADDR, // Data-size limit
      USER_PROGRAM,
    ]);
  });

  it.each(["legacy", 0, 1] as const)(
    "Keeps a requested heap frame on version %s",
    async (version) => {
      const raw: any = {
        getLatestBlockhash: jest.fn().mockReturnValue({
          send: jest.fn().mockResolvedValue({ value: lifetimeA }),
        }),
      };
      const getComputeUnits = jest.fn().mockResolvedValue(42_000);

      const { create } = makeCreateSmartTransaction({
        raw,
        getComputeUnits,
        getPriorityFeeEstimate: jest
          .fn()
          .mockResolvedValue({ priorityFeeEstimate: 10_000 }),
      });

      const USER_PROGRAM = address("11111111111111111111111111111111");
      const { message } = await create({
        signers: [feePayerSigner],
        instructions: [
          getRequestHeapFrameInstruction({ bytes: 256 * 1024 }),
          makeNoopIx(USER_PROGRAM),
        ],
        version,
      });

      // Simulated with the heap the transaction will run with
      const [simulated] = getComputeUnits.mock.calls[0];
      expect(getTransactionMessageHeapSize(simulated)).toBe(256 * 1024);
      expect(getTransactionMessageHeapSize(message)).toBe(256 * 1024);

      // v1 carries it in the header, not as an instruction
      expect(programAddrs(message)).toEqual(
        version === 1
          ? [USER_PROGRAM]
          : [CB_ADDR, CB_ADDR, CB_ADDR, USER_PROGRAM]
      );
      expect(programAddrs(simulated)).toEqual(programAddrs(message));
    }
  );

  it("Reports the equivalent total lamport fee on legacy and v0", async () => {
    const sendOnce = jest.fn().mockResolvedValue({ value: lifetimeA });
    const raw: any = {
      getLatestBlockhash: jest.fn().mockReturnValue({ send: sendOnce }),
    };

    const { create } = makeCreateSmartTransaction({
      raw,
      getComputeUnits: jest.fn().mockResolvedValue(42_000),
      getPriorityFeeEstimate: jest
        .fn()
        .mockResolvedValue({ priorityFeeEstimate: 10_000 }),
    });

    const result = await create({
      signers: [feePayerSigner],
      instructions: [makeNoopIx(address("11111111111111111111111111111111"))],
      version: 0,
    });

    expect(result.priorityFeeLamports).toBe(420n);
    expect((result.message as any).config).toBeUndefined();
    expect(programAddrs(result.message)).toContain(CB_ADDR);
  });

  it("Rounds the total lamport fee up so the transaction never underpays", async () => {
    const sendOnce = jest.fn().mockResolvedValue({ value: lifetimeA });
    const raw: any = {
      getLatestBlockhash: jest.fn().mockReturnValue({ send: sendOnce }),
    };

    const { create } = makeCreateSmartTransaction({
      raw,
      // 1 microLamport/CU * 1_500 CU = 1_500 microLamports = 0.0015 lamports
      getComputeUnits: jest.fn().mockResolvedValue(1_500),
      getPriorityFeeEstimate: jest
        .fn()
        .mockResolvedValue({ priorityFeeEstimate: 1 }),
    });

    const result = await create({
      signers: [feePayerSigner],
      instructions: [makeNoopIx(address("11111111111111111111111111111111"))],
      version: 1,
    });

    expect(result.priorityFeeLamports).toBe(1n);
  });

  it("Clamps total spend to priorityFeeLamportsCap by lowering the per-CU rate", async () => {
    const sendOnce = jest.fn().mockResolvedValue({ value: lifetimeA });
    const raw: any = {
      getLatestBlockhash: jest.fn().mockReturnValue({ send: sendOnce }),
    };

    const { create } = makeCreateSmartTransaction({
      raw,
      getComputeUnits: jest.fn().mockResolvedValue(42_000),
      getPriorityFeeEstimate: jest
        .fn()
        .mockResolvedValue({ priorityFeeEstimate: 10_000 }),
    });

    const args = {
      signers: [feePayerSigner],
      instructions: [makeNoopIx(address("11111111111111111111111111111111"))],
      // Uncapped this would cost 420 lamports
      priorityFeeLamportsCap: 100,
    };

    const v1 = await create({ ...args, version: 1 });
    expect(v1.priorityFeeLamports).toBeLessThanOrEqual(100n);
    expect(v1.priorityFee).toBeLessThan(10_000);
    expect((v1.message as any).config.priorityFeeLamports).toBe(
      v1.priorityFeeLamports
    );

    // The cap constrains legacy/v0 too, by way of the per-CU rate
    const v0 = await create({ ...args, version: 0 });
    expect(v0.priorityFeeLamports).toBeLessThanOrEqual(100n);
    expect(v0.priorityFee).toBe(v1.priorityFee);
  });

  it("Applies priorityFeeCap before priorityFeeLamportsCap", async () => {
    const sendOnce = jest.fn().mockResolvedValue({ value: lifetimeA });
    const raw: any = {
      getLatestBlockhash: jest.fn().mockReturnValue({ send: sendOnce }),
    };

    const { create } = makeCreateSmartTransaction({
      raw,
      getComputeUnits: jest.fn().mockResolvedValue(42_000),
      getPriorityFeeEstimate: jest
        .fn()
        .mockResolvedValue({ priorityFeeEstimate: 10_000 }),
    });

    const result = await create({
      signers: [feePayerSigner],
      instructions: [makeNoopIx(address("11111111111111111111111111111111"))],
      version: 1,
      priorityFeeCap: 7_000,
      // 7_000 * 42_000 / 1e6 = 294 lamports, already under this cap
      priorityFeeLamportsCap: 1_000,
    });

    expect(result.priorityFee).toBe(7_000);
    expect(result.priorityFeeLamports).toBe(294n);
  });

  it("Prices v1 by account key, without signing a draft", async () => {
    const sendOnce = jest.fn().mockResolvedValue({ value: lifetimeA });
    const raw: any = {
      getLatestBlockhash: jest.fn().mockReturnValue({ send: sendOnce }),
    };
    const getPriorityFeeEstimate = jest
      .fn()
      .mockResolvedValue({ priorityFeeEstimate: 10_000 });

    const { create } = makeCreateSmartTransaction({
      raw,
      getComputeUnits: jest.fn().mockResolvedValue(42_000),
      getPriorityFeeEstimate,
    });

    await create({
      signers: [feePayerSigner],
      instructions: [makeNoopIx(address("11111111111111111111111111111111"))],
      version: 1,
    });

    const request = getPriorityFeeEstimate.mock.calls[0][0];

    // No serialized transaction, so the fee API never has to parse v1
    expect(request.transaction).toBeUndefined();
    expect(request.accountKeys).toEqual(
      expect.arrayContaining([
        feePayerSigner.address,
        "11111111111111111111111111111111",
      ])
    );

    // Only the final transaction is signed — one prompt, not two
    expect(mockSign).toHaveBeenCalledTimes(1);
  });

  it("Still prices legacy and v0 by serialized transaction", async () => {
    const sendOnce = jest.fn().mockResolvedValue({ value: lifetimeA });
    const raw: any = {
      getLatestBlockhash: jest.fn().mockReturnValue({ send: sendOnce }),
    };
    const getPriorityFeeEstimate = jest
      .fn()
      .mockResolvedValue({ priorityFeeEstimate: 10_000 });

    mockBase64.mockReturnValue("BASE64_DRAFT_TX");

    const { create } = makeCreateSmartTransaction({
      raw,
      getComputeUnits: jest.fn().mockResolvedValue(42_000),
      getPriorityFeeEstimate,
    });

    await create({
      signers: [feePayerSigner],
      instructions: [makeNoopIx(address("11111111111111111111111111111111"))],
      version: 0,
    });

    expect(getPriorityFeeEstimate).toHaveBeenCalledWith({
      transaction: "BASE64_DRAFT_TX",
      options: { transactionEncoding: "base64", recommended: true },
    });
  });

  it("Survives a fractional priorityFeeLamportsCap", async () => {
    const sendOnce = jest.fn().mockResolvedValue({ value: lifetimeA });
    const raw: any = {
      getLatestBlockhash: jest.fn().mockReturnValue({ send: sendOnce }),
    };

    const { create } = makeCreateSmartTransaction({
      raw,
      getComputeUnits: jest.fn().mockResolvedValue(42_000),
      getPriorityFeeEstimate: jest
        .fn()
        .mockResolvedValue({ priorityFeeEstimate: 10_000 }),
    });

    const result = await create({
      signers: [feePayerSigner],
      instructions: [makeNoopIx(address("11111111111111111111111111111111"))],
      version: 1,
      // A cap is easy to compute into a fraction
      priorityFeeLamportsCap: 100_000 / 3,
    });

    expect(result.priorityFeeLamports).toBeLessThanOrEqual(33_333n);
  });

  it("Rejects a lookup-table account on v1 before making any RPC calls", async () => {
    const getLatestBlockhash = jest.fn();
    const getComputeUnits = jest.fn();
    const getPriorityFeeEstimate = jest.fn();

    const { create } = makeCreateSmartTransaction({
      raw: { getLatestBlockhash } as any,
      getComputeUnits,
      getPriorityFeeEstimate,
    });

    const lookupIx = {
      programAddress: address("11111111111111111111111111111111"),
      accounts: [
        {
          address: address("So11111111111111111111111111111111111111112"),
          addressIndex: 3,
          lookupTableAddress: address("11111111111111111111111111111113"),
          role: 0,
        },
      ],
      data: new Uint8Array([1]),
    } as any;

    await expect(
      create({
        signers: [feePayerSigner],
        instructions: [lookupIx],
        version: 1,
      })
    ).rejects.toThrow(/do not support address lookup tables/i);

    // The whole point of validating up front is to skip the round-trips
    expect(getLatestBlockhash).not.toHaveBeenCalled();
    expect(getComputeUnits).not.toHaveBeenCalled();
    expect(getPriorityFeeEstimate).not.toHaveBeenCalled();
  });

  it.each(["legacy", 0] as const)(
    "Checks the full 1232-byte boundary before RPC calls on version %s",
    async (version) => {
      const getLatestBlockhash = jest.fn().mockReturnValue({
        send: async () => ({ value: lifetimeB }),
      });
      const getComputeUnits = jest.fn().mockResolvedValue(1_000);
      const getPriorityFeeEstimate = jest
        .fn()
        .mockResolvedValue({ priorityFeeEstimate: 500 });
      const { create } = makeCreateSmartTransaction({
        raw: { getLatestBlockhash } as any,
        getComputeUnits,
        getPriorityFeeEstimate,
      });
      // One signer, one user instruction and both budget instructions.
      // v0 also encodes a version prefix and an empty lookup table list.
      const maxPayload = version === "legacy" ? 1_010 : 1_008;
      const build = (bytes: number) =>
        create({
          version,
          signers: [feePayerSigner],
          instructions: [
            {
              programAddress: address("11111111111111111111111111111111"),
              data: new Uint8Array(bytes),
            },
          ],
        });

      await expect(build(maxPayload + 1)).rejects.toThrow(
        /1233 exceeds limit of 1232 bytes/i
      );
      expect(getLatestBlockhash).not.toHaveBeenCalled();
      expect(getComputeUnits).not.toHaveBeenCalled();
      expect(getPriorityFeeEstimate).not.toHaveBeenCalled();
      expect(mockSign).not.toHaveBeenCalled();

      const { message } = await build(maxPayload);
      expect(getTransactionMessageSize(message)).toBe(1_232);
    }
  );

  it("Rejects an oversized v0 transaction before signing", async () => {
    const sendOnce = jest.fn().mockResolvedValue({ value: lifetimeA });
    const raw: any = {
      getLatestBlockhash: jest.fn().mockReturnValue({ send: sendOnce }),
    };

    const { create } = makeCreateSmartTransaction({
      raw,
      getComputeUnits: jest.fn().mockResolvedValue(1_000),
      getPriorityFeeEstimate: jest
        .fn()
        .mockResolvedValue({ priorityFeeEstimate: 500 }),
    });

    const oversized = Array.from({ length: 30 }, (_, i) => ({
      programAddress: address("11111111111111111111111111111111"),
      accounts: [],
      data: new Uint8Array(60).fill(i),
    }));

    await expect(
      create({
        signers: [feePayerSigner],
        instructions: oversized,
        version: 0,
      })
    ).rejects.toThrow(/exceeds limit of 1232 bytes/i);

    // The caller is never asked for a signature — not even for the throwaway
    // draft, which a hardware or wallet signer would surface as a prompt
    expect(mockSign).not.toHaveBeenCalled();
  });

  it("Builds the same oversized payload on v1, which has the larger limit", async () => {
    const sendOnce = jest.fn().mockResolvedValue({ value: lifetimeA });
    const raw: any = {
      getLatestBlockhash: jest.fn().mockReturnValue({ send: sendOnce }),
    };

    const { create } = makeCreateSmartTransaction({
      raw,
      getComputeUnits: jest.fn().mockResolvedValue(1_000),
      getPriorityFeeEstimate: jest
        .fn()
        .mockResolvedValue({ priorityFeeEstimate: 500 }),
    });

    const oversized = Array.from({ length: 30 }, (_, i) => ({
      programAddress: address("11111111111111111111111111111111"),
      accounts: [],
      data: new Uint8Array(60).fill(i),
    }));

    const result = await create({
      signers: [feePayerSigner],
      instructions: oversized,
      version: 1,
    });

    expect(result.units).toBe(1_000);
    expect((result.message as any).version).toBe(1);
  });

  it("Throws if feePayer override (Address) has no matching signer", async () => {
    const sendOnce = jest.fn().mockResolvedValue({ value: lifetimeA });
    const raw: any = {
      getLatestBlockhash: jest.fn().mockReturnValue({ send: sendOnce }),
    };
    const getComputeUnits = jest.fn().mockResolvedValue(1_000);
    const getPriorityFeeEstimate = jest
      .fn()
      .mockResolvedValue({ priorityFeeEstimate: 500 });

    const { create } = makeCreateSmartTransaction({
      raw,
      getComputeUnits,
      getPriorityFeeEstimate,
    });

    await expect(
      create({
        signers: [feePayerSigner],
        feePayer: address("11111111111111111111111111111111"),
        instructions: [makeNoopIx(address("11111111111111111111111111111111"))],
      })
    ).rejects.toThrow(/no matching TransactionSigner/i);
  });
});
