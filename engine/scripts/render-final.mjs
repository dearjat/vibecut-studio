import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const outDir = path.join(root, 'out');
const silentMp4 = path.join(outDir, 'final_silent.mp4');
const audioM4a = path.join(root, 'public', 'bgm.m4a');
const finalMp4 = path.join(outDir, 'final_1080p60.mp4');

fs.mkdirSync(outDir, { recursive: true });

console.log('1/2 Rendering 1080p 60fps master (ANGLE)...');
execSync(
  `npx remotion render src/index.ts Main "${silentMp4}" --codec=h264 --crf=16 --pixel-format=yuv420p --concurrency=4 --gl=angle --hardware-acceleration=if-possible --props=scripts/no-audio-props.json`,
  { stdio: 'inherit' }
);

if (fs.existsSync(audioM4a)) {
  console.log('2/2 Losslessly muxing mastered audio via FFmpeg...');
  execSync(
    `ffmpeg -y -i "${silentMp4}" -i "${audioM4a}" -c:v copy -c:a copy -movflags +faststart -shortest "${finalMp4}"`,
    { stdio: 'inherit' }
  );
  fs.unlinkSync(silentMp4);
} else {
  fs.renameSync(silentMp4, finalMp4);
}

console.log(`Done! Master MP4 saved to ${finalMp4}`);
