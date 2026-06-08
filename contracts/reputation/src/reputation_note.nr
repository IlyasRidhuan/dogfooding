use aztec::macros::notes::note;
use aztec::protocol::traits::{Deserialize, Packable, Serialize};

/// A fully private reputation note. The per-tier `reputation_score` is set in PRIVATE and never
/// emitted publicly, so within a (public) reputation source the holder's tier stays hidden.
/// Total reputation is the private sum of a holder's notes.
#[derive(Deserialize, Eq, Packable, Serialize)]
#[note]
pub struct ReputationNote {
    // The (secret, zkPassport-based) subject identifier the attestation is bound to.
    pub secret_reputation_id: Field,
    // The reputation source family (e.g. 10 = Plaid checks).
    pub reputation_source_id: u16,
    // The per-tier score. Private.
    pub reputation_score: u128,
}

impl ReputationNote {
    pub fn new(
        secret_reputation_id: Field,
        reputation_source_id: u16,
        reputation_score: u128,
    ) -> Self {
        Self { secret_reputation_id, reputation_source_id, reputation_score }
    }
}
