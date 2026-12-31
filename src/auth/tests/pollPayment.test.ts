import { pollUntilTerminal } from "../pollPayment.js";
import { getPaymentStatus } from "../getPaymentStatus.js";

jest.mock("../getPaymentStatus.js");

jest.mock("../constants.js", () => ({
  ...jest.requireActual("../constants.js"),
  CHECKOUT_POLL_INTERVAL_MS: 5,
  CHECKOUT_POLL_TIMEOUT_MS: 50,
}));

const mockGetPaymentStatus = getPaymentStatus as jest.MockedFunction<
  typeof getPaymentStatus
>;

const baseStatus = {
  status: "pending" as const,
  phase: "confirming" as const,
  subscriptionActive: false,
  readyToRedirect: false,
  message: "",
};

describe("pollUntilTerminal", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it.each([0, -1, NaN])(
    "times out without requesting payment status when timeoutMs is %p",
    async (timeoutMs) => {
      mockGetPaymentStatus.mockResolvedValue({
        ...baseStatus,
        readyToRedirect: true,
        status: "completed",
      });

      const outcome = await pollUntilTerminal("jwt", "intent", { timeoutMs });

      expect(mockGetPaymentStatus).not.toHaveBeenCalled();
      expect(outcome).toEqual({ kind: "timeout" });
    }
  );

  it("returns completed when readyToRedirect flips true", async () => {
    mockGetPaymentStatus.mockResolvedValueOnce({
      ...baseStatus,
      readyToRedirect: true,
      status: "completed",
    });

    const outcome = await pollUntilTerminal("jwt", "intent-1");
    expect(outcome.kind).toBe("completed");
    if (outcome.kind === "completed") {
      expect(outcome.status.readyToRedirect).toBe(true);
    }
  });

  it("returns expired when phase === expired", async () => {
    mockGetPaymentStatus.mockResolvedValueOnce({
      ...baseStatus,
      phase: "expired",
      status: "expired",
    });

    const outcome = await pollUntilTerminal("jwt", "intent-2");
    expect(outcome.kind).toBe("expired");
    if (outcome.kind === "expired") {
      expect(outcome.status?.phase).toBe("expired");
    }
  });

  it("returns expired when getPaymentStatus throws an HTTP 410", async () => {
    mockGetPaymentStatus.mockRejectedValueOnce(
      new Error("API error (410): gone")
    );

    const outcome = await pollUntilTerminal("jwt", "intent-3");
    expect(outcome.kind).toBe("expired");
    if (outcome.kind === "expired") {
      expect(outcome.status).toBeUndefined();
    }
  });

  it("rethrows non-410 errors from getPaymentStatus", async () => {
    mockGetPaymentStatus.mockRejectedValueOnce(
      new Error("API error (500): boom")
    );

    await expect(pollUntilTerminal("jwt", "intent-4")).rejects.toThrow(
      "API error (500): boom"
    );
  });

  it("does not match the literal substring '410' in unrelated error messages", async () => {
    mockGetPaymentStatus.mockRejectedValueOnce(
      new Error("API error (400): tx 410xyz")
    );

    await expect(pollUntilTerminal("jwt", "intent-4b")).rejects.toThrow(
      "API error (400): tx 410xyz"
    );
  });

  it("returns failed when phase === failed and surfaces message", async () => {
    mockGetPaymentStatus.mockResolvedValueOnce({
      ...baseStatus,
      phase: "failed",
      status: "failed",
      message: "card declined",
    });

    const outcome = await pollUntilTerminal("jwt", "intent-5");
    expect(outcome.kind).toBe("failed");
    if (outcome.kind === "failed") {
      expect(outcome.status.message).toBe("card declined");
    }
  });

  it("returns timeout when deadline elapses without a terminal phase", async () => {
    mockGetPaymentStatus.mockResolvedValue({ ...baseStatus });

    const outcome = await pollUntilTerminal("jwt", "intent-6");
    expect(outcome.kind).toBe("timeout");
    expect(mockGetPaymentStatus).toHaveBeenCalled();
  });

  it("caps the last wait at the deadline and performs a final read", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "queueMicrotask"] });
    try {
      mockGetPaymentStatus.mockResolvedValue({ ...baseStatus });

      let settled = false;
      const promise = pollUntilTerminal("jwt", "intent-7", {
        timeoutMs: 25,
        intervalMs: 20,
      }).then((res) => {
        settled = true;
        return res;
      });

      await jest.advanceTimersByTimeAsync(25);
      expect(settled).toBe(true);
      const outcome = await promise;
      expect(outcome.kind).toBe("timeout");
      // Calls at t=0, t=20, and final read at t=25
      expect(mockGetPaymentStatus).toHaveBeenCalledTimes(3);
    } finally {
      jest.useRealTimers();
    }
  });

  it("returns terminal status observed on the final read at the deadline", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "queueMicrotask"] });
    try {
      mockGetPaymentStatus
        .mockResolvedValueOnce({ ...baseStatus })
        .mockResolvedValueOnce({
          ...baseStatus,
          readyToRedirect: true,
          status: "completed",
        });

      const promise = pollUntilTerminal("jwt", "intent-8", {
        timeoutMs: 10,
        intervalMs: 50,
      });

      await jest.advanceTimersByTimeAsync(10);
      const outcome = await promise;
      expect(outcome.kind).toBe("completed");
      expect(mockGetPaymentStatus).toHaveBeenCalledTimes(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it("does not add an extra wait when the timer fires 1 ms early", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "queueMicrotask"] });
    const nowSpy = jest.spyOn(Date, "now");
    try {
      // t=0 (deadline=10), t=0 (remaining=10 <= 50 -> lastRead=true), t=9 (1ms early)
      nowSpy
        .mockReturnValueOnce(1000)
        .mockReturnValueOnce(1000)
        .mockReturnValueOnce(1009);
      mockGetPaymentStatus.mockResolvedValue({ ...baseStatus });

      const promise = pollUntilTerminal("jwt", "intent-9", {
        timeoutMs: 10,
        intervalMs: 50,
      });

      await jest.advanceTimersByTimeAsync(10);
      const outcome = await promise;
      expect(outcome.kind).toBe("timeout");
      expect(mockGetPaymentStatus).toHaveBeenCalledTimes(2);
    } finally {
      nowSpy.mockRestore();
      jest.useRealTimers();
    }
  });
});
