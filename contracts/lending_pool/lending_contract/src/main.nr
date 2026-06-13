use aztec::macros::aztec;

#[aztec]
pub contract Lending {
    use credit_agency_contract::CreditAgency;
    use vault_contract::Vault;

    use aztec::macros::{
        events::event,
        functions::{external, initializer, internal, only_self, view},
        notes::note,
        storage::storage,
    };
    use aztec::messages::delivery::MessageDelivery;
    use aztec::note::{
        constants::MAX_NOTES_PER_PAGE, note_getter_options::NoteGetterOptions,
        note_interface::NoteProperties, note_viewer_options::NoteViewerOptions,
    };
    use aztec::protocol::{
        address::AztecAddress,
        hash::{poseidon2_hash, poseidon2_hash_with_separator},
        traits::{Deserialize, Packable, Serialize},
    };
    use aztec::state_vars::{Map, Owned, PrivateMutable, PrivateSet, PublicImmutable, PublicMutable};
    use aztec::utils::comparison::Comparator;

    global SECS_PER_YEAR: u128 = 31_536_000; // 365 days
    // Fixed-point scale for the periodic interest rate (1e9). The amortisation math carries the rate
    // and (1+i)^N in this scaled-integer domain; amounts stay in whole token units.
    global RATE_SCALE: u128 = 1_000_000_000;
    // Upper bound on the number of payments. Noir requires comptime loop bounds, so the amortisation
    // loops run to MAX_PAYMENTS and gate each iteration on `j < number_of_payments`.
    global MAX_PAYMENTS: u32 = 120;
    // Credit-limit mapping: a credit-agency score (FICO-style 300..850) maps linearly to a credit
    // limit band ($1,000..$67,000), clamped + rounded to the nearest $100. The band makes the slope
    // exactly $120/point, so e.g. score 417 -> $15,000. See credit_limit_for_score.
    // Amounts are 4-decimal BASE UNITS ($1 = 10_000), so the band + rounding are scaled by 10^4:
    // $1,000 = 10_000_000, $67,000 = 670_000_000, "nearest $100" = nearest 1_000_000 base units.
    // The limit must stay in the SAME base units as draw_down principals so the gate compares like
    // for like. The app mirror (creditScore.ts) keeps the band in display dollars; on-chain ÷10^4
    // recovers it (see fetchCreditLimit).
    global MIN_SCORE: u128 = 300;
    global MAX_SCORE: u128 = 850;
    global MIN_LIMIT: u128 = 10_000_000; // $1,000 in 4dp base units
    global MAX_LIMIT: u128 = 670_000_000; // $67,000 in 4dp base units
    // Loan statuses
    global GOOD_STANDING: u8 = 0;
    global CLOSED: u8 = 1;
    global LATE: u8 = 2;
    global CURED: u8 = 3;
    global DEFAULT: u8 = 4;
    global DEFAULT_GRACE_SECS: u64 = 30 * 86_400; // overdue past the due date this long -> default-able
    // Fixed credit-score strike applied on default. A constant (not principal-proportional) so the
    // public completion reveals only "a standard strike landed", never anything about loan size --
    // and principal is private, so mark_default could not compute a proportional value anyway.
    global STRIKE_VALUE: u128 = 100;
    // Domain separator for deriving the strike randomness from the loan id.
    global STRIKE_RANDOMNESS_DOM_SEP: Field = 0x5712153;
    // DEMO ONLY: when true, mark_loan_late / mark_default skip their timestamp gates (overdue /
    // grace-period checks), so standing transitions can be exercised without warping the sandbox
    // clock. The STATUS gates stay enforced. Set false for anything resembling production.
    global DISABLE_TIME_CHECKS: bool = true;

    #[derive(Eq, Packable, Serialize, Deserialize)]
    pub struct LoanTerms {
        principal: u128,
        apr_in_bps: u32,
        loan_duration_in_secs: u64,
        payment_freq_in_secs: u64,
    }

    // Don't add anymore fields here as we are at the limit of 8 for a note
    #[derive(Eq, Packable, Serialize, Deserialize)]
    #[note]
    pub struct LoanNote {
        loan_id: Field,
        loan_terms: LoanTerms,
        current_payment_count: u32,
        starting_timestamp: u64,
        /// GOOD_STANDING / LATE
        loan_status: u8,
    }

    /// Derived amortised repayment figures.
    struct LoanSchedule {
        number_of_payments: u32,
        periodic_rate_scaled: u128, // periodic rate i, scaled by RATE_SCALE
        payment: u128, // fixed amortised payment per period (the final period may be smaller)
        total_owed: u128, // sum of all payments over the life of the loan
    }

    #[derive(Eq, Packable)]
    #[note]
    pub struct CreditLineNote {
        owner_id: Field,
        limit: u128,
        drawn: u128,
        // Use an id for the loan now.
        loan_count: u32,
        // Active / Default / Inactive
        status: u8,
    }

    #[derive(Eq, Packable, Serialize, Deserialize)]
    #[note]
    pub struct RepaymentReceipt {
        owner_id: Field,
        loan_terms: LoanTerms,
        total_repaid: u128,
        /// GOOD_STANDING / LATE
        loan_status: u8,
    }

    #[derive(Deserialize, Eq, Packable, Serialize)]
    pub struct LoanStatusPublic {
        // When the next payment is due
        next_heartbeat_ts: u64,
        // Partial strike-note commitment prepared at draw_down; mark_default completes it.
        // TODO(privacy): this is H(agency_id), deterministic per subject, so all of a borrower's
        // loans carry the same value here -- publicly linking them at draw time. Salting it requires
        // dropping assert_score's select on partial_commitment first (integrity then rests on the
        // accumulator match alone).
        partial_strike_note_commit: Field,
        /// GOOD_STANDING / LATE
        loan_status: u8,
    }

    /// Public marker that a loan exists. Emitted once per draw_down so off-chain readers (the
    /// lender's loan book) can enumerate loan ids -- the loan_status map alone is not iterable.
    /// Deliberately carries ONLY the id and first due time: the terms stay private to the borrower.
    #[event]
    struct LoanOpened {
        loan_id: Field,
        next_payment_ts: u64,
    }

    /// Emitted on every public status transition (repayment heartbeat, late, cured, closed,
    /// default) so off-chain readers (the lender's loan book) can track standing without
    /// re-walking storage. Same privacy stance as LoanOpened: id + timing only, no terms.
    #[event]
    struct LoanStatusChanged {
        loan_id: Field,
        loan_status: u8,
        next_heartbeat_ts: u64,
    }

    #[storage]
    struct Storage<Context> {
        active_loans: Owned<PrivateSet<LoanNote, Context>, Context>,
        credit_lines: Owned<PrivateMutable<CreditLineNote, Context>, Context>,
        repayment_receipts: Owned<PrivateSet<RepaymentReceipt, Context>, Context>,

        // Public
        //minimum_reputation: PublicMutable<u64, Context>,
        // This is temporary because it's leaky but a nicer private solution needs private shared state
        loan_status: Map<Field, PublicMutable<LoanStatusPublic, Context>, Context>,

        // Public Immutables
        vault_contract: PublicImmutable<AztecAddress, Context>,
        // The credit agency that gates borrowing. The lending pool reaches reputation THROUGH the
        // credit agency (which itself connects to the reputation contract), not directly.
        credit_agency: PublicImmutable<AztecAddress, Context>,
    }

    #[external("public")]
    #[initializer]
    fn constructor(vault: AztecAddress, credit_agency: AztecAddress) {
        assert(!vault.is_zero(), "vault cannot be zero");
        assert(!credit_agency.is_zero(), "credit agency cannot be zero");
        self.storage.vault_contract.initialize(vault);
        self.storage.credit_agency.initialize(credit_agency);
    }

    #[external("public")]
    #[view]
    fn get_credit_agency() -> AztecAddress {
        self.storage.credit_agency.read()
    }

    #[external("public")]
    #[only_self]
    fn set_loan_status(loan_id: Field, next_heartbeat_ts: u64, partial_strike_note_commit: Field) {
        self.storage.loan_status.at(loan_id).write(
            LoanStatusPublic {
                next_heartbeat_ts,
                loan_status: GOOD_STANDING,
                partial_strike_note_commit,
            },
        );
        self.emit(LoanOpened { loan_id, next_payment_ts: next_heartbeat_ts });
    }

    /// Current public status mirror for a loan: when the next payment is due + standing.
    /// Anyone (e.g. the lender's loan book) can read this; the terms remain private.
    #[external("public")]
    #[view]
    fn get_loan_status(loan_id: Field) -> pub LoanStatusPublic {
        self.storage.loan_status.at(loan_id).read()
    }

    #[external("public")]
    #[only_self]
    fn update_loan_status(loan_id: Field, next_heartbeat_ts: u64, closed: bool) {
        let mut s = self.storage.loan_status.at(loan_id).read();
        if closed {
            s.loan_status = CLOSED;
        } else {
            // If the loan_status was late, we dont go back to GOOD_STANDING, insteade it's just CURED
            if s.loan_status == LATE {
                s.loan_status = CURED;
            } else {
                s.loan_status = GOOD_STANDING;
            }
            s.next_heartbeat_ts = next_heartbeat_ts;
        }
        self.storage.loan_status.at(loan_id).write(s);
        self.emit(
            LoanStatusChanged {
                loan_id,
                loan_status: s.loan_status,
                next_heartbeat_ts: s.next_heartbeat_ts,
            },
        );
    }

    #[external("public")]
    fn mark_loan_late(loan_id: Field) {
        let mut s = self.storage.loan_status.at(loan_id).read();
        assert(s.next_heartbeat_ts != 0, "unknown loan");
        assert(s.loan_status == GOOD_STANDING, "not markable");
        if !DISABLE_TIME_CHECKS {
            assert(self.context.timestamp() > s.next_heartbeat_ts, "not overdue yet");
        }
        s.loan_status = LATE;
        self.storage.loan_status.at(loan_id).write(s);
        self.emit(
            LoanStatusChanged {
                loan_id,
                loan_status: s.loan_status,
                next_heartbeat_ts: s.next_heartbeat_ts,
            },
        );
    }

    #[external("public")]
    fn mark_default(loan_id: Field) {
        let mut s = self.storage.loan_status.at(loan_id).read();
        assert(s.next_heartbeat_ts != 0, "unknown loan");
        let active = (s.loan_status == GOOD_STANDING) | (s.loan_status == LATE);
        assert(active, "not markable");
        if !DISABLE_TIME_CHECKS {
            assert(
                self.context.timestamp() > s.next_heartbeat_ts + DEFAULT_GRACE_SECS,
                "not in default yet",
            );
        }
        s.loan_status = DEFAULT;
        self.storage.loan_status.at(loan_id).write(s);
        self.emit(
            LoanStatusChanged {
                loan_id,
                loan_status: s.loan_status,
                next_heartbeat_ts: s.next_heartbeat_ts,
            },
        );
        // Fire the strike prepared at draw_down: completes the borrower's private StrikeNote and
        // advances the public accumulator, both keyed by the stored subject commitment -- no
        // subject id or address appears here. The nonce must be the loan_id (what draw_down passed
        // to prepare_strike); randomness is derived from it so the permissionless caller supplies
        // nothing. Skipped for pre-feature loans (zero commitment).
        if s.partial_strike_note_commit != 0 {
            let randomness = poseidon2_hash_with_separator([loan_id], STRIKE_RANDOMNESS_DOM_SEP);
            let agency = self.storage.credit_agency.read();
            self.call(CreditAgency::at(agency).complete_strike(
                s.partial_strike_note_commit,
                STRIKE_VALUE,
                randomness,
                loan_id,
            ));
        }
        // NOTE: pool write-down deliberately omitted for now (we're only identifying the default).
    }

    #[external("private")]
    fn open_credit_line(owner_id: Field, agency_id: Field, score: u128) {
        // TODO: Authenticate owner_id
        let owner = self.msg_sender();
        // `owner_id` is this contract's scoped id; `agency_id` is the credit agency's scoped id for the
        // SAME subject (per-contract scoped hashes differ). Verify they share a preimage before using
        // the agency-scoped id across the boundary.
        assert_linked(owner_id, agency_id);
        // Bind the claimed `score` to the credit agency: it asserts that the subject's recorded score
        // notes, NET of strikes (verified against the public strike accumulator), sum to exactly
        // `score` (reverts otherwise) so the limit can't be opened on a fabricated score or by hiding
        // strikes. The agency looks up the subject's pubkey from `agency_id`.
        let agency = self.storage.credit_agency.read();
        self.call(CreditAgency::at(agency).assert_score(owner, agency_id, score));
        // Derive the credit limit from the (now agency-verified) score via the linear band mapping.
        let limit = credit_limit_for_score(score);
        let initial_note = CreditLineNote { owner_id, limit, drawn: 0, loan_count: 0, status: 1 };
        self.storage.credit_lines.at(owner).initialize(initial_note).deliver(
            MessageDelivery::onchain_constrained(),
        );
    }

    #[external("private")]
    fn draw_down(owner_id: Field, agency_id: Field, loan_terms: LoanTerms) {
        // TODO: Check reputation against reputation contract
        // TODO: Authenticate owner_id
        let owner = self.msg_sender();
        // noir tax - but it stops a double read (CHECK IF KERNEL SQUASHING SAVES US HERE)
        // need mutable reference here since the the `replace` closure cant infer
        let mut new_loan_count: u32 = 0;
        let new_loan_count_ref = &mut new_loan_count;

        // Update credit line
        self
            .storage
            .credit_lines
            .at(owner)
            .replace(|note| {
                assert_eq(owner_id, note.owner_id);
                assert_eq(note.status, 1); // Is active
                assert(note.limit >= loan_terms.principal + note.drawn, "Exceeds limit");
                // yuck yuck
                *new_loan_count_ref = note.loan_count + 1;
                CreditLineNote {
                    owner_id: note.owner_id,
                    drawn: note.drawn + loan_terms.principal,
                    limit: note.limit,
                    loan_count: note.loan_count + 1,
                    status: note.status,
                }
            })
            .deliver(MessageDelivery::onchain_constrained());
        // Validate terms + enforce divisibility at creation time. The figures are
        // discarded here -- they are recomputed on repay rather than persisted, so
        // the loan note stays within the protocol's max packed length.
        let _ = compute_schedule(loan_terms);

        // Make loan note
        let loan_id = poseidon2_hash([owner_id, new_loan_count as Field]);
        self
            .storage
            .active_loans
            .at(owner)
            .insert(
                LoanNote {
                    loan_id,
                    loan_terms,
                    current_payment_count: 0,
                    starting_timestamp: self.context.get_anchor_block_header().timestamp(),
                    loan_status: 0,
                },
            )
            .deliver(MessageDelivery::onchain_constrained());
        // Call the token contract to send from the public pool balance to the private user account
        let vault_addr = self.storage.vault_contract.read();
        self.call(Vault::at(vault_addr).disburse_loan(owner, loan_terms.principal));

        // Prepare the strike fired on default: the partial note commits to the borrower's
        // agency-scoped subject id, is delivered to `owner` (= msg_sender, the borrower -- the note
        // recipient MUST be the borrower), and binds THIS contract as the only legal completer,
        // with loan_id as the per-loan nonce (so multiple loans don't collide on the validity
        // nullifier). mark_default later supplies the same loan_id to fire it.
        let agency = self.storage.credit_agency.read();
        let partial_strike_note_commit =
            self.call(CreditAgency::at(agency).prepare_strike(owner, agency_id, owner_id, loan_id));

        // Finally update the public loan status (LEAKY)
        let next_heartbeat_ts =
            self.context.get_anchor_block_header().timestamp() + loan_terms.payment_freq_in_secs;
        self.enqueue_self.set_loan_status(loan_id, next_heartbeat_ts, partial_strike_note_commit)
    }

    #[external("private")]
    fn repay(loan_id: Field, nonce: Field) {
        // Retrieve and nullify note
        let owner = self.msg_sender();
        let options = NoteGetterOptions::new()
            .select(LoanNote::properties().loan_id, Comparator.EQ, loan_id)
            .set_limit(1);
        let notes = self.storage.active_loans.at(owner).pop_notes(options);
        assert(notes.len() == 1, "Loan Not Found");

        let note = notes.get_unchecked(0);
        // Recompute the schedule from the stored terms (same figures draw_down derived).
        let schedule = compute_schedule(note.loan_terms);
        // The amortised split for THIS payment: the total due is the fixed payment for every period
        // except the last (which clears the residual), and the principal portion grows each period as
        // the balance declines. payment_number is 1-based.
        let payment_number = note.current_payment_count + 1;
        let (amount_paid, principal_portion) = payment_split(
            note.loan_terms.principal,
            schedule.periodic_rate_scaled,
            schedule.payment,
            schedule.number_of_payments,
            payment_number,
        );
        if payment_number == schedule.number_of_payments {
            // Loan fully repaid: release the drawn principal back to the credit line,
            // capturing owner_id from the credit line we are already replacing.
            let mut owner_id: Field = 0;
            let owner_id_ref = &mut owner_id;
            self
                .storage
                .credit_lines
                .at(owner)
                .replace(|credit_line| {
                    *owner_id_ref = credit_line.owner_id;
                    CreditLineNote {
                        owner_id: credit_line.owner_id,
                        limit: credit_line.limit,
                        drawn: credit_line.drawn - note.loan_terms.principal,
                        loan_count: credit_line.loan_count,
                        status: credit_line.status,
                    }
                })
                .deliver(MessageDelivery::onchain_constrained());
            // Make repayment receipt
            let new_note = RepaymentReceipt {
                owner_id,
                loan_terms: note.loan_terms,
                total_repaid: schedule.total_owed,
                loan_status: note.loan_status,
            };
            self.storage.repayment_receipts.at(owner).insert(new_note).deliver(
                MessageDelivery::onchain_constrained(),
            );
            self.enqueue_self.update_loan_status(loan_id, 0, true);
        } else {
            // Make new note that has one less payment left
            let new_note = LoanNote {
                loan_id: note.loan_id,
                loan_terms: note.loan_terms,
                current_payment_count: note.current_payment_count + 1,
                starting_timestamp: note.starting_timestamp,
                loan_status: note.loan_status,
            };
            self.storage.active_loans.at(owner).insert(new_note).deliver(
                MessageDelivery::onchain_constrained(),
            );
            // + 2 because current_payment_count is before this increment, so after this payment count is + 1 and the next payment is due at +2
            let next_due = note.starting_timestamp
                + ((note.current_payment_count as u64) + 2) * note.loan_terms.payment_freq_in_secs;
            self.enqueue_self.update_loan_status(loan_id, next_due, false);
        }

        // Record the repayment in the vault (this period's amortised principal portion).
        let vault_addr = self.storage.vault_contract.read();
        self.call(Vault::at(vault_addr).record_repayment(
            owner,
            amount_paid,
            principal_portion,
            nonce,
        ));
    }

    /// Read the caller's active loans off-chain, via the PXE's discovered notes (utility, not a tx).
    /// The label for each loan lives in browser state (loanLabels), keyed by loan_id, since the
    /// LoanNote has no spare field for one.
    #[external("utility")]
    unconstrained fn get_active_loans(
        owner: AztecAddress,
    ) -> BoundedVec<LoanNote, MAX_NOTES_PER_PAGE> {
        self.storage.active_loans.at(owner).view_notes(NoteViewerOptions::new())
    }

    /// Read the caller's repayment receipts off-chain, via the PXE's discovered notes (utility, not
    /// a tx). One receipt is minted per fully repaid loan.
    #[external("utility")]
    unconstrained fn get_repayment_receipts(
        owner: AztecAddress,
    ) -> BoundedVec<RepaymentReceipt, MAX_NOTES_PER_PAGE> {
        self.storage.repayment_receipts.at(owner).view_notes(NoteViewerOptions::new())
    }

    /// The caller's on-chain credit limit (the CreditLineNote's `limit`), or 0 if no line is open.
    /// Utility read for the UI so it shows/gates on the stored limit instead of a hardcoded value.
    #[external("utility")]
    unconstrained fn get_credit_limit(owner: AztecAddress) -> u128 {
        if self.storage.credit_lines.at(owner).is_initialized() {
            self.storage.credit_lines.at(owner).view_note().limit
        } else {
            0
        }
    }

    /// Integer division rounded up.
    #[contract_library_method]
    fn ceil_div(a: u128, b: u128) -> u128 {
        (a + b - 1) / b
    }

    /// Asserts two per-contract SCOPED ids are derived from the same underlying subject preimage.
    /// Ids are scoped per contract (different hashes for the same subject), so a cross-contract id
    /// handoff must be linked back to a common preimage.
    /// STUB: the real check takes the subject preimage as a private witness and asserts
    /// scope_hash(preimage, this_scope) == id_a and scope_hash(preimage, other_scope) == id_b.
    #[contract_library_method]
    fn assert_linked(id_a: Field, id_b: Field) {
        // TODO: recompute + assert both scoped hashes from a shared preimage. No-op for now.
        let _ = id_a;
        let _ = id_b;
    }

    /// Linear credit-score -> credit-limit mapping. The score is clamped to [MIN_SCORE, MAX_SCORE],
    /// scaled to the [MIN_LIMIT, MAX_LIMIT] band, and rounded to the nearest 100 (whole token units):
    ///   limit = MIN_LIMIT + (score - MIN_SCORE) * (MAX_LIMIT - MIN_LIMIT) / (MAX_SCORE - MIN_SCORE)
    /// Multiply before dividing (integer math); the product stays tiny, well within u128.
    #[contract_library_method]
    fn credit_limit_for_score(score: u128) -> u128 {
        let s = if score < MIN_SCORE {
            MIN_SCORE
        } else if score > MAX_SCORE {
            MAX_SCORE
        } else {
            score
        };
        let raw = MIN_LIMIT + (s - MIN_SCORE) * (MAX_LIMIT - MIN_LIMIT) / (MAX_SCORE - MIN_SCORE);
        // Round to the nearest $100 == 1_000_000 base units (4dp scaling of the old "nearest 100").
        ((raw + 500_000) / 1_000_000) * 1_000_000
    }

    /// Periodic interest rate i = (apr / 10_000) * (payment_freq / year), scaled by RATE_SCALE.
    #[contract_library_method]
    fn periodic_rate_scaled(loan_terms: LoanTerms) -> u128 {
        (loan_terms.apr_in_bps as u128) * (loan_terms.payment_freq_in_secs as u128) * RATE_SCALE
            / (10_000 * SECS_PER_YEAR)
    }

    /// Fixed amortised payment P = principal * i * (1+i)^N / ((1+i)^N - 1), in whole token units,
    /// rounded up (so every period covers its interest and the final period absorbs the residual).
    /// i == 0 (no interest) -> equal principal installments, rounded up. Works for any values.
    #[contract_library_method]
    fn amortised_payment(principal: u128, i: u128, n: u32) -> u128 {
        if i == 0 {
            ceil_div(principal, n as u128)
        } else {
            // pow = (1+i)^N in RATE_SCALE fixed point (loop bounded to MAX_PAYMENTS, gated on j < n).
            let one_plus_i = RATE_SCALE + i;
            let mut pow = RATE_SCALE;
            for j in 0..MAX_PAYMENTS {
                if j < n {
                    pow = pow * one_plus_i / RATE_SCALE;
                }
            }
            // P = principal * i * pow / (RATE_SCALE * (pow - RATE_SCALE)). Multiply BEFORE any divide so
            // a small principal*i (e.g. a tiny daily rate where principal*i < RATE_SCALE) is not
            // truncated to zero. u128 has ample headroom: principal*i*pow stays well under 2^128.
            let num = principal * i * pow;
            let den = RATE_SCALE * (pow - RATE_SCALE);
            ceil_div(num, den)
        }
    }

    /// Walk the declining balance and return the k-th (1-based) payment's (amount_due,
    /// principal_portion). Interest accrues in RATE_SCALE-scaled units and is only charged in whole
    /// token units as the cumulative accrual crosses a unit boundary, carrying the sub-unit remainder
    /// (so high-frequency low-rate loans accrue their true interest instead of flooring to zero each
    /// period). Each period's principal is capped at the outstanding balance, so the schedule can
    /// never overdraw; the final period clears whatever balance remains.
    #[contract_library_method]
    fn payment_split(principal: u128, i: u128, payment: u128, n: u32, k: u32) -> (u128, u128) {
        let mut balance = principal;
        let mut accrued: u128 = 0; // interest accrued so far, RATE_SCALE-scaled
        let mut charged: u128 = 0; // whole-unit interest charged so far
        let mut due: u128 = 0;
        let mut principal_portion: u128 = 0;
        for j in 0..MAX_PAYMENTS {
            let period = j + 1; // 1-based
            if period <= n {
                accrued += balance * i;
                let interest = accrued / RATE_SCALE - charged; // newly-crossed whole units
                charged += interest;
                let want = if period == n {
                    balance
                } else if payment > interest {
                    payment - interest
                } else {
                    0
                };
                let p = if want < balance { want } else { balance };
                let d = if period == n {
                    balance + interest
                } else {
                    interest + p
                };
                if period == k {
                    due = d;
                    principal_portion = p;
                }
                balance -= p;
            }
        }
        (due, principal_portion)
    }

    /// Sum of every payment over the life of the loan (principal + total interest). Same carry+clamp
    /// walk as payment_split, so the figures agree.
    #[contract_library_method]
    fn total_owed_amount(principal: u128, i: u128, payment: u128, n: u32) -> u128 {
        let mut balance = principal;
        let mut accrued: u128 = 0;
        let mut charged: u128 = 0;
        let mut total: u128 = 0;
        for j in 0..MAX_PAYMENTS {
            let period = j + 1;
            if period <= n {
                accrued += balance * i;
                let interest = accrued / RATE_SCALE - charged;
                charged += interest;
                let want = if period == n {
                    balance
                } else if payment > interest {
                    payment - interest
                } else {
                    0
                };
                let p = if want < balance { want } else { balance };
                let d = if period == n {
                    balance + interest
                } else {
                    interest + p
                };
                total = total + d;
                balance -= p;
            }
        }
        total
    }

    /// Derive the amortised repayment schedule from loan terms. Pure + deterministic, so draw_down
    /// (validation) and repay (recomputation) always agree. Works for ANY principal/rate/term: the
    /// final payment absorbs the rounding residual so the balance clears to exactly zero.
    #[contract_library_method]
    fn compute_schedule(loan_terms: LoanTerms) -> LoanSchedule {
        assert(loan_terms.payment_freq_in_secs != 0, "Payment frequency cannot be 0");
        assert(
            loan_terms.loan_duration_in_secs % loan_terms.payment_freq_in_secs == 0,
            "Term not divisible by frequency",
        );
        let number_of_payments: u32 =
            (loan_terms.loan_duration_in_secs / loan_terms.payment_freq_in_secs) as u32;
        assert(number_of_payments > 0, "loan duration shorter than one payment period");
        assert(number_of_payments <= MAX_PAYMENTS, "too many payments");
        let i = periodic_rate_scaled(loan_terms);
        let payment = amortised_payment(loan_terms.principal, i, number_of_payments);
        let total_owed = total_owed_amount(loan_terms.principal, i, payment, number_of_payments);
        LoanSchedule { number_of_payments, periodic_rate_scaled: i, payment, total_owed }
    }

    /// Amortisation invariants on a deliberately NON-divisible loan: principal not divisible by the
    /// number of payments, and an APR that produces a non-terminating periodic rate. We assert the
    /// per-period principal portions telescope to exactly the principal (so the vault accounting and
    /// the declining balance both clear to zero) and that the dues sum to total_owed.
    #[test]
    fn amortisation_clears_exactly_non_divisible() {
        // 7 monthly payments (month = year/12), 12.34% APR, principal 1000 (not divisible by 7).
        let month: u64 = SECS_PER_YEAR as u64 / 12;
        let loan_terms = LoanTerms {
            principal: 1000,
            apr_in_bps: 1234,
            loan_duration_in_secs: month * 7,
            payment_freq_in_secs: month,
        };
        let schedule = compute_schedule(loan_terms);
        assert(schedule.number_of_payments == 7, "expected 7 payments");
        // Concrete values pinned against the TS mirror (app/src/data/loanSchedule.ts) for the SAME
        // inputs, proving byte-for-byte parity of the two integer implementations.
        assert(schedule.periodic_rate_scaled == 10283333, "periodic rate must match the TS mirror");
        assert(schedule.payment == 149, "fixed payment must match the TS mirror");
        assert(schedule.total_owed == 1041, "total owed must match the TS mirror");

        let mut principal_sum: u128 = 0;
        let mut due_sum: u128 = 0;
        for k in 1..8 {
            let (due, principal_portion) = payment_split(
                loan_terms.principal,
                schedule.periodic_rate_scaled,
                schedule.payment,
                schedule.number_of_payments,
                k,
            );
            assert(due > 0, "every payment is positive");
            assert(principal_portion <= due, "principal portion cannot exceed the payment");
            principal_sum += principal_portion;
            due_sum += due;
        }
        // Principal portions clear the balance to exactly zero (no dust, no overrun).
        assert(principal_sum == loan_terms.principal, "principal portions must sum to principal");
        // Dues sum to the advertised total owed.
        assert(due_sum == schedule.total_owed, "dues must sum to total_owed");
        // There is interest, so the borrower repays more than the principal.
        assert(schedule.total_owed > loan_terms.principal, "amortised loan accrues interest");
    }

    /// Zero-interest loan: payment is principal split as evenly as possible (ceil), final period
    /// absorbs the smaller residual, and the portions still clear to exactly the principal.
    #[test]
    fn amortisation_zero_interest_clears_exactly() {
        let month: u64 = SECS_PER_YEAR as u64 / 12;
        let loan_terms = LoanTerms {
            principal: 1000,
            apr_in_bps: 0,
            loan_duration_in_secs: month * 3,
            payment_freq_in_secs: month,
        };
        let schedule = compute_schedule(loan_terms);
        assert(schedule.periodic_rate_scaled == 0, "zero apr => zero periodic rate");
        assert(schedule.total_owed == loan_terms.principal, "zero interest => owe only principal");

        let mut principal_sum: u128 = 0;
        for k in 1..4 {
            let (_due, principal_portion) = payment_split(
                loan_terms.principal,
                schedule.periodic_rate_scaled,
                schedule.payment,
                schedule.number_of_payments,
                k,
            );
            principal_sum += principal_portion;
        }
        assert(principal_sum == loan_terms.principal, "principal portions must sum to principal");
    }

    /// Small, high-frequency loan: $1000 over 30 daily payments at 7.2% APR. The per-period interest
    /// (~$0.20) is below one whole token unit, so a naive per-period floor would charge ZERO interest
    /// and (via the old formula) even a $0 payment. The carry-remainder accrual captures the true
    /// interest, and the payment is the amortised installment. Pinned against the TS mirror.
    #[test]
    fn amortisation_small_daily_accrues_carried_interest() {
        let day: u64 = 86_400;
        let loan_terms = LoanTerms {
            principal: 1000,
            apr_in_bps: 720,
            loan_duration_in_secs: day * 30,
            payment_freq_in_secs: day,
        };
        let schedule = compute_schedule(loan_terms);
        assert(schedule.number_of_payments == 30, "expected 30 daily payments");
        assert(schedule.payment == 34, "payment must be the amortised installment, never zero");
        assert(
            schedule.total_owed == 1003,
            "carried interest must be charged (total owed > principal)",
        );

        let mut principal_sum: u128 = 0;
        for j in 0..30 {
            let (due, principal_portion) = payment_split(
                1000,
                schedule.periodic_rate_scaled,
                schedule.payment,
                30,
                j + 1,
            );
            assert(due > 0, "every daily payment is positive");
            principal_sum += principal_portion;
        }
        assert(principal_sum == 1000, "principal portions must sum to principal");
    }

    /// Tiny principal whose rounded payment would overshoot: $50 over 30 daily payments. The balance
    /// is exhausted before the final period, so later periods clamp to zero rather than overdrawing
    /// (which would panic on u128 subtraction). Principal still telescopes to exactly the loan amount.
    #[test]
    fn amortisation_tiny_principal_finishes_without_overdraw() {
        let day: u64 = 86_400;
        let loan_terms = LoanTerms {
            principal: 50,
            apr_in_bps: 720,
            loan_duration_in_secs: day * 30,
            payment_freq_in_secs: day,
        };
        let schedule = compute_schedule(loan_terms);
        assert(schedule.payment == 2, "payment is ceil(principal / payments)");
        assert(schedule.total_owed == 50, "interest below one unit per period rounds away here");

        let mut principal_sum: u128 = 0;
        for j in 0..30 {
            let (_due, principal_portion) = payment_split(
                50,
                schedule.periodic_rate_scaled,
                schedule.payment,
                30,
                j + 1,
            );
            principal_sum += principal_portion;
        }
        assert(principal_sum == 50, "principal portions must sum to principal, with no overdraw");
    }

    /// Linear credit-score -> limit mapping: clamps out-of-range scores and scales the band. Pinned
    /// against the TS mirror (app/src/data/creditScore.ts).
    #[test]
    fn credit_limit_mapping_clamps_and_scales() {
        // Limits are 4dp base units: the old whole-dollar pins ×10^4.
        assert(credit_limit_for_score(300) == 10_000_000, "min score -> min limit ($1,000)");
        assert(credit_limit_for_score(850) == 670_000_000, "max score -> max limit ($67,000)");
        assert(credit_limit_for_score(200) == 10_000_000, "below min clamps to min limit");
        assert(credit_limit_for_score(1000) == 670_000_000, "above max clamps to max limit");
        assert(credit_limit_for_score(417) == 150_000_000, "score 417 -> exactly $15k (demo pin)");
        assert(credit_limit_for_score(575) == 340_000_000, "midpoint scales + rounds to nearest $100");
        assert(credit_limit_for_score(724) == 519_000_000, "matches the TS mirror");
    }

}
