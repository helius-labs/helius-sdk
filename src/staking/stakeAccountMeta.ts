import {
  AccountRole,
  isTransactionSigner,
  upgradeRoleToSigner,
  type AccountMeta,
  type AccountSignerMeta,
  type Address,
  type TransactionSigner,
} from "@solana/kit";

/**
 * An instruction account built the way `@solana-program/stake` builds it: a
 * signer upgrades the role and rides along as `signer`. The synchronous stake
 * instruction builders use it so `createHelius` doesn't load that package.
 */
export const stakeAccountMeta = (
  value: Address | TransactionSigner,
  writable = false
): AccountMeta | AccountSignerMeta => {
  const role = writable ? AccountRole.WRITABLE : AccountRole.READONLY;
  if (typeof value !== "object") return Object.freeze({ address: value, role });
  return isTransactionSigner(value)
    ? Object.freeze({
        address: value.address,
        role: upgradeRoleToSigner(role),
        signer: value,
      })
    : // An object with an address that can't sign, e.g. from an `as any`
      Object.freeze({ address: (value as { address: Address }).address, role });
};
