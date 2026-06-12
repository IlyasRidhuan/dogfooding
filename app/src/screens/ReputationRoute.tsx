import { Chrome } from '@/components';
import { R1BarsScore } from './R1BarsScore';
import { R2Portfolio } from './R2Portfolio';
import { R3NextTier } from './R3NextTier';

/* Reputation page — frames the standalone viz panels inside Chrome
 * so the borrower nav remains navigable. The panels themselves are
 * unchanged from their 460×560 specifications. */
export function ReputationRoute() {
  return (
    <Chrome tab="UNRUGD — your credit score" url="unrugd.xyz/credit-score" navActive="reputation">
      <div
        style={{
          padding: '24px 48px',
          display: 'flex',
          gap: 28,
          flexWrap: 'wrap',
          justifyContent: 'flex-start',
          alignItems: 'flex-start',
        }}
      >
        <R1BarsScore />
        <R2Portfolio />
        <R3NextTier />
      </div>
    </Chrome>
  );
}
