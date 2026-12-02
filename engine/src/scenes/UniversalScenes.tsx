import React from 'react';
import { AbsoluteFill } from 'remotion';
import { FONT_SANS, FONT_SERIF, HEIGHT, SceneItem, THEME, WIDTH } from '../data/storyData';
import { UniversalPropRenderer } from '../components/UniversalProps';
import { easeOutBack, easeOutCubic, getBeatPulse } from '../utils/beatSync';

export const UniversalSceneRenderer: React.FC<{
  scene: SceneItem;
  localFrame: number;
  globalFrame: number;
  durationInFrames: number;
}> = ({ scene, localFrame, globalFrame, durationInFrames }) => {
  const isPortrait = HEIGHT > WIDTH;
  const titleP = easeOutBack(Math.min(1, localFrame / 16));
  const subP = easeOutCubic(Math.min(1, Math.max(0, localFrame - 6) / 16));
  const pulse = getBeatPulse(globalFrame, 12);

  return (
    <AbsoluteFill
      style={{
        paddingTop: isPortrait ? 160 : 108,
        paddingBottom: isPortrait ? 585 : 210,
        paddingLeft: isPortrait ? 52 : 90,
        paddingRight: isPortrait ? 52 : 90,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'space-between',
      }}
    >
      {/* Top Headline Block */}
      <div
        style={{
          width: '100%',
          maxWidth: isPortrait ? 960 : 1420,
          textAlign: 'center',
          transform: `translateY(${((1 - titleP) * 26).toFixed(1)}px)`,
          opacity: Math.min(1, titleP * 1.3),
        }}
      >
        <h1
          style={{
            margin: 0,
            fontFamily: FONT_SERIF,
            fontSize: isPortrait ? 60 : 58,
            fontWeight: 900,
            lineHeight: 1.2,
            color: THEME.inkLight,
            textShadow: THEME.isLight
              ? '0 2px 12px rgba(255,255,255,0.6)'
              : `0 6px 26px rgba(0,0,0,0.85), 0 0 ${12 + Math.round(pulse * 14)}px ${THEME.amber}22`,
          }}
        >
          {scene.headline}
        </h1>
        <div
          style={{
            marginTop: 14,
            fontFamily: FONT_SANS,
            fontSize: isPortrait ? 28 : 26,
            fontWeight: 600,
            lineHeight: 1.42,
            color: THEME.inkMuted,
            opacity: subP,
            transform: `translateY(${((1 - subP) * 14).toFixed(1)}px)`,
          }}
        >
          {scene.subline}
        </div>
      </div>

      {/* Center Animated Prop Stage */}
      <div
        style={{
          flex: 1,
          width: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <UniversalPropRenderer
          propType={scene.propType}
          propData={scene.propData || {}}
          localFrame={localFrame}
          globalFrame={globalFrame}
          sceneStart={scene.start}
          durationInFrames={durationInFrames}
          subKicks={scene.subKicks || []}
          isPortrait={isPortrait}
        />
      </div>
    </AbsoluteFill>
  );
};
