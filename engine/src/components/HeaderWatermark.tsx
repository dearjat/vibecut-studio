import React from 'react';
import { FONT_MONO, FONT_SERIF, HEIGHT, THEME, WIDTH } from '../data/storyData';
import { getBeatPulse } from '../utils/beatSync';

export const HeaderWatermark: React.FC<{
  dateLabel: string;
  chapterTitle: string;
  globalFrame: number;
}> = ({ dateLabel, chapterTitle, globalFrame }) => {
  const isPortrait = HEIGHT > WIDTH;
  const pulse = getBeatPulse(globalFrame, 12);

  return (
    <div
      style={{
        position: 'absolute',
        top: isPortrait ? 104 : 34,
        right: isPortrait ? 36 : 52,
        left: isPortrait ? 36 : undefined,
        display: 'flex',
        alignItems: 'center',
        justifyContent: isPortrait ? 'space-between' : 'flex-end',
        gap: 12,
        pointerEvents: 'none',
        zIndex: 41,
      }}
    >
      <div
        style={{
          padding: '6px 14px',
          borderRadius: 999,
          backgroundColor: THEME.isLight ? 'rgba(255,250,240,0.88)' : 'rgba(10,16,26,0.76)',
          border: `1px solid ${THEME.borderSubtle}`,
          fontFamily: FONT_MONO,
          fontSize: isPortrait ? 15 : 14,
          fontWeight: 700,
          color: THEME.gold,
          letterSpacing: 0.8,
          boxShadow: `0 0 ${Math.round(10 + pulse * 12)}px ${THEME.amber}22`,
        }}
      >
        {dateLabel}
      </div>
      <div
        style={{
          fontFamily: FONT_SERIF,
          fontSize: isPortrait ? 18 : 17,
          fontWeight: 700,
          color: THEME.inkMuted,
          letterSpacing: 0.5,
        }}
      >
        {chapterTitle}
      </div>
    </div>
  );
};
