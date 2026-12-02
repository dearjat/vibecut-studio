import { execSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assetLibrary, STYLE_PRESETS } from './lib/assets.mjs';
import {
  DOUYIN_CAROUSELS_DIR,
  DOUYIN_MINDMAPS_DIR,
  douyinManager,
} from './lib/douyin.mjs';
import {
  AGY_EXE,
  FFMPEG_EXE,
  STUDIO_ROOT,
  UPLOADS_DIR,
  jobManager,
} from './lib/pipeline.mjs';
import { quotaManager } from './lib/quota.mjs';
import { VOICE_OPTIONS } from './lib/voiceover.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.join(STUDIO_ROOT, 'public');
const PORT = Number(process.env.PORT || 3888);

const MIME_MAP = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.wav': 'audio/wav',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.txt': 'text/plain; charset=utf-8',
};

function readBinaryBody(req, maxBytes = 100 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (c) => {
      total += c.length;
      if (total > maxBytes) {
        reject(new Error('文件体积超出限制'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (c) => {
      total += c.length;
      if (total > 2 * 1024 * 1024) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('无效 JSON 请求体'));
      }
    });
    req.on('error', reject);
  });
}

function checkNvenc() {
  try {
    const out = execSync(`"${FFMPEG_EXE}" -hide_banner -encoders`, {
      windowsHide: true,
      timeout: 5000,
    }).toString('utf8');
    return out.includes('h264_nvenc');
  } catch {
    return false;
  }
}

const NVENC_OK = checkNvenc();

function streamVideoFile(req, res, filePath) {
  const stat = fs.statSync(filePath);
  const total = stat.size;
  const range = req.headers.range;

  if (req.method === 'HEAD') {
    res.writeHead(200, {
      'Content-Type': 'video/mp4',
      'Content-Length': total,
      'Accept-Ranges': 'bytes',
    });
    res.end();
    return;
  }

  if (range) {
    const parts = range.replace(/bytes=/, '').split('-');
    const start = parseInt(parts[0], 10);
    const end = parts[1] ? parseInt(parts[1], 10) : total - 1;
    const chunkSize = end - start + 1;
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${total}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': chunkSize,
      'Content-Type': 'video/mp4',
    });
    fs.createReadStream(filePath, { start, end }).pipe(res);
  } else {
    res.writeHead(200, {
      'Content-Length': total,
      'Content-Type': 'video/mp4',
      'Accept-Ranges': 'bytes',
    });
    fs.createReadStream(filePath).pipe(res);
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url || '/', `http://localhost:${PORT}`);
    const p = urlObj.pathname;

    // Static UI routes
    if (req.method === 'GET' && (p === '/' || p === '/index.html' || p === '/style.css' || p === '/app.js')) {
      const target = path.join(PUBLIC_DIR, p === '/' ? 'index.html' : p.slice(1));
      if (!fs.existsSync(target)) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const ext = path.extname(target).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME_MAP[ext] || 'application/octet-stream' });
      fs.createReadStream(target).pipe(res);
      return;
    }

    // Health check
    if (req.method === 'GET' && p === '/api/health') {
      return sendJson(res, 200, {
        ok: true,
        cpu: 'AMD Ryzen 9 9955HX (16C/32T)',
        gpu: 'NVIDIA GeForce RTX 5070 Laptop GPU',
        ram: '16GB (单任务安全并发锁: 6 / 8)',
        agyFound: fs.existsSync(AGY_EXE),
        agyPath: AGY_EXE,
        nvencSupported: NVENC_OK,
        activeJobId: jobManager.activeJobId,
        quota: quotaManager.getSnapshot(),
      });
    }

    // Site-wide Quota Strategy & Telemetry
    if (req.method === 'GET' && p === '/api/quota') {
      return sendJson(res, 200, quotaManager.getSnapshot());
    }

    if (req.method === 'POST' && p === '/api/quota/settings') {
      const body = await readJsonBody(req).catch(() => ({}));
      return sendJson(res, 200, quotaManager.setProfile(body.profile));
    }

    if (req.method === 'POST' && p === '/api/quota/clear-cache') {
      return sendJson(res, 200, { ...quotaManager.clearCache(), snapshot: quotaManager.getSnapshot() });
    }

    // Binary Upload (reference video or audio)
    if (req.method === 'POST' && p === '/api/upload') {
      const rawName = decodeURIComponent(req.headers['x-filename'] || 'ref_media.mp4');
      const safeName = rawName.replace(/[^a-zA-Z0-9._\-\u4e00-\u9fa5]/g, '_');
      const uploadId = `${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
      const dstPath = path.join(UPLOADS_DIR, `${uploadId}_${safeName}`);
      const ws = fs.createWriteStream(dstPath);
      let bytes = 0;

      req.on('data', (chunk) => {
        bytes += chunk.length;
        if (bytes > 500 * 1024 * 1024) {
          ws.destroy();
          req.destroy();
        }
      });
      req.pipe(ws);
      ws.on('finish', () => {
        sendJson(res, 200, {
          uploadId,
          filename: rawName,
          filePath: dstPath,
          sizeMB: +(bytes / 1048576).toFixed(2),
        });
      });
      ws.on('error', (err) => sendJson(res, 500, { error: err.message }));
      return;
    }

    // Library routes (BGM, reference images, visual style presets, voice options)
    if (req.method === 'GET' && p === '/api/library') {
      return sendJson(res, 200, {
        ...assetLibrary.list(),
        stylePresets: STYLE_PRESETS,
        voices: VOICE_OPTIONS,
      });
    }

    if (req.method === 'POST' && p === '/api/library/bgm') {
      const rawName = decodeURIComponent(req.headers['x-filename'] || 'bgm.mp3');
      const title = decodeURIComponent(req.headers['x-title'] || '');
      const buf = await readBinaryBody(req, 120 * 1024 * 1024);
      const added = assetLibrary.addBgm(rawName, buf, title);
      return sendJson(res, 201, { item: added });
    }

    if (req.method === 'DELETE' && p.startsWith('/api/library/bgm/')) {
      const id = decodeURIComponent(p.slice('/api/library/bgm/'.length));
      return sendJson(res, 200, assetLibrary.deleteBgm(id));
    }

    if (req.method === 'POST' && p === '/api/library/images') {
      const rawName = decodeURIComponent(req.headers['x-filename'] || 'photo.jpg');
      const tag = decodeURIComponent(req.headers['x-tag'] || '');
      const buf = await readBinaryBody(req, 30 * 1024 * 1024);
      const added = assetLibrary.addImage(rawName, buf, tag);
      return sendJson(res, 201, { item: added });
    }

    if (req.method === 'DELETE' && p.startsWith('/api/library/images/')) {
      const id = decodeURIComponent(p.slice('/api/library/images/'.length));
      return sendJson(res, 200, assetLibrary.deleteImage(id));
    }

    if (req.method === 'GET' && p.startsWith('/api/library/file/')) {
      const parts = p.slice('/api/library/file/'.length).split('/');
      const type = parts[0];
      const fname = decodeURIComponent(parts.slice(1).join('/'));
      const full = assetLibrary.resolveLibraryFile(type, fname);
      if (!full) {
        res.writeHead(404);
        res.end('File not found');
        return;
      }
      const ext = path.extname(full).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME_MAP[ext] || 'application/octet-stream' });
      fs.createReadStream(full).pipe(res);
      return;
    }

    // Douyin Account & Operations Routes
    if (req.method === 'GET' && p === '/api/douyin/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      douyinManager.addSseClient(res);
      req.on('close', () => douyinManager.removeSseClient(res));
      return;
    }

    if (req.method === 'POST' && p === '/api/douyin/cancel') {
      return sendJson(res, 200, douyinManager.cancelActiveAction());
    }

    if (req.method === 'GET' && p === '/api/douyin/accounts') {
      return sendJson(res, 200, douyinManager.getSnapshot());
    }

    if (req.method === 'POST' && p === '/api/douyin/accounts') {
      const body = await readJsonBody(req);
      const account = douyinManager.createAccount(body);
      return sendJson(res, 201, { account, snapshot: douyinManager.getSnapshot() });
    }

    const dyMatch = p.match(/^\/api\/douyin\/accounts\/([^/]+)(?:\/(.*))?$/);
    if (dyMatch) {
      const accountId = decodeURIComponent(dyMatch[1]);
      const sub = dyMatch[2] || '';

      if (req.method === 'PATCH' && sub === '') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, { account: douyinManager.updateAccount(accountId, body), snapshot: douyinManager.getSnapshot() });
      }

      if (req.method === 'DELETE' && sub === '') {
        return sendJson(res, 200, douyinManager.deleteAccount(accountId));
      }

      if (req.method === 'POST' && sub === 'login') {
        return sendJson(res, 200, douyinManager.startLogin(accountId));
      }

      if (req.method === 'POST' && sub === 'sync') {
        return sendJson(res, 200, douyinManager.syncStatus(accountId));
      }

      if (req.method === 'POST' && sub === 'ai-profile') {
        const account = await douyinManager.aiGenerateProfilePackage(accountId);
        return sendJson(res, 200, { account, snapshot: douyinManager.getSnapshot() });
      }

      if (req.method === 'POST' && sub === 'render-banner') {
        const body = await readJsonBody(req).catch(() => ({}));
        const account = await douyinManager.renderProfileBanner(accountId, body);
        return sendJson(res, 200, { account, snapshot: douyinManager.getSnapshot() });
      }

      if ((req.method === 'GET' || req.method === 'HEAD') && sub === 'login-qr') {
        const qrPath = path.join(STUDIO_ROOT, 'data', 'douyin_banners', `${path.basename(accountId)}_login_qr.png`);
        if (!fs.existsSync(qrPath)) {
          res.writeHead(404);
          res.end('QR not active');
          return;
        }
        const stat = fs.statSync(qrPath);
        res.writeHead(200, {
          'Content-Type': 'image/png',
          'Content-Length': stat.size,
          'Cache-Control': 'no-store',
        });
        if (req.method === 'HEAD') {
          res.end();
          return;
        }
        fs.createReadStream(qrPath).pipe(res);
        return;
      }

      if ((req.method === 'GET' || req.method === 'HEAD') && sub === 'banner') {
        const acc = douyinManager.getAccount(accountId);
        if (!acc || !acc.bannerImagePath || !fs.existsSync(acc.bannerImagePath)) {
          res.writeHead(404);
          res.end('Banner not generated');
          return;
        }
        const stat = fs.statSync(acc.bannerImagePath);
        const headers = {
          'Content-Type': 'image/png',
          'Content-Length': stat.size,
          'Cache-Control': 'no-store',
        };
        if (urlObj.searchParams.get('download') === '1') {
          headers['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(`${acc.nickname}_抖音主页封面.png`)}`;
        }
        res.writeHead(200, headers);
        if (req.method === 'HEAD') {
          res.end();
          return;
        }
        fs.createReadStream(acc.bannerImagePath).pipe(res);
        return;
      }

      if (req.method === 'POST' && sub === 'open-profile') {
        return sendJson(res, 200, douyinManager.openProfileSync(accountId));
      }

      if (req.method === 'POST' && sub === 'ai-caption') {
        const body = await readJsonBody(req);
        const suggestion = await douyinManager.aiOptimizeCaption(accountId, body);
        return sendJson(res, 200, { suggestion });
      }

      if (req.method === 'POST' && sub === 'publish') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, douyinManager.publishVideo(accountId, body));
      }

      if (req.method === 'POST' && sub === 'ai-ops-plan') {
        const body = await readJsonBody(req).catch(() => ({}));
        const account = await douyinManager.aiGenerateOpsPlan(accountId, body);
        return sendJson(res, 200, { account, snapshot: douyinManager.getSnapshot() });
      }

      if (req.method === 'POST' && sub === 'ai-review') {
        const account = await douyinManager.aiReviewPerformance(accountId);
        return sendJson(res, 200, { account, snapshot: douyinManager.getSnapshot() });
      }

      const calMatch = sub.match(/^calendar\/([^/]+)\/to-factory$/);
      if (req.method === 'POST' && calMatch) {
        const body = await readJsonBody(req).catch(() => ({}));
        const resObj = await douyinManager.sendCalendarItemToFactory(accountId, decodeURIComponent(calMatch[1]), body);
        return sendJson(res, 201, resObj);
      }

      const histMatch = sub.match(/^history\/([^/]+)$/);
      if (req.method === 'PATCH' && histMatch) {
        const body = await readJsonBody(req);
        const account = douyinManager.updatePublishMetrics(accountId, decodeURIComponent(histMatch[1]), body);
        return sendJson(res, 200, { account, snapshot: douyinManager.getSnapshot() });
      }

      if (req.method === 'POST' && sub === 'ai-nicknames') {
        const body = await readJsonBody(req).catch(() => ({}));
        const account = await douyinManager.aiGenerateNicknames(accountId, body);
        return sendJson(res, 200, { account, snapshot: douyinManager.getSnapshot() });
      }

      if (req.method === 'POST' && sub === 'render-avatar') {
        const body = await readJsonBody(req).catch(() => ({}));
        const account = await douyinManager.renderProfileAvatar(accountId, body);
        return sendJson(res, 200, { account, snapshot: douyinManager.getSnapshot() });
      }

      if ((req.method === 'GET' || req.method === 'HEAD') && sub === 'avatar') {
        const acc = douyinManager.getAccount(accountId);
        if (!acc || !acc.avatarImagePath || !fs.existsSync(acc.avatarImagePath)) {
          res.writeHead(404);
          res.end('Avatar not generated');
          return;
        }
        const stat = fs.statSync(acc.avatarImagePath);
        const headers = {
          'Content-Type': 'image/png',
          'Content-Length': stat.size,
          'Cache-Control': 'no-store',
        };
        if (urlObj.searchParams.get('download') === '1') {
          headers['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(`${acc.nickname}_抖音品牌头像.png`)}`;
        }
        res.writeHead(200, headers);
        if (req.method === 'HEAD') {
          res.end();
          return;
        }
        fs.createReadStream(acc.avatarImagePath).pipe(res);
        return;
      }

      if (req.method === 'POST' && sub === 'ai-diagnose') {
        const body = await readJsonBody(req).catch(() => ({}));
        const diagnosis = await douyinManager.aiDiagnoseVideo(accountId, body);
        return sendJson(res, 200, { diagnosis, snapshot: douyinManager.getSnapshot() });
      }

      if (req.method === 'POST' && sub === 'mindmaps/generate') {
        const body = await readJsonBody(req).catch(() => ({}));
        const result = await douyinManager.aiGenerateMindmap(accountId, body);
        return sendJson(res, 201, { mindmap: result.mindmap, snapshot: douyinManager.getSnapshot() });
      }

      const mmRenderMatch = sub.match(/^mindmaps\/([^/]+)\/render$/);
      if (req.method === 'POST' && mmRenderMatch) {
        const body = await readJsonBody(req).catch(() => ({}));
        const result = await douyinManager.renderMindmapImage(accountId, decodeURIComponent(mmRenderMatch[1]), body);
        return sendJson(res, 200, { mindmap: result.mindmap, snapshot: douyinManager.getSnapshot() });
      }

      const mmDelMatch = sub.match(/^mindmaps\/([^/]+)$/);
      if (req.method === 'DELETE' && mmDelMatch) {
        return sendJson(res, 200, douyinManager.deleteMindmap(accountId, decodeURIComponent(mmDelMatch[1])));
      }

      const mmImgMatch = sub.match(/^mindmaps\/([^/]+)\/image$/);
      if ((req.method === 'GET' || req.method === 'HEAD') && mmImgMatch) {
        const mapId = decodeURIComponent(mmImgMatch[1]);
        const acc = douyinManager.getAccount(accountId);
        const rec = (acc?.mindmaps || []).find((m) => m.id === mapId);
        const imgPath = rec?.pngPath;
        if (!imgPath || !fs.existsSync(imgPath)) {
          res.writeHead(404);
          res.end('Mindmap not found');
          return;
        }
        const stat = fs.statSync(imgPath);
        const headers = {
          'Content-Type': 'image/png',
          'Content-Length': stat.size,
          'Cache-Control': 'no-store',
        };
        if (urlObj.searchParams.get('download') === '1') {
          headers['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(`${rec.centralTitle || '商业复盘'}_思维导图.png`)}`;
        }
        res.writeHead(200, headers);
        if (req.method === 'HEAD') {
          res.end();
          return;
        }
        fs.createReadStream(imgPath).pipe(res);
        return;
      }

      const mmMdMatch = sub.match(/^mindmaps\/([^/]+)\/markdown$/);
      if ((req.method === 'GET' || req.method === 'HEAD') && mmMdMatch) {
        const mapId = decodeURIComponent(mmMdMatch[1]);
        const acc = douyinManager.getAccount(accountId);
        const rec = (acc?.mindmaps || []).find((m) => m.id === mapId);
        const mdPath = rec?.mdPath;
        if (!mdPath || !fs.existsSync(mdPath)) {
          res.writeHead(404);
          res.end('Markdown not found');
          return;
        }
        const stat = fs.statSync(mdPath);
        res.writeHead(200, {
          'Content-Type': 'text/markdown; charset=utf-8',
          'Content-Length': stat.size,
          'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(`${rec.centralTitle || '商业复盘'}_思维导图.md`)}`,
        });
        if (req.method === 'HEAD') {
          res.end();
          return;
        }
        fs.createReadStream(mdPath).pipe(res);
        return;
      }

      const mmOpenMatch = sub.match(/^mindmaps\/([^/]+)\/open-folder$/);
      if (req.method === 'POST' && mmOpenMatch) {
        if (!fs.existsSync(DOUYIN_MINDMAPS_DIR)) return sendJson(res, 404, { error: '目录尚不存在' });
        spawn('explorer.exe', [DOUYIN_MINDMAPS_DIR], { detached: true, stdio: 'ignore' }).unref();
        return sendJson(res, 200, { ok: true, opened: DOUYIN_MINDMAPS_DIR });
      }

      if (req.method === 'POST' && sub === 'carousels/generate') {
        const body = await readJsonBody(req).catch(() => ({}));
        const result = await douyinManager.aiGenerateCarousel(accountId, body);
        return sendJson(res, 201, { carousel: result.carousel, snapshot: douyinManager.getSnapshot() });
      }

      const carDelMatch = sub.match(/^carousels\/([^/]+)$/);
      if (req.method === 'DELETE' && carDelMatch) {
        return sendJson(res, 200, douyinManager.deleteCarousel(accountId, decodeURIComponent(carDelMatch[1])));
      }

      const carCardMatch = sub.match(/^carousels\/([^/]+)\/card\/(\d+)$/);
      if ((req.method === 'GET' || req.method === 'HEAD') && carCardMatch) {
        const setId = path.basename(decodeURIComponent(carCardMatch[1]));
        const idx = Number(carCardMatch[2]);
        const cardPath = path.join(DOUYIN_CAROUSELS_DIR, setId, `card_${idx}.png`);
        if (!fs.existsSync(cardPath)) {
          res.writeHead(404);
          res.end('Card not found');
          return;
        }
        const stat = fs.statSync(cardPath);
        const headers = {
          'Content-Type': 'image/png',
          'Content-Length': stat.size,
          'Cache-Control': 'no-store',
        };
        if (urlObj.searchParams.get('download') === '1') {
          headers['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(`爆款图文_卡片${idx}.png`)}`;
        }
        res.writeHead(200, headers);
        if (req.method === 'HEAD') {
          res.end();
          return;
        }
        fs.createReadStream(cardPath).pipe(res);
        return;
      }

      const carOpenMatch = sub.match(/^carousels\/([^/]+)\/open-folder$/);
      if (req.method === 'POST' && carOpenMatch) {
        const setId = path.basename(decodeURIComponent(carOpenMatch[1]));
        const dir = path.join(DOUYIN_CAROUSELS_DIR, setId);
        if (!fs.existsSync(dir)) return sendJson(res, 404, { error: '目录尚不存在' });
        spawn('explorer.exe', [dir], { detached: true, stdio: 'ignore' }).unref();
        return sendJson(res, 200, { ok: true, opened: dir });
      }
    }

    // Batch queue job creation
    if (req.method === 'POST' && p === '/api/jobs/batch') {
      const body = await readJsonBody(req);
      const created = await jobManager.createBatchJobs(body.items, body.sharedOptions || {});
      return sendJson(res, 201, { jobs: created });
    }

    // List jobs
    if (req.method === 'GET' && p === '/api/jobs') {
      return sendJson(res, 200, {
        jobs: jobManager.jobs.map((j) => jobManager.enrichJob(j)),
        activeJobId: jobManager.activeJobId,
      });
    }

    // Create & start job
    if (req.method === 'POST' && p === '/api/jobs') {
      const body = await readJsonBody(req);
      if (!body.topic || !String(body.topic).trim()) {
        return sendJson(res, 400, { error: '请填写视频主题与内容描述' });
      }
      const created = await jobManager.createAndRunJob(body);
      return sendJson(res, 201, { job: created });
    }

    // Job-scoped routes
    const jobMatch = p.match(/^\/api\/jobs\/([^/]+)(?:\/(.*))?$/);
    if (jobMatch) {
      const jobId = decodeURIComponent(jobMatch[1]);
      const sub = jobMatch[2] || '';
      const job = jobManager.getJob(jobId);
      if (!job) return sendJson(res, 404, { error: '未找到该视频任务' });

      if (req.method === 'GET' && sub === '') {
        return sendJson(res, 200, { job: jobManager.enrichJob(job) });
      }

      if (req.method === 'PATCH' && sub === '') {
        const body = await readJsonBody(req);
        const updated = jobManager.renameJob(jobId, body.title);
        return sendJson(res, 200, { job: updated });
      }

      if (req.method === 'DELETE' && sub === '') {
        const deleteFiles = urlObj.searchParams.get('deleteFiles') === '1';
        return sendJson(res, 200, jobManager.deleteJob(jobId, { deleteFiles }));
      }

      if (req.method === 'GET' && sub === 'events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        jobManager.addSseClient(jobId, res);
        req.on('close', () => jobManager.removeSseClient(jobId, res));
        return;
      }

      if ((req.method === 'GET' || req.method === 'HEAD') && (sub === 'video/preview' || sub === 'video/final')) {
        const filePath =
          sub === 'video/final'
            ? jobManager.findFinalVideo(job.projectDir)
            : jobManager.findPreviewVideo(job.projectDir);
        if (!filePath || !fs.existsSync(filePath)) {
          res.writeHead(404);
          res.end('Video not found');
          return;
        }
        return streamVideoFile(req, res, filePath);
      }

      if (req.method === 'GET' && sub.startsWith('still/')) {
        const rel = decodeURIComponent(sub.slice('still/'.length)).replace(/\.\./g, '');
        const full = path.join(job.projectDir, rel);
        if (!full.startsWith(job.projectDir) || !fs.existsSync(full)) {
          res.writeHead(404);
          res.end('Still not found');
          return;
        }
        const ext = path.extname(full).toLowerCase();
        res.writeHead(200, { 'Content-Type': MIME_MAP[ext] || 'image/png' });
        fs.createReadStream(full).pipe(res);
        return;
      }

      if (req.method === 'POST' && sub === 'revise') {
        const body = await readJsonBody(req);
        const updated = await jobManager.reviseJob(jobId, body.feedback);
        return sendJson(res, 200, { job: updated });
      }

      if (req.method === 'POST' && sub === 'diagnose') {
        const body = await readJsonBody(req).catch(() => ({}));
        const diagnosis = await douyinManager.aiDiagnoseVideo(body.accountId || '', {
          jobId,
          title: body.title || job.title,
          caption: body.caption || '',
          topic: body.topic || job.topic || '',
        });
        return sendJson(res, 200, { diagnosis, job: jobManager.enrichJob(job) });
      }

      if (req.method === 'POST' && sub === 'revise-from-diagnosis') {
        const body = await readJsonBody(req).catch(() => ({}));
        const diagnosis = body.diagnosis || job.lastDiagnosis;
        if (!diagnosis || !Number(diagnosis.overallScore)) return sendJson(res, 400, { error: '缺少诊断结果，请先做一次 AI 爆款诊断' });
        jobManager.ensureUnlocked();
        const hookInfo = await douyinManager.applyDiagnosisHook(jobId, diagnosis, { rerender: false }).catch((err) => ({
          applied: false,
          reason: err.message,
        }));
        const feedback = douyinManager.buildReviseFeedbackFromDiagnosis(diagnosis, 1);
        const updated = await jobManager.reviseJob(jobId, feedback, { source: 'diagnosis' });
        return sendJson(res, 200, { job: updated, hook: hookInfo });
      }

      if (req.method === 'POST' && sub === 'auto-optimize') {
        const body = await readJsonBody(req).catch(() => ({}));
        const run = douyinManager.startAutoOptimize({
          jobId,
          accountId: body.accountId || '',
          targetScore: body.targetScore,
          maxRounds: body.maxRounds,
          seedDiagnosis: body.seedDiagnosis || job.lastDiagnosis || null,
        });
        return sendJson(res, 200, { optimizeRun: run, job: jobManager.enrichJob(job) });
      }

      if (req.method === 'POST' && sub === 'auto-optimize/cancel') {
        await douyinManager.cancelAutoOptimize();
        return sendJson(res, 200, { job: jobManager.enrichJob(job) });
      }

      if (req.method === 'POST' && sub === 'sfx') {
        const updated = await jobManager.addSfxJob(jobId);
        return sendJson(res, 200, { job: updated });
      }

      if (req.method === 'POST' && sub === 'finalize') {
        const updated = await jobManager.finalizeJob(jobId);
        return sendJson(res, 200, { job: updated });
      }

      if (req.method === 'POST' && sub === 'attach-audio') {
        const body = await readJsonBody(req);
        const updated = await jobManager.attachAudioAndResume(jobId, body);
        return sendJson(res, 200, { job: updated });
      }

      if (req.method === 'POST' && sub === 'cancel') {
        const body = await readJsonBody(req).catch(() => ({}));
        const updated = await jobManager.cancelJob(jobId, { revertToHead: Boolean(body.revertToHead) });
        return sendJson(res, 200, { job: updated });
      }

      if (req.method === 'GET' && sub === 'history') {
        return sendJson(res, 200, jobManager.getJobHistory(jobId));
      }

      if (req.method === 'POST' && sub === 'rollback') {
        const body = await readJsonBody(req);
        const updated = await jobManager.rollbackJob(jobId, body);
        return sendJson(res, 200, { job: updated });
      }

      if (req.method === 'POST' && sub === 'auto-fix') {
        const body = await readJsonBody(req).catch(() => ({}));
        const updated = await jobManager.autoFixJob(jobId, body);
        return sendJson(res, 200, { job: updated });
      }

      if (req.method === 'POST' && sub === 'settings') {
        const body = await readJsonBody(req);
        const updated = jobManager.setAutoFixEnabled(jobId, body.autoFixEnabled);
        return sendJson(res, 200, { job: updated });
      }

      if (req.method === 'POST' && sub === 'clone') {
        const body = await readJsonBody(req).catch(() => ({}));
        const cloned = await jobManager.cloneJob(jobId, body);
        return sendJson(res, 201, { job: cloned });
      }

      if (req.method === 'POST' && sub === 'start') {
        const updated = await jobManager.startQueuedJob(jobId);
        return sendJson(res, 200, { job: updated });
      }

      if (req.method === 'POST' && sub === 'clean-cache') {
        return sendJson(res, 200, jobManager.cleanTempCache(jobId));
      }

      if (req.method === 'GET' && sub === 'subtitles') {
        return sendJson(res, 200, jobManager.getJobSubtitles(jobId));
      }

      if (req.method === 'POST' && sub === 'subtitles') {
        const body = await readJsonBody(req);
        const updated = await jobManager.saveJobSubtitles(jobId, body);
        return sendJson(res, 200, { job: updated });
      }

      if (req.method === 'POST' && sub === 'refresh-covers') {
        const updated = await jobManager.refreshCoversJob(jobId);
        return sendJson(res, 200, { job: updated });
      }

      if (req.method === 'POST' && sub === 'convert-aspect') {
        const body = await readJsonBody(req).catch(() => ({}));
        const updated = await jobManager.convertAspectJob(jobId, body.targetAspect);
        return sendJson(res, 200, { job: updated });
      }

      if (req.method === 'POST' && sub === 'voiceover') {
        const body = await readJsonBody(req).catch(() => ({}));
        const updated = await jobManager.generateVoiceoverJob(jobId, body);
        return sendJson(res, 200, { job: updated });
      }

      if (req.method === 'POST' && sub === 'voiceover/clear') {
        const updated = await jobManager.clearVoiceoverJob(jobId);
        return sendJson(res, 200, { job: updated });
      }

      if (req.method === 'POST' && sub === 'attach-images') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, jobManager.attachLibraryImages(jobId, body.imageIds));
      }

      if ((req.method === 'GET' || req.method === 'HEAD') && sub.startsWith('download/')) {
        const kind = sub.slice('download/'.length);
        let filePath = null;
        let dlName = `${job.title || 'video'}`;
        if (kind === 'final') {
          filePath = jobManager.findFinalVideo(job.projectDir);
          dlName += '_1080p60_终版.mp4';
        } else if (kind === 'preview') {
          filePath = jobManager.findPreviewVideo(job.projectDir);
          dlName += '_15fps_预览版.mp4';
        } else if (kind === 'cover16x9') {
          filePath = path.join(job.projectDir, 'out', 'covers', 'douyin_cover_16x9.png');
          dlName += '_封面16比9.png';
        } else if (kind === 'cover3x4') {
          filePath = path.join(job.projectDir, 'out', 'covers', 'douyin_cover_3x4.png');
          dlName += '_封面3比4.png';
        } else if (kind === 'copy') {
          filePath = jobManager.findCopyFile(job);
          dlName += '_抖音爆款文案.txt';
        }
        if (!filePath || !fs.existsSync(filePath)) {
          res.writeHead(404);
          res.end('File not found');
          return;
        }
        const stat = fs.statSync(filePath);
        const ext = path.extname(filePath).toLowerCase();
        res.writeHead(200, {
          'Content-Type': MIME_MAP[ext] || 'application/octet-stream',
          'Content-Length': stat.size,
          'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(dlName)}`,
        });
        if (req.method === 'HEAD') {
          res.end();
          return;
        }
        fs.createReadStream(filePath).pipe(res);
        return;
      }

      if (req.method === 'POST' && sub === 'open-folder') {
        const body = await readJsonBody(req);
        const target = body.target === 'desktop' && job.desktopDir ? job.desktopDir : job.projectDir;
        if (!target || !fs.existsSync(target)) {
          return sendJson(res, 404, { error: '目录尚不存在' });
        }
        spawn('explorer.exe', [target], { detached: true, stdio: 'ignore' }).unref();
        return sendJson(res, 200, { ok: true, opened: target });
      }
    }

    sendJson(res, 404, { error: 'API 路径不存在' });
  } catch (err) {
    sendJson(res, err.message?.includes('同时运行') ? 409 : 500, {
      error: err.message || '服务器内部错误',
    });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`VibeCut Studio running cleanly at http://localhost:${PORT}`);
});
