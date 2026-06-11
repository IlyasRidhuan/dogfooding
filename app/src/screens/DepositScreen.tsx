import { useCallback, useEffect, useMemo, useState } from 'react';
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
import { fmtAddr } from '@/data/loans';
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

const fmtUsd = (n: number) => `$${n.toLocaleString('en-US')}`;
const fmtSharesInt = (n: number) => Math.round(n).toLocaleString('en-US');

export function DepositScreen() {
  const nav = useNavigate();
  const {accounts, wallet, token, shares, vault} = useAztec();
  const { state: proving, run: runProving, close: closeProving } = useProvingFlow();
  const [selectedIdx, setSelectedIdx] = useState<number | null>(2); // $50,000 default

  // Live vault/position reads (fall back to fixtures until loaded). Shares + amounts are whole units.
  const [lenderBal, setLenderBal] = useState<number | null>(null);
  const [sharePrice, setSharePrice] = useState<number | null>(null);
  const [sharesOwned, setSharesOwned] = useState<number | null>(null);
  const [poolAssets, setPoolAssets] = useState<number | null>(null);
  const [poolLoans, setPoolLoans] = useState<number | null>(null);
  const [shareSupply, setShareSupply] = useState<number | null>(null);
  // True once any live read has failed — keeps fixture values from silently passing as live data.
  const [readFailed, setReadFailed] = useState(false);

  // Named fetcher so the reads re-run after a deposit (the deposit moves price, supply and both
  // balances) and on a poll while the screen is open. Reads fail independently and get logged
  // instead of one rejection silently wiping the whole batch.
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
      read('wallet balance', () => token.methods.balance_of_public(owner).simulate({ from: owner }), (s) =>
        setLenderBal(num(s)),
      ),
      // share price = assets per share; convert_to_assets truncates, so probe with 1e9 shares —
      // a 1e6 probe rounds away the ~1e-5 price moves a single small repayment produces.
      read('share price', () => vault.methods.convert_to_assets(1_000_000_000n).simulate({ from: owner }), (s) =>
        setSharePrice(num(s) / 1_000_000_000),
      ),
      read('shares owned', () => shares.methods.balance_of_public(owner).simulate({ from: owner }), (s) =>
        setSharesOwned(num(s)),
      ),
      read('total assets', () => vault.methods.total_assets().simulate({ from: owner }), (s) =>
        setPoolAssets(num(s)),
      ),
      read('loans outstanding', () => vault.methods.total_value_of_loans().simulate({ from: owner }), (s) =>
        setPoolLoans(num(s)),
      ),
      read('share supply', () => shares.methods.total_supply().simulate({ from: owner }), (s) =>
        setShareSupply(num(s)),
      ),
    ]);
  }, [token, shares, vault, accounts]);

  useEffect(() => {
    void refreshPool();
    const t = setInterval(() => void refreshPool(), 8_000);
    return () => clearInterval(t);
  }, [refreshPool]);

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
    const sharesBefore = sharesOwned ?? 0;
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
      // The tx is mined by the time runProving resolves (the flow awaits the receipt), so this
      // re-read picks up the post-deposit price/supply/balances immediately.
      await refreshPool();
      // What was ACTUALLY minted (the contract rounds down at execution-time price): freeze the
      // displayed "shares purchased" on the balance delta so the polled price can't drift it.
      const after = await shares.methods.balance_of_public(lender).simulate({ from: lender });
      const afterShares = Number((after as { result?: unknown }).result ?? after);
      setPurchasedActual(Math.max(0, afterShares - sharesBefore));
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
                {fmtUsd(poolSize)}
              </div>
            </div>
            <Stat
              label="share price"
              value={`$${livePrice.toFixed(6)}`}
              sub={readFailed ? 'live read failed — demo data' : 'NAV, live'}
            />
            <Stat label="net APY" value={`${POOL.netApy}%`} sub="trailing 30d" />
            <Stat label="utilisation" value={`${Math.round(utilisation)}%`} sub={`${fmtUsd(poolLoans ?? 0)} lent`} />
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
