import { execFileSync, execSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  isUniversalProject,
  parseAudioEnvelopeFile,
  patchUniversalFirstSceneHeadline,
  readUniversalSpec,
  syncSubtitlesBackToSpec,
} from './beat-planner.mjs';
import { AGY_EXE, DATA_DIR, GIT_EXE, STUDIO_ROOT, buildSpawnEnv, jobManager } from './pipeline.mjs';
import { CLEAN_AGY_CWD, quotaManager } from './quota.mjs';
import { TTS_PYTHON_EXE } from './voiceover.mjs';

export const DOUYIN_FILE = path.join(DATA_DIR, 'douyin_accounts.json');
export const DOUYIN_PROFILES_DIR = path.join(DATA_DIR, 'douyin_profiles');
export const DOUYIN_BANNERS_DIR = path.join(DATA_DIR, 'douyin_banners');
export const DOUYIN_MINDMAPS_DIR = path.join(DATA_DIR, 'douyin_mindmaps');
export const DOUYIN_CAROUSELS_DIR = path.join(DATA_DIR, 'douyin_carousels');
export const DRIVER_SCRIPT = path.join(STUDIO_ROOT, 'scripts', 'douyin_driver.py');

fs.mkdirSync(DOUYIN_PROFILES_DIR, { recursive: true });
fs.mkdirSync(DOUYIN_BANNERS_DIR, { recursive: true });
fs.mkdirSync(DOUYIN_MINDMAPS_DIR, { recursive: true });
fs.mkdirSync(DOUYIN_CAROUSELS_DIR, { recursive: true });

function sanitizeFilename(name, fallback = '导图') {
  return (
    String(name || '')
      .replace(/[\\/:*?"<>|]/g, '_')
      .trim()
      .slice(0, 36) || fallback
  );
}

function normalizeAccount(acc) {
  return {
    ...acc,
    bannerCta: acc.bannerCta || '✦ 点击「关注」追更全集 · 评论区领高清思维导图 ✦',
    avatarImagePath: acc.avatarImagePath || '',
    avatarUpdatedAt: acc.avatarUpdatedAt || 0,
    nicknameIdeas: Array.isArray(acc.nicknameIdeas) ? acc.nicknameIdeas : [],
    mindmaps: Array.isArray(acc.mindmaps) ? acc.mindmaps : [],
    carousels: Array.isArray(acc.carousels) ? acc.carousels : [],
    lastDiagnosis: acc.lastDiagnosis || null,
    opsPlan: {
      strategySummary: '',
      pinnedCommentTemplates: [],
      replyScripts: [],
      calendar: [],
      ...(acc.opsPlan || {}),
    },
    publishHistory: Array.isArray(acc.publishHistory) ? acc.publishHistory : [],
  };
}

function parseJsonFromAiResponse(text) {
  const cleaned = String(text || '').trim();
  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenceMatch ? fenceMatch[1].trim() : cleaned;
  const firstBrace = candidate.indexOf('{');
  const lastBrace = candidate.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return JSON.parse(candidate.slice(firstBrace, lastBrace + 1));
  }
  return JSON.parse(candidate);
}

// ── 爆款诊断的客观评分红线（防止 AI 无依据给高分，含多动画审美 & 精准卡点） ──
const DIM_LABELS = {
  hookScore: '黄金3秒钩子',
  visualScore: '多动画与视觉审美',
  beatScore: '精准卡点与节奏',
  emotionScore: '情绪张力与余韵',
  saveScore: '干货深度与共鸣',
};
const DIM_WEIGHTS = [
  ['hookScore', 0.25],
  ['visualScore', 0.22],
  ['beatScore', 0.23],
  ['emotionScore', 0.16],
  ['saveScore', 0.14],
];
const HOOK_CONTRAST_WORDS = [
  '曾', '却', '反而', '只剩', '仅剩', '只剩', '跌', '崩', '亏', '裁', '逼', '绝境', '生死', '逆袭',
  '掀桌', '押上', '赌上', '豪赌', '破产', '退市', '腰斩', '归零', '背水', '最后', '差点', '封杀',
  '解散', '清盘', '暴亏', '血亏', '翻盘', '反杀', '绝地', '生死线',
];
const REVERSAL_WORDS = [
  '却', '反而', '没想到', '反手', '围剿', '逼宫', '绝地', '反转', '生死', '掀桌', '逆袭', '背水',
  '豪赌', '赌上', '孤注', '死局', '绝境', '翻盘', '打脸', '反杀', '危机', '崩盘', '撤单', '逼他',
];
const COMMENT_WORDS = [
  '你会', '你选', '换你', '凭什么', '到底该', '谁对谁错', '争议', '站队', '如果是你', '怎么办',
  '你支持', '你站哪边', '评论区',
];
const SAVE_WORDS = [
  '收藏', '方法', '模型', '心法', '清单', '三步', '三条', '三招', '复盘', '认知', '干货', '拆解',
  '法则', '铁律', '路线图', '可复用', '抄作业', '底层逻辑', '破局', '真谛',
];
const CHEAP_END_CTA_RE =
  /关注我|点个?关注|点点关注|评论区扣|扣【|领[取]?[^，。！？\n]{0,8}(导图|资料|干货|大纲|笔记)|私信领|点关注领|追更领/i;

const sleepMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const QUOTA_RE = /quota|RESOURCE_EXHAUSTED|rate.?limit|too many requests|额度|配额/i;

async function sleepInterruptible(ms, isCancelled) {
  const end = Date.now() + Math.max(0, Number(ms) || 0);
  while (Date.now() < end) {
    if (isCancelled && isCancelled()) return;
    await sleepMs(Math.min(5000, Math.max(200, end - Date.now())));
  }
}

function parseQuotaWaitMs(message) {
  const text = String(message || '');
  const match = text.match(/Resets in\s+(\d+)m(?:(\d+)s)?/i);
  if (match) {
    const seconds = Number(match[1]) * 60 + Number(match[2] || 0);
    return Math.min(50 * 60 * 1000, Math.max(60 * 1000, (seconds + 45) * 1000));
  }
  return 5 * 60 * 1000;
}


function squashText(value) {
  return String(value || '')
    .replace(/[\s\u3000]+/g, '')
    .replace(/[「」『』“”"'’‘]/g, '')
    .trim();
}

function plainText(value) {
  return squashText(value).replace(/[，。！？、；：,.!?;:…—\-·（）()【】[\]]/g, '');
}

function hasAnyWord(text, words) {
  const s = String(text || '');
  return words.some((w) => s.includes(w));
}

function resolveAccent(text, suggested) {
  const raw = String(text || '');
  const sug = squashText(suggested);
  if (sug.length >= 2 && raw.includes(sug)) return sug;
  const num = raw.match(/\d+(?:\.\d+)?\s*(?:万亿|亿|万|千|百|美元|美金|年|个月|天|秒|%|倍|人|张|块|条)?/);
  if (num && squashText(num[0]).length >= 2) return squashText(num[0]);
  const word = [...HOOK_CONTRAST_WORDS].sort((a, b) => b.length - a.length).find((w) => raw.includes(w));
  return word || '';
}

function pickHeadlineFromHook(hook) {
  const clean = String(hook || '')
    .replace(/[「」『』“”"']/g, '')
    .trim();
  if (!clean) return '';
  const parts = clean.split(/[，,。！？!?：:；;]/).map((p) => p.trim()).filter(Boolean);
  let head = parts[0] || clean;
  if (head.length < 8 && parts[1]) head = `${head}，${parts[1]}`;
  if (head.length > 24) head = head.slice(0, 24);
  return head;
}

/**
 * 把诊断钩子同步写进第一幕画面大字（SCENES[0].headline），
 * 让「前 3 秒巨幅标题」也真正换成钩子，而不是只改底部字幕。
 */
function patchFirstSceneHeadline(projectDir, headline) {
  const text = String(headline || '').trim();
  if (!projectDir || !text) return false;
  const storyPath = path.join(projectDir, 'src', 'data', 'storyData.ts');
  if (!fs.existsSync(storyPath)) return false;
  const content = fs.readFileSync(storyPath, 'utf8');
  const startMatch = content.match(/export\s+const\s+SCENES(?:\s*:\s*[^=]+)?\s*=\s*\[/);
  if (!startMatch) return false;
  const blockStart = startMatch.index + startMatch[0].length;
  const blockEnd = content.indexOf('\n];', blockStart);
  if (blockEnd < 0) return false;
  const block = content.slice(blockStart, blockEnd);
  const headlineMatch = block.match(/headline:\s*(['"])((?:\\.|(?!\1).)*)\1/);
  if (!headlineMatch) return false;
  const current = headlineMatch[2].replace(/\\(['"])/g, '$1').replace(/\\\\/g, '\\');
  const currentPlain = plainText(current);
  const nextPlain = plainText(text);
  if (currentPlain === nextPlain || (nextPlain.length >= 6 && currentPlain.includes(nextPlain.slice(0, 6)))) {
    return false;
  }
  const escaped = text.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  const nextBlock =
    block.slice(0, headlineMatch.index) +
    `headline: '${escaped}'` +
    block.slice(headlineMatch.index + headlineMatch[0].length);
  fs.writeFileSync(storyPath, content.slice(0, blockStart) + nextBlock + content.slice(blockEnd), 'utf8');
  return true;
}

function normalizeHookPlan(diag) {
  const raw = String(
    (diag && diag.hookPlan && diag.hookPlan.text) || (Array.isArray(diag?.hookVariants) ? diag.hookVariants[0] : '') || ''
  ).trim();
  const text = raw
    .replace(/^[「『“"'‘]+/, '')
    .replace(/[」』”"'’]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  return { text, accent: resolveAccent(text, diag && diag.hookPlan ? diag.hookPlan.accent : '') };
}

function countVisualComponents(projectDir) {
  if (!projectDir) return 0;
  const dirs = [path.join(projectDir, 'src', 'components'), path.join(projectDir, 'src', 'scenes')];
  const names = new Set();
  let tsxCount = 0;
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    try {
      for (const file of fs.readdirSync(dir)) {
        if (!/\.tsx$/i.test(file)) continue;
        tsxCount += 1;
        const src = fs.readFileSync(path.join(dir, file), 'utf8');
        const re = /export\s+(?:const|function)\s+([A-Z][A-Za-z0-9_]*)/g;
        let m;
        while ((m = re.exec(src)) !== null) names.add(m[1]);
      }
    } catch {
      // ignore
    }
  }
  return names.size > 0 ? names.size : tsxCount;
}

/**
 * 对字幕、分镜、多动画道具、音频鼓点对齐与结尾质感做客观预扫描：
 * 返回给 AI 诊断做事实约束 + 分数红线截断。
 */
export function buildContentAudit(story, { projectDir = '' } = {}) {
  const fps = Number(story?.fps) || 60;
  const cues = (story?.subtitles || []).map((s) => ({
    start: Number(s.start) || 0,
    end: Number(s.end) || 0,
    text: String(s.text || '').trim(),
    accent: String(s.accent || '').trim(),
  }));
  const storyScenes = Array.isArray(story?.scenes) ? story.scenes : [];

  let spec = null;
  if (projectDir) {
    try {
      spec = readUniversalSpec(projectDir);
    } catch {
      spec = null;
    }
  }
  const specScenes = spec && Array.isArray(spec.scenes) && spec.scenes.length > 0 ? spec.scenes : null;
  const scenes = specScenes || storyScenes;

  const totalFrames =
    Number(spec?.totalFrames) ||
    Number(story?.totalFrames) ||
    (scenes.length > 0 ? Math.max(...scenes.map((s) => Number(s.end) || 0)) : 0) ||
    (cues.length > 0 ? cues[cues.length - 1].end : 0) ||
    Math.round(90 * fps);
  const totalSec = totalFrames / fps;
  const hookCues = cues.filter((c) => c.start < 3 * fps + 1);
  const hookText = (hookCues[0]?.text || cues[0]?.text || '').trim();
  const firstScene = scenes[0] || null;
  const sceneText = (scene) => `${scene.headline || ''} ${scene.subline || ''}`.trim();
  const hookAll = [
    ...(hookCues.length > 0 ? hookCues.map((c) => c.text) : cues.slice(0, 1).map((c) => c.text)),
    firstScene ? sceneText(firstScene) : '',
  ]
    .filter(Boolean)
    .join(' ');
  const midText = [
    ...cues.filter((c) => c.start >= totalFrames * 0.2 && c.start <= totalFrames * 0.8).map((c) => c.text),
    ...scenes.filter((s) => Number(s.start) >= totalFrames * 0.2 && Number(s.start) <= totalFrames * 0.8).map(sceneText),
  ].join(' ');
  const endCues = cues.filter((c) => c.start >= totalFrames * 0.75);
  const tailScenes = scenes.filter((s) => Number(s.start) >= totalFrames * 0.75);
  const endSceneExtras = tailScenes
    .map((s) => (s.propData && typeof s.propData.ctaLine === 'string' ? s.propData.ctaLine : ''))
    .filter(Boolean);
  const endText = [...endCues.map((c) => c.text), ...tailScenes.map(sceneText), ...endSceneExtras].join(' ');
  const allText = [...cues.map((c) => c.text), ...scenes.map(sceneText)].join(' ');

  const hookHasNumber = /\d/.test(hookAll) || /[一二三四五六七八九十百千万亿]{3,}/.test(hookAll);
  const hookHasContrast = hasAnyWord(hookAll, HOOK_CONTRAST_WORDS);
  const hookLen = squashText(hookText).length;
  const firstSceneHeadline = String(firstScene?.headline || '').trim();
  const headlineHasTension = /\d/.test(firstSceneHeadline) || hasAnyWord(firstSceneHeadline, HOOK_CONTRAST_WORDS);
  const hasReversal = hasAnyWord(midText, REVERSAL_WORDS);
  const hasQuestion = /[？?]/.test(allText);
  const hasCommentBait = hasQuestion || hasAnyWord(allText, COMMENT_WORDS);
  const hasSaveCta = hasAnyWord(endText, SAVE_WORDS) || tailScenes.some((s) => s.propType === 'checklist_playbook');

  // Anti-spam check for cheap "关注我/领取资料/评论区扣" ending phrases
  const cheapFollowMatches = [];
  for (const piece of [...endCues.map((c) => c.text), ...tailScenes.map(sceneText), ...endSceneExtras]) {
    const m = String(piece || '').match(CHEAP_END_CTA_RE);
    if (m && !cheapFollowMatches.includes(m[0])) cheapFollowMatches.push(m[0]);
    if (cheapFollowMatches.length >= 3) break;
  }
  const hasCheapFollowCta = cheapFollowMatches.length > 0;

  // Visual / Multi-Animation Audit
  const isUniversal = Boolean(specScenes);
  let uniquePropCount = 0;
  let adjacentPropRepeats = 0;
  let adjacentTransitionRepeats = 0;
  let propList = [];
  let propTimelineSummary = '';
  let subKickSceneRatio = null;
  let customComponentCount = 0;

  const moods = scenes
    .map((s) => String(s.mood || s.theme || s.bg || '').trim())
    .filter(Boolean);
  const uniqueMoodCount = new Set(moods).size || (scenes.length > 0 ? 1 : 0);
  const overlongHeadlineCount = scenes.filter(
    (s) => squashText(s.headline || '').length > 26 || squashText(s.subline || '').length > 38
  ).length;

  if (isUniversal) {
    const props = specScenes.map((s) => String(s.propType || '').trim()).filter(Boolean);
    propList = [...new Set(props)];
    uniquePropCount = propList.length;
    for (let i = 1; i < specScenes.length; i += 1) {
      if (specScenes[i].propType && specScenes[i].propType === specScenes[i - 1].propType) {
        adjacentPropRepeats += 1;
      }
      if (i > 1 && specScenes[i].transition && specScenes[i].transition === specScenes[i - 1].transition) {
        adjacentTransitionRepeats += 1;
      }
    }
    propTimelineSummary = specScenes
      .map((s, i) => `#${i + 1}[${(Number(s.start) / fps).toFixed(1)}s] ${s.propType || '-'}/${s.transition || '-'}/${s.mood || '-'}`)
      .join('; ');
    const withSubKicks = specScenes.filter((s) => Array.isArray(s.subKicks) && s.subKicks.length > 0).length;
    subKickSceneRatio = Math.round((withSubKicks / specScenes.length) * 100);
  } else if (projectDir) {
    customComponentCount = countVisualComponents(projectDir);
  }

  // Beat-Sync / Pacing Audit against real audioEnvelope.ts
  let env = null;
  const envPath = projectDir ? path.join(projectDir, 'src', 'data', 'audioEnvelope.ts') : '';
  if (envPath && fs.existsSync(envPath)) {
    try {
      env = parseAudioEnvelopeFile(envPath);
    } catch {
      env = null;
    }
  }
  const envFps = Number(env?.fps) || fps;
  const namedDrops = env
    ? [
        { name: 'HOOK_DROP', frame: env.hookDropFrame },
        { name: 'BOOM', frame: env.boomFrame },
        { name: 'MAIN_DROP', frame: env.mainDropFrame },
      ].filter((d) => Number.isFinite(d.frame) && d.frame > 0)
    : [];
  const majorDrops = namedDrops.map((d) => d.frame);
  const allBeats = env
    ? [...(env.kickFrames || []), ...majorDrops].filter((n) => Number.isFinite(n) && n > 0)
    : [];
  const cuts = scenes.map((s) => Number(s.start)).filter((f) => Number.isFinite(f) && f > 0);
  const totalCuts = cuts.length;
  const beatSyncAvailable = allBeats.length > 0 && totalCuts > 0;
  const beatHitCount = beatSyncAvailable
    ? cuts.filter((cut) => allBeats.some((b) => Math.abs(b - cut) <= 3)).length
    : 0;
  const beatHitRate = beatSyncAvailable ? Math.round((beatHitCount / totalCuts) * 100) : null;
  const majorDropsTotal = majorDrops.length;
  const majorDropsHit =
    beatSyncAvailable && majorDropsTotal > 0
      ? majorDrops.filter((drop) => cuts.some((c) => Math.abs(c - drop) <= 4)).length
      : 0;
  const missingMajorDrops =
    beatSyncAvailable && majorDropsTotal > 0
      ? namedDrops.filter((d) => !cuts.some((c) => Math.abs(c - d.frame) <= 4))
      : [];
  const durationsSec = scenes
    .map((s) => (Number(s.end) - Number(s.start)) / envFps)
    .filter((d) => Number.isFinite(d) && d > 0);
  const avgSceneSec =
    durationsSec.length > 0 ? Number((durationsSec.reduce((a, b) => a + b, 0) / durationsSec.length).toFixed(1)) : 0;
  const maxSceneSec = durationsSec.length > 0 ? Number(Math.max(...durationsSec).toFixed(1)) : 0;

  const caps = { hookScore: 100, visualScore: 100, beatScore: 100, emotionScore: 100, saveScore: 100 };
  const capReasons = [];
  const applyCap = (dim, value, reason) => {
    if (value < caps[dim]) {
      caps[dim] = value;
      capReasons.push(reason);
    }
  };

  if (!hookHasNumber && !hookHasContrast) {
    applyCap('hookScore', 60, '前3秒既无数字冲击也无危机/反差词 → 钩子分上限 60');
  } else if (!hookHasNumber || !hookHasContrast) {
    applyCap('hookScore', 80, '前3秒只有数字或只有反差，缺其中一项 → 钩子分上限 80');
  }
  if (hookLen > 30) {
    applyCap('hookScore', 88, `首条字幕 ${hookLen} 字，3 秒内读不完 → 钩子分上限 88`);
  }
  if (!headlineHasTension) {
    applyCap('hookScore', 82, '首幕画面大字没有数字/反差，前3秒视觉冲击不足 → 钩子分上限 82');
  }

  // Visual & multi-animation red lines
  if (isUniversal) {
    if (uniquePropCount < 5) {
      applyCap('visualScore', 72, `全片动画道具种类偏少（仅 ${uniquePropCount} 种），多动画层次不足 → 动画审美上限 72`);
    } else if (uniquePropCount < 7) {
      applyCap('visualScore', 84, `全片动画道具种类仅 ${uniquePropCount} 种，丰富度还有提升空间 → 动画审美上限 84`);
    }
    if (adjacentPropRepeats > 0) {
      applyCap('visualScore', 82, `存在 ${adjacentPropRepeats} 处相邻分镜重复同一动画道具 → 动画审美上限 82`);
    }
    if (adjacentTransitionRepeats >= 3) {
      applyCap('visualScore', 86, `转场样式连续重复（${adjacentTransitionRepeats} 处） → 动画审美上限 86`);
    }
  } else if (scenes.length > 0 && scenes.length < 8) {
    applyCap('visualScore', 78, `分镜数量偏少（${scenes.length} 幕），视觉推进不够密集 → 动画审美上限 78`);
  }
  if (scenes.length >= 6 && uniqueMoodCount < 3) {
    applyCap('visualScore', 84, `全片光影/情绪色板变化单一（仅 ${uniqueMoodCount} 种） → 动画审美上限 84`);
  }
  if (overlongHeadlineCount >= 3) {
    applyCap('visualScore', 84, `有 ${overlongHeadlineCount} 幕画面主副标题字数偏长，影响排版留白审美 → 动画审美上限 84`);
  }

  // Beat-sync & pacing red lines
  if (beatSyncAvailable) {
    if (beatHitRate < 50) {
      applyCap('beatScore', 66, `切镜鼓点卡点命中率仅 ${beatHitRate}%（${beatHitCount}/${totalCuts} 幕），明显脱拍 → 卡点节奏上限 66`);
    } else if (beatHitRate < 80) {
      applyCap('beatScore', 82, `切镜鼓点卡点命中率 ${beatHitRate}%（${beatHitCount}/${totalCuts} 幕），未达精准卡点标准 → 卡点节奏上限 82`);
    }
    if (majorDropsTotal >= 2 && majorDropsHit < Math.min(2, majorDropsTotal)) {
      applyCap('beatScore', 82, `音乐主高潮/Drop 点仅对齐 ${majorDropsHit}/${majorDropsTotal} → 卡点节奏上限 82`);
    }
  }
  if (maxSceneSec > 9.0) {
    applyCap('beatScore', 84, `存在最长 ${maxSceneSec}s 的拖沓单幕，剪辑节奏不够紧绷 → 卡点节奏上限 84`);
  }
  if (isUniversal && typeof subKickSceneRatio === 'number' && subKickSceneRatio < 50) {
    applyCap('beatScore', 86, `幕内次级鼓点动效（subKicks）覆盖率仅 ${subKickSceneRatio}% → 卡点节奏上限 86`);
  }

  // Content depth & clean ending red lines
  if (!hasReversal) applyCap('emotionScore', 76, '中段没有反转/冲突节点 → 情绪余韵上限 76');
  if (hasCheapFollowCta) {
    applyCap(
      'emotionScore',
      74,
      `结尾含硬广式「${cheapFollowMatches.join(' / ')}」话术，破坏纪录片高级余韵 → 情绪余韵上限 74`
    );
  }
  if (!hasSaveCta) applyCap('saveScore', 76, '缺少可复用的实战心法/认知方法论拆解 → 干货共鸣上限 76');

  return {
    durationSec: Math.round(totalSec),
    fps,
    cueCount: cues.length,
    sceneCount: scenes.length,
    hookText,
    hookLen,
    hookHasNumber,
    hookHasContrast,
    firstSceneHeadline,
    headlineHasTension,
    hasReversal,
    hasQuestion,
    hasCommentBait,
    hasSaveCta,
    hasCheapFollowCta,
    cheapFollowMatches,
    isUniversal,
    uniquePropCount,
    adjacentPropRepeats,
    adjacentTransitionRepeats,
    uniqueMoodCount,
    overlongHeadlineCount,
    propList,
    propTimelineSummary,
    subKickSceneRatio,
    customComponentCount,
    beatSyncAvailable,
    beatHitCount,
    totalCuts,
    beatHitRate,
    majorDropsHit,
    majorDropsTotal,
    missingMajorDrops,
    avgSceneSec,
    maxSceneSec,
    endingText: endCues.slice(-3).map((c) => c.text).join(' / '),
    caps,
    capReasons,
  };
}

function computeOverallScore(dims) {
  return Math.round(DIM_WEIGHTS.reduce((sum, [key, weight]) => sum + (Number(dims[key]) || 0) * weight, 0));
}

export function applyAuditCaps(diag, audit) {
  const dims = {};
  const capNotes = [];
  for (const [key] of DIM_WEIGHTS) {
    let value = Math.round(Number(diag && diag[key]));
    if (!Number.isFinite(value) || value <= 0) value = 60;
    value = Math.max(0, Math.min(100, value));
    const cap = Number(audit && audit.caps ? audit.caps[key] : 100);
    if (Number.isFinite(cap) && value > cap) {
      capNotes.push(`${DIM_LABELS[key]} 按客观红线从 ${value} 截断到 ${cap}`);
      value = cap;
    }
    dims[key] = value;
  }
  return { dims, overall: computeOverallScore(dims), capNotes };
}

/**
 * 90 分以上的文本类维度必须给出能从成片里逐字核对的依据原文（字幕或画面大字），
 * 否则证明 AI 只是在凭感觉抬分，直接截断到 84。
 * （visualScore 与 beatScore 由客观本地道具/鼓点审计截断把关，不强求逐字台词匹配。）
 */
const TEXT_EVIDENCE_DIMS = ['hookScore', 'emotionScore', 'saveScore'];

export function applyEvidenceCaps(diag, story, dims, capNotes) {
  const transcript = plainText(
    [
      ...((story && story.subtitles) || []).map((s) => s.text),
      ...((story && story.scenes) || []).map((s) => `${s.headline || ''} ${s.subline || ''}`),
    ].join(' ')
  );
  const evidence = diag && diag.evidence && typeof diag.evidence === 'object' ? diag.evidence : {};
  for (const key of TEXT_EVIDENCE_DIMS) {
    if ((Number(dims[key]) || 0) < 90) continue;
    const raw = String(evidence[key] || '');
    const quoted = [];
    const quoteRe = /[「『“"]([^」』”"]{6,})[」』”"]/g;
    let m;
    while ((m = quoteRe.exec(raw)) !== null) quoted.push(m[1]);

    const quotedMatched = quoted.some((q) => {
      const p = plainText(q);
      return p.length >= 6 && transcript.includes(p);
    });
    const fullPlain = plainText(raw);
    let chunkMatched = fullPlain.length >= 6 && transcript.includes(fullPlain);
    if (!quotedMatched && !chunkMatched && fullPlain.length >= 10) {
      for (let i = 0; i <= fullPlain.length - 10; i += 2) {
        if (transcript.includes(fullPlain.slice(i, i + 10))) {
          chunkMatched = true;
          break;
        }
      }
    }

    if (fullPlain.length < 6) {
      capNotes.push(`${DIM_LABELS[key]} 打到 90+ 却没有给出依据原文 → 按纪律截断到 84`);
      dims[key] = 84;
      continue;
    }
    if (!quotedMatched && !chunkMatched) {
      capNotes.push(`${DIM_LABELS[key]} 的依据「${raw.slice(0, 24)}」在成片字幕/画面里找不到 → 截断到 84`);
      dims[key] = 84;
    }
  }
  return computeOverallScore(dims);
}


class DouyinManager {
  constructor() {
    this.accounts = [];
    this.listeners = new Set();
    this.activeAction = null; // { accountId, type, child, cancelled }
    this.optimizeRun = null;
    this.logs = [];
    this.load();
    for (const j of jobManager.jobs || []) {
      if (j.optimizeRun && j.optimizeRun.status === 'running') {
        j.optimizeRun = { ...j.optimizeRun, status: 'interrupted', phase: 'done', message: '⚠️ 服务重启导致自动优化中断，可重新启动' };
      }
    }
  }

  load() {
    if (fs.existsSync(DOUYIN_FILE)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(DOUYIN_FILE, 'utf8'));
        if (Array.isArray(parsed)) this.accounts = parsed.map(normalizeAccount);
      } catch {
        this.accounts = [];
      }
    }
    this.save();
  }

  save() {
    fs.writeFileSync(DOUYIN_FILE, JSON.stringify(this.accounts, null, 2), 'utf8');
  }

  addSseClient(res) {
    this.listeners.add(res);
    res.write(`event: state\ndata: ${JSON.stringify(this.getSnapshot())}\n\n`);
  }

  removeSseClient(res) {
    this.listeners.delete(res);
  }

  emit(eventName, payload) {
    const msg = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of this.listeners) {
      try {
        res.write(msg);
      } catch {
        this.listeners.delete(res);
      }
    }
  }

  appendLog(line) {
    const clean = String(line || '').replace(/\r/g, '').trimEnd();
    if (!clean) return;
    const stamp = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    const entry = `[${stamp}] ${clean}`;
    this.logs.push(entry);
    if (this.logs.length > 250) this.logs = this.logs.slice(-250);
    this.emit('log', { line: entry });
  }

  getSnapshot() {
    return {
      accounts: this.accounts,
      activeAction: this.activeAction
        ? {
            accountId: this.activeAction.accountId,
            type: this.activeAction.type,
            qrUpdatedAt: this.activeAction.qrUpdatedAt || 0,
          }
        : null,
      logs: this.logs,
      optimizeRun: this.optimizeRun
        ? (({ cancelled, ...rest }) => rest)(this.optimizeRun)
        : null,
    };
  }

  broadcastState() {
    this.save();
    this.emit('state', this.getSnapshot());
  }

  getAccount(id) {
    return this.accounts.find((a) => a.id === id) || null;
  }

  ensureIdle() {
    if (this.activeAction) {
      throw new Error(`当前正在执行抖音任务 (${this.activeAction.type})，请先等待完成或点击「停止操作」`);
    }
  }

  cleanupAccountChrome(accountId) {
    const safeId = String(accountId || '').replace(/[^a-zA-Z0-9_-]/g, '');
    if (safeId) {
      const psCmd = `Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'chrome|msedge' -and $_.CommandLine -like '*douyin_profiles*${safeId}*' } | ForEach-Object { taskkill /PID $_.ProcessId /T /F 2>$null }`;
      try {
        execSync(`powershell.exe -NoProfile -Command "${psCmd}"`, { windowsHide: true, timeout: 6000 });
      } catch {
        // ignore
      }
      const qrFile = path.join(DOUYIN_BANNERS_DIR, `${safeId}_login_qr.png`);
      if (fs.existsSync(qrFile)) {
        try {
          fs.unlinkSync(qrFile);
        } catch {
          // ignore
        }
      }
    }
  }

  cancelActiveAction() {
    if (!this.activeAction) return this.getSnapshot();
    this.activeAction.cancelled = true;
    const accId = this.activeAction.accountId;
    const pid = this.activeAction.child?.pid;
    if (pid) {
      try {
        execSync(`taskkill /PID ${pid} /T /F`, { windowsHide: true });
      } catch {
        // ignore
      }
    }
    this.cleanupAccountChrome(accId);
    this.activeAction = null;
    this.appendLog('⏹ 已停止当前抖音运营/浏览器操作');
    this.broadcastState();
    return this.getSnapshot();
  }

  createAccount(params) {
    const douyinId = String(params.douyinId || '').trim();
    const nickname = String(params.nickname || '').trim() || douyinId || '我的抖音财经号';
    if (!douyinId && !params.nickname) {
      throw new Error('请填写抖音号或账号昵称');
    }
    const id = `dy-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
    const profileDir = path.join(DOUYIN_PROFILES_DIR, id);
    fs.mkdirSync(profileDir, { recursive: true });

    const account = normalizeAccount({
      id,
      douyinId: douyinId || id,
      nickname,
      niche: String(params.niche || '商业人物励志 / 财经故事动效').trim(),
      targetAudience: String(params.targetAudience || '22-45岁创业者、职场人与理财认知提升人群').trim(),
      bio: String(params.bio || '每天 90 秒 · 看懂顶尖企业家绝境翻盘心法\n拆解真实商业史｜关注领思维导图').trim(),
      bannerTagline: String(params.bannerTagline || `${nickname} · 破局心法`).trim(),
      bannerSubline: String(params.bannerSubline || '用高燃动效讲述商业真相 · 欢迎关注追更').trim(),
      bannerCta: String(params.bannerCta || '✦ 点击「关注」追更全集 · 评论区领高清思维导图 ✦').trim(),
      bannerStyle: params.bannerStyle || 'editorial_gold',
      bannerImagePath: '',
      avatarImagePath: '',
      avatarUpdatedAt: 0,
      nicknameIdeas: [],
      mindmaps: [],
      carousels: [],
      lastDiagnosis: null,
      profileDir,
      authStatus: 'unverified',
      lastAuthAt: null,
      metrics: {
        followersLabel: '-',
        likesLabel: '-',
        worksLabel: '-',
      },
      opsPlan: {
        strategySummary: '',
        pinnedCommentTemplates: [],
        replyScripts: [],
        calendar: [],
      },
      publishHistory: [],
      lastReview: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    this.accounts.unshift(account);
    this.appendLog(`✅ 已添加抖音账号档案：${account.nickname} (${account.douyinId})`);
    this.broadcastState();
    return account;
  }

  updateAccount(id, patch) {
    const acc = this.getAccount(id);
    if (!acc) throw new Error('未找到该抖音账号');
    const allowed = [
      'douyinId',
      'nickname',
      'niche',
      'targetAudience',
      'bio',
      'bannerTagline',
      'bannerSubline',
      'bannerCta',
      'bannerStyle',
    ];
    for (const k of allowed) {
      if (patch[k] !== undefined) acc[k] = String(patch[k]).trim();
    }
    acc.updatedAt = new Date().toISOString();
    this.broadcastState();
    return acc;
  }

  deleteAccount(id) {
    const acc = this.getAccount(id);
    if (!acc) throw new Error('未找到该抖音账号');
    if (this.activeAction?.accountId === id) {
      throw new Error('该账号正在执行浏览器任务，请先停止后再删除');
    }
    this.accounts = this.accounts.filter((a) => a.id !== id);
    this.save();
    this.emit('state', this.getSnapshot());
    return { ok: true };
  }

  runDriver(accountId, type, driverArgs, onEvent = null, { interactive = true } = {}) {
    this.ensureIdle();
    const pyExe = fs.existsSync(TTS_PYTHON_EXE) ? TTS_PYTHON_EXE : 'python';
    return new Promise((resolve, reject) => {
      const child = spawn(pyExe, ['-X', 'utf8', DRIVER_SCRIPT, ...driverArgs], {
        cwd: STUDIO_ROOT,
        env: buildSpawnEnv(),
        shell: false,
        windowsHide: !interactive,
      });

      const actionObj = { accountId, type, child, cancelled: false, qrUpdatedAt: 0 };
      this.activeAction = actionObj;
      this.broadcastState();

      let bufOut = '';
      let bufErr = '';
      let lastData = {};

      const handleLine = (line) => {
        const s = line.trim();
        if (!s) return;
        try {
          const obj = JSON.parse(s);
          if (obj.message) this.appendLog(obj.message);
          if (obj.data) lastData = obj.data;
          if (onEvent) onEvent(obj);
        } catch {
          this.appendLog(s);
        }
      };

      child.stdout.on('data', (chunk) => {
        bufOut += chunk.toString('utf8');
        const parts = bufOut.split('\n');
        bufOut = parts.pop() || '';
        parts.forEach(handleLine);
      });

      child.stderr.on('data', (chunk) => {
        bufErr += chunk.toString('utf8');
        const parts = bufErr.split('\n');
        bufErr = parts.pop() || '';
        parts.forEach((p) => p.trim() && this.appendLog(`[驱动] ${p.trim()}`));
      });

      child.on('error', (err) => {
        if (this.activeAction === actionObj) this.activeAction = null;
        this.broadcastState();
        reject(err);
      });

      child.on('close', (code) => {
        if (bufOut.trim()) handleLine(bufOut);
        if (bufErr.trim()) this.appendLog(`[驱动] ${bufErr.trim()}`);
        if (this.activeAction === actionObj) this.activeAction = null;
        this.broadcastState();
        if (actionObj.cancelled) return reject(new Error('操作已手动停止'));
        if (code === 0) resolve(lastData);
        else reject(new Error(`抖音驱动进程退出 (${code})`));
      });
    });
  }

  runAgyJson(accountId, type, prompt, { model = '', taskKey = 'douyinText' } = {}) {
    this.ensureIdle();
    fs.mkdirSync(CLEAN_AGY_CWD, { recursive: true });
    const chosenModel = model || quotaManager.getModel(taskKey);
    const args = [
      '-p',
      prompt,
      '--model',
      chosenModel,
      '--disable-slash-commands',
      '--dangerously-skip-permissions',
      '--output-format',
      'stream-json',
    ];
    this.appendLog(`🤖 启动 AI 运营大脑 (${type} · ${chosenModel})...`);

    return new Promise((resolve, reject) => {
      const child = spawn(AGY_EXE, args, {
        cwd: CLEAN_AGY_CWD,
        env: buildSpawnEnv(),
        shell: false,
        windowsHide: true,
      });

      const actionObj = { accountId, type, child, cancelled: false };
      this.activeAction = actionObj;
      this.broadcastState();

      let buf = '';
      let finalResponse = '';
      let stderrTail = '';
      let lastUsage = null;

      const onLine = (raw) => {
        const s = raw.trim();
        if (!s) return;
        try {
          const obj = JSON.parse(s);
          if (obj.event === 'step_update' && obj.step_update?.text_delta) {
            const snip = obj.step_update.text_delta.replace(/\s+/g, ' ').trim();
            if (snip) this.appendLog(`[AI] ${snip.slice(0, 140)}`);
          } else if (obj.event === 'result' && obj.result) {
            finalResponse = obj.result.response || '';
            if (obj.result.usage) lastUsage = obj.result.usage;
          }
        } catch {
          // ignore non-json
        }
      };

      child.stdout.on('data', (c) => {
        buf += c.toString('utf8');
        const parts = buf.split('\n');
        buf = parts.pop() || '';
        parts.forEach(onLine);
      });

      child.stderr.on('data', (c) => {
        const txt = c.toString('utf8').trim();
        if (txt) {
          stderrTail = (stderrTail + ' ' + txt).slice(-600);
          this.appendLog(`[AI] ${txt}`);
        }
      });

      child.on('error', (err) => {
        if (this.activeAction === actionObj) this.activeAction = null;
        this.broadcastState();
        reject(err);
      });

      child.on('close', (code) => {
        if (buf.trim()) onLine(buf);
        if (this.activeAction === actionObj) this.activeAction = null;
        this.broadcastState();
        if (actionObj.cancelled) return reject(new Error('AI 运营任务已手动停止'));
        if (lastUsage) quotaManager.recordUsage(lastUsage);
        if (code !== 0) {
          const detail = stderrTail.replace(/\s+/g, ' ').trim().slice(-260);
          return reject(new Error(`AI 进程异常退出 (${code})${detail ? `：${detail}` : ''}`));
        }
        try {
          resolve(parseJsonFromAiResponse(finalResponse));
        } catch (err) {
          reject(new Error(`AI 返回结果格式解析失败: ${err.message}`));
        }
      });
    });
  }

  async runCachedAgyJson(accountId, type, prompt, { taskKey = 'douyinText', cacheNs = '', cacheKey = null, forceRefresh = false } = {}) {
    if (cacheNs && cacheKey && !forceRefresh) {
      const hit = quotaManager.getCache(cacheNs, cacheKey);
      if (hit) {
        this.appendLog(`⚡ 命中本地 AI 缓存 (${type})，本次 0 额度消耗！`);
        return hit;
      }
    }
    const data = await this.runAgyJson(accountId, type, prompt, { taskKey });
    if (cacheNs && cacheKey && data && typeof data === 'object') {
      quotaManager.setCache(cacheNs, cacheKey, data);
    }
    return data;
  }

  async renderProfileBanner(accountId, opts = {}) {
    const acc = this.getAccount(accountId);
    if (!acc) throw new Error('未找到该抖音账号');

    if (opts.nickname !== undefined) acc.nickname = String(opts.nickname).trim() || acc.nickname;
    if (opts.headline !== undefined) acc.bannerTagline = String(opts.headline).trim();
    if (opts.subline !== undefined) acc.bannerSubline = String(opts.subline).trim();
    if (opts.cta !== undefined) acc.bannerCta = String(opts.cta).trim();
    if (opts.style !== undefined) acc.bannerStyle = opts.style;

    const cfgPath = path.join(DOUYIN_BANNERS_DIR, `${acc.id}_cfg.json`);
    const outPath = path.join(DOUYIN_BANNERS_DIR, `${acc.id}_banner.png`);
    fs.writeFileSync(
      cfgPath,
      JSON.stringify({
        style: acc.bannerStyle || 'editorial_gold',
        nickname: acc.nickname,
        douyinId: acc.douyinId,
        headline: acc.bannerTagline || `${acc.nickname} · 商业破局`,
        subline: acc.bannerSubline || acc.bio.split('\n')[0] || '',
        cta: acc.bannerCta || '✦ 点击「关注」追更全集 · 评论区领高清思维导图 ✦',
        badge: `${acc.niche.slice(0, 18)} · 官方主页`,
        photoPath: opts.photoPath || '',
      }),
      'utf8'
    );

    await this.runDriver(
      accountId,
      '渲染主页封面图',
      ['render-banner', '--config', cfgPath, '--out', outPath],
      null,
      { interactive: false }
    );

    acc.bannerImagePath = outPath;
    acc.bannerUpdatedAt = Date.now();
    acc.updatedAt = new Date().toISOString();
    this.broadcastState();
    return acc;
  }

  async renderProfileAvatar(accountId, opts = {}) {
    const acc = this.getAccount(accountId);
    if (!acc) throw new Error('未找到该抖音账号');

    if (opts.nickname !== undefined) acc.nickname = String(opts.nickname).trim() || acc.nickname;
    if (opts.style !== undefined) acc.bannerStyle = opts.style;

    const cfgPath = path.join(DOUYIN_BANNERS_DIR, `${acc.id}_avatar_cfg.json`);
    const outPath = path.join(DOUYIN_BANNERS_DIR, `${acc.id}_avatar.png`);
    fs.writeFileSync(
      cfgPath,
      JSON.stringify({
        style: acc.bannerStyle || 'editorial_gold',
        nickname: acc.nickname,
        monogram: opts.monogram || '',
        badge: opts.badge || acc.nickname,
      }),
      'utf8'
    );

    await this.runDriver(
      accountId,
      '渲染品牌头像',
      ['render-avatar', '--config', cfgPath, '--out', outPath],
      null,
      { interactive: false }
    );

    acc.avatarImagePath = outPath;
    acc.avatarUpdatedAt = Date.now();
    acc.updatedAt = new Date().toISOString();
    this.broadcastState();
    return acc;
  }

  startLogin(accountId) {
    const acc = this.getAccount(accountId);
    if (!acc) throw new Error('未找到该抖音账号');
    const qrPath = path.join(DOUYIN_BANNERS_DIR, `${acc.id}_login_qr.png`);
    if (fs.existsSync(qrPath)) {
      try {
        fs.unlinkSync(qrPath);
      } catch {
        // ignore
      }
    }

    this.runDriver(accountId, '扫码登录授权', ['login', '--profile', acc.profileDir, '--qr-out', qrPath], (ev) => {
      if (ev.event === 'qr_updated' && this.activeAction && this.activeAction.accountId === accountId) {
        this.activeAction.qrUpdatedAt = Date.now();
        this.emit('state', this.getSnapshot());
      } else if (ev.event === 'auth_result' && ev.data) {
        acc.authStatus = ev.data.authorized ? 'authorized' : 'expired';
        acc.lastAuthAt = new Date().toISOString();
        if (ev.data.nickname) acc.nickname = ev.data.nickname;
        if (ev.data.metrics) acc.metrics = { ...acc.metrics, ...ev.data.metrics };
        this.broadcastState();
      }
    }).catch((err) => this.appendLog(`❌ 登录提示: ${err.message}`));
    return this.getSnapshot();
  }

  syncStatus(accountId) {
    const acc = this.getAccount(accountId);
    if (!acc) throw new Error('未找到该抖音账号');
    this.runDriver(accountId, '同步创作者状态', ['check', '--profile', acc.profileDir], (ev) => {
      if (ev.event === 'auth_result' && ev.data) {
        acc.authStatus = ev.data.authorized ? 'authorized' : 'expired';
        if (ev.data.nickname) acc.nickname = ev.data.nickname;
        if (ev.data.metrics) acc.metrics = { ...acc.metrics, ...ev.data.metrics };
        acc.updatedAt = new Date().toISOString();
        this.broadcastState();
      }
    }).catch((err) => this.appendLog(`❌ 状态同步失败: ${err.message}`));
    return this.getSnapshot();
  }

  openProfileSync(accountId) {
    const acc = this.getAccount(accountId);
    if (!acc) throw new Error('未找到该抖音账号');
    const cfgPath = path.join(DOUYIN_BANNERS_DIR, `${acc.id}_profile.json`);
    fs.writeFileSync(
      cfgPath,
      JSON.stringify({
        nickname: acc.nickname,
        bio: acc.bio,
        coverImagePath: acc.bannerImagePath || '',
      }),
      'utf8'
    );
    this.runDriver(accountId, '打开主页编辑资料', ['profile', '--profile', acc.profileDir, '--config', cfgPath]).catch(
      (err) => this.appendLog(`❌ 主页辅助更新失败: ${err.message}`)
    );
    return this.getSnapshot();
  }

  publishVideo(accountId, { jobId, videoPath, coverPath, coverType = '3x4', title, caption, hashtags, mode = 'review' }) {
    const acc = this.getAccount(accountId);
    if (!acc) throw new Error('未找到该抖音账号');

    let resolvedVideo = videoPath || '';
    let resolvedCover = coverPath || '';
    if (jobId) {
      const job = jobManager.getJob(jobId);
      if (!job) throw new Error('所选视频工程不存在');
      resolvedVideo = jobManager.findFinalVideo(job.projectDir) || jobManager.findPreviewVideo(job.projectDir) || '';
      if (!resolvedCover) {
        const c34 = path.join(job.projectDir, 'out', 'covers', 'douyin_cover_3x4.png');
        const c16 = path.join(job.projectDir, 'out', 'covers', 'douyin_cover_16x9.png');
        resolvedCover = coverType === '16x9' ? (fs.existsSync(c16) ? c16 : c34) : fs.existsSync(c34) ? c34 : c16;
      }
    }

    if (!resolvedVideo || !fs.existsSync(resolvedVideo)) {
      throw new Error('未找到可发布的本地 MP4 文件，请先完成视频渲染');
    }

    const rec = {
      id: `pub-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
      jobId: jobId || '',
      title: String(title || '').trim() || '未命名作品',
      caption: String(caption || '').trim(),
      hashtags: Array.isArray(hashtags) ? hashtags : String(hashtags || '').split(/[\s,，#]+/).filter(Boolean),
      videoPath: resolvedVideo,
      coverPath: fs.existsSync(resolvedCover) ? resolvedCover : '',
      mode,
      status: mode === 'publish' ? 'publishing' : mode === 'draft' ? 'draft_pushed' : 'pushed_review',
      views: 0,
      likes: 0,
      comments: 0,
      publishedAt: new Date().toISOString(),
    };
    acc.publishHistory.unshift(rec);
    this.broadcastState();

    const cfgPath = path.join(DOUYIN_BANNERS_DIR, `${acc.id}_pub.json`);
    fs.writeFileSync(
      cfgPath,
      JSON.stringify({
        videoPath: rec.videoPath,
        coverPath: rec.coverPath,
        title: rec.title,
        caption: rec.caption,
        hashtags: rec.hashtags,
        mode,
      }),
      'utf8'
    );

    this.runDriver(
      accountId,
      '推送作品到抖音创作者中心',
      ['publish', '--profile', acc.profileDir, '--config', cfgPath],
      (ev) => {
        if (ev.event === 'published') {
          rec.status = 'published';
          rec.publishedAt = new Date().toISOString();
          this.broadcastState();
        } else if (ev.event === 'need_user_action') {
          rec.status = 'need_verify';
          this.broadcastState();
        }
      }
    ).catch((err) => {
      rec.status = 'failed';
      this.broadcastState();
      this.appendLog(`❌ 推送发布中断: ${err.message}`);
    });

    return { record: rec, snapshot: this.getSnapshot() };
  }

  async aiGenerateProfilePackage(accountId) {
    const acc = this.getAccount(accountId);
    if (!acc) throw new Error('未找到该抖音账号');

    const prompt = `你是一名顶级抖音百万粉商业财经号操盘手。请为以下抖音账号策划高转化主页包装方案：
- 当前昵称：${acc.nickname}（抖音号：${acc.douyinId}）
- 账号赛道：${acc.niche}
- 目标受众：${acc.targetAudience}

请仅输出一个合法 JSON 对象（不要包含其他解释），结构如下：
{
  "nicknameSuggestions": ["建议昵称1", "建议昵称2"],
  "bio": "3行以内高转化抖音个人简介（总字数<=85字，突出定位+利益点+关注钩子）",
  "bannerTagline": "主页背景头图主大字标题（<=14字，冲击力强）",
  "bannerSubline": "主页头图副标题（<=26字）",
  "pinnedCommentTemplates": ["置顶吸粉神评1", "置顶引导领资料/追更神评2"],
  "replyScripts": ["粉丝提问商业案例标准回复话术", "赞美与催更粉丝高情商回复"]
}`;

    const data = await this.runCachedAgyJson(accountId, 'AI规划主页人设与简介', prompt, {
      cacheNs: 'profile_pkg',
      cacheKey: { n: acc.nickname, niche: acc.niche, aud: acc.targetAudience },
    });
    if (data.bio) acc.bio = String(data.bio).trim();
    if (data.bannerTagline) acc.bannerTagline = String(data.bannerTagline).trim();
    if (data.bannerSubline) acc.bannerSubline = String(data.bannerSubline).trim();
    if (Array.isArray(data.pinnedCommentTemplates)) acc.opsPlan.pinnedCommentTemplates = data.pinnedCommentTemplates;
    if (Array.isArray(data.replyScripts)) acc.opsPlan.replyScripts = data.replyScripts;
    acc.nicknameSuggestions = data.nicknameSuggestions || [];
    acc.updatedAt = new Date().toISOString();
    this.appendLog(`✅ AI 已生成新版主页简介与头图文案，正在渲染 1125×633 主页封面...`);
    this.broadcastState();

    return this.renderProfileBanner(accountId);
  }

  async aiOptimizeCaption(accountId, { jobId, title, topic, currentCaption }) {
    const acc = this.getAccount(accountId);
    if (!acc) throw new Error('未找到该抖音账号');

    const job = jobId ? jobManager.getJob(jobId) : null;
    const prompt = `你是一名精通抖音推荐算法（完播率、评论率、收藏转发率）的爆款文案主编。
请为账号「${acc.nickname}」（赛道：${acc.niche}，受众：${acc.targetAudience}）优化一条即将发布的抖音视频文案：
- 视频标题：${title || job?.title || '未命名'}
- 核心剧情/卖点：${topic || job?.topic || currentCaption || '商业人物绝境逆袭故事'}
- 当前草稿文案：${currentCaption || '无'}

请仅输出合法 JSON：
{
  "title": "15-26字高点击率悬浮/发布标题",
  "caption": "2-3句强共鸣正文，结尾带互动提问",
  "hashtags": ["话题1", "话题2", "话题3", "话题4", "话题5"],
  "bestPublishTime": "推荐最佳发布时段（如 周二/四 19:30-20:30）",
  "pinnedComment": "发完视频后立刻自评置顶的互动钩子"
}`;

    const result = await this.runCachedAgyJson(accountId, 'AI优化发布标题与爆款文案', prompt, {
      cacheNs: 'caption',
      cacheKey: { t: title || job?.title, top: topic || job?.topic, cur: currentCaption },
    });
    this.appendLog(`✅ AI 已生成爆款发布文案与 5 个精准话题标签`);
    return result;
  }

  async aiGenerateOpsPlan(accountId, { days = 7, goal = '快速涨粉与高完播收藏' } = {}) {
    const acc = this.getAccount(accountId);
    if (!acc) throw new Error('未找到该抖音账号');

    const prompt = `你是一名抖音商业财经类 IP 长期运营总监，请为账号「${acc.nickname}」（赛道：${acc.niche}，目标受众：${acc.targetAudience}）制定未来 ${days} 天的长期涨粉运营方案与视频选题日历。
核心运营目标：${goal}

请仅输出合法 JSON：
{
  "strategySummary": "200字以内核心增长打法（更新频率、钩子结构、评论区转化粉丝路径）",
  "pinnedCommentTemplates": ["高转化置顶评论1", "高转化置顶评论2"],
  "replyScripts": ["粉丝催更回复话术", "质疑争论高情商引流话术"],
  "calendar": [
    {
      "day": "Day 1",
      "title": "可直接制作视频的爆款短标题（8-14字）",
      "topic": "60-120字完整视频故事线与核心卖点，可直接送入视频工厂制作成片",
      "hook": "前3秒反常识开场黄金台词",
      "publishTime": "19:30"
    }
  ]
}
请至少生成 ${Math.min(10, Math.max(5, Number(days) || 7))} 条高差异化爆款选题放在 calendar 中。`;

    const data = await this.runCachedAgyJson(accountId, 'AI制定长期运营策略与选题日历', prompt, {
      cacheNs: 'ops_plan',
      cacheKey: { niche: acc.niche, aud: acc.targetAudience, days, goal },
    });
    const prevDone = (acc.opsPlan?.calendar || []).filter((c) => c.status !== 'planned');
    const newItems = (data.calendar || []).map((c, idx) => ({
      id: `cal-${Date.now()}-${idx}`,
      day: c.day || `Day ${idx + 1}`,
      title: String(c.title || '').trim(),
      topic: String(c.topic || '').trim(),
      hook: String(c.hook || '').trim(),
      publishTime: String(c.publishTime || '19:30').trim(),
      status: 'planned',
      jobId: '',
    }));

    acc.opsPlan = {
      strategySummary: data.strategySummary || acc.opsPlan?.strategySummary || '',
      pinnedCommentTemplates: data.pinnedCommentTemplates || acc.opsPlan?.pinnedCommentTemplates || [],
      replyScripts: data.replyScripts || acc.opsPlan?.replyScripts || [],
      calendar: [...prevDone, ...newItems],
    };
    acc.updatedAt = new Date().toISOString();
    this.appendLog(`✅ AI 已生成 ${newItems.length} 条爆款选题排期与粉丝运营话术！`);
    this.broadcastState();
    return acc;
  }

  async aiReviewPerformance(accountId) {
    const acc = this.getAccount(accountId);
    if (!acc) throw new Error('未找到该抖音账号');

    const prompt = `请分析以下抖音账号的历史发布表现与运营数据，给出下一阶段优化建议和 3 个迭代升级选题：
- 账号：${acc.nickname}（${acc.niche}）
- 主页数据：${JSON.stringify(acc.metrics || {})}
- 历史发布记录：${JSON.stringify((acc.publishHistory || []).slice(0, 12))}

请仅输出合法 JSON：
{
  "reviewSummary": "客观复盘结论（分析高赞/高评或低流量作品的原因，给出可执行调整动作）",
  "strengths": ["优势1", "优势2"],
  "improvements": ["改进动作1", "改进动作2"],
  "nextTopics": [
    {
      "day": "下周迭代1",
      "title": "升级爆款标题",
      "topic": "完整故事线与卖点（可直接做视频）",
      "hook": "开场3秒爆点钩子",
      "publishTime": "20:00"
    }
  ]
}`;

    const review = await this.runAgyJson(accountId, 'AI复盘数据并生成迭代选题', prompt);
    acc.lastReview = { ...review, reviewedAt: new Date().toISOString() };
    if (Array.isArray(review.nextTopics) && review.nextTopics.length > 0) {
      const appended = review.nextTopics.map((c, idx) => ({
        id: `rev-${Date.now()}-${idx}`,
        day: c.day || `迭代 ${idx + 1}`,
        title: String(c.title || '').trim(),
        topic: String(c.topic || '').trim(),
        hook: String(c.hook || '').trim(),
        publishTime: String(c.publishTime || '20:00').trim(),
        status: 'planned',
        jobId: '',
      }));
      acc.opsPlan.calendar = [...appended, ...(acc.opsPlan?.calendar || [])];
    }
    acc.updatedAt = new Date().toISOString();
    this.appendLog(`✅ AI 数据复盘已完成，并把新迭代选题加入了排期日历！`);
    this.broadcastState();
    return acc;
  }

  updatePublishMetrics(accountId, recordId, patch) {
    const acc = this.getAccount(accountId);
    if (!acc) throw new Error('未找到该抖音账号');
    const rec = (acc.publishHistory || []).find((r) => r.id === recordId);
    if (!rec) throw new Error('未找到该发布记录');
    if (patch.views !== undefined) rec.views = Math.max(0, Number(patch.views) || 0);
    if (patch.likes !== undefined) rec.likes = Math.max(0, Number(patch.likes) || 0);
    if (patch.comments !== undefined) rec.comments = Math.max(0, Number(patch.comments) || 0);
    if (patch.status !== undefined) rec.status = String(patch.status).trim();
    acc.updatedAt = new Date().toISOString();
    this.broadcastState();
    return acc;
  }

  async sendCalendarItemToFactory(accountId, itemId, sharedOptions = {}) {
    const acc = this.getAccount(accountId);
    if (!acc) throw new Error('未找到该抖音账号');
    const item = (acc.opsPlan?.calendar || []).find((c) => c.id === itemId);
    if (!item) throw new Error('未找到该排期选题');

    const createdJob = await jobManager.createAndRunJob({
      title: item.title,
      topic: `${item.topic}${item.hook ? `\n开场前3秒核心钩子：${item.hook}` : ''}`,
      aspectRatio: sharedOptions.aspectRatio || '9:16',
      targetDurationSec: Number(sharedOptions.targetDurationSec) || 90,
      stylePreset: sharedOptions.stylePreset || 'editorial_gold',
      audioSource: sharedOptions.audioSource || 'preset',
      model: sharedOptions.model || 'gemini-4-neon-high',
      queueIfBusy: true,
    });

    item.status = 'in_production';
    item.jobId = createdJob.id;
    acc.updatedAt = new Date().toISOString();
    this.appendLog(`🎬 已将选题《${item.title}》送入视频工厂排队制作 (${createdJob.id})`);
    this.broadcastState();
    return { item, job: createdJob, snapshot: this.getSnapshot() };
  }

  getJobContextText(jobId) {
    const job = jobId ? jobManager.getJob(jobId) : null;
    if (!job) {
      return { job: null, title: '', topic: '', scriptSummary: '', story: null };
    }
    const parts = [];
    if (job.topic) parts.push(`核心剧情：${job.topic}`);
    let story = null;
    try {
      story = jobManager.getJobStory(jobId);
    } catch {
      story = null;
    }
    if (story) {
      const lines = (story.subtitles || []).map((s) => s.text).filter(Boolean);
      if (lines.length > 0) parts.push(`分镜台词：${lines.join(' / ')}`);
      if (story.copyText) parts.push(`已有文案：${story.copyText}`);
    } else {
      const copyFile = jobManager.findCopyFile(job);
      if (copyFile && fs.existsSync(copyFile)) {
        parts.push(`已有文案：${fs.readFileSync(copyFile, 'utf8')}`);
      }
    }
    return {
      job,
      title: job.title || '',
      topic: job.topic || '',
      scriptSummary: parts.join('\n').slice(0, 1500),
      story,
    };
  }

  buildMindmapMarkdown(data, acc) {
    const lines = [];
    lines.push(`# ${data.centralTitle || '商业复盘思维导图'}`);
    if (data.subtitle) lines.push('', `> ${data.subtitle}`);
    for (const b of data.branches || []) {
      lines.push('', `## ${b.icon || '💡'} ${b.title || '核心维度'}`);
      if (b.summary) lines.push(`- **核心论点**：${b.summary}`);
      for (const p of b.points || []) {
        lines.push(`- ${p}`);
      }
    }
    if (Array.isArray(data.takeaways) && data.takeaways.length > 0) {
      lines.push('', '## ⚡ 普通人可抄作业 · 实战心法');
      data.takeaways.forEach((t, i) => lines.push(`${i + 1}. ${t}`));
    }
    lines.push('', '---', `出品账号：@${acc.nickname}（抖音号：${acc.douyinId}）`, data.tagline ? `> ${data.tagline}` : '');
    return lines.filter((x) => x !== undefined).join('\n');
  }

  async aiGenerateNicknames(accountId, { styleHint = '' } = {}) {
    const acc = this.getAccount(accountId);
    if (!acc) throw new Error('未找到该抖音账号');

    const prompt = `你是一名操盘过多个百万粉商业财经 IP 的抖音命名大师。请为以下账号设计 8 个极易记住、搜索友好、一眼看出价值且让人忍不住想点「关注」的爆款抖音昵称：
- 当前昵称：${acc.nickname}
- 垂直赛道：${acc.niche}
- 目标受众：${acc.targetAudience}
- 个人偏好关键词/风格补充：${styleHint || '沉稳有质感、带商业洞察感或破局张力，避免生僻字与纯符号'}

请覆盖以下 4 种不同气质流派（每种 2 个）：权威商业史、狠人破局感、犀利认知派、个人IP陪伴感。
请仅输出合法 JSON：
{
  "ideas": [
    {
      "name": "3-7字爆款昵称",
      "style": "权威商业史",
      "reason": "15-30字记忆点与涨粉心理学拆解"
    }
  ]
}`;

    const res = await this.runCachedAgyJson(accountId, 'AI策划爆款账号昵称', prompt, {
      cacheNs: 'nicknames',
      cacheKey: { niche: acc.niche, aud: acc.targetAudience, styleHint },
    });
    const ideas = Array.isArray(res.ideas) ? res.ideas.slice(0, 10) : [];
    acc.nicknameIdeas = ideas;
    acc.nicknameSuggestions = ideas.map((x) => x.name).filter(Boolean);
    acc.updatedAt = new Date().toISOString();
    this.appendLog(`✅ AI 已生成 ${ideas.length} 个高记忆度抖音昵称备选`);
    this.broadcastState();
    return acc;
  }

  getDiagnosisAccount(accountId) {
    const acc = this.getAccount(accountId) || this.accounts[0] || null;
    if (acc) return acc;
    return {
      id: '',
      nickname: '商业财经号',
      niche: '商业人物励志 / 财经故事动效',
      targetAudience: '22-45岁创业者、职场人、商业认知提升人群',
      virtual: true,
    };
  }

  async aiDiagnoseVideo(accountId, { jobId = '', title = '', caption = '', topic = '', previous = null, round = 0 } = {}) {
    const acc = this.getDiagnosisAccount(accountId);
    const ctx = this.getJobContextText(jobId);
    const story = ctx.story;
    const fps = Number(story?.fps) || 60;
    const audit = buildContentAudit(story, { projectDir: ctx.job?.projectDir || '' });
    const finalTitle = title || ctx.title || '未命名商业短视频';

    const subtitleBlock = story?.subtitles?.length
      ? story.subtitles
          .map((s, i) => {
            const sec = (Number(s.start) / fps).toFixed(1);
            const mark = Number(s.start) < 3 * fps + 1 ? '〔前3秒〕' : '';
            return `${i + 1}. [${sec}s]${mark} ${s.text}${s.accent ? `（高亮金词：${s.accent}）` : ''}`;
          })
          .join('\n')
      : '（该工程尚未生成字幕，请按主题与文案评估）';

    const sceneBlock = story?.scenes?.length
      ? story.scenes
          .map((s, i) => {
            const sec = (Number(s.start) / fps).toFixed(1);
            return `${i + 1}. [${sec}s] ${s.chapterTitle || ''}｜画面大字：${s.headline || ''}｜副标题：${s.subline || ''}`;
          })
          .join('\n')
      : '（未解析到分幕大字数据）';

    const prevBlock = previous
      ? `
【上一轮诊断（第 ${Number(previous.round) || Math.max(0, round - 1)} 轮，综合 ${previous.overallScore} 分）】
- 五维得分：钩子 ${previous.hookScore} / 动画 ${previous.visualScore ?? '-'} / 卡点 ${previous.beatScore ?? '-'} / 情绪 ${previous.emotionScore} / 干货 ${previous.saveScore}
- 上轮扣分点：${(previous.warnings || []).join('；') || '无'}
- 复核纪律：逐条核对这些问题在本轮是否真的被改掉；只换说法、只调颜色、只改一处不算修复，继续按红线扣分，不要因为「改过一轮」就无条件涨分。`
      : '';

    const visualSummary = audit.isUniversal
      ? `- 多动画引擎数据：共 ${audit.sceneCount} 幕，使用了 ${audit.uniquePropCount} 种不同动画道具（${audit.propList.join(', ')}）；相邻道具重复 ${audit.adjacentPropRepeats} 处；相邻转场重复 ${audit.adjacentTransitionRepeats} 处；情绪光影色板 ${audit.uniqueMoodCount} 种；超长拥挤标题 ${audit.overlongHeadlineCount} 幕
- 分镜动画编排时间线：${audit.propTimelineSummary}`
      : `- 画面分镜数据：共 ${audit.sceneCount} 幕，情绪光影变化 ${audit.uniqueMoodCount} 种，超长拥挤标题 ${audit.overlongHeadlineCount} 幕${audit.customComponentCount ? `，导出视觉动效组件数 ${audit.customComponentCount} 个` : ''}`;

    const missingDropsText =
      Array.isArray(audit.missingMajorDrops) && audit.missingMajorDrops.length > 0
        ? `（未对齐的高潮帧：${audit.missingMajorDrops.map((d) => `${d.name}@${d.frame}`).join('、')}）`
        : '';
    const beatSummary = audit.beatSyncAvailable
      ? `- 精准卡点与节奏：切镜鼓点命中率 ${audit.beatHitRate}%（${audit.beatHitCount}/${audit.totalCuts} 幕对齐 KICK_FRAMES ±3 帧）；音乐三大高潮点对齐 ${audit.majorDropsHit}/${audit.majorDropsTotal}${missingDropsText}；单幕平均 ${audit.avgSceneSec}s，最长单幕 ${audit.maxSceneSec}s${typeof audit.subKickSceneRatio === 'number' ? `；幕内次级鼓点动效覆盖 ${audit.subKickSceneRatio}%` : ''}`
      : `- 剪辑节奏：单幕平均 ${audit.avgSceneSec || '-'}s，最长单幕 ${audit.maxSceneSec || '-'}s（未检测到 audioEnvelope 鼓点文件）`;

    const prompt = `你是一名兼具「百万粉商业财经操盘手」与「高级纪录片视听导演/动态设计总监」水准的审片专家，负责上线前「爆款与审美终审」。请做一次客观、精准、可复核的诊断打分，只指出真正影响观众留存、视听质感与商业共鸣的高杠杆问题。
- 账号：${acc.nickname}（赛道：${acc.niche}；受众：${acc.targetAudience}）
- 当前拟发布标题：${finalTitle}
- 时长：${audit.durationSec} 秒；画幅：${ctx.job?.aspectRatio || '9:16'}；字幕条数：${audit.cueCount}
${caption ? `- 拟发正文：${String(caption).slice(0, 300)}` : ''}

【完整字幕（按播放顺序，第 1 条就是 0-3 秒开场）】
${subtitleBlock}

【每一幕画面大字（SCENES，观众看到的巨幅标题）】
${sceneBlock}

【系统客观预扫描（这些是本地读取成片代码与鼓点测出的真实数据，你必须承认并按红线打分）】
- 0-3 秒字幕：${audit.hookText || '无'}（${audit.hookLen} 字）
- 0-3 秒画面大字：${audit.firstSceneHeadline || '无'}
- 数字冲击：${audit.hookHasNumber ? '有' : '无'}；危机/反差词：${audit.hookHasContrast ? '有' : '无'}
${visualSummary}
${beatSummary}
- 中段反转/冲突节点：${audit.hasReversal ? '有' : '无'}；干货心法/洞察拆解：${audit.hasSaveCta ? '有' : '无'}
- 结尾质感审计：${audit.hasCheapFollowCta ? `⚠️ 检测到廉价「${audit.cheapFollowMatches.join(' / ')}」营销话术（必须整改删掉！）` : '干净克制，无廉价推销话术'}
- 系统红线（违反则该项会被强制截断）：${audit.capReasons.length ? audit.capReasons.join('；') : '当前无硬伤红线；若各维度确实达到视听精致、卡点精准、结构紧绷、结尾高级，请如实给出 92-97 高分'}
${prevBlock}

【审美与评分纪律】
1. 五个维度独立打分 0-100（hookScore 黄金3秒钩子、visualScore 多动画与视觉审美、beatScore 精准卡点与节奏、emotionScore 情绪张力与余韵、saveScore 干货深度与共鸣），90+ 必须是「视听审美高级 + 内容能上热门」的水准。
2. 动画与审美评判（visualScore）：动效形态是否多样且贴合商业叙事（数据用K线/柱状图、冲突用对比对撞、金句留白、氛围随剧情冷暖转场），排版是否克制不拥挤，有无机械重复。
3. 卡点与节奏评判（beatScore）：切镜是否紧贴鼓点与高潮 Drop、单幕节奏是否利落（3-6秒最佳，忌 >9 秒拖沓）、信息推进是否像呼吸一样起伏紧凑。严禁建议把 BGM 中途静音/抽空音量（如 Audio Ducking、0.5秒静音留白），以免成片出现音频断层消失。
4. **结尾反廉价铁律**：**绝对不要在视频结尾或字幕里出现「关注我」「点个关注」「评论区扣XX」「领取高清思维导图/资料」等廉价推销话术！** 真正高级的商业短片结尾应当用一句冷峻、克制、发人深省的金句自然定格余韵。如果原片结尾出现任何关注/领取/扣字话术，必须在 warnings 中严厉点名指正并给出干净的电影金句替代方案！
5. 文本类维度（hookScore、emotionScore、saveScore）给到 90+ 时，evidence 里请直接把对应成片字幕/大字原话放进「...」中（避免只写解释不放原句）；visualScore 与 beatScore 可引用上面审计中的动画组件/卡点数据。
6. warnings 只列真正拉低分数的高杠杆问题（1-3 条即可；已达 92+ 的成熟部分不要鸡蛋里挑骨头，更不要无故要求新增多个庞大 TSX 组件文件拖慢改片；优先给出精准的文案、节奏帧、单幕微调方案）。

请只输出一个合法 JSON 对象（不要解释、不要 markdown、不要代码块围栏）：
{
  "hookScore": 0,
  "visualScore": 0,
  "beatScore": 0,
  "emotionScore": 0,
  "saveScore": 0,
  "evidence": {
    "hookScore": "用「...」逐字引用前3秒字幕或首幕大字原文",
    "visualScore": "引用实际动画组件数量/道具序列/光影情绪/排版密度依据",
    "beatScore": "引用实际鼓点命中率/高潮对齐/单幕时长依据",
    "emotionScore": "用「...」逐字引用一句反转/情绪冲突或结尾金句原文",
    "saveScore": "用「...」逐字引用一句可复用方法论/核心洞察原文"
  },
  "warnings": ["高杠杆扣分点+具体改法1", "高杠杆扣分点+具体改法2"],
  "visualAdvice": "1-2句具体可落地的动画微调、情绪光影或留白排版建议（已很优质可简写）",
  "beatAdvice": "1-2句具体的卡点对齐、高潮节奏建议（已很优质可简写）",
  "reviewNotes": [{"issue": "上一轮某扣分点", "fixed": false, "evidence": "本轮对应字幕/画面/鼓点依据"}],
  "titleVariants": ["悬念反差型标题(<=28字)", "深度洞察型标题(<=28字)", "情绪共鸣型标题(<=28字)"],
  "hookVariants": ["黄金3秒钩子1(<=26字，必须含数字+反差/危机)", "黄金3秒钩子2(<=26字)", "黄金3秒钩子3(<=26字)"],
  "hookPlan": {"text": "你选出的最强钩子(<=26字，必含数字与反差)", "accent": "其中要金色高亮的2-10字词"},
  "commentBait": "中段可引发深度共鸣或立场碰撞的思考提问(<=26字，自然不生硬)",
  "saveCta": "80%-90%处的认知方法论/3条心法总结句(<=26字，重在启发而非硬求点赞)",
  "endingQuote": "结尾定格的干净电影余韵金句(10-22字，严禁出现关注/领取/评论区扣字)",
  "pinnedComments": ["高共鸣金句延续评论", "观点碰撞讨论题评论", "幕后商业细节补充评论"]
}`;

    const rawDiag = await this.runCachedAgyJson(acc.id || '', 'AI爆款诊断与审美卡点实验室', prompt, {
      taskKey: 'diagnose',
      cacheNs: 'diagnose',
      cacheKey: {
        rubricVersion: 'v2.1-surgical-aesthetic',
        jobId,
        finalTitle,
        subHash: subtitleBlock,
        sceneHash: sceneBlock,
        propSummary: audit.propTimelineSummary,
        customComponentCount: audit.customComponentCount,
        beatHitRate: audit.beatHitRate,
        majorDropsHit: audit.majorDropsHit,
        uniquePropCount: audit.uniquePropCount,
        hasCheapFollowCta: audit.hasCheapFollowCta,
        prevScore: previous?.overallScore || 0,
      },
    });
    if (!rawDiag || typeof rawDiag !== 'object') throw new Error('AI 诊断返回格式异常，请重试');
    const capped = applyAuditCaps(rawDiag, audit);
    capped.overall = applyEvidenceCaps(rawDiag, story, capped.dims, capped.capNotes);
    const hookPlan = normalizeHookPlan(rawDiag);
    const hookVariants = (Array.isArray(rawDiag.hookVariants) ? rawDiag.hookVariants : [])
      .map((h) => String(h || '').trim())
      .filter(Boolean)
      .slice(0, 3);
    const warnings = Array.isArray(rawDiag.warnings) ? rawDiag.warnings.map((w) => String(w || '').trim()).filter(Boolean) : [];
    if (audit.hasCheapFollowCta && !warnings.some((w) => /关注|领取|推销|话术/.test(w))) {
      warnings.unshift(`结尾检测到「${audit.cheapFollowMatches.join(' / ')}」硬广话术，需彻底删除并改为干净电影金句收尾`);
    }

    const result = {
      ...rawDiag,
      rubricVersion: 'v2.1-surgical-aesthetic',
      warnings,
      hookScore: capped.dims.hookScore,
      visualScore: capped.dims.visualScore,
      beatScore: capped.dims.beatScore,
      emotionScore: capped.dims.emotionScore,
      saveScore: capped.dims.saveScore,
      rawOverallScore: Number(rawDiag.overallScore) || 0,
      overallScore: capped.overall,
      scoreCaps: capped.capNotes,
      audit,
      hookPlan,
      hookVariants: hookVariants.length > 0 ? hookVariants : hookPlan.text ? [hookPlan.text] : [],
      endingQuote: String(rawDiag.endingQuote || '').trim().replace(CHEAP_END_CTA_RE, '').trim(),
      visualAdvice: String(rawDiag.visualAdvice || '').trim(),
      beatAdvice: String(rawDiag.beatAdvice || '').trim(),
      round,
      jobId,
      title: finalTitle,
      analyzedAt: new Date().toISOString(),
    };

    if (jobId) {
      const job = jobManager.getJob(jobId);
      if (job) jobManager.updateJobState(job, { lastDiagnosis: result });
    }
    if (!acc.virtual) {
      acc.lastDiagnosis = result;
      acc.updatedAt = new Date().toISOString();
    }
    this.appendLog(
      `✅ AI 爆款诊断完成：综合 ${result.overallScore}/100（钩子 ${result.hookScore} / 动画 ${result.visualScore} / 卡点 ${result.beatScore} / 情绪 ${result.emotionScore} / 干货 ${result.saveScore}）`
    );
    this.broadcastState();
    return result;
  }

  // ── 诊断 → 定向改片 → 重渲预览 → 复诊 的自动优化闭环 ──

  buildReviseFeedbackFromDiagnosis(diag, round = 1, { escalating = false, aspectRatio = '' } = {}) {
    const ratio = aspectRatio || (diag?.jobId ? jobManager.getJob(diag.jobId)?.aspectRatio : '') || '9:16';
    const aspectDesc = ratio === '16:9' ? '16:9 横屏 (1920x1080)' : '9:16 竖屏 (1080x1920)';
    const dimEntries = [
      { key: 'hookScore', name: '黄金3秒钩子', value: Number(diag.hookScore) || 0 },
      { key: 'visualScore', name: '多动画与视觉审美', value: Number(diag.visualScore) || 0 },
      { key: 'beatScore', name: '精准卡点与节奏', value: Number(diag.beatScore) || 0 },
      { key: 'emotionScore', name: '情绪张力与余韵', value: Number(diag.emotionScore) || 0 },
      { key: 'saveScore', name: '干货深度与共鸣', value: Number(diag.saveScore) || 0 },
    ];
    const lockedDims = dimEntries.filter((d) => d.value >= 92);
    const targetDims = dimEntries.filter((d) => d.value < 95).sort((a, b) => a.value - b.value);
    const weakest = (targetDims.length ? targetDims : dimEntries.slice().sort((a, b) => a.value - b.value))
      .slice(0, 2)
      .map((d) => `${d.name}(${d.value}分)`)
      .join('、');
    const warnings = (Array.isArray(diag.warnings) ? diag.warnings : []).map((w, i) => `${i + 1}. ${w}`);
    const audit = diag.audit || {};
    const plan = normalizeHookPlan(diag);
    const hook = plan.text || String(audit.hookText || '').trim();
    const accent = plan.accent;
    const hookLocked = (Number(diag.hookScore) || 0) >= 90;
    const commentBait =
      String(diag.commentBait || '').trim() ||
      '如果是你，站在悬崖边时会选择求稳保命，还是押上全部筹码赌一次？';
    const saveCta =
      String(diag.saveCta || '').trim() || '真正能穿越周期的底层心法，其实就藏在这三步判断里';
    const rawEndQuote = String(diag.endingQuote || '').trim();
    const endingQuote =
      rawEndQuote && !CHEAP_END_CTA_RE.test(rawEndQuote)
        ? rawEndQuote
        : '所有奇迹的背面，不过是绝境里多熬了一天';

    const reviewBlock = (Array.isArray(diag.reviewNotes) ? diag.reviewNotes : [])
      .filter((r) => !r.fixed)
      .map((r) => `- 「${r.issue || ''}」（上轮未修复，本轮集中解决）`)
      .join('\n');

    const lines = [];
    lines.push(`【第 ${round} 轮 · 精准外科手术式改片单（目标直接冲 95+）】`);
    lines.push(
      `当前综合 ${Number(diag.overallScore) || 0} 分（钩子 ${Number(diag.hookScore) || 0} / 动画 ${Number(
        diag.visualScore
      ) || 0} / 卡点 ${Number(diag.beatScore) || 0} / 情绪 ${Number(diag.emotionScore) || 0} / 干货 ${
        Number(diag.saveScore) || 0
      }）。🎯 本轮重点拉分短板：${weakest}。`
    );
    if (lockedDims.length > 0) {
      lines.push(
        `🔒 已高分达标维度（≥92分）：${lockedDims.map((d) => `${d.name}(${d.value})`).join('、')} —— 严禁乱改或推翻这些已过关的优质镜头与台词！`
      );
    }
    lines.push('');
    lines.push('【一、必须精准落地的扣分点】');
    warnings.forEach((w) => lines.push(w));
    if (warnings.length === 0) {
      lines.push('1. 精准修复短板分镜与节奏；2. 保持结尾干净高级电影金句。');
    }

    const needVisualUpgrade =
      (Number(diag.visualScore) || 0) < 92 ||
      audit.adjacentPropRepeats > 0 ||
      audit.overlongHeadlineCount > 0;
    const needBeatUpgrade =
      (Number(diag.beatScore) || 0) < 92 ||
      (typeof audit.beatHitRate === 'number' && audit.beatHitRate < 85) ||
      (Array.isArray(audit.missingMajorDrops) && audit.missingMajorDrops.length > 0) ||
      (audit.maxSceneSec && audit.maxSceneSec > 8.5);

    if (needVisualUpgrade || needBeatUpgrade || diag.visualAdvice || diag.beatAdvice) {
      lines.push('');
      lines.push('【二、多动画与卡点手术刀清单】');
      if (needVisualUpgrade) {
        lines.push(
          '- 多动画与视觉审美：消除相邻重复动画道具，确保情绪色板（mood）丰富且主标题 <= 18 字保持留白。'
        );
      }
      if (diag.visualAdvice) lines.push(`- 动画建议：${diag.visualAdvice}`);
      if (needBeatUpgrade) {
        const dropHint =
          Array.isArray(audit.missingMajorDrops) && audit.missingMajorDrops.length > 0
            ? `；务必把切镜精准贴到未对齐的高潮帧：${audit.missingMajorDrops.map((d) => `${d.name}@${d.frame}`).join('、')}`
            : '';
        lines.push(`- 精准卡点与节奏：切镜紧贴 KICK_FRAMES（±3帧）与三大 Drop${dropHint}，拆短 >8s 长镜头。`);
      }
      if (diag.beatAdvice) lines.push(`- 卡点建议：${diag.beatAdvice}`);
    }

    if (reviewBlock) {
      lines.push('');
      lines.push('【三、尚未解决的遗留问题】');
      lines.push(reviewBlock);
    }

    lines.push('');
    lines.push('【四、结构保护与红线禁令】');
    if (hookLocked) {
      lines.push(`1) 0-3 秒钩子已达 ${Number(diag.hookScore)} 分高分，保持第 1 条字幕与首幕大字不动，切勿重写破功！`);
    } else {
      lines.push(
        `1) 0-3 秒首条字幕：「${hook}」——保持这句与第 1 幕大字，金色高亮「${accent || '关键数字'}」，含数字+反差且紧卡首鼓点。`
      );
    }
    if ((Number(diag.emotionScore) || 0) < 92) {
      lines.push(`2) 中段反转/思考张力：保持或锐化「${commentBait}」及真实危机反转节点，去掉网感口语套话。`);
    }
    if ((Number(diag.saveScore) || 0) < 92) {
      lines.push(`3) 干货心法颗粒度：确保「${saveCta}」后 3 条实战心法具体可复用（每条 <=18 字）。`);
    }
    lines.push(
      `4) **高级电影感收尾（绝对红线）**：结尾参考「${endingQuote}」，**严禁出现**「关注我」「点个关注」「评论区扣」「领取高清思维导图」「私信领资料」等推销话术。`
    );

    if (escalating && (!lockedDims.length || lockedDims.length < 4)) {
      lines.push('');
      lines.push('【五、冲 95+ 最后一击】只微调上面未达标短板，保护已高分段落不要画蛇添足。');
    }
    lines.push('');
    lines.push('【六、高效修改与验证纪律】');
    lines.push(
      `保持 ${aspectDesc} 版式；只读取并编辑本轮扣分点涉及的最小代码范围（优先 src/data/storyData.ts 及必要组件，不要通读无关文件、不要新增多余组件文件）。改完仅运行：npx tsc --noEmit（0错误）→ 抽取 1 张最核心改动帧 out/stills/check_rev.png 自检 → node scripts/render-preview.mjs（禁止自行 git commit，禁止导出 1080p）。`
    );
    return lines.join('\n');
  }

  async waitForJobIdle(jobId, { timeoutMs = 90 * 60 * 1000 } = {}) {
    const start = Date.now();
    let idleChecks = 0;
    while (Date.now() - start < timeoutMs) {
      if (this.optimizeRun?.cancelled) return 'cancelled';
      const job = jobManager.getJob(jobId);
      if (!job) return 'missing';
      const busy = job.status === 'running' || jobManager.activeJobId === jobId;
      if (busy) {
        idleChecks = 0;
      } else {
        // 连续多次空闲才算真正结束（防止失败后自动修复 Bug 再次启动的空档期误判）
        idleChecks += 1;
        if (idleChecks >= 3) return job.status;
      }
      await sleepMs(2500);
    }
    return 'timeout';
  }

  async waitForJobManagerUnlocked(timeoutMs = 60 * 60 * 1000) {
    const start = Date.now();
    while (jobManager.activeJobId && Date.now() - start < timeoutMs) {
      if (this.optimizeRun?.cancelled) return false;
      await sleepMs(3000);
    }
    return !jobManager.activeJobId;
  }

  pushOptimizeState(patch = {}) {
    const run = this.optimizeRun;
    if (!run) return;
    Object.assign(run, patch, { updatedAt: new Date().toISOString() });
    const job = jobManager.getJob(run.jobId);
    if (job) {
      const { cancelled, ...publicRun } = run;
      jobManager.updateJobState(job, { optimizeRun: publicRun });
    }
    this.emit('state', this.getSnapshot());
  }

  optimizeLog(text) {
    const run = this.optimizeRun;
    const job = run ? jobManager.getJob(run.jobId) : null;
    if (job) jobManager.appendLog(job, text);
    this.appendLog(text);
  }

  /**
   * 把诊断给出的黄金 3 秒钩子确定性写入第 1 条字幕 + 第一幕画面大字
   * （可选同时重渲预览），保证「3秒钩子」不是一句建议，而是真的进了成片。
   */
  async applyDiagnosisHook(jobId, diag, { rerender = false } = {}) {
    const job = jobManager.getJob(jobId);
    if (!job) throw new Error('任务不存在');
    const plan = normalizeHookPlan(diag);
    if (!plan.text) return { applied: false, reason: '诊断未给出可用钩子' };
    const hookText = plan.text.length > 30 ? plan.text.slice(0, 30) : plan.text;
    const accent = resolveAccent(hookText, plan.accent);
    const headline = pickHeadlineFromHook(hookText);
    const data = jobManager.getJobSubtitles(jobId);
    const cues = (data.subtitles || []).map((c) => ({
      start: Number(c.start) || 0,
      end: Number(c.end) || 0,
      text: String(c.text || ''),
      accent: String(c.accent || ''),
    }));
    if (cues.length === 0) return { applied: false, reason: '工程还没有可编辑字幕' };
    const before = cues[0].text;
    const subtitleChanged = !(plainText(before) === plainText(hookText) && String(cues[0].accent || '') === accent);
    const headlineChanged = patchFirstSceneHeadline(job.projectDir, headline);
    if (isUniversalProject(job.projectDir)) {
      patchUniversalFirstSceneHeadline(job.projectDir, headline);
    }
    if (!subtitleChanged && !headlineChanged && !rerender) {
      return { applied: false, before, text: hookText, accent, headline };
    }
    cues[0] = { ...cues[0], text: hookText, accent };
    const savePayload = { subtitles: cues, rerenderPreview: Boolean(rerender) };
    if (data.copyText) savePayload.copyText = data.copyText;
    await jobManager.saveJobSubtitles(jobId, savePayload);
    if (isUniversalProject(job.projectDir)) {
      syncSubtitlesBackToSpec(job.projectDir, cues);
    }
    if (rerender) {
      this.optimizeLog(`⚡ 已把黄金3秒钩子强制写回第 1 条字幕 + 首幕大字并开始重渲预览：「${hookText}」`);
    }
    return { applied: subtitleChanged || headlineChanged, before, text: hookText, accent, headline, headlineChanged };
  }

  async ensureHookPreserved(jobId, diag) {
    const plan = normalizeHookPlan(diag);
    if (!plan.text) return false;
    const hookText = plan.text.length > 30 ? plan.text.slice(0, 30) : plan.text;
    const expectedHeadline = plainText(pickHeadlineFromHook(hookText));
    let story = null;
    try {
      story = jobManager.getJobStory(jobId);
    } catch {
      return false;
    }
    const currentSubtitle = plainText(story.subtitles?.[0]?.text || '');
    const needle = plainText(hookText);
    const subtitleOk = Boolean(
      currentSubtitle &&
        needle &&
        (currentSubtitle === needle || currentSubtitle.includes(needle.slice(0, Math.min(needle.length, 14))))
    );
    const currentHeadline = plainText(story.scenes?.[0]?.headline || '');
    const headlineOk = !expectedHeadline || currentHeadline.includes(expectedHeadline.slice(0, Math.min(expectedHeadline.length, 6)));
    if (subtitleOk && headlineOk) return true;
    this.optimizeLog(
      `⚠️ 检测到 AI 改稿把黄金3秒钩子改掉了（${!subtitleOk ? '第 1 条字幕' : '第一幕画面大字'}），正在强制写回并重渲预览...`
    );
    const info = await this.applyDiagnosisHook(jobId, diag, { rerender: true });
    if (!info.applied) return false;
    const status = await this.waitForJobIdle(jobId);
    if (!['preview_ready', 'completed'].includes(status)) {
      throw new Error(`钩子回写后预览渲染未完成（${status}）`);
    }
    return true;
  }

  startAutoOptimize({ jobId, accountId = '', targetScore = 95, maxRounds = 5, seedDiagnosis = null } = {}) {
    const job = jobManager.getJob(jobId);
    if (!job) throw new Error('任务不存在');
    if (job.readonlyDemo) throw new Error('示范样片为只读项目，请新建一个视频任务再使用自动优化');
    if (this.optimizeRun && this.optimizeRun.status === 'running') {
      throw new Error(`已有自动优化正在进行（${this.optimizeRun.jobTitle}），请先停止`);
    }
    if (!jobManager.findPreviewVideo(job.projectDir) && !jobManager.findFinalVideo(job.projectDir)) {
      throw new Error('该视频还没有生成预览，请先完成第 2 步出预览后再自动优化');
    }
    if (!fs.existsSync(path.join(job.projectDir, 'src', 'data', 'storyData.ts'))) {
      throw new Error('该工程还没有字幕/分镜数据，无法做爆款诊断与自动改片');
    }
    jobManager.ensureUnlocked();
    this.ensureIdle();
    job.cancelled = false;

    const target = Math.max(85, Math.min(99, Number(targetScore) || 95));
    const rounds = Math.max(1, Math.min(10, Number(maxRounds) || 5));
    const seedAgeMs = seedDiagnosis?.analyzedAt ? Date.now() - new Date(seedDiagnosis.analyzedAt).getTime() : Infinity;
    const lastChangeAt = Math.max(
      job.lastRevisionAt ? new Date(job.lastRevisionAt).getTime() : 0,
      jobManager.getLatestMtimeMs(path.join(job.projectDir, 'src'))
    );
    const seedFresh = seedAgeMs < 15 * 60 * 1000 && (!seedDiagnosis?.analyzedAt || lastChangeAt <= new Date(seedDiagnosis.analyzedAt).getTime() + 2000);
    const seedIsV2 =
      seedDiagnosis?.rubricVersion === 'v2.1-surgical-aesthetic' &&
      typeof seedDiagnosis?.visualScore === 'number' &&
      typeof seedDiagnosis?.beatScore === 'number';
    const seed =
      seedDiagnosis &&
      seedIsV2 &&
      Number(seedDiagnosis.overallScore) > 0 &&
      seedFresh &&
      (!seedDiagnosis.jobId || seedDiagnosis.jobId === jobId)
        ? seedDiagnosis
        : null;

    this.optimizeRun = {
      jobId,
      jobTitle: job.title,
      accountId: this.getDiagnosisAccount(accountId).id || '',
      targetScore: target,
      maxRounds: rounds,
      round: 0,
      phase: 'diagnosing',
      status: 'running',
      history: [],
      bestScore: 0,
      bestRound: -1,
      lastDiagnosis: seed,
      seedDiagnosis: seed,
      message: seed ? '🧪 正在使用刚生成的诊断报告作为基线...' : '🧪 正在进行第 1 次爆款诊断...',
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      cancelled: false,
    };
    this.pushOptimizeState();
    this.runOptimizeLoop().catch((err) => {
      if (this.optimizeRun?.cancelled) return;
      this.optimizeLog(`❌ 自动优化中断：${err.message}`);
      this.pushOptimizeState({ status: 'failed', phase: 'done', message: `❌ 自动优化中断：${err.message}` });
    });
    return this.optimizeRun;
  }

  async runWithQuotaRetry(label, fn, { maxAttempts = 3 } = {}) {
    let lastError = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      if (this.optimizeRun?.cancelled) throw new Error('自动优化已停止');
      try {
        return await fn(attempt);
      } catch (err) {
        lastError = err;
        if (attempt >= maxAttempts) break;
        const isQuota = QUOTA_RE.test(String(err.message || ''));
        const waitMs = isQuota ? parseQuotaWaitMs(err.message) : 15000;
        this.optimizeLog(`⚠️ ${label}失败（第 ${attempt}/${maxAttempts} 次）：${String(err.message || '').slice(0, 180)}`);
        this.pushOptimizeState({
          message: isQuota
            ? `⏳ AI 额度已用尽，等待约 ${Math.max(1, Math.round(waitMs / 60000))} 分钟后自动续跑（${label}）...`
            : `⏳ ${label}失败，${Math.round(waitMs / 1000)} 秒后自动重试...`,
        });
        await sleepInterruptible(waitMs, () => Boolean(this.optimizeRun?.cancelled));
      }
    }
    throw lastError;
  }

  async runOptimizeLoop() {
    const run = this.optimizeRun;
    const jobId = run.jobId;
    const job = jobManager.getJob(jobId);
    if (!job) throw new Error('任务不存在');
    this.optimizeLog(
      `🔁 启动「AI 爆款诊断 → 定向改片 → 重渲预览 → 复诊」自动优化闭环：目标 ${run.targetScore} 分，最多改 ${run.maxRounds} 轮`
    );

    let previous = null;
    let diag = run.seedDiagnosis && Number(run.seedDiagnosis.overallScore) > 0 ? run.seedDiagnosis : null;
    run.seedDiagnosis = null;
    let round = 0;
    let lastScore = 0;
    let stagnant = 0;
    let best = { score: -1, round: -1, commit: '' };
    let finalScore = -1;
    let stopReason = '';

    if (diag) {
      this.optimizeLog(`🧪 已采用刚生成的诊断报告作为第 0 轮基线：${diag.overallScore} 分`);
    }

    while (round <= run.maxRounds) {
      if (run.cancelled) break;

      // 1) 诊断当前版本
      if (!diag) {
        this.pushOptimizeState({
          round,
          phase: 'diagnosing',
          message: round === 0 ? '🧪 正在诊断初始版本...' : `🧪 第 ${round} 轮改片完成，正在复诊打分...`,
        });
        const title = jobManager.getJob(jobId)?.title || '';
        diag = await this.runWithQuotaRetry(
          `第 ${round} 轮诊断`,
          () => this.aiDiagnoseVideo(run.accountId, { jobId, title, previous, round }),
          { maxAttempts: 3 }
        );
        if (run.cancelled) break;
      }

      const score = Number(diag.overallScore) || 0;
      const commit = jobManager.getHeadCommit(job.projectDir);
      const record = {
        round,
        overallScore: score,
        hookScore: Number(diag.hookScore) || 0,
        visualScore: Number(diag.visualScore) || 0,
        beatScore: Number(diag.beatScore) || 0,
        emotionScore: Number(diag.emotionScore) || 0,
        saveScore: Number(diag.saveScore) || 0,
        warnings: Array.isArray(diag.warnings) ? diag.warnings : [],
        hook: diag.hookPlan?.text || (Array.isArray(diag.hookVariants) ? diag.hookVariants[0] : '') || '',
        scoreCaps: Array.isArray(diag.scoreCaps) ? diag.scoreCaps : [],
        reviewNotes: Array.isArray(diag.reviewNotes) ? diag.reviewNotes : [],
        commit,
        at: new Date().toISOString(),
      };
      run.history.push(record);
      finalScore = score;
      if (round > 0 && score < best.score) {
        this.optimizeLog(`⚠️ 本轮得分较最高分回落（${score} < ${best.score}），下轮将锁定高分维度并聚焦短板`);
      }
      if (score > best.score) best = { score, round, commit };
      run.bestScore = Math.max(Number(run.bestScore) || 0, score);
      run.bestRound = best.round;
      run.lastDiagnosis = diag;
      run.audit = diag.audit || null;

      this.optimizeLog(
        `📊 第 ${round} 轮诊断：综合 ${score} 分（钩子 ${record.hookScore} / 动画 ${record.visualScore} / 卡点 ${record.beatScore} / 情绪 ${record.emotionScore} / 干货 ${record.saveScore}）`
      );
      this.pushOptimizeState({
        round,
        history: run.history,
        bestScore: run.bestScore,
        bestRound: best.round,
        lastDiagnosis: diag,
        audit: diag.audit || null,
        message: `📊 第 ${round} 轮：${score} 分${score >= run.targetScore ? '，已达标 🎉' : `（目标 ${run.targetScore}）`}`,
      });

      if (score >= run.targetScore) {
        stopReason = 'success';
        break;
      }
      if (round >= run.maxRounds) {
        stopReason = 'max_rounds';
        break;
      }

      if (round > 0) {
        if (score <= lastScore + 1) stagnant += 1;
        else stagnant = 0;
      }
      lastScore = score;
      if (stagnant >= 2) {
        stopReason = 'plateau';
        break;
      }

      // 2) 等引擎空闲后，按诊断定向改片
      const unlocked = await this.waitForJobManagerUnlocked();
      if (!unlocked || run.cancelled) break;

      const escalating = score >= 88;
      const hookLocked = (Number(diag.hookScore) || 0) >= 90;
      if (!hookLocked) {
        try {
          const hookInfo = await this.applyDiagnosisHook(jobId, diag, { rerender: false });
          if (hookInfo.applied) {
            this.optimizeLog(`⚡ 第 ${round + 1} 轮：黄金3秒钩子已固定写入第 1 条字幕：「${hookInfo.text}」`);
          }
        } catch (err) {
          this.optimizeLog(`⚠️ 写入 3 秒钩子字幕失败（继续交给 AI 改稿）：${err.message}`);
        }
      }

      const feedback = this.buildReviseFeedbackFromDiagnosis(diag, round + 1, {
        escalating,
        aspectRatio: job.aspectRatio,
      });
      this.pushOptimizeState({
        round,
        phase: 'revising',
        message: `✏️ 第 ${round + 1} 轮：AI 正按诊断扣分点改字幕/画面并重渲 15fps 预览${escalating ? '（冲 95+ 结构升级）' : ''}...`,
      });
      const endStatus = await this.runWithQuotaRetry(
        `第 ${round + 1} 轮改片`,
        async (attempt) => {
          if (attempt > 1) {
            try {
              execFileSync(GIT_EXE, ['reset', '--hard', 'HEAD'], {
                cwd: job.projectDir,
                env: buildSpawnEnv(),
                windowsHide: true,
                timeout: 15000,
              });
              this.optimizeLog('⚠️ 已丢弃上一轮未完成的半成品改动，重新开始改片');
            } catch {
              // ignore
            }
          }
          await jobManager.reviseJob(jobId, feedback, { source: 'diagnosis' });
          const status = await this.waitForJobIdle(jobId);
          if (run.cancelled || status === 'cancelled') throw new Error('自动优化已停止');
          if (!['preview_ready', 'completed'].includes(status)) {
            const errJob = jobManager.getJob(jobId);
            throw new Error(
              `第 ${round + 1} 轮改片未成功（任务状态：${status}）：${(errJob && errJob.error) || '请查看运行日志'}`
            );
          }
          return status;
        },
        { maxAttempts: 3 }
      );
      if (run.cancelled || endStatus === 'cancelled') break;

      if (!hookLocked) {
        try {
          const kept = await this.ensureHookPreserved(jobId, diag);
          if (!kept) this.optimizeLog('⚠️ 未能确认钩子已保留，但仍继续复诊打分');
        } catch (err) {
          this.optimizeLog(`⚠️ 复核钩子时出错：${err.message}`);
        }
      }

      previous = diag;
      diag = null;
      round += 1;
      this.pushOptimizeState({ round, phase: 'diagnosing', message: `🧪 第 ${round} 轮改片完成，准备复诊打分...` });
    }

    if (run.cancelled) {
      this.optimizeLog('⏹ 已手动停止自动优化');
      this.pushOptimizeState({ status: 'cancelled', phase: 'done', message: '⏹ 已手动停止自动优化' });
      return;
    }

    if (!stopReason) stopReason = 'max_rounds';

    // 3) 若最后一轮不是最高分，自动回退到最高分版本，保证交付的是最好的一版
    let restored = false;
    if (best.commit && finalScore < best.score) {
      this.pushOptimizeState({
        phase: 'restoring',
        message: `⏪ 最后一轮 ${finalScore} 分低于最高分，正在回退到第 ${best.round} 轮（${best.score} 分）并重渲预览...`,
      });
      try {
        await jobManager.rollbackJob(jobId, { commitHash: best.commit, rerenderPreview: true });
        const status = await this.waitForJobIdle(jobId);
        if (['preview_ready', 'completed'].includes(status)) {
          restored = true;
          finalScore = best.score;
          this.optimizeLog(`✅ 已回退并重渲最高分版本（第 ${best.round} 轮，${best.score} 分）`);
        } else {
          this.optimizeLog(`⚠️ 最高分版本回退后渲染未完成（${status}），当前预览可能仍是最后一轮版本`);
        }
      } catch (err) {
        this.optimizeLog(`⚠️ 回退最高分版本失败：${err.message}`);
      }
    }

    const status = restored ? 'best_restored' : stopReason;
    const messages = {
      success: `🎉 达标！最终 ${finalScore} 分（目标 ${run.targetScore}）`,
      plateau: `⏸ 分数已稳定在 ${finalScore} 分（目标 ${run.targetScore}），已停止继续消耗额度${
        restored ? `，并保留第 ${best.round} 轮最高分版本` : ''
      }`,
      max_rounds: `⏹ 已用完 ${run.maxRounds} 轮改片，最高 ${run.bestScore} 分${
        restored ? `，已保留第 ${best.round} 轮最高分版本` : ''
      }`,
      best_restored: `✅ 已保留最高分版本：第 ${best.round} 轮 ${finalScore} 分`,
    };
    this.optimizeLog(`🏁 自动优化结束：${messages[status] || `最终 ${finalScore} 分`}`);
    this.pushOptimizeState({ status, phase: 'done', message: messages[status] || `最终 ${finalScore} 分` });
  }

  async cancelAutoOptimize() {
    const run = this.optimizeRun;
    if (!run || run.status !== 'running') return { ok: true };
    run.cancelled = true;
    if (this.activeAction) this.cancelActiveAction();
    const job = jobManager.getJob(run.jobId);
    if (job && (job.status === 'running' || jobManager.activeJobId === run.jobId)) {
      await jobManager.cancelJob(run.jobId, { revertToHead: false }).catch(() => {});
    }
    this.optimizeLog('⏹ 已手动停止自动优化');
    this.pushOptimizeState({ status: 'cancelled', phase: 'done', message: '⏹ 已手动停止自动优化' });
    return { ok: true };
  }

  async aiGenerateMindmap(accountId, { jobId = '', title = '', topic = '', style = '', layout = 'horizontal' } = {}) {
    const acc = this.getAccount(accountId);
    if (!acc) throw new Error('未找到该抖音账号');
    const ctx = this.getJobContextText(jobId);
    const useTitle = String(title || ctx.title || '商业破局实战复盘').trim();
    const useContext = [topic || ctx.topic, ctx.scriptSummary].filter(Boolean).join('\n').slice(0, 1800);

    const prompt = `你是一名顶级商业知识视觉化主编。用户正在做「关注领思维导图」的抖音商业号，请把以下视频内容提炼成一张**让人一看就想点赞收藏、甚至关注私信领取**的高密度商业复盘思维导图！
- 账号：${acc.nickname}（${acc.niche}）
- 主题标题：${useTitle}
- 故事与核心内容：
${useContext || useTitle}

要求：
1. branches 严格生成 4 到 6 个核心商业维度（如：至暗危机、关键破局点、底层护城河、操盘心法等），每个维度 2-3 条精炼有力的要点（每条 10-22 字，带真实关键数字或动作，拒绝空话）。
2. takeaways 严格给出 3 条普通职场人/创业者今天就能抄作业的方法论。
3. 同时输出配套的「置顶引流评论 + 评论回复 + 私信发图话术」，形成完整领图涨粉闭环。

请仅输出合法 JSON：
{
  "centralTitle": "12-18字震撼主标题",
  "subtitle": "一句话商业本质总结(18-32字)",
  "tagline": "底部品牌金句(<=22字)",
  "keyword": "评论区领取关键词(2-3字，如 破局 / 导图 / 逆袭)",
  "branches": [
    {
      "icon": "🔥",
      "title": "维度名称(<=10字)",
      "summary": "一句核心论点(<=20字)",
      "points": ["具体要点1", "具体要点2", "具体要点3"]
    }
  ],
  "takeaways": [
    "普通人可抄作业心法1",
    "普通人可抄作业心法2",
    "普通人可抄作业心法3"
  ],
  "scripts": {
    "pinnedComment": "置顶引导评论关键词领高清思维导图话术",
    "replyHook": "高情商回复评论并提醒点关注领图话术",
    "dmDelivery": "私信发图时的转化话术（顺便引导看主页合集）"
  }
}`;

    const data = await this.runCachedAgyJson(accountId, 'AI提炼商业复盘思维导图', prompt, {
      cacheNs: 'mindmap',
      cacheKey: { useTitle, useContext },
    });
    const mapId = `mm-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
    const rec = {
      id: mapId,
      jobId: jobId || '',
      sourceTitle: useTitle,
      style: style || acc.bannerStyle || 'editorial_gold',
      layout: layout === 'vertical' ? 'vertical' : 'horizontal',
      centralTitle: String(data.centralTitle || useTitle).trim(),
      subtitle: String(data.subtitle || '').trim(),
      tagline: String(data.tagline || `关注 @${acc.nickname} · 看懂更多商业破局真相`).trim(),
      keyword: String(data.keyword || '导图').trim(),
      branches: Array.isArray(data.branches) ? data.branches : [],
      takeaways: Array.isArray(data.takeaways) ? data.takeaways : [],
      scripts: data.scripts || {},
      pngPath: '',
      mdPath: '',
      createdAt: new Date().toISOString(),
      updatedAt: Date.now(),
    };

    acc.mindmaps.unshift(rec);
    acc.updatedAt = new Date().toISOString();
    this.broadcastState();

    return this.renderMindmapImage(accountId, mapId);
  }

  async renderMindmapImage(accountId, mapId, opts = {}) {
    const acc = this.getAccount(accountId);
    if (!acc) throw new Error('未找到该抖音账号');
    const rec = (acc.mindmaps || []).find((m) => m.id === mapId);
    if (!rec) throw new Error('未找到该思维导图记录');

    if (opts.style) rec.style = opts.style;
    if (opts.layout) rec.layout = opts.layout === 'vertical' ? 'vertical' : 'horizontal';
    if (opts.centralTitle !== undefined) rec.centralTitle = String(opts.centralTitle).trim() || rec.centralTitle;
    if (opts.subtitle !== undefined) rec.subtitle = String(opts.subtitle).trim();
    if (opts.tagline !== undefined) rec.tagline = String(opts.tagline).trim();
    if (Array.isArray(opts.branches)) rec.branches = opts.branches;
    if (Array.isArray(opts.takeaways)) rec.takeaways = opts.takeaways;

    const cfgPath = path.join(DOUYIN_MINDMAPS_DIR, `${rec.id}_cfg.json`);
    const outPng = path.join(DOUYIN_MINDMAPS_DIR, `${rec.id}.png`);
    const outMd = path.join(DOUYIN_MINDMAPS_DIR, `${rec.id}.md`);

    fs.writeFileSync(
      cfgPath,
      JSON.stringify({
        style: rec.style || 'editorial_gold',
        layout: rec.layout || 'horizontal',
        nickname: acc.nickname,
        douyinId: acc.douyinId,
        centralTitle: rec.centralTitle,
        subtitle: rec.subtitle,
        tagline: rec.tagline,
        branches: rec.branches,
        takeaways: rec.takeaways,
      }),
      'utf8'
    );

    await this.runDriver(
      accountId,
      '渲染高清思维导图',
      ['render-mindmap', '--config', cfgPath, '--out', outPng],
      null,
      { interactive: false }
    );

    fs.writeFileSync(outMd, this.buildMindmapMarkdown(rec, acc), 'utf8');
    rec.pngPath = outPng;
    rec.mdPath = outMd;
    rec.updatedAt = Date.now();
    acc.updatedAt = new Date().toISOString();

    if (rec.jobId) {
      const job = jobManager.getJob(rec.jobId);
      if (job?.desktopDir && fs.existsSync(job.desktopDir)) {
        const base = sanitizeFilename(rec.centralTitle || job.title, '思维导图');
        try {
          fs.copyFileSync(outPng, path.join(job.desktopDir, `思维导图_${base}.png`));
          fs.copyFileSync(outMd, path.join(job.desktopDir, `思维导图_${base}.md`));
          this.appendLog(`📦 已将思维导图 PNG 与 MD 大纲同步到桌面发布包：${job.desktopDir}`);
        } catch {
          // ignore desktop copy race
        }
      }
    }

    this.broadcastState();
    return { mindmap: rec, account: acc };
  }

  deleteMindmap(accountId, mapId) {
    const acc = this.getAccount(accountId);
    if (!acc) throw new Error('未找到该抖音账号');
    acc.mindmaps = (acc.mindmaps || []).filter((m) => m.id !== mapId);
    for (const ext of ['_cfg.json', '.png', '.md']) {
      const p = path.join(DOUYIN_MINDMAPS_DIR, `${path.basename(mapId)}${ext}`);
      if (fs.existsSync(p)) {
        try {
          fs.unlinkSync(p);
        } catch {
          // ignore
        }
      }
    }
    acc.updatedAt = new Date().toISOString();
    this.broadcastState();
    return { ok: true, snapshot: this.getSnapshot() };
  }

  async aiGenerateCarousel(accountId, { jobId = '', title = '', topic = '', style = '' } = {}) {
    const acc = this.getAccount(accountId);
    if (!acc) throw new Error('未找到该抖音账号');
    const ctx = this.getJobContextText(jobId);
    const useTitle = String(title || ctx.title || '商业逆袭核心拆解').trim();
    const useContext = [topic || ctx.topic, ctx.scriptSummary].filter(Boolean).join('\n').slice(0, 1800);

    const prompt = `你是一名精通抖音图文与小红书高收藏笔记的视觉主编。请把以下商业故事拆解为「5 张 3:4 爆款图文轮播套卡」，一套图同时适配抖音图文引流 + 小红书双平台分发！
- 账号：${acc.nickname}（${acc.niche}）
- 主题：${useTitle}
- 内容摘要：
${useContext || useTitle}

cards 严格包含 5 张，顺序为：1张 cover（封面钩子）、3张 point（核心干货拆解）、1张 cta（金句收尾+领思维导图转化）。
请仅输出合法 JSON：
{
  "setTitle": "套图标题(<=18字)",
  "postCaption": "配套抖音图文/小红书爆款正文（100-180字，含痛点+干货总结+互动提问）",
  "hashtags": ["商业思维", "认知提升", "创业笔记", "人物传记", "思维导图"],
  "cards": [
    {
      "type": "cover",
      "badge": "商业破局档案",
      "headline": "封面主标题(8-14字，冲击力极强)",
      "highlightStat": "最炸裂的1组数字/反差对比(<=12字)",
      "subline": "副标题引导划动(14-24字)"
    },
    {
      "type": "point",
      "badge": "拆解 01",
      "headline": "核心要点标题(8-14字)",
      "highlightStat": "关键动作/数据金句(<=18字)",
      "subline": "一句话背景交代",
      "bullets": ["干货要点1(<=20字)", "干货要点2(<=20字)", "干货要点3(<=20字)"],
      "quote": "一句启发总结"
    },
    {
      "type": "point",
      "badge": "拆解 02",
      "headline": "核心要点标题",
      "highlightStat": "关键动作/数据金句",
      "subline": "一句话背景交代",
      "bullets": ["要点1", "要点2", "要点3"],
      "quote": "一句启发总结"
    },
    {
      "type": "point",
      "badge": "拆解 03",
      "headline": "核心要点标题",
      "highlightStat": "关键动作/数据金句",
      "subline": "一句话背景交代",
      "bullets": ["要点1", "要点2", "要点3"],
      "quote": "一句启发总结"
    },
    {
      "type": "cta",
      "badge": "思维收尾",
      "headline": "给普通人的最后一条建议",
      "quote": "整期最戳人心的一句商业金句(18-32字)",
      "keyword": "导图",
      "subline": "已整理本期高清思维导图，关注后评论区留言即可免费领取"
    }
  ]
}`;

    const res = await this.runCachedAgyJson(accountId, 'AI生成5张3:4爆款图文套卡', prompt, {
      cacheNs: 'carousel',
      cacheKey: { useTitle, useContext },
    });
    const setId = `car-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
    const outDir = path.join(DOUYIN_CAROUSELS_DIR, setId);
    fs.mkdirSync(outDir, { recursive: true });
    const cfgPath = path.join(outDir, 'cfg.json');
    const useStyle = style || acc.bannerStyle || 'editorial_gold';
    const cards = Array.isArray(res.cards) ? res.cards.slice(0, 6) : [];

    fs.writeFileSync(
      cfgPath,
      JSON.stringify({
        style: useStyle,
        nickname: acc.nickname,
        douyinId: acc.douyinId,
        cards,
      }),
      'utf8'
    );

    const driverRes = await this.runDriver(
      accountId,
      '渲染3:4爆款图文套卡',
      ['render-carousel', '--config', cfgPath, '--out-dir', outDir],
      null,
      { interactive: false }
    );

    const files = Array.isArray(driverRes?.files) ? driverRes.files : cards.map((_, i) => path.join(outDir, `card_${i + 1}.png`));
    const captionFull = `${res.postCaption || ''}\n\n${(res.hashtags || []).map((h) => `#${String(h).replace(/^#/, '')}`).join(' ')}`.trim();
    fs.writeFileSync(path.join(outDir, '图文笔记文案.txt'), captionFull, 'utf8');

    const setRec = {
      id: setId,
      jobId: jobId || '',
      setTitle: String(res.setTitle || useTitle).trim(),
      style: useStyle,
      outDir,
      cardCount: files.length,
      postCaption: captionFull,
      cards,
      createdAt: new Date().toISOString(),
    };

    if (jobId) {
      const job = jobManager.getJob(jobId);
      if (job?.desktopDir && fs.existsSync(job.desktopDir)) {
        const dstDir = path.join(job.desktopDir, '3比4爆款图文套卡');
        fs.mkdirSync(dstDir, { recursive: true });
        try {
          files.forEach((f, idx) => {
            if (fs.existsSync(f)) fs.copyFileSync(f, path.join(dstDir, `卡片_${idx + 1}.png`));
          });
          fs.writeFileSync(path.join(dstDir, '图文笔记文案.txt'), captionFull, 'utf8');
          this.appendLog(`📦 已将 5 张 3:4 图文套卡同步到桌面发布包：${dstDir}`);
        } catch {
          // ignore
        }
      }
    }

    acc.carousels.unshift(setRec);
    acc.updatedAt = new Date().toISOString();
    this.broadcastState();
    return { carousel: setRec, account: acc };
  }

  deleteCarousel(accountId, setId) {
    const acc = this.getAccount(accountId);
    if (!acc) throw new Error('未找到该抖音账号');
    acc.carousels = (acc.carousels || []).filter((c) => c.id !== setId);
    const outDir = path.join(DOUYIN_CAROUSELS_DIR, path.basename(setId));
    if (fs.existsSync(outDir)) {
      try {
        fs.rmSync(outDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
    acc.updatedAt = new Date().toISOString();
    this.broadcastState();
    return { ok: true, snapshot: this.getSnapshot() };
  }
}

export const douyinManager = new DouyinManager();
