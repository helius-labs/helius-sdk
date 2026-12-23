import { address, generateKeyPairSigner, type Address } from "@solana/kit";
import {
  getDeactivateInstruction,
  getWithdrawInstruction,
} from "@solana-program/stake";

import { makeGetUnstakeInstruction } from "../getUnstakeInstruction.js";
import { makeGetWithdrawInstruction } from "../getWithdrawInstruction.js";

// The SDK builds these two instructions itself so createHelius can serve them
// synchronously without loading @solana-program/stake. They must stay
// identical to the package's.

const stake = address("88qXF1RQ2QxAo6MsyDj3kX9XgCqcSfetNU9oM5Y8k8qC");
const recipient = address("6Dj3fNcRKFvxcHsk89o1g1bj9W6cx59i9SzS95pEmBvS");
const ownerAddress = address("5T5F5kjo3Ctu6E1GXzCsmBUNgRwRPHG5op2YmZ1d1m8j");

const owners = async () =>
  [
    ["an Address", ownerAddress],
    ["a signer", await generateKeyPairSigner()],
  ] as const;

describe("stake instructions match @solana-program/stake", () => {
  it("deactivate", async () => {
    for (const [, owner] of await owners()) {
      expect(makeGetUnstakeInstruction()(owner, stake)).toStrictEqual(
        getDeactivateInstruction({ stake, stakeAuthority: owner as any })
      );
    }
  });

  it.each([0, 1_000, 1_000n, 2n ** 64n - 1n, Number.MAX_SAFE_INTEGER])(
    "withdraw of %p lamports",
    async (lamports) => {
      for (const [, owner] of await owners()) {
        expect(
          makeGetWithdrawInstruction()(owner, stake, recipient, lamports)
        ).toStrictEqual(
          getWithdrawInstruction({
            stake,
            recipient,
            withdrawAuthority: owner as any,
            args: lamports,
          })
        );
      }
    }
  );

  it.each([-1, -1n, 2n ** 64n])(
    "withdraw rejects %p lamports the same way",
    (lamports) => {
      const ours = () =>
        makeGetWithdrawInstruction()(
          ownerAddress,
          stake,
          recipient as Address,
          lamports
        );
      const theirs = () =>
        getWithdrawInstruction({
          stake,
          recipient,
          withdrawAuthority: ownerAddress as any,
          args: lamports,
        });

      expect(theirs).toThrow();
      expect(ours).toThrow(
        (() => {
          try {
            theirs();
          } catch (e) {
            return (e as Error).message;
          }
        })()
      );
    }
  );

  it("treats an object with an address that can't sign like the package does", () => {
    const owner = { address: ownerAddress } as any;

    expect(makeGetUnstakeInstruction()(owner, stake)).toStrictEqual(
      getDeactivateInstruction({ stake, stakeAuthority: owner })
    );
  });
});
