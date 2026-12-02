import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseAudioEnvelopeFile, readUniversalSpec } from './beat-planner.mjs';
import { parseScenesFromFile } from './voiceover.mjs';

const SR = 44100;

function makeRng(seed = 1337) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return (s / 4294967296) * 2 - 1;
  };
}

function genDropBoom() {
  const len = Math.round(SR * 0.78);
  const buf = new Float32Array(len * 2);
  let phase = 0;
  for (let i = 0; i < len; i++) {
    const t = i / SR;
    const freq = 32 + 56 * Math.exp(-t * 11);
    phase += (2 * Math.PI * freq) / SR;
    const env = Math.min(1, i / 120) * Math.exp(-t * 4.4);
    const punch = Math.sin(2 * Math.PI * 150 * t) * Math.exp(-t * 36) * 0.45;
    const val = (Math.sin(phase) * 0.85 + punch) * env * 0.65;
    buf[i * 2] = val;
    buf[i * 2 + 1] = val;
  }
  return buf;
}

function genWhoosh() {
  const len = Math.round(SR * 0.28);
  const buf = new Float32Array(len * 2);
  const rnd = makeRng(9001);
  let lpL = 0;
  let lpR = 0;
  for (let i = 0; i < len; i++) {
    const u = i / len;
    const env = Math.sin(Math.PI * u) * (1 - u * 0.35);
    const cutoff = 0.04 + 0.16 * Math.sin(Math.PI * u);
    lpL += cutoff * (rnd() - lpL);
    lpR += cutoff * (rnd() - lpR);
    buf[i * 2] = lpL * env * 0.42;
    buf[i * 2 + 1] = lpR * env * 0.42;
  }
  return buf;
}

function genStampThud() {
  const len = Math.round(SR * 0.22);
  const buf = new Float32Array(len * 2);
  const rnd = makeRng(4242);
  let phase = 0;
  for (let i = 0; i < len; i++) {
    const t = i / SR;
    const freq = 48 + 110 * Math.exp(-t * 28);
    phase += (2 * Math.PI * freq) / SR;
    const thud = Math.sin(phase) * Math.exp(-t * 16) * 0.72;
    const snap = rnd() * Math.exp(-t * 65) * 0.35;
    const val = (thud + snap) * 0.58;
    buf[i * 2] = val;
    buf[i * 2 + 1] = val;
  }
  return buf;
}

function genPaperFlip() {
  const len = Math.round(SR * 0.24);
  const buf = new Float32Array(len * 2);
  const rnd = makeRng(7777);
  let prev = 0;
  for (let i = 0; i < len; i++) {
    const t = i / SR;
    const n = rnd();
    const hp = n - prev * 0.85;
    prev = n;
    const burst1 = Math.exp(-Math.pow((t - 0.045) / 0.025, 2));
    const burst2 = Math.exp(-Math.pow((t - 0.135) / 0.032, 2)) * 0.75;
    const val = hp * (burst1 + burst2) * 0.26;
    buf[i * 2] = val * 0.92;
    buf[i * 2 + 1] = val;
  }
  return buf;
}

function genTechTick() {
  const len = Math.round(SR * 0.09);
  const buf = new Float32Array(len * 2);
  for (let i = 0; i < len; i++) {
    const t = i / SR;
    const env = Math.exp(-t * 58);
    const val = (Math.sin(2 * Math.PI * 1320 * t) * 0.6 + Math.sin(2 * Math.PI * 1980 * t) * 0.4) * env * 0.32;
    buf[i * 2] = val;
    buf[i * 2 + 1] = val;
  }
  return buf;
}

function genWarmChime() {
  const len = Math.round(SR * 0.55);
  const buf = new Float32Array(len * 2);
  for (let i = 0; i < len; i++) {
    const t = i / SR;
    const env = Math.min(1, i / 90) * Math.exp(-t * 6.5);
    const tone = Math.sin(2 * Math.PI * 523.25 * t) * 0.65 + Math.sin(2 * Math.PI * 783.99 * t) * 0.35;
    const val = tone * env * 0.28;
    buf[i * 2] = val;
    buf[i * 2 + 1] = val;
  }
  return buf;
}

function stampSound(mixBuf, sampleBuf, atFrame, fps = 60, gain = 1.0) {
  const startSample = Math.max(0, Math.round((atFrame / fps) * SR));
  const totalSamples = mixBuf.length / 2;
  const srcSamples = sampleBuf.length / 2;
  for (let i = 0; i < srcSamples; i++) {
    const dst = startSample + i;
    if (dst >= totalSamples) break;
    mixBuf[dst * 2] += sampleBuf[i * 2] * gain;
    mixBuf[dst * 2 + 1] += sampleBuf[i * 2 + 1] * gain;
  }
}

function writeStereoWav(outPath, floatStereoBuf) {
  const numSamples = floatStereoBuf.length / 2;
  const dataBytes = numSamples * 4;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + dataBytes, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(2, 22);
  header.writeUInt32LE(SR, 24);
  header.writeUInt32LE(SR * 4, 28);
  header.writeUInt16LE(4, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(dataBytes, 40);

  const pcm = Buffer.allocUnsafe(dataBytes);
  for (let i = 0; i < floatStereoBuf.length; i++) {
    const soft = Math.tanh(floatStereoBuf[i]);
    const s16 = Math.max(-32767, Math.min(32767, Math.round(soft * 32767)));
    pcm.writeInt16LE(s16, i * 2);
  }
  fs.writeFileSync(outPath, Buffer.concat([header, pcm]));
}

function pickPropSfxName(propType) {
  if (propType === 'flipping_book' || propType === 'newspaper_clip') return 'paper';
  if (propType === 'stamp_dossier' || propType === 'hero_contrast' || propType === 'versus_clash') return 'stamp';
  if (propType === 'quote_spotlight' || propType === 'checklist_playbook') return 'chime';
  return 'tick';
}

/**
 * 0 额度本地合成并混音全片卡点音效 (SFX)：
 * 自动在三大高潮鼓点放低音重击、切场放转场风声、道具触发放翻书/盖章/刻度/叮咚音效。
 */
export function applySyncedSfx(projectDir, ffmpegExe = 'ffmpeg', logFn = null) {
  const pubDir = path.join(projectDir, 'public');
  const envPath = path.join(projectDir, 'src', 'data', 'audioEnvelope.ts');
  const storyPath = path.join(projectDir, 'src', 'data', 'storyData.ts');
  const bgmM4a = path.join(pubDir, 'bgm.m4a');
  const bgmWav = path.join(pubDir, 'bgm.wav');
  const backupM4a = path.join(pubDir, 'bgm_orig_nosfx.m4a');

  if (!fs.existsSync(envPath)) {
    throw new Error('缺少 audioEnvelope.ts，无法进行鼓点对齐音效合成');
  }
  if (!fs.existsSync(bgmM4a) && !fs.existsSync(bgmWav)) {
    throw new Error('未找到 public/bgm.m4a 或 public/bgm.wav');
  }

  const env = parseAudioEnvelopeFile(envPath);
  const fps = env.fps || 60;
  const totalSamples = Math.max(SR * 5, Math.round(env.durationSec * SR));
  const mixBuf = new Float32Array(totalSamples * 2);

  const sounds = {
    boom: genDropBoom(),
    whoosh: genWhoosh(),
    stamp: genStampThud(),
    paper: genPaperFlip(),
    tick: genTechTick(),
    chime: genWarmChime(),
  };

  let scenes = [];
  const spec = readUniversalSpec(projectDir);
  if (spec && Array.isArray(spec.scenes) && spec.scenes.length > 0) {
    scenes = spec.scenes;
  } else if (fs.existsSync(storyPath)) {
    try {
      scenes = parseScenesFromFile(storyPath).scenes || [];
    } catch {
      scenes = [];
    }
  }

  let eventCount = 0;

  // 1. Major drop impacts
  for (const frame of [env.hookDropFrame, env.boomFrame, env.mainDropFrame]) {
    if (frame > 0 && frame < env.totalFrames) {
      stampSound(mixBuf, sounds.boom, frame, fps, 0.92);
      eventCount += 1;
    }
  }

  // 2. Scene transitions & prop action kicks
  for (let i = 0; i < scenes.length; i++) {
    const sc = scenes[i];
    const start = Number(sc.start) || 0;
    if (i > 0 && start > 0) {
      stampSound(mixBuf, sounds.whoosh, Math.max(0, start - 6), fps, 0.72);
      eventCount += 1;
    }
    const propKind = pickPropSfxName(sc.propType || '');
    const actionFrame = Array.isArray(sc.subKicks) && sc.subKicks[0] ? sc.subKicks[0] : start + 22;
    stampSound(mixBuf, sounds[propKind], actionFrame, fps, 0.78);
    eventCount += 1;
  }

  const sfxWavPath = path.join(pubDir, 'sfx_track.wav');
  writeStereoWav(sfxWavPath, mixBuf);

  if (!fs.existsSync(backupM4a) && fs.existsSync(bgmM4a)) {
    fs.copyFileSync(bgmM4a, backupM4a);
  }
  const baseInput = fs.existsSync(backupM4a) ? backupM4a : fs.existsSync(bgmM4a) ? bgmM4a : bgmWav;
  const mixedTmpM4a = path.join(pubDir, 'bgm_sfx_tmp.m4a');

  if (logFn) logFn(`🔊 正在本地合成 ${eventCount} 个鼓点卡点音效并无损混音 (0 AI 额度)...`);

  execFileSync(
    ffmpegExe,
    [
      '-y',
      '-i',
      baseInput,
      '-i',
      sfxWavPath,
      '-filter_complex',
      '[0:a]volume=1.0[bgm];[1:a]volume=0.88[sfx];[bgm][sfx]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,alimiter=limit=0.95[out]',
      '-map',
      '[out]',
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      mixedTmpM4a,
    ],
    { windowsHide: true, timeout: 60000 }
  );

  fs.renameSync(mixedTmpM4a, bgmM4a);
  execFileSync(
    ffmpegExe,
    ['-y', '-i', bgmM4a, '-ar', '44100', '-ac', '2', bgmWav],
    { windowsHide: true, timeout: 60000 }
  );

  return { eventCount, sfxWavPath };
}
