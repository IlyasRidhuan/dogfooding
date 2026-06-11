//! Partial-note construction for credit strikes, modelled on aztec-nr's `uint_note.nr`.
//!
//! Partial notes are not yet macro-supported, so we use `#[custom_note]` and implement `NoteHash`
//! by hand. The note hash is two rounds of poseidon, so a note created-and-completed via the partial
//! flow hashes identically to a directly-created one:
//!
//!   1. PRIVATE: `PartialNote { id }` where `id = H(id)` commits to the hidden id. This is
//!      what is built in private (the id is never revealed).
//!   2. PUBLIC: the strike `value` and `randomness` are supplied by the completer, and the completed
//!      note hash is `H(id, storage_slot, value, randomness)`. The completer never learns the id.
//!
//! `StrikeNote { partial_commitment, value, randomness }` is the completed note; `partial_commitment`
//! is the originating `PartialNote.id`.

use aztec::{
    context::{PrivateContext, PublicContext},
    keys::getters::{get_nhk_app, get_public_keys, try_get_public_keys},
    macros::notes::custom_note,
    messages::{
        logs::partial_note::encode_partial_note_private_message,
        message_delivery::{do_private_message_delivery, MessageDelivery},
    },
    note::{note_interface::{NoteHash, NoteType}, utils::compute_note_nullifier},
    protocol::{
        address::AztecAddress,
        constants::{
            DOM_SEP__NOTE_COMPLETION_LOG_TAG, DOM_SEP__NOTE_HASH,
            DOM_SEP__PARTIAL_NOTE_VALIDITY_COMMITMENT,
        },
        hash::{compute_log_tag, poseidon2_hash_with_separator},
        traits::{Deserialize, FromField, Hash, Packable, Serialize, ToField},
    },
};

/// A completed strike. `partial_commitment` is the originating `PartialNote.id` (commits to the
/// private id); `value` and `randomness` are supplied in PUBLIC at completion.
#[derive(Deserialize, Eq, Packable, Serialize)]
#[custom_note]
pub struct StrikeNote {
    pub partial_commitment: Field,
    pub value: u128,
    pub randomness: Field,
}

impl NoteHash for StrikeNote {
    fn compute_note_hash(
        self,
        _owner: AztecAddress,
        storage_slot: Field,
        _randomness: Field,
    ) -> Field {
        // Reconstruct the same hash a partial note created + completed with these values would produce.
        PartialNote { id: self.partial_commitment }.compute_complete_note_hash(
            storage_slot,
            self.value,
            self.randomness,
        )
    }

    // Canonical nullifiers (what the #[note] macro would otherwise inject).
    fn compute_nullifier(
        self,
        context: &mut PrivateContext,
        owner: AztecAddress,
        note_hash_for_nullification: Field,
    ) -> Field {
        let owner_npk_m = get_public_keys(owner).npk_m;
        let secret = context.request_nhk_app(owner_npk_m.hash());
        compute_note_nullifier(note_hash_for_nullification, [secret])
    }

    unconstrained fn compute_nullifier_unconstrained(
        self,
        owner: AztecAddress,
        note_hash_for_nullification: Field,
    ) -> Option<Field> {
        try_get_public_keys(owner).map(|public_keys| {
            let owner_npk_m = public_keys.npk_m;
            let secret = get_nhk_app(owner_npk_m.hash());
            compute_note_nullifier(note_hash_for_nullification, [secret])
        })
    }
}

/// Commitment to the private content of a partial strike (the id that stays hidden).
pub fn compute_partial_commitment(id: Field) -> Field {
    poseidon2_hash_with_separator([id], DOM_SEP__NOTE_HASH)
}

#[derive(Packable)]
// No private note content beyond the commitment: `value` and `randomness` are both public.
struct StrikePartialNotePrivateLogContent {}

impl NoteType for StrikePartialNotePrivateLogContent {
    fn get_id() -> Field {
        StrikeNote::get_id()
    }
}

/// The value-independent, PRIVATE half of a strike: a commitment to the hidden id. Completed in
/// public with `value` + `randomness` to yield a `StrikeNote`.
#[derive(Packable, Serialize, Deserialize, Eq)]
pub struct PartialNote {
    pub id: Field,
}

impl PartialNote {
    /// PRIVATE: commit to the hidden `id`, deliver a discovery log to `recipient`, and push a
    /// validity commitment so the public completion can prove this partial note + completer are
    /// legitimate. Returns the partial note (whose `id` is the commitment).
    pub fn new(
        id: Field,
        context: &mut PrivateContext,
        recipient: AztecAddress,
        completer: AztecAddress,
    ) -> Self {
        let commitment = compute_partial_commitment(id);

        let private_log_content = StrikePartialNotePrivateLogContent {};
        do_private_message_delivery(
            context,
            || {
                encode_partial_note_private_message(
                    private_log_content,
                    recipient,
                    commitment,
                    commitment,
                )
            },
            Option::none(),
            recipient,
            MessageDelivery.ONCHAIN_UNCONSTRAINED,
        );

        let partial_note = PartialNote { id: commitment };
        context.push_nullifier(partial_note.compute_validity_commitment(completer));
        partial_note
    }

    /// PUBLIC completion: bind the now-known `value` + `randomness`, emit the completion log, and push
    /// the completed note hash. The completer never learns the id.
    pub fn complete(
        self,
        context: PublicContext,
        completer: AztecAddress,
        storage_slot: Field,
        value: u128,
        randomness: Field,
    ) {
        // Prove the partial note + completer are legitimate via the validity commitment in the nullifier tree.
        let validity_commitment = self.compute_validity_commitment(completer);
        // Safety: the nullifier's existence is proof the contract validated the partial note's preimage.
        assert(
            context.nullifier_exists_unsafe(validity_commitment, context.this_address()),
            "Invalid partial note or completer",
        );

        let log_tag = compute_log_tag(self.id, DOM_SEP__NOTE_COMPLETION_LOG_TAG);
        context.emit_public_log_unsafe(log_tag, [storage_slot, value.to_field(), randomness]);
        context.push_note_hash(self.compute_complete_note_hash(storage_slot, value, randomness));
    }

    /// Binds the partial note's commitment to the designated completer; loaded from the nullifier tree
    /// during public completion to verify both are legitimate.
    pub fn compute_validity_commitment(self, completer: AztecAddress) -> Field {
        poseidon2_hash_with_separator(
            [self.id, completer.to_field()],
            DOM_SEP__PARTIAL_NOTE_VALIDITY_COMMITMENT,
        )
    }

    /// Finalizes the note hash by folding the public (storage_slot, value, randomness) into the
    /// partial commitment. Same separator as the partial commitment (not an issue).
    fn compute_complete_note_hash(
        self,
        storage_slot: Field,
        value: u128,
        randomness: Field,
    ) -> Field {
        poseidon2_hash_with_separator(
            [self.id, storage_slot, value.to_field(), randomness],
            DOM_SEP__NOTE_HASH,
        )
    }
}

impl ToField for PartialNote {
    fn to_field(self) -> Field {
        self.id
    }
}

impl FromField for PartialNote {
    fn from_field(field: Field) -> Self {
        Self { id: field }
    }
}

mod test {
    use super::{compute_partial_commitment, PartialNote, StrikeNote};
    use aztec::{
        note::note_interface::NoteHash,
        protocol::{address::AztecAddress, traits::FromField},
    };

    global id: Field = 50;
    global value: u128 = 17;
    global randomness: Field = 42;
    global storage_slot: Field = 13;

    // A directly-built StrikeNote must hash identically to a partial note created + completed with the
    // same values (same hash function, same field order).
    #[test]
    fn note_hash_matches_completed_partial_note_hash() {
        let commitment = compute_partial_commitment(id);

        let note = StrikeNote { partial_commitment: commitment, value, randomness };
        let note_hash = note.compute_note_hash(AztecAddress::from_field(0), storage_slot, 0);

        let completed = PartialNote { id: commitment }.compute_complete_note_hash(
            storage_slot,
            value,
            randomness,
        );

        assert_eq(note_hash, completed);
    }
}
