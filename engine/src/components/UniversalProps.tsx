import React from 'react';
import { Img, interpolate, staticFile } from 'remotion';
import { FONT_MONO, FONT_SANS, FONT_SERIF, PropType, THEME } from '../data/storyData';
import {
  beatProgress,
  easeOutBack,
  easeOutCubic,
  getBeatPulse,
  getHitAccent,
  getShockwaveProgress,
} from '../utils/beatSync';

export interface PropRenderContext {
  propType: PropType;
  propData: Record<string, any>;
  localFrame: number;
  globalFrame: number;
  sceneStart: number;
  durationInFrames: number;
  subKicks: number[];
  isPortrait: boolean;
}

const cardSurface = (borderColor?: string): React.CSSProperties => ({
  backgroundColor: THEME.isLight ? 'rgba(255, 251, 242, 0.94)' : 'rgba(13, 21, 34, 0.90)',
  border: `2px solid ${borderColor || THEME.borderSubtle}`,
  borderRadius: 20,
  boxShadow: THEME.isLight ? '0 18px 42px rgba(80,50,20,0.16)' : '0 22px 54px rgba(0,0,0,0.52)',
});

function kickAt(subKicks: number[], sceneStart: number, idx: number, fallbackOffset: number): number {
  if (Array.isArray(subKicks) && subKicks[idx] !== undefined) return subKicks[idx];
  return sceneStart + fallbackOffset;
}

/* 1. Hero Contrast Dual Cards */
const HeroContrastProp: React.FC<PropRenderContext> = ({
  propData,
  localFrame,
  globalFrame,
  sceneStart,
  subKicks,
  isPortrait,
}) => {
  const pulse = getBeatPulse(globalFrame, 12);
  const k1 = kickAt(subKicks, sceneStart, 0, 20);
  const k2 = kickAt(subKicks, sceneStart, 1, 56);
  const leftP = easeOutBack(Math.min(1, localFrame / 18));
  const rightP = easeOutBack(beatProgress(globalFrame, k1, 18));
  const sw = getShockwaveProgress(globalFrame, [k1, k2], 28);

  return (
    <div
      style={{
        width: isPortrait ? 940 : 1240,
        display: 'flex',
        flexDirection: isPortrait ? 'column' : 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: isPortrait ? 24 : 34,
        position: 'relative',
      }}
    >
      <div
        style={{
          ...cardSurface(THEME.crimson),
          flex: 1,
          width: isPortrait ? '100%' : undefined,
          padding: isPortrait ? '28px 30px' : '34px 32px',
          transform: `translateY(${((1 - leftP) * 32).toFixed(1)}px) scale(${(0.92 + leftP * 0.08).toFixed(3)})`,
          opacity: Math.min(1, leftP * 1.4),
        }}
      >
        <div style={{ fontFamily: FONT_MONO, fontSize: 15, fontWeight: 800, color: THEME.crimson, letterSpacing: 1.5 }}>
          {propData.leftTag || '至暗低谷'}
        </div>
        <div
          style={{
            fontFamily: FONT_SERIF,
            fontSize: isPortrait ? 64 : 68,
            fontWeight: 900,
            color: THEME.crimson,
            margin: '10px 0 8px',
            lineHeight: 1.08,
          }}
        >
          {propData.leftBig || '30天'}
        </div>
        <div style={{ fontFamily: FONT_SANS, fontSize: 23, color: THEME.inkMuted, lineHeight: 1.4 }}>
          {propData.leftDesc}
        </div>
      </div>

      <div
        style={{
          width: 78,
          height: 78,
          borderRadius: '50%',
          backgroundColor: THEME.amber,
          color: '#070b12',
          fontFamily: FONT_MONO,
          fontSize: 22,
          fontWeight: 900,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexShrink: 0,
          transform: `scale(${(1 + pulse * 0.16).toFixed(3)})`,
          boxShadow: `0 0 ${20 + Math.round(pulse * 22)}px ${THEME.amber}`,
          position: 'relative',
        }}
      >
        VS
        {sw >= 0 && (
          <div
            style={{
              position: 'absolute',
              inset: -Math.round(sw * 46),
              borderRadius: '50%',
              border: `3px solid ${THEME.gold}`,
              opacity: 1 - sw,
              pointerEvents: 'none',
            }}
          />
        )}
      </div>

      <div
        style={{
          ...cardSurface(THEME.emerald),
          flex: 1,
          width: isPortrait ? '100%' : undefined,
          padding: isPortrait ? '28px 30px' : '34px 32px',
          transform: `translateY(${((1 - rightP) * 32).toFixed(1)}px) scale(${(0.92 + rightP * 0.08 + pulse * 0.02).toFixed(3)})`,
          opacity: Math.max(0.15, Math.min(1, rightP * 1.4)),
        }}
      >
        <div style={{ fontFamily: FONT_MONO, fontSize: 15, fontWeight: 800, color: THEME.emerald, letterSpacing: 1.5 }}>
          {propData.rightTag || '终局逆袭'}
        </div>
        <div
          style={{
            fontFamily: FONT_SERIF,
            fontSize: isPortrait ? 64 : 68,
            fontWeight: 900,
            color: THEME.gold,
            margin: '10px 0 8px',
            lineHeight: 1.08,
          }}
        >
          {propData.rightBig || '100倍+'}
        </div>
        <div style={{ fontFamily: FONT_SANS, fontSize: 23, color: THEME.inkLight, lineHeight: 1.4 }}>
          {propData.rightDesc}
        </div>
      </div>
    </div>
  );
};

/* 2. 3D Flipping Ledger Book */
const FlippingBookProp: React.FC<PropRenderContext> = ({
  propData,
  localFrame,
  globalFrame,
  sceneStart,
  subKicks,
  isPortrait,
}) => {
  const pages = Array.isArray(propData.pages) && propData.pages.length > 0 ? propData.pages : [{}];
  const turnFrame = kickAt(subKicks, sceneStart, 0, 56);
  const turnDur = 30;
  let spreadIdx = 0;
  let turnP = 0;
  if (pages.length > 1) {
    if (globalFrame >= turnFrame + turnDur) {
      spreadIdx = 1;
    } else if (globalFrame >= turnFrame) {
      turnP = easeOutCubic((globalFrame - turnFrame) / turnDur);
    }
  }
  const cur = pages[spreadIdx] || pages[0];
  const next = pages[Math.min(pages.length - 1, spreadIdx + 1)];
  const enter = easeOutCubic(Math.min(1, localFrame / 16));
  const highlightW = Math.round(easeOutCubic(Math.min(1, localFrame / 42)) * 100);
  const width = isPortrait ? 920 : 1080;
  const height = isPortrait ? 460 : 410;

  return (
    <div
      style={{
        width,
        height,
        perspective: 1600,
        transform: `translateY(${((1 - enter) * 28).toFixed(1)}px)`,
        opacity: enter,
      }}
    >
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'grid',
          gridTemplateColumns: '1fr 1fr',
          borderRadius: 18,
          overflow: 'hidden',
          border: `3px solid ${THEME.amber}`,
          backgroundColor: '#f6eedc',
          color: '#1c1917',
          boxShadow: '0 26px 60px rgba(0,0,0,0.48)',
          position: 'relative',
        }}
      >
        {/* Left Page */}
        <div style={{ padding: isPortrait ? '28px 26px' : '32px 36px', borderRight: '2px solid rgba(120,53,15,0.22)', display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
          <div>
            <div style={{ fontFamily: FONT_MONO, fontSize: 13, fontWeight: 800, color: '#991b1b', letterSpacing: 1.4 }}>
              {propData.bookTitle || 'LEDGER'} · {cur.leftTag || '危机现场'}
            </div>
            <div style={{ marginTop: 18, display: 'flex', flexDirection: 'column', gap: 14 }}>
              {(cur.leftLines || []).map((ln: string, i: number) => (
                <div key={i} style={{ fontFamily: FONT_SERIF, fontSize: isPortrait ? 25 : 27, fontWeight: 700, lineHeight: 1.38 }}>
                  • {ln}
                </div>
              ))}
            </div>
          </div>
          <div style={{ alignSelf: 'flex-start', padding: '6px 14px', borderRadius: 8, backgroundColor: '#b91c1c', color: '#fff', fontFamily: FONT_MONO, fontSize: 14, fontWeight: 800 }}>
            {cur.leftBadge || 'RED ALERT'}
          </div>
        </div>

        {/* Right Page (or underlying next page during flip) */}
        <div style={{ padding: isPortrait ? '28px 26px' : '32px 36px', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', position: 'relative' }}>
          <div>
            <div style={{ fontFamily: FONT_MONO, fontSize: 13, fontWeight: 800, color: '#15803d', letterSpacing: 1.4 }}>
              {(turnP > 0.5 ? next : cur).rightTag || '破局动作'}
            </div>
            <div style={{ marginTop: 18, display: 'flex', flexDirection: 'column', gap: 14 }}>
              {((turnP > 0.5 ? next : cur).rightLines || []).map((ln: string, i: number) => (
                <div key={i} style={{ fontFamily: FONT_SERIF, fontSize: isPortrait ? 25 : 27, fontWeight: 700, lineHeight: 1.38 }}>
                  ✓ {ln}
                </div>
              ))}
            </div>
          </div>
          <div style={{ position: 'relative', display: 'inline-block', alignSelf: 'flex-start', padding: '8px 16px', borderRadius: 8, backgroundColor: 'rgba(21,128,61,0.12)', border: '1.5px solid #15803d', fontFamily: FONT_SERIF, fontSize: 22, fontWeight: 900, color: '#15803d' }}>
            <div style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: `${highlightW}%`, backgroundColor: 'rgba(245,176,107,0.28)', borderRadius: 6 }} />
            <span style={{ position: 'relative' }}>{(turnP > 0.5 ? next : cur).rightHighlight || '逆势翻盘'}</span>
          </div>

          {turnP > 0 && turnP < 1 && (
            <div
              style={{
                position: 'absolute',
                inset: 0,
                backgroundColor: '#efe2c7',
                transformOrigin: 'left center',
                transform: `rotateY(${(-turnP * 180).toFixed(1)}deg)`,
                boxShadow: '-12px 0 30px rgba(0,0,0,0.22)',
                backfaceVisibility: 'hidden',
              }}
            />
          )}
        </div>
      </div>
    </div>
  );
};

/* 3. Animated K-Line Chart */
const KLineChartProp: React.FC<PropRenderContext> = ({
  propData,
  localFrame,
  globalFrame,
  sceneStart,
  subKicks,
  isPortrait,
}) => {
  const pts: number[] = Array.isArray(propData.points) && propData.points.length >= 4 ? propData.points : [75, 45, 18, 12, 38, 70, 96];
  const w = isPortrait ? 900 : 1140;
  const h = isPortrait ? 450 : 390;
  const padX = 68;
  const padY = 58;
  const plotW = w - padX * 2;
  const plotH = h - padY * 2;
  const pulse = getBeatPulse(globalFrame, 12);
  const progress = easeOutCubic(Math.min(1, localFrame / 58));

  const coords = pts.map((val, i) => {
    const x = padX + (i / Math.max(1, pts.length - 1)) * plotW;
    const y = padY + (1 - Math.max(5, Math.min(100, val)) / 100) * plotH;
    return { x, y, val };
  });

  const minIdx = coords.reduce((best, c, i) => (c.val < coords[best].val ? i : best), 0);
  const visibleCount = Math.max(2, Math.ceil(progress * coords.length));
  const polyPoints = coords.slice(0, visibleCount).map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');
  const hitGlow = getHitAccent(globalFrame, subKicks, 14);

  return (
    <div style={{ ...cardSurface(THEME.borderSubtle), width: w, padding: '22px 26px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
        <span style={{ fontFamily: FONT_MONO, fontSize: 16, fontWeight: 800, color: THEME.inkMuted }}>
          {propData.ticker || 'TREND · K-LINE'}
        </span>
        <span
          style={{
            padding: '5px 14px',
            borderRadius: 999,
            backgroundColor: `${THEME.emerald}22`,
            border: `1.5px solid ${THEME.emerald}`,
            color: THEME.emerald,
            fontFamily: FONT_MONO,
            fontSize: 16,
            fontWeight: 900,
            transform: `scale(${(1 + pulse * 0.08).toFixed(3)})`,
          }}
        >
          {propData.resultStat || '+320%'}
        </span>
      </div>
      <svg width={w - 52} height={h - 60} viewBox={`0 0 ${w} ${h}`}>
        {[0.2, 0.5, 0.8].map((r, i) => (
          <line key={i} x1={padX} y1={padY + plotH * r} x2={w - padX} y2={padY + plotH * r} stroke={THEME.inkMuted} strokeOpacity={0.18} strokeDasharray="6 6" />
        ))}
        <polyline fill="none" stroke={THEME.gold} strokeWidth={6} strokeLinecap="round" strokeLinejoin="round" points={polyPoints} />
        {coords.slice(0, visibleCount).map((c, i) => {
          const isLow = i === minIdx;
          const isLast = i === coords.length - 1;
          const col = isLow ? THEME.crimson : isLast ? THEME.emerald : THEME.amberBright;
          return (
            <g key={i}>
              <circle cx={c.x} cy={c.y} r={isLast ? 11 + hitGlow * 5 : 8} fill={col} />
              {isLow && (
                <text x={c.x} y={c.y + 28} textAnchor="middle" fill={THEME.crimson} fontSize={18} fontWeight="bold" fontFamily={FONT_SANS}>
                  {propData.crashLabel || '低谷'}
                </text>
              )}
              {isLast && (
                <text x={c.x - 16} y={c.y - 20} textAnchor="end" fill={THEME.emerald} fontSize={20} fontWeight="bold" fontFamily={FONT_SANS}>
                  {propData.rallyLabel || '拐点爆发'}
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
};

/* 4. Vintage Newspaper Clip + Stamp Slam */
const NewspaperClipProp: React.FC<PropRenderContext> = ({
  propData,
  localFrame,
  globalFrame,
  sceneStart,
  subKicks,
  isPortrait,
}) => {
  const enter = easeOutCubic(Math.min(1, localFrame / 16));
  const stampFrame = kickAt(subKicks, sceneStart, 0, 26);
  const stampP = easeOutBack(beatProgress(globalFrame, stampFrame, 12));
  const sw = getShockwaveProgress(globalFrame, [stampFrame], 26);

  return (
    <div
      style={{
        width: isPortrait ? 910 : 1040,
        padding: isPortrait ? '34px 36px' : '36px 46px',
        backgroundColor: '#f4ead2',
        color: '#1c1917',
        borderRadius: 12,
        border: '3px solid #78350f',
        boxShadow: '0 26px 60px rgba(0,0,0,0.48)',
        transform: `rotate(${((1 - enter) * -3 - 0.8).toFixed(2)}deg) translateY(${((1 - enter) * 40).toFixed(1)}px)`,
        opacity: enter,
        position: 'relative',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', borderBottom: '3px double #44403c', paddingBottom: 10, marginBottom: 18 }}>
        <span style={{ fontFamily: FONT_SERIF, fontSize: 22, fontWeight: 900, letterSpacing: 2 }}>
          {propData.masthead || 'THE BUSINESS CHRONICLE'}
        </span>
        <span style={{ fontFamily: FONT_MONO, fontSize: 16, fontWeight: 700, color: '#78350f' }}>
          {propData.issueDate || 'ARCHIVE'}
        </span>
      </div>
      <div style={{ fontFamily: FONT_SERIF, fontSize: isPortrait ? 44 : 46, fontWeight: 900, lineHeight: 1.24, marginBottom: 14 }}>
        {propData.clipHeadline}
      </div>
      <div style={{ fontFamily: FONT_SANS, fontSize: isPortrait ? 25 : 24, lineHeight: 1.5, color: '#44403c', maxWidth: '88%' }}>
        {propData.leadParagraph}
      </div>
      {stampP > 0 && (
        <div
          style={{
            position: 'absolute',
            right: 40,
            bottom: 30,
            padding: '10px 22px',
            border: '5px solid #b91c1c',
            borderRadius: 10,
            color: '#b91c1c',
            fontFamily: FONT_SERIF,
            fontSize: 28,
            fontWeight: 900,
            transform: `rotate(-11deg) scale(${(2.2 - stampP * 1.2).toFixed(3)})`,
            opacity: Math.min(1, stampP * 1.4),
            backgroundColor: 'rgba(244,234,210,0.88)',
          }}
        >
          {propData.stampText || '历史转折点'}
          {sw >= 0 && (
            <div style={{ position: 'absolute', inset: -Math.round(sw * 36), borderRadius: 14, border: '3px solid #b91c1c', opacity: 1 - sw }} />
          )}
        </div>
      )}
    </div>
  );
};

/* 5. Countdown Cash Cliff */
const CountdownCliffProp: React.FC<PropRenderContext> = ({
  propData,
  localFrame,
  globalFrame,
  sceneStart,
  subKicks,
  isPortrait,
}) => {
  const pulse = getBeatPulse(globalFrame, 10);
  const enter = easeOutCubic(Math.min(1, localFrame / 15));
  const pct = Math.max(5, Math.min(95, Number(propData.dangerPct) || 14));
  const bullets: string[] = Array.isArray(propData.bullets) ? propData.bullets : [];

  return (
    <div style={{ ...cardSurface(THEME.crimson), width: isPortrait ? 910 : 1080, padding: '30px 36px', opacity: enter }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
        <span style={{ fontFamily: FONT_MONO, fontSize: 17, fontWeight: 800, color: THEME.crimson }}>
          ⚠ {propData.meterTitle || '红线倒计时'}
        </span>
        <span style={{ fontFamily: FONT_MONO, fontSize: 38, fontWeight: 900, color: THEME.gold, transform: `scale(${(1 + pulse * 0.1).toFixed(3)})` }}>
          {propData.bigValue || '30 天'}
        </span>
      </div>
      <div style={{ height: 22, borderRadius: 999, backgroundColor: 'rgba(224,79,79,0.16)', overflow: 'hidden', border: `1px solid ${THEME.crimson}` }}>
        <div
          style={{
            height: '100%',
            width: `${(pct * enter).toFixed(1)}%`,
            background: `linear-gradient(90deg, ${THEME.crimson}, ${THEME.amber})`,
            borderRadius: 999,
          }}
        />
      </div>
      <div style={{ marginTop: 22, display: 'flex', flexDirection: 'column', gap: 12 }}>
        {bullets.map((b, i) => {
          const p = easeOutBack(beatProgress(globalFrame, kickAt(subKicks, sceneStart, i, 18 + i * 24), 14));
          return (
            <div
              key={i}
              style={{
                padding: '12px 18px',
                borderRadius: 12,
                backgroundColor: THEME.isLight ? 'rgba(185,28,28,0.08)' : 'rgba(224,79,79,0.12)',
                borderLeft: `5px solid ${THEME.crimson}`,
                fontFamily: FONT_SANS,
                fontSize: 23,
                fontWeight: 700,
                color: THEME.inkLight,
                transform: `translateX(${((1 - p) * 28).toFixed(1)}px)`,
                opacity: Math.max(0.15, p),
              }}
            >
              {b}
            </div>
          );
        })}
      </div>
    </div>
  );
};

/* 6. Versus Clash */
const VersusClashProp: React.FC<PropRenderContext> = ({
  propData,
  localFrame,
  globalFrame,
  sceneStart,
  subKicks,
  isPortrait,
}) => {
  const slide = easeOutBack(Math.min(1, localFrame / 20));
  const winKick = kickAt(subKicks, sceneStart, 1, 50);
  const winP = easeOutBack(beatProgress(globalFrame, winKick, 16));
  const pulse = getBeatPulse(globalFrame, 12);

  return (
    <div style={{ width: isPortrait ? 930 : 1180, display: 'flex', flexDirection: 'column', gap: 18 }}>
      <div style={{ display: 'grid', gridTemplateColumns: isPortrait ? '1fr' : '1fr 1fr', gap: 22 }}>
        <div style={{ ...cardSurface(THEME.inkMuted), padding: '24px 28px', transform: `translateX(${((1 - slide) * -50).toFixed(1)}px)`, opacity: Math.min(1, slide) }}>
          <div style={{ fontFamily: FONT_MONO, fontSize: 15, color: THEME.inkMuted, fontWeight: 700 }}>{propData.leftName}</div>
          <div style={{ fontFamily: FONT_SERIF, fontSize: 40, fontWeight: 900, color: THEME.inkLight, margin: '8px 0' }}>{propData.leftMetric}</div>
          <div style={{ fontFamily: FONT_SANS, fontSize: 21, color: THEME.crimson }}>{propData.leftWeakness}</div>
        </div>
        <div style={{ ...cardSurface(THEME.emerald), padding: '24px 28px', transform: `translateX(${((1 - slide) * 50).toFixed(1)}px) scale(${(1 + pulse * 0.025).toFixed(3)})`, opacity: Math.min(1, slide), position: 'relative' }}>
          <div style={{ fontFamily: FONT_MONO, fontSize: 15, color: THEME.emerald, fontWeight: 800 }}>{propData.rightName}</div>
          <div style={{ fontFamily: FONT_SERIF, fontSize: 40, fontWeight: 900, color: THEME.gold, margin: '8px 0' }}>{propData.rightMetric}</div>
          <div style={{ fontFamily: FONT_SANS, fontSize: 21, color: THEME.inkLight }}>{propData.rightEdge}</div>
          {winP > 0 && (
            <div style={{ position: 'absolute', top: 18, right: 18, padding: '5px 12px', borderRadius: 999, backgroundColor: THEME.emerald, color: '#060a10', fontSize: 14, fontWeight: 900, transform: `scale(${winP.toFixed(3)})` }}>
              {propData.winnerTag || '胜出'}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

/* 7. Stamp Dossier */
const StampDossierProp: React.FC<PropRenderContext> = ({
  propData,
  localFrame,
  globalFrame,
  sceneStart,
  subKicks,
  isPortrait,
}) => {
  const enter = easeOutCubic(Math.min(1, localFrame / 16));
  const clauses: string[] = Array.isArray(propData.clauses) ? propData.clauses : [];
  const sealFrame = kickAt(subKicks, sceneStart, Math.max(0, clauses.length - 1), 64);
  const sealP = easeOutBack(beatProgress(globalFrame, sealFrame, 12));

  return (
    <div style={{ ...cardSurface(THEME.amber), width: isPortrait ? 910 : 1040, padding: '30px 36px', opacity: enter, position: 'relative' }}>
      <div style={{ fontFamily: FONT_MONO, fontSize: 14, fontWeight: 800, color: THEME.amberBright, letterSpacing: 2 }}>
        {propData.dossierCode || 'CONFIDENTIAL'}
      </div>
      <div style={{ fontFamily: FONT_SERIF, fontSize: 34, fontWeight: 900, color: THEME.gold, margin: '8px 0 18px' }}>
        {propData.title}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {clauses.map((c, i) => {
          const p = easeOutCubic(beatProgress(globalFrame, kickAt(subKicks, sceneStart, i, 16 + i * 22), 14));
          return (
            <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 14, opacity: Math.max(0.2, p), transform: `translateY(${((1 - p) * 16).toFixed(1)}px)` }}>
              <span style={{ width: 28, height: 28, borderRadius: '50%', backgroundColor: THEME.emerald, color: '#060a10', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontWeight: 900, fontSize: 15, flexShrink: 0 }}>
                ✓
              </span>
              <span style={{ fontFamily: FONT_SANS, fontSize: 24, fontWeight: 600, color: THEME.inkLight }}>{c}</span>
            </div>
          );
        })}
      </div>
      {sealP > 0 && (
        <div
          style={{
            position: 'absolute',
            right: 36,
            top: 28,
            padding: '10px 24px',
            borderRadius: 12,
            border: `4px solid ${THEME.crimson}`,
            color: THEME.crimson,
            fontFamily: FONT_MONO,
            fontSize: 26,
            fontWeight: 900,
            transform: `rotate(9deg) scale(${(2 - sealP).toFixed(3)})`,
          }}
        >
          {propData.sealText || 'ALL IN'}
        </div>
      )}
    </div>
  );
};

/* 8. Timeline Milestones */
const TimelineMilestonesProp: React.FC<PropRenderContext> = ({
  propData,
  globalFrame,
  sceneStart,
  subKicks,
  isPortrait,
}) => {
  const nodes: Array<{ year: string; label: string; stat: string }> = Array.isArray(propData.nodes) ? propData.nodes : [];
  return (
    <div style={{ width: isPortrait ? 920 : 1180, display: 'grid', gridTemplateColumns: isPortrait ? '1fr' : `repeat(${Math.max(2, nodes.length)}, 1fr)`, gap: 18 }}>
      {nodes.map((n, i) => {
        const p = easeOutBack(beatProgress(globalFrame, kickAt(subKicks, sceneStart, i, 14 + i * 24), 14));
        return (
          <div key={i} style={{ ...cardSurface(i === nodes.length - 1 ? THEME.gold : THEME.borderSubtle), padding: '22px 20px', transform: `scale(${(0.86 + p * 0.14).toFixed(3)})`, opacity: Math.max(0.15, p) }}>
            <div style={{ fontFamily: FONT_MONO, fontSize: 15, fontWeight: 800, color: THEME.amberBright }}>{n.year}</div>
            <div style={{ fontFamily: FONT_SERIF, fontSize: 26, fontWeight: 900, color: THEME.inkLight, margin: '8px 0 6px' }}>{n.label}</div>
            <div style={{ fontFamily: FONT_MONO, fontSize: 20, fontWeight: 800, color: THEME.emerald }}>{n.stat}</div>
          </div>
        );
      })}
    </div>
  );
};

/* 9. Bar Explosion */
const BarExplosionProp: React.FC<PropRenderContext> = ({
  propData,
  globalFrame,
  sceneStart,
  subKicks,
  isPortrait,
}) => {
  const bars: Array<{ label: string; valueText: string; pct: number; highlight?: boolean }> = Array.isArray(propData.bars) ? propData.bars : [];
  const pulse = getBeatPulse(globalFrame, 12);
  return (
    <div style={{ ...cardSurface(THEME.borderSubtle), width: isPortrait ? 920 : 1080, padding: '28px 34px' }}>
      <div style={{ fontFamily: FONT_SERIF, fontSize: 26, fontWeight: 900, color: THEME.gold, marginBottom: 20 }}>
        {propData.chartTitle || '核心数据对比'}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        {bars.map((b, i) => {
          const p = easeOutCubic(beatProgress(globalFrame, kickAt(subKicks, sceneStart, i, 12 + i * 18), 22));
          const wPct = Math.max(8, Math.min(100, Number(b.pct) || 50)) * p;
          return (
            <div key={i} style={{ display: 'grid', gridTemplateColumns: '140px 1fr 110px', alignItems: 'center', gap: 14 }}>
              <span style={{ fontFamily: FONT_SANS, fontSize: 20, fontWeight: 700, color: THEME.inkLight }}>{b.label}</span>
              <div style={{ height: 26, borderRadius: 999, backgroundColor: 'rgba(255,255,255,0.08)', overflow: 'hidden' }}>
                <div
                  style={{
                    height: '100%',
                    width: `${wPct.toFixed(1)}%`,
                    borderRadius: 999,
                    background: b.highlight ? `linear-gradient(90deg, ${THEME.amber}, ${THEME.gold})` : THEME.inkMuted,
                    boxShadow: b.highlight ? `0 0 ${16 + Math.round(pulse * 12)}px ${THEME.gold}` : undefined,
                  }}
                />
              </div>
              <span style={{ fontFamily: FONT_MONO, fontSize: 20, fontWeight: 900, color: b.highlight ? THEME.gold : THEME.inkMuted, textAlign: 'right' }}>
                {b.valueText}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
};

/* 10. Quote Spotlight + Debate Vote Bar */
const QuoteSpotlightProp: React.FC<PropRenderContext> = ({
  propData,
  localFrame,
  globalFrame,
  sceneStart,
  subKicks,
  isPortrait,
}) => {
  const enter = easeOutCubic(Math.min(1, localFrame / 16));
  const voteP = easeOutCubic(beatProgress(globalFrame, kickAt(subKicks, sceneStart, 0, 32), 24));
  const leftPct = Math.max(15, Math.min(85, Number(propData.leftPct) || 34));
  const rightPct = 100 - leftPct;

  return (
    <div style={{ ...cardSurface(THEME.gold), width: isPortrait ? 920 : 1080, padding: '32px 38px', opacity: enter }}>
      <div style={{ fontFamily: FONT_SERIF, fontSize: isPortrait ? 38 : 40, fontWeight: 900, color: THEME.gold, lineHeight: 1.32 }}>
        “{propData.quote}”
      </div>
      <div style={{ fontFamily: FONT_MONO, fontSize: 16, color: THEME.inkMuted, marginTop: 10 }}>
        —— {propData.author || '商业底层逻辑'}
      </div>
      <div style={{ marginTop: 24, paddingTop: 18, borderTop: `1px solid ${THEME.borderSubtle}` }}>
        <div style={{ fontFamily: FONT_SANS, fontSize: 23, fontWeight: 800, color: THEME.inkLight, marginBottom: 12 }}>
          💬 {propData.debatePrompt}
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', fontFamily: FONT_SANS, fontSize: 18, fontWeight: 700, marginBottom: 6 }}>
          <span style={{ color: THEME.crimson }}>{propData.leftVote || 'A方'} {leftPct}%</span>
          <span style={{ color: THEME.emerald }}>{propData.rightVote || 'B方'} {rightPct}%</span>
        </div>
        <div style={{ height: 18, borderRadius: 999, overflow: 'hidden', display: 'flex', backgroundColor: 'rgba(255,255,255,0.08)' }}>
          <div style={{ width: `${(leftPct * voteP).toFixed(1)}%`, backgroundColor: THEME.crimson }} />
          <div style={{ width: `${(rightPct * voteP).toFixed(1)}%`, backgroundColor: THEME.emerald }} />
        </div>
      </div>
    </div>
  );
};

/* 11. Checklist Playbook (3-Step Save & Follow CTA) */
const ChecklistPlaybookProp: React.FC<PropRenderContext> = ({
  propData,
  globalFrame,
  sceneStart,
  subKicks,
  isPortrait,
}) => {
  const items: Array<{ num: string; head: string; desc: string }> = Array.isArray(propData.items) ? propData.items : [];
  return (
    <div style={{ ...cardSurface(THEME.gold), width: isPortrait ? 920 : 1120, padding: '26px 32px' }}>
      <div style={{ fontFamily: FONT_SERIF, fontSize: 28, fontWeight: 900, color: THEME.gold, marginBottom: 16 }}>
        ⚡ {propData.title || '普通人可抄作业心法'}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {items.map((it, i) => {
          const p = easeOutBack(beatProgress(globalFrame, kickAt(subKicks, sceneStart, i, 12 + i * 24), 14));
          return (
            <div
              key={i}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 16,
                padding: '14px 18px',
                borderRadius: 14,
                backgroundColor: THEME.isLight ? 'rgba(180,83,9,0.08)' : 'rgba(255,255,255,0.04)',
                border: `1px solid ${THEME.borderSubtle}`,
                transform: `translateY(${((1 - p) * 20).toFixed(1)}px)`,
                opacity: Math.max(0.15, p),
              }}
            >
              <span style={{ padding: '4px 11px', borderRadius: 8, backgroundColor: THEME.amber, color: '#070b12', fontFamily: FONT_MONO, fontSize: 16, fontWeight: 900, flexShrink: 0 }}>
                {it.num || `0${i + 1}`}
              </span>
              <div>
                <div style={{ fontFamily: FONT_SERIF, fontSize: 22, fontWeight: 900, color: THEME.inkLight }}>{it.head}</div>
                <div style={{ fontFamily: FONT_SANS, fontSize: 18, color: THEME.inkMuted, marginTop: 2 }}>{it.desc}</div>
              </div>
            </div>
          );
        })}
      </div>
      {propData.ctaLine && (
        <div style={{ marginTop: 16, textAlign: 'center', fontFamily: FONT_SANS, fontSize: 21, fontWeight: 800, color: THEME.emerald }}>
          ★ {propData.ctaLine} ★
        </div>
      )}
    </div>
  );
};

/* 12. Photo Spotlight (Ken Burns Film Frame) */
const PhotoSpotlightProp: React.FC<PropRenderContext> = ({
  propData,
  localFrame,
  durationInFrames,
  isPortrait,
}) => {
  const enter = easeOutCubic(Math.min(1, localFrame / 16));
  const zoom = interpolate(localFrame, [0, Math.max(30, durationInFrames)], [1.0, 1.09], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const hasPhoto = Boolean(propData.photoFile);

  return (
    <div style={{ ...cardSurface(THEME.gold), width: isPortrait ? 880 : 980, padding: 20, opacity: enter }}>
      <div style={{ position: 'relative', width: '100%', height: isPortrait ? 460 : 370, borderRadius: 14, overflow: 'hidden', backgroundColor: '#05080f', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        {hasPhoto ? (
          <Img
            src={staticFile(propData.photoFile)}
            style={{ width: '100%', height: '100%', objectFit: 'cover', transform: `scale(${zoom.toFixed(4)})` }}
          />
        ) : (
          <div style={{ textAlign: 'center', padding: 30 }}>
            <div style={{ fontFamily: FONT_MONO, fontSize: 18, color: THEME.amberBright }}>{propData.yearBadge}</div>
            <div style={{ fontFamily: FONT_SERIF, fontSize: 44, fontWeight: 900, color: THEME.gold, marginTop: 12 }}>{propData.caption}</div>
          </div>
        )}
        <div style={{ position: 'absolute', top: 14, left: 14, padding: '5px 12px', borderRadius: 999, backgroundColor: 'rgba(7,11,18,0.82)', border: `1px solid ${THEME.gold}`, color: THEME.gold, fontFamily: FONT_MONO, fontSize: 14, fontWeight: 800 }}>
          {propData.yearBadge || 'ARCHIVE'}
        </div>
      </div>
      <div style={{ marginTop: 12, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span style={{ fontFamily: FONT_SERIF, fontSize: 23, fontWeight: 800, color: THEME.inkLight }}>{propData.caption}</span>
        <span style={{ fontFamily: FONT_SANS, fontSize: 18, color: THEME.emerald, fontWeight: 700 }}>{propData.metricRibbon}</span>
      </div>
    </div>
  );
};

export const UniversalPropRenderer: React.FC<PropRenderContext> = (ctx) => {
  switch (ctx.propType) {
    case 'hero_contrast':
      return <HeroContrastProp {...ctx} />;
    case 'flipping_book':
      return <FlippingBookProp {...ctx} />;
    case 'kline_chart':
      return <KLineChartProp {...ctx} />;
    case 'newspaper_clip':
      return <NewspaperClipProp {...ctx} />;
    case 'countdown_cliff':
      return <CountdownCliffProp {...ctx} />;
    case 'versus_clash':
      return <VersusClashProp {...ctx} />;
    case 'stamp_dossier':
      return <StampDossierProp {...ctx} />;
    case 'timeline_milestones':
      return <TimelineMilestonesProp {...ctx} />;
    case 'bar_explosion':
      return <BarExplosionProp {...ctx} />;
    case 'quote_spotlight':
      return <QuoteSpotlightProp {...ctx} />;
    case 'checklist_playbook':
      return <ChecklistPlaybookProp {...ctx} />;
    case 'photo_spotlight':
      return <PhotoSpotlightProp {...ctx} />;
    default:
      return <HeroContrastProp {...ctx} />;
  }
};
