use aztec::macros::aztec;
mod strike_note;

#[aztec]
pub contract CreditAgency {
    use aztec::macros::{
        functions::{external, initializer, only_self, view},
        notes::note,
        storage::storage,
    };
    use aztec::messages::message_delivery::MessageDelivery;
    use aztec::protocol::{
        address::AztecAddress,
        point::Point,
        traits::{Deserialize, FromField, Packable, Serialize, ToField},
    };
    use aztec::state_vars::{Map, Owned, PrivateSet, PublicImmutable, PublicMutable, StateVariable};
    use reputation_contract::Reputation;

    use super::strike_note::{compute_partial_commitment, PartialNote, StrikeNote};
    use aztec::note::{
        note_getter::MAX_NOTES_PER_PAGE, note_getter_options::NoteGetterOptions,
        note_interface::NoteProperties, note_viewer_options::NoteViewerOptions,
    };
    use aztec::utils::comparison::Comparator;
    use std::embedded_curve_ops::EmbeddedCurvePoint;
    use std::hash::pedersen_commitment;

    /// A fully private creditworthiness score, held by the credit agency. Bound to a (secret) subject
    /// id + reputation source, so a holder keeps one live score per source and never reveals it.
    #[derive(Deserialize, Eq, Packable, Serialize)]
    #[note]
    pub struct CreditScoreNote {
        // The (secret, zkPassport-based) subject identifier the score is bound to.
        pub id: Field,
        // The reputation source family the score came from (e.g. 10 = Plaid checks).
        pub reputation_source_id: u16,
        // The per-source creditworthiness score. Private.
        pub score: u128,
    }

    #[storage]
    struct Storage<Context> {
        // The reputation contract this agency reports into. Set once at deploy.
        reputation: PublicImmutable<AztecAddress, Context>,
        // Admin: manages the striker allow-list.
        admin: PublicImmutable<AztecAddress, Context>,
        // SUBJECT COMMITMENT (compute_partial_commitment(agency_id), i.e. H(id)) -> running Pedersen
        // strike accumulator point. Keyed by the commitment, NOT the raw id, so the PUBLIC strike
        // completion (which only holds the commitment stored against a loan) can advance it without
        // the raw subject id ever appearing in public calldata. Seeded to the point at infinity by
        // `register`; each strike adds pedersen_commitment([value, randomness]) (fixed NUMS
        // generators -> binding, so strikes can't be hidden).
        strikes_accumulator: Map<Field, PublicMutable<Point, Context>, Context>,
        // subject id -> registered marker. Set once (prevents re-registration resetting the
        // accumulator and thereby wiping strikes).
        registered: Map<Field, PublicImmutable<bool, Context>, Context>,
        // Addresses permitted to file strikes.
        valid_strikers: Map<AztecAddress, PublicMutable<bool, Context>, Context>,
        // Fully private creditworthiness score notes (one per identity, reputation source).
        scores: Owned<PrivateSet<CreditScoreNote, Context>, Context>,
        // Fully private strike notes (completed in public). NOTE: Owned.at(owner) does NOT derive a
        // per-owner slot -- all notes share the set's BASE slot and the owner is retrieval context
        // only (same as the token's private balances). That is what lets the PUBLIC completion push
        // a note hash here without knowing the owner: it folds the base slot, and the note is bound
        // to its subject by the partial commitment inside the hash. Never written via insert.
        strikes: Owned<PrivateSet<StrikeNote, Context>, Context>,
    }

    #[external("public")]
    #[initializer]
    fn constructor(admin: AztecAddress, reputation: AztecAddress) {
        assert(!admin.is_zero(), "admin cannot be zero");
        assert(!reputation.is_zero(), "reputation cannot be zero");
        self.storage.admin.initialize(admin);
        self.storage.reputation.initialize(reputation);
    }

    // -------------------------------------------------------------------------------------------
    // Views
    // -------------------------------------------------------------------------------------------

    /// The connected reputation contract.
    #[external("public")]
    #[view]
    fn get_reputation() -> AztecAddress {
        self.storage.reputation.read()
    }

    #[external("public")]
    #[view]
    fn get_admin() -> AztecAddress {
        self.storage.admin.read()
    }

    /// The strike-accumulator point for a subject, by SUBJECT COMMITMENT (H(agency_id)).
    #[external("public")]
    #[view]
    fn get_commitment(subject_commitment: Field) -> Point {
        self.storage.strikes_accumulator.at(subject_commitment).read()
    }

    /// Asserts a recomputed strike commitment matches a subject's public accumulator. Called
    /// (statically) from the private score checks, which recompute the commitment from the holder's
    /// strike notes; equality proves none were hidden.
    #[external("public")]
    #[view]
    fn assert_commitment_match(subject_commitment: Field, commitment: EmbeddedCurvePoint) {
        assert_eq(
            commitment,
            self.storage.strikes_accumulator.at(subject_commitment).read().to_embedded(),
        );
    }

    // -------------------------------------------------------------------------------------------
    // Admin
    // -------------------------------------------------------------------------------------------

    /// Allow or disallow an address from filing strikes.
    #[external("public")]
    fn set_striker(striker: AztecAddress, allowed: bool) {
        assert(self.msg_sender() == self.storage.admin.read(), "only admin");
        self.storage.valid_strikers.at(striker).write(allowed);
    }

    // -------------------------------------------------------------------------------------------
    // Registration
    // -------------------------------------------------------------------------------------------

    /// Register a subject so strikes can accumulate against it: seeds the accumulator to the point at
    /// infinity (the empty Pedersen commitment). Set once per id. Private entry; the public state
    /// write is enqueued.
    #[external("private")]
    fn register(owner_id: Field) {
        self.enqueue_self._register(owner_id);
    }

    #[external("public")]
    #[only_self]
    fn _register(owner_id: Field) {
        // PublicImmutable.initialize reverts if already registered, so the accumulator can't be reset
        // (which would wipe strikes). The accumulator is keyed by the subject COMMITMENT (H(id)),
        // matching the strike completion + assert_score read side.
        self.storage.registered.at(owner_id).initialize(true);
        let subject_commitment = compute_partial_commitment(owner_id);
        self.storage.strikes_accumulator.at(subject_commitment).write(Point::point_at_infinity());
    }

    // -------------------------------------------------------------------------------------------
    // Strikes
    // -------------------------------------------------------------------------------------------

    #[external("public")]
    #[view]
    fn assert_valid_striker(address: AztecAddress) {
        assert(self.storage.valid_strikers.at(address).read(), "Disallowed Striker");
    }

    #[external("private")]
    fn prepare_strike(
        owner: AztecAddress,
        agency_id: Field,
        external_id: Field,
        nonce: Field,
    ) -> pub Field {
        // The COMPLETER is whoever is calling us across the contract boundary
        // for the default flow that is the lending contract (draw_down's self.call).
        let completer = self.msg_sender();
        // id is the agency-scoped subject id; verify it belongs to `owner` (stub today).
        assert_linked(agency_id, external_id);
        let partial = PartialNote::new(agency_id, self.context, owner, completer, nonce);
        partial.to_field() // the partial commitment, for lending to store against the loan_id
    }

    /// Fire a strike prepared at draw_down: completes the partial StrikeNote (the borrower's
    /// private note, discovered via the completion log) AND advances the public accumulator, both
    /// keyed by the subject commitment -- the raw subject id never appears here. Only allow-listed
    /// strikers (the lending contract) may call, and the validity commitment additionally enforces
    /// that THIS caller prepared THIS (commitment, nonce) pair: nonce must be the same value passed
    /// to prepare_strike (the loan_id).
    #[external("public")]
    fn complete_strike(
        subject_commitment: Field,
        strike_value: u128,
        randomness: Field,
        nonce: Field,
    ) {
        let completer = self.msg_sender();
        assert(self.storage.valid_strikers.at(completer).read(), "not a valid striker");

        // Complete the borrower's private strike note at the commitment-derived slot (the same slot
        // assert_score reads via strikes.at(partial_commitment)).
        PartialNote::from_field(subject_commitment).complete(
            self.context,
            completer,
            self.storage.strikes.get_storage_slot(),
            strike_value,
            randomness,
            nonce,
        );

        // Advance the public accumulator so the note can never be omitted in assert_score.
        let current = self.storage.strikes_accumulator.at(subject_commitment).read();
        let updated =
            current.to_embedded() + pedersen_commitment([strike_value as Field, randomness]);
        self.storage.strikes_accumulator.at(subject_commitment).write(Point::from(updated));
    }

    /// File a strike against a registered subject by adding a Pedersen commitment to its accumulator.
    /// Restricted to allow-listed strikers. (The subject must be registered first, else the
    /// accumulator is uninitialised and the point addition fails.)
    #[external("public")]
    fn strike(subject_commitment: Field, strike_value: u128, randomness: Field) {
        assert(self.storage.valid_strikers.at(self.msg_sender()).read(), "not a valid striker");
        let current = self.storage.strikes_accumulator.at(subject_commitment).read();
        // pedersen_commitment uses fixed, independent NUMS generators, so the accumulator binds the
        // strike total (no equivocation by the subject). Homomorphic: the sum of per-strike
        // commitments equals pedersen_commitment([sum value, sum randomness]).
        let commitment = pedersen_commitment([strike_value as Field, randomness]);
        let updated = current.to_embedded() + commitment;
        self.storage.strikes_accumulator.at(subject_commitment).write(Point::from(updated));
    }

    // -------------------------------------------------------------------------------------------
    // CreditScores
    // -------------------------------------------------------------------------------------------

    /// Assert the subject's net credit score (positive scores minus strikes) is at least `threshold`.
    #[external("private")]
    fn assert_credit_threshold(id: Field, threshold: u128) {
        let owner = self.msg_sender();

        // Positive credit-score notes for this subject.
        let score_opts = NoteGetterOptions::new()
            .select(CreditScoreNote::properties().id, Comparator.EQ, id)
            .set_limit(MAX_NOTES_PER_PAGE);
        let score_notes = self.storage.scores.at(owner).get_notes(score_opts);
        let mut positive_total: u128 = 0;
        for i in 0..MAX_NOTES_PER_PAGE {
            if i < score_notes.len() {
                positive_total += score_notes.get(i).note.score;
            }
        }

        // Strike notes; recompute their Pedersen commitment and verify it equals the public
        // accumulator so a holder can't understate strikes by omitting notes.
        let partial_commitment = compute_partial_commitment(id);
        let strike_opts = NoteGetterOptions::new()
            .select(StrikeNote::properties().partial_commitment, Comparator.EQ, partial_commitment)
            .set_limit(MAX_NOTES_PER_PAGE);
        let strike_notes = self.storage.strikes.at(owner).get_notes(strike_opts);
        let mut strike_total: u128 = 0;
        let mut strike_randomness: Field = 0;
        for i in 0..MAX_NOTES_PER_PAGE {
            if i < strike_notes.len() {
                strike_total += strike_notes.get(i).note.value;
                strike_randomness += strike_notes.get(i).note.randomness;
            }
        }
        self.enqueue_self_static.assert_commitment_match(
            partial_commitment,
            pedersen_commitment([strike_total as Field, strike_randomness]),
        );

        let net = if positive_total >= strike_total {
            positive_total - strike_total
        } else {
            0
        };
        assert(net >= threshold, "net credit score below threshold");
    }

    /// Assert the subject's net credit score equals `score`. Keyed by the passed `owner` (NOT
    /// msg_sender) so another contract (e.g. the lending pool's open_credit_line) can bind a claimed
    /// score to the agency's record; the notes stay private (only the owner's PXE supplies them).
    #[external("private")]
    fn assert_score(owner: AztecAddress, id: Field, score: u128) {
        // `id` is this agency's scoped id for the subject; verify it links to the owner's canonical
        // handle (stubbed) before reading the subject's notes.
        assert_linked(id, owner.to_field());

        // Positive credit-score notes for this subject.
        let score_opts = NoteGetterOptions::new()
            .select(CreditScoreNote::properties().id, Comparator.EQ, id)
            .set_limit(MAX_NOTES_PER_PAGE);
        let score_notes = self.storage.scores.at(owner).get_notes(score_opts);
        let mut positive_total: u128 = 0;
        for i in 0..MAX_NOTES_PER_PAGE {
            if i < score_notes.len() {
                positive_total += score_notes.get(i).note.score;
            }
        }

        // Strike notes; recompute their Pedersen commitment and verify it equals the public
        // accumulator so a holder can't understate strikes by omitting notes.
        let partial_commitment = compute_partial_commitment(id);
        let strike_opts = NoteGetterOptions::new()
            .select(StrikeNote::properties().partial_commitment, Comparator.EQ, partial_commitment)
            .set_limit(MAX_NOTES_PER_PAGE);
        let strike_notes = self.storage.strikes.at(owner).get_notes(strike_opts);
        let mut strike_total: u128 = 0;
        let mut strike_randomness: Field = 0;
        for i in 0..MAX_NOTES_PER_PAGE {
            if i < strike_notes.len() {
                strike_total += strike_notes.get(i).note.value;
                strike_randomness += strike_notes.get(i).note.randomness;
            }
        }
        self.enqueue_self_static.assert_commitment_match(
            partial_commitment,
            pedersen_commitment([strike_total as Field, strike_randomness]),
        );

        let net = if positive_total >= strike_total {
            positive_total - strike_total
        } else {
            0
        };
        assert(net == score, "net score (after strikes) does not match credit-agency record");
    }

    /// Record a private creditworthiness score for the caller, bound to (id, reputation_source_id).
    #[external("private")]
    fn record_score(id: Field, reputation_source_id: u16, score: u128) {
        let owner = self.msg_sender();
        self
            .storage
            .scores
            .at(owner)
            .insert(CreditScoreNote { id, reputation_source_id, score })
            .deliver(MessageDelivery.ONCHAIN_CONSTRAINED);
    }

    /// Record a private creditworthiness score that is BACKED by a reputation attestation: verifies with
    /// the reputation contract that the caller holds a live attestation note for this source before
    /// inserting the score note. Use record_score for sources with no attestation behind them.
    #[external("private")]
    fn record_attested_score(id: Field, reputation_source_id: u16, score: u128) {
        let owner = self.msg_sender();
        let reputation = self.storage.reputation.read();
        self.call(Reputation::at(reputation).assert_attestation(owner, id, reputation_source_id));
        self
            .storage
            .scores
            .at(owner)
            .insert(CreditScoreNote { id, reputation_source_id, score })
            .deliver(MessageDelivery.ONCHAIN_CONSTRAINED);
    }

    /// Read the caller's credit-score notes off-chain, via the PXE's discovered notes (utility, not
    /// a tx). One note per (identity, reputation source).
    #[external("utility")]
    unconstrained fn get_scores(
        owner: AztecAddress,
    ) -> BoundedVec<CreditScoreNote, MAX_NOTES_PER_PAGE> {
        self.storage.scores.at(owner).view_notes(NoteViewerOptions::new())
    }

    /// Read the caller's strike notes off-chain via the PXE's discovered notes (utility, not a tx).
    #[external("utility")]
    unconstrained fn get_strikes(
        owner: AztecAddress,
    ) -> BoundedVec<StrikeNote, MAX_NOTES_PER_PAGE> {
        self.storage.strikes.at(owner).view_notes(NoteViewerOptions::new())
    }

    // -------------------------------------------------------------------------------------------
    // Helpers
    // -------------------------------------------------------------------------------------------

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
