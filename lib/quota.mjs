import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const STUDIO_ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.join(STUDIO_ROOT, 'data');

export const CLEAN_AGY_CWD = path.join(DATA_DIR, '_agy_clean_cwd');
export const QUOTA_FILE = path.join(DATA_DIR, 'quota_state.json');
export const AI_CACHE_FILE = path.join(DATA_DIR, 'ai_cache.json');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(CLEAN_AGY_CWD, { recursive: true });

export const QUOTA_PROFILES = {
  eco: {
    id: 'eco',
    label: '⚡ 极速省额（省 90%+，推荐）',
    storyboard: 'gemini-4-carbon-medium',
    reviseJson: 'gemini-4-carbon-medium',
    reviseLegacy: 'gemini-4-neon-low',
    diagnose: 'gemini-4-carbon-low',
    douyinText: 'gemini-4-carbon-low',
    autofix: 'gemini-4-neon-low',
  },
  balanced: {
    id: 'balanced',
    label: '⚖️ 均衡高质（省 ~80%）',
    storyboard: 'gemini-4-neon-low',
    reviseJson: 'gemini-4-carbon-medium',
    reviseLegacy: 'gemini-4-neon-medium',
    diagnose: 'gemini-4-carbon-medium',
    douyinText: 'gemini-4-carbon-medium',
    autofix: 'gemini-4-neon-medium',
  },
  pro: {
    id: 'pro',
    label: '💎 旗舰精修（高阶模型）',
    storyboard: 'gemini-4-neon-medium',
    reviseJson: 'gemini-4-neon-low',
    reviseLegacy: 'gemini-4-neon-high',
    diagnose: 'gemini-4-neon-low',
    douyinText: 'gemini-4-neon-low',
    autofix: 'gemini-4-neon-high',
  },
};

const VALID_MODELS = new Set([
  'gemini-4-carbon-low',
  'gemini-4-carbon-medium',
  'gemini-4-carbon-high',
  'gemini-4-hydrogen-low',
  'gemini-4-hydrogen-medium',
  'gemini-4-hydrogen-high',
  'gemini-4-neon-low',
  'gemini-4-neon-medium',
  'gemini-4-neon-high',
  'gemini-4-neon-xhigh',
]);

function defaultState() {
  return {
    profile: 'eco',
    stats: {
      aiCalls: 0,
      totalTokens: 0,
      inputTokens: 0,
      outputTokens: 0,
      thinkingTokens: 0,
      cacheHits: 0,
      freeLocalOps: 0,
      savedCallsEstimate: 0,
    },
    updatedAt: new Date().toISOString(),
  };
}

class QuotaManager {
  constructor() {
    this.state = defaultState();
    this.cache = {};
    this.load();
  }

  load() {
    if (fs.existsSync(QUOTA_FILE)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(QUOTA_FILE, 'utf8'));
        const def = defaultState();
        this.state = {
          profile: QUOTA_PROFILES[parsed.profile] ? parsed.profile : def.profile,
          stats: { ...def.stats, ...(parsed.stats || {}) },
          updatedAt: parsed.updatedAt || def.updatedAt,
        };
      } catch {
        this.state = defaultState();
      }
    }
    if (fs.existsSync(AI_CACHE_FILE)) {
      try {
        const parsedCache = JSON.parse(fs.readFileSync(AI_CACHE_FILE, 'utf8'));
        if (parsedCache && typeof parsedCache === 'object') {
          this.cache = parsedCache;
        }
      } catch {
        this.cache = {};
      }
    }
    this.saveState();
  }

  saveState() {
    this.state.updatedAt = new Date().toISOString();
    fs.writeFileSync(QUOTA_FILE, JSON.stringify(this.state, null, 2), 'utf8');
  }

  saveCache() {
    const entries = Object.entries(this.cache);
    if (entries.length > 120) {
      entries.sort((a, b) => (b[1]?.at || 0) - (a[1]?.at || 0));
      this.cache = Object.fromEntries(entries.slice(0, 120));
    }
    fs.writeFileSync(AI_CACHE_FILE, JSON.stringify(this.cache), 'utf8');
  }

  setProfile(profile) {
    if (!QUOTA_PROFILES[profile]) {
      throw new Error(`无效省额模式：${profile}`);
    }
    this.state.profile = profile;
    this.saveState();
    return this.getSnapshot();
  }

  getModel(taskKey, explicitOverride = '') {
    const override = String(explicitOverride || '').trim();
    if (override && override !== 'auto' && VALID_MODELS.has(override)) {
      return override;
    }
    const prof = QUOTA_PROFILES[this.state.profile] || QUOTA_PROFILES.eco;
    return prof[taskKey] || prof.douyinText || 'gemini-4-carbon-medium';
  }

  recordUsage(usage, { savedEstimate = 0 } = {}) {
    this.state.stats.aiCalls += 1;
    if (usage && typeof usage === 'object') {
      const inp = Number(usage.input_tokens) || 0;
      const out = Number(usage.output_tokens) || 0;
      const think = Number(usage.thinking_tokens) || 0;
      const tot = Number(usage.total_tokens) || inp + out;
      this.state.stats.inputTokens += inp;
      this.state.stats.outputTokens += out;
      this.state.stats.thinkingTokens += think;
      this.state.stats.totalTokens += tot;
    }
    if (savedEstimate > 0) {
      this.state.stats.savedCallsEstimate += savedEstimate;
    }
    this.saveState();
  }

  recordFreeLocalOp(_label = '', savedCalls = 1) {
    this.state.stats.freeLocalOps += 1;
    this.state.stats.savedCallsEstimate += Math.max(1, Number(savedCalls) || 1);
    this.saveState();
  }

  makeCacheKey(namespace, keyObj) {
    const raw = JSON.stringify({ ns: namespace, v: keyObj });
    return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 28);
  }

  getCache(namespace, keyObj, ttlMs = 24 * 3600 * 1000) {
    const key = this.makeCacheKey(namespace, keyObj);
    const hit = this.cache[key];
    if (!hit) return null;
    if (Date.now() - (Number(hit.at) || 0) > ttlMs) {
      delete this.cache[key];
      return null;
    }
    this.state.stats.cacheHits += 1;
    this.state.stats.savedCallsEstimate += 1;
    this.saveState();
    return hit.value;
  }

  setCache(namespace, keyObj, value) {
    const key = this.makeCacheKey(namespace, keyObj);
    this.cache[key] = { at: Date.now(), value };
    this.saveCache();
  }

  clearCache() {
    this.cache = {};
    this.saveCache();
    return { ok: true };
  }

  getSnapshot() {
    return {
      profile: this.state.profile,
      profiles: QUOTA_PROFILES,
      stats: { ...this.state.stats },
      cacheSize: Object.keys(this.cache).length,
      updatedAt: this.state.updatedAt,
    };
  }
}

export const quotaManager = new QuotaManager();

export function parseJsonObjectFromText(text) {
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

/**
 * 在空目录 + --disable-slash-commands 下运行单轮纯 JSON 调用，
 * 避免 agy CLI 扫描项目文件与 18 套 skill，单次仅消耗 ~10K tokens。
 */
export function runCleanAgyJson(
  prompt,
  { model, onLog = null, onChild = null, agyExe = 'agy.exe', env = process.env, isCancelled = null } = {}
) {
  fs.mkdirSync(CLEAN_AGY_CWD, { recursive: true });
  const chosenModel = model || quotaManager.getModel('storyboard');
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

  return new Promise((resolve, reject) => {
    if (isCancelled && isCancelled()) {
      return reject(new Error('任务已被用户取消'));
    }

    const child = spawn(agyExe, args, {
      cwd: CLEAN_AGY_CWD,
      env,
      shell: false,
      windowsHide: true,
    });
    if (onChild) onChild(child);

    let buf = '';
    let finalResponse = '';
    let lastUsage = null;
    let errText = '';

    const handleLine = (raw) => {
      const s = raw.trim();
      if (!s) return;
      try {
        const obj = JSON.parse(s);
        if (obj.event === 'step_update' && obj.step_update?.text_delta && onLog) {
          const snip = obj.step_update.text_delta.replace(/\s+/g, ' ').trim();
          if (snip) onLog(`[AI:${chosenModel}] ${snip.slice(0, 130)}`);
        } else if (obj.event === 'result' && obj.result) {
          finalResponse = obj.result.response || '';
          if (obj.result.usage) lastUsage = obj.result.usage;
        }
      } catch {
        // ignore non-json
      }
    };

    child.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      const parts = buf.split('\n');
      buf = parts.pop() || '';
      parts.forEach(handleLine);
    });

    child.stderr.on('data', (chunk) => {
      const t = chunk.toString('utf8').trim();
      if (t) {
        errText += (errText ? '\n' : '') + t;
        if (onLog) onLog(`[AI] ${t}`);
      }
    });

    child.on('error', reject);
    child.on('close', (code) => {
      if (buf.trim()) handleLine(buf);
      if (onChild) onChild(null);
      if (isCancelled && isCancelled()) return reject(new Error('任务已被用户取消'));
      if (lastUsage) {
        quotaManager.recordUsage(lastUsage);
      }
      if (code !== 0) {
        return reject(new Error(`AI 进程异常退出 (${code}): ${errText.slice(-300)}`));
      }
      try {
        resolve({ data: parseJsonObjectFromText(finalResponse), usage: lastUsage, model: chosenModel });
      } catch (err) {
        reject(new Error(`AI 返回 JSON 解析失败: ${err.message}`));
      }
    });
  });
}
