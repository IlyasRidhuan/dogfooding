use aztec::macros::aztec;

#[aztec]
pub contract Vault {
    use aztec::{
        authwit::auth::assert_current_call_valid_authwit_public,
        macros::{functions::{external, initializer, internal, only_self, view}, storage::storage},
        oracle::get_contract_instance::get_contract_instance_deployer_avm,
        protocol::address::AztecAddress,
        state_vars::{PublicImmutable, PublicMutable},
    };
    use token_contract::Token;

    // Rounding direction that the vault uses to calculate shares and assets
    global ROUND_DOWN: bool = false;
    global ROUND_UP: bool = true;

    /// @param asset The underlying asset token address
    /// @param shares The shares token address (minter must be this vault)
    /// @param vault_offset The offset used to prevent inflation attacks
    #[storage]
    struct Storage<Context> {
        asset: PublicImmutable<AztecAddress, Context>,
        shares: PublicImmutable<AztecAddress, Context>,
        vault_offset: PublicImmutable<u128, Context>,

        // Lending Contract
        lending_contract: PublicImmutable<AztecAddress, Context>,
        total_value_of_loans: PublicMutable<u128, Context>,
        total_value_of_defaults: PublicMutable<u128, Context>,
    }

    // Set the lending contract
    #[external("public")]
    fn set_lending_contract(lending: AztecAddress) {
        let deployer = get_contract_instance_deployer_avm(self.address).unwrap();
        assert(self.msg_sender().eq(deployer), "caller is not deployer");
        self.storage.lending_contract.initialize(lending);
    }

    #[external("public")]
    #[only_self]
    fn increase_total_value_of_loans(amount: u128) {
        self.storage.total_value_of_loans.write(self.storage.total_value_of_loans.read() + amount);
    }

    #[external("public")]
    #[only_self]
    fn decrease_total_value_of_loans(amount: u128) {
        self.storage.total_value_of_loans.write(self.storage.total_value_of_loans.read() - amount);
    }

    // Disburse loan
    #[external("private")]
    fn disburse_loan(to: AztecAddress, amount: u128) {
        // Access control - only lending contract
        assert(
            self.msg_sender().eq(self.storage.lending_contract.read()),
            "Only lending contract can call this",
        );

        // Transfer public balance held by vault to private borrower balance
        let asset_token = self.storage.asset.read();
        self.call(Token::at(asset_token).transfer_public_to_private(self.address, to, amount, 0));

        // Update total value of loans
        self.enqueue_self.increase_total_value_of_loans(amount);
    }

    // Repayments Handler
    #[external("private")]
    fn record_repayment(
        from: AztecAddress,
        amount_paid: u128,
        principal_amount: u128,
        nonce: Field,
    ) {
        // Access control - only lending contract
        assert(
            self.msg_sender().eq(self.storage.lending_contract.read()),
            "Only lending contract can call this",
        );
        // Transfer public balance held by vault to private borrower balance
        let asset_token = self.storage.asset.read();
        self.call(Token::at(asset_token).transfer_private_to_public(
            from,
            self.address,
            amount_paid,
            nonce,
        ));

        // Update total value of loans, we use the principal amount here
        self.enqueue_self.decrease_total_value_of_loans(principal_amount);
    }

    /// ======================================================
    /// AIP-4626 Vault Standard (trimmed to the app's surface)
    /// ======================================================
    /// @notice Initializes the vault with asset and offset
    /// @dev The deployer must call set_shares_token() after deploying the shares token with this
    ///      vault as minter. The vault must NOT use universal deploy (deployer must be non-zero)
    ///      so the deployer address can authorize set_shares_token calls.
    ///      The vault address can be precomputed before shares exists since shares is not a constructor arg.
    /// @param asset The underlying asset token address
    /// @param vault_offset The offset used to prevent inflation attacks (typically 1)
    #[external("public")]
    #[initializer]
    fn constructor(asset: AztecAddress, vault_offset: u128) {
        assert(!asset.is_zero(), "asset must not be zero");
        assert(vault_offset > 0, "vault_offset must be greater than 0");
        let deployer = get_contract_instance_deployer_avm(self.address).unwrap();
        assert(!deployer.is_zero(), "universal deploy not supported");
        self.storage.asset.initialize(asset);
        self.storage.vault_offset.initialize(vault_offset);
    }

    /// @notice Sets the shares token address (one-time, deployer-only, immutable after set)
    /// @dev Must be called after deploying the shares token with this vault as minter.
    ///      Only the contract deployer (from the contract instance) can call this.
    ///      PublicImmutable.initialize() ensures this can only ever be set once -- any subsequent
    ///      call will revert. All vault operations read shares via PublicImmutable.read() which
    ///      reverts if shares has not been initialized, so the vault is inoperable until this is called.
    /// @param shares The shares token address (minter must be this vault)
    #[external("public")]
    fn set_shares_token(shares: AztecAddress) {
        let deployer = get_contract_instance_deployer_avm(self.address).unwrap();
        assert(self.msg_sender().eq(deployer), "caller is not deployer");
        self.storage.shares.initialize(shares);
    }

    /** ==========================================================
     * ========================= DEPOSIT =========================
     * ======================================================== */

    // ## Note on ARC-403 assets
    // ARC-403 defines a single authorization hook (`authorize_private` / `authorize_public`) that fires
    // on the source side BEFORE a transfer - there is no recipient-side hook.
    // Users can therefore use the hook to reenter the vault when the asset token calls `authorize` before
    // moving balances in deposit, withdraw, issue, and redeem functions.
    //
    // To keep the contract safe, reentrancy should not happen at half-updated states:
    //  - Assets should be transferred into the vault BEFORE minting shares. Reentrancy would only happen before any
    //    balance is updated.
    //  - Assets should be transferred out of the vault AFTER burning shares. Reentrancy would only happen after all
    //    balances are updated.

    /// @notice Deposits the underlying asset from a public balance and receives shares to a public balance
    /// @param from The address of the sender
    /// @param to The address of the recipient
    /// @param assets The amount of assets to deposit
    /// @param nonce The nonce used for authwitness
    #[external("public")]
    fn deposit_public_to_public(from: AztecAddress, to: AztecAddress, assets: u128, nonce: Field) {
        let asset_token = self.storage.asset.read();
        let shares_token = self.storage.shares.read();
        self.internal._validate_from_public(from);

        // Calculate shares to mint
        let total_assets = self.internal._total_assets();
        let total_supply = self.internal._total_supply_of_shares();
        let vault_offset = self.storage.vault_offset.read();
        let shares =
            _convert_to_shares(assets, total_assets, total_supply, vault_offset, ROUND_DOWN);
        assert(shares > 0, "Zero shares, insufficient assets");

        // Order matters: transfer before minting to neutralize ARC-403 reentrancy.
        // Take the assets from the sender
        self.call(Token::at(asset_token).transfer_public_to_public(
            from,
            self.address,
            assets,
            nonce,
        ));

        // Mint shares to the recipient
        self.call(Token::at(shares_token).mint_to_public(to, shares));
    }

    /** ==========================================================
     * ========================= REDEEM ==========================
     * ======================================================== */

    /// @notice Redeems an amount of the shares from a public balance to a public balance
    /// @param from The address of the sender
    /// @param to The address of the recipient
    /// @param shares The amount of shares to redeem
    /// @param nonce The nonce used for authwitness
    #[external("public")]
    fn redeem_public_to_public(from: AztecAddress, to: AztecAddress, shares: u128, nonce: Field) {
        let asset_token = self.storage.asset.read();
        let shares_token = self.storage.shares.read();
        self.internal._validate_from_public(from);

        // Calculate assets to redeem
        let total_assets = self.internal._total_assets();
        let total_supply = self.internal._total_supply_of_shares();
        let vault_offset = self.storage.vault_offset.read();
        let assets =
            _convert_to_assets(shares, total_assets, total_supply, vault_offset, ROUND_DOWN);

        // Order matters: burn before transferring to neutralize ARC-403 reentrancy.
        // Burn the sender's shares on the shares token
        self.call(Token::at(shares_token).burn_public(from, shares, nonce));

        // Transfer the assets to the recipient
        self.call(Token::at(asset_token).transfer_public_to_public(self.address, to, assets, 0));
    }

    /** ==========================================================
     * ========================= VIEWS ===========================
     * ======================================================== */

    /// @notice Returns the total amount of underlying assets held by the vault
    /// @return The total amount of assets held by the vault
    #[external("public")]
    #[view]
    fn total_assets() -> u128 {
        self.internal._total_assets()
    }

    /// @notice Outstanding principal currently lent out (drawn loans not yet repaid).
    /// @return The total value of active loans. Pool utilisation = this / total_assets.
    #[external("public")]
    #[view]
    fn total_value_of_loans() -> u128 {
        self.storage.total_value_of_loans.read()
    }

    /// @notice Principal written off to defaults.
    /// @return The total value of defaulted loans.
    #[external("public")]
    #[view]
    fn total_value_of_defaults() -> u128 {
        self.storage.total_value_of_defaults.read()
    }

    /// @notice Converts an amount of shares to assets using the current exchange rate
    /// @param shares The amount of shares to convert
    /// @return The equivalent amount of assets
    #[external("public")]
    #[view]
    fn convert_to_assets(shares: u128) -> u128 {
        _convert_to_assets(
            shares,
            self.internal._total_assets(),
            self.internal._total_supply_of_shares(),
            self.storage.vault_offset.read(),
            ROUND_DOWN,
        )
    }

    /** ==========================================================
     * ================== VAULT LIBRARIES ========================
     * ======================================================== */

    /// @notice Returns the total amount of underlying assets held by the vault
    /// @return The total amount of assets held by the vault
    /// BEEP BEEP MODIFIED FOR LENDING
    // total_assets = vault_balance + total_value_of_loans (think of what to do with default)
    #[internal("public")]
    fn _total_assets() -> u128 {
        let asset_token = self.storage.asset.read();
        self.view(Token::at(asset_token).balance_of_public(self.address))
            + self.storage.total_value_of_loans.read()
    }

    /// @notice Returns the total supply of shares
    /// @return The total supply of shares
    #[internal("public")]
    fn _total_supply_of_shares() -> u128 {
        let shares_token = self.storage.shares.read();
        self.view(Token::at(shares_token).total_supply())
    }

    /// @notice Converts an amount of assets to shares using the given exchange rate parameters
    /// @param assets The amount of assets to convert
    /// @param total_assets The total amount of assets in the vault
    /// @param total_supply The total supply of shares
    /// @param vault_offset The vault offset
    /// @param rounding The rounding direction (ROUND_UP or ROUND_DOWN)
    /// @return The equivalent amount of shares
    // TODO: The multiplication `assets * (total_supply + vault_offset)` can overflow u128 for large values.
    #[contract_library_method]
    fn _convert_to_shares(
        assets: u128,
        total_assets: u128,
        total_supply: u128,
        vault_offset: u128,
        rounding: bool,
    ) -> u128 {
        let mul_term = assets * (total_supply + vault_offset);
        let denominator = total_assets + 1;
        let mut shares = mul_term / denominator;
        if (rounding == ROUND_UP) & (mul_term % denominator > 0) {
            shares = shares + 1;
        }
        shares
    }

    /// @notice Converts an amount of shares to assets using the given exchange rate parameters
    /// @param shares The amount of shares to convert
    /// @param total_assets The total amount of assets in the vault
    /// @param total_supply The total supply of shares
    /// @param vault_offset The vault offset
    /// @param rounding The rounding direction (ROUND_UP or ROUND_DOWN)
    /// @return The equivalent amount of assets
    // TODO: The multiplication `shares * (total_assets + 1)` can overflow u128 for large values.
    #[contract_library_method]
    fn _convert_to_assets(
        shares: u128,
        total_assets: u128,
        total_supply: u128,
        vault_offset: u128,
        rounding: bool,
    ) -> u128 {
        let mul_term = shares * (total_assets + 1);
        let denominator = total_supply + vault_offset;
        let mut assets = mul_term / denominator;
        if (rounding == ROUND_UP) & (mul_term % denominator > 0) {
            assets = assets + 1;
        }
        assets
    }

    /** ==========================================================
     * ================= AUTH LIBRARIES =========================
     * ======================================================== */

    /// @notice Validates that the caller possesses authwit from the `from` address or the caller is the `from` address
    #[internal("public")]
    fn _validate_from_public(from: AztecAddress) {
        if (!from.eq(self.msg_sender())) {
            assert_current_call_valid_authwit_public(self.context, from);
        }
    }
}
