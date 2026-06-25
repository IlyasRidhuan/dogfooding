use aztec::macros::aztec;

#[aztec]
pub contract Lending {
    use vault_contract::Vault;

    use aztec::macros::{
        functions::{external, initializer, internal, only_self},
        notes::note,
        storage::storage,
    };
    use aztec::messages::message_delivery::MessageDelivery;
    use aztec::note::{
        constants::MAX_NOTES_PER_PAGE, note_getter_options::NoteGetterOptions,
        note_interface::NoteProperties, note_viewer_options::NoteViewerOptions,
    };
    use aztec::protocol::{
        address::AztecAddress,
        hash::poseidon2_hash,
        traits::{Deserialize, Packable, Serialize},
    };
    use aztec::state_vars::{Map, Owned, PrivateMutable, PrivateSet, PublicImmutable, PublicMutable};
    use aztec::utils::comparison::Comparator;

    global SECS_PER_YEAR: u128 = 31_536_000; // 365 days
    // Loan statuses
    global GOOD_STANDING: u8 = 0;
    global CLOSED: u8 = 1;
    global LATE: u8 = 2;
    global CURED: u8 = 3;
    global DEFAULT: u8 = 4;
    global DEFAULT_GRACE_SECS: u64 = 30 * 86_400; // overdue past the due date this long -> default-able

    // TIME_SOURCE for the late/default checks (search TIME_SOURCE for usage)
    //  - Public fns (mark_loan_late / mark_default) use `self.context.timestamp()`: the sequencer-set
    //    timestamp of the block the tx lands in. Authoritative and NOT borrower-controlled.
    //  - Private fns (draw_down / repay) use `self.context.get_anchor_block_header().timestamp()`:
    //    the timestamp of the historical "anchor" block the proof is built against. This anchor is
    //    BORROWER-OWNED: the borrower's PXE picks it from any recent (MAX_TX_LIFETIME/1 day) block
    //    within the tx validity window, so private time checks lag real time and are borrower-favorable.
    //  => Claude suggests: treat the public marks as authoritative; treat private recomputation as a best-effort,
    //    borrower-trusted estimate.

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
        /// GOOD_STANDING / LATE / CURED / DEFAULT
        loan_status: u8,
    }

    /// Derived repayment figures.
    struct LoanSchedule {
        number_of_payments: u32,
        total_owed: u128,
        repayment_amount: u128,
        principal_per_repayment: u128,
    }

    // Credit line statuses
    // TODO(MW): Just used existing values here (1 = active), bring in line w loan status?
    global CREDIT_ACTIVE: u8 = 1;
    global CREDIT_DEFAULT: u8 = 2;
    global CREDIT_INACTIVE: u8 = 3;

    #[derive(Eq, Packable, Serialize, Deserialize)]
    #[note]
    pub struct CreditLineNote {
        owner_id: Field,
        limit: u128,
        drawn: u128,
        /// Use an id for the loan now.
        loan_count: u32,
        /// ACTIVE / DEFAULT / INACTIVE
        status: u8,
    }

    // MW Note: added loan_id as part of completion flow for easier getters/match diagram - probably don't need both
    // (TODO(MW)): look into why we had owner_id here, can prove ownership via H(owner_id, stuff) -> loan_id)
    #[derive(Eq, Packable, Serialize, Deserialize)]
    #[note]
    pub struct RepaymentReceipt {
        // owner_id: Field,
        loan_id: Field,
        loan_terms: LoanTerms,
        total_repaid: u128,
        /// CLOSED / CURED
        loan_status: u8,
    }

    #[derive(Eq, Packable, Serialize, Deserialize)]
    pub struct LoanStatusPublic {
        // When the next payment is due
        next_heartbeat_ts: u64,
        /// GOOD_STANDING / CLOSED / LATE / CURED / DEFAULT
        loan_status: u8,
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
    }

    #[external("public")]
    #[initializer]
    fn constructor(vault: AztecAddress) {
        assert(!vault.is_zero(), "vault cannot be zero");
        self.storage.vault_contract.initialize(vault);
    }

    // MW Note: why two fns (set/update) here? just easier to have a simple one to init and one to update existing?
    #[external("public")]
    #[only_self]
    fn set_loan_status(loan_id: Field, next_heartbeat_ts: u64) {
        self.storage.loan_status.at(loan_id).write(
            LoanStatusPublic { next_heartbeat_ts, loan_status: GOOD_STANDING },
        )
    }

    #[external("public")]
    #[only_self]
    fn update_loan_status(loan_id: Field, next_heartbeat_ts: u64, final_payment: bool) {
        let mut s = self.storage.loan_status.at(loan_id).read();
        assert(s.loan_status != DEFAULT, "loan defaulted");
        if final_payment {
            s.loan_status = CLOSED;
            // MW Note: for LoanStatusPublic, CURED is used for active loans, so not updating to CURED here if the loan was LATE/CURED
            // MW Note: not resetting next_heartbeat_ts here since next_heartbeat_ts == 0 is used as signifier for non-existent loan.
            // TODO make sure all getters etc check status before referencing heartbeat
        } else {
            // If the loan_status was late, we don't go back to GOOD_STANDING, instead it's just CURED
            // MW Note: But then a CURED loan goes to GOOD_STANDING - intentional?
            if s.loan_status == LATE {
                // TODO(MW): Change to (s.loan_status == LATE) | (s.loan_status == CURED)?
                s.loan_status = CURED;
            } else {
                s.loan_status = GOOD_STANDING;
            }
            s.next_heartbeat_ts = next_heartbeat_ts;
        }
        self.storage.loan_status.at(loan_id).write(s);
    }

    #[external("public")]
    fn mark_loan_late(loan_id: Field) {
        let mut s = self.storage.loan_status.at(loan_id).read();
        assert(s.next_heartbeat_ts != 0, "unknown loan");
        // MW Note: changed below from just GOOD_STANDING to allow a previously CURED loan to be marked late
        // on a future payment
        let active =
            (s.loan_status == GOOD_STANDING) | (s.loan_status == LATE) | (s.loan_status == CURED);
        assert(active, "not markable");
        // See TIME_SOURCE note - public timestamp
        assert(self.context.timestamp() > s.next_heartbeat_ts, "not overdue yet");
        s.loan_status = LATE;
        self.storage.loan_status.at(loan_id).write(s);
    }

    #[external("public")]
    fn mark_default(loan_id: Field) {
        let mut s = self.storage.loan_status.at(loan_id).read();
        assert(s.next_heartbeat_ts != 0, "unknown loan");
        let active =
            (s.loan_status == GOOD_STANDING) | (s.loan_status == LATE) | (s.loan_status == CURED);
        assert(active, "not markable");
        // See TIME_SOURCE note - public timestamp
        assert(
            self.context.timestamp() > s.next_heartbeat_ts + DEFAULT_GRACE_SECS,
            "not in default yet",
        );
        s.loan_status = DEFAULT;
        self.storage.loan_status.at(loan_id).write(s);
        // NOTE: pool write-down deliberately omitted for now (we're only identifying the default).
    }

    // TODO: Credit line limit should be derived from reputation
    #[external("private")]
    fn open_credit_line(owner_id: Field, /* TEMP FOR APP: */limit: u128) {
        // TODO: Authenticate owner_id
        let owner = self.msg_sender();
        let initial_note =
            CreditLineNote { owner_id, limit, drawn: 0, loan_count: 0, status: CREDIT_ACTIVE };
        self.storage.credit_lines.at(owner).initialize(initial_note).deliver(
            MessageDelivery.ONCHAIN_CONSTRAINED,
        );
    }

    #[external("private")]
    fn draw_down(owner_id: Field, loan_terms: LoanTerms) -> bool {
        // TODO: Check reputation against reputation contract
        // TODO: Authenticate owner_id
        let owner = self.msg_sender();
        // See TIME_SOURCE note - private timestamp
        let current_ts = self.context.get_anchor_block_header().timestamp();
        // noir tax - but it stops a double read (CHECK IF KERNEL SQUASHING SAVES US HERE)
        // need mutable reference here since the `replace` closure can't infer
        let mut new_loan_count: u32 = 0;
        let new_loan_count_ref = &mut new_loan_count;

        // MW Note: a borrower could let a loan default and not interact with the contract,
        // never updating their credit line, so could call this fn again and take out a new loan.
        // Ideally with shared private state, the lender could set CREDIT_DEFAULT and prevent this,
        // but for now we check the open loans.
        // TODO(MW): Like in repay(), I'm not asserting to allow for credit line updates. Either just
        // revert and avoid any updates OR also update the loan notes.
        // TODO(MW): Allow borrowers with LATE loans to take out new ones?

        let any_defaulted = &mut false;
        // NOTE: Limited by MAX_NOTES_PER_PAGE - a defaulted loan at i > MAX_NOTES_PER_PAGE could skip below
        let loans = self.storage.active_loans.at(owner).get_notes(NoteGetterOptions::new());
        loans.for_each(|note| {
            // TODO: if new_status != note.status update loan note?
            let new_status = compute_current_loan_status(note.note, current_ts);
            // TODO(MW): possibly enqueuing MAX_NOTES_PER_PAGE calls here - maybe skip
            if new_status == LATE {
                self.enqueue_self.mark_loan_late(note.note.loan_id);
            } else if new_status == DEFAULT {
                // yuck yuck
                *any_defaulted = true;
                self.enqueue_self.mark_default(note.note.loan_id);
            }
        });

        // Update credit line
        self
            .storage
            .credit_lines
            .at(owner)
            .replace(|note| {
                assert_eq(owner_id, note.owner_id);
                assert_eq(note.status, CREDIT_ACTIVE);
                // yuck yuck
                *new_loan_count_ref = note.loan_count + 1;
                // TODO(MW): rework gross if statement
                let updated_note = if *any_defaulted {
                    CreditLineNote {
                        owner_id: note.owner_id,
                        drawn: note.drawn,
                        limit: note.limit,
                        loan_count: note.loan_count,
                        status: CREDIT_DEFAULT,
                    }
                } else {
                    // Only assert below on non-default so the update above goes through:
                    assert(note.limit >= loan_terms.principal + note.drawn, "Exceeds limit");
                    CreditLineNote {
                        owner_id: note.owner_id,
                        drawn: note.drawn + loan_terms.principal,
                        limit: note.limit,
                        loan_count: note.loan_count + 1,
                        status: note.status,
                    }
                };
                updated_note
            })
            .deliver(MessageDelivery.ONCHAIN_CONSTRAINED);
        // Validate terms + enforce divisibility at creation time. The figures are
        // discarded here -- they are recomputed on repay rather than persisted, so
        // the loan note stays within the protocol's max packed length.
        let _ = compute_schedule(loan_terms);

        if !*any_defaulted {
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
                        starting_timestamp: current_ts,
                        loan_status: GOOD_STANDING,
                    },
                )
                .deliver(MessageDelivery.ONCHAIN_CONSTRAINED);
            // Call the token contract to send from the public pool balance to the private user account
            let vault_addr = self.storage.vault_contract.read();
            self.call(Vault::at(vault_addr).disburse_loan(owner, loan_terms.principal));

            // Finally update the public loan status (LEAKY) (See TIME_SOURCE note - private timestamp)
            let next_heartbeat_ts = self.context.get_anchor_block_header().timestamp()
                + loan_terms.payment_freq_in_secs;
            self.enqueue_self.set_loan_status(loan_id, next_heartbeat_ts)
        }

        // TODO(MW): returning true = successful draw just for easier app err messages, can remove
        !*any_defaulted
    }

    // TODO(MW): Ugly
    struct Payment {
        total_amount_paid: u128,
        principal_paid: u128,
    }

    #[external("private")]
    fn repay(loan_id: Field, nonce: Field) {
        // Retrieve and nullify note
        let owner = self.msg_sender();
        // See TIME_SOURCE note - private timestamp
        let current_ts = self.context.get_anchor_block_header().timestamp();
        let options = NoteGetterOptions::new()
            .select(LoanNote::properties().loan_id, Comparator.EQ, loan_id)
            .set_limit(1);
        // TODO(MW): Double check how set_limit works here - assuming below is constrained to return either 0 or 1 notes.
        // If so we should be ok to check len is 1 since uniqueness should be guaranteed by incrementing loan count in draw_down.
        let notes = self.storage.active_loans.at(owner).pop_notes(options);
        assert(notes.len() == 1, "Loan Not Found");

        let note = notes.get_unchecked(0);
        // Defaulted and state already handled:
        assert(note.loan_status != DEFAULT, "loan defaulted");
        // Recompute the schedule from the stored terms (same figures draw_down derived).
        let schedule = compute_schedule(note.loan_terms);
        let current_status = compute_current_loan_status(note, current_ts);
        if current_status == LATE {
            // TODO(MW): Ideally we update the public status once (at repayment below), but
            // update_loan_status() doesn't check if the loan became late since the last update, so would set
            // GOOD/CLOSED rather than CURED otherwise. TODO: rework pub updates
            self.enqueue_self.mark_loan_late(loan_id);
        }
        if current_status == DEFAULT {
            // Loan defaulted (and state yet to be handled)
            // We don't want to revert here since we want to update the loan note and credit line in private (right?)
            // Update Loan
            // TODO(MW): Should this be in active loans? Or just removed?
            self
                .storage
                .active_loans
                .at(owner)
                .insert(
                    LoanNote {
                        loan_id: note.loan_id,
                        loan_terms: note.loan_terms,
                        current_payment_count: note.current_payment_count,
                        starting_timestamp: note.starting_timestamp,
                        loan_status: DEFAULT,
                    },
                )
                .deliver(MessageDelivery.ONCHAIN_CONSTRAINED);
            self.enqueue_self.mark_default(loan_id);
            // Update Credit Line
            self
                .storage
                .credit_lines
                .at(owner)
                .replace(|credit_line| {
                    CreditLineNote {
                        owner_id: credit_line.owner_id,
                        limit: credit_line.limit,
                        drawn: credit_line.drawn,
                        loan_count: credit_line.loan_count,
                        status: CREDIT_DEFAULT,
                    }
                })
                .deliver(MessageDelivery.ONCHAIN_CONSTRAINED);

            // TODO slash reputation here?
        } else {
            // Loan not defaulted, allow payment to go through
            let amount_paid = if note.current_payment_count + 1 == schedule.number_of_payments {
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
                    .deliver(MessageDelivery.ONCHAIN_CONSTRAINED);
                // Make repayment receipt
                let receipt_status = if (current_status == LATE) | (current_status == CURED) {
                    CURED
                } else {
                    CLOSED
                };
                let new_note = RepaymentReceipt {
                    // owner_id,
                    loan_id,
                    loan_terms: note.loan_terms,
                    total_repaid: schedule.total_owed,
                    loan_status: receipt_status,
                };
                self.storage.repayment_receipts.at(owner).insert(new_note).deliver(
                    MessageDelivery.ONCHAIN_CONSTRAINED,
                );
                self.enqueue_self.update_loan_status(loan_id, 0, true);
                // Claude frontend explanation vs screens:
                // =====
                // TODO(completion): this is the spot to reward a clean payoff. The completion screen
                // shows a reputation bump ("763 +39") that is currently a hard-coded fixture because
                // nothing on-chain moves it. To make it real, enqueue a call into the reputation
                // contract here, e.g. `self.call(Reputation::at(rep_addr).record_repaid_loan(owner_id,
                // note.loan_status))`, crediting an on-time (GOOD_STANDING) vs late (CURED) payoff
                // differently, and store the reputation address as a PublicImmutable set in the
                // constructor (like `vault_contract`). The app would then read the new score instead of
                // the fixture (P3LoanComplete's reputation card). Until then it stays a fixture.
                // =====
                // TODO: bump reputation via reputation contract here
                // Ensure that if receipt_status == CURED, bump less

                // The amount to pay to finalise the loan is subtle, needs to absorb any dust remainder
                Payment {
                    total_amount_paid: schedule.total_owed
                        - schedule.repayment_amount * (note.current_payment_count as u128),
                    // principal_per_repayment = loan_terms.principal / (number_of_payments as u128)
                    // => we have a floored division and may have a remainder of principal % number_of_payments to
                    // pay off alongside interest dust.
                    principal_paid: note.loan_terms.principal
                        - note.current_payment_count as u128 * schedule.principal_per_repayment,
                }
            } else {
                let loan_status = if (current_status == LATE) {
                    CURED
                } else {
                    current_status
                };
                // Make new note that has one less payment left
                let new_note = LoanNote {
                    loan_id: note.loan_id,
                    loan_terms: note.loan_terms,
                    current_payment_count: note.current_payment_count + 1,
                    starting_timestamp: note.starting_timestamp,
                    loan_status: loan_status,
                };
                self.storage.active_loans.at(owner).insert(new_note).deliver(
                    MessageDelivery.ONCHAIN_CONSTRAINED,
                );
                let next_due = compute_current_due(note) + note.loan_terms.payment_freq_in_secs;
                self.enqueue_self.update_loan_status(loan_id, next_due, false);
                Payment {
                    total_amount_paid: schedule.repayment_amount,
                    principal_paid: schedule.principal_per_repayment,
                }
            };

            // Record the repayment in the vault
            let vault_addr = self.storage.vault_contract.read();
            self.call(Vault::at(vault_addr).record_repayment(
                owner,
                amount_paid.total_amount_paid,
                amount_paid.principal_paid,
                nonce,
            ));
        }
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

    /// Read the caller's repayment receipts off-chain, via the PXE's discovered notes (utility, not a tx).
    #[external("utility")]
    unconstrained fn get_repayment_receipts(
        owner: AztecAddress,
    ) -> BoundedVec<RepaymentReceipt, MAX_NOTES_PER_PAGE> {
        self.storage.repayment_receipts.at(owner).view_notes(NoteViewerOptions::new())
    }

    /// Read the caller's credit line off-chain, via the PXE's discovered notes (utility, not a tx).
    #[external("utility")]
    unconstrained fn get_credit_line(owner: AztecAddress) -> CreditLineNote {
        self.storage.credit_lines.at(owner).view_note()
    }

    /// TEMP: for initial default flow. Read the temp leaky public loan status by id.
    /// The app reads LATE / CURED / DEFAULT from here (they live only in the public map, not the
    /// note/receipt) - see fetchLoanStatus in app/src/data/loans.ts.
    #[external("utility")]
    unconstrained fn get_loan_status(loan_id: Field) -> LoanStatusPublic {
        self.storage.loan_status.at(loan_id).read()
    }

    /// TODO(MW): Unsure on visibility. Only PublicContexts have .timestamp() but we need a private method
    /// to check whether a loan is late, which has anchor_header.timestamp(), so injecting here.
    /// Should just move to each fn which requires the check?
    // #[contract_library_method]
    // fn is_late(loan_note: LoanNote, current_ts: u64) -> bool {
    //     let next_due = loan_note.starting_timestamp
    //             + ((loan_note.current_payment_count as u64) + 1) * loan_note.loan_terms.payment_freq_in_secs;
    //     current_ts > next_due
    // }

    /// Derive the current loan status from an injected current timestamp. Pure + deterministic, so
    /// draw_down (validation) and repay (recomputation) always agree.
    /// NOTE: should we further constrain the output of this fn?
    #[contract_library_method]
    fn compute_current_loan_status(loan_note: LoanNote, current_ts: u64) -> u8 {
        let mut status = loan_note.loan_status;
        // If the payment is not overdue, maintain the current status (should be GOOD_STANDING or CURED, unchecked).
        // Otherwise, the loan is LATE (within grace period) or DEFAULT.
        let current_due = compute_current_due(loan_note);
        // TODO(MW): Think about efficiency here (prob not ideal range checking)
        if current_ts > current_due {
            // We either have a LATE or DEFAULT loan:
            if current_ts > current_due + DEFAULT_GRACE_SECS {
                status = DEFAULT;
            } else {
                status = LATE;
            }
        }
        status
    }

    #[contract_library_method]
    fn compute_current_due(loan_note: LoanNote) -> u64 {
        loan_note.starting_timestamp
            + ((loan_note.current_payment_count as u64) + 1)
                * loan_note.loan_terms.payment_freq_in_secs
    }

    /// Derive the repayment schedule from loan terms. Pure + deterministic, so
    /// draw_down (validation) and repay (recomputation) always agree.
    /// NOTE: THIS WHOLE SECTION NEEDS TO BE REVIEWED FOR TRUNCATION/OVER/UNDERFLOWS
    /// IT'S ANNOYING TO ENFORCE DIVISIBILITY, SHOULD IMPROVE THE MATHS
    #[contract_library_method]
    fn compute_schedule(loan_terms: LoanTerms) -> LoanSchedule {
        // Enforce divisibility for now so we don't need to mess with any rounding
        assert(loan_terms.payment_freq_in_secs != 0, "Payment frequency cannot be 0");
        assert(
            loan_terms.loan_duration_in_secs % loan_terms.payment_freq_in_secs == 0,
            "Term not divisible by frequency",
        );
        let number_of_payments: u32 =
            (loan_terms.loan_duration_in_secs / loan_terms.payment_freq_in_secs) as u32;
        assert(number_of_payments > 0, "loan duration shorter than one payment period");
        // loan_duration_in_years = loan_terms.loan_duration_in_secs / SECS_PER_YEAR
        // Interest = principal * apr_in_bps / 10_000 * loan_duration_in_years
        // Because of integer truncation issues we re-formulate into single equation (still an issue for large principals)
        let interest = loan_terms.principal
            * (loan_terms.apr_in_bps as u128)
            * (loan_terms.loan_duration_in_secs as u128)
            / (10_000 * SECS_PER_YEAR);
        let total_owed = loan_terms.principal + interest;
        LoanSchedule {
            number_of_payments,
            total_owed,
            repayment_amount: total_owed / (number_of_payments as u128),
            // Floored. Any remainder absorbed in repay()'s final payment.
            principal_per_repayment: loan_terms.principal / (number_of_payments as u128),
        }
    }
}
