use aztec::macros::aztec;
mod reputation_note;

#[aztec]
pub contract Reputation {
    use aztec::macros::{functions::{external, initializer, only_self, view}, storage::storage};
    use aztec::messages::delivery::MessageDelivery;
    use aztec::note::{note_getter_options::NoteGetterOptions, note_interface::NoteProperties};
    use aztec::protocol::{
        address::AztecAddress,
        hash::{poseidon2_hash, poseidon2_hash_with_separator},
    };
    use aztec::state_vars::{Owned, PrivateSet, PublicImmutable};
    use aztec::utils::comparison::Comparator;

    use bb_proof_verification::{UltraHonkVerificationKey, UltraHonkZKProof, verify_honk_proof};

    use crate::reputation_note::ReputationNote;

    // Domain separator for the per-(identity, source) genesis uniqueness nullifier.
    global UNIQUE_REP_SOURCE_DOM_SEP: Field = 0xc0ffee;
    // Depth of the authorized-tier Merkle tree (max 2^8 = 256 tiers).
    global TIER_TREE_DEPTH: u32 = 8;

    #[storage]
    struct Storage<Context> {
        // Set of private notes: one live attestation per (identity, reputation source).
        reputation_notes: Owned<PrivateSet<ReputationNote, Context>, Context>,
        // Root of the authorized-tier tree. Leaves = poseidon2([source_id, vk_hash]).
        // PublicImmutable: set ONCE at deploy (public/auditable), never changes. A private membership
        // read of an immutable imposes NO tx-expiration window, so attestation txs never fail with
        // "Invalid expiration timestamp" however long the proof takes. Trade-off: rotating the
        // authorized tier set requires redeploying the contract.
        tier_root: PublicImmutable<Field, Context>,
        // Admin allowed to initialize the tier root (once, at deploy).
        admin: PublicImmutable<AztecAddress, Context>,
    }

    #[external("public")]
    #[initializer]
    fn constructor(admin: AztecAddress) {
        assert(!admin.is_zero(), "admin cannot be zero");
        self.storage.admin.initialize(admin);
    }

    // Initialize the authorized-tier root ONCE (admin, at deploy). tier_root is a PublicImmutable, so
    // this can only succeed once (the init nullifier already exists on any re-call) and the value can
    // never change afterward -- which is precisely why a private membership read imposes no
    // tx-expiration constraint. (Name kept as set_tier_root so the deploy + generated ABI are unchanged.)
    #[external("public")]
    fn set_tier_root(new_root: Field) {
        assert(self.msg_sender() == self.storage.admin.read(), "only admin");
        self.storage.tier_root.initialize(new_root);
    }

    // The authorized-tier root. Exposed for observability.
    #[external("public")]
    #[view]
    fn get_tier_root() -> Field {
        self.storage.tier_root.read()
    }

    // First attestation for (secret_reputation_id, reputation_source_id). Emits the genesis
    // uniqueness nullifier so the source can be attested only once; re-attest via replace.
    #[external("private")]
    fn new_attestation(
        secret_reputation_id: Field,
        reputation_source_id: u16,
        vk: UltraHonkVerificationKey,
        proof: UltraHonkZKProof,
        public_inputs: [Field; 3],
        key_hash: Field,
        leaf_index: Field,
        sibling_path: [Field; TIER_TREE_DEPTH],
    ) {
        // Checks (tier membership + proof + subject binding).
        self.call_self.verify_attestation(
            secret_reputation_id,
            reputation_source_id,
            vk,
            proof,
            public_inputs,
            key_hash,
            leaf_index,
            sibling_path,
        );

        // Genesis guard: deterministic per (identity, source). Repeated new_attestation calls collides.
        self.context.push_nullifier_unsafe(compute_unique_source_nullifier(
            secret_reputation_id,
            reputation_source_id,
        ));

        // Fully private note
        let owner = self.msg_sender();
        self
            .storage
            .reputation_notes
            .at(owner)
            .insert(ReputationNote::new(secret_reputation_id, reputation_source_id))
            .deliver(MessageDelivery::onchain_constrained());
    }

    // Re-attest: consume the existing note for this (identity, source) and create a new one
    // (e.g. moving credit-limit tiers). No new genesis nullifier -- consuming the old note is
    // what chains the lifecycle and keeps exactly one live note per source.
    #[external("private")]
    fn replace_attestation(
        secret_reputation_id: Field,
        reputation_source_id: u16,
        vk: UltraHonkVerificationKey,
        proof: UltraHonkZKProof,
        public_inputs: [Field; 3],
        key_hash: Field,
        leaf_index: Field,
        sibling_path: [Field; TIER_TREE_DEPTH],
    ) {
        // Checks (tier membership + proof + subject binding).
        self.call_self.verify_attestation(
            secret_reputation_id,
            reputation_source_id,
            vk,
            proof,
            public_inputs,
            key_hash,
            leaf_index,
            sibling_path,
        );

        // Consume the current attestation note for this identity + source, so we never
        // consume a different one.
        let owner = self.msg_sender();

        // We select on reputation_source_id and the secret_reputation_id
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
            .insert(ReputationNote::new(secret_reputation_id, reputation_source_id))
            .deliver(MessageDelivery::onchain_constrained());
    }

    /// Asserts `owner` holds a live attestation note for `reputation_source_id`. Called by the credit
    /// agency (cross-contract, private) before recording an attested score; the owner's PXE supplies the
    /// note, so nothing is revealed. `id` is the CALLER's scoped id for the subject; it is linked (stub)
    /// to the note's reputation-scoped secret_reputation_id rather than compared for equality.
    #[external("private")]
    fn assert_attestation(owner: AztecAddress, id: Field, reputation_source_id: u16) {
        let options = NoteGetterOptions::new()
            .select(
                ReputationNote::properties().reputation_source_id,
                Comparator.EQ,
                reputation_source_id as Field,
            )
            .set_limit(1);
        let notes = self.storage.reputation_notes.at(owner).get_notes(options);
        assert(notes.len() == 1, "no live attestation for this source");
        assert_linked(notes.get(0).note.secret_reputation_id, id);
    }

    // Genesis uniqueness nullifier, keyed on the (secret) identity + source
    // Excludes the tier id as we want mutual exclusivity across all tiers.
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

    // Recompute a Merkle root from a leaf + sibling path (poseidon2 internal nodes).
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

    // The structure of public_inputs is assumed to be [secret_reputation_id, <value>, name_commitment].
    // public_inputs[2] (the attested name_commitment) is verified as part of the proof but NOT bound
    // on-chain to a passport: personhood (zkPassport scan + name match against the bank-disclosed name)
    // is enforced CLIENT-SIDE in the app before this attestation is submitted (the zkPassport proof is
    // bb 4.2.0 and can't be re-verified by this stack's bb 5.0.0 verifier — see app/src/data/zkpassportVerify.ts).
    #[external("private")]
    #[only_self]
    fn verify_attestation(
        secret_reputation_id: Field,
        reputation_source_id: u16,
        vk: UltraHonkVerificationKey,
        proof: UltraHonkZKProof,
        public_inputs: [Field; 3],
        key_hash: Field,
        leaf_index: Field,
        sibling_path: [Field; TIER_TREE_DEPTH],
    ) {
        // 1. Prove (source_id, vk_hash) is an authorized tier without revealing which. The leaf binds
        //    the vk to the source. key_hash == vk_hash (BB guarantees key_hash = H(vk)).
        let leaf = poseidon2_hash([reputation_source_id as Field, key_hash]);
        let root = self.storage.tier_root.read();
        assert_eq(
            merkle_root_from_path(leaf, leaf_index, sibling_path),
            root,
            "tier not in authorized set",
        );

        // 2. Verify the attestation proof against the same vk/key_hash bound above.
        verify_honk_proof(vk, proof, public_inputs, key_hash);

        // 3. Bind the attested subject so a caller can't claim someone else's attestation. The proof's
        //    subject (public_inputs[0]) and this contract's secret_reputation_id are scoped per
        //    contract, so verify they derive from the same preimage rather than asserting equality.
        assert_linked(secret_reputation_id, public_inputs[0]);
    }

    /// Asserts two per-contract SCOPED ids are derived from the same underlying subject preimage.
    /// Ids are scoped per contract (different hashes for the same subject), so an id handed across a
    /// contract boundary must be linked back to a common preimage.
    /// STUB: the real check takes the subject preimage as a private witness and asserts
    /// scope_hash(preimage, this_scope) == id_a and scope_hash(preimage, other_scope) == id_b.
    #[contract_library_method]
    fn assert_linked(id_a: Field, id_b: Field) {
        // TODO: recompute + assert both scoped hashes from a shared preimage. No-op for now.
        let _ = id_a;
        let _ = id_b;
    }
}
