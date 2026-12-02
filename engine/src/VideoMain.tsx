import React from 'react';
import { AbsoluteFill, Audio, staticFile, useCurrentFrame } from 'remotion';
import { BeatHudEqualizer } from './components/BeatHudEqualizer';
import { EditorialBackground } from './components/EditorialBackground';
import { HeaderWatermark } from './components/HeaderWatermark';
import { SceneTransition, TRANSITION_FRAMES } from './components/SceneTransition';
import { StoryProgressBar } from './components/StoryProgressBar';
import { SubtitleBar } from './components/SubtitleBar';
import { BOOM_FRAME, HOOK_DROP_FRAME, MAIN_DROP_FRAME } from './data/audioEnvelope';
import { AUDIO_FILE, getCurrentSceneIndex, SCENES, THEME, TOTAL_FRAMES } from './data/storyData';
import { UniversalSceneRenderer } from './scenes/UniversalScenes';
import { getBeatPulse, getFlashAlpha } from './utils/beatSync';

export type VideoMainProps = {
  renderAudio?: boolean;
  frameStep?: number;
};

const MAJOR_FLASH_FRAMES = [HOOK_DROP_FRAME, BOOM_FRAME, MAIN_DROP_FRAME];

export const VideoMain: React.FC<VideoMainProps> = ({
  renderAudio = true,
  frameStep = 1,
}) => {
  const rawFrame = useCurrentFrame();
  const globalFrame = Math.min(TOTAL_FRAMES - 1, Math.max(0, rawFrame * frameStep));

  const sceneIdx = getCurrentSceneIndex(globalFrame);
  const currentScene = SCENES[sceneIdx];
  const prevScene = sceneIdx > 0 ? SCENES[sceneIdx - 1] : null;

  const localFrame = Math.max(0, globalFrame - currentScene.start);
  const durationInFrames = Math.max(1, currentScene.end - currentScene.start);
  const inTransition =
    prevScene !== null &&
    currentScene.transition !== 'none' &&
    localFrame < TRANSITION_FRAMES;

  const beatPulse = getBeatPulse(globalFrame, 11);
  const flashAlpha = getFlashAlpha(globalFrame, MAJOR_FLASH_FRAMES, 10, 0.24);
  const frameAccentColor =
    currentScene.mood === 'crisis'
      ? THEME.crimson
      : currentScene.mood === 'dark'
        ? THEME.amber
        : currentScene.mood === 'euphoria' || currentScene.mood === 'electric'
          ? THEME.emerald
          : THEME.gold;

  return (
    <AbsoluteFill style={{ backgroundColor: THEME.bg, overflow: 'hidden' }}>
      {renderAudio && <Audio src={staticFile(AUDIO_FILE)} />}

      <EditorialBackground mood={currentScene.mood} globalFrame={globalFrame} />

      {inTransition && prevScene && (
        <AbsoluteFill>
          <UniversalSceneRenderer
            scene={prevScene}
            localFrame={Math.max(0, prevScene.end - prevScene.start - 1)}
            globalFrame={globalFrame}
            durationInFrames={Math.max(1, prevScene.end - prevScene.start)}
          />
        </AbsoluteFill>
      )}

      <SceneTransition type={currentScene.transition} localFrame={localFrame}>
        <UniversalSceneRenderer
          scene={currentScene}
          localFrame={localFrame}
          globalFrame={globalFrame}
          durationInFrames={durationInFrames}
        />
      </SceneTransition>

      <div
        style={{
          position: 'absolute',
          inset: 14,
          borderRadius: 20,
          border: `2px solid ${frameAccentColor}`,
          opacity: Number((0.08 + beatPulse * 0.42).toFixed(3)),
          pointerEvents: 'none',
          zIndex: 34,
        }}
      />

      {flashAlpha > 0.005 && (
        <AbsoluteFill
          style={{
            backgroundColor: `rgba(247, 214, 141, ${flashAlpha.toFixed(3)})`,
            pointerEvents: 'none',
            zIndex: 35,
          }}
        />
      )}

      <StoryProgressBar
        globalFrame={globalFrame}
        hookDropFrame={HOOK_DROP_FRAME}
        boomFrame={BOOM_FRAME}
        mainDropFrame={MAIN_DROP_FRAME}
      />
      <HeaderWatermark
        dateLabel={currentScene.dateLabel}
        chapterTitle={currentScene.chapterTitle}
        globalFrame={globalFrame}
      />

      <SubtitleBar globalFrame={globalFrame} />
      <BeatHudEqualizer globalFrame={globalFrame} />
    </AbsoluteFill>
  );
};
