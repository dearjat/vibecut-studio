import fs from 'node:fs';
import path from 'node:path';

export const ENGINE_VERSION = 'universal-v1';

export const PROP_TYPES = [
  'hero_contrast',
  'flipping_book',
  'kline_chart',
  'newspaper_clip',
  'countdown_cliff',
  'versus_clash',
  'stamp_dossier',
  'timeline_milestones',
  'bar_explosion',
  'quote_spotlight',
  'checklist_playbook',
  'photo_spotlight',
];

export const TRANSITION_TYPES = [
  'zoom-push',
  'shutter-left',
  'shutter-down',
  'split-curtain',
  'light-sweep',
  'iris-bloom',
  'film-slide',
];

export const MOOD_MODES = ['crisis', 'dark', 'electric', 'dawn', 'euphoria', 'finale'];

export function buildThemePalette(stylePreset = 'editorial_gold') {
  if (stylePreset === 'vintage_newspaper') {
    return {
      isLight: true,
      bg: '#efe5d1',
      bgElevated: '#f7f0e2',
      inkLight: '#1c1917',
      inkMuted: '#57534e',
      amber: '#b45309',
      amberBright: '#d97706',
      gold: '#991b1b',
      emerald: '#15803d',
      nvGreen: '#15803d',
      crimson: '#b91c1c',
      cyan: '#0f766e',
      borderSubtle: 'rgba(153, 27, 27, 0.28)',
    };
  }
  if (stylePreset === 'cyber_tech') {
    return {
      isLight: false,
      bg: '#040911',
      bgElevated: '#091829',
      inkLight: '#f0f9ff',
      inkMuted: '#93c5fd',
      amber: '#38bdf8',
      amberBright: '#7dd3fc',
      gold: '#38d399',
      emerald: '#38d399',
      nvGreen: '#76b900',
      crimson: '#f43f5e',
      cyan: '#38bdf8',
      borderSubtle: 'rgba(56, 189, 248, 0.34)',
    };
  }
  if (stylePreset === 'warm_story') {
    return {
      isLight: false,
      bg: '#0c0706',
      bgElevated: '#1d110d',
      inkLight: '#fffbeb',
      inkMuted: '#fcd34d',
      amber: '#f59e0b',
      amberBright: '#fbbf24',
      gold: '#fde68a',
      emerald: '#34d399',
      nvGreen: '#84cc16',
      crimson: '#fb7185',
      cyan: '#fb923c',
      borderSubtle: 'rgba(251, 191, 36, 0.30)',
    };
  }
  return {
    isLight: false,
    bg: '#070b12',
    bgElevated: '#0f1623',
    inkLight: '#f4f6f9',
    inkMuted: '#9fb0c5',
    amber: '#e89249',
    amberBright: '#f5b06b',
    gold: '#f7d68d',
    emerald: '#38d399',
    nvGreen: '#76b900',
    crimson: '#e04f4f',
    cyan: '#38bdf8',
    borderSubtle: 'rgba(245, 176, 107, 0.28)',
  };
}

export function parseAudioEnvelopeFile(envPath) {
  if (!fs.existsSync(envPath)) {
    throw new Error(`未找到鼓点数据文件: ${envPath}`);
  }
  const text = fs.readFileSync(envPath, 'utf8');
  const num = (name, fallback) => {
    const m = text.match(new RegExp(`export\\s+const\\s+${name}\\s*=\\s*([0-9.]+)`));
    return m ? Number(m[1]) : fallback;
  };
  const arr = (name) => {
    const m = text.match(new RegExp(`export\\s+const\\s+${name}[^=]*=\\s*\\[([\\s\\S]*?)\\];`));
    if (!m) return [];
    return (m[1].match(/\d+/g) || []).map((x) => Number(x)).filter((n) => Number.isFinite(n));
  };
  const fps = num('AUDIO_FPS', 60);
  const totalFrames = Math.max(300, Math.round(num('AUDIO_TOTAL_FRAMES', 5400)));
  const durationSec = num('AUDIO_DURATION_SEC', totalFrames / fps);
  const hookDrop = Math.round(num('HOOK_DROP_FRAME', Math.round(totalFrames * 0.14)));
  const boomFrame = Math.round(num('BOOM_FRAME', Math.round(totalFrames * 0.39)));
  const mainDrop = Math.round(num('MAIN_DROP_FRAME', Math.round(totalFrames * 0.67)));
  let kicks = arr('KICK_FRAMES').filter((k) => k > 0 && k < totalFrames);
  if (kicks.length < 8) {
    kicks = [];
    for (let f = 60; f < totalFrames - 40; f += 72) kicks.push(f);
  }
  const swells = arr('SWELL_FRAMES');
  return {
    durationSec,
    totalFrames,
    fps,
    hookDropFrame: hookDrop,
    boomFrame,
    mainDropFrame: mainDrop,
    kickFrames: [...new Set(kicks)].sort((a, b) => a - b),
    swellFrames: swells,
  };
}

function nearestKick(kicks, target, minBound, maxBound) {
  const candidates = kicks.filter((k) => k >= minBound && k <= maxBound);
  if (candidates.length === 0) return Math.round(target);
  let best = candidates[0];
  let bestDist = Math.abs(best - target);
  for (const k of candidates) {
    const d = Math.abs(k - target);
    if (d < bestDist) {
      best = k;
      bestDist = d;
    }
  }
  return best;
}

/**
 * 把整首歌严格切分为 N 个节拍锁定分幕：
 * - 第 0 幕必停在 2.6s~4.2s 之间的真实鼓点（突出黄金 3 秒钩子）
 * - 必过 HOOK_DROP_FRAME / BOOM_FRAME / MAIN_DROP_FRAME 三大高潮节点
 * - 每幕内部自动分配 2~6 个 subKicks 触发动画逐拍弹出
 */
export function planBeatLockedTimeline(envelope, desiredCount = 16) {
  const total = envelope.totalFrames;
  const kicks = envelope.kickFrames;
  const count = Math.max(10, Math.min(22, Math.round(Number(desiredCount) || 16)));

  const anchors = [0];
  const hookEndTarget = Math.min(220, Math.max(165, Math.round(envelope.hookDropFrame * 0.3)));
  const hookEnd = nearestKick(kicks, hookEndTarget, 145, Math.min(260, envelope.hookDropFrame - 110));
  if (hookEnd > 120 && hookEnd < envelope.hookDropFrame - 90) {
    anchors.push(hookEnd);
  }

  for (const major of [envelope.hookDropFrame, envelope.boomFrame, envelope.mainDropFrame]) {
    if (major > anchors[anchors.length - 1] + 100 && major < total - 100) {
      anchors.push(major);
    }
  }
  anchors.push(total);

  // Distribute remaining cuts across anchor spans proportional to span duration
  const cuts = [0];
  const segCounts = [];
  const totalSpan = total;
  let assigned = 0;

  for (let i = 0; i < anchors.length - 1; i++) {
    const s = anchors[i];
    const e = anchors[i + 1];
    if (i === 0 && s === 0 && e <= 270) {
      segCounts.push(1);
      assigned += 1;
    } else {
      const share = Math.max(1, Math.round(((e - s) / totalSpan) * count));
      segCounts.push(share);
      assigned += share;
    }
  }
  // Adjust total scene count to match desiredCount cleanly
  while (assigned > count) {
    let maxIdx = segCounts.length - 1;
    for (let i = 0; i < segCounts.length; i++) {
      if (segCounts[i] > segCounts[maxIdx]) maxIdx = i;
    }
    if (segCounts[maxIdx] <= 1) break;
    segCounts[maxIdx] -= 1;
    assigned -= 1;
  }
  while (assigned < count) {
    let bestIdx = 0;
    let bestAvg = 0;
    for (let i = 0; i < segCounts.length; i++) {
      const avg = (anchors[i + 1] - anchors[i]) / segCounts[i];
      if (avg > bestAvg && !(i === 0 && anchors[1] <= 270)) {
        bestAvg = avg;
        bestIdx = i;
      }
    }
    segCounts[bestIdx] += 1;
    assigned += 1;
  }

  for (let i = 0; i < anchors.length - 1; i++) {
    const s = anchors[i];
    const e = anchors[i + 1];
    const n = segCounts[i];
    for (let j = 1; j < n; j++) {
      const ideal = s + ((e - s) * j) / n;
      const prevCut = cuts[cuts.length - 1];
      const minB = prevCut + 105;
      const maxB = e - (n - j) * 105;
      if (maxB > minB) {
        cuts.push(nearestKick(kicks, ideal, minB, maxB));
      }
    }
    cuts.push(e);
  }

  const slots = [];
  for (let i = 0; i < cuts.length - 1; i++) {
    const start = cuts[i];
    const end = cuts[i + 1];
    const rawInside = kicks.filter((k) => k >= start + 14 && k <= end - 14);
    let subKicks = rawInside;
    if (rawInside.length > 6) {
      const step = (rawInside.length - 1) / 5;
      subKicks = Array.from({ length: 6 }, (_, idx) => rawInside[Math.round(idx * step)]);
    } else if (rawInside.length === 0) {
      const mid = Math.round((start + end) / 2);
      subKicks = [Math.min(end - 12, start + 24), mid];
    }
    slots.push({ index: i, start, end, subKicks: [...new Set(subKicks)].sort((a, b) => a - b) });
  }
  return slots;
}

function clampStr(v, fallback = '', maxLen = 80) {
  const s = String(v ?? '').replace(/\s+/g, ' ').trim();
  if (!s) return fallback;
  return s.length > maxLen ? s.slice(0, maxLen) : s;
}

function clampArr(arr, maxItems, mapper, fallbackItems) {
  const src = Array.isArray(arr) && arr.length > 0 ? arr : fallbackItems;
  return src.slice(0, maxItems).map(mapper);
}

export function sanitizePropData(propType, raw, scene, userPhotos = []) {
  const d = raw && typeof raw === 'object' ? raw : {};
  const hl = clampStr(scene.headline, '商业破局时刻', 26);
  const sub = clampStr(scene.subline, '底层认知决定终局高度', 36);

  switch (propType) {
    case 'hero_contrast':
      return {
        leftTag: clampStr(d.leftTag, '至暗低谷', 16),
        leftBig: clampStr(d.leftBig, '30天', 14),
        leftDesc: clampStr(d.leftDesc, sub, 28),
        rightTag: clampStr(d.rightTag, '终局逆袭', 16),
        rightBig: clampStr(d.rightBig, '100倍+', 14),
        rightDesc: clampStr(d.rightDesc, hl, 28),
        badge: clampStr(d.badge, '生死反差', 16),
      };
    case 'flipping_book':
      return {
        bookTitle: clampStr(d.bookTitle, '商业复盘账本', 18),
        pages: clampArr(
          d.pages,
          2,
          (p, i) => ({
            leftTag: clampStr(p?.leftTag, i === 0 ? '危机现场' : '战略取舍', 18),
            leftLines: clampArr(p?.leftLines, 2, (x) => clampStr(x, '现金流见底', 20), ['现金流逼近红线', '市场全面唱衰']),
            leftBadge: clampStr(p?.leftBadge, 'RED ALERT', 16),
            rightTag: clampStr(p?.rightTag, i === 0 ? '破局动作' : '核心收益', 18),
            rightLines: clampArr(p?.rightLines, 2, (x) => clampStr(x, '集中资源反击', 20), ['砍掉边缘保核心', '单点打穿壁垒']),
            rightHighlight: clampStr(p?.rightHighlight, '逆势翻盘 ✓', 18),
          }),
          [{}]
        ),
      };
    case 'kline_chart':
      return {
        ticker: clampStr(d.ticker, 'INDEX · 商业周期', 20),
        crashLabel: clampStr(d.crashLabel, '至暗底点', 16),
        rallyLabel: clampStr(d.rallyLabel, '爆发拐点', 16),
        points: clampArr(
          d.points,
          7,
          (v) => Math.max(5, Math.min(100, Number(v) || 40)),
          [75, 48, 22, 14, 34, 68, 96]
        ),
        resultStat: clampStr(d.resultStat, '+320% 增长', 16),
      };
    case 'newspaper_clip':
      return {
        masthead: clampStr(d.masthead, 'THE BUSINESS CHRONICLE', 28),
        issueDate: clampStr(d.issueDate, scene.dateLabel || 'ARCHIVE EDITION', 22),
        clipHeadline: clampStr(d.clipHeadline, hl, 26),
        leadParagraph: clampStr(d.leadParagraph, sub, 46),
        stampText: clampStr(d.stampText, '历史转折点', 12),
      };
    case 'countdown_cliff':
      return {
        meterTitle: clampStr(d.meterTitle, '现金流与时间窗口', 20),
        bigValue: clampStr(d.bigValue, '30 天', 14),
        dangerPct: Math.max(5, Math.min(95, Number(d.dangerPct) || 14)),
        bullets: clampArr(d.bullets, 3, (x) => clampStr(x, '关键压力测试', 24), ['核心预算仅剩最后窗口', '容错率降至零', '必须一次定胜负']),
      };
    case 'versus_clash':
      return {
        leftName: clampStr(d.leftName, '旧秩序巨头', 14),
        leftMetric: clampStr(d.leftMetric, '80% 旧份额', 16),
        leftWeakness: clampStr(d.leftWeakness, '路径依赖 · 价格内卷', 22),
        rightName: clampStr(d.rightName, '破局挑战者', 14),
        rightMetric: clampStr(d.rightMetric, '10x 新代差', 16),
        rightEdge: clampStr(d.rightEdge, '重定义规则 · 降维打击', 22),
        winnerTag: clampStr(d.winnerTag, '破局者胜出', 14),
      };
    case 'stamp_dossier':
      return {
        dossierCode: clampStr(d.dossierCode, 'FILE NO. 01', 18),
        title: clampStr(d.title, hl, 24),
        clauses: clampArr(d.clauses, 3, (x) => clampStr(x, '执行核心动作', 24), ['保留全部核心研发团队', '拒绝低效红海价格战', '孤注一掷押注核心底牌']),
        sealText: clampStr(d.sealText, 'ALL IN', 12),
      };
    case 'timeline_milestones':
      return {
        nodes: clampArr(
          d.nodes,
          4,
          (n, i) => ({
            year: clampStr(n?.year, `节点 0${i + 1}`, 12),
            label: clampStr(n?.label, '关键突破', 18),
            stat: clampStr(n?.stat, '跃迁', 14),
          }),
          [
            { year: '第1步', label: '认清死局', stat: '止损' },
            { year: '第2步', label: '集中火力', stat: '突破' },
            { year: '第3步', label: '重定规则', stat: '翻盘' },
          ]
        ),
      };
    case 'bar_explosion':
      return {
        chartTitle: clampStr(d.chartTitle, '核心指标对比跃迁', 20),
        bars: clampArr(
          d.bars,
          4,
          (b, i) => ({
            label: clampStr(b?.label, `阶段${i + 1}`, 10),
            valueText: clampStr(b?.valueText, `${(i + 1) * 25}%`, 12),
            pct: Math.max(8, Math.min(100, Number(b?.pct) || (i + 1) * 24)),
            highlight: Boolean(b?.highlight ?? i === 3),
          }),
          [
            { label: '同行均值', valueText: '1x', pct: 22, highlight: false },
            { label: '初代尝试', valueText: '2x', pct: 38, highlight: false },
            { label: '关键改代', valueText: '5x', pct: 66, highlight: false },
            { label: '破局终局', valueText: '10x+', pct: 100, highlight: true },
          ]
        ),
      };
    case 'quote_spotlight':
      return {
        quote: clampStr(d.quote, hl, 34),
        author: clampStr(d.author, '商业底层逻辑', 18),
        debatePrompt: clampStr(d.debatePrompt, '换作是你，会裁员保命还是押上全部身家？', 32),
        leftVote: clampStr(d.leftVote, '求稳保命', 12),
        rightVote: clampStr(d.rightVote, '豪赌破局', 12),
        leftPct: Math.max(15, Math.min(85, Number(d.leftPct) || 34)),
      };
    case 'checklist_playbook': {
      const cleanFallbackCta = '真正拉开差距的，是危机里的判断力';
      const rawCta = String(d.ctaLine || '').trim();
      const isCheapCta =
        /关注我|点个?关注|点点关注|评论区扣|扣【|领[取]?[^，。！？\n]{0,8}(导图|资料|干货|大纲|笔记)|私信领|点关注领|追更领/i.test(
          rawCta
        );
      return {
        title: clampStr(d.title, '普通人可抄作业心法', 20),
        items: clampArr(
          d.items,
          3,
          (it, i) => ({
            num: `0${i + 1}`,
            head: clampStr(it?.head, `实战法则 ${i + 1}`, 18),
            desc: clampStr(it?.desc, '看清长期终局再果断下注', 28),
          }),
          [
            { num: '01', head: '保核心武器', desc: '危机时砍外围，绝不砍核心竞争力' },
            { num: '02', head: '定义新品类', desc: '跳出红海价格战，自己定行业标准' },
            { num: '03', head: '保持危机感', desc: '顺境仍留 30 天战备心态持续迭代' },
          ]
        ),
        ctaLine: clampStr(isCheapCta ? cleanFallbackCta : rawCta, cleanFallbackCta, 28),
      };
    }
    case 'photo_spotlight': {
      const assignedPhoto =
        d.photoFile && userPhotos.includes(path.basename(d.photoFile))
          ? `photos/${path.basename(d.photoFile)}`
          : userPhotos.length > 0
            ? `photos/${userPhotos[0]}`
            : '';
      return {
        photoFile: assignedPhoto,
        caption: clampStr(d.caption, hl, 24),
        yearBadge: clampStr(d.yearBadge, scene.dateLabel || 'ARCHIVE', 18),
        metricRibbon: clampStr(d.metricRibbon, sub, 28),
      };
    }
    default:
      return sanitizePropData('hero_contrast', raw, scene, userPhotos);
  }
}

function escapeTsStr(s) {
  return String(s ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/\r?\n/g, ' ');
}

/**
 * 把 AI 生成的轻量 Story JSON 确定性地对齐到真实音乐鼓点，
 * 写入 src/data/storySpec.json、src/data/storyData.ts、抖音爆款文案.txt。
 */
export function snapStorySpecToProject(projectDir, rawSpec, { aspectRatio, stylePreset, userPhotos = [] } = {}) {
  const envPath = path.join(projectDir, 'src', 'data', 'audioEnvelope.ts');
  const envelope = parseAudioEnvelopeFile(envPath);
  const spec = rawSpec && typeof rawSpec === 'object' ? rawSpec : {};
  const rawScenes = Array.isArray(spec.scenes) && spec.scenes.length > 0 ? spec.scenes : [];
  const ratio = aspectRatio === '16:9' || aspectRatio === '9:16' ? aspectRatio : spec.aspectRatio || '9:16';
  const preset = stylePreset || spec.stylePreset || 'editorial_gold';
  const width = ratio === '16:9' ? 1920 : 1080;
  const height = ratio === '16:9' ? 1080 : 1920;

  const slots = planBeatLockedTimeline(envelope, Math.max(12, Math.min(20, rawScenes.length || 16)));

  // Normalize scenes into beat-locked slots with anti-repetition on props & transitions
  const scenes = [];
  const subtitles = [];
  const availableProps = userPhotos.length > 0 ? PROP_TYPES : PROP_TYPES.filter((p) => p !== 'photo_spotlight');
  const usedProps = new Set();

  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];
    const src = rawScenes[Math.min(i, Math.max(0, rawScenes.length - 1))] || {};
    let propType = PROP_TYPES.includes(src.propType) ? src.propType : availableProps[i % availableProps.length];
    if (propType === 'photo_spotlight' && userPhotos.length === 0) {
      propType = availableProps[i % availableProps.length];
    }
    // Enforce adjacent diversity + prefer unused props to guarantee rich multi-animation
    if (i === 0) propType = 'hero_contrast';
    if (i === slots.length - 1 && !['checklist_playbook', 'quote_spotlight'].includes(propType)) {
      propType = 'checklist_playbook';
    }
    const prevProp = i > 0 ? scenes[i - 1].propType : '';
    if (propType === prevProp || (usedProps.has(propType) && usedProps.size < availableProps.length && i > 0 && i < slots.length - 1)) {
      const candidate = availableProps.find((p) => p !== prevProp && !usedProps.has(p)) || availableProps.find((p) => p !== prevProp);
      if (candidate) propType = candidate;
    }
    usedProps.add(propType);

    let transition = TRANSITION_TYPES.includes(src.transition) ? src.transition : TRANSITION_TYPES[i % TRANSITION_TYPES.length];
    if (i === 0) transition = 'none';
    else if (transition === scenes[i - 1].transition) {
      transition = TRANSITION_TYPES[(TRANSITION_TYPES.indexOf(transition) + 1) % TRANSITION_TYPES.length];
    }

    const mood = MOOD_MODES.includes(src.mood)
      ? src.mood
      : i === 0
        ? 'crisis'
        : i < slots.length * 0.4
          ? 'dark'
          : i < slots.length * 0.72
            ? 'electric'
            : i === slots.length - 1
              ? 'finale'
              : 'euphoria';

    const cleanScene = {
      id: clampStr(src.id, `scene_${String(i + 1).padStart(2, '0')}`, 28).replace(/[^a-zA-Z0-9_-]/g, '_'),
      start: slot.start,
      end: slot.end,
      subKicks: slot.subKicks,
      mood,
      transition,
      propType,
      dateLabel: clampStr(src.dateLabel, `STEP ${String(i + 1).padStart(2, '0')}`, 24),
      chapterTitle: clampStr(src.chapterTitle, `第 ${i + 1} 幕`, 18),
      headline: clampStr(src.headline, '商业破局时刻', 26),
      subline: clampStr(src.subline, '底层逻辑决定最终成败', 38),
      propData: {},
      subtitles: [],
    };
    cleanScene.propData = sanitizePropData(propType, src.propData, cleanScene, userPhotos);

    // Map 1-2 subtitle cues tightly into [slot.start, slot.end]
    const rawCues = Array.isArray(src.subtitles)
      ? src.subtitles
      : src.subtitle
        ? [{ text: src.subtitle, accent: src.accent || '' }]
        : [{ text: cleanScene.headline, accent: '' }];
    const cleanCues = rawCues
      .map((c) => ({
        text: clampStr(typeof c === 'string' ? c : c?.text, cleanScene.headline, 34),
        accent: clampStr(typeof c === 'string' ? '' : c?.accent, '', 12),
      }))
      .filter((c) => c.text)
      .slice(0, 2);

    const span = slot.end - slot.start;
    const cueLen = Math.max(1, cleanCues.length);
    for (let k = 0; k < cueLen; k++) {
      const cStart = i === 0 && k === 0 ? 0 : slot.start + Math.round((span * k) / cueLen) + 4;
      let cEnd = slot.start + Math.round((span * (k + 1)) / cueLen) - 4;
      if (i === 0 && k === 0) cEnd = Math.min(cEnd, 178); // ensure 0-3s hook finishes cleanly inside 3s
      cEnd = Math.max(cStart + 24, Math.min(slot.end - 2, cEnd));
      const cueObj = {
        start: cStart,
        end: cEnd,
        text: cleanCues[k].text,
        accent: cleanCues[k].accent && cleanCues[k].text.includes(cleanCues[k].accent) ? cleanCues[k].accent : '',
      };
      cleanScene.subtitles.push(cueObj);
      subtitles.push(cueObj);
    }

    scenes.push(cleanScene);
  }

  const stageLabels = clampArr(
    spec.stageLabels,
    4,
    (s, idx) => clampStr(s, ['绝境开局', '危机逼宫', '关键转折', '终局逆袭'][idx], 8),
    ['绝境开局', '危机逼宫', '关键转折', '终局逆袭']
  );

  const cover = {
    kicker: clampStr(spec.cover?.kicker, '商业破局档案', 16),
    titleLine1: clampStr(spec.cover?.titleLine1, scenes[0]?.headline?.slice(0, 10) || '绝境翻盘', 14),
    titleLine2: clampStr(spec.cover?.titleLine2, scenes[0]?.headline?.slice(10, 22) || '改写终局', 14),
    highlightBadge: clampStr(spec.cover?.highlightBadge, '从 0 到万亿', 14),
    subline: clampStr(spec.cover?.subline, scenes[0]?.subline || '90秒看懂顶级商业破局真相', 26),
  };

  const douyinCopy = String(spec.douyinCopy || '').trim();
  const canonicalSpec = {
    version: ENGINE_VERSION,
    aspectRatio: ratio,
    stylePreset: preset,
    stageLabels,
    cover,
    douyinCopy,
    scenes,
  };

  const specPath = path.join(projectDir, 'src', 'data', 'storySpec.json');
  fs.writeFileSync(specPath, JSON.stringify(canonicalSpec, null, 2), 'utf8');

  const theme = buildThemePalette(preset);
  const tsLines = [
    `import {`,
    `  AUDIO_TOTAL_FRAMES,`,
    `  BOOM_FRAME,`,
    `  HOOK_DROP_FRAME,`,
    `  MAIN_DROP_FRAME,`,
    `} from './audioEnvelope';`,
    `import type { TransitionType } from '../components/SceneTransition';`,
    ``,
    `export const ENGINE_VERSION = '${ENGINE_VERSION}';`,
    `export const WIDTH = ${width};`,
    `export const HEIGHT = ${height};`,
    `export const FPS = 60;`,
    `export const TOTAL_FRAMES = AUDIO_TOTAL_FRAMES;`,
    `export const AUDIO_FILE = 'bgm.wav';`,
    `export const STYLE_PRESET: string = '${escapeTsStr(preset)}';`,
    ``,
    `export const FONT_SERIF =`,
    `  '"Noto Serif SC", "Source Han Serif SC", "Songti SC", "STSong", "SimSun", Georgia, serif';`,
    `export const FONT_SANS =`,
    `  '"Noto Sans SC", "Source Han Sans SC", "Microsoft YaHei", "PingFang SC", system-ui, sans-serif';`,
    `export const FONT_MONO =`,
    `  '"JetBrains Mono", "Cascadia Code", "Consolas", "SFMono-Regular", monospace';`,
    ``,
    `export type MoodMode = 'electric' | 'crisis' | 'dark' | 'dawn' | 'euphoria' | 'finale';`,
    ``,
    `export type PropType =`,
    ...PROP_TYPES.map((p) => `  | '${p}'`),
    `;`,
    ``,
    `export const THEME = ${JSON.stringify(theme, null, 2)} as const;`,
    ``,
    `export const STAGE_LABELS: string[] = ${JSON.stringify(stageLabels)};`,
    ``,
    `export const COVER_DATA = ${JSON.stringify(cover, null, 2)};`,
    ``,
    `export interface SceneItem {`,
    `  id: string;`,
    `  start: number;`,
    `  end: number;`,
    `  subKicks: number[];`,
    `  mood: MoodMode;`,
    `  transition: TransitionType;`,
    `  propType: PropType;`,
    `  propData: Record<string, any>;`,
    `  dateLabel: string;`,
    `  chapterTitle: string;`,
    `  headline: string;`,
    `  subline: string;`,
    `}`,
    ``,
    `export interface SubtitleCue {`,
    `  start: number;`,
    `  end: number;`,
    `  text: string;`,
    `  accent?: string;`,
    `}`,
    ``,
    `export const SCENES: SceneItem[] = ${JSON.stringify(
      scenes.map(({ subtitles: _s, ...rest }) => rest),
      null,
      2
    )};`,
    ``,
    `export const SUBTITLES: SubtitleCue[] = [`,
    ...subtitles.map((c) =>
      c.accent
        ? `  { start: ${c.start}, end: ${c.end}, text: '${escapeTsStr(c.text)}', accent: '${escapeTsStr(c.accent)}' },`
        : `  { start: ${c.start}, end: ${c.end}, text: '${escapeTsStr(c.text)}' },`
    ),
    `];`,
    ``,
    `export function getCurrentSceneIndex(frame: number): number {`,
    `  for (let i = 0; i < SCENES.length; i++) {`,
    `    if (frame >= SCENES[i].start && frame < SCENES[i].end) return i;`,
    `  }`,
    `  return SCENES.length - 1;`,
    `}`,
    ``,
    `export { HOOK_DROP_FRAME, BOOM_FRAME, MAIN_DROP_FRAME };`,
    ``,
  ];

  fs.writeFileSync(path.join(projectDir, 'src', 'data', 'storyData.ts'), tsLines.join('\n'), 'utf8');

  if (douyinCopy) {
    fs.writeFileSync(path.join(projectDir, '抖音爆款文案.txt'), douyinCopy, 'utf8');
  }

  return canonicalSpec;
}

export function isUniversalProject(projectDir) {
  return Boolean(projectDir && fs.existsSync(path.join(projectDir, 'src', 'data', 'storySpec.json')));
}

export function readUniversalSpec(projectDir) {
  const specPath = path.join(projectDir, 'src', 'data', 'storySpec.json');
  if (!fs.existsSync(specPath)) return null;
  return JSON.parse(fs.readFileSync(specPath, 'utf8'));
}

function listProjectPhotos(projectDir) {
  const dir = path.join(projectDir, 'public', 'photos');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => /\.(png|jpe?g|webp)$/i.test(f));
}

export function resnapUniversalProjectToAudio(projectDir) {
  const spec = readUniversalSpec(projectDir);
  if (!spec) throw new Error('非 Universal Engine 工程');
  return snapStorySpecToProject(projectDir, spec, {
    aspectRatio: spec.aspectRatio,
    stylePreset: spec.stylePreset,
    userPhotos: listProjectPhotos(projectDir),
  });
}

export function switchUniversalProjectAspect(projectDir, targetAspect) {
  const spec = readUniversalSpec(projectDir);
  if (!spec) throw new Error('非 Universal Engine 工程');
  return snapStorySpecToProject(projectDir, spec, {
    aspectRatio: targetAspect,
    stylePreset: spec.stylePreset,
    userPhotos: listProjectPhotos(projectDir),
  });
}

export function syncSubtitlesBackToSpec(projectDir, subtitles) {
  const spec = readUniversalSpec(projectDir);
  if (!spec || !Array.isArray(spec.scenes) || !Array.isArray(subtitles)) return false;
  for (const sc of spec.scenes) {
    const matched = subtitles.filter((c) => Number(c.start) >= sc.start - 5 && Number(c.start) < sc.end);
    if (matched.length > 0) {
      sc.subtitles = matched.map((c) => ({ text: c.text, accent: c.accent || '' }));
    }
  }
  fs.writeFileSync(path.join(projectDir, 'src', 'data', 'storySpec.json'), JSON.stringify(spec, null, 2), 'utf8');
  return true;
}

export function patchUniversalFirstSceneHeadline(projectDir, headline) {
  const spec = readUniversalSpec(projectDir);
  if (!spec || !Array.isArray(spec.scenes) || !spec.scenes[0]) return false;
  spec.scenes[0].headline = String(headline || '').trim();
  fs.writeFileSync(path.join(projectDir, 'src', 'data', 'storySpec.json'), JSON.stringify(spec, null, 2), 'utf8');
  return true;
}
