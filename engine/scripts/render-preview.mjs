import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const outDir = path.join(root, 'out');
const silentMp4 = path.join(outDir, 'preview_silent.mp4');
const audioM4a = path.join(root, 'public', 'bgm.m4a');
const previewMp4 = path.join(outDir, 'preview_fast.mp4');

fs.mkdirSync(outDir, { recursive: true });

console.log('1/2 Rendering fast 15fps preview (scale=0.5, ANGLE)...');
execSync(
  `npx remotion render src/index.ts Preview "${silentMp4}" --codec=h264 --scale=0.5 --crf=24 --pixel-format=yuv420p --concurrency=4 --gl=angle --hardware-acceleration=if-possible --props=scripts/no-audio-props.json`,
  { stdio: 'inherit' }
);

if (fs.existsSync(audioM4a)) {
  console.log('2/2 Losslessly muxing audio track...');
  execSync(
    `ffmpeg -y -i "${silentMp4}" -i "${audioM4a}" -c:v copy -c:a copy -movflags +faststart -shortest "${previewMp4}"`,
    { stdio: 'inherit' }
  );
  fs.unlinkSync(silentMp4);
} else {
  fs.renameSync(silentMp4, previewMp4);
}

console.log(`Done! Preview saved to ${previewMp4}`);
