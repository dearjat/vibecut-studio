import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const STUDIO_ROOT = path.resolve(__dirname, '..');
const WORKSPACE_ROOT = path.resolve(STUDIO_ROOT, '..');
const DATA_DIR = path.join(STUDIO_ROOT, 'data');
const REF_PROJECT_DIR = path.join(WORKSPACE_ROOT, 'duanyongping-netease-video');

export const LIBRARY_DIR = path.join(DATA_DIR, 'library');
export const LIBRARY_BGM_DIR = path.join(LIBRARY_DIR, 'bgm');
export const LIBRARY_IMAGES_DIR = path.join(LIBRARY_DIR, 'images');
export const LIBRARY_FILE = path.join(DATA_DIR, 'library.json');

fs.mkdirSync(LIBRARY_BGM_DIR, { recursive: true });
fs.mkdirSync(LIBRARY_IMAGES_DIR, { recursive: true });

export const STYLE_PRESETS = [
  {
    id: 'editorial_gold',
    name: '财经黑金纪实（默认爆款）',
    desc: '深邃黑金网格背景 + 3D 翻页账本 + 行情 K 线 + 权威感衬线字幕，适合商业人物逆袭与资本博弈。',
    promptDirective:
      '采用「财经黑金纪实」视觉基调：深夜蓝黑底色(#070b12)配琥珀金(#f5b06b/#f7d68d)强调，高频穿插3D翻页财报/账本、K线对比柱状图、机械翻牌倒计时与高质感人物插画/真实照片相框。',
  },
  {
    id: 'vintage_newspaper',
    name: '复古报纸档案风格',
    desc: '做旧档案纸张 + 铅印报刊头版剪报 + 印章批注与手稿特写，适合历史商业揭秘、年代感人物传记。',
    promptDirective:
      '采用「复古报纸档案」视觉基调：温润米黄旧报纸纹理与暗红/墨黑对比，强化头版新闻剪报弹出、红章盖印批注、老照片相框与打字机时间标签动效。',
  },
  {
    id: 'cyber_tech',
    name: '硬核科技蓝光风',
    desc: '电光青/英伟达绿霓虹 + 芯片晶圆电路 + 3D 线框与示波器波形，适合芯片、AI、造车、互联网突围题材。',
    promptDirective:
      '采用「硬核科技蓝光」视觉基调：深空碳黑配电光青(#38bdf8)与激光绿(#38d399)HUD，强化芯片叠层装配、示波器脉冲波形、3D线框渲染与数据跃迁动效。',
  },
  {
    id: 'warm_story',
    name: '暖光电影励志风',
    desc: '柔和电影暖光与胶片暗角 + 深夜台灯/晨曦窗景情绪推进 + 个人金句特写，适合成长低谷逆袭故事。',
    promptDirective:
      '采用「暖光电影励志」视觉基调：电影级柔焦光影与暗角渐变，前半段压低暖调烘托低谷挣扎，高潮切入金色晨光破晓氛围，突出人物内心独白与情绪共鸣金句。',
  },
];

function safeFilename(rawName, fallback) {
  const base = path.basename(rawName || fallback).replace(/[^a-zA-Z0-9._\-\u4e00-\u9fa5]/g, '_');
  return base || fallback;
}

class AssetLibrary {
  constructor() {
    this.data = { bgms: [], images: [] };
    this.load();
  }

  load() {
    if (fs.existsSync(LIBRARY_FILE)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(LIBRARY_FILE, 'utf8'));
        this.data = {
          bgms: Array.isArray(parsed.bgms) ? parsed.bgms : [],
          images: Array.isArray(parsed.images) ? parsed.images : [],
        };
      } catch {
        this.data = { bgms: [], images: [] };
      }
    }

    const presetM4a = path.join(REF_PROJECT_DIR, 'public', 'bgm_fast.m4a');
    const presetWav = path.join(REF_PROJECT_DIR, 'public', 'bgm_fast.wav');
    if (fs.existsSync(presetM4a) && !this.data.bgms.some((b) => b.id === 'preset-94s-viral')) {
      this.data.bgms.unshift({
        id: 'preset-94s-viral',
        title: '爆款 94s 压鼓点母带（段永平同款）',
        filename: 'bgm_fast.m4a',
        filePath: presetM4a,
        wavPath: fs.existsSync(presetWav) ? presetWav : '',
        sizeMB: +(fs.statSync(presetM4a).size / 1048576).toFixed(2),
        isBuiltIn: true,
        createdAt: '2026-12-01T00:00:00Z',
      });
    }

    // Prune entries whose files disappeared
    this.data.bgms = this.data.bgms.filter((b) => b.filePath && fs.existsSync(b.filePath));
    this.data.images = this.data.images.filter((img) => img.filePath && fs.existsSync(img.filePath));
    this.save();
  }

  save() {
    fs.writeFileSync(LIBRARY_FILE, JSON.stringify(this.data, null, 2), 'utf8');
  }

  getStylePreset(id) {
    return STYLE_PRESETS.find((s) => s.id === id) || STYLE_PRESETS[0];
  }

  list() {
    return {
      bgms: this.data.bgms.map((b) => ({
        ...b,
        url: b.isBuiltIn ? '' : `/api/library/file/bgm/${encodeURIComponent(path.basename(b.filePath))}`,
      })),
      images: this.data.images.map((img) => ({
        ...img,
        url: `/api/library/file/images/${encodeURIComponent(path.basename(img.filePath))}`,
      })),
    };
  }

  addBgm(rawName, buffer, title = '') {
    const clean = safeFilename(rawName, 'bgm.mp3');
    const id = `bgm-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
    const storedName = `${id}_${clean}`;
    const filePath = path.join(LIBRARY_BGM_DIR, storedName);
    fs.writeFileSync(filePath, buffer);
    const entry = {
      id,
      title: (title || '').trim() || clean.replace(/\.[^.]+$/, ''),
      filename: clean,
      filePath,
      wavPath: '',
      sizeMB: +(buffer.length / 1048576).toFixed(2),
      isBuiltIn: false,
      createdAt: new Date().toISOString(),
    };
    this.data.bgms.push(entry);
    this.save();
    return {
      ...entry,
      url: `/api/library/file/bgm/${encodeURIComponent(storedName)}`,
    };
  }

  getBgm(id) {
    return this.data.bgms.find((b) => b.id === id) || null;
  }

  deleteBgm(id) {
    const idx = this.data.bgms.findIndex((b) => b.id === id);
    if (idx < 0) throw new Error('未找到该音乐素材');
    if (this.data.bgms[idx].isBuiltIn) throw new Error('内置爆款母带不可删除');
    const [removed] = this.data.bgms.splice(idx, 1);
    if (removed.filePath && removed.filePath.startsWith(LIBRARY_BGM_DIR) && fs.existsSync(removed.filePath)) {
      fs.unlinkSync(removed.filePath);
    }
    this.save();
    return { ok: true };
  }

  addImage(rawName, buffer, tag = '') {
    const clean = safeFilename(rawName, 'photo.jpg');
    const id = `img-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
    const storedName = `${id}_${clean}`;
    const filePath = path.join(LIBRARY_IMAGES_DIR, storedName);
    fs.writeFileSync(filePath, buffer);
    const entry = {
      id,
      tag: (tag || '').trim() || clean.replace(/\.[^.]+$/, ''),
      filename: clean,
      filePath,
      sizeMB: +(buffer.length / 1048576).toFixed(2),
      createdAt: new Date().toISOString(),
    };
    this.data.images.unshift(entry);
    this.save();
    return {
      ...entry,
      url: `/api/library/file/images/${encodeURIComponent(storedName)}`,
    };
  }

  getImage(id) {
    return this.data.images.find((img) => img.id === id) || null;
  }

  deleteImage(id) {
    const idx = this.data.images.findIndex((img) => img.id === id);
    if (idx < 0) throw new Error('未找到该图片素材');
    const [removed] = this.data.images.splice(idx, 1);
    if (removed.filePath && removed.filePath.startsWith(LIBRARY_IMAGES_DIR) && fs.existsSync(removed.filePath)) {
      fs.unlinkSync(removed.filePath);
    }
    this.save();
    return { ok: true };
  }

  resolveLibraryFile(type, filename) {
    const baseDir = type === 'bgm' ? LIBRARY_BGM_DIR : type === 'images' ? LIBRARY_IMAGES_DIR : null;
    if (!baseDir) return null;
    const safeBase = path.basename(filename || '');
    const full = path.join(baseDir, safeBase);
    if (!full.startsWith(baseDir + path.sep) || !fs.existsSync(full)) return null;
    return full;
  }
}

export const assetLibrary = new AssetLibrary();
