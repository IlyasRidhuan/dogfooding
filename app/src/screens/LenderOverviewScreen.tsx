import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { T, F } from '@/tokens';
import {
  Chrome,
  GhostBtn,
  KV,
  PrimaryBtn,
  SectionOpener,
  Stat,
  StatusBadge,
} from '@/components';
import { LENDER_POSITION, WALLET } from '@/data/fixtures';
import { useAztec } from '@/aztec/AztecProvider';
import { balanceOfPublic, fetchLenderPosition, fetchPoolStats } from '@/data/pool';
import { YieldChart } from './YieldChart';


export function LenderOverviewScreen() {
  const nav = useNavigate();
  const { token, shares, vault, accounts } = useAztec();
  const [shareBalance, setShareBalance] = useState<bigint | null>(null);
  const [positionValue, setPositionValue] = useState<bigint | null>(null);
  const [sharePrice, setSharePrice] = useState<number | null>(null);
  const [usdcBalance, setUsdcBalance] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    const owner = accounts.lender.address;
    (async () => {
      try {
        const [position, stats, usdc] = await Promise.all([
          fetchLenderPosition(vault, shares, owner),
          fetchPoolStats(vault, shares, owner),
          balanceOfPublic(token, owner),
        ]);
        if (cancelled) return;
        setShareBalance(position.shares);
        setPositionValue(position.value);
        setSharePrice(stats.sharePrice);
        setUsdcBalance(Number(usdc));
      } catch {
        /* leave fixtures in place */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token, shares, vault, accounts]);

  // Live public share balance once loaded; fall back to the fixture meanwhile.
  // Shares are whole units here (deposits aren't scaled by the token decimals).
  const sharesOwned =
    shareBalance === null
      ? LENDER_POSITION.sharesOwned.toLocaleString()
      : Number(shareBalance).toLocaleString();

  const positionValueLabel =
    positionValue === null
      ? LENDER_POSITION.positionValue.toLocaleString()
      : Number(positionValue).toLocaleString();

  const currentSharePrice =
    sharePrice === null ? LENDER_POSITION.currentSharePrice : sharePrice;

  return (
    <Chrome tab="UNRUGD — your position" url="unrugd.xyz/pool" navActive="pool" persona="lender">
      <div
        style={{
          padding: '22px 48px 16px',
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
              Pool / USDC / Your position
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
              Your position.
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
            <span style={{ color: T.text }}>${(usdcBalance ?? WALLET.lenderBalance).toLocaleString()} USDC available</span>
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
              alignItems: 'flex-end',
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
                position value
              </div>
              <div
                style={{
                  fontFamily: F.serif,
                  fontWeight: 300,
                  fontSize: 56,
                  letterSpacing: '-0.04em',
                  lineHeight: 0.9,
                  marginTop: 2,
                  color: T.text,
                }}
              >
                ${positionValueLabel}
              </div>
            </div>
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
                yield earned
              </div>
              <div
                style={{
                  fontFamily: F.serif,
                  fontWeight: 300,
                  fontSize: 40,
                  letterSpacing: '-0.035em',
                  lineHeight: 0.95,
                  marginTop: 2,
                  color: T.accent,
                }}
              >
                +${LENDER_POSITION.yieldEarned.toLocaleString()}
              </div>
              <div
                style={{
                  fontFamily: F.mono,
                  fontSize: 10,
                  color: T.stone,
                  letterSpacing: '0.04em',
                  marginTop: 4,
                }}
              >
                since Feb 2026
              </div>
            </div>
            <Stat label="net APY" value={`${LENDER_POSITION.netApy}%`} sub="↑ 0.2% / 30d" />
            <Stat
              label="shares owned"
              value={sharesOwned}
              sub={`${LENDER_POSITION.poolOwnershipPct}% of pool`}
            />
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.2fr', gap: 22 }}>
          <div
            style={{
              border: `1px solid ${T.text}`,
              padding: '18px 22px',
              background: T.cardBg,
              display: 'flex',
              flexDirection: 'column',
            }}
          >
            <SectionOpener label="Share accounting" />
            <div style={{ marginTop: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
              <KV label="Shares owned" value={sharesOwned} big />
              <KV label="Cost basis" value={`$${LENDER_POSITION.costBasis.toLocaleString()}`} />
              <KV label="Avg. purchase price" value={`$${LENDER_POSITION.avgPurchasePrice.toFixed(4)} / share`} />
              <KV label="Current share price" value={`$${currentSharePrice.toFixed(4)} / share`} />
            </div>
            <div style={{ height: 1, background: T.ruleSoft, margin: '14px 0' }} />
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
              <span
                style={{
                  fontFamily: F.mono,
                  fontSize: 10,
                  color: T.stone,
                  letterSpacing: '0.10em',
                  textTransform: 'uppercase',
                }}
              >
                unrealised yield
              </span>
              <span
                style={{
                  fontFamily: F.serif,
                  fontSize: 28,
                  fontWeight: 300,
                  letterSpacing: '-0.03em',
                  color: T.accent,
                }}
              >
                +${LENDER_POSITION.yieldEarned.toLocaleString()}
              </span>
            </div>
            <div style={{ marginTop: 14, display: 'flex', gap: 8 }}>
              <PrimaryBtn onClick={() => nav('/pool/deposit')}>Deposit funds</PrimaryBtn>
              <GhostBtn onClick={() => nav('/pool/withdraw')}>Withdraw</GhostBtn>
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column' }}>
            <SectionOpener label="Yield · trailing 12 months" />
            <div style={{ marginTop: 14, flex: 1 }}>
              <YieldChart />
            </div>
            <div style={{ marginTop: 10, display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 14 }}>
              <Stat label="earned · 30d" value={`+$${LENDER_POSITION.earned30d.toLocaleString()}`} sub="≈ 7.6% APY" />
              <Stat label="loans funded" value={String(LENDER_POSITION.loansFunded)} sub="avg $5,910" />
              <Stat label="defaults · 12mo" value={`${LENDER_POSITION.defaultRate12mo}%`} sub="net of recoveries" />
            </div>
          </div>
        </div>
      </div>
    </Chrome>
  );
}
