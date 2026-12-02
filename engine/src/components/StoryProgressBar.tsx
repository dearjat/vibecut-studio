import React from 'react';
import { FONT_MONO, FONT_SERIF, HEIGHT, STAGE_LABELS, THEME, WIDTH } from '../data/storyData';

interface StoryProgressBarProps {
  globalFrame: number;
  hookDropFrame: number;
  boomFrame: number;
  mainDropFrame: number;
}

export const StoryProgressBar: React.FC<StoryProgressBarProps> = ({
  globalFrame,
  hookDropFrame,
  boomFrame,
  mainDropFrame,
}) => {
  const isPortrait = HEIGHT > WIDTH;
  const labels = STAGE_LABELS && STAGE_LABELS.length >= 4
    ? STAGE_LABELS
    : ['绝境开局', '危机逼宫', '关键转折', '终局逆袭'];

  const midBoom = Math.round((boomFrame + mainDropFrame) / 2);
  const stages = [
    { num: '01', label: labels[0], start: 0 },
    { num: '02', label: labels[1], start: boomFrame },
    { num: '03', label: labels[2], start: midBoom },
    { num: '04', label: labels[3], start: mainDropFrame },
  ];

  let activeIdx = 0;
  for (let i = stages.length - 1; i >= 0; i--) {
    if (globalFrame >= stages[i].start) {
      activeIdx = i;
      break;
    }
  }

  if (globalFrame < hookDropFrame) return null;

  return (
    <div
      style={{
        position: 'absolute',
        top: isPortrait ? 44 : 34,
        left: isPortrait ? 36 : 52,
        display: 'flex',
        alignItems: 'center',
        gap: isPortrait ? 8 : 10,
        padding: isPortrait ? '7px 14px' : '8px 18px',
        borderRadius: 999,
        backgroundColor: THEME.isLight ? 'rgba(255, 250, 240, 0.88)' : 'rgba(8, 13, 21, 0.76)',
        border: `1px solid ${THEME.borderSubtle}`,
        boxShadow: '0 8px 24px rgba(0,0,0,0.32)',
        pointerEvents: 'none',
        zIndex: 42,
      }}
    >
      {stages.map((st, idx) => {
        const isDone = idx < activeIdx;
        const isActive = idx === activeIdx;
        return (
          <React.Fragment key={st.num}>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 5,
                opacity: isActive ? 1 : isDone ? 0.82 : 0.36,
              }}
            >
              <span
                style={{
                  fontFamily: FONT_MONO,
                  fontSize: isPortrait ? 12 : 13,
                  fontWeight: 800,
                  color: isActive ? THEME.gold : isDone ? THEME.emerald : THEME.inkMuted,
                }}
              >
                {st.num}
              </span>
              <span
                style={{
                  fontFamily: FONT_SERIF,
                  fontSize: isPortrait ? 14 : 15,
                  fontWeight: isActive ? 700 : 500,
                  color: isActive ? THEME.inkLight : THEME.inkMuted,
                  borderBottom: isActive ? `2px solid ${THEME.amber}` : 'none',
                  paddingBottom: isActive ? 1 : 0,
                  whiteSpace: 'nowrap',
                }}
              >
                {st.label}
              </span>
            </div>
            {idx < stages.length - 1 && (
              <span style={{ color: THEME.inkMuted, opacity: 0.4, fontSize: 12 }}>→</span>
            )}
          </React.Fragment>
        );
      })}
    </div>
  );
};
