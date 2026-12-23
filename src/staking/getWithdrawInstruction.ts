import {
  getU64Encoder,
  type Address,
  type TransactionSigner,
} from "@solana/kit";
import { stakeAccountMeta } from "./stakeAccountMeta.js";
import {
  STAKE_PROGRAM_ID,
  SYSVAR_CLOCK,
  SYSVAR_STAKE_HISTORY,
} from "./types.js";

// The same instruction as @solana-program/stake's getWithdrawInstruction
// (a test checks), built here so createHelius can serve it synchronously
export const makeGetWithdrawInstruction =
  () =>
  (
    owner: TransactionSigner<string> | Address,
    stakeAccount: Address,
    destination: Address,
    lamports: number | bigint
  ) =>
    Object.freeze({
      accounts: [
        stakeAccountMeta(stakeAccount, true),
        stakeAccountMeta(destination, true),
        stakeAccountMeta(SYSVAR_CLOCK),
        stakeAccountMeta(SYSVAR_STAKE_HISTORY),
        stakeAccountMeta(owner),
      ],
      // u32 discriminator (Withdraw), then the u64 amount
      data: new Uint8Array([4, 0, 0, 0, ...getU64Encoder().encode(lamports)]),
      programAddress: STAKE_PROGRAM_ID,
    });
