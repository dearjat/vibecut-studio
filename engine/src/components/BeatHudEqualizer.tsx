import React from 'react';
import { getAudioFrame } from '../data/audioEnvelope';
import { HEIGHT, THEME, WIDTH } from '../data/storyData';

export const BeatHudEqualizer: React.FC<{ globalFrame: number }> = ({ globalFrame }) => {
  const isPortrait = HEIGHT > WIDTH;
  const env = getAudioFrame(globalFrame);
  const base = Math.max(0.18, Math.min(1, (env.rms || 0.25) * 1.4));
  const bars = [0.55, 0.85, 1.0, 0.72, 0.92, 0.6];

  return (
    <div
      style={{
        position: 'absolute',
        bottom: isPortrait ? 384 : 36,
        right: isPortrait ? 136 : 48,
        display: 'flex',
        alignItems: 'flex-end',
        gap: 4,
        height: 26,
        opacity: 0.75,
        pointerEvents: 'none',
        zIndex: 46,
      }}
    >
      {bars.map((mult, idx) => {
        const wave = 0.5 + 0.5 * Math.sin(globalFrame * 0.22 + idx * 1.1);
        const h = Math.max(5, Math.round(24 * base * mult * (0.55 + 0.45 * wave)));
        return (
          <div
            key={idx}
            style={{
              width: 4,
              height: h,
              borderRadius: 2,
              backgroundColor: idx % 2 === 0 ? THEME.amber : THEME.gold,
            }}
          />
        );
      })}
    </div>
  );
};
