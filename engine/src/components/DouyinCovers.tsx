import React from 'react';
import { AbsoluteFill } from 'remotion';
import { COVER_DATA, FONT_MONO, FONT_SANS, FONT_SERIF, THEME } from '../data/storyData';

const CoverCanvas: React.FC<{ isPortrait: boolean }> = ({ isPortrait }) => {
  const bg = THEME.isLight
    ? 'linear-gradient(155deg, #f5ecd8 0%, #e7d6b7 60%, #d8c29d 100%)'
    : 'radial-gradient(circle at 75% 25%, #1d2a44 0%, #09101d 55%, #04070d 100%)';

  return (
    <AbsoluteFill
      style={{
        background: bg,
        padding: isPortrait ? '110px 80px' : '84px 110px',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        color: THEME.inkLight,
      }}
    >
      <div
        style={{
          position: 'absolute',
          top: 0,
          left: 0,
          right: 0,
          height: 10,
          background: `linear-gradient(90deg, ${THEME.amber}, ${THEME.gold}, ${THEME.emerald})`,
        }}
      />
      <div
        style={{
          alignSelf: 'flex-start',
          padding: '10px 24px',
          borderRadius: 999,
          border: `2px solid ${THEME.gold}`,
          color: THEME.gold,
          fontFamily: FONT_MONO,
          fontSize: isPortrait ? 24 : 20,
          fontWeight: 900,
          letterSpacing: 2,
        }}
      >
        {COVER_DATA.kicker}
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 22 }}>
        <div
          style={{
            fontFamily: FONT_SERIF,
            fontSize: isPortrait ? 106 : 96,
            fontWeight: 900,
            lineHeight: 1.12,
            color: THEME.inkLight,
          }}
        >
          {COVER_DATA.titleLine1}
        </div>
        <div
          style={{
            fontFamily: FONT_SERIF,
            fontSize: isPortrait ? 106 : 96,
            fontWeight: 900,
            lineHeight: 1.12,
            color: THEME.gold,
          }}
        >
          {COVER_DATA.titleLine2}
        </div>
        <div
          style={{
            alignSelf: 'flex-start',
            marginTop: 10,
            padding: '14px 28px',
            borderRadius: 16,
            background: `linear-gradient(90deg, ${THEME.amber}, ${THEME.gold})`,
            color: '#070b12',
            fontFamily: FONT_MONO,
            fontSize: isPortrait ? 38 : 34,
            fontWeight: 900,
          }}
        >
          {COVER_DATA.highlightBadge}
        </div>
      </div>

      <div
        style={{
          fontFamily: FONT_SANS,
          fontSize: isPortrait ? 34 : 30,
          fontWeight: 700,
          color: THEME.inkMuted,
          borderTop: `2px solid ${THEME.borderSubtle}`,
          paddingTop: 22,
        }}
      >
        {COVER_DATA.subline}
      </div>
    </AbsoluteFill>
  );
};

export const DouyinCover16x9: React.FC = () => <CoverCanvas isPortrait={false} />;
export const DouyinCover3x4: React.FC = () => <CoverCanvas isPortrait={true} />;
