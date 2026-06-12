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
        delivery::{do_private_message_delivery, MessageDelivery},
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
        let owner_npk_m_hash = get_public_keys(owner).npk_m_hash;
        let secret = context.request_nhk_app(owner_npk_m_hash);
        compute_note_nullifier(note_hash_for_nullification, [secret])
    }

    unconstrained fn compute_nullifier_unconstrained(
        self,
        owner: AztecAddress,
        note_hash_for_nullification: Field,
    ) -> Option<Field> {
        try_get_public_keys(owner).map(|public_keys| {
            let owner_npk_m_hash = public_keys.npk_m_hash;
            let secret = get_nhk_app(owner_npk_m_hash);
            compute_note_nullifier(note_hash_for_nullification, [secret])
        })
    }
}

/// Commitment to the private content of a partial strike (the id that stays hidden). STABLE per
/// subject: this is the accumulator key, the assert_score select value, and StrikeNote.partial_commitment.
pub fn compute_partial_commitment(id: Field) -> Field {
    poseidon2_hash_with_separator([id], DOM_SEP__NOTE_HASH)
}

/// Per-loan UNIQUE raw completion-log tag. Folds the per-loan `nonce` (loan_id) into the (per-subject,
/// deterministic) commitment so each preparation delivers a partial note with a distinct tag -- the
/// framework keys pending partial notes by this tag and assumes a single completion log per tag.
/// Reuses DOM_SEP__NOTE_COMPLETION_LOG_TAG as the poseidon separator (the framework re-applies
/// compute_log_tag with the same separator on top; double use of a separator is not an issue).
pub fn compute_completion_log_tag(commitment: Field, nonce: Field) -> Field {
    poseidon2_hash_with_separator([commitment, nonce], DOM_SEP__NOTE_COMPLETION_LOG_TAG)
}

#[derive(Packable)]
// Private note content carried in the partial-note delivery log: the subject commitment. It is the
// first packed field of StrikeNote, and `value` + `randomness` (the remaining packed fields) are
// supplied PUBLICLY at completion. During discovery the framework concatenates this private content
// with the public completion-log content to reconstruct the full packed note, so this MUST hold
// every packed field that is not in the public completion log -- here, `partial_commitment`.
struct StrikePartialNotePrivateLogContent {
    partial_commitment: Field,
}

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
    /// `nonce` makes the validity nullifier unique per preparation (the commitment alone is
    /// deterministic per subject, so a second prepare would collide) -- the strike flow passes the
    /// loan_id, and complete() must be given the SAME nonce or the validity check fails.
    pub fn new(
        id: Field,
        context: &mut PrivateContext,
        recipient: AztecAddress,
        completer: AztecAddress,
        nonce: Field,
    ) -> Self {
        let commitment = compute_partial_commitment(id);

        // The completion-log tag is the framework's matching key between this delivered partial note
        // and the public completion log. It MUST be unique per preparation: the commitment alone is
        // deterministic per subject (H(id)), so every loan for the same borrower would otherwise
        // deliver a partial note with the same tag, and once one loan's strike is completed PXE would
        // match a later loan's still-pending partial note against the earlier completion log and fail
        // reconstruction. We fold the per-loan `nonce` (the loan_id) so each preparation gets its own
        // tag. The tag is independent of the note hash and the packed note content, so the accumulator
        // key, the assert_score select, and the note hash all remain H(id)-based and unchanged.
        let completion_log_tag = compute_completion_log_tag(commitment, nonce);

        let private_log_content = StrikePartialNotePrivateLogContent { partial_commitment: commitment };
        do_private_message_delivery(
            context,
            || {
                encode_partial_note_private_message(
                    private_log_content,
                    recipient,
                    commitment,
                    completion_log_tag,
                )
            },
            Option::none(),
            recipient,
            MessageDelivery::onchain_unconstrained(),
        );

        let partial_note = PartialNote { id: commitment };
        context.push_nullifier_unsafe(partial_note.compute_validity_commitment(completer, nonce));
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
        nonce: Field,
    ) {
        // Prove the partial note + completer are legitimate via the validity commitment in the nullifier tree.
        let validity_commitment = self.compute_validity_commitment(completer, nonce);
        // Safety: the nullifier's existence is proof the contract validated the partial note's preimage.
        assert(
            context.nullifier_exists_unsafe(validity_commitment, context.this_address()),
            "Invalid partial note or completer",
        );

        // Emit the completion log under the SAME per-loan tag the partial note was delivered with in
        // `new` (the raw tag is poseidon2([commitment, nonce]); the framework applies compute_log_tag
        // to it on both sides). `nonce` here is the loan_id, identical to what `new` received. The log
        // carries (storage_slot, value, randomness): storage_slot is stripped by discovery and the
        // remaining (value, randomness) are the public packed fields, concatenated after the private
        // partial_commitment to reconstruct the full StrikeNote packed content.
        let raw_tag = compute_completion_log_tag(self.id, nonce);
        let log_tag = compute_log_tag(raw_tag, DOM_SEP__NOTE_COMPLETION_LOG_TAG);
        context.emit_public_log_unsafe(log_tag, [storage_slot, value.to_field(), randomness]);
        context.push_note_hash(self.compute_complete_note_hash(storage_slot, value, randomness));
    }

    /// Binds the partial note's commitment to the designated completer; loaded from the nullifier tree
    /// during public completion to verify both are legitimate.
    pub fn compute_validity_commitment(self, completer: AztecAddress, nonce: Field) -> Field {
        poseidon2_hash_with_separator(
            [self.id, completer.to_field(), nonce],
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
    use super::{compute_completion_log_tag, compute_partial_commitment, PartialNote, StrikeNote};
    use aztec::{
        note::note_interface::NoteHash,
        protocol::{address::AztecAddress, traits::FromField},
    };

    global id: Field = 50;
    global value: u128 = 17;
    global randomness: Field = 42;
    global storage_slot: Field = 13;

    // Two preparations for the SAME subject but with different per-loan nonces must produce DIFFERENT
    // completion-log tags (so their pending partial notes don't collide in PXE), while sharing the
    // same per-subject commitment (the accumulator key / assert_score select value is unchanged).
    #[test]
    fn distinct_nonces_yield_distinct_tags_same_commitment() {
        let commitment = compute_partial_commitment(id);

        let tag_loan_1 = compute_completion_log_tag(commitment, 1);
        let tag_loan_2 = compute_completion_log_tag(commitment, 2);

        assert(tag_loan_1 != tag_loan_2, "tags must differ across loans");
        // The commitment itself is nonce-independent (stable per subject).
        assert_eq(commitment, compute_partial_commitment(id));
    }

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
