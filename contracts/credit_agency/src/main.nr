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
        hash::poseidon2_hash_with_separator,
        point::Point,
        traits::{Deserialize, Packable, Serialize},
    };
    use aztec::state_vars::{Map, Owned, PrivateSet, PublicImmutable, PublicMutable};

    use super::strike_note::{compute_partial_commitment, StrikeNote};
    use aztec::note::{
        note_getter::MAX_NOTES_PER_PAGE, note_getter_options::NoteGetterOptions,
        note_interface::NoteProperties,
    };
    use aztec::utils::comparison::Comparator;
    use std::embedded_curve_ops::{EmbeddedCurvePoint, EmbeddedCurveScalar, multi_scalar_mul};

    global DOM_SEP_KEY_HASH: Field = 42;

    /// A fully private creditworthiness score, held by the credit agency
    /// Bound to a (secret) subject + reputation source, so a holder keeps one live
    /// score per source and it never has to be revealed publicly.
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
        // The reputation contract this agency reports into. Set once at deploy
        reputation: PublicImmutable<AztecAddress, Context>,
        // Admin: manages the striker allow-list.
        admin: PublicImmutable<AztecAddress, Context>,
        // H(public-key point) -> Pedersen commitment point (the running strike
        // accumulator). Map keys must be Field-like, so we key by the hash of the public-key point;
        // `pub_keys` below recovers the point itself.
        strikes_accumulator: Map<Field, PublicMutable<Point, Context>, Context>,
        // H(public-key point) -> the public-key point itself.
        pub_keys: Map<Field, PublicMutable<Point, Context>, Context>,
        // Addresses permitted to file strikes_accumulator.
        valid_strikers: Map<AztecAddress, PublicMutable<bool, Context>, Context>,
        // Fully private creditworthiness scores note per (identity, reputation source).
        scores: Owned<PrivateSet<CreditScoreNote, Context>, Context>,
        // Fully private strikes_accumulator against creditworthiness (notes are completed in public)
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

    /// The strike-accumulator commitment point for a registered public key (by its hash).
    #[external("public")]
    #[view]
    fn get_commitment(pub_key_hash: Field) -> Point {
        self.storage.strikes_accumulator.at(pub_key_hash).read()
    }

    #[external("public")]
    #[view]
    fn assert_commitment_match(pub_key_hash: Field, commitment: EmbeddedCurvePoint) {
        assert_eq(
            commitment,
            self.storage.strikes_accumulator.at(pub_key_hash).read().to_embedded(),
        );
    }
    /// The registered public-key point for a hash key.
    #[external("public")]
    #[view]
    fn get_pub_key(pub_key_hash: Field) -> Point {
        self.storage.pub_keys.at(pub_key_hash).read()
    }

    // -------------------------------------------------------------------------------------------
    // Admin
    // -------------------------------------------------------------------------------------------

    /// Allow or disallow an address from filing strikes_accumulator.
    #[external("public")]
    fn set_striker(striker: AztecAddress, allowed: bool) {
        assert(self.msg_sender() == self.storage.admin.read(), "only admin");
        self.storage.valid_strikers.at(striker).write(allowed);
    }

    // -------------------------------------------------------------------------------------------
    // Registration
    // -------------------------------------------------------------------------------------------

    /// Register a public key so strikes_accumulator can accumulate against it. Private entry point; the public
    /// state writes are enqueued.
    #[external("private")]
    fn register(pub_key: Point) {
        let key = hash_point(pub_key.to_embedded());
        self.enqueue_self._register(key, pub_key);
    }

    #[external("public")]
    #[only_self]
    fn _register(key: Field, pub_key: Point) {
        assert(point_is_unset(self.storage.pub_keys.at(key).read()), "already registered");
        self.storage.pub_keys.at(key).write(pub_key);
        // Empty strike accumulator = the point at infinity.
        self.storage.strikes_accumulator.at(key).write(Point::point_at_infinity());
    }

    // -------------------------------------------------------------------------------------------
    // strikes_accumulator
    // -------------------------------------------------------------------------------------------

    /// File a strike against a registered public key by adding a Pedersen commitment point to its
    /// accumulator. Restricted to allow-listed strikers.
    ///
    #[external("public")]
    fn strike(pub_key_hash: Field, strike_value: u128, randomness: Field) {
        assert(self.storage.valid_strikers.at(self.msg_sender()).read(), "not a valid striker");
        assert(
            !point_is_unset(self.storage.pub_keys.at(pub_key_hash).read()),
            "unknown public key",
        );

        let current = self.storage.strikes_accumulator.at(pub_key_hash).read();
        let pub_key = self.storage.pub_keys.at(pub_key_hash).read();
        // Accumulate by elliptic-curve point addition.
        let commitment = multi_scalar_mul(
            [EmbeddedCurvePoint::generator(), pub_key.to_embedded()],
            [
                EmbeddedCurveScalar::from_field(randomness),
                EmbeddedCurveScalar { lo: strike_value as Field, hi: 0 },
            ],
        );
        let updated = current.to_embedded() + commitment;
        self.storage.strikes_accumulator.at(pub_key_hash).write(Point::from(updated));
    }

    // -------------------------------------------------------------------------------------------
    // CreditScores
    // -------------------------------------------------------------------------------------------

    // What to do about all of these bounded vec calls to notes and nullifiers?
    #[external("private")]
    fn assert_credit_threshold(id: Field, threshold: Field, public_key: EmbeddedCurvePoint) {
        let owner = self.msg_sender();
        // Think of what to do since this is bounded
        let options = NoteGetterOptions::new()
            .select(CreditScoreNote::properties().id, Comparator.EQ, id)
            .set_limit(MAX_NOTES_PER_PAGE);
        let notes = self.storage.scores.at(owner).get_notes(options);
        let mut positive_total = 0;
        for i in 0..MAX_NOTES_PER_PAGE {
            if i < notes.len() {
                positive_total += notes.get(i).note.score;
            }
        }

        let partial_commitment = compute_partial_commitment(id);
        let options = NoteGetterOptions::new()
            .select(StrikeNote::properties().partial_commitment, Comparator.EQ, partial_commitment)
            .set_limit(MAX_NOTES_PER_PAGE);
        let strike_notes = self.storage.strikes.at(owner).get_notes(options);
        let mut strike_total = 0;
        let mut strike_randomness = 0;
        for i in 0..MAX_NOTES_PER_PAGE {
            if i < strike_notes.len() {
                strike_total += strike_notes.get(i).note.value;
                strike_randomness += strike_notes.get(i).note.randomness;
            }
        }
        // Prove correct decryption by re-encrypting and checking ive used the right public inputs
        let recomputed_pedersen = multi_scalar_mul(
            [EmbeddedCurvePoint::generator(), public_key],
            [
                EmbeddedCurveScalar::from_field(strike_randomness),
                EmbeddedCurveScalar { lo: strike_total as Field, hi: 0 },
            ],
        );

        let pub_key_hash = hash_point(public_key);
        self.enqueue_self_static.assert_commitment_match(pub_key_hash, recomputed_pedersen);
    }

    /// Record a private creditworthiness score for the caller, bound to (id,
    /// reputation_source_id).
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

    // -------------------------------------------------------------------------------------------
    // Helpers
    // -------------------------------------------------------------------------------------------
    #[contract_library_method]
    fn hash_point(key: EmbeddedCurvePoint) -> Field {
        poseidon2_hash_with_separator([key.x, key.y], DOM_SEP_KEY_HASH)
    }

    // True for the point at infinity and the all-zero default a never-written PublicMutable<Point>
    // slot reads back as (i.e. "no public key registered here").
    #[contract_library_method]
    fn point_is_unset(p: Point) -> bool {
        p.is_infinite | ((p.x == 0) & (p.y == 0))
    }
}
