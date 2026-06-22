import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { T, F } from '@/tokens';
import { fpcProfile, fpcSend } from '@/aztec/fpc/feePayment';
import {
  Chrome,
  GhostBtn,
  KV,
  PrimaryBtn,
  ProvingModal,
  SectionOpener,
  Stat,
} from '@/components';
import { fmtAddr } from '@/data/loans';
import { usdToBaseUnits, baseUnitsToUsd } from '@/data/money';
import { fetchPortfolioFlows, type PortfolioFlows } from '@/data/shareCostBasis';
import { useAztec } from '@/aztec/AztecProvider';
import { useProvingFlow } from '@/aztec/useProvingFlow';
import { Fr } from '@aztec/aztec.js/fields';
import { SetPublicAuthwitContractInteraction } from '@aztec/aztec.js/authorization';

/* Withdraw: convert pool shares back to USDC via the vault's redeem_public_to_public.
 *
 * Mirrors DepositScreen mechanically: the vault burns the lender's shares (shares token
 * burn_public, #[authorize_once] -> public authwit with the vault as caller) and pays assets from
 * its PUBLIC balance. The catch specific to this lending vault: a position's VALUE includes
 * principal currently out on loan (total_assets = liquid + total_value_of_loans), but redemption
 * pays from the liquid balance only — so the withdrawable maximum is capped by vault liquidity,
 * and the locked remainder frees up as borrowers repay. The contract's max_withdraw does NOT
 * apply this cap (a too-large redeem reverts inside the token transfer), so the cap lives here.
 */

const fmtUsd = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;

// Percent-of-position presets; 'Max' is appended from the liquidity-capped maximum.
const PRESET_PCTS = [25, 50, 75] as const;

export function WithdrawScreen() {
  const nav = useNavigate();
  const { accounts, wallet, token, shares, vault } = useAztec();
  const { state: proving, run: runProving, close: closeProving } = useProvingFlow();
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null);

  // Live reads (same per-read pattern as the other pool screens).
  const [sharesOwned, setSharesOwned] = useState<number | null>(null);
  const [sharePrice, setSharePrice] = useState<number | null>(null);
  const [vaultLiquid, setVaultLiquid] = useState<number | null>(null);
  const [flows, setFlows] = useState<PortfolioFlows | null>(null);
  const [readFailed, setReadFailed] = useState(false);

  const refresh = useCallback(async () => {
    const owner = accounts.lender.address;
    const num = (s: unknown) => Number((s as { result?: unknown }).result ?? s);
    const read = async (label: string, sim: () => Promise<unknown>, apply: (v: unknown) => void) => {
      try {
        apply(await sim());
      } catch (e) {
        console.warn(`withdraw read failed: ${label}`, e);
        setReadFailed(true);
      }
    };
    await Promise.all([
      // Share COUNT ÷10^4 to display shares (1 display share = 10^4 raw ≈ $1 at par); all the
      // derivations below then come out in dollars / display-shares. burnAmount converts back to raw.
      read('shares owned', () => shares.methods.balance_of_public(owner).simulate({ from: owner }), (s) =>
        setSharesOwned(baseUnitsToUsd(num(s))),
      ),
      // Share price stays raw (base-units-of-assets per share ≈ 1); display shares × this = dollars.
      // 1e9 probe for ~1e-9 price granularity (matches the other pool screens).
      read('share price', () => vault.methods.convert_to_assets(1_000_000_000n).simulate({ from: owner }), (s) =>
        setSharePrice(num(s) / 1_000_000_000),
      ),
      // The vault's liquid USDC (4dp base units) -> dollars; the hard ceiling on a redemption.
      read('vault liquidity', () => token.methods.balance_of_public(vault.address).simulate({ from: owner }), (s) =>
        setVaultLiquid(baseUnitsToUsd(num(s))),
      ),
      read('portfolio flows', () => fetchPortfolioFlows(token.address, shares.address, vault.address, owner), (v) =>
        setFlows(v as PortfolioFlows),
      ),
    ]);
  }, [shares, vault, token, accounts]);

  useEffect(() => {
    void refresh();
    const t = setInterval(() => void refresh(), 8_000);
    return () => clearInterval(t);
  }, [refresh]);

  const price = sharePrice ?? 1;
  const owned = sharesOwned ?? 0;
  const liquid = vaultLiquid ?? 0;
  const loaded = sharesOwned !== null && sharePrice !== null && vaultLiquid !== null;

  const positionValue = owned * price;
  // The liquidity cap: you can't redeem more than the vault can pay right now.
  const maxWithdrawable = Math.min(positionValue, liquid);
  const lockedInLoans = Math.max(0, positionValue - liquid);

  const presets = useMemo(
    () => [
      ...PRESET_PCTS.map((pct) => ({
        label: `${pct}%`,
        amount: Math.min(Math.floor((positionValue * pct) / 100), maxWithdrawable),
      })),
      { label: 'Max', amount: Math.floor(maxWithdrawable) },
    ],
    [positionValue, maxWithdrawable],
  );
  const amount = selectedIdx === null ? 0 : presets[selectedIdx]!.amount;

  // Shares to burn for the requested USDC amount; the contract recomputes assets at execution
  // (round-down, pool-favoring), so the received amount can differ by under a unit.
  const sharesToBurn = price > 0 ? Math.min(Math.round(amount / price), owned) : 0;
  const assetsOut = sharesToBurn * price;
  const remainingShares = owned - sharesToBurn;
  const remainingValue = remainingShares * price;
  // Realized P&L on the redeemed slice, against the log-reconstructed average purchase price.
  const avgPrice = flows && flows.totalSharesIn > 0 ? flows.avgPrice : null;
  const realizedGain = avgPrice !== null ? (price - avgPrice) * sharesToBurn : null;

  const togglePreset = (i: number) => setSelectedIdx((prev) => (prev === i ? null : i));

  const withdrawFromPool = async () => {
    if (sharesToBurn <= 0) return;
    const lender = accounts.lender.address;
    // sharesToBurn is a DISPLAY share count (÷10^4); the contract burns RAW shares, so ×10^4 back.
    const burnAmount = usdToBaseUnits(sharesToBurn);
    const nonce = Fr.random();

    // The shares token's burn_public is #[authorize_once], and the vault is the caller — so the
    // lender sets a public authwit for this exact burn first (same pattern as the deposit's pull).
    const burn = shares.methods.burn_public(lender, burnAmount, nonce);
    const setAuthwit = await SetPublicAuthwitContractInteraction.create(
      wallet,
      lender,
      { caller: vault.address, action: burn },
      true,
    );
    // Burn-then-transfer happens inside the vault (ARC-403 ordering); assets land public.
    const redeem = vault.methods.redeem_public_to_public(lender, lender, burnAmount, nonce);

    // AVM L2/DA gas for a public op lives on the raw simulation's gasUsed.publicGas (the
    // interaction-level simulate only exposes a padded total). Same pattern as DepositScreen.
    const publicGasOf = async (interaction: { request: () => Promise<unknown> }) => {
      const payload = await interaction.request();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const sim: any = await wallet.simulateTx(payload as any, { from: lender });
      const pub = sim?.gasUsed?.publicGas;
      return { gasUsed: { publicGas: { l2Gas: pub?.l2Gas, daGas: pub?.daGas } } };
    };

    const profileOpts = { profileMode: 'full', skipProofGeneration: true } as const;
    try {
      await runProving(`Withdrawing ${fmtUsd(assetsOut)}`, [
        {
          label: 'Authorize share burn',
          visibility: 'public',
          profile: () => setAuthwit.profile(profileOpts),
          estimateGas: () => publicGasOf(setAuthwit),
          send: () => setAuthwit.send(),
        },
        {
          label: 'Redeem from pool',
          visibility: 'public', // redeem_public_to_public runs in the AVM
          profile: () => fpcProfile(redeem, lender, profileOpts),
          estimateGas: () => publicGasOf(redeem),
          send: () => fpcSend(redeem, lender),
        },
      ]);
      // Mined by the time runProving resolves — re-read so the screen shows post-state.
      await refresh();
    } catch {
      // surfaced in the modal; stay on the page
    }
  };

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
              Sell pool shares.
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
              your position
            </span>
            <br />
            <span style={{ fontFamily: F.mono, fontSize: 12, color: T.text, letterSpacing: '0.02em' }}>
              {fmtAddr(accounts.lender.address.toString())}
            </span>
            <br />
            <span style={{ color: T.text }}>
              {loaded ? `${owned.toLocaleString()} shares · ${fmtUsd(positionValue)}` : 'loading…'}
            </span>
          </div>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <SectionOpener label="Withdrawable now" />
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
                available to withdraw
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
                {loaded ? fmtUsd(maxWithdrawable) : '—'}
              </div>
            </div>
            <Stat
              label="share price"
              value={`$${price.toFixed(6)}`}
              sub={readFailed ? 'live read failed — demo data' : 'NAV, live'}
            />
            <Stat label="vault liquidity" value={loaded ? fmtUsd(liquid) : '—'} sub="pays withdrawals" />
            <Stat
              label="locked in loans"
              value={loaded ? fmtUsd(lockedInLoans) : '—'}
              sub="frees up as repayments land"
            />
          </div>
          {loaded && lockedInLoans > 0 && (
            <div
              style={{
                fontFamily: F.mono,
                fontSize: 10,
                color: T.stone,
                letterSpacing: '0.06em',
              }}
            >
              {fmtUsd(liquid)} is liquid right now · {fmtUsd(lockedInLoans)} of your position is out in
              active loans and becomes withdrawable as borrowers repay
            </div>
          )}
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
            <div style={{ marginTop: 14, display: 'flex', gap: 8 }}>
              {presets.map((p, i) => {
                const active = i === selectedIdx;
                const disabled = !loaded || p.amount <= 0;
                return (
                  <button
                    key={p.label}
                    type="button"
                    disabled={disabled}
                    onClick={() => !disabled && togglePreset(i)}
                    style={{
                      flex: 1,
                      padding: '12px 10px',
                      border: `1px solid ${active ? T.text : T.rule}`,
                      background: active ? T.statusBg : 'transparent',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 4,
                      cursor: disabled ? 'not-allowed' : 'pointer',
                      opacity: disabled ? 0.4 : 1,
                      textAlign: 'left',
                      font: 'inherit',
                    }}
                  >
                    <span style={{ fontFamily: F.sans, fontSize: 13, fontWeight: 500, color: T.text }}>
                      {p.label}
                    </span>
                    <span style={{ fontFamily: F.mono, fontSize: 10, color: T.stone, letterSpacing: '0.04em' }}>
                      {fmtUsd(p.amount)}
                    </span>
                  </button>
                );
              })}
            </div>

            <div style={{ marginTop: 16 }}>
              <div
                style={{
                  fontFamily: F.mono,
                  fontSize: 10,
                  color: T.stone,
                  letterSpacing: '0.10em',
                  textTransform: 'uppercase',
                }}
              >
                you receive
              </div>
              <div
                style={{
                  fontFamily: F.serif,
                  fontSize: 72,
                  fontWeight: 300,
                  letterSpacing: '-0.05em',
                  lineHeight: 0.9,
                  marginTop: 2,
                  color: T.text,
                }}
              >
                {fmtUsd(assetsOut)}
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
                USDC · burns {sharesToBurn.toLocaleString()} shares at ${price.toFixed(6)} / share
              </div>
            </div>

            <div style={{ height: 1, background: T.rule, margin: '14px 0' }} />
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
              <span style={{ color: T.stone }}>Realized gain</span>
              <span style={{ fontFamily: F.mono, fontSize: 13, color: T.accent }}>
                {realizedGain !== null && sharesToBurn > 0
                  ? `${realizedGain < 0 ? '−' : '+'}$${Math.abs(realizedGain).toLocaleString('en-US', { maximumFractionDigits: 2 })} vs avg purchase`
                  : '—'}
              </span>
              <span style={{ color: T.stone }}>Network fee</span>
              <span style={{ fontFamily: F.mono, fontSize: 13, color: T.text }}>$0.00</span>
              <span style={{ color: T.stone }}>To</span>
              <span style={{ fontFamily: F.mono, fontSize: 12, color: T.text }}>
                {fmtAddr(accounts.lender.address.toString())} · public balance
              </span>
            </div>
            <div style={{ marginTop: 18, display: 'flex', gap: 8, alignItems: 'center' }}>
              <PrimaryBtn onClick={withdrawFromPool} disabled={!loaded || sharesToBurn <= 0}>
                Sign &amp; withdraw
              </PrimaryBtn>
              <GhostBtn onClick={() => nav('/pool')}>Cancel</GhostBtn>
              {(!loaded || sharesToBurn <= 0) && (
                <span style={{ fontFamily: F.mono, fontSize: 10, color: T.stone, letterSpacing: '0.04em' }}>
                  {!loaded
                    ? 'loading position…'
                    : owned === 0
                      ? 'no shares to withdraw — this account has not deposited yet'
                      : amount <= 0
                        ? 'select an amount above'
                        : 'amount too small to redeem a whole share'}
                </span>
              )}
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
              <KV label="Remaining shares" value={remainingShares.toLocaleString()} big />
              <KV label="Remaining value" value={fmtUsd(remainingValue)} />
              <KV
                label="Avg. purchase price"
                value={avgPrice !== null ? `$${avgPrice.toFixed(6)} / share` : '—'}
              />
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
              The pool recomputes your payout at execution (rounded down, in the pool's favor) — the
              received amount can differ from this quote by under $1. Repayments landing in the
              meantime only raise the share price.
            </div>
          </div>
        </div>
      </div>
    </Chrome>
  );
}
