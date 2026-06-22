/**
 * FPC quote signer — v5 port (local-v5 toolchain).
 *
 * The operator signs a fee quote with their Schnorr key (Grumpkin). The FPCMultiAsset contract's
 * `assert_valid_quote` verifies it inline with schnorr v0.4.0's `verify_signature`, so the signing
 * MUST use the matching toolchain: this module imports `@aztec/foundation` from the local-v5
 * monorepo (see ../v5/node_modules symlink). The 4.2.0 original signed to a [u8;64] hex blob; v0.4.0
 * takes a `(EmbeddedCurveScalar, EmbeddedCurveScalar)` tuple, so we emit the 4 field limbs
 * [s.lo, s.hi, e.lo, e.hi] via SchnorrSignature.toLimbFields() — exactly what the contract reads as
 * `quote_sig: [Field; 4]`.
 *
 * SERVER-SIDE ONLY: the operator's GrumpkinScalar private key must never reach the browser. The
 * browser fetches the signed quote (limbs + amounts + validUntil) and passes the limbs to
 * `fee_entrypoint`; it never signs.
 *
 * The quote-hash preimage is byte-identical to the contract's `compute_inner_authwit_hash([...])`.
 */

import { Schnorr } from '@aztec/foundation/crypto/schnorr';
import { GrumpkinScalar } from '@aztec/foundation/curves/grumpkin';
import { Fr } from '@aztec/foundation/curves/bn254';
import { computeInnerAuthWitHash } from '@aztec/stdlib/auth-witness';

// Must match QUOTE_DOMAIN_SEPARATOR in contracts/fpc/src/main.nr ("FPC" = 0x465043).
export const QUOTE_DOMAIN_SEPARATOR = Fr.fromHexString('0x465043');
// Must match MAX_QUOTE_TTL_SECONDS in the contract.
export const MAX_QUOTE_TTL_SECONDS = 3600n;

/** Operator signing key from a hex string (server config / secret store). */
export const operatorKeyFromString = (hex) => GrumpkinScalar.fromString(hex);
/** Fresh operator key (dev/testing). */
export const randomOperatorKey = () => GrumpkinScalar.random();

/**
 * Derive the operator's Grumpkin public key (x, y) — the values baked into the FPC constructor
 * (`operator_pubkey_x`, `operator_pubkey_y`). Returns Fr fields.
 */
export async function operatorPublicKey(key) {
  const pub = await new Schnorr().computePublicKey(key);
  return { x: pub.x, y: pub.y };
}

/**
 * Compute the quote hash — IDENTICAL preimage to the contract's `assert_valid_quote`.
 * All address args are Fr fields (caller passes `address.toField()`); amounts are bigints.
 */
export function computeQuoteHash({
  fpcAddress,
  acceptedAsset,
  fjFeeAmount,
  aaPaymentAmount,
  validUntil,
  userAddress,
}) {
  return computeInnerAuthWitHash([
    QUOTE_DOMAIN_SEPARATOR,
    fpcAddress,
    acceptedAsset,
    new Fr(fjFeeAmount),
    new Fr(aaPaymentAmount),
    new Fr(validUntil),
    userAddress,
  ]);
}

/**
 * Sign a quote. Returns the 4 field limbs [s.lo, s.hi, e.lo, e.hi] (as 0x-hex strings, ready to drop
 * into `fee_entrypoint`'s `quote_sig`) alongside the echoed amounts the caller needs.
 */
export async function signQuote(key, params) {
  const quoteHash = await computeQuoteHash(params);
  const sig = await new Schnorr().constructSignature(quoteHash, key);
  const limbs = sig.toLimbFields(); // [s.lo, s.hi, e.lo, e.hi]
  return {
    quoteSig: limbs.map((l) => l.toString()),
    quoteHash: quoteHash.toString(),
    aaPaymentAmount: params.aaPaymentAmount,
    fjFeeAmount: params.fjFeeAmount,
    validUntil: params.validUntil,
  };
}
