use aztec::macros::notes::note;
use aztec::protocol::traits::{Deserialize, Packable, Serialize};

/// A fully private reputation note: marks that a (secret) subject has a live attestation for a given
/// reputation source. One live note per (identity, source); the genesis nullifier enforces uniqueness
/// and `replace_attestation` chains the lifecycle. The creditworthiness score itself lives in the
/// credit agency, not here.
#[derive(Deserialize, Eq, Packable, Serialize)]
#[note]
pub struct ReputationNote {
    // The (secret, zkPassport-based) subject identifier the attestation is bound to.
    pub secret_reputation_id: Field,
    // The reputation source family (e.g. 10 = Plaid checks).
    pub reputation_source_id: u16,
}

impl ReputationNote {
    pub fn new(secret_reputation_id: Field, reputation_source_id: u16) -> Self {
        Self { secret_reputation_id, reputation_source_id }
    }
}
