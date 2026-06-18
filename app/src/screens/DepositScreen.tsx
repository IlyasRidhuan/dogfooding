import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { T, F } from '@/tokens';
import {
  Chrome,
  Diamond,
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
import { balanceOfPublic, fetchLenderPosition, fetchPoolStats } from '@/data/pool';
import { Fr } from '@aztec/aztec.js/fields';
import { SetPublicAuthwitContractInteraction } from '@aztec/aztec.js/authorization';

interface Preset {
  label: string;
  amount: number;
}

const PRESETS: Preset[] = [
  { label: '$10,000',  amount: 10_000 },
  { label: '$25,000',  amount: 25_000 },
  { label: '$50,000',  amount: 50_000 },
  { label: '$100,000', amount: 100_000 },
  { label: 'Max',      amount: WALLET.lenderBalance },
];

const fmtUsd = (n: number) => `$${n.toLocaleString('en-US')}`;
const fmtShares = (n: number) =>
  n.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const fmtSharesInt = (n: number) => Math.round(n).toLocaleString('en-US');

export function DepositScreen() {
  const nav = useNavigate();
  const {accounts, wallet, token, vault, shares} = useAztec();
  const { state: proving, run: runProving, close: closeProving } = useProvingFlow();
  const [selectedIdx, setSelectedIdx] = useState<number | null>(2); // $50,000 default

  // Live pool/wallet figures (null while loading / on error -> fixture fallback). Same reads the
  // /pool and /pool/withdraw screens use, so the numbers agree across all three.
  const [lenderBalance, setLenderBalance] = useState<number | null>(null);
  const [poolSharePrice, setPoolSharePrice] = useState<number | null>(null);
  const [poolSize, setPoolSize] = useState<number | null>(null);
  const [poolSharesSupply, setPoolSharesSupply] = useState<number | null>(null);
  const [lenderShares, setLenderShares] = useState<number | null>(null);
  useEffect(() => {
    let cancelled = false;
    const lender = accounts.lender.address;
    (async () => {
      try {
        const [usdc, stats, position] = await Promise.all([
          balanceOfPublic(token, lender),
          fetchPoolStats(vault, shares, lender),
          fetchLenderPosition(vault, shares, lender),
        ]);
        if (cancelled) return;
        setLenderBalance(Number(usdc));
        setPoolSharePrice(stats.sharePrice);
        setPoolSize(Number(stats.totalAssets));
        setPoolSharesSupply(Number(stats.sharesSupply));
        setLenderShares(Number(position.shares));
      } catch (e) {
        console.warn('[deposit] failed to read pool data:', (e as Error).message);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token, vault, shares, accounts]);

  // Real share price / share balance with fixture fallbacks.
  const sharePrice = poolSharePrice ?? POOL.sharePrice;
  const ownedShares = lenderShares ?? LENDER_POSITION.sharesOwned;
  const poolSizeLabel = poolSize === null ? POOL.sizeLabel : `$${poolSize.toLocaleString()}`;

  const amount = selectedIdx === null ? 0 : PRESETS[selectedIdx]!.amount;
  const sharesPurchased = amount / sharePrice;
  const totalShares = ownedShares + sharesPurchased;
  const positionValue = totalShares * sharePrice;
  /* Projected pool ownership = your shares / total shares, both after this deposit. Uses live
   * supply when available; falls back to the fixture heuristic. Guarded so an empty pool (0
   * shares held / 0 supply) never yields Infinity. */
  const projectedSupply = poolSharesSupply === null ? null : poolSharesSupply + sharesPurchased;
  const newOwnershipPct =
    projectedSupply !== null
      ? projectedSupply === 0
        ? 0
        : (totalShares / projectedSupply) * 100
      : ownedShares === 0
        ? 0
        : LENDER_POSITION.poolOwnershipPct * (totalShares / ownedShares);
  const projectedYield = (amount * POOL.netApy) / 100;

  const togglePreset = (i: number) => setSelectedIdx((prev) => (prev === i ? null : i));

  const depositIntoPool = async () => {
    if (amount <= 0) return;
    const lender = accounts.lender.address;
    // Whole token units (NOT scaled by 10^18). The vault's share math does
    // assets * (total_supply + offset); scaling to 1e18 overflows u128 on the
    // second deposit. Keep amounts small + consistent with draw_down.
    // Same nonce in the authwit and the deposit.
    const assets = BigInt(Math.round(amount));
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
    try {
      await runProving(`Depositing ${fmtUsd(amount)}`, [
        {
          label: 'Authorize vault',
          visibility: 'public', // sets a public authwit
          profile: () => setAuthwit.profile(profileOpts),
          send: () => setAuthwit.send(),
        },
        {
          label: 'Deposit to pool',
          visibility: 'public', // deposit_public_to_public runs in the AVM
          profile: () => deposit.profile({ ...profileOpts, from: lender }),
          send: () => deposit.send({ from: lender }),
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
              {WALLET.lender}
            </span>
            <br />
            <span style={{ color: T.text }}>{fmtUsd(Number(lenderBalance ?? WALLET.lenderBalance))} USDC available</span>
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
                USDC · at ${sharePrice.toFixed(4)} / share
              </div>
            </div>

            <div style={{ marginTop: 14, display: 'flex', gap: 8 }}>
              {PRESETS.map((p, i) => {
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
                ${sharePrice.toFixed(4)}
              </span>
              <span style={{ color: T.stone }}>Shares purchased</span>
              <span style={{ fontFamily: F.mono, fontSize: 13, color: T.text }}>
                {fmtShares(sharesPurchased)}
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
              <KV label="Shares received" value={fmtSharesInt(sharesPurchased)} big />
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
