import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { T, F } from '@/tokens';
import {
  Chrome,
  Diamond,
  EditableField,
  GhostBtn,
  KV,
  PrimaryBtn,
  ProvingModal,
  SectionOpener,
  Stat,
  StatusBadge,
} from '@/components';
import { LENDER_POSITION, POOL, WALLET } from '@/data/fixtures';
import { useAztec } from '@/aztec/AztecProvider';
import { useProvingFlow } from '@/aztec/useProvingFlow';
import { fetchLenderPosition, fetchPoolStats } from '@/data/pool';
import { Fr } from '@aztec/aztec.js/fields';
import { SetPublicAuthwitContractInteraction } from '@aztec/aztec.js/authorization';

interface Preset {
  /** Fraction of the lender's shares to redeem (1 = Max). */
  label: string;
  pct: number;
}

const PRESETS: Preset[] = [
  { label: '25%',  pct: 0.25 },
  { label: '50%',  pct: 0.5 },
  { label: '75%',  pct: 0.75 },
  { label: 'Max',  pct: 1 },
];

const fmtUsd = (n: number) => `$${n.toLocaleString('en-US')}`;
const fmtShares = (n: number) =>
  n.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const fmtSharesInt = (n: number) => Math.round(n).toLocaleString('en-US');

export function WithdrawScreen() {
  const nav = useNavigate();
  const { accounts, wallet, vault, shares } = useAztec();
  const { state: proving, run: runProving, close: closeProving } = useProvingFlow();
  // The lender's real on-chain position + live pool stats (null while loading / on error ->
  // fixture fallback). Same reads the /pool and /pool/deposit screens use, so figures agree.
  const [position, setPosition] = useState<{ shares: number; value: number } | null>(null);
  const [poolSharePrice, setPoolSharePrice] = useState<number | null>(null);
  const [poolSize, setPoolSize] = useState<number | null>(null);
  useEffect(() => {
    let cancelled = false;
    const lender = accounts.lender.address;
    (async () => {
      try {
        const [p, stats] = await Promise.all([
          fetchLenderPosition(vault, shares, lender),
          fetchPoolStats(vault, shares, lender),
        ]);
        if (cancelled) return;
        setPosition({ shares: Number(p.shares), value: Number(p.value) });
        setPoolSharePrice(stats.sharePrice);
        setPoolSize(Number(stats.totalAssets));
      } catch (e) {
        console.warn('[withdraw] failed to read pool data:', (e as Error).message);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [vault, shares, accounts]);

  // Shares the lender holds (live, with a fixture fallback) and their value.
  const ownedShares = position?.shares ?? LENDER_POSITION.sharesOwned;
  const ownedValue = position?.value ?? LENDER_POSITION.positionValue;
  const maxShares = Math.round(ownedShares);
  const sharePrice = poolSharePrice ?? POOL.sharePrice;
  const poolSizeLabel = poolSize === null ? POOL.sizeLabel : `$${poolSize.toLocaleString()}`;

  // Source of truth: the share count to redeem, as a typed string. Defaults to Max (the full
  // balance) once the real position loads; the percentage buttons just quick-fill this field.
  const [sharesInput, setSharesInput] = useState(String(Math.round(LENDER_POSITION.sharesOwned)));
  const userTouched = useRef(false);
  useEffect(() => {
    if (position && !userTouched.current) setSharesInput(String(Math.round(position.shares)));
  }, [position]);
  const onSharesInput = (next: string) => {
    userTouched.current = true;
    setSharesInput(next);
  };

  // Parsed whole shares, clamped to the balance (can't redeem more than held).
  const sharesToRedeem = Math.min(maxShares, Math.max(0, Math.floor(Number(sharesInput) || 0)));
  // Approximate USDC returned: proportional to value (== full value at Max).
  const usdcReturned = ownedShares === 0 ? 0 : Math.round((sharesToRedeem / ownedShares) * ownedValue);

  const remainingShares = Math.max(0, ownedShares - sharesToRedeem);
  const remainingValue = remainingShares * sharePrice;
  /* Pool ownership: scale current ownership by the share change. */
  const newOwnershipPct =
    ownedShares === 0 ? 0 : LENDER_POSITION.poolOwnershipPct * (remainingShares / ownedShares);

  // Percentage quick-fills write a whole share count into the field.
  const presetShares = (pct: number) => Math.round(ownedShares * pct);
  const applyPreset = (pct: number) => {
    userTouched.current = true;
    setSharesInput(String(presetShares(pct)));
  };

  const redeemFromPool = async () => {
    if (sharesToRedeem <= 0) return;
    const lender = accounts.lender.address;
    // Whole share units (NOT scaled by 10^18), consistent with deposit's share math.
    // Same nonce in the authwit and the redeem.
    const sharesAmt = BigInt(Math.round(sharesToRedeem));
    const nonce = Fr.random();

    // vault.redeem_public_to_public internally calls shares.burn_public(lender, sharesAmt, nonce),
    // so the vault (the caller) needs a PUBLIC authwit from the lender for that exact burn —
    // same shape as deposit's pull authwit. Set it first, then redeem (shares burned -> USDC out).
    const burn = shares.methods.burn_public(lender, sharesAmt, nonce);
    const setAuthwit = await SetPublicAuthwitContractInteraction.create(
      wallet,
      lender,
      { caller: vault.address, action: burn },
      true,
    );
    const redeem = vault.methods.redeem_public_to_public(lender, lender, sharesAmt, nonce);

    // 'full' computes per-circuit gate counts too (not just the step list), so
    // the proving-time apportionment differs per circuit instead of being equal.
    const profileOpts = { profileMode: 'full', skipProofGeneration: true } as const;
    try {
      await runProving(`Withdrawing ${fmtUsd(usdcReturned)}`, [
        {
          label: 'Authorize burn',
          visibility: 'public', // sets a public authwit
          profile: () => setAuthwit.profile(profileOpts),
          send: () => setAuthwit.send(),
        },
        {
          label: 'Redeem shares',
          visibility: 'public', // redeem_public_to_public runs in the AVM
          profile: () => redeem.profile({ ...profileOpts, from: lender }),
          send: () => redeem.send({ from: lender }),
        },
      ]);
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
      tab="UNRUGD — withdraw funds"
      url="unrugd.xyz/pool/withdraw"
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
              Pool / USDC / Withdraw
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
              Redeem pool shares.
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
              to wallet
            </span>
            <br />
            <span style={{ fontFamily: F.mono, fontSize: 12, color: T.text, letterSpacing: '0.02em' }}>
              {WALLET.lender}
            </span>
            <br />
            <span style={{ color: T.text }}>{fmtSharesInt(ownedShares)} shares held</span>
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
                {poolSizeLabel}
              </div>
            </div>
            <Stat label="share price" value={`$${sharePrice.toFixed(4)}`} sub="NAV, live" />
            <Stat label="net APY" value={`${POOL.netApy}%`} sub="trailing 30d" />
            <Stat label="utilisation" value="71%" sub="$17.5M lent" />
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
            <SectionOpener label="Amount to withdraw" />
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
                you'll receive
              </div>
              <div
                style={{
                  fontFamily: F.serif,
                  fontSize: 96,
                  fontWeight: 300,
                  letterSpacing: '-0.05em',
                  lineHeight: 0.85,
                  marginTop: 2,
                  color: sharesToRedeem === 0 ? T.stoneSoft : T.text,
                }}
              >
                {fmtUsd(usdcReturned)}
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
                USDC · at ${sharePrice.toFixed(4)} / share
              </div>
            </div>

            <div style={{ marginTop: 16 }}>
              <EditableField
                label="shares to redeem"
                value={sharesInput}
                onChange={onSharesInput}
                numeric
                suffix="shares"
                sub={
                  Number(sharesInput) > maxShares
                    ? `Only ${fmtSharesInt(ownedShares)} shares available — redeeming all`
                    : `${fmtSharesInt(ownedShares)} shares available`
                }
              />
            </div>

            <div style={{ marginTop: 12, display: 'flex', gap: 8 }}>
              {PRESETS.map((p) => {
                const active = presetShares(p.pct) === sharesToRedeem && sharesToRedeem > 0;
                return (
                  <button
                    key={p.label}
                    type="button"
                    onClick={() => applyPreset(p.pct)}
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
                ${sharePrice.toFixed(4)}
              </span>
              <span style={{ color: T.stone }}>Shares redeemed</span>
              <span style={{ fontFamily: F.mono, fontSize: 13, color: T.text }}>
                {fmtShares(sharesToRedeem)}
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
              <PrimaryBtn onClick={() => redeemFromPool()}>Sign &amp; redeem shares</PrimaryBtn>
              <GhostBtn onClick={() => nav('/pool')}>Cancel</GhostBtn>
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <SectionOpener label="After this withdrawal" />
            <div
              style={{
                border: `1px solid ${T.rule}`,
                padding: 16,
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              <KV label="USDC received" value={fmtUsd(usdcReturned)} big />
              <KV label="Shares redeemed" value={fmtSharesInt(sharesToRedeem)} />
              <KV label="Remaining shares" value={fmtSharesInt(remainingShares)} />
              <KV
                label="Remaining value"
                value={`$${remainingValue.toLocaleString('en-US', { maximumFractionDigits: 0 })}`}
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
                  cashing out · to wallet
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
                {fmtUsd(usdcReturned)}
              </div>
              <div style={{ fontSize: 12, lineHeight: 1.45, fontFamily: F.text, opacity: 0.85, marginTop: 8 }}>
                Redeeming {fmtSharesInt(sharesToRedeem)} shares at the current ${sharePrice.toFixed(4)} NAV.
                USDC lands back in your wallet — accrued yield is already priced in.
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
              Network fees covered by UNRUGD. Redemptions settle privately on the next block.
            </div>
          </div>
        </div>
      </div>
    </Chrome>
  );
}
