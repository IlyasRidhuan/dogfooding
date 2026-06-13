import type { ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { T, F } from '@/tokens';
import {
  Chrome,
  GhostBtn,
  KV,
  PrimaryBtn,
  SectionOpener,
  Skeleton,
  Stat,
  StatusBadge,
} from '@/components';
import { LENDER_POSITION, POOL, WALLET } from '@/data/fixtures';
import { fmtAddr } from '@/data/loans';
import { isFirstLoad } from '@/data/resourceCache';
import { usePoolSummary } from '@/data/usePoolSummary';
import { useAztec } from '@/aztec/AztecProvider';
import { YieldChart } from './YieldChart';


export function LenderOverviewScreen() {
  const nav = useNavigate();
  const { accounts } = useAztec();
  // Pool + position reads via the shared last-good cache (resourceCache + usePoolSummary). The value
  // SURVIVES navigation, so returning to the pool renders real figures instantly with no fixture
  // flash; `loading` is true only on the FIRST load (nothing cached) — the cue to show skeletons.
  // Each field is null only when ITS read failed (readFailed set), so the `?? fixture` fallbacks
  // below now read as demo-data-on-failure, not as a mid-load placeholder.
  const poolState = usePoolSummary();
  const data = poolState.data;
  const loading = isFirstLoad(poolState);
  const shareBalance = data?.sharesOwned ?? null; // whole shares (number | null)
  const sharePrice = data?.sharePrice ?? null;
  const lenderBal = data?.lenderBal ?? null;
  const shareSupply = data?.shareSupply ?? null;
  const vaultLiquid = data?.vaultLiquid ?? null;
  const poolLoans = data?.poolLoans ?? null;
  const poolAssets = data?.poolAssets ?? null;
  const poolDefaults = data?.poolDefaults ?? null;
  const flows = data?.flows ?? null;
  const readFailed = data?.readFailed ?? false;
  // One-liner skeleton gate for Stat/KV values (both accept ReactNode) while first-loading.
  const sk = (w: number, node: ReactNode): ReactNode => (loading ? <Skeleton width={w} height={20} /> : node);

  const available = lenderBal ?? WALLET.lenderBalance;

  // Live public share balance once loaded; fall back to the fixture meanwhile.
  // Shares are whole units here (deposits aren't scaled by the token decimals).
  const sharesOwned =
    shareBalance === null
      ? LENDER_POSITION.sharesOwned.toLocaleString()
      : Number(shareBalance).toLocaleString();

  const currentSharePrice =
    sharePrice === null ? LENDER_POSITION.currentSharePrice : sharePrice;

  // Simple cost-basis accounting: the average purchase price is over PURCHASES only (withdrawals
  // don't move it), the cost basis shown is for CURRENT holdings (shares × avg price), and the
  // unrealised yield is the price appreciation on those shares. null = not yet loaded / no deposits.
  const liveSharesNum = shareBalance === null ? null : Number(shareBalance);
  const avgPurchasePrice = flows && flows.totalSharesIn > 0 ? flows.avgPrice : null;
  const liveCostBasis =
    avgPurchasePrice !== null && liveSharesNum !== null ? liveSharesNum * avgPurchasePrice : null;
  const unrealisedYield =
    avgPurchasePrice !== null && liveSharesNum !== null && sharePrice !== null
      ? (sharePrice - avgPurchasePrice) * liveSharesNum
      : null;
  // Once the log query has answered, an empty result means "no deposits yet" — show a dash, not
  // the fixture (the fixture only covers the initial loading gap).
  const basisLoadedEmpty = flows !== null && flows.totalSharesIn === 0;

  // Total economic gain = current position value + assets withdrawn − assets deposited. With no
  // withdrawals this equals the unrealised yield above — expected, not double-counting.
  const totalYieldEarned =
    flows !== null && flows.totalSharesIn > 0 && liveSharesNum !== null && sharePrice !== null
      ? liveSharesNum * sharePrice + flows.totalAssetsOut - flows.totalAssetsIn
      : null;
  const firstDepositDate =
    flows?.firstDepositTs != null
      ? new Date(flows.firstDepositTs * 1000).toLocaleDateString('en-US', {
          month: 'short',
          day: 'numeric',
          year: 'numeric',
        })
      : null;
  // Annualised from actual elapsed time since the first deposit. Under an hour of history the
  // extrapolation is meaningless (a sandbox minute would annualise to absurd rates) — show '—'.
  const elapsedSec =
    flows?.firstDepositTs != null ? Date.now() / 1000 - flows.firstDepositTs : null;
  const liveApy =
    flows !== null && totalYieldEarned !== null && elapsedSec !== null && elapsedSec >= 3600 && flows.totalAssetsIn > 0
      ? (totalYieldEarned / flows.totalAssetsIn) * ((365.25 * 86_400) / elapsedSec) * 100
      : null;
  // Trailing-30d earnings: without historical share prices the gain can't be decomposed over
  // time, but when ALL history fits inside the window (always true on a fresh sandbox) the total
  // IS the 30d figure. Older history → '—' rather than a wrong number.
  const earned30d =
    totalYieldEarned !== null && elapsedSec !== null && elapsedSec <= 30 * 86_400
      ? totalYieldEarned
      : null;
  const fmtSigned = (n: number) =>
    `${n < 0 ? '−' : '+'}$${Math.abs(n).toLocaleString('en-US', { maximumFractionDigits: 2 })}`;

  // Position value = your shares × share price; ownership = your shares / total supply.
  const positionValue =
    shareBalance === null
      ? LENDER_POSITION.positionValue
      : Number(shareBalance) * currentSharePrice;
  const poolOwnershipPct =
    shareBalance === null || !shareSupply
      ? LENDER_POSITION.poolOwnershipPct
      : (Number(shareBalance) / shareSupply) * 100;

  // Pool-level stats (whole token units: $1 = 1 unit). Fixtures until loaded.
  const availableToLend = vaultLiquid ?? POOL.size * (1 - POOL.utilisation / 100);
  const outstandingLoans = poolLoans ?? POOL.size * (POOL.utilisation / 100);
  const totalPoolValue = poolAssets ?? POOL.size;
  const utilisation =
    poolAssets !== null
      ? poolAssets > 0
        ? ((poolLoans ?? 0) / poolAssets) * 100
        : 0
      : POOL.utilisation;
  const lpSupply =
    shareSupply ?? LENDER_POSITION.sharesOwned / (LENDER_POSITION.poolOwnershipPct / 100);
  const fmtUsd = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;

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
                {loading ? <Skeleton width={170} height={48} /> : `$${Math.round(positionValue).toLocaleString()}`}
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
                {loading ? (
                  <Skeleton width={120} height={34} />
                ) : totalYieldEarned !== null ? (
                  fmtSigned(totalYieldEarned)
                ) : basisLoadedEmpty ? (
                  '—'
                ) : (
                  `+$${LENDER_POSITION.yieldEarned.toLocaleString()}`
                )}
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
                {totalYieldEarned !== null
                  ? firstDepositDate !== null
                    ? `since ${firstDepositDate}`
                    : 'since first deposit'
                  : basisLoadedEmpty
                    ? 'no deposits yet'
                    : 'since first deposit'}
              </div>
            </div>
            <Stat
              label="net APY"
              value={sk(
                60,
                liveApy !== null ? `${liveApy.toFixed(1)}%` : flows !== null ? '—' : `${LENDER_POSITION.netApy}%`,
              )}
              sub={
                liveApy !== null
                  ? 'annualised since first deposit'
                  : flows !== null
                    ? 'needs ≥ 1h of history'
                    : 'annualised since first deposit'
              }
            />
            <Stat
              label="shares owned"
              value={sk(80, sharesOwned)}
              sub={loading ? '' : `${poolOwnershipPct.toFixed(poolOwnershipPct < 1 ? 2 : 0)}% of pool`}
            />
          </div>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '1.5fr 1fr 1fr 1fr',
              gap: 22,
              alignItems: 'flex-end',
              borderTop: `1px solid ${T.ruleSoft}`,
              paddingTop: 12,
            }}
          >
            <Stat label="available to lend" value={sk(90, fmtUsd(availableToLend))} sub="vault liquidity, live" />
            <Stat
              label="outstanding loans"
              value={sk(90, fmtUsd(outstandingLoans))}
              sub={loading ? '' : `${Math.round(utilisation)}% utilisation`}
            />
            <Stat label="total pool value" value={sk(90, fmtUsd(totalPoolValue))} sub="liquid + loans" />
            <Stat
              label="LP shares"
              value={sk(80, Math.round(lpSupply).toLocaleString('en-US'))}
              sub="in circulation"
            />
          </div>
          {readFailed && (
            <div
              style={{
                fontFamily: F.mono,
                fontSize: 10,
                color: T.stone,
                letterSpacing: '0.06em',
                marginTop: 8,
              }}
            >
              some live reads failed — values may be demo data (see console)
            </div>
          )}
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
              <KV label="Shares owned" value={sk(80, sharesOwned)} big />
              <KV
                label="Cost basis"
                value={sk(
                  90,
                  liveCostBasis !== null
                    ? `$${Math.round(liveCostBasis).toLocaleString()}`
                    : basisLoadedEmpty
                      ? '—'
                      : `$${LENDER_POSITION.costBasis.toLocaleString()}`,
                )}
              />
              <KV
                label="Avg. purchase price"
                value={sk(
                  120,
                  avgPurchasePrice !== null
                    ? `$${avgPurchasePrice.toFixed(6)} / share`
                    : basisLoadedEmpty
                      ? '—'
                      : `$${LENDER_POSITION.avgPurchasePrice.toFixed(4)} / share`,
                )}
              />
              <KV
                label="Current share price"
                value={sk(
                  120,
                  sharePrice !== null
                    ? `$${sharePrice.toFixed(6)} / share`
                    : readFailed
                      ? '— (live read failed)'
                      : `$${currentSharePrice.toFixed(4)} / share`,
                )}
              />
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
                {loading ? (
                  <Skeleton width={110} height={26} />
                ) : unrealisedYield !== null ? (
                  `${unrealisedYield < 0 ? '−' : '+'}$${Math.abs(unrealisedYield).toLocaleString('en-US', { maximumFractionDigits: 2 })}`
                ) : basisLoadedEmpty ? (
                  '—'
                ) : (
                  `+$${LENDER_POSITION.yieldEarned.toLocaleString()}`
                )}
              </span>
            </div>
            <div style={{ marginTop: 14, display: 'flex', gap: 8 }}>
              <PrimaryBtn onClick={() => nav('/pool/deposit')}>Deposit funds</PrimaryBtn>
              <GhostBtn onClick={() => nav('/pool/withdraw')}>Withdraw</GhostBtn>
              <GhostBtn onClick={() => nav('/pool/loans')}>Loan book</GhostBtn>
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column' }}>
            <SectionOpener label="Yield · illustrative" />
            <div style={{ marginTop: 14, flex: 1 }}>
              <YieldChart />
            </div>
            <div style={{ marginTop: 10, display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 14 }}>
              {/* Without historical share prices the gain can't be split over time, but on a chain
                  younger than 30d the total IS the trailing-30d figure; older → '—', never wrong. */}
              <Stat
                label="earned · 30d"
                value={sk(
                  90,
                  flows === null
                    ? `+$${LENDER_POSITION.earned30d.toLocaleString()}`
                    : earned30d !== null
                      ? fmtSigned(earned30d)
                      : '—',
                )}
                sub={liveApy !== null ? `≈ ${liveApy.toFixed(1)}% APY` : flows !== null ? 'APY — needs ≥ 1h' : '≈ APY pending'}
              />
              {/* Pool-wide, from the vault's disbursement Transfer logs (vault → private borrower). */}
              <Stat
                label="loans funded"
                value={sk(40, flows === null ? String(LENDER_POSITION.loansFunded) : String(flows.loansFunded))}
                sub={
                  flows === null
                    ? 'avg —'
                    : flows.loansFunded > 0
                      ? `avg ${fmtUsd(flows.loansFundedTotal / flows.loansFunded)}`
                      : 'none yet'
                }
              />
              {/* Live total_value_of_defaults — reads $0 until mark_default writes the pool
                  write-down (deliberately omitted in the lending contract for now). */}
              <Stat
                label="defaults · pool"
                value={sk(60, poolDefaults === null ? '—' : fmtUsd(poolDefaults))}
                sub={
                  poolDefaults === null
                    ? 'lifetime, on-chain'
                    : poolDefaults === 0
                      ? 'none recorded'
                      : 'written down, lifetime'
                }
              />
            </div>
          </div>
        </div>
      </div>
    </Chrome>
  );
}
