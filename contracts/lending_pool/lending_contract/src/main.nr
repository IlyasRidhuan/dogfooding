use aztec::macros::aztec;

#[aztec]
pub contract Lending {
    use vault_contract::Vault;

    use aztec::macros::{
        functions::{external, initializer, internal},
        notes::note,
        storage::storage,
    };
    use aztec::messages::message_delivery::MessageDelivery;
    use aztec::note::{note_getter_options::NoteGetterOptions, note_interface::NoteProperties};
    use aztec::protocol::{
        address::AztecAddress,
        hash::poseidon2_hash,
        traits::{Deserialize, Packable, Serialize},
    };
    use aztec::state_vars::{Owned, PrivateMutable, PrivateSet, PublicImmutable};
    use aztec::utils::comparison::Comparator;

    global SECS_PER_YEAR: u128 = 31_536_000; // 365 days

    #[derive(Eq, Packable, Serialize, Deserialize)]
    pub struct LoanTerms {
        principal: u128,
        apr_in_bps: u32,
        loan_duration_in_secs: u64,
        payment_freq_in_secs: u64,
    }

    // Don't add anymore fields here as we are at the limit of 8 for a note
    #[derive(Eq, Packable)]
    #[note]
    pub struct LoanNote {
        loan_id: Field,
        loan_terms: LoanTerms,
        current_payment_count: u32,
        starting_timestamp: u64,
        /// GOOD_STANDING / LATE
        loan_status: u8,
    }

    /// Derived repayment figures.
    struct LoanSchedule {
        number_of_payments: u32,
        total_owed: u128,
        repayment_amount: u128,
        principal_per_repayment: u128,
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

    #[derive(Eq, Packable)]
    #[note]
    pub struct RepaymentReceipt {
        owner_id: Field,
        loan_terms: LoanTerms,
        total_repaid: u128,
        /// GOOD_STANDING / LATE
        loan_status: u8,
    }

    #[storage]
    struct Storage<Context> {
        active_loans: Owned<PrivateSet<LoanNote, Context>, Context>,
        credit_lines: Owned<PrivateMutable<CreditLineNote, Context>, Context>,
        repayment_receipts: Owned<PrivateSet<RepaymentReceipt, Context>, Context>,

        // Public
        //minimum_reputation: PublicMutable<u64, Context>,

        // Public Immutables
        vault_contract: PublicImmutable<AztecAddress, Context>,
    }

    #[external("public")]
    #[initializer]
    fn constructor(vault: AztecAddress) {
        assert(!vault.is_zero(), "vault cannot be zero");
        self.storage.vault_contract.initialize(vault);
    }

    #[external("private")]
    fn open_credit_line(owner_id: Field) {
        // TODO: Authenticate owner_id
        let owner = self.msg_sender();
        // TODO: Credit line limit should be derived from reputation
        let limit = 1000000000;
        let initial_note = CreditLineNote { owner_id, limit, drawn: 0, loan_count: 0, status: 1 };
        self.storage.credit_lines.at(owner).initialize(initial_note).deliver(
            MessageDelivery.ONCHAIN_CONSTRAINED,
        );
    }

    #[external("private")]
    fn draw_down(owner_id: Field, loan_terms: LoanTerms) {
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
            .deliver(MessageDelivery.ONCHAIN_CONSTRAINED);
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
            .deliver(MessageDelivery.ONCHAIN_CONSTRAINED);
        // Call the token contract to send from the public pool balance to the private user account
        let vault_addr = self.storage.vault_contract.read();
        self.call(Vault::at(vault_addr).disburse_loan(owner, loan_terms.principal));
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
            let new_note = RepaymentReceipt {
                owner_id,
                loan_terms: note.loan_terms,
                total_repaid: schedule.total_owed,
                loan_status: note.loan_status,
            };
            self.storage.repayment_receipts.at(owner).insert(new_note).deliver(
                MessageDelivery.ONCHAIN_CONSTRAINED,
            );
            // The amount to pay to finalise the loan is subtle, needs to absorb any dust remainder
            schedule.total_owed - schedule.repayment_amount * (note.current_payment_count as u128)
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
                MessageDelivery.ONCHAIN_CONSTRAINED,
            );
            schedule.repayment_amount
        };

        // Record the repayment in the vault
        let vault_addr = self.storage.vault_contract.read();
        self.call(Vault::at(vault_addr).record_repayment(
            owner,
            amount_paid,
            schedule.principal_per_repayment,
            nonce,
        ));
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
        assert(
            loan_terms.principal % (number_of_payments as u128) == 0,
            "principal not divisible by payments",
        );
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
            principal_per_repayment: loan_terms.principal / (number_of_payments as u128),
        }
    }

}
