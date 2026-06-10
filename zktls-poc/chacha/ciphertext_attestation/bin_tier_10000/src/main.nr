use ciphertext_attestation_lib::{ AeadRecord, Handshake, RelayAttestation, prove_credit_from_ciphertext };

// Tier: credit limit >= 10000. A distinct circuit -> distinct vk_hash (mirrors plaid_credit_check's
// per-tier bins).
fn main(
    owner_id: pub Field,
    min_credit_limit: pub Field,
    att: RelayAttestation,
    hs: Handshake,
    rec: AeadRecord,
    limit_offset: u32,
    name_offset: u32,
) -> pub Field {
    prove_credit_from_ciphertext::<10000>(
        owner_id,
        min_credit_limit,
        att,
        hs,
        rec,
        limit_offset,
        name_offset,
    )
}
