use aztec::macros::aztec;
mod reputation_note;

#[aztec]
pub contract Reputation {
    use aztec::macros::{functions::{external, only_self}, storage::storage};
    use aztec::protocol::{address::AztecAddress, traits::Packable};
    use aztec::state_vars::{Map, Owned, PrivateSet, PublicMutable, StateVariable};

    use bb_proof_verification::{UltraHonkVerificationKey, UltraHonkZKProof, verify_honk_proof};

    use crate::reputation_note::{PartialReputationNote, ReputationNote};

    /// Attestation Information for ultrahonk proofs

    #[storage]
    struct Storage<Context> {
        // Set of private notes of reputation, the total user reputation is the sum of their notes
        reputation_notes: Owned<PrivateSet<ReputationNote, Context>, Context>,

        // Set of valid reputation sources
        authorized_sources: Map<u16, PublicMutable<ReputationSource, Context>, Context>,
    }

    #[derive(Eq, Packable)]
    struct ReputationSource {
        vk_hash: Field,
        reputation_source: u128,
        score: u128,
    }

    #[external("public")]
    fn assert_key_hash_authorized(id: u16, key_hash: Field) {
        assert(
            self.storage.authorized_sources.at(id).read().vk_hash == key_hash,
            "Invalid verify attestation vk hash",
        );
    }

    // For now we just assume some structure to the public inputs but it would be good if it was retrievable someohow.
    // The assumed structure is [owner_id, <some value>, name_commitment]
    #[external("private")]
    fn verify_attestation(
        owner_id: Field,
        reputation_source_id: u16,
        vk: UltraHonkVerificationKey,
        proof: UltraHonkZKProof,
        public_inputs: [Field; 3],
        key_hash: Field,
    ) {
        // If we use BB (which we are), IIUC we can be safe that key_hash = H(vk). So no need to recompute here.
        // Check that the sender is using an authorised vk source.
        self.enqueue_self.assert_key_hash_authorized(reputation_source_id, key_hash);

        verify_honk_proof(vk, proof, public_inputs, key_hash);

        // Bind the attested subject to owner_id, so a caller can't claim an attestation
        // that was issued for someone else.
        assert_eq(public_inputs[0], owner_id, "owner_id not attested by proof");

        // The score is the per-source value, which lives in public storage, so we can't
        // know it here. Create a partial note now (binding owner + owner_id) and fill in
        // the score when we complete it in public.
        let owner = self.msg_sender();
        let completer = self.address;
        let partial = ReputationNote::partial(owner, owner_id, self.context, owner, completer);

        self.enqueue_self.complete_attestation(partial, reputation_source_id, completer);
    }

    #[external("public")]
    #[only_self]
    fn complete_attestation(
        partial: PartialReputationNote,
        reputation_source_id: u16,
        completer: AztecAddress,
    ) {
        let score =
            self.storage.authorized_sources.at(reputation_source_id).read().reputation_source;
        let storage_slot = self.storage.reputation_notes.get_storage_slot();
        partial.complete(self.context, completer, storage_slot, reputation_source_id, score);
    }

}
