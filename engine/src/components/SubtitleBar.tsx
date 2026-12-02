import React from 'react';
import { interpolate, useCurrentFrame } from 'remotion';
import { FONT_SERIF, HEIGHT, SUBTITLES, THEME, WIDTH } from '../data/storyData';
import { getBeatPulse } from '../utils/beatSync';

export const SubtitleBar: React.FC<{ globalFrame?: number }> = ({ globalFrame }) => {
  const localHook = useCurrentFrame();
  const frame = globalFrame ?? localHook;
  const isPortrait = HEIGHT > WIDTH;
  const pulse = getBeatPulse(frame, 12);

  const active = SUBTITLES.find((c) => frame >= c.start && frame <= c.end);
  if (!active) return null;

  const fadeIn = interpolate(frame, [active.start, active.start + 7], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const fadeOut = interpolate(frame, [active.end - 7, active.end], [1, 0], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const opacity = Math.min(fadeIn, fadeOut);
  const slideY = interpolate(frame, [active.start, active.start + 9], [10, 0], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const renderText = () => {
    if (!active.accent || !active.text.includes(active.accent)) {
      return <span>{active.text}</span>;
    }
    const idx = active.text.indexOf(active.accent);
    const before = active.text.slice(0, idx);
    const after = active.text.slice(idx + active.accent.length);
    return (
      <>
        <span>{before}</span>
        <span style={{ color: THEME.gold }}>{active.accent}</span>
        <span>{after}</span>
      </>
    );
  };

  const barBg = THEME.isLight
    ? 'linear-gradient(180deg, rgba(244,235,217,0) 0%, rgba(235,222,197,0.68) 38%, rgba(224,207,175,0.92) 100%)'
    : 'linear-gradient(180deg, rgba(6,9,14,0) 0%, rgba(6,9,14,0.48) 28%, rgba(6,9,14,0.82) 55%, rgba(6,9,14,0.92) 100%)';

  return (
    <div
      style={{
        position: 'absolute',
        left: 0,
        right: 0,
        bottom: 0,
        height: isPortrait ? 640 : 220,
        background: barBg,
        display: 'flex',
        alignItems: 'flex-end',
        justifyContent: 'center',
        paddingBottom: isPortrait ? 430 : 40,
        paddingLeft: isPortrait ? 52 : 30,
        paddingRight: isPortrait ? 118 : 30,
        pointerEvents: 'none',
        zIndex: 45,
      }}
    >
      <div
        style={{
          opacity,
          transform: `translateY(${slideY.toFixed(2)}px)`,
          display: 'inline-flex',
          alignItems: 'center',
          gap: isPortrait ? 16 : 20,
          maxWidth: isPortrait ? 910 : 1660,
          padding: isPortrait ? '8px 16px' : '8px 30px',
        }}
      >
        <div
          style={{
            width: 7,
            height: isPortrait ? 54 : 52,
            borderRadius: 4,
            backgroundColor: THEME.amber,
            boxShadow: `0 0 ${12 + Math.round(pulse * 8)}px ${THEME.amber}`,
            flexShrink: 0,
          }}
        />
        <div
          style={{
            fontFamily: FONT_SERIF,
            fontSize: isPortrait ? 50 : 52,
            fontWeight: 800,
            color: THEME.inkLight,
            letterSpacing: 1.2,
            lineHeight: 1.3,
            textAlign: 'left',
            textShadow: THEME.isLight
              ? '0 2px 10px rgba(255,255,255,0.65)'
              : '0 4px 20px rgba(0,0,0,0.96), 0 2px 6px rgba(0,0,0,0.98)',
          }}
        >
          {renderText()}
        </div>
      </div>
    </div>
  );
};
