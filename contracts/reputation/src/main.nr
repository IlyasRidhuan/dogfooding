use aztec::macros::aztec;
mod reputation_note;

#[aztec]
pub contract Reputation {
    use aztec::macros::{functions::{external, initializer, only_self}, storage::storage};
    use aztec::messages::message_delivery::MessageDelivery;
    use aztec::note::{note_getter_options::NoteGetterOptions, note_interface::NoteProperties};
    use aztec::protocol::{
        address::AztecAddress, hash::{poseidon2_hash, poseidon2_hash_with_separator},
    };
    use aztec::state_vars::{DelayedPublicMutable, Owned, PrivateSet, PublicImmutable};
    use aztec::utils::comparison::Comparator;

    use bb_proof_verification::{UltraHonkVerificationKey, UltraHonkZKProof, verify_honk_proof};

    use crate::reputation_note::ReputationNote;

    // Domain separator for the per-(identity, source) genesis uniqueness nullifier.
    global UNIQUE_REP_SOURCE_DOM_SEP: Field = 0xc0ffee;
    // Delay before a scheduled tier-root change takes effect; also the validity window for
    // private reads of the root. 24h.
    global TIER_ROOT_DELAY_S: u64 = 86400;
    // Depth of the authorized-tier Merkle tree (max 2^8 = 256 tiers).
    global TIER_TREE_DEPTH: u32 = 8;

    #[storage]
    struct Storage<Context> {
        // Set of private notes of reputation; total reputation is the (private) sum of their scores.
        reputation_notes: Owned<PrivateSet<ReputationNote, Context>, Context>,
        // Root of the authorized-tier tree. Leaves = poseidon2([source_id, vk_hash, score]).
        // Public-write (admin, delayed) + private-read (membership), so the *set* of tiers is
        // public/auditable but which tier a user proves is not.
        tier_root: DelayedPublicMutable<Field, TIER_ROOT_DELAY_S, Context>,
        // Admin allowed to schedule tier-root changes.
        admin: PublicImmutable<AztecAddress, Context>,
    }

    #[external("public")]
    #[initializer]
    fn constructor(admin: AztecAddress) {
        assert(!admin.is_zero(), "admin cannot be zero");
        self.storage.admin.initialize(admin);
    }

    // Admin schedules a new authorized-tier root. Effective after TIER_ROOT_DELAY_S.
    #[external("public")]
    fn set_tier_root(new_root: Field) {
        assert(self.msg_sender() == self.storage.admin.read(), "only admin");
        self.storage.tier_root.schedule_value_change(new_root);
    }

    // First attestation for (secret_reputation_id, reputation_source_id). Emits the genesis
    // uniqueness nullifier so the source can be attested only once; re-attest via replace.
    #[external("private")]
    fn new_attestation(
        secret_reputation_id: Field,
        reputation_source_id: u16,
        score: u128,
        vk: UltraHonkVerificationKey,
        proof: UltraHonkZKProof,
        public_inputs: [Field; 3],
        key_hash: Field,
        leaf_index: Field,
        sibling_path: [Field; TIER_TREE_DEPTH],
    ) {
        // Checks (tier membership + proof + subject binding)
        self.call_self.verify_attestation(
            secret_reputation_id,
            reputation_source_id,
            score,
            vk,
            proof,
            public_inputs,
            key_hash,
            leaf_index,
            sibling_path,
        );

        // Genesis guard: deterministic per (identity, source). A second new_attestation collides.
        self.context.push_nullifier(compute_unique_source_nullifier(
            secret_reputation_id,
            reputation_source_id,
        ));

        // Fully private note -- the score is set here in private and never emitted, so the
        // specific tier within the source stays hidden.
        let owner = self.msg_sender();
        self
            .storage
            .reputation_notes
            .at(owner)
            .insert(ReputationNote::new(secret_reputation_id, reputation_source_id, score))
            .deliver(MessageDelivery.ONCHAIN_CONSTRAINED);
    }

    // Re-attest: consume the existing note for this (identity, source) and create a new one
    // (e.g. moving credit-limit tiers). No new genesis nullifier -- consuming the old note is
    // what chains the lifecycle and keeps exactly one live note per source.
    #[external("private")]
    fn replace_attestation(
        secret_reputation_id: Field,
        reputation_source_id: u16,
        score: u128,
        vk: UltraHonkVerificationKey,
        proof: UltraHonkZKProof,
        public_inputs: [Field; 3],
        key_hash: Field,
        leaf_index: Field,
        sibling_path: [Field; TIER_TREE_DEPTH],
    ) {
        // Checks (tier membership + proof + subject binding)
        self.call_self.verify_attestation(
            secret_reputation_id,
            reputation_source_id,
            score,
            vk,
            proof,
            public_inputs,
            key_hash,
            leaf_index,
            sibling_path,
        );

        // Consume the current attestation note for THIS identity + source, so we never
        // consume a different one.
        let owner = self.msg_sender();
        let options = NoteGetterOptions::new()
            .select(
                ReputationNote::properties().reputation_source_id,
                Comparator.EQ,
                reputation_source_id as Field,
            )
            .select(
                ReputationNote::properties().secret_reputation_id,
                Comparator.EQ,
                secret_reputation_id,
            )
            .set_limit(1);
        let notes = self.storage.reputation_notes.at(owner).pop_notes(options);
        assert(notes.len() == 1, "no existing attestation for this source");

        self
            .storage
            .reputation_notes
            .at(owner)
            .insert(ReputationNote::new(secret_reputation_id, reputation_source_id, score))
            .deliver(MessageDelivery.ONCHAIN_CONSTRAINED);
    }

    // Genesis uniqueness nullifier, keyed on the (secret) identity + source -- NOT the tier --
    // so a source can be attested once while the specific tier stays hidden.
    #[contract_library_method]
    pub fn compute_unique_source_nullifier(
        secret_reputation_id: Field,
        reputation_source_id: u16,
    ) -> Field {
        // Generate a nullifier based on the secret_reputation_id (zk passport based)
        poseidon2_hash_with_separator(
            [secret_reputation_id, reputation_source_id as Field],
            UNIQUE_REP_SOURCE_DOM_SEP,
        )
    }

    // Recompute a Merkle root from a leaf + sibling path (poseidon2 internal nodes). The
    // off-chain tier tree must use the same hasher.
    #[contract_library_method]
    fn merkle_root_from_path(
        leaf: Field,
        leaf_index: Field,
        sibling_path: [Field; TIER_TREE_DEPTH],
    ) -> Field {
        let mut node = leaf;
        let indices: [bool; TIER_TREE_DEPTH] = leaf_index.to_le_bits();
        for i in 0..TIER_TREE_DEPTH {
            let (l, r) = if indices[i] {
                (sibling_path[i], node)
            } else {
                (node, sibling_path[i])
            };
            node = poseidon2_hash([l, r]);
        }
        node
    }

    // Shared checks. The structure of public_inputs is assumed to be
    // [secret_reputation_id, <value>, name_commitment].
    #[external("private")]
    #[only_self]
    fn verify_attestation(
        secret_reputation_id: Field,
        reputation_source_id: u16,
        score: u128,
        vk: UltraHonkVerificationKey,
        proof: UltraHonkZKProof,
        public_inputs: [Field; 3],
        key_hash: Field,
        leaf_index: Field,
        sibling_path: [Field; TIER_TREE_DEPTH],
    ) {
        // 1. Prove (source_id, vk_hash, score) is an authorized tier WITHOUT revealing which.
        //    The leaf binds the score and the vk to the source, so a low tier's proof can't
        //    claim a high tier's score. key_hash == vk_hash (BB guarantees key_hash = H(vk)).
        let leaf = poseidon2_hash([reputation_source_id as Field, key_hash, score as Field]);
        let root = self.storage.tier_root.get_current_value();
        assert_eq(
            merkle_root_from_path(leaf, leaf_index, sibling_path),
            root,
            "tier not in authorized set",
        );

        // 2. Verify the attestation proof against the same vk/key_hash bound above.
        verify_honk_proof(vk, proof, public_inputs, key_hash);

        // 3. Bind the attested subject so a caller can't claim someone else's attestation.
        assert_eq(
            public_inputs[0],
            secret_reputation_id,
            "secret_reputation_id not attested by proof",
        );
    }
}
