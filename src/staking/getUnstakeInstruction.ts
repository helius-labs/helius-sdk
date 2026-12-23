import type { Address, TransactionSigner } from "@solana/kit";
import { stakeAccountMeta } from "./stakeAccountMeta.js";
import { STAKE_PROGRAM_ID, SYSVAR_CLOCK } from "./types.js";

// The same instruction as @solana-program/stake's getDeactivateInstruction
// (a test checks), built here so createHelius can serve it synchronously
export const makeGetUnstakeInstruction =
  () => (owner: TransactionSigner<string> | Address, stakeAccount: Address) =>
    Object.freeze({
      accounts: [
        stakeAccountMeta(stakeAccount, true),
        stakeAccountMeta(SYSVAR_CLOCK),
        stakeAccountMeta(owner),
      ],
      data: new Uint8Array([5, 0, 0, 0]), // u32 discriminator: Deactivate
      programAddress: STAKE_PROGRAM_ID,
    });
