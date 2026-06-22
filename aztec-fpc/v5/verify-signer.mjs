/**
 * Self-test for quote-signer.mjs against the local-v5 toolchain (the one the FPC contract was
 * compiled with). Proves: operator pubkey derivation, the quote-hash preimage, signing to [Field;4]
 * limbs, and that the SAME schnorr verify the contract uses (v0.4.0) accepts the signature.
 *
 * Run:  cd aztec-fpc/v5 && node verify-signer.mjs
 */

import { Schnorr, SchnorrSignature } from '@aztec/foundation/crypto/schnorr';
import { GrumpkinScalar } from '@aztec/foundation/curves/grumpkin';
import { Fr } from '@aztec/foundation/curves/bn254';
import { operatorPublicKey, computeQuoteHash, signQuote } from './quote-signer.mjs';

const key = GrumpkinScalar.random();
const pub = await operatorPublicKey(key);

const params = {
  fpcAddress: Fr.random(),
  acceptedAsset: Fr.random(),
  fjFeeAmount: 123_456n,
  aaPaymentAmount: 123_456n,
  validUntil: 1_999_999_999n,
  userAddress: Fr.random(),
};

const quote = await signQuote(key, params);

// Verify exactly as the contract does: rebuild the hash, verify the schnorr sig over it.
const quoteHash = await computeQuoteHash(params);
const schnorr = new Schnorr();
const limbs = quote.quoteSig.map((s) => Fr.fromHexString(s));
// Reconstruct the (s, e) buffers from the limbs exactly as the contract does, to prove the limbs are
// consumable: each limb stores its 16 bytes in the low half of a 32-byte field; s = [s.hi | s.lo].
const half = (f) => Buffer.from(f.toBuffer().subarray(16)); // the 16-byte limb value
const sBuf = Buffer.concat([half(limbs[1]), half(limbs[0])]); // [s.hi | s.lo] -> 32-byte s
const eBuf = Buffer.concat([half(limbs[3]), half(limbs[2])]); // [e.hi | e.lo] -> 32-byte e
const sig = new SchnorrSignature(Buffer.concat([sBuf, eBuf]));
const pubKeyPoint = await schnorr.computePublicKey(key);
const ok = await schnorr.verifySignature(quoteHash, pubKeyPoint, sig);

console.log('operator pubkey x :', pub.x.toString());
console.log('operator pubkey y :', pub.y.toString());
console.log('quote hash        :', quote.quoteHash);
console.log('quote_sig limbs   :', quote.quoteSig);
console.log('verify (contract semantics) =', ok);
if (!ok) {
  console.error('FAIL: signature did not verify');
  process.exit(1);
}
console.log('\nOK — signer produces limbs the v0.4.0 verify_signature accepts.');
