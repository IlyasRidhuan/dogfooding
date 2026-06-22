import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { T, F } from '@/tokens';
import { fpcProfile, fpcSend } from '@/aztec/fpc/feePayment';
import {
  Chrome,
  Diamond,
  GhostBtn,
  KV,
  PrimaryBtn,
  ProvingModal,
  SectionOpener,
  Skeleton,
  Stat,
  StatusBadge,
} from '@/components';
import { LENDER_POSITION, POOL, WALLET } from '@/data/fixtures';
import { fmtAddr } from '@/data/loans';
import { usdToBaseUnits, baseUnitsToUsd, fmtUsd } from '@/data/money';
import { isFirstLoad } from '@/data/resourceCache';
import { usePoolSummary, refreshPoolSummary } from '@/data/usePoolSummary';
import { useAztec } from '@/aztec/AztecProvider';
import { useProvingFlow } from '@/aztec/useProvingFlow';
import { Fr } from '@aztec/aztec.js/fields';
import { SetPublicAuthwitContractInteraction } from '@aztec/aztec.js/authorization';

interface Preset {
  label: string;
  amount: number;
}

// Fixed deposit presets. 'Max' is appended in-component from the lender's live balance.
const PRESETS: Preset[] = [
  { label: '$10,000',  amount: 10_000 },
  { label: '$25,000',  amount: 25_000 },
  { label: '$50,000',  amount: 50_000 },
  { label: '$100,000', amount: 100_000 },
];

const fmtSharesInt = (n: number) => Math.round(n).toLocaleString('en-US');

export function DepositScreen() {
  const nav = useNavigate();
  const env = useAztec();
  const { accounts, wallet, token, shares, vault } = env;
  const { state: proving, run: runProving, close: closeProving } = useProvingFlow();
  const [selectedIdx, setSelectedIdx] = useState<number | null>(2); // $50,000 default

  // Pool/position reads via the shared last-good cache (resourceCache + usePoolSummary): warm when
  // arriving from the pool overview (no fixture flash), polled while open, and re-readable after a
  // deposit via refreshPoolSummary(). `loading` (first load only) gates the headline figures with
  // skeletons; a field is null only when its read failed -> the `?? fixture` fallbacks read as demo.
  const poolState = usePoolSummary();
  const data = poolState.data;
  const loading = isFirstLoad(poolState);
  const lenderBal = data?.lenderBal ?? null;
  const sharePrice = data?.sharePrice ?? null;
  const sharesOwned = data?.sharesOwned ?? null;
  const poolAssets = data?.poolAssets ?? null;
  const poolLoans = data?.poolLoans ?? null;
  const shareSupply = data?.shareSupply ?? null;
  const readFailed = data?.readFailed ?? false;

  const available = lenderBal ?? WALLET.lenderBalance;
  const livePrice = sharePrice ?? POOL.sharePrice;
  const liveShares = sharesOwned ?? LENDER_POSITION.sharesOwned;
  const poolSize = poolAssets ?? POOL.size;
  const utilisation = poolAssets && poolAssets > 0 ? ((poolLoans ?? 0) / poolAssets) * 100 : POOL.utilisation;

  // Shares actually MINTED by the last deposit (post-tx balance delta). Once set, the "shares
  // purchased" display freezes on it — the pre-purchase quote drifts with the polled live price,
  // but what was bought is a fact and must not move.
  const [purchasedActual, setPurchasedActual] = useState<number | null>(null);

  // 'Max' tracks the live balance; the fixed presets are constant.
  const presets = useMemo(() => [...PRESETS, { label: 'Max', amount: available }], [available]);
  const amount = selectedIdx === null ? 0 : presets[selectedIdx]!.amount;
  // The vault mints an INTEGER share count rounded down (_convert_to_shares ROUND_DOWN) — quote
  // the same way, never a fractional share.
  const sharesPurchased = livePrice > 0 ? Math.floor(amount / livePrice) : 0;
  // After a deposit, liveShares (refreshed) already includes the purchase — don't add it again.
  const totalShares = purchasedActual !== null ? liveShares : liveShares + sharesPurchased;
  const positionValue = totalShares * livePrice;
  // Pool ownership after this deposit = your shares / (total supply + minted shares).
  const newSupply =
    purchasedActual !== null ? (shareSupply ?? liveShares) : (shareSupply ?? liveShares) + sharesPurchased;
  const newOwnershipPct = newSupply > 0 ? (totalShares / newSupply) * 100 : 0;
  const projectedYield = (amount * POOL.netApy) / 100; // APY has no on-chain source yet (kept demo)

  const togglePreset = (i: number) => {
    setPurchasedActual(null); // new selection -> back to a live quote
    setSelectedIdx((prev) => (prev === i ? null : i));
  };

  const depositIntoPool = async () => {
    if (amount <= 0) return;
    const lender = accounts.lender.address;
    const sharesBefore = sharesOwned ?? 0; // display shares (raw ÷10^4), like the post-tx delta below
    // 4-decimal base units: $amount × 10^4. The vault's share math is assets*(total_supply+offset);
    // 10^4 stays far below the u128 overflow bound (unlike 10^18, which overflowed on the 2nd
    // deposit). Same nonce in the authwit and the deposit.
    const assets = usdToBaseUnits(amount);
    const nonce = Fr.random();

    // The token's transfer_public_to_public is #[authorize_once], so the vault
    // (the caller) needs a public authwit from the lender for this exact call.
    // Set it first, then deposit (public balance -> vault, shares to lender).
    const pull = token.methods.transfer_public_to_public(lender, vault.address, assets, nonce);
    const setAuthwit = await SetPublicAuthwitContractInteraction.create(
      wallet,
      lender,
      { caller: vault.address, action: pull },
      true,
    );
    const deposit = vault.methods.deposit_public_to_public(lender, lender, assets, nonce);

    // 'full' computes per-circuit gate counts too (not just the step list), so
    // the proving-time apportionment differs per circuit instead of being equal.
    const profileOpts = { profileMode: 'full', skipProofGeneration: true } as const;

    // The public app-level call runs in the AVM; its L2/DA gas is on the raw
    // simulation result's `gasUsed.publicGas` (the interaction-level
    // `simulate({ includeMetadata })` only re-exposes a padded TOTAL gas limit,
    // not the public-only split). So we simulate the tx directly off the wallet
    // and read `gasUsed.publicGas` — the genuine AVM L2/DA gas for the op.
    const publicGasOf = async (interaction: { request: () => Promise<unknown> }) => {
      const payload = await interaction.request();
      // `from` is a simulate option (the sender), not a request option.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const sim: any = await wallet.simulateTx(payload as any, { from: lender });
      const pub = sim?.gasUsed?.publicGas;
      return { gasUsed: { publicGas: { l2Gas: pub?.l2Gas, daGas: pub?.daGas } } };
    };

    try {
      await runProving(`Depositing ${fmtUsd(amount)}`, [
        {
          label: 'Authorize vault',
          visibility: 'public', // sets a public authwit
          profile: () => setAuthwit.profile(profileOpts),
          // L2/DA gas for the AVM portion comes from the simulation's gasUsed.publicGas.
          estimateGas: () => publicGasOf(setAuthwit),
          send: () => setAuthwit.send(),
        },
        {
          label: 'Deposit to pool',
          visibility: 'public', // deposit_public_to_public runs in the AVM
          profile: () => fpcProfile(deposit, lender, profileOpts),
          estimateGas: () => publicGasOf(deposit),
          send: () => fpcSend(deposit, lender),
        },
      ]);
      // The tx is mined by the time runProving resolves (the flow awaits the receipt), so this
      // re-read picks up the post-deposit price/supply/balances immediately (shared cache, so the
      // pool overview reflects it too on return).
      await refreshPoolSummary(env);
      // What was ACTUALLY minted (the contract rounds down at execution-time price): freeze the
      // displayed "shares purchased" on the balance delta so the polled price can't drift it.
      const after = await shares.methods.balance_of_public(lender).simulate({ from: lender });
      const afterShares = Number((after as { result?: unknown }).result ?? after);
      // afterShares is a RAW share count; ÷10^4 to display shares to match sharesBefore.
      setPurchasedActual(Math.max(0, baseUnitsToUsd(afterShares) - sharesBefore));
    } catch {
      // Failure is surfaced in the modal; stay on the page.
    }
  };

  // Navigate to the pool only after the user dismisses a successful proof.
  const onProvingClose = () => {
    const done = proving.phase === 'done';
    closeProving();
    if (done) nav('/pool');
  };

  return (
    <Chrome
      tab="UNRUGD — deposit funds"
      url="unrugd.xyz/pool/deposit"
      navActive="deposits"
      persona="lender"
    >
      <ProvingModal {...proving} onClose={onProvingClose} />
      <div
        style={{
          padding: '22px 48px 18px',
          display: 'flex',
          flexDirection: 'column',
          gap: 18,
          position: 'relative',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end' }}>
          <div>
            <div
              style={{
                fontFamily: F.mono,
                fontSize: 10,
                color: T.stone,
                letterSpacing: '0.14em',
                textTransform: 'uppercase',
              }}
            >
              Pool / USDC / Deposit
            </div>
            <h1
              style={{
                fontFamily: F.serif,
                fontWeight: 300,
                color: T.text,
                fontSize: 52,
                lineHeight: 0.95,
                letterSpacing: '-0.035em',
                margin: '6px 0 0',
              }}
            >
              Buy pool shares.
            </h1>
          </div>
          <div
            style={{
              textAlign: 'right',
              fontFamily: F.text,
              fontSize: 12,
              color: T.stone,
              lineHeight: 1.45,
            }}
          >
            <span
              style={{
                fontFamily: F.mono,
                fontSize: 10,
                color: T.stone,
                letterSpacing: '0.10em',
                textTransform: 'uppercase',
              }}
            >
              from wallet
            </span>
            <br />
            <span style={{ fontFamily: F.mono, fontSize: 12, color: T.text, letterSpacing: '0.02em' }}>
              {fmtAddr(accounts.lender.address.toString())}
            </span>
            <br />
            <span style={{ color: T.text }}>
              {loading ? <Skeleton width={140} height={12} /> : `$${available.toLocaleString()} USDC available`}
            </span>
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <SectionOpener label="USDC pool · single rate">
            <StatusBadge status="on-track" />
          </SectionOpener>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '1.5fr 1fr 1fr 1fr',
              gap: 22,
              alignItems: 'center',
            }}
          >
            <div>
              <div
                style={{
                  fontFamily: F.mono,
                  fontSize: 10,
                  color: T.stone,
                  letterSpacing: '0.10em',
                  textTransform: 'uppercase',
                }}
              >
                pool size
              </div>
              <div
                style={{
                  fontFamily: F.serif,
                  fontWeight: 300,
                  fontSize: 38,
                  letterSpacing: '-0.035em',
                  lineHeight: 0.95,
                  marginTop: 2,
                  color: T.text,
                }}
              >
                {loading ? <Skeleton width={130} height={34} /> : fmtUsd(poolSize)}
              </div>
            </div>
            <Stat
              label="share price"
              value={loading ? <Skeleton width={90} height={20} /> : `$${livePrice.toFixed(6)}`}
              sub={readFailed ? 'live read failed — demo data' : 'NAV, live'}
            />
            <Stat label="net APY" value={`${POOL.netApy}%`} sub="trailing 30d" />
            <Stat
              label="utilisation"
              value={loading ? <Skeleton width={50} height={20} /> : `${Math.round(utilisation)}%`}
              sub={loading ? '' : `${fmtUsd(poolLoans ?? 0)} lent`}
            />
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1.5fr 1fr', gap: 22 }}>
          <div
            style={{
              border: `1px solid ${T.text}`,
              padding: '20px 24px 18px',
              background: T.cardBg,
              display: 'flex',
              flexDirection: 'column',
            }}
          >
            <SectionOpener label="Amount to deposit" />
            <div style={{ marginTop: 12 }}>
              <div
                style={{
                  fontFamily: F.mono,
                  fontSize: 10,
                  color: T.stone,
                  letterSpacing: '0.10em',
                  textTransform: 'uppercase',
                }}
              >
                you're depositing
              </div>
              <div
                style={{
                  fontFamily: F.serif,
                  fontSize: 96,
                  fontWeight: 300,
                  letterSpacing: '-0.05em',
                  lineHeight: 0.85,
                  marginTop: 2,
                  color: amount === 0 ? T.stoneSoft : T.text,
                }}
              >
                {fmtUsd(amount)}
              </div>
              <div
                style={{
                  fontFamily: F.mono,
                  fontSize: 11,
                  color: T.stone,
                  letterSpacing: '0.06em',
                  marginTop: 6,
                }}
              >
                USDC · at ${livePrice.toFixed(6)} / share
              </div>
            </div>

            <div style={{ marginTop: 14, display: 'flex', gap: 8 }}>
              {presets.map((p, i) => {
                const active = i === selectedIdx;
                return (
                  <button
                    key={p.label}
                    type="button"
                    onClick={() => togglePreset(i)}
                    aria-pressed={active}
                    style={{
                      padding: '7px 13px',
                      fontFamily: F.sans,
                      fontSize: 12,
                      fontWeight: 500,
                      border: `1px solid ${active ? T.text : T.rule}`,
                      background: active ? T.statusBg : 'transparent',
                      color: active ? T.statusFg : T.stone,
                      cursor: 'pointer',
                    }}
                  >
                    {p.label}
                  </button>
                );
              })}
            </div>

            <div style={{ height: 1, background: T.rule, margin: '16px 0' }} />

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: '150px 1fr',
                rowGap: 7,
                columnGap: 24,
                fontSize: 13,
                fontFamily: F.text,
              }}
            >
              <span style={{ color: T.stone }}>Share price (NAV)</span>
              <span style={{ fontFamily: F.mono, fontSize: 13, color: T.text }}>
                ${livePrice.toFixed(6)}
              </span>
              <span style={{ color: T.stone }}>Shares purchased</span>
              <span style={{ fontFamily: F.mono, fontSize: 13, color: T.text }}>
                {fmtSharesInt(purchasedActual ?? sharesPurchased)}
                {purchasedActual !== null ? ' · minted' : ''}
              </span>
              <span style={{ color: T.stone }}>
                Network fee
                <sup style={{ fontFamily: F.mono, fontSize: 9, color: T.accent2, marginLeft: 2 }}>1</sup>
              </span>
              <span style={{ fontFamily: F.mono, fontSize: 13, color: T.text }}>$0.00</span>
              <span style={{ color: T.stone }}>Settles</span>
              <span style={{ color: T.text }}>within 30 seconds, privately</span>
            </div>

            <div style={{ marginTop: 18, display: 'flex', gap: 8 }}>
              <PrimaryBtn onClick={() => depositIntoPool()}>Sign &amp; buy shares</PrimaryBtn>
              <GhostBtn onClick={() => nav('/pool')}>Cancel</GhostBtn>
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <SectionOpener label="After this deposit" />
            <div
              style={{
                border: `1px solid ${T.rule}`,
                padding: 16,
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              <KV label="Shares received" value={fmtSharesInt(purchasedActual ?? sharesPurchased)} big />
              <KV label="Total shares" value={fmtSharesInt(totalShares)} />
              <KV
                label="Position value"
                value={`$${positionValue.toLocaleString('en-US', { maximumFractionDigits: 0 })}`}
              />
              <KV label="Pool ownership" value={`${newOwnershipPct.toFixed(2)}%`} />
            </div>

            <div
              style={{
                border: `1px solid ${T.text}`,
                background: T.btnBg,
                color: T.btnFg,
                padding: '16px 18px',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <Diamond size={9} color={T.btnBullet} />
                <span
                  style={{
                    fontFamily: F.mono,
                    fontSize: 10,
                    color: T.btnFg,
                    letterSpacing: '0.14em',
                    textTransform: 'uppercase',
                    opacity: 0.75,
                  }}
                >
                  projected yield · 12mo
                </span>
              </div>
              <div
                style={{
                  fontFamily: F.serif,
                  fontWeight: 300,
                  fontSize: 44,
                  letterSpacing: '-0.04em',
                  lineHeight: 0.9,
                  marginTop: 10,
                }}
              >
                +${projectedYield.toLocaleString('en-US', { maximumFractionDigits: 0 })}
              </div>
              <div style={{ fontSize: 12, lineHeight: 1.45, fontFamily: F.text, opacity: 0.85, marginTop: 8 }}>
                On {fmtUsd(amount)} at the current {POOL.netApy}% APY. Yield accrues to your share price; nothing
                to claim.
              </div>
            </div>

            <div
              style={{
                borderTop: `1px solid ${T.ruleSoft}`,
                paddingTop: 10,
                fontFamily: F.text,
                fontSize: 11,
                color: T.stone,
                lineHeight: 1.5,
              }}
            >
              <sup style={{ fontFamily: F.mono, fontSize: 9, color: T.accent2, marginRight: 4 }}>1</sup>
              Network fees covered by UNRUGD. Withdraw any time with 7 days' notice.
            </div>
          </div>
        </div>
      </div>
    </Chrome>
  );
}
