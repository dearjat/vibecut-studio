import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const STUDIO_ROOT = path.resolve(__dirname, '..');
const TTS_VENV_DIR = path.join(STUDIO_ROOT, '.tts-venv');
const EDGE_TTS_VENV_EXE = path.join(TTS_VENV_DIR, 'Scripts', 'edge-tts.exe');
const TTS_PYTHON_VENV_EXE = path.join(TTS_VENV_DIR, 'Scripts', 'python.exe');

export const EDGE_TTS_EXE = fs.existsSync(EDGE_TTS_VENV_EXE) ? EDGE_TTS_VENV_EXE : 'edge-tts';
export const TTS_PYTHON_EXE = fs.existsSync(TTS_PYTHON_VENV_EXE) ? TTS_PYTHON_VENV_EXE : 'python';

export const VOICE_OPTIONS = [
  { id: 'zh-CN-YunjianNeural', name: '云健 · 沉稳纪录片男声（推荐）' },
  { id: 'zh-CN-YunyangNeural', name: '云扬 · 财经新闻主播男声' },
  { id: 'zh-CN-YunxiNeural', name: '云希 · 青年热血叙事男声' },
  { id: 'zh-CN-XiaoxiaoNeural', name: '晓晓 · 清亮自然女声' },
];

function extractNumericConst(text, name, fallback) {
  const m = text.match(new RegExp(`export\\s+const\\s+${name}\\s*=\\s*(\\d+(?:\\.\\d+)?)`));
  return m ? Number(m[1]) : fallback;
}

export function parseSubtitlesFromFile(storyDataPath) {
  if (!fs.existsSync(storyDataPath)) {
    throw new Error('工程尚无 src/data/storyData.ts，请先完成第 2 步预览生成');
  }
  const content = fs.readFileSync(storyDataPath, 'utf8');
  const envPath = path.join(path.dirname(storyDataPath), 'audioEnvelope.ts');
  const envContent = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';

  const FPS = extractNumericConst(content, 'FPS', 60);
  const AUDIO_TOTAL_FRAMES = extractNumericConst(envContent, 'AUDIO_TOTAL_FRAMES', 5640);
  const HOOK_DROP_FRAME = extractNumericConst(envContent, 'HOOK_DROP_FRAME', Math.round(AUDIO_TOTAL_FRAMES * 0.12));
  const BOOM_FRAME = extractNumericConst(envContent, 'BOOM_FRAME', Math.round(AUDIO_TOTAL_FRAMES * 0.42));
  const MAIN_DROP_FRAME = extractNumericConst(envContent, 'MAIN_DROP_FRAME', Math.round(AUDIO_TOTAL_FRAMES * 0.66));

  const subMatch = content.match(/export\s+const\s+SUBTITLES(?:\s*:\s*[^=]+)?\s*=\s*(\[[\s\S]*?\])\s*;/);
  if (!subMatch) {
    throw new Error('未能从 src/data/storyData.ts 解析出 SUBTITLES 数组');
  }

  const sandbox = {
    FPS,
    AUDIO_TOTAL_FRAMES,
    TOTAL_FRAMES: AUDIO_TOTAL_FRAMES,
    HOOK_DROP_FRAME,
    BOOM_FRAME,
    MAIN_DROP_FRAME,
    result: [],
  };
  vm.runInNewContext(`result = ${subMatch[1]};`, sandbox, { timeout: 1000 });
  if (!Array.isArray(sandbox.result)) {
    throw new Error('SUBTITLES 解析结果不是数组');
  }

  const subtitles = sandbox.result.map((item) => ({
    start: Number(item.start) || 0,
    end: Number(item.end) || 0,
    text: String(item.text || ''),
    accent: item.accent ? String(item.accent) : '',
  }));

  return { fps: FPS, totalFrames: AUDIO_TOTAL_FRAMES, subtitles };
}

function extractArrayLiteral(content, exportName) {
  const re = new RegExp(`export\\s+const\\s+${exportName}(?:\\s*:\\s*[^=]+)?\\s*=\\s*`);
  const m = re.exec(content);
  if (!m) return null;
  const start = content.indexOf('[', m.index + m[0].length);
  if (start < 0) return null;
  let depth = 0;
  let quote = null;
  let escaped = false;
  for (let i = start; i < content.length; i += 1) {
    const ch = content[i];
    if (quote) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '[') depth += 1;
    else if (ch === ']') {
      depth -= 1;
      if (depth === 0) return content.slice(start, i + 1);
    }
  }
  return null;
}

/**
 * 解析 storyData.ts 里的 SCENES（每幕的大字 headline / 副标题 / 时间轴），
 * 用于 AI 诊断判断「前 3 秒画面大字」和中段冲突节点，而不是只看字幕。
 */
export function parseScenesFromFile(storyDataPath) {
  if (!fs.existsSync(storyDataPath)) return { scenes: [], fps: 60, totalFrames: 0 };
  const content = fs.readFileSync(storyDataPath, 'utf8');
  const envPath = path.join(path.dirname(storyDataPath), 'audioEnvelope.ts');
  const envContent = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';

  const FPS = extractNumericConst(content, 'FPS', 60);
  const AUDIO_TOTAL_FRAMES = extractNumericConst(envContent, 'AUDIO_TOTAL_FRAMES', 5640);
  const HOOK_DROP_FRAME = extractNumericConst(envContent, 'HOOK_DROP_FRAME', Math.round(AUDIO_TOTAL_FRAMES * 0.12));
  const BOOM_FRAME = extractNumericConst(envContent, 'BOOM_FRAME', Math.round(AUDIO_TOTAL_FRAMES * 0.42));
  const MAIN_DROP_FRAME = extractNumericConst(envContent, 'MAIN_DROP_FRAME', Math.round(AUDIO_TOTAL_FRAMES * 0.66));

  const literal = extractArrayLiteral(content, 'SCENES');
  if (!literal) return { scenes: [], fps: FPS, totalFrames: AUDIO_TOTAL_FRAMES };

  const sandbox = {
    FPS,
    AUDIO_TOTAL_FRAMES,
    TOTAL_FRAMES: AUDIO_TOTAL_FRAMES,
    HOOK_DROP_FRAME,
    BOOM_FRAME,
    MAIN_DROP_FRAME,
    KICK_FRAMES: [],
    SWELL_FRAMES: [],
    result: [],
  };
  try {
    vm.runInNewContext(`result = ${literal};`, sandbox, { timeout: 1000 });
  } catch {
    return { scenes: [], fps: FPS, totalFrames: AUDIO_TOTAL_FRAMES };
  }
  const scenes = (Array.isArray(sandbox.result) ? sandbox.result : [])
    .filter((s) => s && typeof s === 'object')
    .map((s) => ({
      id: String(s.id || ''),
      start: Number(s.start) || 0,
      end: Number(s.end) || 0,
      mood: String(s.mood || ''),
      dateLabel: String(s.dateLabel || ''),
      chapterTitle: String(s.chapterTitle || ''),
      headline: String(s.headline || ''),
      subline: String(s.subline || ''),
    }));
  return { scenes, fps: FPS, totalFrames: AUDIO_TOTAL_FRAMES };
}

function escapeTsSingleQuote(s) {
  return String(s || '')
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/\r?\n/g, ' ');
}

export function replaceSubtitlesInFile(storyDataPath, newSubtitles) {
  if (!fs.existsSync(storyDataPath)) {
    throw new Error('未找到 src/data/storyData.ts');
  }
  const content = fs.readFileSync(storyDataPath, 'utf8');
  const pattern = /(export\s+const\s+SUBTITLES(?:\s*:\s*[^=]+)?\s*=\s*)\[[\s\S]*?\];/;
  if (!pattern.test(content)) {
    throw new Error('未能在 src/data/storyData.ts 中定位 SUBTITLES 定义块');
  }

  const lines = newSubtitles.map((cue) => {
    const start = Math.max(0, Math.round(Number(cue.start) || 0));
    const end = Math.max(start + 10, Math.round(Number(cue.end) || start + 60));
    const text = escapeTsSingleQuote(cue.text);
    const accent = cue.accent ? escapeTsSingleQuote(cue.accent) : '';
    if (accent) {
      return `  { start: ${start}, end: ${end}, text: '${text}', accent: '${accent}' },`;
    }
    return `  { start: ${start}, end: ${end}, text: '${text}' },`;
  });

  const replacement = `$1[\n${lines.join('\n')}\n];`;
  const updated = content.replace(pattern, replacement);
  fs.writeFileSync(storyDataPath, updated, 'utf8');
  return newSubtitles;
}

function runAsync(cmd, args, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, shell: false, windowsHide: true });
    let errBuf = '';
    child.stderr.on('data', (d) => {
      errBuf += d.toString('utf8');
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`${path.basename(cmd)} exited ${code}: ${errBuf.slice(-300)}`));
    });
  });
}

function probeDurationSec(ffprobeExe, filePath) {
  const out = execFileSync(
    ffprobeExe,
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', filePath],
    { windowsHide: true, encoding: 'utf8', timeout: 10000 }
  );
  return parseFloat(out.trim()) || 0;
}

function buildAtempoFilters(speedFactor) {
  const filters = [];
  let remaining = Math.min(1.45, Math.max(0.85, speedFactor));
  while (remaining > 2.0) {
    filters.push('atempo=2.0');
    remaining /= 2.0;
  }
  if (Math.abs(remaining - 1.0) > 0.015) {
    filters.push(`atempo=${remaining.toFixed(3)}`);
  }
  return filters.join(',');
}

async function synthesizeCueEdgeTts(text, voice, rateStr, outMp3, cwd) {
  try {
    await runAsync(EDGE_TTS_EXE, ['--voice', voice, '--rate', rateStr, '--text', text, '--write-media', outMp3], cwd);
    return;
  } catch {
    // Fallback to python -m edge_tts (either inside .tts-venv or global PATH)
  }
  try {
    await runAsync(
      TTS_PYTHON_EXE,
      ['-m', 'edge_tts', '--voice', voice, '--rate', rateStr, '--text', text, '--write-media', outMp3],
      cwd
    );
    return;
  } catch {
    // Throw unified error for Windows SAPI fallback
  }
  throw new Error('edge-tts 环境不可用');
}

function synthesizeCueWindowsSapi(text, outWav) {
  const b64 = Buffer.from(String(text || ''), 'utf8').toString('base64');
  const script = [
    'Add-Type -AssemblyName System.Speech',
    '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer',
    'try { $s.SelectVoice("Microsoft Huihui Desktop") } catch {}',
    '$s.Rate = 2',
    `$t = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${b64}'))`,
    `$s.SetOutputToWaveFile('${outWav.replace(/'/g, "''")}')`,
    '$s.Speak($t)',
    '$s.Dispose()',
  ].join('; ');
  execFileSync('powershell.exe', ['-NoProfile', '-Command', script], { windowsHide: true, timeout: 20000 });
}

export async function synthesizeVoiceoverAndMix({
  projectDir,
  voice = 'zh-CN-YunjianNeural',
  rate = '+10%',
  bgmDuckLevel = 0.28,
  ffmpegExe,
  ffprobeExe,
  onLog,
  onProgress,
  isCancelled,
}) {
  const storyPath = path.join(projectDir, 'src', 'data', 'storyData.ts');
  const { fps, totalFrames, subtitles } = parseSubtitlesFromFile(storyPath);
  const cues = subtitles.filter((c) => c.text && c.text.trim().length > 0);
  if (cues.length === 0) {
    throw new Error('没有可配音的字幕条目');
  }

  const totalSec = totalFrames / fps;
  const tmpDir = path.join(projectDir, 'out', 'tmp_tts');
  fs.mkdirSync(tmpDir, { recursive: true });

  let edgeOk = true;
  const timedClips = [];

  onLog(`🎙️ 开始生成 ${cues.length} 条字幕 AI 旁白 (音色=${voice}, 语速=${rate})...`);

  for (let i = 0; i < cues.length; i++) {
    if (isCancelled && isCancelled()) throw new Error('任务已被用户取消');
    const cue = cues[i];
    const startSec = cue.start / fps;
    const slotSec = Math.max(0.6, (cue.end - cue.start) / fps - 0.08);
    const rawMp3 = path.join(tmpDir, `cue_${String(i).padStart(3, '0')}.mp3`);
    const rawWav = path.join(tmpDir, `cue_${String(i).padStart(3, '0')}_raw.wav`);
    const fitWav = path.join(tmpDir, `cue_${String(i).padStart(3, '0')}_fit.wav`);

    let sourceAudio = rawMp3;
    if (edgeOk) {
      try {
        await synthesizeCueEdgeTts(cue.text, voice, rate, rawMp3, projectDir);
      } catch (err) {
        edgeOk = false;
        onLog(`⚠️ Edge-TTS 在线合成不可用 (${err.message.slice(0, 80)})，自动切换 Windows 本地中文语音...`);
        synthesizeCueWindowsSapi(cue.text, rawWav);
        sourceAudio = rawWav;
      }
    } else {
      synthesizeCueWindowsSapi(cue.text, rawWav);
      sourceAudio = rawWav;
    }

    const dur = probeDurationSec(ffprobeExe, sourceAudio);
    const ratio = dur > slotSec ? dur / slotSec : 1.0;
    const tempoFilter = ratio > 1.02 ? buildAtempoFilters(ratio) : '';
    const filterChain = tempoFilter ? `${tempoFilter},aresample=44100` : 'aresample=44100';

    execFileSync(
      ffmpegExe,
      ['-y', '-i', sourceAudio, '-af', filterChain, '-ac', '2', '-ar', '44100', '-acodec', 'pcm_s16le', fitWav, '-loglevel', 'error'],
      { cwd: projectDir, windowsHide: true, timeout: 20000 }
    );

    timedClips.push({ path: fitWav, delayMs: Math.max(0, Math.round(startSec * 1000)) });
    onLog(`[语音合成] ${i + 1}/${cues.length} "${cue.text.slice(0, 22)}..."`);
    if (onProgress) {
      onProgress(Math.round(((i + 1) / cues.length) * 80), `语音合成 ${i + 1}/${cues.length}`);
    }
  }

  if (isCancelled && isCancelled()) throw new Error('任务已被用户取消');
  onLog('🎚️ 正在将所有语音精准卡点拼接为独立音轨 public/voiceover.wav...');

  // Mix timed voice clips into batch files to keep FFmpeg filter graph fast
  const batchSize = 18;
  const batchFiles = [];
  for (let b = 0; b < timedClips.length; b += batchSize) {
    const slice = timedClips.slice(b, b + batchSize);
    const args = ['-y', '-f', 'lavfi', '-t', totalSec.toFixed(3), '-i', 'anullsrc=r=44100:cl=stereo'];
    const filters = ['[0:a]volume=0[base]'];
    const mixTags = ['[base]'];
    slice.forEach((clip, idx) => {
      args.push('-i', clip.path);
      const inIdx = idx + 1;
      const tag = `[v${idx}]`;
      filters.push(`[${inIdx}:a]adelay=${clip.delayMs}|${clip.delayMs}${tag}`);
      mixTags.push(tag);
    });
    filters.push(`${mixTags.join('')}amix=inputs=${mixTags.length}:duration=first:normalize=0,volume=1.18[out]`);
    const batchOut = path.join(tmpDir, `batch_${b}.wav`);
    execFileSync(
      ffmpegExe,
      [...args, '-filter_complex', filters.join(';'), '-map', '[out]', '-ac', '2', '-ar', '44100', batchOut, '-loglevel', 'error'],
      { cwd: projectDir, windowsHide: true, timeout: 60000 }
    );
    batchFiles.push(batchOut);
  }

  const voiceoverWav = path.join(projectDir, 'public', 'voiceover.wav');
  if (batchFiles.length === 1) {
    fs.copyFileSync(batchFiles[0], voiceoverWav);
  } else {
    const mergeArgs = ['-y'];
    const tags = [];
    batchFiles.forEach((bf, idx) => {
      mergeArgs.push('-i', bf);
      tags.push(`[${idx}:a]`);
    });
    const fc = `${tags.join('')}amix=inputs=${batchFiles.length}:duration=first:normalize=0[out]`;
    execFileSync(
      ffmpegExe,
      [...mergeArgs, '-filter_complex', fc, '-map', '[out]', '-ac', '2', '-ar', '44100', voiceoverWav, '-loglevel', 'error'],
      { cwd: projectDir, windowsHide: true, timeout: 60000 }
    );
  }

  // Backup clean music track before mixing
  const bgmM4a = path.join(projectDir, 'public', 'bgm.m4a');
  const bgmWav = path.join(projectDir, 'public', 'bgm.wav');
  const bgmOrigM4a = path.join(projectDir, 'public', 'bgm_orig_music.m4a');
  if (!fs.existsSync(bgmOrigM4a) && fs.existsSync(bgmM4a)) {
    fs.copyFileSync(bgmM4a, bgmOrigM4a);
  }

  const musicInput = fs.existsSync(bgmOrigM4a) ? bgmOrigM4a : fs.existsSync(bgmWav) ? bgmWav : null;
  const duckVol = Math.min(0.85, Math.max(0.1, Number(bgmDuckLevel) || 0.28));

  onLog(`🎛️ 正在与原配乐做自动闪避混音 (BGM 闪避音量=${duckVol})...`);
  if (musicInput) {
    // Sidechain compress BGM under voiceover + blend cleanly
    const filterComplex = [
      `[0:a]aformat=sample_rates=44100:channel_layouts=stereo,volume=${duckVol.toFixed(2)}[bgmA]`,
      `[1:a]aformat=sample_rates=44100:channel_layouts=stereo,volume=1.35,asplit=2[voSC][voMix]`,
      `[bgmA][voSC]sidechaincompress=threshold=0.015:ratio=6:attack=35:release=300[ducked]`,
      `[ducked][voMix]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.95[out]`,
    ].join(';');
    execFileSync(
      ffmpegExe,
      ['-y', '-i', musicInput, '-i', voiceoverWav, '-filter_complex', filterComplex, '-map', '[out]', '-ac', '2', '-ar', '44100', '-acodec', 'pcm_s16le', bgmWav, '-loglevel', 'error'],
      { cwd: projectDir, windowsHide: true, timeout: 60000 }
    );
    execFileSync(
      ffmpegExe,
      ['-y', '-i', bgmWav, '-c:a', 'aac', '-b:a', '192k', bgmM4a, '-loglevel', 'error'],
      { cwd: projectDir, windowsHide: true, timeout: 60000 }
    );
  } else {
    fs.copyFileSync(voiceoverWav, bgmWav);
    execFileSync(
      ffmpegExe,
      ['-y', '-i', bgmWav, '-c:a', 'aac', '-b:a', '192k', bgmM4a, '-loglevel', 'error'],
      { cwd: projectDir, windowsHide: true, timeout: 60000 }
    );
  }

  if (onProgress) onProgress(88, '混音完成，准备刷新预览');
  return { count: cues.length, usedEdgeTts: edgeOk };
}

export function clearVoiceoverRestoreBgm(projectDir, ffmpegExe) {
  const bgmOrigM4a = path.join(projectDir, 'public', 'bgm_orig_music.m4a');
  const bgmM4a = path.join(projectDir, 'public', 'bgm.m4a');
  const bgmWav = path.join(projectDir, 'public', 'bgm.wav');
  if (!fs.existsSync(bgmOrigM4a)) {
    throw new Error('未找到原始纯音乐备份 public/bgm_orig_music.m4a');
  }
  fs.copyFileSync(bgmOrigM4a, bgmM4a);
  execFileSync(
    ffmpegExe,
    ['-y', '-i', bgmM4a, '-acodec', 'pcm_s16le', '-ar', '44100', '-ac', '2', bgmWav, '-loglevel', 'error'],
    { cwd: projectDir, windowsHide: true, timeout: 30000 }
  );
  return true;
}
