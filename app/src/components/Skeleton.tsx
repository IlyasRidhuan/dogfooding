import type { CSSProperties } from 'react';
import { T } from '@/tokens';

/* Loading placeholder block — shown while a cached resource is on its FIRST load (no data yet),
 * in place of flashing fixture data. The shimmer keyframes live in styles/global.css
 * (`unrugd-skeleton`); colours come from the theme so it reads as part of the broadsheet. */
export interface SkeletonProps {
  width?: number | string;
  height?: number | string;
  /** Box corner radius. The design language is mostly square, so default 0. */
  radius?: number;
  style?: CSSProperties;
}

export function Skeleton({ width = '100%', height = 14, radius = 0, style }: SkeletonProps) {
  return (
    <span
      aria-hidden
      style={{
        display: 'inline-block',
        width,
        height,
        borderRadius: radius,
        // Two-stop sweep over the card colour; animated via background-position (see global.css).
        background: `linear-gradient(90deg, ${T.cardBg} 0%, ${T.ruleSoft} 50%, ${T.cardBg} 100%)`,
        backgroundSize: '200% 100%',
        animation: 'unrugd-skeleton 1.3s ease-in-out infinite',
        ...style,
      }}
    />
  );
}

/* A right-aligned number/value placeholder, sized to a serif/mono figure. Convenience wrapper so
 * screens can drop `<SkeletonText w={120} h={40} />` where a live figure will land. */
export function SkeletonText({ w = 120, h = 16 }: { w?: number | string; h?: number }) {
  return <Skeleton width={w} height={h} />;
}
