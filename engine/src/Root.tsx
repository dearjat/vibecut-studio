import React from 'react';
import { Composition, Still } from 'remotion';
import { DouyinCover16x9, DouyinCover3x4 } from './components/DouyinCovers';
import { FPS, HEIGHT, TOTAL_FRAMES, WIDTH } from './data/storyData';
import { VideoMain } from './VideoMain';

export const RemotionRoot: React.FC = () => {
  return (
    <>
      <Composition
        id="Main"
        component={VideoMain}
        durationInFrames={TOTAL_FRAMES}
        fps={FPS}
        width={WIDTH}
        height={HEIGHT}
        defaultProps={{
          renderAudio: true,
          frameStep: 1,
        }}
      />
      <Composition
        id="Preview"
        component={VideoMain}
        durationInFrames={Math.max(1, Math.floor(TOTAL_FRAMES / 4))}
        fps={15}
        width={WIDTH}
        height={HEIGHT}
        defaultProps={{
          renderAudio: false,
          frameStep: 4,
        }}
      />
      <Still id="DouyinCover16x9" component={DouyinCover16x9} width={1920} height={1080} />
      <Still id="DouyinCover3x4" component={DouyinCover3x4} width={1080} height={1440} />
    </>
  );
};
