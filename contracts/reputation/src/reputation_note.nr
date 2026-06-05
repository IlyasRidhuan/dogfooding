use aztec::context::{PrivateContext, PublicContext};
use aztec::keys::getters::{get_nhk_app, get_public_keys, try_get_public_keys};
use aztec::macros::notes::custom_note;
use aztec::messages::{
    logs::partial_note::encode_partial_note_private_message,
    message_delivery::{do_private_message_delivery, MessageDelivery},
};
use aztec::note::{note_interface::{NoteHash, NoteType}, utils::compute_note_nullifier};
use aztec::oracle::random::random;
use aztec::protocol::{
    address::AztecAddress,
    constants::{
        DOM_SEP__NOTE_COMPLETION_LOG_TAG, DOM_SEP__NOTE_HASH,
        DOM_SEP__PARTIAL_NOTE_VALIDITY_COMMITMENT,
    },
    hash::{compute_log_tag, poseidon2_hash_with_separator},
    traits::{Deserialize, FromField, Hash, Packable, Serialize, ToField},
};

#[derive(Eq, Packable)]
#[custom_note]
pub struct ReputationNote {
    // Set in private
    owner_id: Field,
    // Set in private
    reputation_source_id: u16,
    // Set in public
    reputation_score: u128,
}

impl NoteHash for ReputationNote {
    fn compute_note_hash(
        self,
        owner: AztecAddress,
        storage_slot: Field,
        randomness: Field,
    ) -> Field {
        let partial_note = PartialReputationNote {
            commitment: compute_partial_commitment(owner, self.owner_id, randomness),
        };
        partial_note.compute_complete_note_hash(
            storage_slot,
            self.reputation_source_id,
            self.reputation_score,
        )
    }
    fn compute_nullifier(
        self,
        context: &mut PrivateContext,
        owner: AztecAddress,
        note_hash_for_nullification: Field,
    ) -> Field {
        let owner_npk_m = get_public_keys(owner).npk_m;
        let owner_npk_m_hash = owner_npk_m.hash();
        let secret = context.request_nhk_app(owner_npk_m_hash);
        compute_note_nullifier(note_hash_for_nullification, [secret])
    }
    unconstrained fn compute_nullifier_unconstrained(
        self,
        owner: AztecAddress,
        note_hash_for_nullification: Field,
    ) -> Option<Field> {
        try_get_public_keys(owner).map(|public_keys| {
            let owner_npk_m = public_keys.npk_m;
            let owner_npk_m_hash = owner_npk_m.hash();
            let secret = get_nhk_app(owner_npk_m_hash);
            compute_note_nullifier(note_hash_for_nullification, [secret])
        })
    }
}

impl ReputationNote {
    /// Creates a partial note in private (hiding owner + owner_id), to be completed
    /// in public once the per-source score is known. Logs to `recipient` for
    /// discovery and registers a validity commitment bound to `completer`.
    pub fn partial(
        owner: AztecAddress,
        owner_id: Field,
        context: &mut PrivateContext,
        recipient: AztecAddress,
        completer: AztecAddress,
    ) -> PartialReputationNote {
        // Safety: randomness preserves recipient privacy; the sender already knows the preimage.
        let randomness = unsafe { random() };
        let commitment = compute_partial_commitment(owner, owner_id, randomness);

        do_private_message_delivery(
            context,
            || encode_partial_note_private_message(
                ReputationPartialNotePrivateLogContent {},
                owner,
                randomness,
                commitment,
            ),
            Option::none(),
            recipient,
            MessageDelivery.ONCHAIN_UNCONSTRAINED,
        );

        let partial = PartialReputationNote { commitment };
        context.push_nullifier(partial.compute_validity_commitment(completer));
        partial
    }
}

/// Commitment over the fields that stay private (owner + owner_id).
fn compute_partial_commitment(owner: AztecAddress, owner_id: Field, randomness: Field) -> Field {
    poseidon2_hash_with_separator([owner.to_field(), owner_id, randomness], DOM_SEP__NOTE_HASH)
}

#[derive(Packable)]
struct ReputationPartialNotePrivateLogContent {}

impl NoteType for ReputationPartialNotePrivateLogContent {
    fn get_id() -> Field {
        // Must equal the COMPLETED note's type id so discovery reconstructs a
        // ReputationNote from the partial-note log (mirrors UintPartialNotePrivateLogContent).
        ReputationNote::get_id()
    }
}

#[derive(Packable, Serialize, Deserialize, Eq)]
pub struct PartialReputationNote {
    commitment: Field,
}

impl PartialReputationNote {
    pub fn complete(
        self,
        context: PublicContext,
        completer: AztecAddress,
        storage_slot: Field,
        reputation_source_id: u16,
        reputation_score: u128,
    ) {
        assert(reputation_score != 0, "Score cannot be zero");
        let validity_commitment = self.compute_validity_commitment(completer);
        assert(
            context.nullifier_exists_unsafe(validity_commitment, context.this_address()),
            "Invalid partial note or completer",
        );

        let log_tag = compute_log_tag(self.commitment, DOM_SEP__NOTE_COMPLETION_LOG_TAG);
        context.emit_public_log_unsafe(
            log_tag,
            [storage_slot, reputation_source_id as Field, reputation_score.to_field()],
        );
        context.push_note_hash(self.compute_complete_note_hash(
            storage_slot,
            reputation_source_id,
            reputation_score,
        ));
    }
    pub fn compute_validity_commitment(self, completer: AztecAddress) -> Field {
        poseidon2_hash_with_separator(
            [self.commitment, completer.to_field()],
            DOM_SEP__PARTIAL_NOTE_VALIDITY_COMMITMENT,
        )
    }

    fn compute_complete_note_hash(self, storage_slot: Field, source_id: u16, score: u128) -> Field {
        poseidon2_hash_with_separator(
            [self.commitment, storage_slot, source_id as Field, score.to_field()],
            DOM_SEP__NOTE_HASH,
        )
    }
}

impl ToField for PartialReputationNote {
    fn to_field(self) -> Field {
        self.commitment
    }
}
impl FromField for PartialReputationNote {
    fn from_field(value: Field) -> Self {
        PartialReputationNote { commitment: value }
    }
}
