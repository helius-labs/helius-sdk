import type { SignatureBytes, Transaction } from "@solana/kit";
import bs58 from "bs58";

/** Version byte of a SIMD-0759 v2 transaction. */
export const V2_TRANSACTION_VERSION_BYTE = 0x82;

/** Typed signature scheme ids enabled by SIMD-0759 today. */
export const PreconfV2Scheme = {
  Ed25519: 0x00,
  MlDsa44: 0x01,
} as const;

/** One typed signature from a v2 transaction, in signer order (SIMD-0759). */
export interface PreconfTypedSignature {
  /** Signature scheme id (see {@link PreconfV2Scheme}). */
  scheme: number;
  /** Bump byte for schemes other than Ed25519, or null for Ed25519. */
  bump: number | null;
  /** Public key bytes for schemes other than Ed25519, or null for Ed25519. */
  publicKey: Uint8Array | null;
  /** Raw signature bytes: 64 for Ed25519, 2,420 for ML-DSA-44. */
  signature: Uint8Array;
}

/** A decoded v2 transaction and the typed signatures that authorize it. */
export interface DecodedV2Transaction {
  transaction: Transaction;
  typedSignatures: readonly PreconfTypedSignature[];
}

interface SchemeShape {
  readonly bumpLen: number;
  readonly publicKeyLen: number;
  readonly signatureLen: number;
}

const SCHEMES = new Map<number, SchemeShape>([
  [PreconfV2Scheme.Ed25519, { bumpLen: 0, publicKeyLen: 0, signatureLen: 64 }],
  [
    PreconfV2Scheme.MlDsa44,
    { bumpLen: 1, publicKeyLen: 1312, signatureLen: 2420 },
  ],
]);

const ADDRESS_LEN = 32;
const CONFIG_VALUE_LEN = 4;
const LIFETIME_LEN = 32;

interface Cursor {
  offset: number;
}

const take = (
  bytes: Uint8Array,
  cursor: Cursor,
  length: number,
  field: string
): Uint8Array => {
  const end = cursor.offset + length;
  if (end > bytes.length) {
    throw new Error(`v2 transaction ends while reading ${field}`);
  }
  const slice = bytes.subarray(cursor.offset, end);
  cursor.offset = end;
  return slice;
};

const takeU8 = (bytes: Uint8Array, cursor: Cursor, field: string): number =>
  take(bytes, cursor, 1, field)[0];

const takeU16Le = (
  bytes: Uint8Array,
  cursor: Cursor,
  field: string
): number => {
  const raw = take(bytes, cursor, 2, field);
  return raw[0] | (raw[1] << 8);
};

const takeU32Le = (
  bytes: Uint8Array,
  cursor: Cursor,
  field: string
): number => {
  const raw = take(bytes, cursor, 4, field);
  return (raw[0] | (raw[1] << 8) | (raw[2] << 16) | (raw[3] << 24)) >>> 0;
};

const popcount = (value: number): number => {
  let rest = value;
  let count = 0;
  while (rest !== 0) {
    rest &= rest - 1;
    count += 1;
  }
  return count;
};

/** Reads the v1-style message body and returns the signer addresses in signer order. */
const readSignerAddresses = (bytes: Uint8Array, cursor: Cursor): string[] => {
  const numRequiredSignatures = takeU8(
    bytes,
    cursor,
    "num_required_signatures"
  );
  if (numRequiredSignatures < 1) {
    throw new Error("v2 transaction requires at least one signer");
  }
  takeU8(bytes, cursor, "num_readonly_signed_accounts");
  takeU8(bytes, cursor, "num_readonly_unsigned_accounts");
  const configMask = takeU32Le(bytes, cursor, "config_mask");
  take(bytes, cursor, LIFETIME_LEN, "lifetime_specifier");
  const numInstructions = takeU8(bytes, cursor, "num_instructions");
  const numAddresses = takeU8(bytes, cursor, "num_addresses");
  if (numRequiredSignatures > numAddresses) {
    throw new Error(
      `v2 transaction requires ${numRequiredSignatures} signers but lists ${numAddresses} addresses`
    );
  }
  const addresses = take(
    bytes,
    cursor,
    numAddresses * ADDRESS_LEN,
    "addresses"
  );
  const signerAddresses: string[] = [];
  for (let index = 0; index < numRequiredSignatures; index += 1) {
    const start = index * ADDRESS_LEN;
    signerAddresses.push(
      bs58.encode(addresses.subarray(start, start + ADDRESS_LEN))
    );
  }
  take(bytes, cursor, popcount(configMask) * CONFIG_VALUE_LEN, "config_values");
  const instructionShapes: { accountCount: number; dataLen: number }[] = [];
  for (let index = 0; index < numInstructions; index += 1) {
    takeU8(bytes, cursor, "instruction program index");
    const accountCount = takeU8(bytes, cursor, "instruction account count");
    const dataLen = takeU16Le(bytes, cursor, "instruction data length");
    instructionShapes.push({ accountCount, dataLen });
  }
  for (const shape of instructionShapes) {
    take(bytes, cursor, shape.accountCount, "instruction account indexes");
    take(bytes, cursor, shape.dataLen, "instruction data");
  }
  return signerAddresses;
};

const readTypedSignatures = (
  bytes: Uint8Array,
  cursor: Cursor,
  count: number
): PreconfTypedSignature[] => {
  const typedSignatures: PreconfTypedSignature[] = [];
  for (let index = 0; index < count; index += 1) {
    const scheme = takeU8(bytes, cursor, "typed signature scheme");
    const shape = SCHEMES.get(scheme);
    if (!shape) {
      const hex = scheme.toString(16).padStart(2, "0");
      throw new Error(`unsupported typed signature scheme 0x${hex}`);
    }
    const bump =
      shape.bumpLen > 0 ? takeU8(bytes, cursor, "typed signature bump") : null;
    const publicKey =
      shape.publicKeyLen > 0
        ? Uint8Array.from(
            take(bytes, cursor, shape.publicKeyLen, "typed signer public key")
          )
        : null;
    const signature = Uint8Array.from(
      take(bytes, cursor, shape.signatureLen, "typed signature")
    );
    typedSignatures.push({ scheme, bump, publicKey, signature });
  }
  return typedSignatures;
};

const isZeroSignature = (signature: Uint8Array): boolean =>
  signature.every((byte) => byte === 0);

/**
 * Decodes a SIMD-0759 v2 transaction wire.
 *
 * The returned `transaction` keeps the `@solana/kit` `Transaction` shape: `messageBytes`
 * includes the 0x82 version byte, and `signatures` maps each signer address to the raw
 * signature bytes for that signer (64 bytes for Ed25519, 2,420 for ML-DSA-44), or null
 * when the signature is all zeros. Scheme, bump and public key live in `typedSignatures`,
 * in signer order. This decoder reads structure only; it does not verify signatures.
 */
export const decodeV2Transaction = (
  bytes: Uint8Array
): DecodedV2Transaction => {
  if (bytes.length === 0) {
    throw new Error("v2 transaction is empty");
  }
  if (bytes[0] !== V2_TRANSACTION_VERSION_BYTE) {
    const hex = bytes[0].toString(16).padStart(2, "0");
    throw new Error(`transaction version byte 0x${hex} is not v2 (0x82)`);
  }
  const cursor: Cursor = { offset: 1 };
  const signerAddresses = readSignerAddresses(bytes, cursor);
  const messageBytes = bytes.slice(0, cursor.offset);
  const typedSignatures = readTypedSignatures(
    bytes,
    cursor,
    signerAddresses.length
  );
  if (cursor.offset !== bytes.length) {
    throw new Error(
      `${bytes.length - cursor.offset} bytes follow the v2 typed signatures`
    );
  }
  const signatures: Record<string, SignatureBytes | null> = {};
  signerAddresses.forEach((address, index) => {
    const { signature } = typedSignatures[index];
    signatures[address] = isZeroSignature(signature)
      ? null
      : (signature as unknown as SignatureBytes);
  });
  return {
    transaction: {
      messageBytes: messageBytes as unknown as Transaction["messageBytes"],
      signatures: Object.freeze(signatures) as Transaction["signatures"],
    },
    typedSignatures: Object.freeze(typedSignatures),
  };
};
