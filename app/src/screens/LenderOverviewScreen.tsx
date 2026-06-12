import { useCallback, useEffect, useState } from 'react';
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
import { LENDER_POSITION, POOL, WALLET } from '@/data/fixtures';
import { fmtAddr } from '@/data/loans';
import { fetchPortfolioFlows, type PortfolioFlows } from '@/data/shareCostBasis';
import { useAztec } from '@/aztec/AztecProvider';
import { YieldChart } from './YieldChart';


export function LenderOverviewScreen() {
  const nav = useNavigate();
  const { shares, vault, token, accounts } = useAztec();
  const [shareBalance, setShareBalance] = useState<bigint | null>(null);
  const [sharePrice, setSharePrice] = useState<number | null>(null);
  const [lenderBal, setLenderBal] = useState<number | null>(null);
  const [shareSupply, setShareSupply] = useState<number | null>(null);
  const [vaultLiquid, setVaultLiquid] = useState<number | null>(null);
  const [poolLoans, setPoolLoans] = useState<number | null>(null);
  const [poolAssets, setPoolAssets] = useState<number | null>(null);
  // Deposit/withdrawal flows + pool-wide loan stats reconstructed from public Transfer logs
  // (deposit txs pair a share mint with the asset pull, so per-deposit price needs no stored
  // history). null until the first query lands.
  const [flows, setFlows] = useState<PortfolioFlows | null>(null);
  // Vault's recorded loan write-downs. NOTE: lending's mark_default deliberately does not write
  // this yet, so it reads 0 — which is the true on-chain value, not a placeholder.
  const [poolDefaults, setPoolDefaults] = useState<number | null>(null);

  // True once any live read has failed — surfaces a "showing demo data" note instead of letting a
  // fixture constant silently masquerade as live state.
  const [readFailed, setReadFailed] = useState(false);

  // One named fetcher (not an inline mount effect) so the reads can be re-run: repayments and
  // deposits move the share price / pool balances, so we poll instead of reading once. Each read
  // fails independently (logged, flag set) rather than one rejection wiping the whole batch.
  const refreshPool = useCallback(async () => {
    const owner = accounts.lender.address;
    const num = (s: unknown) => Number((s as { result?: unknown }).result ?? s);
    const read = async (label: string, sim: () => Promise<unknown>, apply: (v: unknown) => void) => {
      try {
        apply(await sim());
      } catch (e) {
        console.warn(`pool read failed: ${label}`, e);
        setReadFailed(true);
      }
    };
    await Promise.all([
      read('share balance', () => shares.methods.balance_of_public(owner).simulate({ from: owner }), (s) =>
        setShareBalance(BigInt(num(s))),
      ),
      // price/share = assets per share. convert_to_assets truncates integer division, so probe with
      // 1e9 shares and divide back out — a single repayment's interest on a ~100k pool moves the
      // price by ~1e-5..1e-3, which a 1e6 probe + 4dp display could render as no change at all.
      read('share price', () => vault.methods.convert_to_assets(1_000_000_000n).simulate({ from: owner }), (s) =>
        setSharePrice(num(s) / 1_000_000_000),
      ),
      // The lender's spendable USDC (public balance).
      read('wallet balance', () => token.methods.balance_of_public(owner).simulate({ from: owner }), (s) =>
        setLenderBal(num(s)),
      ),
      read('share supply', () => shares.methods.total_supply().simulate({ from: owner }), (s) =>
        setShareSupply(num(s)),
      ),
      // The vault's liquid USDC = deposits + repayments − disbursements.
      // This is what's available to lend out right now (whole token units).
      read('vault liquidity', () => token.methods.balance_of_public(vault.address).simulate({ from: owner }), (s) =>
        setVaultLiquid(num(s)),
      ),
      // Principal currently out on loan.
      read('loans outstanding', () => vault.methods.total_value_of_loans().simulate({ from: owner }), (s) =>
        setPoolLoans(num(s)),
      ),
      // Contract's own definition: liquid balance + total_value_of_loans.
      read('total assets', () => vault.methods.total_assets().simulate({ from: owner }), (s) =>
        setPoolAssets(num(s)),
      ),
      // Flows + pool loan stats from public Transfer logs (node query, not a contract simulate).
      read('portfolio flows', () => fetchPortfolioFlows(token.address, shares.address, vault.address, owner), (v) =>
        setFlows(v as PortfolioFlows),
      ),
      // Recorded loan write-downs (reads 0 until mark_default writes it — see state comment).
      read('pool defaults', () => vault.methods.total_value_of_defaults().simulate({ from: owner }), (s) =>
        setPoolDefaults(num(s)),
      ),
    ]);
  }, [shares, vault, token, accounts]);

  useEffect(() => {
    void refreshPool();
    // Poll while the screen is open: repayments land from the borrower side, so there is no local
    // tx event to hook — 8s keeps the price/liquidity current without hammering the node.
    const t = setInterval(() => void refreshPool(), 8_000);
    return () => clearInterval(t);
  }, [refreshPool]);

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
            <span style={{ color: T.text }}>${available.toLocaleString()} USDC available</span>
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
                ${Math.round(positionValue).toLocaleString()}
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
                {totalYieldEarned !== null
                  ? fmtSigned(totalYieldEarned)
                  : basisLoadedEmpty
                    ? '—'
                    : `+$${LENDER_POSITION.yieldEarned.toLocaleString()}`}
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
              value={
                liveApy !== null
                  ? `${liveApy.toFixed(1)}%`
                  : flows !== null
                    ? '—'
                    : `${LENDER_POSITION.netApy}%`
              }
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
              value={sharesOwned}
              sub={`${poolOwnershipPct.toFixed(poolOwnershipPct < 1 ? 2 : 0)}% of pool`}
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
            <Stat label="available to lend" value={fmtUsd(availableToLend)} sub="vault liquidity, live" />
            <Stat
              label="outstanding loans"
              value={fmtUsd(outstandingLoans)}
              sub={`${Math.round(utilisation)}% utilisation`}
            />
            <Stat label="total pool value" value={fmtUsd(totalPoolValue)} sub="liquid + loans" />
            <Stat
              label="LP shares"
              value={Math.round(lpSupply).toLocaleString('en-US')}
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
              <KV label="Shares owned" value={sharesOwned} big />
              <KV
                label="Cost basis"
                value={
                  liveCostBasis !== null
                    ? `$${Math.round(liveCostBasis).toLocaleString()}`
                    : basisLoadedEmpty
                      ? '—'
                      : `$${LENDER_POSITION.costBasis.toLocaleString()}`
                }
              />
              <KV
                label="Avg. purchase price"
                value={
                  avgPurchasePrice !== null
                    ? `$${avgPurchasePrice.toFixed(6)} / share`
                    : basisLoadedEmpty
                      ? '—'
                      : `$${LENDER_POSITION.avgPurchasePrice.toFixed(4)} / share`
                }
              />
              <KV
                label="Current share price"
                value={
                  sharePrice !== null
                    ? `$${sharePrice.toFixed(6)} / share`
                    : readFailed
                      ? '— (live read failed)'
                      : `$${currentSharePrice.toFixed(4)} / share`
                }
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
                {unrealisedYield !== null
                  ? `${unrealisedYield < 0 ? '−' : '+'}$${Math.abs(unrealisedYield).toLocaleString('en-US', { maximumFractionDigits: 2 })}`
                  : basisLoadedEmpty
                    ? '—'
                    : `+$${LENDER_POSITION.yieldEarned.toLocaleString()}`}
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
                value={
                  flows === null
                    ? `+$${LENDER_POSITION.earned30d.toLocaleString()}`
                    : earned30d !== null
                      ? fmtSigned(earned30d)
                      : '—'
                }
                sub={liveApy !== null ? `≈ ${liveApy.toFixed(1)}% APY` : flows !== null ? 'APY — needs ≥ 1h' : '≈ APY pending'}
              />
              {/* Pool-wide, from the vault's disbursement Transfer logs (vault → private borrower). */}
              <Stat
                label="loans funded"
                value={flows === null ? String(LENDER_POSITION.loansFunded) : String(flows.loansFunded)}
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
                value={poolDefaults === null ? '—' : fmtUsd(poolDefaults)}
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
