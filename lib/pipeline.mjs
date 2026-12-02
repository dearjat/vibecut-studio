import { spawn, execSync, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assetLibrary, STYLE_PRESETS } from './assets.mjs';
import {
  isUniversalProject,
  MOOD_MODES,
  parseAudioEnvelopeFile,
  planBeatLockedTimeline,
  PROP_TYPES,
  readUniversalSpec,
  resnapUniversalProjectToAudio,
  snapStorySpecToProject,
  switchUniversalProjectAspect,
  syncSubtitlesBackToSpec,
  TRANSITION_TYPES,
} from './beat-planner.mjs';
import { quotaManager, runCleanAgyJson } from './quota.mjs';
import { applySyncedSfx } from './sfx-engine.mjs';
import {
  clearVoiceoverRestoreBgm,
  parseScenesFromFile,
  parseSubtitlesFromFile,
  replaceSubtitlesInFile,
  synthesizeVoiceoverAndMix,
} from './voiceover.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const STUDIO_ROOT = path.resolve(__dirname, '..');
export const ENGINE_DIR = path.join(STUDIO_ROOT, 'engine');
export const WORKSPACE_ROOT = path.resolve(STUDIO_ROOT, '..');
export const TEMPLATE_DIR = path.join(WORKSPACE_ROOT, 'video-factory-template');
export const REF_PROJECT_DIR = path.join(WORKSPACE_ROOT, 'duanyongping-netease-video');
export const DATA_DIR = path.join(STUDIO_ROOT, 'data');
export const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
export const JOBS_FILE = path.join(DATA_DIR, 'jobs.json');
export const DESKTOP_DIR = path.join(process.env.USERPROFILE || os.homedir(), 'Desktop');

fs.mkdirSync(UPLOADS_DIR, { recursive: true });

function resolveExe(candidates, fallbackName) {
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return fallbackName;
}

const LOCAL_APPDATA = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
export const AGY_EXE = resolveExe(
  [path.join(LOCAL_APPDATA, 'agy', 'bin', 'agy.exe')],
  'agy.exe'
);
export const NODE_EXE = process.execPath;
export const GIT_EXE = resolveExe(['C:\\Program Files\\Git\\cmd\\git.exe'], 'git');
const FFMPEG_BIN_DIR = path.join(
  LOCAL_APPDATA,
  'Microsoft',
  'WinGet',
  'Packages',
  'Gyan.FFmpeg_Microsoft.Winget.Source_8wekyb3d8bbwe',
  'ffmpeg-9.0.2-full_build',
  'bin'
);
export const FFMPEG_EXE = resolveExe([path.join(FFMPEG_BIN_DIR, 'ffmpeg.exe')], 'ffmpeg');
export const FFPROBE_EXE = resolveExe([path.join(FFMPEG_BIN_DIR, 'ffprobe.exe')], 'ffprobe');

export function buildSpawnEnv() {
  const extraDirs = [
    path.dirname(AGY_EXE),
    path.dirname(FFMPEG_EXE),
    'C:\\Program Files\\nodejs',
    'C:\\Program Files\\Git\\cmd',
    path.join(LOCAL_APPDATA, 'Microsoft', 'WinGet', 'Packages', 'astral-sh.uv_Microsoft.Winget.Source_8wekyb3d8bbwe'),
  ];
  const curPath = process.env.Path || process.env.PATH || '';
  const merged = [...extraDirs.filter((d) => fs.existsSync(d)), curPath].join(';');
  return {
    ...process.env,
    Path: merged,
    PATH: merged,
    PYTHONIOENCODING: 'utf-8',
  };
}

export function extractDouyinUrl(rawText) {
  if (!rawText) return '';
  const m = rawText.match(/https?:\/\/(?:v\.douyin\.com|www\.douyin\.com|www\.iesdouyin\.com)\/[^\s，。！？"']+/i);
  return m ? m[0].replace(/\/+$/, '') : rawText.trim();
}

export function slugifyTitle(title) {
  const ascii = (title || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 26);
  const stamp = new Date().toISOString().slice(5, 16).replace(/[-:T]/g, '');
  const rnd = crypto.randomBytes(2).toString('hex');
  return `video-${ascii || 'story'}-${stamp}-${rnd}`;
}

export function sanitizeFolderName(title) {
  return (title || '短视频作品')
    .replace(/[\\/:*?"<>|]/g, '_')
    .trim()
    .slice(0, 32) || '短视频作品';
}

// Reusable proportional beat analyzer template (works cleanly for any audio length 15s-300s+)
const ANALYZE_BEATS_SCRIPT = `import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const wavPath = path.join(root, 'public', 'bgm.wav');
const outPath = path.join(root, 'src', 'data', 'audioEnvelope.ts');

const buf = fs.readFileSync(wavPath);
if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
  throw new Error('Invalid WAV header');
}

let offset = 12;
let sampleRate = 44100;
let channels = 2;
let bitsPerSample = 16;
let dataOffset = -1;
let dataSize = 0;

while (offset + 8 <= buf.length) {
  const chunkId = buf.toString('ascii', offset, offset + 4);
  const chunkSize = buf.readUInt32LE(offset + 4);
  if (chunkId === 'fmt ') {
    channels = buf.readUInt16LE(offset + 10);
    sampleRate = buf.readUInt32LE(offset + 12);
    bitsPerSample = buf.readUInt16LE(offset + 22);
  } else if (chunkId === 'data') {
    dataOffset = offset + 8;
    dataSize = Math.min(chunkSize, buf.length - dataOffset);
    break;
  }
  offset += 8 + chunkSize + (chunkSize % 2);
}

if (dataOffset < 0 || bitsPerSample !== 16) {
  throw new Error(\`Unsupported WAV format: dataOffset=\${dataOffset}, bits=\${bitsPerSample}\`);
}

const bytesPerSampleFrame = channels * 2;
const totalAudioSamples = Math.floor(dataSize / bytesPerSampleFrame);
const durationSec = totalAudioSamples / sampleRate;
const FPS = 60;
const totalFrames = Math.max(60, Math.round(durationSec * FPS));

const mono = new Float32Array(totalAudioSamples);
const low = new Float32Array(totalAudioSamples);
let lp1 = 0;
let lp2 = 0;
const alpha = 0.022;

for (let i = 0; i < totalAudioSamples; i++) {
  const p = dataOffset + i * bytesPerSampleFrame;
  let sum = 0;
  for (let c = 0; c < channels; c++) {
    sum += buf.readInt16LE(p + c * 2) / 32768;
  }
  const x = sum / channels;
  mono[i] = x;
  lp1 += alpha * (x - lp1);
  lp2 += alpha * (lp1 - lp2);
  low[i] = lp2;
}

const rmsRaw = new Float32Array(totalFrames);
const bassRaw = new Float32Array(totalFrames);
let maxRms = 1e-6;
let maxBass = 1e-6;

for (let f = 0; f < totalFrames; f++) {
  const s0 = Math.floor((f / FPS) * sampleRate);
  const s1 = Math.min(totalAudioSamples, Math.floor(((f + 1) / FPS) * sampleRate));
  const count = Math.max(1, s1 - s0);
  let sumSq = 0;
  let bassSq = 0;
  for (let i = s0; i < s1; i++) {
    sumSq += mono[i] * mono[i];
    bassSq += low[i] * low[i];
  }
  const r = Math.sqrt(sumSq / count);
  const b = Math.sqrt(bassSq / count);
  rmsRaw[f] = r;
  bassRaw[f] = b;
  if (r > maxRms) maxRms = r;
  if (b > maxBass) maxBass = b;
}

const kickRaw = new Float32Array(totalFrames);
let maxKick = 1e-6;
for (let f = 1; f < totalFrames; f++) {
  const flux = Math.max(0, bassRaw[f] - bassRaw[f - 1] * 0.88);
  kickRaw[f] = flux;
  if (flux > maxKick) maxKick = flux;
}

const rmsU8 = new Uint8Array(totalFrames);
const bassU8 = new Uint8Array(totalFrames);
const kickU8 = new Uint8Array(totalFrames);

for (let f = 0; f < totalFrames; f++) {
  rmsU8[f] = Math.min(255, Math.round((rmsRaw[f] / maxRms) * 255));
  bassU8[f] = Math.min(255, Math.round((bassRaw[f] / maxBass) * 255));
  kickU8[f] = Math.min(255, Math.round(Math.pow(kickRaw[f] / maxKick, 0.72) * 255));
}

function detectPeaks(fStart, fEnd, arr, minVal, minGapFrames) {
  const cands = [];
  for (let f = Math.max(1, fStart); f < Math.min(totalFrames - 1, fEnd); f++) {
    if (arr[f] >= minVal && arr[f] >= arr[f - 1] && arr[f] >= arr[f + 1]) {
      cands.push({ f, v: arr[f] });
    }
  }
  cands.sort((a, b) => b.v - a.v);
  const picked = [];
  for (const c of cands) {
    if (picked.every((p) => Math.abs(p - c.f) >= minGapFrames)) {
      picked.push(c.f);
    }
  }
  picked.sort((a, b) => a - b);
  return picked;
}

const kickFrames = detectPeaks(15, totalFrames - 15, kickU8, 46, 20);
const swellFrames = detectPeaks(Math.round(totalFrames * 0.35), Math.round(totalFrames * 0.70), rmsU8, 95, 70);

const findMaxAttack = (f0, f1, arr) => {
  let bestF = Math.max(1, Math.min(totalFrames - 2, f0));
  let bestV = -1;
  for (let f = Math.max(1, f0); f <= Math.min(totalFrames - 2, f1); f++) {
    if (arr[f] > bestV) {
      bestV = arr[f];
      bestF = f;
    }
  }
  return bestF;
};

const HOOK_DROP_FRAME = findMaxAttack(Math.round(totalFrames * 0.08), Math.round(totalFrames * 0.16), kickU8);
const BOOM_FRAME = findMaxAttack(Math.round(totalFrames * 0.38), Math.round(totalFrames * 0.48), rmsU8);
const MAIN_DROP_FRAME = findMaxAttack(Math.round(totalFrames * 0.62), Math.round(totalFrames * 0.74), kickU8);

const rmsB64 = Buffer.from(rmsU8).toString('base64');
const bassB64 = Buffer.from(bassU8).toString('base64');
const kickB64 = Buffer.from(kickU8).toString('base64');

const tsOut = \`// Auto-generated by scripts/analyze-beats.mjs from public/bgm.wav
export const AUDIO_DURATION_SEC = \${durationSec.toFixed(4)};
export const AUDIO_TOTAL_FRAMES = \${totalFrames};
export const AUDIO_FPS = \${FPS};

export const HOOK_DROP_FRAME = \${HOOK_DROP_FRAME};
export const BOOM_FRAME = \${BOOM_FRAME};
export const MAIN_DROP_FRAME = \${MAIN_DROP_FRAME};

export const KICK_FRAMES: number[] = \${JSON.stringify(kickFrames)};
export const SWELL_FRAMES: number[] = \${JSON.stringify(swellFrames)};

const RMS_B64 = '\${rmsB64}';
const BASS_B64 = '\${bassB64}';
const KICK_B64 = '\${kickB64}';

function decodeB64(b64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(b64, 'base64'));
  }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const RMS_ARR = decodeB64(RMS_B64);
const BASS_ARR = decodeB64(BASS_B64);
const KICK_ARR = decodeB64(KICK_B64);

export interface AudioFrame {
  rms: number;
  bass: number;
  kick: number;
}

export function getAudioFrame(frame: number): AudioFrame {
  const idx = Math.max(0, Math.min(AUDIO_TOTAL_FRAMES - 1, Math.round(frame)));
  return {
    rms: (RMS_ARR[idx] ?? 0) / 255,
    bass: (BASS_ARR[idx] ?? 0) / 255,
    kick: (KICK_ARR[idx] ?? 0) / 255,
  };
}
\`;

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, tsOut, 'utf8');
console.log(
  \`Generated \${outPath}: duration=\${durationSec.toFixed(3)}s, frames=\${totalFrames}, kicks=\${kickFrames.length}, HOOK=\${HOOK_DROP_FRAME}, BOOM=\${BOOM_FRAME}, DROP=\${MAIN_DROP_FRAME}\`
);
`;

class JobManager {
  constructor() {
    this.jobs = [];
    this.listeners = new Map(); // jobId -> Set(res)
    this.activeJobId = null;
    this.activeRunToken = null;
    this.activeChild = null;
    this.loadJobs();
  }

  startRun(job, step, label) {
    const runToken = crypto.randomUUID();
    this.activeJobId = job.id;
    this.activeRunToken = runToken;
    job.cancelRequested = false;
    this.updateJobState(job, {
      status: 'running',
      step,
      error: null,
      currentStepLabel: label,
    });
    return runToken;
  }

  isRunActive(job, runToken) {
    return !job.cancelRequested && this.activeJobId === job.id && this.activeRunToken === runToken;
  }

  detectAspectRatioFromProject(pDir, fallback = '16:9') {
    try {
      const storyPath = path.join(pDir, 'src', 'data', 'storyData.ts');
      if (fs.existsSync(storyPath)) {
        const text = fs.readFileSync(storyPath, 'utf8');
        if (/WIDTH\s*=\s*1920/.test(text)) return '16:9';
        if (/WIDTH\s*=\s*1080/.test(text)) return '9:16';
      }
    } catch {
      // ignore read errors
    }
    return fallback;
  }

  syncWavFromM4a(pDir) {
    const m4aPath = path.join(pDir, 'public', 'bgm.m4a');
    const wavPath = path.join(pDir, 'public', 'bgm.wav');
    if (!fs.existsSync(m4aPath)) return false;
    try {
      execSync(
        `"${FFMPEG_EXE}" -y -i "${m4aPath}" -acodec pcm_s16le -ar 44100 -ac 2 "${wavPath}" -loglevel error`,
        { cwd: pDir, windowsHide: true, timeout: 30000 }
      );
      return true;
    } catch {
      return false;
    }
  }

  killJobProcesses(job) {
    if (this.activeChild && this.activeChild.pid) {
      const pid = this.activeChild.pid;
      try {
        execSync(`taskkill /PID ${pid} /T /F`, { windowsHide: true });
      } catch {
        // ignore if already exited
      }
      try {
        this.activeChild.kill('SIGKILL');
      } catch {
        // ignore
      }
      this.activeChild = null;
    }

    const safeSlug = String(job.projectSlug || '').replace(/['"$`]/g, '');
    const safeTitle = String(job.title || '').replace(/['"$`]/g, '').slice(0, 24);
    const filters = [];
    if (safeSlug) filters.push(`$_.CommandLine -like '*${safeSlug}*'`);
    if (safeTitle) filters.push(`$_.CommandLine -like '*${safeTitle}*'`);
    if (filters.length > 0) {
      const psCmd = `Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'agy.exe' -and (${filters.join(' -or ')}) } | ForEach-Object { taskkill /PID $_.ProcessId /T /F 2>$null }`;
      try {
        execSync(`powershell.exe -NoProfile -Command "${psCmd}"`, {
          windowsHide: true,
          timeout: 8000,
        });
      } catch {
        // ignore if no matching process
      }
    }
  }

  getLatestMtimeMs(targetPath) {
    if (!fs.existsSync(targetPath)) return 0;
    const st = fs.statSync(targetPath);
    if (!st.isDirectory()) return st.mtimeMs;
    let latest = 0;
    for (const entry of fs.readdirSync(targetPath, { withFileTypes: true })) {
      if (['node_modules', '.git', 'out'].includes(entry.name)) continue;
      const m = this.getLatestMtimeMs(path.join(targetPath, entry.name));
      if (m > latest) latest = m;
    }
    return latest;
  }

  isFinalVideoFresh(pDir) {
    const finalFile = this.findFinalVideo(pDir);
    if (!finalFile || !fs.existsSync(finalFile)) return false;
    const finalStat = fs.statSync(finalFile);
    if (finalStat.size < 1024 * 1024) return false;
    const latestSrc = Math.max(
      this.getLatestMtimeMs(path.join(pDir, 'src')),
      this.getLatestMtimeMs(path.join(pDir, 'public', 'bgm.m4a'))
    );
    return finalStat.mtimeMs >= latestSrc;
  }

  getHeadCommit(pDir) {
    if (!pDir || !fs.existsSync(path.join(pDir, '.git'))) return '';
    try {
      return execFileSync(GIT_EXE, ['rev-parse', 'HEAD'], {
        cwd: pDir,
        env: buildSpawnEnv(),
        encoding: 'utf8',
        windowsHide: true,
        timeout: 8000,
      }).trim();
    } catch {
      return '';
    }
  }

  isPreviewFresh(pDir) {
    const previewFile = this.findPreviewVideo(pDir);
    if (!previewFile) return false;
    const previewStat = fs.statSync(previewFile);
    const latestSrc = Math.max(
      this.getLatestMtimeMs(path.join(pDir, 'src')),
      this.getLatestMtimeMs(path.join(pDir, 'public'))
    );
    return previewStat.mtimeMs >= latestSrc - 2000;
  }

  getJobStory(jobId) {
    const job = this.getJob(jobId);
    if (!job) throw new Error('任务不存在');
    const storyPath = path.join(job.projectDir, 'src', 'data', 'storyData.ts');
    const parsed = parseSubtitlesFromFile(storyPath);
    let scenes = [];
    try {
      scenes = parseScenesFromFile(storyPath).scenes;
    } catch {
      scenes = [];
    }
    const copyPath = path.join(job.projectDir, '抖音爆款文案.txt');
    const copyText = fs.existsSync(copyPath) ? fs.readFileSync(copyPath, 'utf8') : '';
    return { ...parsed, scenes, copyText };
  }

  ensureProjectEnvironment(job) {
    const repairs = [];
    const pDir = job.projectDir;
    if (!pDir || !fs.existsSync(pDir)) return repairs;

    // 1. Ensure node_modules NTFS junction exists (prefer engine/node_modules, fallback to REF_PROJECT_DIR)
    const nmDst = path.join(pDir, 'node_modules');
    const nmCandidates = [path.join(ENGINE_DIR, 'node_modules'), path.join(REF_PROJECT_DIR, 'node_modules')];
    const nmSrc = nmCandidates.find((p) => fs.existsSync(p));
    if (!fs.existsSync(nmDst) && nmSrc) {
      execSync(`cmd.exe /c mklink /J "${nmDst}" "${nmSrc}"`, { windowsHide: true });
      repairs.push('已重新挂载 node_modules 依赖环境');
    }

    // 2. Sync public/bgm.wav <-> public/bgm.m4a if one is missing
    const wavPath = path.join(pDir, 'public', 'bgm.wav');
    const m4aPath = path.join(pDir, 'public', 'bgm.m4a');
    if (!fs.existsSync(wavPath) && fs.existsSync(m4aPath)) {
      if (this.syncWavFromM4a(pDir)) repairs.push('已从 bgm.m4a 自动重建 bgm.wav');
    } else if (!fs.existsSync(m4aPath) && fs.existsSync(wavPath)) {
      try {
        execSync(`"${FFMPEG_EXE}" -y -i "${wavPath}" -c:a aac -b:a 192k "${m4aPath}" -loglevel error`, {
          cwd: pDir,
          windowsHide: true,
          timeout: 30000,
        });
        repairs.push('已从 bgm.wav 自动重建 bgm.m4a');
      } catch {
        // ignore
      }
    }

    // 3. Restore core render scripts if missing
    fs.mkdirSync(path.join(pDir, 'scripts'), { recursive: true });
    for (const rel of ['scripts/render-preview.mjs', 'scripts/render-final.mjs', 'scripts/no-audio-props.json']) {
      const dst = path.join(pDir, rel);
      const src = [ENGINE_DIR, TEMPLATE_DIR, REF_PROJECT_DIR]
        .map((base) => path.join(base, rel))
        .find((p) => fs.existsSync(p));
      if (!fs.existsSync(dst) && src) {
        fs.copyFileSync(src, dst);
        repairs.push(`已补齐缺失脚本 ${rel}`);
      }
    }

    return repairs;
  }

  collectDiagnostics(job) {
    const pDir = job.projectDir;
    const tscJs = path.join(pDir, 'node_modules', 'typescript', 'bin', 'tsc');
    let tscOk = true;
    let tscOutput = '';
    if (fs.existsSync(tscJs)) {
      try {
        execFileSync(NODE_EXE, [tscJs, '--noEmit'], {
          cwd: pDir,
          env: buildSpawnEnv(),
          windowsHide: true,
          timeout: 30000,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (e) {
        tscOk = false;
        tscOutput = `${e.stdout || ''}\n${e.stderr || ''}`.trim().slice(0, 3000);
      }
    }
    return {
      tscOk,
      tscOutput,
      tailLogs: (job.logs || []).slice(-35).join('\n'),
      error: job.error || '',
      failedStage: job.lastFailedStage || '',
    };
  }

  async runAutoFixInternal(job, runToken, { failedStage = 'manual', errorMessage = '', userHint = '', autoContinue = true } = {}) {
    if (!this.isRunActive(job, runToken)) return;
    this.updateJobState(job, {
      status: 'running',
      step: failedStage === 'finalize' ? 3 : job.step || 2,
      error: null,
      currentStepLabel: '🛠️ 正在自动诊断工程环境与 Bug 并尝试修复...',
    });
    this.appendLog(job, `🛠️ 开始自动诊断与修复 Bug (阶段=${failedStage})...`);

    const envFixes = this.ensureProjectEnvironment(job);
    for (const msg of envFixes) {
      this.appendLog(job, `[环境自检] ${msg}`);
    }

    const diag = this.collectDiagnostics(job);
    this.appendLog(
      job,
      diag.tscOk ? '[编译诊断] TypeScript 检查 0 错误' : `[编译诊断] 发现 TS 编译问题:\n${diag.tscOutput.slice(0, 800)}`
    );

    // Deterministic fast-path recovery when TypeScript is clean & error was runtime/env/ENOENT
    if (
      diag.tscOk &&
      !userHint &&
      failedStage === 'finalize' &&
      (String(errorMessage).includes('ENOENT') || envFixes.length > 0)
    ) {
      this.appendLog(job, '✅ 环境与编译诊断通过，无需 AI 改代码，直接自动重续导出流程！');
      await this.runStep3FinalizeInternal(job, runToken);
      return;
    }

    const fixPrompt = `你现在位于一个视频工程目录中，任务在执行过程中遇到了异常，请你自动诊断根本原因并修复 Bug：
- 失败阶段：${failedStage}
- 错误信息：${errorMessage || diag.error || '无明确错误字符串，请结合最近日志排查'}
${userHint ? `- 用户补充描述：${userHint}\n` : ''}- 当前必须严格保持的画幅：${job.aspectRatio}（严禁擅自更改横竖屏！）
- TypeScript 诊断结果：${diag.tscOk ? '0 错误通过' : `存在编译错误：\n${diag.tscOutput}`}

最近执行日志尾部：
\`\`\`
${diag.tailLogs.slice(-2600)}
\`\`\`

修复要求：
1. 精准定位并修复引发上述报错的根本 Bug（只改必要代码，完整保留用户现有的画幅、分镜剧情、图片素材与精修成果）；
2. 若涉及 \`DouyinCover16x9\` / \`DouyinCover3x4\` 导出报错，检查 \`src/Root.tsx\` 与 \`src/components/DouyinCovers.tsx\`；
3. 修复后必须运行 \`npx tsc --noEmit\` 直到 0 错误，并运行 \`node scripts/render-preview.mjs\` 验证预览渲染无报错（若 \`failedStage\` 为 \`finalize\`，无需手动跑 \`render-final.mjs\`，修复完成后后续流水线会自动接管导出）；
4. 完成后简明汇报修复了什么 Bug。`;

    await this.runAgyPrompt(job, fixPrompt, {
      resumeConversation: false,
      runToken,
      modelOverride: quotaManager.getModel('autofix', job.model === 'auto' ? '' : job.model),
    });
    if (!this.isRunActive(job, runToken)) return;

    await this.runTsc(job, job.projectDir, runToken);
    if (!this.isRunActive(job, runToken)) return;

    job.aspectRatio = this.detectAspectRatioFromProject(job.projectDir, job.aspectRatio);
    await this.commitCheckpoint(job, `fix: auto-repair (${failedStage})`, runToken);
    if (!this.isRunActive(job, runToken)) return;

    if (autoContinue && failedStage === 'finalize') {
      this.appendLog(job, '✅ Bug 已修复，正在自动继续完成第 3 步终版导出与桌面打包...');
      await this.runStep3FinalizeInternal(job, runToken);
      return;
    }

    this.activeJobId = null;
    this.activeRunToken = null;
    job.progress = null;
    const hasPreview = Boolean(this.findPreviewVideo(job.projectDir));
    this.updateJobState(job, {
      status: hasPreview ? 'preview_ready' : 'paused',
      error: null,
      currentStepLabel: '✅ 自动修复 Bug 完成，已更新工程并刷新预览！',
    });
    this.appendLog(job, '✅ 自动诊断修复完成！');
    this.drainQueue();
  }

  finishRun(job, patch) {
    this.activeJobId = null;
    this.activeRunToken = null;
    job.progress = null;
    this.updateJobState(job, patch);
    this.drainQueue();
  }

  async autoFixJob(jobId, { userHint = '', autoContinue = true } = {}) {
    this.ensureUnlocked();
    const job = this.getJob(jobId);
    if (!job) throw new Error('任务不存在');
    if (job.readonlyDemo) throw new Error('示范样片为只读项目');

    const failedStage = job.lastFailedStage || (job.step === 3 ? 'finalize' : 'manual');
    const errorMessage = job.error || '';
    const runToken = this.startRun(job, job.step || 2, '🛠️ 正在自动诊断并修复 Bug...');

    this.runAutoFixInternal(job, runToken, {
      failedStage,
      errorMessage,
      userHint: String(userHint || '').trim(),
      autoContinue: autoContinue !== false,
    }).catch((err) => {
      this.handleRunError(job, runToken, '自动修复失败', err, { failedStage, allowAutoFix: false });
    });

    return this.enrichJob(job);
  }

  handleRunError(job, runToken, labelPrefix, err, { failedStage = 'unknown', allowAutoFix = true } = {}) {
    if (job.cancelRequested || (runToken && this.activeRunToken !== runToken)) {
      return;
    }
    job.lastFailedStage = failedStage;
    this.appendLog(job, `❌ ${labelPrefix}: ${err.message}`);

    if (
      allowAutoFix &&
      job.autoFixEnabled !== false &&
      !job.readonlyDemo &&
      !job.cancelRequested &&
      this.activeRunToken === runToken
    ) {
      this.appendLog(job, '🛠️ 已开启自动修复 Bug：系统正在自动诊断并尝试修复（最多自动重试 1 次）...');
      this.runAutoFixInternal(job, runToken, {
        failedStage,
        errorMessage: err.message,
        autoContinue: failedStage === 'finalize',
      }).catch((fixErr) => {
        this.handleRunError(job, runToken, '自动修复失败', fixErr, { failedStage, allowAutoFix: false });
      });
      return;
    }

    if (this.activeRunToken === runToken) {
      this.activeJobId = null;
      this.activeRunToken = null;
      job.progress = null;
    }
    this.updateJobState(job, {
      status: 'error',
      error: err.message,
      currentStepLabel: `${labelPrefix}: ${err.message}（可点右上角「🛠️ 自动诊断修复 Bug」）`,
    });
    this.drainQueue();
  }

  async commitCheckpoint(job, message, runToken = null) {
    if (runToken && !this.isRunActive(job, runToken)) return;
    await this.runChild(job, 'git', ['add', '.'], job.projectDir, null, runToken);
    try {
      await this.runChild(job, 'git', ['commit', '-q', '-m', message], job.projectDir, null, runToken);
    } catch {
      // nothing new to commit
    }
  }

  loadJobs() {
    if (fs.existsSync(JOBS_FILE)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(JOBS_FILE, 'utf8'));
        if (Array.isArray(parsed)) {
          this.jobs = parsed.map((j) => {
            if (j.status === 'running') {
              return { ...j, status: 'paused', currentStepLabel: '服务曾重启，可继续操作' };
            }
            return j;
          });
        }
      } catch {
        this.jobs = [];
      }
    }

    // Seed showcase entry for the finished Duanyongping project if available
    if (!this.jobs.some((j) => j.id === 'duanyongping-demo') && fs.existsSync(REF_PROJECT_DIR)) {
      const desktopBundle = path.join(DESKTOP_DIR, '段永平百倍逆袭_抖音发布包');
      this.jobs.unshift({
        id: 'duanyongping-demo',
        readonlyDemo: true,
        title: '段永平 2001-2003 逆势百倍网易（已完稿示范）',
        topic:
          '2001年纳斯达克崩盘，网易股价跌至$0.64濒临退市，40岁段永平借钱押200万美元，熬过8年翻盘100倍+的真实逆袭故事。',
        douyinUrl: 'https://v.douyin.com/Ne1LKzsrRz0/',
        aspectRatio: '16:9',
        targetDurationSec: 94,
        model: 'gemini-4-neon-high',
        audioSource: 'preset',
        autoFinalize: false,
        projectSlug: 'duanyongping-netease-video',
        projectDir: REF_PROJECT_DIR,
        desktopDir: fs.existsSync(desktopBundle) ? desktopBundle : '',
        status: 'completed',
        step: 3,
        currentStepLabel: '1080p 60fps 终版 + 封面文案包已完成',
        createdAt: '2026-11-30T10:00:00Z',
        updatedAt: '2026-12-01T02:00:00Z',
        logs: [
          '[系统] 本项目为已完稿示范工程，可在右侧直接播放 1080p 终版成片、预览版及全套封面抽帧图。',
        ],
        error: null,
        conversationId: null,
      });
    }
    this.saveJobs();
  }

  saveJobs() {
    fs.writeFileSync(JOBS_FILE, JSON.stringify(this.jobs, null, 2), 'utf8');
  }

  getJob(id) {
    return this.jobs.find((j) => j.id === id) || null;
  }

  enrichJob(job) {
    if (!job) return null;
    const pDir = job.projectDir;
    const previewFile = this.findPreviewVideo(pDir);
    const finalFile = this.findFinalVideo(pDir);
    const stills = this.scanImages(pDir);
    const copyFile = this.findCopyFile(job);
    const previewStat = previewFile ? fs.statSync(previewFile) : null;
    const finalStat = finalFile ? fs.statSync(finalFile) : null;
    const queuedList = this.jobs.filter((j) => j.status === 'queued');
    const qIdx = job.status === 'queued' ? queuedList.length - queuedList.findIndex((j) => j.id === job.id) : 0;

    return {
      ...job,
      hasPreview: Boolean(previewFile),
      hasFinal: Boolean(finalFile),
      previewSizeMB: previewStat ? +(previewStat.size / 1048576).toFixed(2) : 0,
      finalSizeMB: finalStat ? +(finalStat.size / 1048576).toFixed(2) : 0,
      previewMtimeMs: previewStat ? Math.round(previewStat.mtimeMs) : 0,
      finalMtimeMs: finalStat ? Math.round(finalStat.mtimeMs) : 0,
      stills,
      hasCopyText: Boolean(copyFile),
      copyTextPreview: copyFile ? fs.readFileSync(copyFile, 'utf8').slice(0, 1800) : '',
      hasOriginalBgmBackup: Boolean(pDir && fs.existsSync(path.join(pDir, 'public', 'bgm_orig_music.m4a'))),
      hasVoiceoverTrack: Boolean(pDir && fs.existsSync(path.join(pDir, 'public', 'voiceover.wav'))),
      queuePosition: qIdx,
      isLockedByMe: this.activeJobId === job.id,
      busyWithOtherJob: Boolean(this.activeJobId && this.activeJobId !== job.id),
    };
  }

  findPreviewVideo(pDir) {
    if (!pDir) return null;
    for (const rel of ['out/preview_fast.mp4', 'out/preview_v4_fast.mp4']) {
      const full = path.join(pDir, rel);
      if (fs.existsSync(full)) return full;
    }
    return null;
  }

  findFinalVideo(pDir) {
    if (!pDir) return null;
    for (const rel of ['out/final_1080p60.mp4', 'out/duanyongping_netease_100x_final.mp4']) {
      const full = path.join(pDir, rel);
      if (fs.existsSync(full)) return full;
    }
    return null;
  }

  findCopyFile(job) {
    const candidates = [
      job.projectDir ? path.join(job.projectDir, '抖音爆款文案.txt') : '',
      job.desktopDir ? path.join(job.desktopDir, '抖音爆款文案与置顶评论.txt') : '',
      job.desktopDir ? path.join(job.desktopDir, '抖音爆款文案.txt') : '',
    ];
    for (const c of candidates) {
      if (c && fs.existsSync(c)) return c;
    }
    return null;
  }

  scanImages(pDir) {
    if (!pDir) return [];
    const covers = [];
    const coversDir = path.join(pDir, 'out', 'covers');
    if (fs.existsSync(coversDir)) {
      for (const f of fs.readdirSync(coversDir)) {
        if (/\.(png|jpe?g|webp)$/i.test(f)) {
          covers.push({
            name: f,
            folder: 'out/covers',
            relPath: `out/covers/${f}`,
            isCover: true,
          });
        }
      }
    }
    const stills = [];
    const stillsDir = path.join(pDir, 'out', 'stills');
    if (fs.existsSync(stillsDir)) {
      for (const f of fs.readdirSync(stillsDir)) {
        if (/\.(png|jpe?g|webp)$/i.test(f)) {
          stills.push({
            name: f,
            folder: 'out/stills',
            relPath: `out/stills/${f}`,
            isCover: /^cover_/i.test(f),
          });
        }
      }
    }
    return [...covers, ...stills.slice(-14)];
  }

  emit(jobId, eventName, payload) {
    const set = this.listeners.get(jobId);
    if (!set) return;
    const msg = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of set) {
      try {
        res.write(msg);
      } catch {
        set.delete(res);
      }
    }
  }

  parseProgressLine(job, cleanLine) {
    let pct = null;
    let detail = '';

    const remRendered = cleanLine.match(/Rendered\s+(\d+)\/(\d+)/i);
    if (remRendered && Number(remRendered[2]) > 0) {
      const cur = Number(remRendered[1]);
      const tot = Number(remRendered[2]);
      pct = Math.min(99, Math.round((cur / tot) * 85));
      detail = `渲染画面 ${cur}/${tot} 帧 (${pct}%)`;
    } else {
      const remEncoded = cleanLine.match(/Encoded\s+(\d+)\/(\d+)/i);
      if (remEncoded && Number(remEncoded[2]) > 0) {
        const cur = Number(remEncoded[1]);
        const tot = Number(remEncoded[2]);
        pct = 85 + Math.min(14, Math.round((cur / tot) * 14));
        detail = `编码导出 ${cur}/${tot} 帧 (${pct}%)`;
      } else if (/^Bundling\s/i.test(cleanLine) || cleanLine.includes('Copying public dir')) {
        pct = 8;
        detail = '打包资源与组件中...';
      } else if (/^Stitching\s/i.test(cleanLine)) {
        pct = 98;
        detail = '合成音频与成片封包中...';
      } else {
        const ttsMatch = cleanLine.match(/\[语音合成\]\s*(\d+)\/(\d+)/);
        if (ttsMatch && Number(ttsMatch[2]) > 0) {
          const cur = Number(ttsMatch[1]);
          const tot = Number(ttsMatch[2]);
          pct = Math.min(82, Math.round((cur / tot) * 82));
          detail = `AI 旁白合成 ${cur}/${tot} (${pct}%)`;
        }
      }
    }

    if (pct !== null) {
      job.progress = { percent: pct, detail };
      this.emit(job.id, 'progress', job.progress);
    }
  }

  appendLog(job, line) {
    const clean = String(line || '').replace(/\r/g, '').trimEnd();
    if (!clean) return;
    const stamp = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    const entry = `[${stamp}] ${clean}`;
    job.logs.push(entry);
    if (job.logs.length > 400) job.logs = job.logs.slice(-400);
    job.updatedAt = new Date().toISOString();
    this.emit(job.id, 'log', { line: entry });
    this.parseProgressLine(job, clean);
  }

  updateJobState(job, patch) {
    Object.assign(job, patch, { updatedAt: new Date().toISOString() });
    this.saveJobs();
    this.emit(job.id, 'state', this.enrichJob(job));
  }

  addSseClient(jobId, res) {
    if (!this.listeners.has(jobId)) this.listeners.set(jobId, new Set());
    this.listeners.get(jobId).add(res);
    const job = this.getJob(jobId);
    if (job) {
      res.write(`event: state\ndata: ${JSON.stringify(this.enrichJob(job))}\n\n`);
    }
  }

  removeSseClient(jobId, res) {
    const set = this.listeners.get(jobId);
    if (set) set.delete(res);
  }

  ensureUnlocked() {
    if (this.activeJobId) {
      const active = this.getJob(this.activeJobId);
      throw new Error(
        `为保护 16GB 内存不爆掉，当前仅允许同时运行 1 个视频任务（正在运行：${active?.title || this.activeJobId}）`
      );
    }
  }

  runChild(job, cmd, args, cwd, onLine = null, runToken = null) {
    return new Promise((resolve, reject) => {
      if (job.cancelRequested || (runToken && this.activeRunToken !== runToken)) {
        return reject(new Error('任务已被用户取消'));
      }
      let spawnCmd = cmd;
      let spawnArgs = args;
      if (cmd === 'node') {
        spawnCmd = NODE_EXE;
      } else if (cmd === 'git') {
        spawnCmd = GIT_EXE;
      } else if (
        process.platform === 'win32' &&
        (cmd === 'npx' || cmd === 'npm' || cmd.endsWith('.cmd') || cmd.endsWith('.bat'))
      ) {
        const winCmd = cmd.endsWith('.cmd') || cmd.endsWith('.bat') ? cmd : `${cmd}.cmd`;
        spawnCmd = process.env.ComSpec || 'cmd.exe';
        spawnArgs = ['/d', '/s', '/c', winCmd, ...args];
      }
      const child = spawn(spawnCmd, spawnArgs, {
        cwd,
        env: buildSpawnEnv(),
        shell: false,
        windowsHide: true,
      });
      this.activeChild = child;

      let bufOut = '';
      let bufErr = '';
      let errTail = '';

      const flushLines = (chunk, isErr) => {
        const text = chunk.toString('utf8');
        if (isErr) {
          errTail = (errTail + text).slice(-900);
          bufErr += text;
          const parts = bufErr.split('\n');
          bufErr = parts.pop() || '';
          for (const p of parts) {
            if (p.trim()) this.appendLog(job, p);
          }
        } else {
          bufOut += text;
          const parts = bufOut.split('\n');
          bufOut = parts.pop() || '';
          for (const p of parts) {
            if (!p.trim()) continue;
            if (onLine) {
              onLine(p);
            } else {
              this.appendLog(job, p);
            }
          }
        }
      };

      child.stdout.on('data', (c) => flushLines(c, false));
      child.stderr.on('data', (c) => flushLines(c, true));

      child.on('error', (err) => {
        if (this.activeChild === child) this.activeChild = null;
        reject(err);
      });

      child.on('close', (code) => {
        if (bufOut.trim()) {
          if (onLine) onLine(bufOut);
          else this.appendLog(job, bufOut);
        }
        if (bufErr.trim()) this.appendLog(job, bufErr);
        if (this.activeChild === child) this.activeChild = null;
        if (job.cancelRequested || (runToken && this.activeRunToken !== runToken)) {
          return reject(new Error('任务已被用户取消'));
        }
        if (code === 0) resolve();
        else {
          const detail = errTail.replace(/\s+/g, ' ').trim().slice(-260);
          reject(
            new Error(
              `命令退出码 ${code}: ${path.basename(cmd)} ${args.slice(0, 3).join(' ')}${detail ? `：${detail}` : ''}`
            )
          );
        }
      });
    });
  }

  runTsc(job, pDir, runToken = null) {
    const tscJs = path.join(pDir, 'node_modules', 'typescript', 'bin', 'tsc');
    if (fs.existsSync(tscJs)) {
      return this.runChild(job, NODE_EXE, [tscJs, '--noEmit'], pDir, null, runToken);
    }
    return this.runChild(job, 'npx', ['tsc', '--noEmit'], pDir, null, runToken);
  }

  runRemotion(job, remotionArgs, pDir, runToken = null) {
    const remotionCli = path.join(pDir, 'node_modules', '@remotion', 'cli', 'remotion-cli.js');
    if (fs.existsSync(remotionCli)) {
      return this.runChild(job, NODE_EXE, [remotionCli, ...remotionArgs], pDir, null, runToken);
    }
    return this.runChild(job, 'npx', ['remotion', ...remotionArgs], pDir, null, runToken);
  }

  async runAgyPrompt(job, prompt, { resumeConversation = false, runToken = null, modelOverride = '' } = {}) {
    const usedModel = modelOverride || quotaManager.getModel('storyboard', job.model === 'auto' ? '' : job.model);
    const args = ['-p', prompt, '--model', usedModel, '--dangerously-skip-permissions', '--output-format', 'stream-json'];
    if (resumeConversation && job.conversationId) {
      args.push('--conversation', job.conversationId);
    }

    this.appendLog(job, `▶ 启动引擎 ${path.basename(AGY_EXE)} (model=${usedModel})...`);
    let finalResponse = '';

    await this.runChild(job, AGY_EXE, args, job.projectDir, (rawLine) => {
      try {
        const obj = JSON.parse(rawLine);
        if (obj.event === 'init') {
          if (obj.conversation_id) {
            job.conversationId = obj.conversation_id;
            this.saveJobs();
          }
          this.appendLog(job, `[AI会话] 已初始化 (${obj.conversation_id?.slice(0, 8) || 'local'})`);
        } else if (obj.event === 'step_update' && obj.step_update) {
          const su = obj.step_update;
          if (su.text_delta) {
            const snippet = su.text_delta.replace(/\s+/g, ' ').trim();
            if (snippet) this.appendLog(job, `[AI] ${snippet.slice(0, 220)}`);
          } else if (su.tool_name || su.tool_use?.name) {
            const tName = su.tool_name || su.tool_use?.name;
            this.appendLog(job, `[工具调用] ${tName} (${su.state || 'RUNNING'})`);
          } else if (su.step_type && su.step_type !== 'user_input' && su.state === 'DONE') {
            this.appendLog(job, `[步骤] ${su.step_type} 完成`);
          }
        } else if (obj.event === 'result' && obj.result) {
          finalResponse = obj.result.response || '';
          if (obj.result.usage) {
            quotaManager.recordUsage(obj.result.usage);
          }
          const tok = obj.result.usage?.total_tokens ? `, tokens=${obj.result.usage.total_tokens}` : '';
          this.appendLog(
            job,
            `[AI完成] 状态=${obj.result.status}, 耗时=${Math.round(obj.result.duration_seconds || 0)}s${tok}`
          );
        }
      } catch {
        this.appendLog(job, rawLine);
      }
    }, runToken);

    return finalResponse;
  }

  async cancelJob(jobId, { revertToHead = false } = {}) {
    const job = this.getJob(jobId);
    if (!job) throw new Error('任务不存在');

    job.cancelRequested = true;
    const wasActive = this.activeJobId === jobId || job.status === 'running';
    if (this.activeJobId === jobId) {
      this.activeJobId = null;
      this.activeRunToken = null;
    }

    if (wasActive) {
      this.appendLog(job, '⏹ 正在强制终止当前任务与所有关联子进程...');
      this.killJobProcesses(job);
    }

    if (revertToHead && !job.readonlyDemo && job.projectDir && fs.existsSync(path.join(job.projectDir, '.git'))) {
      try {
        execSync('git reset --hard HEAD', { cwd: job.projectDir, windowsHide: true, timeout: 10000 });
        this.syncWavFromM4a(job.projectDir);
        job.aspectRatio = this.detectAspectRatioFromProject(job.projectDir, job.aspectRatio);
        this.appendLog(job, '⏪ 已撤销本次未完成改动，恢复到上一个干净存档点');
      } catch (err) {
        this.appendLog(job, `⚠️ 撤销改动时出现提示: ${err.message}`);
      }
    }

    const hasPreview = Boolean(this.findPreviewVideo(job.projectDir));
    job.progress = null;
    this.updateJobState(job, {
      status: hasPreview ? 'preview_ready' : 'cancelled',
      error: null,
      currentStepLabel: revertToHead
        ? '⏹ 已强制停止并撤销本次改动'
        : '⏹ 任务已手动停止（可继续修改或回退历史版本）',
    });
    this.drainQueue();
    return this.enrichJob(job);
  }

  getJobHistory(jobId) {
    const job = this.getJob(jobId);
    if (!job) throw new Error('任务不存在');
    const pDir = job.projectDir;
    if (!pDir || !fs.existsSync(path.join(pDir, '.git'))) {
      return { commits: [], dirty: false };
    }
    try {
      const logRaw = execSync('git log -n 15 --format=%H%x1f%h%x1f%ci%x1f%s', {
        cwd: pDir,
        encoding: 'utf8',
        windowsHide: true,
        timeout: 8000,
      }).trim();
      const statusRaw = execSync('git status --porcelain', {
        cwd: pDir,
        encoding: 'utf8',
        windowsHide: true,
        timeout: 8000,
      }).trim();
      const commits = logRaw
        ? logRaw.split(/\r?\n/).map((line, idx) => {
            const [hash, shortHash, date, ...msgParts] = line.split('\x1f');
            return {
              hash,
              shortHash,
              date: (date || '').slice(0, 19),
              message: msgParts.join(' '),
              isHead: idx === 0,
            };
          })
        : [];
      return { commits, dirty: Boolean(statusRaw) };
    } catch {
      return { commits: [], dirty: false };
    }
  }

  async rollbackJob(jobId, { commitHash = 'HEAD', rerenderPreview = true } = {}) {
    const job = this.getJob(jobId);
    if (!job) throw new Error('任务不存在');
    if (job.readonlyDemo) throw new Error('示范样片不可回退');

    const cleanHash = String(commitHash || 'HEAD').trim();
    if (cleanHash !== 'HEAD' && !/^[0-9a-f]{7,40}$/i.test(cleanHash)) {
      throw new Error('无效的版本号参数');
    }

    if (this.activeJobId === jobId || job.status === 'running') {
      await this.cancelJob(jobId);
    } else {
      this.ensureUnlocked();
    }

    const pDir = job.projectDir;
    if (!pDir || !fs.existsSync(path.join(pDir, '.git'))) {
      throw new Error('该工程尚未创建 Git 版本存档');
    }

    execSync(`git reset --hard ${cleanHash}`, { cwd: pDir, windowsHide: true, timeout: 10000 });
    this.syncWavFromM4a(pDir);
    job.aspectRatio = this.detectAspectRatioFromProject(pDir, job.aspectRatio);
    const shortLabel = cleanHash.slice(0, 7);
    this.appendLog(job, `⏪ 已回退工程代码到存档点 ${shortLabel}`);

    if (!rerenderPreview) {
      const hasPreview = Boolean(this.findPreviewVideo(pDir));
      this.updateJobState(job, {
        status: hasPreview ? 'preview_ready' : 'paused',
        error: null,
        currentStepLabel: `⏪ 已回退到历史版本 ${shortLabel}`,
      });
      return this.enrichJob(job);
    }

    const runToken = this.startRun(job, 2, `⏪ 已回退代码到 ${shortLabel}，正在重新渲染 15fps 预览...`);
    (async () => {
      await this.runChild(job, 'node', ['scripts/render-preview.mjs'], pDir, null, runToken);
      if (!this.isRunActive(job, runToken)) return;
      this.finishRun(job, {
        status: 'preview_ready',
        step: 2,
        currentStepLabel: `✅ 已回退到版本 ${shortLabel} 并刷新预览！`,
      });
      this.appendLog(job, `✅ 版本 ${shortLabel} 的 15fps 预览已重新渲染完毕！`);
    })().catch((err) => {
      this.handleRunError(job, runToken, '回退预览渲染失败', err, { failedStage: 'rollback' });
    });

    return this.enrichJob(job);
  }

  drainQueue() {
    if (this.activeJobId) return;
    // Pick oldest queued job
    const queued = [...this.jobs].reverse().find((j) => j.status === 'queued');
    if (!queued) return;
    const runToken = this.startRun(queued, 1, '① 排队轮到本任务，正在启动全自动制作...');
    this.executeFullCreatePipeline(queued, runToken).catch((err) => {
      this.handleRunError(queued, runToken, '出错', err, {
        failedStage: queued.step === 3 ? 'finalize' : 'create',
      });
    });
  }

  async startQueuedJob(jobId) {
    this.ensureUnlocked();
    const job = this.getJob(jobId);
    if (!job) throw new Error('任务不存在');
    if (job.readonlyDemo) throw new Error('示范样片不可启动');
    const runToken = this.startRun(job, 1, '① 手动提前启动任务，正在建库与分析音频鼓点...');
    this.executeFullCreatePipeline(job, runToken).catch((err) => {
      this.handleRunError(job, runToken, '出错', err, {
        failedStage: job.step === 3 ? 'finalize' : 'create',
      });
    });
    return this.enrichJob(job);
  }

  renameJob(jobId, title) {
    const job = this.getJob(jobId);
    if (!job) throw new Error('任务不存在');
    if (job.readonlyDemo) throw new Error('示范样片不可重命名');
    const clean = String(title || '').trim().slice(0, 60);
    if (!clean) throw new Error('请输入有效的新名称');
    this.updateJobState(job, { title: clean });
    return this.enrichJob(job);
  }

  async cloneJob(jobId, { startNow = false } = {}) {
    const src = this.getJob(jobId);
    if (!src) throw new Error('任务不存在');
    return this.createAndRunJob({
      title: `${src.title} (副本)`,
      topic: src.topic,
      douyinUrl: src.douyinUrl,
      aspectRatio: src.aspectRatio,
      targetDurationSec: src.targetDurationSec,
      model: src.model,
      audioSource: src.audioSource === 'upload' && src.uploadPath && fs.existsSync(src.uploadPath) ? 'upload' : src.audioSource === 'library' ? 'library' : 'preset',
      uploadPath: src.uploadPath || '',
      bgmLibraryId: src.bgmLibraryId || '',
      stylePreset: src.stylePreset || 'editorial_gold',
      referenceImageIds: Array.isArray(src.referenceImageIds) ? src.referenceImageIds : [],
      autoFinalize: src.autoFinalize,
      autoFixEnabled: src.autoFixEnabled !== false,
      queueIfBusy: !startNow,
    });
  }

  deleteJob(jobId, { deleteFiles = false } = {}) {
    const job = this.getJob(jobId);
    if (!job) throw new Error('任务不存在');
    if (job.readonlyDemo) throw new Error('示范样片不可删除');
    if (this.activeJobId === jobId || job.status === 'running') {
      throw new Error('请先停止正在运行的任务再删除');
    }

    if (deleteFiles && job.projectDir) {
      const resolved = path.resolve(job.projectDir);
      const protectedDirs = new Set([
        path.resolve(WORKSPACE_ROOT),
        path.resolve(STUDIO_ROOT),
        path.resolve(TEMPLATE_DIR),
        path.resolve(REF_PROJECT_DIR),
      ]);
      if (resolved.startsWith(path.resolve(WORKSPACE_ROOT) + path.sep) && !protectedDirs.has(resolved) && fs.existsSync(resolved)) {
        fs.rmSync(resolved, { recursive: true, force: true });
      }
    }

    this.jobs = this.jobs.filter((j) => j.id !== jobId);
    this.saveJobs();
    return { ok: true };
  }

  cleanTempCache(jobId) {
    const job = this.getJob(jobId);
    if (!job) throw new Error('任务不存在');
    if (this.activeJobId === jobId || job.status === 'running') {
      throw new Error('任务运行期间不可清理缓存');
    }
    const pDir = job.projectDir;
    if (!pDir || !fs.existsSync(pDir)) return { freedMB: 0 };

    let freedBytes = 0;
    const removeTarget = (t) => {
      if (!fs.existsSync(t)) return;
      const st = fs.statSync(t);
      if (st.isDirectory()) {
        for (const f of fs.readdirSync(t)) {
          removeTarget(path.join(t, f));
        }
        try { fs.rmdirSync(t); } catch {}
      } else {
        freedBytes += st.size;
        fs.unlinkSync(t);
      }
    };

    removeTarget(path.join(pDir, 'out', 'tmp_bgm'));
    removeTarget(path.join(pDir, 'out', 'tmp_tts'));
    removeTarget(path.join(pDir, 'out', 'final_silent.mp4'));
    const stillsDir = path.join(pDir, 'out', 'stills');
    if (fs.existsSync(stillsDir)) {
      for (const f of fs.readdirSync(stillsDir)) {
        if (/^check_/i.test(f)) removeTarget(path.join(stillsDir, f));
      }
    }
    const freedMB = +(freedBytes / 1048576).toFixed(2);
    this.appendLog(job, `🧹 已清理临时缓存文件，释放空间 ${freedMB} MB`);
    this.saveJobs();
    this.emit(job.id, 'state', this.enrichJob(job));
    return { freedMB, job: this.enrichJob(job) };
  }

  async createBatchJobs(items, sharedOptions = {}) {
    if (!Array.isArray(items) || items.length === 0) {
      throw new Error('请至少提供 1 条选题任务');
    }
    const created = [];
    for (const item of items) {
      if (!item || !String(item.topic || '').trim()) continue;
      const j = await this.createAndRunJob({
        ...sharedOptions,
        title: item.title || '',
        topic: item.topic,
        douyinUrl: item.douyinUrl || sharedOptions.douyinUrl || '',
        queueIfBusy: true,
      });
      created.push(j);
    }
    if (created.length === 0) throw new Error('未能解析出有效选题');
    return created;
  }

  async createAndRunJob(params) {
    const queueIfBusy = params.queueIfBusy !== false;
    if (this.activeJobId && !queueIfBusy) {
      this.ensureUnlocked();
    }

    const title = (params.title || '').trim() || sanitizeFolderName(params.topic).slice(0, 16) || '未命名短视频';
    const slug = slugifyTitle(title);
    const projectDir = path.join(WORKSPACE_ROOT, slug);
    const id = slug;
    const isBusy = Boolean(this.activeJobId);

    const job = {
      id,
      title,
      topic: (params.topic || '').trim(),
      douyinUrl: extractDouyinUrl(params.douyinUrl || ''),
      aspectRatio: params.aspectRatio === '9:16' ? '9:16' : '16:9',
      targetDurationSec: [60, 90, 120].includes(Number(params.targetDurationSec))
        ? Number(params.targetDurationSec)
        : 90,
      model: params.model ? String(params.model).trim() : 'auto',
      engineMode: params.engineMode === 'custom_code' ? 'custom_code' : 'universal',
      audioSource: params.audioSource || 'preset', // 'upload' | 'preset' | 'library' | 'douyin_only'
      uploadPath: params.uploadPath || '',
      bgmLibraryId: params.bgmLibraryId || '',
      stylePreset: params.stylePreset || 'editorial_gold',
      referenceImageIds: Array.isArray(params.referenceImageIds) ? params.referenceImageIds : [],
      autoFinalize: Boolean(params.autoFinalize),
      autoFixEnabled: params.autoFixEnabled !== false,
      stage1Only: Boolean(params.stage1Only),
      projectSlug: slug,
      projectDir,
      desktopDir: '',
      status: isBusy ? 'queued' : 'running',
      step: 1,
      currentStepLabel: isBusy ? '⏳ 已加入排队队列，前序任务完成后自动启动...' : '① 正在建库与分析音频鼓点...',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      logs: isBusy ? ['[队列] 当前已有任务正在执行，本任务已进入安全串行队列等待自动启动。'] : [],
      error: null,
      lastFailedStage: null,
      conversationId: null,
      cancelRequested: false,
      progress: null,
    };

    this.jobs.unshift(job);

    if (isBusy) {
      this.saveJobs();
      this.emit(id, 'state', this.enrichJob(job));
      return this.enrichJob(job);
    }

    const runToken = crypto.randomUUID();
    this.activeJobId = id;
    this.activeRunToken = runToken;
    this.saveJobs();
    this.emit(id, 'state', this.enrichJob(job));

    this.executeFullCreatePipeline(job, runToken).catch((err) => {
      this.handleRunError(job, runToken, '出错', err, {
        failedStage: job.step === 3 ? 'finalize' : 'create',
      });
    });

    return this.enrichJob(job);
  }

  async executeFullCreatePipeline(job, runToken) {
    await this.runStep1Bootstrap(job, runToken);
    if (!this.isRunActive(job, runToken)) return;

    if (job.stage1Only) {
      this.finishRun(job, {
        status: 'preview_ready',
        step: 1,
        currentStepLabel: '① 工程建库测试完成',
      });
      return;
    }

    await this.runStep2GeneratePreview(job, runToken);
    if (!this.isRunActive(job, runToken)) return;

    if (job.autoFinalize) {
      await this.runStep3FinalizeInternal(job, runToken);
    } else {
      this.finishRun(job, {
        status: 'preview_ready',
        step: 2,
        currentStepLabel: '② 15fps 预览与抽帧已就绪，请审看后点定稿或提修改意见',
      });
    }
  }

  async prepareAudioAssets(job, runToken = null) {
    if (runToken && !this.isRunActive(job, runToken)) {
      throw new Error('任务已被用户取消');
    }
    const pDir = job.projectDir;
    const pubDir = path.join(pDir, 'public');
    fs.mkdirSync(pubDir, { recursive: true });
    const wavOut = path.join(pubDir, 'bgm.wav');
    const m4aOut = path.join(pubDir, 'bgm.m4a');

    if (job.audioSource === 'upload' && job.uploadPath && fs.existsSync(job.uploadPath)) {
      this.appendLog(job, `🎵 从上传文件提取音频并裁剪至 ${job.targetDurationSec}s...`);
      await this.runChild(
        job,
        FFMPEG_EXE,
        [
          '-y',
          '-i',
          job.uploadPath,
          '-t',
          String(job.targetDurationSec),
          '-vn',
          '-acodec',
          'pcm_s16le',
          '-ar',
          '44100',
          '-ac',
          '2',
          wavOut,
        ],
        pDir,
        null,
        runToken
      );
      await this.runChild(
        job,
        FFMPEG_EXE,
        ['-y', '-i', wavOut, '-c:a', 'aac', '-b:a', '192k', m4aOut],
        pDir,
        null,
        runToken
      );
      this.appendLog(job, '🔎 运行音乐波形鼓点检测 (analyze-beats.mjs)...');
      await this.runChild(job, 'node', ['scripts/analyze-beats.mjs'], pDir, null, runToken);
      return true;
    }

    if (job.audioSource === 'library' && job.bgmLibraryId) {
      const libBgm = assetLibrary.getBgm(job.bgmLibraryId);
      if (libBgm && fs.existsSync(libBgm.filePath)) {
        this.appendLog(job, `🎵 使用个人曲库 BGM: ${libBgm.title}...`);
        await this.runChild(
          job,
          FFMPEG_EXE,
          [
            '-y',
            '-i',
            libBgm.filePath,
            '-t',
            String(job.targetDurationSec),
            '-vn',
            '-acodec',
            'pcm_s16le',
            '-ar',
            '44100',
            '-ac',
            '2',
            wavOut,
          ],
          pDir,
          null,
          runToken
        );
        await this.runChild(
          job,
          FFMPEG_EXE,
          ['-y', '-i', wavOut, '-c:a', 'aac', '-b:a', '192k', m4aOut],
          pDir,
          null,
          runToken
        );
        this.appendLog(job, '🔎 运行音乐波形鼓点检测 (analyze-beats.mjs)...');
        await this.runChild(job, 'node', ['scripts/analyze-beats.mjs'], pDir, null, runToken);
        return true;
      }
    }

    if (job.audioSource === 'preset') {
      const srcWav = path.join(REF_PROJECT_DIR, 'public', 'bgm_fast.wav');
      const srcM4a = path.join(REF_PROJECT_DIR, 'public', 'bgm_fast.m4a');
      if (fs.existsSync(srcWav) && fs.existsSync(srcM4a)) {
        this.appendLog(job, '🎵 复制段永平爆款同款 94s 压鼓点母带音频...');
        fs.copyFileSync(srcWav, wavOut);
        fs.copyFileSync(srcM4a, m4aOut);
        this.appendLog(job, '🔎 运行音乐波形鼓点检测 (analyze-beats.mjs)...');
        await this.runChild(job, 'node', ['scripts/analyze-beats.mjs'], pDir, null, runToken);
        return true;
      }
    }

    this.appendLog(job, 'ℹ️ 未提供本地音视频，将先初始化基础节拍骨架，尝试由 AI 读取链接或提示补传。');
    return false;
  }

  async runStep1Bootstrap(job, runToken = null) {
    if (runToken && !this.isRunActive(job, runToken)) return;
    this.updateJobState(job, {
      status: 'running',
      step: 1,
      currentStepLabel: '① 正在创建工程、注入 18 套 Skill 与提取鼓点...',
    });

    const pDir = job.projectDir;
    fs.mkdirSync(pDir, { recursive: true });
    this.appendLog(job, `📁 创建独立视频工程: ${pDir}`);

    const isCustomCode = job.engineMode === 'custom_code';

    // 1. Copy optional workspace template contents (skip .git/node_modules/out, and skip heavy 18-skill .agents in universal mode)
    if (fs.existsSync(TEMPLATE_DIR)) {
      for (const item of fs.readdirSync(TEMPLATE_DIR)) {
        if (['.git', 'node_modules', 'out', '_tmp_repos'].includes(item)) continue;
        if (!isCustomCode && item === '.agents') continue;
        fs.cpSync(path.join(TEMPLATE_DIR, item), path.join(pDir, item), { recursive: true, force: true });
      }
    }

    // 2. Copy core Remotion scaffolding & render scripts (prefer self-contained engine/, fallback to template/ref)
    for (const rel of [
      'package.json',
      'tsconfig.json',
      'remotion.config.ts',
      'scripts/no-audio-props.json',
      'scripts/render-preview.mjs',
      'scripts/render-final.mjs',
    ]) {
      const src = [ENGINE_DIR, TEMPLATE_DIR, REF_PROJECT_DIR]
        .map((base) => path.join(base, rel))
        .find((p) => fs.existsSync(p));
      const dst = path.join(pDir, rel);
      if (src) {
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.copyFileSync(src, dst);
      }
    }
    if (!isCustomCode && fs.existsSync(path.join(ENGINE_DIR, 'src'))) {
      fs.cpSync(path.join(ENGINE_DIR, 'src'), path.join(pDir, 'src'), { recursive: true, force: true });
      this.appendLog(job, '⚡ 已挂载 Universal 12种多动画精准卡点引擎 (16:9 / 9:16 通用)');
    } else {
      for (const sub of ['src/index.ts', 'src/utils/beatSync.ts']) {
        const src = path.join(REF_PROJECT_DIR, sub);
        const dst = path.join(pDir, sub);
        if (fs.existsSync(src)) {
          fs.mkdirSync(path.dirname(dst), { recursive: true });
          fs.copyFileSync(src, dst);
        }
      }
      const compDst = path.join(pDir, 'src/components');
      fs.mkdirSync(compDst, { recursive: true });
      for (const comp of [
        'ArtStage.tsx',
        'BeatHudEqualizer.tsx',
        'EditorialBackground.tsx',
        'HeaderWatermark.tsx',
        'InteractiveProps.tsx',
        'SceneTransition.tsx',
        'StoryProgressBar.tsx',
        'SubtitleBar.tsx',
      ]) {
        const s = path.join(REF_PROJECT_DIR, 'src/components', comp);
        if (fs.existsSync(s)) fs.copyFileSync(s, path.join(compDst, comp));
      }
    }

    // Copy public/fonts or public/art fallback assets if present
    const refArtDir = path.join(REF_PROJECT_DIR, 'public/art');
    if (fs.existsSync(refArtDir)) {
      fs.cpSync(refArtDir, path.join(pDir, 'public/art'), { recursive: true, force: true });
    }

    // Copy user-selected library reference photos if any
    if (Array.isArray(job.referenceImageIds) && job.referenceImageIds.length > 0) {
      const photosDir = path.join(pDir, 'public', 'photos');
      fs.mkdirSync(photosDir, { recursive: true });
      job.referenceImageIds.forEach((imgId, idx) => {
        const entry = assetLibrary.getImage(imgId);
        if (entry && fs.existsSync(entry.filePath)) {
          const ext = path.extname(entry.filename) || '.jpg';
          const dstName = `user_ref_${String(idx + 1).padStart(2, '0')}${ext}`;
          fs.copyFileSync(entry.filePath, path.join(photosDir, dstName));
          this.appendLog(job, `🖼️ 注入素材库参考照片: ${entry.tag} -> public/photos/${dstName}`);
        }
      });
    }

    // Write proportional analyze-beats.mjs
    fs.mkdirSync(path.join(pDir, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(pDir, 'scripts/analyze-beats.mjs'), ANALYZE_BEATS_SCRIPT, 'utf8');

    // Create default placeholder audioEnvelope.ts in case audio hasn't been extracted yet
    fs.mkdirSync(path.join(pDir, 'src/data'), { recursive: true });
    fs.mkdirSync(path.join(pDir, 'src/scenes'), { recursive: true });

    // 3. Instant NTFS directory junction for node_modules (<0.5s!)
    const nmDst = path.join(pDir, 'node_modules');
    const nmSrc = [path.join(ENGINE_DIR, 'node_modules'), path.join(REF_PROJECT_DIR, 'node_modules')].find((p) =>
      fs.existsSync(p)
    );
    if (!fs.existsSync(nmDst) && nmSrc) {
      this.appendLog(job, '⚡ 瞬时挂载 Remotion 4 依赖环境 (NTFS Junction)...');
      execSync(`cmd.exe /c mklink /J "${nmDst}" "${nmSrc}"`, { windowsHide: true });
    } else if (!fs.existsSync(nmDst)) {
      this.appendLog(job, '⚠️ 未检测到 engine/node_modules，请先在根目录运行 `npm run setup:engine` 安装 Remotion 依赖。');
    }

    // 4. Prepare BGM & analyze beats
    const hasAudio = await this.prepareAudioAssets(job, runToken);
    if (runToken && !this.isRunActive(job, runToken)) return;
    if (!hasAudio) {
      const fps = 60;
      const tot = job.targetDurationSec * fps;
      const dummyTs = `export const AUDIO_DURATION_SEC = ${job.targetDurationSec};\nexport const AUDIO_TOTAL_FRAMES = ${tot};\nexport const AUDIO_FPS = 60;\nexport const HOOK_DROP_FRAME = ${Math.round(tot * 0.12)};\nexport const BOOM_FRAME = ${Math.round(tot * 0.42)};\nexport const MAIN_DROP_FRAME = ${Math.round(tot * 0.66)};\nexport const KICK_FRAMES: number[] = Array.from({length: 60}, (_, i) => 20 + i * 75).filter(f => f < ${tot});\nexport const SWELL_FRAMES: number[] = [${Math.round(tot * 0.42)}, ${Math.round(tot * 0.54)}];\nexport function getAudioFrame() { return { rms: 0.4, bass: 0.4, kick: 0.2 }; }\n`;
      fs.writeFileSync(path.join(pDir, 'src/data/audioEnvelope.ts'), dummyTs, 'utf8');
    }

    // 5. Initialize git checkpoint
    await this.runChild(job, 'git', ['init', '-q'], pDir, null, runToken);
    await this.commitCheckpoint(job, 'chore: step1 bootstrap project & beats', runToken);
    if (runToken && !this.isRunActive(job, runToken)) return;
    this.appendLog(job, '✅ 第 1 步完成：工程初始化与鼓点波形分析已存档。');
  }

  async runStep2GeneratePreview(job, runToken = null) {
    if (runToken && !this.isRunActive(job, runToken)) return;
    const isCustomCode = job.engineMode === 'custom_code';
    const isPortrait = job.aspectRatio === '9:16';
    const width = isPortrait ? 1080 : 1920;
    const height = isPortrait ? 1920 : 1080;
    const hasRealBgm = fs.existsSync(path.join(job.projectDir, 'public', 'bgm.wav'));
    const styleObj = assetLibrary.getStylePreset(job.stylePreset);
    const photosDir = path.join(job.projectDir, 'public', 'photos');
    const userPhotos = fs.existsSync(photosDir)
      ? fs.readdirSync(photosDir).filter((f) => /\.(png|jpe?g|webp)$/i.test(f))
      : [];

    if (!isCustomCode && fs.existsSync(path.join(job.projectDir, 'src', 'scenes', 'UniversalScenes.tsx'))) {
      const usedModel = quotaManager.getModel('storyboard', job.model === 'auto' ? '' : job.model);
      this.updateJobState(job, {
        status: 'running',
        step: 2,
        currentStepLabel: `② 极速多动画引擎 (${usedModel}) 正在 1 轮生成分镜 JSON 并精确卡点...`,
      });

      const envPath = path.join(job.projectDir, 'src', 'data', 'audioEnvelope.ts');
      const env = parseAudioEnvelopeFile(envPath);
      const targetSceneCount = job.targetDurationSec <= 65 ? 12 : job.targetDurationSec >= 115 ? 20 : 16;
      const slots = planBeatLockedTimeline(env, targetSceneCount);
      const photoNote = userPhotos.length > 0 ? `\n- 用户已上传参考照片：${userPhotos.join(', ')}（请至少在 1 幕使用 propType="photo_spotlight"，并在 propData.photoFile 填文件名）` : '';

      const jsonPrompt = `你是顶级商业短视频编导。请把以下主题一次性策划为 ${slots.length} 幕「高燃多动画商业短片 JSON」，系统会由本地引擎把每幕精确锁死在音乐真实鼓点上，无需你写任何代码！

【创作输入】
- 标题：《${job.title}》
- 主题与卖点：${job.topic}
- 风格：${styleObj.name}（${styleObj.desc}）
- 时长：约 ${Math.round(env.durationSec)} 秒，共 ${slots.length} 幕${photoNote}

【高分爆款刚性结构（确保第1版就高留存、高完播、高收藏）】
1. 第 1 幕（0-3秒黄金钩子）：propType="hero_contrast"，subtitles[0] 必须 <=26字 且包含「具体数字冲击 + 危机/反差词」（例："曾亏到只剩30天工资，他却反手赌出3万亿帝国"），headline 用同一冲击短句。
2. 全片 ${slots.length} 幕尽量覆盖不同动画道具（相邻两幕绝对不能用同一个 propType），可选 propType 仅限：
   ${PROP_TYPES.join(' | ')}
   （每幕必须严格按对应 propType 给出完整的 propData 字段：
   - hero_contrast: {leftTag,leftBig,leftDesc,rightTag,rightBig,rightDesc,badge}
   - flipping_book: {bookTitle,pages:[{leftTag,leftLines:[2句],leftBadge,rightTag,rightLines:[2句],rightHighlight}]}
   - kline_chart: {ticker,crashLabel,rallyLabel,points:[7个5-100整数],resultStat}
   - newspaper_clip: {masthead,issueDate,clipHeadline,leadParagraph,stampText}
   - countdown_cliff: {meterTitle,bigValue,dangerPct,bullets:[3句]}
   - versus_clash: {leftName,leftMetric,leftWeakness,rightName,rightMetric,rightEdge,winnerTag}
   - stamp_dossier: {dossierCode,title,clauses:[3句],sealText}
   - timeline_milestones: {nodes:[{year,label,stat}×3-4]}
   - bar_explosion: {chartTitle,bars:[{label,valueText,pct,highlight}×4]}
   - quote_spotlight: {quote,author,debatePrompt,leftVote,rightVote,leftPct}
   - checklist_playbook: {title,items:[{num,head,desc}×3],ctaLine}
   - photo_spotlight: {photoFile,caption,yearBadge,metricRibbon}）
3. 中段必须安排至少 1 幕 "quote_spotlight" 放出站队争议或深度思考提问（拉高评论率），以及反转危机转折。
4. 最后一幕使用 "checklist_playbook" 或 "quote_spotlight" 提炼 3 条真正有启发的心法/思考，ctaLine 用一句高级克制、有纪录片余韵的金句收尾（严禁在字幕、画面大字或 ctaLine 中出现「关注我」「点关注」「评论区扣」「领思维导图/资料」等廉价推销话术）。
5. 每幕配 1-2 条紧凑字幕 subtitles:[{text, accent}]（每条 <=28字，accent 为句中要高亮的 2-8 字关键数字或词）；transition 从 ${TRANSITION_TYPES.join('/')} 轮换，mood 按情绪起伏轮换。

请仅输出合法 JSON 对象（不要 markdown 代码块、不要解释）：
{
  "stageLabels": ["4字阶段1", "4字阶段2", "4字阶段3", "4字阶段4"],
  "cover": {"kicker": "档案标签", "titleLine1": "6-10字封面大字1", "titleLine2": "6-10字封面大字2", "highlightBadge": "反差数字", "subline": "一句话卖点"},
  "douyinCopy": "3条高点击抖音短文案 + 1条置顶互动评论（纯文本带换行）",
  "scenes": [
    {
      "id": "hook",
      "mood": "crisis|dark|electric|dawn|euphoria|finale",
      "transition": "zoom-push",
      "propType": "hero_contrast",
      "dateLabel": "年份或标签",
      "chapterTitle": "4-8字幕名",
      "headline": "10-18字大字标题",
      "subline": "14-26字副标题",
      "propData": {},
      "subtitles": [{"text": "字幕台词", "accent": "高亮词"}]
    }
  ]
}`;

      const { data: rawSpec, usage } = await runCleanAgyJson(jsonPrompt, {
        model: usedModel,
        agyExe: AGY_EXE,
        env: buildSpawnEnv(),
        onLog: (line) => this.appendLog(job, line),
        onChild: (c) => {
          this.activeChild = c;
        },
        isCancelled: () => !this.isRunActive(job, runToken),
      });
      if (runToken && !this.isRunActive(job, runToken)) return;

      const tokMsg = usage?.total_tokens ? `（仅消耗 ${usage.total_tokens} tokens，已省去 ~15 轮自由写码）` : '';
      this.appendLog(job, `⚡ 已生成多动画分镜 JSON，正在本地对齐 ${env.kickFrames.length} 个真实鼓点${tokMsg}...`);
      snapStorySpecToProject(job.projectDir, rawSpec, {
        aspectRatio: job.aspectRatio,
        stylePreset: job.stylePreset,
        userPhotos,
      });
      quotaManager.recordFreeLocalOp('Universal 多动画引擎精准鼓点对齐', 15);

      await this.runTsc(job, job.projectDir, runToken);
      if (runToken && !this.isRunActive(job, runToken)) return;
      await this.runChild(job, 'node', ['scripts/render-preview.mjs'], job.projectDir, null, runToken);
      if (runToken && !this.isRunActive(job, runToken)) return;

      job.aspectRatio = this.detectAspectRatioFromProject(job.projectDir, job.aspectRatio);
      await this.commitCheckpoint(job, 'feat: step2 universal multi-animation preview', runToken);
      if (runToken && !this.isRunActive(job, runToken)) return;
      this.appendLog(job, '✅ 第 2 步完成：12种多动画 + 100% 鼓点锁定 15fps 预览已生成！');
      return;
    }

    this.updateJobState(job, {
      status: 'running',
      step: 2,
      currentStepLabel: '② AI 正在自由编写分镜/动效并渲染 15fps 预览...',
    });

    const photoHint =
      userPhotos.length > 0
        ? `- 用户提供的人物/实景参考照片（已存入 public/photos/，请用 \`staticFile('photos/...')\` 高质感融入对应核心分镜相框组件）：${userPhotos.join(', ')}\n`
        : '';

    const prompt = `你现在位于一个已配好 RTX 5070 + 16GB RAM 优化规则与 Remotion 4 环境的视频工程目录中。
请先阅读当前目录的 AGENTS.md 和 .agents/skills/video-shotcraft/SKILL.md，再阅读 src/data/audioEnvelope.ts 与 src/utils/beatSync.ts，以及现有组件（src/components/InteractiveProps.tsx, StoryProgressBar.tsx, SubtitleBar.tsx, SceneTransition.tsx）。

用户本次需求如下：
- 视频标题/主题：《${job.title}》
- 故事内容与核心卖点：${job.topic}
- 对标抖音参考链接：${job.douyinUrl || '无（沿用段永平爆款快节奏商业励志纪录片风格）'}
- 视觉风格模板：${styleObj.name} —— ${styleObj.promptDirective}
${photoHint}- 画幅分辨率：${width}x${height}（${job.aspectRatio}）
- 音频状态：${hasRealBgm ? '已提取真实 BGM 到 public/bgm.wav 与 public/bgm.m4a，并已生成精确鼓点 src/data/audioEnvelope.ts。' : '未提供本地音频文件。如果可以合法读取对标链接并提取非受限音频可进行；若遇到反爬/登录/验证码拦截，严禁绕过，直接跳过并用无声或仅保留视觉卡点，在回复中明确告知用户需在网页上补传参考视频或选用内置 BGM。'}

必须严格执行的工程交付物与规范：
1. 生成完整多幕原创故事数据 \`src/data/storyData.ts\`（导出 WIDTH=${width}, HEIGHT=${height}, FPS=60, TOTAL_FRAMES=AUDIO_TOTAL_FRAMES, AUDIO_FILE='bgm.wav', FONT_SERIF, FONT_SANS, FONT_MONO, THEME, SCENES, SUBTITLES, getCurrentSceneIndex 等完整结构）。所有切场帧 \`start\` 必须精确压在 \`audioEnvelope.ts\` 的 \`KICK_FRAMES\` / \`HOOK_DROP_FRAME\` / \`BOOM_FRAME\` / \`MAIN_DROP_FRAME\` 上！
2. 严禁使用粗糙的纯 SVG 拼接小人！尽量多用高质感**互动实物道具动效**（如会翻页的笔记本/财报、行情K线图表、报纸剪报、盖章委托单、齿轮/怀表等，可复用并扩写 \`InteractiveProps.tsx\`），配合 \`EditorialBackground\` 或适合主题的插图（若需新配图可调用 \`generate_image\` 保存到 \`public/art/\`；注意严格控制尺寸适配 ${width}x${height}）。
3. 严禁画面乱抖动；转场使用 10 帧卡点转场（\`SceneTransition.tsx\`）；字幕用醒目的衬线大字（横屏 56px / 竖屏 62px）并注意避免与顶部进度条遮挡。
4. 在 \`src/Root.tsx\` 中注册两个 Video Composition 和两个封面 Still：
   - \`id="Main"\`（${width}x${height}, 60fps, durationInFrames=TOTAL_FRAMES, defaultProps={{ renderAudio: true, frameStep: 1 }}）
   - \`id="Preview"\`（${width}x${height}, 15fps, durationInFrames=Math.floor(TOTAL_FRAMES/4), defaultProps={{ renderAudio: false, frameStep: 4 }}）
   - \`Still id="DouyinCover16x9"\`（1920x1080）与 \`Still id="DouyinCover3x4"\`（1080x1440）高点击率封面组件。
5. 创建或更新 \`src/VideoMain.tsx\`（确保与 \`src/Root.tsx\`、\`src/index.ts\` 类型一致）。
6. 写好配套的 \`抖音爆款文案.txt\`（放在项目根目录，包含 3 条极简爆款短文案与 1 条置顶互动评论）。
7. 完成代码后运行 \`npx tsc --noEmit\` 直到 0 错误；抽取 2 张关键帧图片到 \`out/stills/check_1.png\` 和 \`out/stills/check_2.png\`（加 \`--props=scripts/no-audio-props.json\`），用 read_file/view_file 自己检查无文字溢出、无元素挡住重要信息后再微调；
8. 最后运行 \`node scripts/render-preview.mjs\` 导出 \`out/preview_fast.mp4\`（注意 **不要** 运行 \`render-final.mjs\` 导终版，终版留给第 3 步！），完成后汇报结果。`;

    await this.runAgyPrompt(job, prompt, { resumeConversation: false, runToken });
    if (runToken && !this.isRunActive(job, runToken)) return;

    // Safety net: verify preview exists, else render it now
    if (!this.findPreviewVideo(job.projectDir)) {
      this.appendLog(job, '🎬 AI 尚未产出 preview_fast.mp4，正在自动运行 render-preview.mjs...');
      await this.runTsc(job, job.projectDir, runToken);
      await this.runChild(job, 'node', ['scripts/render-preview.mjs'], job.projectDir, null, runToken);
    }
    if (runToken && !this.isRunActive(job, runToken)) return;

    job.aspectRatio = this.detectAspectRatioFromProject(job.projectDir, job.aspectRatio);
    await this.commitCheckpoint(job, 'feat: step2 preview generated by Neon AI', runToken);
    if (runToken && !this.isRunActive(job, runToken)) return;
    this.appendLog(job, '✅ 第 2 步完成：15fps 预览成片已生成！');
  }

  async attachAudioAndResume(jobId, { audioSource, uploadPath, douyinUrl, bgmLibraryId, keepVisuals = true }) {
    this.ensureUnlocked();
    const job = this.getJob(jobId);
    if (!job) throw new Error('任务不存在');
    if (job.readonlyDemo) throw new Error('示范样片不可更换音频');

    job.aspectRatio = this.detectAspectRatioFromProject(job.projectDir, job.aspectRatio);
    const mode = audioSource || 'preset';

    if (mode === 'douyin_url') {
      const extracted = extractDouyinUrl(douyinUrl || '');
      if (!extracted) throw new Error('请先粘贴有效的抖音参考链接或分享口令');
      job.douyinUrl = extracted;
    } else if (mode === 'upload') {
      if (!uploadPath || !fs.existsSync(uploadPath)) {
        throw new Error('请先选择并上传本地音视频文件');
      }
      job.uploadPath = uploadPath;
    } else if (mode === 'library') {
      const libBgm = assetLibrary.getBgm(bgmLibraryId);
      if (!libBgm || !fs.existsSync(libBgm.filePath)) {
        throw new Error('请先从曲库选择一首有效 BGM');
      }
      job.bgmLibraryId = bgmLibraryId;
    }
    job.audioSource = mode;

    const storyDataPath = path.join(job.projectDir, 'src', 'data', 'storyData.ts');
    const preserveVisuals = keepVisuals !== false && fs.existsSync(storyDataPath);
    const labelMap = {
      douyin_url: preserveVisuals ? '② 正在读取新抖音链接并保留当前画面重对节拍...' : '② 正在按新抖音链接重新制作视频预览...',
      upload: preserveVisuals ? '② 正在替换本地音频并保留当前画面重对节拍...' : '② 正在使用本地音频重新生成预览...',
      library: preserveVisuals ? '② 正在换用曲库音乐并保留当前画面重对节拍...' : '② 正在使用曲库音乐重新生成预览...',
      preset: preserveVisuals ? '② 正在换用爆款94s BGM并保留当前画面重对节拍...' : '② 正在使用爆款94s BGM重新生成预览...',
    };
    const runToken = this.startRun(job, 2, labelMap[mode] || '② 正在更换参考音频并刷新预览...');

    (async () => {
      if (mode === 'preset' || mode === 'upload' || mode === 'library') {
        await this.prepareAudioAssets(job, runToken);
        if (!this.isRunActive(job, runToken)) return;
      }

      if (preserveVisuals) {
        if (mode === 'douyin_url') {
          const prompt = `用户刚刚为当前作品更换了新的抖音参考链接：
- 抖音参考链接：${job.douyinUrl}
- 当前画幅分辨率：${job.aspectRatio}（必须严格保持现有画幅和已精修的分镜画面结构，严禁推倒重做或擅自更改横竖屏！）

请按以下步骤执行（务必遵守安全规范：遇到抖音登录墙或验证码反爬拦截时**严禁绕过**）：
1. 尝试在合法、无须绕过验证码的前提下获取该抖音链接的参考风格/非受限音频信息；
2. 若能合法拿到可用音频，请转换为 \`public/bgm.wav\` 与 \`public/bgm.m4a\`，运行 \`node scripts/analyze-beats.mjs\` 生成新鼓点 \`src/data/audioEnvelope.ts\`，保持现有角色、照片和分镜创意不变，仅微调 \`src/data/storyData.ts\` 切场帧与总时长以精准贴合新鼓点，跑通 \`npx tsc --noEmit\` 并运行 \`node scripts/render-preview.mjs\`；
3. 若抖音页面存在登录/验证码/反爬限制导致无法直连提取音视频，**严禁修改或破坏现有的 \`src/\` 与 \`out/preview_fast.mp4\`**，直接结束并在汇报中明确提示用户：请先下载该抖音视频或音频到本地，然后在网页上点击「📤 上传本地音视频」即可无损换音重对齐。`;
          await this.runAgyPrompt(job, prompt, { resumeConversation: Boolean(job.conversationId), runToken });
        } else if (isUniversalProject(job.projectDir)) {
          this.appendLog(job, '⚡ 检测到多动画卡点工程，正在 0 AI 额度重新对齐新鼓点...');
          resnapUniversalProjectToAudio(job.projectDir);
          quotaManager.recordFreeLocalOp('0额度换BGM精准重卡点', 3);
          await this.runTsc(job, job.projectDir, runToken);
          await this.runChild(job, 'node', ['scripts/render-preview.mjs'], job.projectDir, null, runToken);
        } else {
          const prompt = `用户刚刚更换了新的背景音乐（已更新 \`public/bgm.wav\`、\`public/bgm.m4a\` 并重新生成 \`src/data/audioEnvelope.ts\`）。
请**完整保留当前的画幅（${job.aspectRatio}）、现有角色设计、真实照片、互动道具与历史精修成果，绝对不要推倒重写 \`StoryScenes.tsx\` 风格或更改横竖屏**！
请仅完成以下适配工作：
1. 阅读新的 \`src/data/audioEnvelope.ts\`（\`AUDIO_TOTAL_FRAMES\`、\`KICK_FRAMES\`、\`HOOK_DROP_FRAME\`、\`BOOM_FRAME\`、\`MAIN_DROP_FRAME\`）；
2. 将 \`src/data/storyData.ts\` 的 \`TOTAL_FRAMES\` 与各幕 \`start\` 切场帧重新对齐到新鼓点（保持现有剧情分镜与字幕质量）；
3. 运行 \`npx tsc --noEmit\` 直到 0 错误；
4. 运行 \`node scripts/render-preview.mjs\` 更新 \`out/preview_fast.mp4\`（不要运行 \`render-final.mjs\`）。`;
          await this.runAgyPrompt(job, prompt, { resumeConversation: Boolean(job.conversationId), runToken });
        }

        if (!this.isRunActive(job, runToken)) return;
        if (!this.findPreviewVideo(job.projectDir)) {
          await this.runTsc(job, job.projectDir, runToken);
          await this.runChild(job, 'node', ['scripts/render-preview.mjs'], job.projectDir, null, runToken);
        }
      } else {
        await this.runStep2GeneratePreview(job, runToken);
      }

      if (!this.isRunActive(job, runToken)) return;
      job.aspectRatio = this.detectAspectRatioFromProject(job.projectDir, job.aspectRatio);
      await this.commitCheckpoint(job, `feat(audio): update audio/reference (${mode})`, runToken);
      if (!this.isRunActive(job, runToken)) return;

      this.finishRun(job, {
        status: 'preview_ready',
        step: 2,
        currentStepLabel: '② 已更新参考音频/链接并刷新 15fps 预览',
      });
      this.appendLog(job, '✅ 音频/对标参考已更新，预览播放器已刷新！');
    })().catch((err) => {
      this.handleRunError(job, runToken, '更换音频失败', err, { failedStage: 'attach_audio' });
    });

    return this.enrichJob(job);
  }

  attachLibraryImages(jobId, imageIds) {
    const job = this.getJob(jobId);
    if (!job) throw new Error('任务不存在');
    if (job.readonlyDemo) throw new Error('示范样片不可修改');
    if (!Array.isArray(imageIds) || imageIds.length === 0) throw new Error('请至少选择 1 张图片素材');

    const photosDir = path.join(job.projectDir, 'public', 'photos');
    fs.mkdirSync(photosDir, { recursive: true });
    const copied = [];
    for (const imgId of imageIds) {
      const entry = assetLibrary.getImage(imgId);
      if (entry && fs.existsSync(entry.filePath)) {
        const ext = path.extname(entry.filename) || '.jpg';
        const dstName = `lib_${entry.id.slice(-6)}${ext}`;
        fs.copyFileSync(entry.filePath, path.join(photosDir, dstName));
        copied.push(`public/photos/${dstName}`);
        if (!Array.isArray(job.referenceImageIds)) job.referenceImageIds = [];
        if (!job.referenceImageIds.includes(imgId)) job.referenceImageIds.push(imgId);
      }
    }
    this.appendLog(job, `🖼️ 已从个人素材库导入 ${copied.length} 张参考图：${copied.join(', ')}（可在修改意见中点名使用）`);
    this.saveJobs();
    this.emit(job.id, 'state', this.enrichJob(job));
    return { copied, job: this.enrichJob(job) };
  }

  getJobSubtitles(jobId) {
    const job = this.getJob(jobId);
    if (!job) throw new Error('任务不存在');
    const storyPath = path.join(job.projectDir, 'src', 'data', 'storyData.ts');
    const parsed = parseSubtitlesFromFile(storyPath);
    const copyPath = path.join(job.projectDir, '抖音爆款文案.txt');
    const copyText = fs.existsSync(copyPath) ? fs.readFileSync(copyPath, 'utf8') : '';
    return { ...parsed, copyText };
  }

  async saveJobSubtitles(jobId, { subtitles, copyText, rerenderPreview = true }) {
    const job = this.getJob(jobId);
    if (!job) throw new Error('任务不存在');
    if (job.readonlyDemo) throw new Error('示范样片不可在线改词');
    if (!Array.isArray(subtitles) || subtitles.length === 0) {
      throw new Error('字幕数组不能为空');
    }

    const storyPath = path.join(job.projectDir, 'src', 'data', 'storyData.ts');
    replaceSubtitlesInFile(storyPath, subtitles);
    if (isUniversalProject(job.projectDir)) {
      syncSubtitlesBackToSpec(job.projectDir, subtitles);
    }
    if (typeof copyText === 'string') {
      fs.writeFileSync(path.join(job.projectDir, '抖音爆款文案.txt'), copyText, 'utf8');
      if (job.desktopDir && fs.existsSync(job.desktopDir)) {
        fs.writeFileSync(path.join(job.desktopDir, '抖音爆款文案.txt'), copyText, 'utf8');
      }
    }
    this.appendLog(job, `📝 已保存 ${subtitles.length} 条字幕与抖音文案`);

    if (!rerenderPreview) {
      await this.commitCheckpoint(job, 'edit: update subtitles & copywriting');
      this.saveJobs();
      this.emit(job.id, 'state', this.enrichJob(job));
      return this.enrichJob(job);
    }

    this.ensureUnlocked();
    const runToken = this.startRun(job, 2, '📝 已保存字幕文案，正在快速重渲 15fps 预览（免 AI 耗时）...');
    (async () => {
      await this.runTsc(job, job.projectDir, runToken);
      if (!this.isRunActive(job, runToken)) return;
      await this.runChild(job, 'node', ['scripts/render-preview.mjs'], job.projectDir, null, runToken);
      if (!this.isRunActive(job, runToken)) return;
      await this.commitCheckpoint(job, 'edit: update subtitles & preview', runToken);
      if (!this.isRunActive(job, runToken)) return;
      this.finishRun(job, {
        status: 'preview_ready',
        step: 2,
        currentStepLabel: '✅ 字幕文案已更新并刷新 15fps 预览！',
      });
      this.appendLog(job, '✅ 字幕修改已生效并刷新预览播放器！');
    })().catch((err) => {
      this.handleRunError(job, runToken, '字幕刷新预览失败', err, { failedStage: 'subtitles' });
    });

    return this.enrichJob(job);
  }

  async refreshCoversJob(jobId) {
    this.ensureUnlocked();
    const job = this.getJob(jobId);
    if (!job) throw new Error('任务不存在');
    if (job.readonlyDemo) throw new Error('示范样片封面已完成');

    const runToken = this.startRun(job, job.step || 2, '🖼️ 正在单独刷新 16:9 与 3:4 双规格抖音封面...');
    const pDir = job.projectDir;

    (async () => {
      const rootTsx = path.join(pDir, 'src/Root.tsx');
      const rootContent = fs.existsSync(rootTsx) ? fs.readFileSync(rootTsx, 'utf8') : '';
      const coversDir = path.join(pDir, 'out/covers');
      fs.mkdirSync(coversDir, { recursive: true });

      if (rootContent.includes('DouyinCover16x9')) {
        this.appendLog(job, '🖼️ 渲染 16:9 横屏封面...');
        await this.runRemotion(
          job,
          ['still', 'src/index.ts', 'DouyinCover16x9', 'out/covers/douyin_cover_16x9.png', '--gl=angle'],
          pDir,
          runToken
        );
      }
      if (!this.isRunActive(job, runToken)) return;
      if (rootContent.includes('DouyinCover3x4')) {
        this.appendLog(job, '🖼️ 渲染 3:4 竖屏封面...');
        await this.runRemotion(
          job,
          ['still', 'src/index.ts', 'DouyinCover3x4', 'out/covers/douyin_cover_3x4.png', '--gl=angle'],
          pDir,
          runToken
        );
      }
      if (!this.isRunActive(job, runToken)) return;

      if (job.desktopDir && fs.existsSync(job.desktopDir)) {
        const c16 = path.join(coversDir, 'douyin_cover_16x9.png');
        const c34 = path.join(coversDir, 'douyin_cover_3x4.png');
        if (fs.existsSync(c16)) fs.copyFileSync(c16, path.join(job.desktopDir, '抖音封面_横屏16比9.png'));
        if (fs.existsSync(c34)) fs.copyFileSync(c34, path.join(job.desktopDir, '抖音封面_竖屏3比4.png'));
        this.appendLog(job, '📦 已同步最新双规格封面到桌面发布包');
      }

      await this.commitCheckpoint(job, 'chore(covers): refresh douyin 16x9 & 3x4 covers', runToken);
      if (!this.isRunActive(job, runToken)) return;

      const hasFinal = Boolean(this.findFinalVideo(pDir));
      this.finishRun(job, {
        status: hasFinal ? 'completed' : 'preview_ready',
        currentStepLabel: '🖼️ 双规格抖音封面已刷新并置顶展示！',
      });
    })().catch((err) => {
      this.handleRunError(job, runToken, '刷新封面失败', err, { failedStage: 'covers' });
    });

    return this.enrichJob(job);
  }

  async convertAspectJob(jobId, targetAspect) {
    this.ensureUnlocked();
    const job = this.getJob(jobId);
    if (!job) throw new Error('任务不存在');
    if (job.readonlyDemo) throw new Error('示范样片不可转制画幅');

    const currentRatio = this.detectAspectRatioFromProject(job.projectDir, job.aspectRatio);
    const nextRatio = targetAspect === '9:16' || targetAspect === '16:9' ? targetAspect : currentRatio === '16:9' ? '9:16' : '16:9';
    const isPortrait = nextRatio === '9:16';
    const width = isPortrait ? 1080 : 1920;
    const height = isPortrait ? 1920 : 1080;

    const runToken = this.startRun(job, 2, `📱 正在一键转换画幅 ${currentRatio} → ${nextRatio} (${width}x${height}) 并重渲预览...`);

    (async () => {
      if (isUniversalProject(job.projectDir)) {
        this.appendLog(job, `⚡ 使用多动画通用引擎 0 AI 额度瞬时重排 ${nextRatio} (${width}×${height})...`);
        switchUniversalProjectAspect(job.projectDir, nextRatio);
        quotaManager.recordFreeLocalOp('0额度画幅转换', 3);
      } else {
        const prompt = `用户要求将当前视频工程从 ${currentRatio} 一键重排版转换为 **${nextRatio}（${width}×${height}）**：
请**完整保留当前的剧情文案、音乐节拍卡点、已有的真实照片与高质感互动道具创意**，完成以下画幅适配：
1. 修改 \`src/data/storyData.ts\` 中的 \`WIDTH=${width}\`、\`HEIGHT=${height}\`；
2. 优化 \`src/scenes/StoryScenes.tsx\`、\`src/VideoMain.tsx\`、\`src/components/HeaderWatermark.tsx\`、\`src/components/StoryProgressBar.tsx\`、\`src/components/SubtitleBar.tsx\` 等布局排版（${isPortrait ? '竖屏改为上下黄金构图，字幕字号 62px 且距底部/顶部进度条留足安全距离' : '横屏改为宽屏左右双栏纪实构图，字幕字号 56px 精炼不遮挡'}），确保 \`DouyinCover16x9\` 与 \`DouyinCover3x4\` 保持各自标准尺寸；
3. 运行 \`npx tsc --noEmit\` 直到 0 错误；
4. 抽取 1 张新画幅关键帧 \`out/stills/check_aspect.png\`（带 \`--props=scripts/no-audio-props.json\`）并用 read_file 检查零溢出、零遮挡；
5. 运行 \`node scripts/render-preview.mjs\` 导出新画幅 \`out/preview_fast.mp4\`（不要运行 \`render-final.mjs\`）。`;

        await this.runAgyPrompt(job, prompt, { resumeConversation: Boolean(job.conversationId), runToken });
      }
      if (!this.isRunActive(job, runToken)) return;

      await this.runTsc(job, job.projectDir, runToken);
      if (!this.isRunActive(job, runToken)) return;
      await this.runChild(job, 'node', ['scripts/render-preview.mjs'], job.projectDir, null, runToken);
      if (!this.isRunActive(job, runToken)) return;

      job.aspectRatio = this.detectAspectRatioFromProject(job.projectDir, nextRatio);
      await this.commitCheckpoint(job, `feat: convert aspect ratio to ${job.aspectRatio}`, runToken);
      if (!this.isRunActive(job, runToken)) return;

      this.finishRun(job, {
        status: 'preview_ready',
        step: 2,
        currentStepLabel: `✅ 已完成画幅转换 (${job.aspectRatio}) 并刷新 15fps 预览！`,
      });
      this.appendLog(job, `✅ 画幅转换 ${job.aspectRatio} 完成！`);
    })().catch((err) => {
      this.handleRunError(job, runToken, '画幅转换失败', err, { failedStage: 'convert_aspect' });
    });

    return this.enrichJob(job);
  }

  async generateVoiceoverJob(jobId, { voice = 'zh-CN-YunjianNeural', rate = '+10%', bgmDuckLevel = 0.28 } = {}) {
    this.ensureUnlocked();
    const job = this.getJob(jobId);
    if (!job) throw new Error('任务不存在');
    if (job.readonlyDemo) throw new Error('示范样片不可配音');

    const runToken = this.startRun(job, 2, '🎙️ 正在合成 AI 纪录片旁白并与 BGM 自动闪避混音...');

    (async () => {
      const res = await synthesizeVoiceoverAndMix({
        projectDir: job.projectDir,
        voice,
        rate,
        bgmDuckLevel,
        ffmpegExe: FFMPEG_EXE,
        ffprobeExe: FFPROBE_EXE,
        onLog: (line) => this.appendLog(job, line),
        onProgress: (percent, detail) => {
          job.progress = { percent, detail };
          this.emit(job.id, 'progress', job.progress);
        },
        isCancelled: () => !this.isRunActive(job, runToken),
      });

      if (!this.isRunActive(job, runToken)) return;
      this.appendLog(job, `🎬 已合成 ${res.count} 条解说并完成闪避混音，正在重渲带旁白预览...`);
      await this.runChild(job, 'node', ['scripts/render-preview.mjs'], job.projectDir, null, runToken);
      if (!this.isRunActive(job, runToken)) return;

      await this.commitCheckpoint(job, `feat(voice): AI narration (${voice})`, runToken);
      if (!this.isRunActive(job, runToken)) return;

      this.finishRun(job, {
        status: 'preview_ready',
        step: job.step || 2,
        currentStepLabel: '🎙️ AI 旁白配音 + BGM 自动闪避混音完成，请试听预览！',
      });
    })().catch((err) => {
      this.handleRunError(job, runToken, 'AI 配音混音失败', err, { failedStage: 'voiceover' });
    });

    return this.enrichJob(job);
  }

  async clearVoiceoverJob(jobId) {
    this.ensureUnlocked();
    const job = this.getJob(jobId);
    if (!job) throw new Error('任务不存在');
    if (job.readonlyDemo) throw new Error('示范样片不可修改');

    const runToken = this.startRun(job, job.step || 2, '🔇 正在清除 AI 旁白并恢复原始纯 BGM 音轨...');

    (async () => {
      clearVoiceoverRestoreBgm(job.projectDir, FFMPEG_EXE);
      this.appendLog(job, '🎵 已从备份恢复纯音乐 bgm.m4a / bgm.wav，正在刷新预览...');
      await this.runChild(job, 'node', ['scripts/render-preview.mjs'], job.projectDir, null, runToken);
      if (!this.isRunActive(job, runToken)) return;
      await this.commitCheckpoint(job, 'refactor(voice): restore original pure BGM', runToken);
      if (!this.isRunActive(job, runToken)) return;

      this.finishRun(job, {
        status: 'preview_ready',
        currentStepLabel: '🔇 已清除旁白并恢复纯 BGM 预览！',
      });
    })().catch((err) => {
      this.handleRunError(job, runToken, '恢复纯 BGM 失败', err, { failedStage: 'voiceover_clear' });
    });

    return this.enrichJob(job);
  }

  async reviseJob(jobId, feedback, { source = 'user' } = {}) {
    this.ensureUnlocked();
    const job = this.getJob(jobId);
    if (!job) throw new Error('任务不存在');
    if (job.readonlyDemo) throw new Error('示范样片为只读项目，请新建一个视频任务来体验修改功能');
    if (!feedback || !feedback.trim()) throw new Error('请填写具体的修改意见');

    const cleanFeedback = feedback.trim();
    const fromDiagnosis = source === 'diagnosis';
    const runToken = this.startRun(
      job,
      2,
      fromDiagnosis ? '🎯 AI 正在按爆款诊断扣分点定向改片并重渲预览...' : '② AI 正在根据你的修改意见精修并重渲预览...'
    );

    (async () => {
      if (isUniversalProject(job.projectDir)) {
        const curSpec = readUniversalSpec(job.projectDir);
        const usedModel = quotaManager.getModel('reviseJson', job.model === 'auto' ? '' : job.model);
        const photosDir = path.join(job.projectDir, 'public', 'photos');
        const userPhotos = fs.existsSync(photosDir)
          ? fs.readdirSync(photosDir).filter((f) => /\.(png|jpe?g|webp)$/i.test(f))
          : [];
        const jsonEditPrompt = `你是商业短视频分镜精修主编兼视听审美总监。请严格按下方修改要求更新现有 StorySpec JSON（可按需升级文案、propType 多动画道具、transition 转场、mood 光影情绪、propData 与标题精简度，保留未受影响的优质分镜，不要删减分幕总数；引擎会自动把每幕切换和幕内动效精确对齐音频 KICK_FRAMES 鼓点）：
- 可选 propType：${PROP_TYPES.join(' | ')}（相邻分镜禁止同 propType，全片尽量多样化）
- 可选 transition：${TRANSITION_TYPES.join(' | ')}
- 可选 mood：${MOOD_MODES.join(' | ')}
- 结尾质感红线：视频字幕、大字与 checklist_playbook.ctaLine 严禁出现「关注我」「点关注」「评论区扣」「领取资料/思维导图」等推销话术，结尾保持干净的电影金句余韵。

【修改要求】
${cleanFeedback}

【当前分镜 JSON（请在此基础上直接升级输出完整新 JSON）】
${JSON.stringify({ stageLabels: curSpec.stageLabels, cover: curSpec.cover, scenes: curSpec.scenes.map(({ start, end, subKicks, ...rest }) => rest) })}

请仅输出合法 JSON 对象（包含 stageLabels, cover, scenes，每幕保留 id, mood, transition, propType, dateLabel, chapterTitle, headline, subline, propData, subtitles）：`;

        this.appendLog(job, `⚡ 使用轻量化 JSON 精修模式 (model=${usedModel})...`);
        const { data: nextSpec } = await runCleanAgyJson(jsonEditPrompt, {
          model: usedModel,
          agyExe: AGY_EXE,
          env: buildSpawnEnv(),
          onLog: (line) => this.appendLog(job, line),
          onChild: (c) => {
            this.activeChild = c;
          },
          isCancelled: () => !this.isRunActive(job, runToken),
        });
        if (!this.isRunActive(job, runToken)) return;
        snapStorySpecToProject(job.projectDir, { ...curSpec, ...nextSpec }, {
          aspectRatio: curSpec.aspectRatio,
          stylePreset: curSpec.stylePreset,
          userPhotos,
        });
        quotaManager.recordFreeLocalOp('JSON增量精修免全量代码重写', 4);
      } else {
        const prompt = fromDiagnosis
          ? `这是一份来自「AI 爆款诊断实验室」的精准外科手术式改片单：
「${cleanFeedback}」

精准高效纪律（务必严格遵守）：
1. 只读取并修改本轮扣分点涉及的最小范围（优先改 \`src/data/storyData.ts\` 及最多 1-2 个目标场景逻辑）；**严禁通读全部无关文件**，**严禁改坏或重写「🔒 已高分达标」维度对应的优质片段**。
2. 必须真正改动字幕/大字或节奏帧：若钩子 <90 则保持改片单指定的 0-3 秒黄金钩子；若钩子 ≥90 则保持第 1 条字幕与首幕大字不动。
3. 结尾 2-3 条字幕与收尾分镜保持干货心法总结 + 高级克制的电影金句收尾，**严禁出现「关注我」「点个关注」「评论区扣」「领取思维导图/资料」等硬广推销话术**。
4. 若涉及卡点节奏优化，将分镜 start/end 精准对齐 \`src/data/audioEnvelope.ts\` 中的 KICK_FRAMES 与 HOOK_DROP/BOOM/MAIN_DROP。
5. 验证只需三步：**严禁自行执行 \`git commit\`**（由 Studio 自动存档）→ 运行 \`npx tsc --noEmit\`（0 错误）→ 仅抽取 **1 张** 最关键改动帧到 \`out/stills/check_rev.png\`（带 \`--props=scripts/no-audio-props.json\`）自查无遮挡 → 运行 \`node scripts/render-preview.mjs\`（不要导 1080p 终版）。`
          : `用户看完了当前 15fps 预览成片，提出如下修改意见：
「${cleanFeedback}」

请严格按意见修改 \`src/\` 下对应组件/字幕/节奏/文案（保持无镜头乱抖动、高可读大字号与鼓点卡点规范）：
1. 运行 \`npx tsc --noEmit\` 确保 0 错误；
2. 抽取改动最关键的一帧到 \`out/stills/check_rev.png\`（带 \`--props=scripts/no-audio-props.json\`）并检查画面确认修改到位、无遮挡；
3. 运行 \`node scripts/render-preview.mjs\` 重新生成 \`out/preview_fast.mp4\`（不要导 1080p 终版）。`;

        const explicitModel =
          fromDiagnosis && (quotaManager.state?.profile || 'eco') !== 'pro'
            ? ''
            : job.model === 'auto'
              ? ''
              : job.model;
        await this.runAgyPrompt(job, prompt, {
          resumeConversation: fromDiagnosis ? false : Boolean(job.conversationId),
          runToken,
          modelOverride: quotaManager.getModel('reviseLegacy', explicitModel),
        });
      }
      if (!this.isRunActive(job, runToken)) return;

      // 1) 先确认 AI 没有把 storyData.ts 改坏
      try {
        parseSubtitlesFromFile(path.join(job.projectDir, 'src', 'data', 'storyData.ts'));
      } catch (err) {
        throw new Error(`AI 改稿后 storyData.ts 无法解析：${err.message}`);
      }

      // 2) 强制 TypeScript 0 错误（AI 可能跳过或只跑了一半）
      await this.runTsc(job, job.projectDir, runToken);
      if (!this.isRunActive(job, runToken)) return;

      // 3) 只要预览比源码旧，就重渲一次，保证播放器里看到的一定是最新版本
      if (!this.isPreviewFresh(job.projectDir)) {
        this.appendLog(job, '🎬 检测到源码比预览新，正在重渲 15fps 预览以保证画面与文案一致...');
        await this.runChild(job, 'node', ['scripts/render-preview.mjs'], job.projectDir, null, runToken);
      }
      if (!this.isRunActive(job, runToken)) return;

      job.aspectRatio = this.detectAspectRatioFromProject(job.projectDir, job.aspectRatio);
      job.revisionCount = (Number(job.revisionCount) || 0) + 1;
      job.lastRevisionAt = new Date().toISOString();
      const shortSummary = cleanFeedback.replace(/\s+/g, ' ').slice(0, 48);
      const beforeHead = this.getHeadCommit(job.projectDir);
      await this.commitCheckpoint(job, `refactor(${fromDiagnosis ? 'diagnosis' : 'user'}): ${shortSummary}`, runToken);
      if (!this.isRunActive(job, runToken)) return;
      if (beforeHead && beforeHead === this.getHeadCommit(job.projectDir)) {
        this.appendLog(job, '⚠️ 本轮 AI 没有产生实际代码变更，复诊分数可能不会提升');
      }

      this.finishRun(job, {
        status: 'preview_ready',
        step: 2,
        currentStepLabel: fromDiagnosis ? '🎯 已按爆款诊断改片并更新 15fps 预览' : '② 已按意见修改并更新 15fps 预览',
      });
      this.appendLog(job, '✅ 修改完成，已在播放器刷新最新预览版！');
    })().catch((err) => {
      this.handleRunError(job, runToken, '修改失败', err, { failedStage: 'revise' });
    });

    return this.enrichJob(job);
  }

  async addSfxJob(jobId) {
    this.ensureUnlocked();
    const job = this.getJob(jobId);
    if (!job) throw new Error('任务不存在');
    if (job.readonlyDemo) throw new Error('示范样片为只读项目');

    const runToken = this.startRun(job, 3, '③ 正在本地合成鼓点卡点音效 (SFX) 并混音（0 AI 额度）...');

    (async () => {
      const { eventCount } = applySyncedSfx(job.projectDir, FFMPEG_EXE, (msg) => this.appendLog(job, msg));
      quotaManager.recordFreeLocalOp('0额度本地卡点音效混音', 4);
      if (!this.isRunActive(job, runToken)) return;
      await this.runChild(job, 'node', ['scripts/render-preview.mjs'], job.projectDir, null, runToken);
      if (!this.isRunActive(job, runToken)) return;
      await this.commitCheckpoint(job, `feat(audio): add ${eventCount} beat-synced SFX (0-token)`, runToken);
      if (!this.isRunActive(job, runToken)) return;

      this.finishRun(job, {
        status: 'preview_ready',
        step: 3,
        currentStepLabel: `③ 已 0 额度合成 ${eventCount} 个卡点音效并刷新预览，满意后点导出终版！`,
      });
      this.appendLog(job, `✅ 本地音效混音完成（共 ${eventCount} 个精准卡点音效，未消耗任何 AI 额度）！请试听新版预览。`);
    })().catch((err) => {
      this.handleRunError(job, runToken, '音效处理失败', err, { failedStage: 'sfx' });
    });

    return this.enrichJob(job);
  }

  async runStep3FinalizeInternal(job, runToken = null) {
    if (runToken && !this.isRunActive(job, runToken)) return;
    this.updateJobState(job, {
      status: 'running',
      step: 3,
      currentStepLabel: '③ 正在全速导出 1080p 60fps 终版 + 双规格封面 + 打包到桌面...',
    });

    const pDir = job.projectDir;
    const envRepairs = this.ensureProjectEnvironment(job);
    for (const r of envRepairs) this.appendLog(job, `[环境自检] ${r}`);

    if (this.isFinalVideoFresh(pDir)) {
      this.appendLog(job, '⚡ 检测到最新的 1080p 60fps 成片已就绪（源码未变更），自动跳过重复渲染，直接导出封面与桌面发布包！');
    } else {
      this.appendLog(job, '🎬 运行 scripts/render-final.mjs (concurrency=6, RTX 5070 ANGLE)...');
      await this.runChild(job, 'node', ['scripts/render-final.mjs'], pDir, null, runToken);
    }
    if (runToken && !this.isRunActive(job, runToken)) return;

    // Render covers if registered in Root.tsx
    const rootTsx = path.join(pDir, 'src/Root.tsx');
    const rootContent = fs.existsSync(rootTsx) ? fs.readFileSync(rootTsx, 'utf8') : '';
    const coversDir = path.join(pDir, 'out/covers');
    fs.mkdirSync(coversDir, { recursive: true });
    if (rootContent.includes('DouyinCover16x9')) {
      this.appendLog(job, '🖼️ 导出 16:9 横屏封面图...');
      await this.runRemotion(
        job,
        ['still', 'src/index.ts', 'DouyinCover16x9', 'out/covers/douyin_cover_16x9.png', '--gl=angle'],
        pDir,
        runToken
      );
    }
    if (runToken && !this.isRunActive(job, runToken)) return;
    if (rootContent.includes('DouyinCover3x4')) {
      this.appendLog(job, '🖼️ 导出 3:4 竖屏抖音封面图...');
      await this.runRemotion(
        job,
        ['still', 'src/index.ts', 'DouyinCover3x4', 'out/covers/douyin_cover_3x4.png', '--gl=angle'],
        pDir,
        runToken
      );
    }
    if (runToken && !this.isRunActive(job, runToken)) return;

    // Verify final video via ffprobe
    const finalFile = this.findFinalVideo(pDir);
    if (!finalFile) throw new Error('未能找到最终导出的 final_1080p60.mp4');
    await this.runChild(
      job,
      FFPROBE_EXE,
      [
        '-v',
        'error',
        '-show_entries',
        'format=duration,size',
        '-show_entries',
        'stream=codec_name,width,height,r_frame_rate',
        '-of',
        'compact',
        finalFile,
      ],
      pDir,
      null,
      runToken
    );
    if (runToken && !this.isRunActive(job, runToken)) return;

    // Package onto Desktop
    const folderName = `${sanitizeFolderName(job.title)}_抖音发布包`;
    const desktopPkg = path.join(DESKTOP_DIR, folderName);
    fs.mkdirSync(desktopPkg, { recursive: true });
    fs.copyFileSync(finalFile, path.join(desktopPkg, `${sanitizeFolderName(job.title)}_1080p60_终版.mp4`));
    const c16 = path.join(coversDir, 'douyin_cover_16x9.png');
    const c34 = path.join(coversDir, 'douyin_cover_3x4.png');
    if (fs.existsSync(c16)) fs.copyFileSync(c16, path.join(desktopPkg, '抖音封面_横屏16比9.png'));
    if (fs.existsSync(c34)) fs.copyFileSync(c34, path.join(desktopPkg, '抖音封面_竖屏3比4.png'));
    const copySrc = path.join(pDir, '抖音爆款文案.txt');
    if (fs.existsSync(copySrc)) fs.copyFileSync(copySrc, path.join(desktopPkg, '抖音爆款文案.txt'));

    job.desktopDir = desktopPkg;
    this.appendLog(job, `📦 已全套打包到桌面文件夹: ${desktopPkg}`);

    await this.commitCheckpoint(job, 'chore: step3 final 1080p60 master & desktop package', runToken);
    if (runToken && !this.isRunActive(job, runToken)) return;

    this.finishRun(job, {
      status: 'completed',
      step: 3,
      error: null,
      lastFailedStage: null,
      currentStepLabel: '🎉 第 3 步全部完成！1080p 60fps 终版 + 封面文案已保存到桌面',
    });
  }

  setAutoFixEnabled(jobId, enabled) {
    const job = this.getJob(jobId);
    if (!job) throw new Error('任务不存在');
    job.autoFixEnabled = Boolean(enabled);
    this.saveJobs();
    this.emit(job.id, 'state', this.enrichJob(job));
    return this.enrichJob(job);
  }

  async finalizeJob(jobId) {
    this.ensureUnlocked();
    const job = this.getJob(jobId);
    if (!job) throw new Error('任务不存在');
    if (job.readonlyDemo) throw new Error('示范样片已完成终版导出');

    const runToken = this.startRun(job, 3, '③ 正在全速导出 1080p 60fps 终版 + 双规格封面 + 打包到桌面...');

    this.runStep3FinalizeInternal(job, runToken).catch((err) => {
      this.handleRunError(job, runToken, '终版导出失败', err, { failedStage: 'finalize' });
    });

    return this.enrichJob(job);
  }
}

export const jobManager = new JobManager();
