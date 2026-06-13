# Noir contract optimisation audit

Toolchain: nargo / noirc `1.0.0-beta.22` (local v5), bb from the v5 barretenberg build, `aztec compile`
wrapper. Measurements are **relative** — gate-accurate profiling (`aztec-noir-profiler`, v4.3.0) is
incompatible with the v5 artifact format, and `nargo info` emits nothing for `type = "contract"`
packages under v5. So the proxy used throughout is the **gunzipped ACIR bytecode size** of each
function inside its compiled artifact (`target/*-<Contract>.json`), which tracks circuit size closely,
plus the **AVM `public_dispatch` bytecode size** as the proxy for the public bytecode published on
deploy (the live `MAX_TX_DA_GAS` constraint). All numbers below were measured from the artifacts as
checked in. **No contract was modified.**

Measured private-function ACIR sizes (gunzip bytes, the gate-count proxy):

| Contract | Function | ACIR (gunzip) |
|---|---|---|
| Lending | `repay` | **5,367,822** |
| Lending | `draw_down` | **3,797,573** |
| Lending | `open_credit_line` | 1,007,581 |
| CreditAgency | `assert_credit_threshold` (DEAD) | **2,553,738** |
| CreditAgency | `assert_score` | 2,552,627 |
| CreditAgency | `record_attested_score` | 1,039,544 |
| CreditAgency | `record_score` | 939,529 |
| CreditAgency | `prepare_strike` | 388,293 |
| CreditAgency | `register` | 102,592 |
| Reputation | `replace_attestation` | 1,555,169 |
| Reputation | `new_attestation` | 1,163,648 |
| Reputation | `verify_attestation` (only_self) | 320,065 |
| Reputation | `assert_attestation` | 392,215 |
| Token | `transfer_private_to_private` | 1,979,436 |
| Vault | `record_repayment` | 271,256 |
| Vault | `disburse_loan` | 270,580 |

Public-bytecode (`public_dispatch` AVM, base64 bytes) — the deploy DA-gas driver:

| Contract | public_dispatch (b64) |
|---|---|
| Token | **26,900** |
| Vault | 18,280 |
| CreditAgency | 12,088 |
| Lending | 8,388 |
| Reputation | 3,952 |

---

## Summary table (ordered by impact / effort)

| # | Finding | Location | Impact | Risk |
|---|---|---|---|---|
| 1 | `total_owed_amount` 120-loop runs on every `repay` but is only needed on the FINAL payment | lending main.nr:383,419,632–645 | ~1/3 of `repay`'s amortisation cost on every non-final payment | Safe |
| 2 | `compute_schedule` in `draw_down` computes `total_owed` (a 120-loop) then discards it | lending main.nr:334,644 | removes one full 120-iteration u128 loop from every `draw_down` | Safe |
| 3 | `MAX_PAYMENTS = 120` makes 4×120 unconditional u128 mul/div iterations even for a 12-payment loan | lending main.nr:33,538,565,602 | dominates `repay` (5.37M) & `draw_down` (3.80M) | Needs-care (product cap) |
| 4 | `assert_credit_threshold` is DEAD (no caller) and a near-duplicate of `assert_score` | credit_agency main.nr:228–270 | removes a 2.55M-ACIR private circuit (compile/VK/artifact) | Safe |
| 5 | `loan_status` public map + `LoanOpened`/`LoanStatusChanged` events are LEAKY and DA-costly | lending main.nr:109–140,151,177–277 | every draw/repay/late/default writes ~2 public fields + emits a 2–3 field public log | Needs-care / product |
| 6 | `partial_strike_note_commit` (a Field) stored publicly per loan — links a borrower's loans | lending main.nr:110–121 | 1 public Field per loan + privacy leak | Behavioural-change |
| 7 | `compute_schedule` recomputed from scratch on every `repay` | lending main.nr:383 | repeated 120-loops across the life of a loan | Needs-care |
| 8 | unused `Hash` import (compiler warning) | credit_agency strike_note.nr:31 | hygiene only | Safe |
| 9 | `assert_score` / `assert_credit_threshold` sum over `MAX_NOTES_PER_PAGE` unconditionally | credit_agency main.nr:238,253,287,302 | fixed-cost note loops; cap is framework `MAX_NOTES_PER_PAGE` | Needs-care |
| 10 | Token is the heaviest public bytecode (26.9 KB dispatch) — deploy DA pressure | token main.nr | near the publication budget when co-deployed | Needs-care |

---

## DA-gas reduction opportunities (LIVE CONSTRAINT — read this first)

We hit `MAX_TX_DA_GAS` on deploy. DA is driven by (a) **public bytecode published at deploy** and
(b) **per-tx public writes + public logs + note hashes + nullifiers**. Findings:

### Deploy-time public bytecode
- `Token.public_dispatch` is **26.9 KB** (b64) — by far the largest. Token carries a wide public
  surface: `transfer_public_to_public`, `transfer_public_to_commitment`, `mint_to_public`,
  `mint_to_commitment`, `burn_public`, four `*_internal` `only_self` helpers, the `Transfer` event
  emits, plus all the view getters. If the app only deploys/uses a subset (the lending flow uses
  `transfer_public_to_private`, `transfer_public_to_public`, `mint_to_public`, `balance_of_public`,
  `total_supply`), the unused public entrypoints (e.g. `mint_to_commitment`,
  `transfer_public_to_commitment`, the commitment path) still ship in `public_dispatch`. Trimming
  public entrypoints the app never calls is the single biggest deploy-DA lever. **Risk: Needs-care**
  — this is a vendored token; confirm the commitment/mint-commitment paths are truly unused by the app
  before removing.
- `Vault.public_dispatch` (18.3 KB) is already trimmed ("trimmed to the app's surface"); no obvious
  further win without dropping a 4626 view. `convert_to_assets` is the only view kept that the UI
  needs; `total_value_of_defaults` is **written nowhere** (`total_value_of_defaults` storage var is
  declared and read by a view but never incremented — `mark_default` explicitly omits the write-down,
  main.nr:276), so the storage slot + its getter are dead weight today. Removing the getter shaves a
  little dispatch; **Safe**, but it's a placeholder for a planned feature, so this is a product call.

### Per-tx public footprint
- **`loan_status` map write + event, per draw_down and per repay (finding 5).** Each `draw_down`
  enqueues `set_loan_status` (1 public-map write of a `LoanStatusPublic` = u64 + Field + u8 ≈ **2
  packed fields**) **and** emits a `LoanOpened` public log (2 fields). Each `repay` enqueues
  `update_loan_status` (another full `LoanStatusPublic` write) **and** emits `LoanStatusChanged` (3
  fields). For a 12-payment loan that is **~12 public writes + ~13 public logs** over the loan's life,
  all of it explicitly "LEAKY". Options, in increasing aggressiveness:
  - Drop `LoanStatusChanged.next_heartbeat_ts` OR `loan_status` from the event (the reader can derive
    one from the map read), shrinking the log from 3→2 fields. **Safe-ish** (changes the off-chain
    reader contract).
  - Stop emitting `LoanStatusChanged` entirely and have the loan book poll `get_loan_status(loan_id)`
    (the map already holds current standing). Removes one public log per repay/late/default.
    **Needs-care** (loan book must enumerate ids from `LoanOpened` only).
  - The whole public mirror exists because "a nicer private solution needs private shared state"
    (main.nr:150). That's the real fix but it's a **product/architecture decision**, not a quick win.
- **`partial_strike_note_commit` is a full public `Field` stored per loan (finding 6).** It is
  `H(agency_id)`, deterministic per subject, so storing it in `loan_status` publicly **links all of a
  borrower's loans** (the contract's own TODO at main.nr:111–117 flags this). It also costs a public
  field on every loan. It cannot be salted without first dropping `assert_score`'s select on
  `partial_commitment` (integrity would then rest on the accumulator match alone). **Behavioural-change
  / product decision**; flagged here because it is both a DA cost and a privacy leak.

---

## Per-contract findings

### Lending (`lending_pool/lending_contract/src/main.nr`)
Heaviest private functions in the whole codebase: `repay` (5.37M ACIR) and `draw_down` (3.80M). The
amortisation loops dominate both.

**Finding 1 — `total_owed_amount` on every repay (Safe).** `repay` calls `compute_schedule`
(main.nr:383), which always runs `total_owed_amount` (a full `0..MAX_PAYMENTS` u128 loop, main.nr:597).
But `schedule.total_owed` is consumed **only on the final payment** (main.nr:419, inside the
`payment_number == number_of_payments` branch). On every non-final repay it is pure waste.
*Proposal:* compute `total_owed` lazily — only in the final-payment branch — e.g. split
`compute_schedule` so `repay` calls a cheaper variant that returns `{number_of_payments, i, payment}`
and computes `total_owed_amount(...)` only when `payment_number == number_of_payments`. *Savings:* one
of the (up to) three 120-loops removed from every non-final `repay` — roughly a third of `repay`'s
amortisation work on the common path. *Risk:* Safe — the figures are unchanged; the TS mirror
(`loanSchedule.ts`) is unaffected because the math is identical, only deferred. The in-crate tests
(`amortisation_*`) still pass since they call the helpers directly.

**Finding 2 — `draw_down` discards `total_owed` (Safe).** main.nr:334 does
`let _ = compute_schedule(loan_terms)` purely to run the validation `assert`s (divisibility,
`number_of_payments` bounds). But `compute_schedule` also runs `amortised_payment` **and**
`total_owed_amount` — two 120-loops — and throws the result away. Only the asserts and (arguably)
`amortised_payment` rounding matter for "is this loan constructible". *Proposal:* factor the cheap
validation (the three `assert`s + `periodic_rate_scaled`) into a `validate_terms(loan_terms)` helper
that `draw_down` calls, leaving the full schedule (with `total_owed`) to `repay`. *Savings:* removes
`total_owed_amount`'s 120-loop (and possibly `amortised_payment`'s, if validation doesn't need the
payment value) from every `draw_down`. *Risk:* Safe, **provided** validation does not need to prove the
payment is non-zero / non-overflowing; keep `amortised_payment` in the validator if you want that
guarantee. Behaviour and the TS mirror are unchanged.

**Finding 3 — `MAX_PAYMENTS = 120` unconditional loops (Needs-care, product).** `amortised_payment`
(main.nr:538), `payment_split` (main.nr:565) and `total_owed_amount` (main.nr:602) all run
`for j in 0..MAX_PAYMENTS` and gate the body on `j < n`. Noir unrolls comptime-bounded loops, so a
12-payment loan still pays for **120** iterations of u128 mul/div. With three such loops in
`compute_schedule` + one in `payment_split`, `repay` carries up to **4×120 = 480** gated u128
mul/div iterations — the bulk of its 5.37M ACIR. Options:
  - **Lower `MAX_PAYMENTS`.** *Cannot* be done blindly: the UI (`app/src/data/quote.ts:46`,
    `MAX_PAYMENTS = 120`) already allows up to 120 monthly payments (10-year loan) and 120 weekly. A
    daily-cadence loan is capped at 120 days. So 120 is genuinely reachable for monthly/weekly. Cutting
    to e.g. 60 would roughly halve `repay`/`draw_down` gate cost but caps loans at 5y monthly / ~14mo
    weekly — a **product decision**. The TS `MAX_PAYMENTS` must move in lockstep.
  - **Comptime specialisation** by cadence isn't available since terms are runtime data.
  - **Early-exit** is not expressible (Noir has no dynamic loop bound); the `j < n` gate is already the
    canonical pattern.
  *Savings:* linear in the chosen bound (60 ⇒ ~50%). *Risk:* Behavioural — changes the max loan term;
  must update `quote.ts` and re-pin the mirror tests.

**Finding 7 — schedule recomputed every repay (Needs-care).** Because `LoanNote` is at the 8-field
note limit (main.nr:67), the derived schedule is intentionally NOT persisted and is recomputed on every
`repay` (main.nr:383). This is the cost of the note-size constraint, not a bug. If a field could be
freed (see Finding below), caching `payment` + `number_of_payments` in the note would remove
`amortised_payment`'s loop from every repay. *Risk:* Needs-care — touches the note layout and the TS
decoder; only viable if a `LoanNote` field is freed.

**Note layout (`LoanNote`, main.nr:68–77).** At the 8-field limit:
`loan_id`(1) + `LoanTerms`{principal,apr_in_bps,loan_duration,payment_freq}(4) +
`current_payment_count`(1) + `starting_timestamp`(1) + `loan_status`(1) = 8. `apr_in_bps:u32`,
`current_payment_count:u32`, `loan_status:u8` are each well under a field and the packer gives each its
own slot. If the framework's `Packable` for the struct bit-packs sub-field-width integers (it does for
the note macro's leaf packing in some versions), several of these could share a field, freeing room to
cache `payment`/`number_of_payments` (kills Finding 7). Worth checking whether v5 packs
`u32`+`u32`+`u8` into one field automatically; if not, a manual packed representation (e.g. fold
`apr_in_bps`, `current_payment_count`, `loan_status` into one `Field`) frees up to 2 slots. *Risk:*
Needs-care (note layout + TS decoder change).

**`LoanStatusPublic` packing (main.nr:109–121).** `u64 + Field + u8`. The `Field`
(`partial_strike_note_commit`) forces a whole slot; `next_heartbeat_ts:u64` + `loan_status:u8` should
pack into one field. So it's ~2 public fields/loan. Dropping `partial_strike_note_commit` (Finding 6)
would halve the public write to ~1 field.

`ceil_div` (main.nr:486) and `credit_limit_for_score` (main.nr:507) are cheap and fine.

### CreditAgency (`credit_agency/src/main.nr` + `strike_note.nr`)

**Finding 4 — `assert_credit_threshold` is DEAD and duplicates `assert_score` (Safe, high value).**
The only references to `assert_credit_threshold` in the repo are its definition (main.nr:228) and the
auto-generated artifact (`app/src/aztec/artifacts/CreditAgency.ts`). No TS code, no other contract calls
it. It is a near-exact copy of `assert_score` (same two note loops, same accumulator match; the only
difference is `net >= threshold` vs `net == score` and the `assert_linked` ordering). Their ACIR sizes
are nearly identical (2,553,738 vs 2,552,627). *Proposal:* delete it. *Savings:* removes a 2.55M-ACIR
private circuit from the artifact, its VK generation, and compile time; shrinks attack surface. It does
**not** reduce per-tx DA (it's never executed) — the win is build time, artifact size, and surface.
*Risk:* Safe — confirmed no caller. (Regenerate the artifact after removal.)

**Finding 9 — note-summing loops over `MAX_NOTES_PER_PAGE` (Needs-care).** Both `assert_score`
(main.nr:287,302) and `assert_credit_threshold` sum scores and strikes with
`for i in 0..MAX_NOTES_PER_PAGE { if i < notes.len() {...} }`. This is the same comptime-bound pattern
as the lending loops: full `MAX_NOTES_PER_PAGE` iterations regardless of how many notes exist. With two
such loops each (scores + strikes), this is a large share of the 2.55M ACIR. The bound is the framework
`MAX_NOTES_PER_PAGE`, so it's not freely tunable, but if the app guarantees few notes per subject (one
score note per source, few strikes) a smaller explicit cap with an over-cap assert would cut this
materially. *Risk:* Needs-care — must assert the count never exceeds the smaller cap, else a holder
could hide notes.

**Finding 8 — unused `Hash` import (Safe).** `strike_note.nr:31` imports `Hash` in the `traits`
group; the compiler warns `unused import Hash`. Remove `Hash` from the import list. *Risk:* Safe,
hygiene only.

**`note` macro import (main.nr:8) and trait imports (`FromField`, `ToField`, `StateVariable`).** These
do not warn under v5 (used by the `#[note]`/storage macros and the `EmbeddedCurvePoint`/`to_field`
paths). No action.

**`strike` (public, main.nr:211) appears to have no app caller** (the live flow uses
`prepare_strike` + `complete_strike`). It is small public bytecode and a plausibly-intended admin/manual
striker entrypoint, so flagged for confirmation rather than removal. *Risk:* product call.

**Cross-contract calls.** `record_attested_score` makes one `self.call` to
`Reputation::assert_attestation` (main.nr:340) — necessary (it's the attestation gate). `assert_score`
/ `assert_credit_threshold` each do one `enqueue_self_static.assert_commitment_match` — necessary
(binds the recomputed commitment to the public accumulator). No avoidable cross-contract hops here.

### Reputation (`reputation/src/main.nr` + `reputation_note.nr`)

`new_attestation` (1.16M) and `replace_attestation` (1.56M) are dominated by `verify_attestation`
(0.32M as an `only_self` split-out) which contains the **recursive UltraHonk `verify_honk_proof`**
(main.nr:234). Per the brief, this is essentially fixed by the proof system — not an app-level lever.
`replace_attestation` is heavier than `new_attestation` because it adds a `pop_notes` (read + nullify)
on top of the same verify. The depth-8 `merkle_root_from_path` loop (main.nr:199) is 8 poseidon2
hashes — negligible next to the recursive verify. No quick win; the design notes (PublicImmutable
tier_root to avoid tx-expiration) are sound.

`ReputationNote` is 2 fields (`Field` + `u16`) — minimal, no waste.

`assert_linked` (main.nr:251) is a no-op stub today; when implemented it will add cost, but that's
correctness work, not optimisation.

### Token (`lending_pool/token_contract/src/main.nr`)
Standard vendored token. Largest public bytecode (Finding 10). Private `transfer_*` functions are large
(1.4–2.0M) but that's the recursive `recurse_subtract_balance_internal` note-spending path (1.80M),
which is inherent to multi-note balances. The `INITIAL_TRANSFER_CALL_MAX_NOTES = 2` /
`RECURSIVE_…= 8` split is already a gas optimisation. No app-specific win beyond trimming unused public
entrypoints (Finding 10). *Risk:* Needs-care (vendored).

### Vault (`lending_pool/vault_contract/src/main.nr`)
Already trimmed. `disburse_loan`/`record_repayment` (~0.27M each) are thin private wrappers over one
`self.call` to the token plus one `enqueue_self`. No loops, no over-reads. The only dead weight is
`total_value_of_defaults` (storage + view + getter) which is never written (the default write-down is
explicitly omitted, main.nr:276). Removing the getter shaves a little `public_dispatch`; **Safe** but
it's a feature placeholder, so it's a product call. The two `_convert_*` helpers carry overflow TODOs
(main.nr:282,307) — a correctness note, not an optimisation.

---

## Top quick wins (Safe, high impact-per-effort)

1. **Finding 4 — delete `assert_credit_threshold`** (credit_agency). Dead + duplicate; removes a
   2.55M-ACIR circuit, its VK, and compile time. Zero behavioural impact (no caller). Regenerate the
   artifact.
2. **Finding 1 — defer `total_owed` in `repay`.** Compute `total_owed_amount` only on the final
   payment; removes a 120-iteration u128 loop from every non-final `repay`. Behaviour identical, mirror
   unaffected.
3. **Finding 2 — split `compute_schedule` so `draw_down` only validates.** Removes
   `total_owed_amount`'s 120-loop from every `draw_down`. Behaviour identical.
4. **Finding 8 — drop the unused `Hash` import** in `strike_note.nr` (clears the one compiler warning).
5. **Finding 5 (light version) — shrink the `LoanStatusChanged` log** from 3→2 fields, or stop emitting
   it and poll `get_loan_status`. Direct per-repay DA reduction; only the off-chain loan book changes.

## Deferred / needs product decision

- **Finding 3 — lower `MAX_PAYMENTS`.** The biggest single gate-count lever (linear), but it caps loan
  terms and must move in lockstep with `app/src/data/quote.ts`. Product call.
- **Finding 6 — `partial_strike_note_commit` public storage.** A DA cost AND a cross-loan privacy leak;
  removing/salting requires dropping `assert_score`'s `partial_commitment` select first. Architecture
  decision (the contract's own TODO).
- **Finding 5 (full version) — replace the public `loan_status` mirror with private shared state.** The
  proper fix for the "LEAKY" public footprint; needs a private-shared-state design.
- **Finding 7 / note layout — cache `payment` in `LoanNote`** to stop recomputing the schedule each
  repay. Requires freeing a note field (bit-pack `apr_in_bps`+`current_payment_count`+`loan_status`)
  and a TS-decoder change.
- **Finding 9 — smaller note-sum cap** in `assert_score`. Needs an over-cap assert to stay sound.
- **Finding 10 — trim Token's unused public entrypoints** (commitment/mint-commitment) to cut deploy
  DA. Vendored contract; confirm the app never uses those paths.
- **Vault `total_value_of_defaults`** dead storage/getter — remove once the default write-down decision
  is made.
