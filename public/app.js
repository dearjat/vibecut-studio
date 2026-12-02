const PRESETS = {
  huangrenxun: {
    title: '黄仁勋1999绝境押注',
    topic:
      '1999年NVIDIA连续两代产品失败账上只剩最后一个月工资，黄仁勋没有裁员保命，反而赌上全副身家研发全球首款GPU GeForce 256，一战改写算力历史！重点讲清绝境抉择、技术底牌与个人永不服输的励志心法。',
    douyinUrl: 'https://v.douyin.com/Ne1LKzsrRz0/',
  },
  leijun: {
    title: '雷军50岁再赌一次造车',
    topic:
      '50岁已财务自由的雷军，面对苹果放弃造车与全网质疑“手机厂懂什么汽车”，宣布押上人生最后一次全部声誉带领小米跨界造车，用1000天交出SU7震撼答卷的个人励志故事。',
    douyinUrl: 'https://v.douyin.com/Ne1LKzsrRz0/',
  },
  zhangyiming: {
    title: '张一鸣十年前被嘲笑的豪赌',
    topic:
      '2012年所有互联网巨头都在做人工编辑门户，29岁的张一鸣在民宅里坚持用算法做推荐引擎，连续被数十家机构拒绝却死磕到底，最终重塑信息分发格局的逆袭历程。',
    douyinUrl: 'https://v.douyin.com/Ne1LKzsrRz0/',
  },
};

const STATUS_LABELS = {
  running: '运行中',
  queued: '排队中',
  preview_ready: '预览就绪',
  completed: '终版完成',
  cancelled: '已停止',
  error: '出错',
  paused: '已暂停',
};

const OPT_STATUS_LABELS = {
  running: '优化中',
  success: '已达标',
  max_rounds: '轮数用尽',
  plateau: '分数稳定',
  cancelled: '已停止',
  failed: '中断',
  interrupted: '服务重启中断',
  best_restored: '已保留最高分',
};

let jobs = [];
let selectedJobId = null;
let currentSse = null;
let uploadedRef = null;
let activeVideoMode = 'preview';
let lastLoadedVideoKey = '';
let currentHistory = { commits: [], dirty: false };
let lastKnownStatus = '';
let sidebarFilter = 'all';
let libraryState = { bgms: [], images: [], stylePresets: [], voices: [] };
let loadedSubtitlesJobId = '';

const $ = (id) => document.getElementById(id);

async function api(url, opts = {}) {
  const res = await fetch(url, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatFrameTime(frame, fps = 60) {
  const sec = Math.max(0, Number(frame) / (fps || 60));
  const m = Math.floor(sec / 60);
  const s = (sec % 60).toFixed(1).padStart(4, '0');
  return `${m}:${s}`;
}

async function uploadBinary(url, file, extraHeaders = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'X-Filename': encodeURIComponent(file.name), ...extraHeaders },
    body: file,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || '上传失败');
  return data;
}

async function refreshHealth() {
  try {
    const h = await api('/api/health');
    $('healthPills').innerHTML = [
      `<span class="pill pill-ok">GPU: RTX 5070 ${h.nvencSupported ? 'NVENC已通' : 'ANGLE'}</span>`,
      `<span class="pill ${h.agyFound ? 'pill-ok' : 'pill-warn'}">${h.agyFound ? 'agy CLI 已连接' : '未找到 agy'}</span>`,
      `<span class="pill pill-muted">${h.ram}</span>`,
    ].join('');
    if (h.quota) renderQuotaBar(h.quota);
  } catch {
    $('healthPills').innerHTML = `<span class="pill pill-warn">服务连接异常</span>`;
  }
}

function renderQuotaBar(q) {
  if (!q) return;
  const sel = $('quotaProfileSelect');
  if (sel && q.profile) sel.value = q.profile;
  const pill = $('quotaPill');
  if (pill && q.stats) {
    const free = Number(q.stats.freeLocalOps) || 0;
    const hits = Number(q.stats.cacheHits) || 0;
    const saved = Number(q.stats.savedCallsEstimate) || 0;
    const tokK = ((Number(q.stats.totalTokens) || 0) / 1000).toFixed(1);
    pill.textContent = `省额统计: 已省~${saved}次 · 免费${free}/缓存${hits} · 实耗${tokK}k`;
  }
}

$('quotaProfileSelect')?.addEventListener('change', async () => {
  try {
    const snap = await api('/api/quota/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ profile: $('quotaProfileSelect').value }),
    });
    renderQuotaBar(snap);
  } catch (err) {
    alert(err.message);
  }
});

async function loadLibrary() {
  try {
    libraryState = await api('/api/library');
    renderLibrarySelectors();
    renderLibraryView();
    renderJobPhotoPicker();
  } catch {
    // ignore startup race
  }
}

function renderLibrarySelectors() {
  const presets = libraryState.stylePresets || [];
  const styleSel = $('inputStylePreset');
  const curStyle = styleSel.value;
  styleSel.innerHTML = presets
    .map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}</option>`)
    .join('');
  if (curStyle && presets.some((p) => p.id === curStyle)) styleSel.value = curStyle;
  const activePreset = presets.find((p) => p.id === styleSel.value) || presets[0];
  $('stylePresetDesc').textContent = activePreset ? activePreset.desc : '';

  const bgms = libraryState.bgms || [];
  const bgmOptions = bgms.length
    ? bgms.map((b) => `<option value="${escapeHtml(b.id)}">${escapeHtml(b.title)} (${b.sizeMB}MB)</option>`).join('')
    : '<option value="">曲库暂无音乐</option>';
  $('createLibraryBgmSelect').innerHTML = bgmOptions;
  $('attachLibraryBgmSelect').innerHTML = bgmOptions;

  const voices = libraryState.voices || [];
  if (voices.length > 0 && $('voiceSelect').options.length === 0) {
    $('voiceSelect').innerHTML = voices
      .map((v) => `<option value="${escapeHtml(v.id)}">${escapeHtml(v.name)}</option>`)
      .join('');
  }

  const imgs = libraryState.images || [];
  $('createRefImagesPicker').innerHTML =
    imgs.length > 0
      ? imgs
          .map(
            (img) => `
          <label class="ref-chip">
            <input type="checkbox" name="createRefImg" value="${escapeHtml(img.id)}" />
            <img src="${escapeHtml(img.url)}" alt="${escapeHtml(img.tag)}" />
            <span>${escapeHtml(img.tag)}</span>
          </label>`
          )
          .join('')
      : '<span class="muted">素材库暂无照片（可去右上角「📦 个人素材库」上传）</span>';
}

function renderJobPhotoPicker() {
  const container = $('jobPhotoPicker');
  if (!container) return;
  const imgs = libraryState.images || [];
  container.innerHTML =
    imgs.length > 0
      ? imgs
          .map(
            (img) => `
          <label class="ref-chip">
            <input type="checkbox" name="jobRefImg" value="${escapeHtml(img.id)}" />
            <img src="${escapeHtml(img.url)}" alt="${escapeHtml(img.tag)}" />
            <span>${escapeHtml(img.tag)}</span>
          </label>`
          )
          .join('')
      : '<span class="muted">素材库暂无照片，点击右上角「📦 个人素材库」可上传人物/档案照</span>';
}

function renderLibraryView() {
  const bgms = libraryState.bgms || [];
  $('libBgmList').innerHTML =
    bgms.length > 0
      ? bgms
          .map(
            (b) => `
          <div class="lib-bgm-item">
            <div class="lib-bgm-top">
              <span>${escapeHtml(b.title)} <span class="muted">(${b.sizeMB}MB)</span></span>
              ${
                b.isBuiltIn
                  ? '<span class="head-badge">内置母带</span>'
                  : `<button type="button" class="btn btn-danger btn-sm btn-del-bgm" data-id="${escapeHtml(b.id)}">删除</button>`
              }
            </div>
            ${b.url ? `<audio controls preload="none" src="${escapeHtml(b.url)}"></audio>` : '<div class="muted">内置 94s 爆款压鼓点 BGM</div>'}
          </div>`
          )
          .join('')
      : '<div class="muted">暂无曲库音频</div>';

  $('libBgmList').querySelectorAll('.btn-del-bgm').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm('确认从曲库移除这首音乐吗？')) return;
      try {
        await api(`/api/library/bgm/${encodeURIComponent(btn.dataset.id)}`, { method: 'DELETE' });
        await loadLibrary();
      } catch (err) {
        alert(err.message);
      }
    });
  });

  const imgs = libraryState.images || [];
  $('libImageList').innerHTML =
    imgs.length > 0
      ? imgs
          .map(
            (img) => `
          <div class="lib-img-card">
            <img src="${escapeHtml(img.url)}" alt="${escapeHtml(img.tag)}" />
            <div class="lib-img-foot">
              <span title="${escapeHtml(img.tag)}">${escapeHtml(img.tag)}</span>
              <button type="button" class="icon-op btn-del-img" data-id="${escapeHtml(img.id)}" title="删除">🗑️</button>
            </div>
          </div>`
          )
          .join('')
      : '<div class="muted">暂未上传参考照片，可在上方选择图片上传。</div>';

  $('libImageList').querySelectorAll('.btn-del-img').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm('确认从图片库删除这张照片吗？')) return;
      try {
        await api(`/api/library/images/${encodeURIComponent(btn.dataset.id)}`, { method: 'DELETE' });
        await loadLibrary();
      } catch (err) {
        alert(err.message);
      }
    });
  });
}

async function loadJobs(autoSelectFirst = false) {
  const data = await api('/api/jobs');
  jobs = data.jobs || [];
  $('jobCount').textContent = String(jobs.length);
  renderSidebar();

  if (autoSelectFirst && !selectedJobId && jobs.length > 0) {
    selectJob(jobs[0].id);
  } else if (selectedJobId) {
    const cur = jobs.find((j) => j.id === selectedJobId);
    if (cur) renderJobDetail(cur);
  }
}

function renderSidebar() {
  const list = $('jobList');
  const q = ($('jobSearchInput')?.value || '').trim().toLowerCase();
  const filtered = jobs.filter((j) => {
    if (sidebarFilter === 'active' && !['running', 'queued'].includes(j.status)) return false;
    if (sidebarFilter === 'completed' && j.status !== 'completed') return false;
    if (q && !`${j.title} ${j.topic}`.toLowerCase().includes(q)) return false;
    return true;
  });

  if (filtered.length === 0) {
    list.innerHTML = `<div class="muted" style="padding:12px;">没有匹配的任务</div>`;
    return;
  }

  list.innerHTML = filtered
    .map((j) => {
      const qTag = j.status === 'queued' && j.queuePosition ? ` (#${j.queuePosition})` : '';
      const ops = j.readonlyDemo
        ? ''
        : `<div class="job-item-ops">
            <button type="button" class="icon-op btn-rename-job" data-id="${escapeHtml(j.id)}" title="重命名">✏️</button>
            <button type="button" class="icon-op btn-clone-job" data-id="${escapeHtml(j.id)}" title="复制任务">📋</button>
            <button type="button" class="icon-op btn-del-job" data-id="${escapeHtml(j.id)}" title="删除">🗑️</button>
          </div>`;
      return `
      <div class="job-item ${j.id === selectedJobId ? 'active' : ''}" data-id="${escapeHtml(j.id)}">
        <div class="job-item-top">
          <div class="job-item-title">${escapeHtml(j.title)}</div>
          ${ops}
        </div>
        <div class="job-item-foot">
          <span>${j.aspectRatio} · ${STATUS_LABELS[j.status] || j.status}${qTag}</span>
          <span>第 ${j.step}/3 步</span>
        </div>
      </div>`;
    })
    .join('');

  list.querySelectorAll('.job-item').forEach((el) => {
    el.addEventListener('click', (e) => {
      if (e.target.closest('.icon-op')) return;
      selectJob(el.dataset.id);
    });
  });

  list.querySelectorAll('.btn-rename-job').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const job = jobs.find((x) => x.id === btn.dataset.id);
      const next = prompt('请输入新的任务名称：', job?.title || '');
      if (!next || !next.trim()) return;
      try {
        const { job: updated } = await api(`/api/jobs/${encodeURIComponent(btn.dataset.id)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: next.trim() }),
        });
        applyJobUpdate(updated);
      } catch (err) {
        alert(err.message);
      }
    });
  });

  list.querySelectorAll('.btn-clone-job').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      try {
        const { job: cloned } = await api(`/api/jobs/${encodeURIComponent(btn.dataset.id)}/clone`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ startNow: false }),
        });
        jobs.unshift(cloned);
        $('jobCount').textContent = String(jobs.length);
        selectJob(cloned.id);
      } catch (err) {
        alert(err.message);
      }
    });
  });

  list.querySelectorAll('.btn-del-job').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (!confirm('确认从列表删除该任务吗？（不会删除已打包到桌面的成品）')) return;
      const alsoFiles = confirm('是否同时删除磁盘上的项目工程文件夹以释放空间？\n点击【确定】连文件夹一起删；点击【取消】仅从列表移除。');
      try {
        await api(`/api/jobs/${encodeURIComponent(btn.dataset.id)}?deleteFiles=${alsoFiles ? '1' : '0'}`, {
          method: 'DELETE',
        });
        jobs = jobs.filter((x) => x.id !== btn.dataset.id);
        $('jobCount').textContent = String(jobs.length);
        if (selectedJobId === btn.dataset.id) {
          if (jobs.length > 0) selectJob(jobs[0].id);
          else showCreateView();
        } else {
          renderSidebar();
        }
      } catch (err) {
        alert(err.message);
      }
    });
  });
}

function switchTopView(viewId) {
  ['createView', 'libraryView', 'douyinView', 'jobView'].forEach((id) => {
    $(id).classList.toggle('hidden', id !== viewId);
  });
  if (viewId !== 'jobView') {
    selectedJobId = null;
    if (currentSse) {
      currentSse.close();
      currentSse = null;
    }
    renderSidebar();
  }
}

function showCreateView() {
  switchTopView('createView');
}

function showLibraryView() {
  switchTopView('libraryView');
  loadLibrary();
}

function showDouyinView() {
  switchTopView('douyinView');
  initDouyinWorkbench();
}

function selectJob(jobId) {
  selectedJobId = jobId;
  lastLoadedVideoKey = '';
  lastKnownStatus = '';
  loadedSubtitlesJobId = '';
  renderSidebar();
  $('createView').classList.add('hidden');
  $('libraryView').classList.add('hidden');
  $('douyinView').classList.add('hidden');
  $('jobView').classList.remove('hidden');

  const job = jobs.find((j) => j.id === jobId);
  if (job) {
    lastKnownStatus = job.status;
    $('attachDouyinInput').value = job.douyinUrl || '';
    renderJobDetail(job);
  }
  refreshHistory(jobId);
  loadSubtitlesEditor(jobId);

  if (currentSse) currentSse.close();
  currentSse = new EventSource(`/api/jobs/${encodeURIComponent(jobId)}/events`);
  currentSse.addEventListener('state', (ev) => {
    const updated = JSON.parse(ev.data);
    applyJobUpdate(updated);
    if (selectedJobId === updated.id) {
      const prevStatus = lastKnownStatus;
      lastKnownStatus = updated.status;
      if (prevStatus === 'running' && updated.status !== 'running') {
        refreshHistory(updated.id);
        loadSubtitlesEditor(updated.id);
      }
    }
  });
  currentSse.addEventListener('log', (ev) => {
    const { line } = JSON.parse(ev.data);
    const term = $('logTerminal');
    term.textContent += (term.textContent ? '\n' : '') + line;
    if ($('chkAutoScroll').checked) term.scrollTop = term.scrollHeight;
  });
  currentSse.addEventListener('progress', (ev) => {
    const prog = JSON.parse(ev.data);
    updateProgressUi(prog);
  });
}

function updateProgressUi(prog) {
  const wrap = $('renderProgressWrap');
  if (!prog || typeof prog.percent !== 'number') {
    wrap.classList.add('hidden');
    return;
  }
  wrap.classList.remove('hidden');
  $('renderProgressFill').style.width = `${Math.max(0, Math.min(100, prog.percent))}%`;
  $('renderProgressText').textContent = prog.detail || `${prog.percent}%`;
}

function renderJobDetail(job) {
  $('jobTitle').textContent = job.title;
  const stPill = $('jobStatusPill');
  stPill.textContent = STATUS_LABELS[job.status] || job.status;
  stPill.className = `status-pill st-${job.status}`;

  const isOptRunning = Boolean(job.optimizeRun && job.optimizeRun.status === 'running');
  $('jobMeta').textContent = `画幅 ${job.aspectRatio} · 引擎 ${job.model} · 目录 ${job.projectDir}`;
  $('liveBanner').textContent =
    isOptRunning && job.status !== 'running' && job.optimizeRun.message
      ? job.optimizeRun.message
      : job.currentStepLabel || '就绪';
  updateProgressUi(job.status === 'running' ? job.progress : null);

  document.querySelectorAll('.step-item').forEach((el) => {
    const s = Number(el.dataset.step);
    el.classList.remove('active', 'done');
    if (job.status === 'completed' || s < job.step) el.classList.add('done');
    else if (s === job.step) el.classList.add(job.status === 'preview_ready' && s === 2 ? 'done' : 'active');
  });

  const isRunning = job.status === 'running' || job.isLockedByMe;
  const isQueuedOrPaused = ['queued', 'paused'].includes(job.status) && !job.readonlyDemo && !job.busyWithOtherJob;

  $('btnCancelJob').classList.toggle('hidden', !isRunning);
  $('btnCancelAndRevert').classList.toggle('hidden', !isRunning || job.readonlyDemo);
  $('btnCancelJob').disabled = false;
  $('btnCancelAndRevert').disabled = false;
  $('btnCancelJob').textContent = '⏹ 停止任务';
  $('btnCancelAndRevert').textContent = '⏹ 停止并撤销本次改动';
  $('btnOpenDesktop').classList.toggle('hidden', !job.desktopDir);
  $('btnDownloadFinal').classList.toggle('hidden', !job.hasFinal && !job.hasPreview);
  $('btnDownloadFinal').textContent = job.hasFinal ? '⬇️ 下载 1080p 终版' : '⬇️ 下载预览视频';
  $('btnStartQueued').classList.toggle('hidden', !isQueuedOrPaused);

  const lockActions = isRunning || job.busyWithOtherJob || job.readonlyDemo || Boolean(job.optimizeRun && job.optimizeRun.status === 'running');
  [
    'btnRevise',
    'btnAddSfx',
    'btnFinalize',
    'btnConvertAspect',
    'btnRefreshCovers',
    'btnUsePresetAudio',
    'btnAttachDouyin',
    'btnAttachLibraryBgm',
    'attachDouyinInput',
    'attachLibraryBgmSelect',
    'attachFileInput',
    'btnAutoFixTop',
    'btnAutoFixRun',
    'autoFixHintInput',
    'btnSaveSubtitles',
    'btnSaveSubtitlesOnly',
    'btnRunVoiceover',
    'btnClearVoiceover',
    'btnAttachJobPhotos',
    'btnCleanCache',
  ].forEach((id) => {
    if ($(id)) $(id).disabled = lockActions;
  });

  $('lblAttachFile').classList.toggle('disabled', lockActions);
  $('btnAutoFixTop').classList.toggle('hidden', Boolean(job.readonlyDemo));
  $('btnAutoFixTop').classList.toggle('pulse-error', job.status === 'error');
  $('chkJobAutoFix').checked = job.autoFixEnabled !== false;
  $('chkJobAutoFix').disabled = Boolean(job.readonlyDemo);
  $('btnClearVoiceover').classList.toggle('hidden', !job.hasOriginalBgmBackup);

  const nextRatio = job.aspectRatio === '16:9' ? '9:16 竖屏' : '16:9 横屏';
  $('btnConvertAspect').textContent = `📱 一键转为 ${nextRatio} (0额度)`;

  // Video tabs & player
  $('tabPreview').disabled = !job.hasPreview;
  $('tabFinal').disabled = !job.hasFinal;
  $('tabPreview').textContent = job.hasPreview ? `15fps 预览版 (${job.previewSizeMB}MB)` : '15fps 预览版';
  $('tabFinal').textContent = job.hasFinal ? `1080p 60fps 终版 (${job.finalSizeMB}MB)` : '1080p 60fps 终版';

  if (activeVideoMode === 'final' && !job.hasFinal && job.hasPreview) activeVideoMode = 'preview';
  if (activeVideoMode === 'preview' && !job.hasPreview && job.hasFinal) activeVideoMode = 'final';
  if (job.hasFinal && !job.hasPreview) activeVideoMode = 'final';

  $('tabPreview').classList.toggle('active', activeVideoMode === 'preview' && job.hasPreview);
  $('tabFinal').classList.toggle('active', activeVideoMode === 'final' && job.hasFinal);

  const hasSelectedVideo = (activeVideoMode === 'final' && job.hasFinal) || (activeVideoMode === 'preview' && job.hasPreview);
  const videoEl = $('videoPlayer');
  if (hasSelectedVideo) {
    $('videoPlaceholder').classList.add('hidden');
    videoEl.classList.remove('hidden');
    const key = `${job.id}:${activeVideoMode}:${job.previewMtimeMs || 0}:${job.finalMtimeMs || 0}:${job.previewSizeMB}:${job.finalSizeMB}`;
    if (key !== lastLoadedVideoKey) {
      lastLoadedVideoKey = key;
      videoEl.src = `/api/jobs/${encodeURIComponent(job.id)}/video/${activeVideoMode}?t=${Date.now()}`;
    }
  } else {
    videoEl.classList.add('hidden');
    $('videoPlaceholder').classList.remove('hidden');
  }

  // Pinned Covers & Stills Gallery
  const grid = $('galleryGrid');
  const dlLinks = $('coverDownloadLinks');
  const has16x9 = (job.stills || []).some((s) => s.relPath === 'out/covers/douyin_cover_16x9.png');
  const has3x4 = (job.stills || []).some((s) => s.relPath === 'out/covers/douyin_cover_3x4.png');
  dlLinks.innerHTML = [
    has16x9 ? `<a class="btn btn-ghost btn-sm" href="/api/jobs/${encodeURIComponent(job.id)}/download/cover16x9">⬇️ 16:9 封面</a>` : '',
    has3x4 ? `<a class="btn btn-ghost btn-sm" href="/api/jobs/${encodeURIComponent(job.id)}/download/cover3x4">⬇️ 3:4 封面</a>` : '',
  ].join('');

  if (job.stills && job.stills.length > 0) {
    grid.innerHTML = job.stills
      .map(
        (st) => `
      <div class="thumb-item" data-src="/api/jobs/${encodeURIComponent(job.id)}/still/${encodeURIComponent(st.relPath)}">
        ${st.isCover ? '<span class="thumb-cover-tag">封面</span>' : ''}
        <img src="/api/jobs/${encodeURIComponent(job.id)}/still/${encodeURIComponent(st.relPath)}?v=${job.updatedAt}" loading="lazy" />
        <div class="thumb-cap">${escapeHtml(st.name)}</div>
      </div>`
      )
      .join('');
    grid.querySelectorAll('.thumb-item').forEach((card) => {
      card.addEventListener('click', () => {
        $('lightboxImg').src = card.dataset.src;
        $('lightbox').classList.remove('hidden');
      });
    });
  } else {
    grid.innerHTML = `<div class="muted">第 2 步完成自检或导出封面后将展示于此</div>`;
  }

  // Copy text
  if (job.hasCopyText && job.copyTextPreview) {
    $('copyCard').classList.remove('hidden');
    $('copyPre').textContent = job.copyTextPreview;
  } else {
    $('copyCard').classList.add('hidden');
  }

  // Logs
  const term = $('logTerminal');
  term.textContent = (job.logs || []).join('\n');
  if ($('chkAutoScroll').checked) term.scrollTop = term.scrollHeight;

  renderHistory(job);
  renderOptimizePanel(job);
}

function applyJobUpdate(updated) {
  if (!updated) return;
  const idx = jobs.findIndex((x) => x.id === updated.id);
  if (idx >= 0) jobs[idx] = updated;
  else jobs.unshift(updated);
  $('jobCount').textContent = String(jobs.length);
  renderSidebar();
  if (selectedJobId === updated.id) renderJobDetail(updated);
}

async function loadSubtitlesEditor(jobId) {
  const container = $('subtitleEditorList');
  if (!jobId || !container) return;
  try {
    const data = await api(`/api/jobs/${encodeURIComponent(jobId)}/subtitles`);
    if (selectedJobId !== jobId) return;
    loadedSubtitlesJobId = jobId;
    const fps = data.fps || 60;
    const cues = data.subtitles || [];
    container.innerHTML = cues
      .map(
        (c, idx) => `
      <div class="sub-cue-row" data-start="${c.start}" data-end="${c.end}">
        <span class="sub-cue-time">#${idx + 1} ${formatFrameTime(c.start, fps)}</span>
        <input type="text" class="sub-text-input" value="${escapeHtml(c.text)}" placeholder="字幕台词" />
        <input type="text" class="sub-accent-input" value="${escapeHtml(c.accent || '')}" placeholder="高亮金词(可选)" />
      </div>`
      )
      .join('');
    $('copyEditorArea').value = data.copyText || '';
  } catch (err) {
    if (selectedJobId !== jobId) return;
    container.innerHTML = `<div class="muted">${escapeHtml(err.message)}</div>`;
    $('copyEditorArea').value = '';
  }
}

async function saveSubtitles(rerenderPreview) {
  if (!selectedJobId) return;
  const rows = [...document.querySelectorAll('#subtitleEditorList .sub-cue-row')];
  if (rows.length === 0) return alert('当前没有可保存的字幕条目');
  const subtitles = rows.map((r) => ({
    start: Number(r.dataset.start),
    end: Number(r.dataset.end),
    text: r.querySelector('.sub-text-input').value.trim(),
    accent: r.querySelector('.sub-accent-input').value.trim(),
  }));
  try {
    const { job } = await api(`/api/jobs/${encodeURIComponent(selectedJobId)}/subtitles`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ subtitles, copyText: $('copyEditorArea').value, rerenderPreview }),
    });
    applyJobUpdate(job);
    if (!rerenderPreview) alert('已保存字幕与抖音文案！');
  } catch (err) {
    alert(err.message);
  }
}

async function refreshHistory(jobId) {
  if (!jobId) return;
  try {
    const data = await api(`/api/jobs/${encodeURIComponent(jobId)}/history`);
    if (selectedJobId !== jobId) return;
    currentHistory = { commits: data.commits || [], dirty: Boolean(data.dirty) };
    renderHistory(jobs.find((j) => j.id === jobId));
  } catch {
    currentHistory = { commits: [], dirty: false };
    renderHistory(jobs.find((j) => j.id === jobId));
  }
}

function renderHistory(job) {
  const list = $('historyList');
  if (!list) return;
  const commits = currentHistory.commits || [];
  if (commits.length === 0) {
    list.innerHTML = `<div class="muted">暂无 Git 版本存档</div>`;
    return;
  }

  const canAct = Boolean(job && !job.readonlyDemo && !job.busyWithOtherJob);
  list.innerHTML = commits
    .map((c) => {
      const showBtns = canAct && (!c.isHead || currentHistory.dirty);
      return `
      <div class="history-item">
        <div class="history-main">
          <div class="history-top">
            <span class="hash-badge">${escapeHtml(c.shortHash)}</span>
            ${c.isHead ? '<span class="head-badge">当前版本</span>' : ''}
            ${c.isHead && currentHistory.dirty ? '<span class="dirty-badge">有未保存改动</span>' : ''}
            <span class="history-date">${escapeHtml(c.date)}</span>
          </div>
          <div class="history-msg" title="${escapeHtml(c.message)}">${escapeHtml(c.message)}</div>
        </div>
        ${
          showBtns
            ? `<div class="history-actions">
                <button type="button" class="btn btn-ghost btn-sm btn-rb" data-hash="${escapeHtml(c.hash)}" data-rerender="1">⏪ 回退并刷新预览</button>
                <button type="button" class="btn btn-ghost btn-sm btn-rb" data-hash="${escapeHtml(c.hash)}" data-rerender="0">⚡ 仅恢复代码</button>
              </div>`
            : ''
        }
      </div>`;
    })
    .join('');

  list.querySelectorAll('.btn-rb').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!selectedJobId) return;
      const cur = jobs.find((j) => j.id === selectedJobId);
      const rerenderPreview = btn.dataset.rerender === '1';
      const shortHash = btn.dataset.hash.slice(0, 7);
      if (cur && (cur.status === 'running' || cur.isLockedByMe)) {
        if (!confirm(`当前任务正在运行，确定立即停止并回退到版本 ${shortHash} 吗？`)) return;
      }
      try {
        btn.disabled = true;
        const { job: updated } = await api(`/api/jobs/${encodeURIComponent(selectedJobId)}/rollback`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ commitHash: btn.dataset.hash, rerenderPreview }),
        });
        applyJobUpdate(updated);
        refreshHistory(selectedJobId);
      } catch (err) {
        alert(err.message);
      }
    });
  });
}

// Navigation & Filters
$('btnNewView').addEventListener('click', showCreateView);
$('btnLibraryView').addEventListener('click', showLibraryView);
$('jobSearchInput').addEventListener('input', renderSidebar);
$('filterPills').querySelectorAll('.filter-pill').forEach((pill) => {
  pill.addEventListener('click', () => {
    sidebarFilter = pill.dataset.filter;
    $('filterPills').querySelectorAll('.filter-pill').forEach((p) => p.classList.toggle('active', p === pill));
    renderSidebar();
  });
});

// Deck Tabs inside Job Console
$('deckTabs').querySelectorAll('.deck-tab').forEach((tab) => {
  tab.addEventListener('click', () => switchJobDeck(tab.dataset.deck));
});

// Create View Events
$('inputStylePreset').addEventListener('change', () => {
  const found = (libraryState.stylePresets || []).find((p) => p.id === $('inputStylePreset').value);
  $('stylePresetDesc').textContent = found ? found.desc : '';
});

document.querySelectorAll('.chip[data-preset]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const p = PRESETS[btn.dataset.preset];
    $('inputTitle').value = p.title;
    $('inputTopic').value = p.topic;
    $('inputDouyinUrl').value = p.douyinUrl;
  });
});

document.querySelectorAll('input[name="audioSource"]').forEach((r) => {
  r.addEventListener('change', () => {
    const val = document.querySelector('input[name="audioSource"]:checked').value;
    $('uploadDropzone').classList.toggle('hidden', val !== 'upload');
    $('libraryBgmPicker').classList.toggle('hidden', val !== 'library');
  });
});

$('fileInput').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  $('uploadStatus').textContent = `正在上传 ${file.name}...`;
  try {
    uploadedRef = await uploadBinary('/api/upload', file);
    $('uploadStatus').textContent = `✅ 已就绪: ${uploadedRef.filename} (${uploadedRef.sizeMB} MB)`;
  } catch (err) {
    $('uploadStatus').textContent = `❌ 上传失败: ${err.message}`;
  }
});

function gatherCreateOptions() {
  const audioSource = document.querySelector('input[name="audioSource"]:checked').value;
  const refIds = [...document.querySelectorAll('input[name="createRefImg"]:checked')].map((el) => el.value);
  return {
    douyinUrl: $('inputDouyinUrl').value,
    audioSource,
    uploadPath: uploadedRef?.filePath || '',
    bgmLibraryId: $('createLibraryBgmSelect').value || '',
    stylePreset: $('inputStylePreset').value || 'editorial_gold',
    referenceImageIds: refIds,
    aspectRatio: $('inputAspect').value,
    targetDurationSec: Number($('inputDuration').value),
    engineMode: $('inputEngineMode') ? $('inputEngineMode').value : 'universal',
    model: $('inputModel').value,
    autoFinalize: $('inputMode').value === 'auto',
    autoFixEnabled: $('chkCreateAutoFix').checked,
    queueIfBusy: true,
  };
}

$('createForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const opts = gatherCreateOptions();
  if (opts.audioSource === 'upload' && !opts.uploadPath) {
    return alert('请先上传一个本地参考视频或音频文件！');
  }
  try {
    $('btnStartJob').disabled = true;
    const { job } = await api('/api/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...opts,
        title: $('inputTitle').value,
        topic: $('inputTopic').value,
      }),
    });
    jobs.unshift(job);
    $('jobCount').textContent = String(jobs.length);
    selectJob(job.id);
  } catch (err) {
    alert(err.message);
  } finally {
    $('btnStartJob').disabled = false;
  }
});

$('btnSubmitBatch').addEventListener('click', async () => {
  const lines = $('batchTextarea')
    .value.split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return alert('请先输入至少一行批量选题');
  const items = lines.map((line) => {
    const sepIdx = line.indexOf('|') >= 0 ? line.indexOf('|') : line.indexOf('｜');
    if (sepIdx > 0) {
      return { title: line.slice(0, sepIdx).trim(), topic: line.slice(sepIdx + 1).trim() };
    }
    return { title: '', topic: line };
  });
  try {
    $('btnSubmitBatch').disabled = true;
    const { jobs: created } = await api('/api/jobs/batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items, sharedOptions: gatherCreateOptions() }),
    });
    $('batchTextarea').value = '';
    await loadJobs(false);
    if (created[0]) selectJob(created[0].id);
  } catch (err) {
    alert(err.message);
  } finally {
    $('btnSubmitBatch').disabled = false;
  }
});

// Library Upload Events
$('libBgmInput').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  try {
    await uploadBinary('/api/library/bgm', file, {
      'X-Title': encodeURIComponent($('libBgmTitle').value.trim()),
    });
    $('libBgmTitle').value = '';
    await loadLibrary();
  } catch (err) {
    alert(err.message);
  }
});

$('libImageInput').addEventListener('change', async (e) => {
  const files = [...(e.target.files || [])];
  e.target.value = '';
  if (files.length === 0) return;
  try {
    const baseTag = $('libImageTag').value.trim();
    for (let i = 0; i < files.length; i++) {
      const tag = baseTag ? (files.length > 1 ? `${baseTag}_${i + 1}` : baseTag) : '';
      await uploadBinary('/api/library/images', files[i], {
        'X-Tag': encodeURIComponent(tag),
      });
    }
    $('libImageTag').value = '';
    await loadLibrary();
  } catch (err) {
    alert(err.message);
  }
});

// Job Console Actions
$('tabPreview').addEventListener('click', () => {
  activeVideoMode = 'preview';
  const cur = jobs.find((j) => j.id === selectedJobId);
  if (cur) renderJobDetail(cur);
});
$('tabFinal').addEventListener('click', () => {
  activeVideoMode = 'final';
  const cur = jobs.find((j) => j.id === selectedJobId);
  if (cur) renderJobDetail(cur);
});

$('btnRevise').addEventListener('click', async () => {
  const feedback = $('reviseInput').value.trim();
  if (!feedback) return alert('请先输入修改意见');
  try {
    const { job } = await api(`/api/jobs/${encodeURIComponent(selectedJobId)}/revise`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ feedback }),
    });
    $('reviseInput').value = '';
    applyJobUpdate(job);
  } catch (err) {
    alert(err.message);
  }
});

$('btnReviseByDiag').addEventListener('click', () => {
  const job = jobs.find((j) => j.id === selectedJobId);
  if (!job) return;
  const diag = job.lastDiagnosis || (job.optimizeRun && job.optimizeRun.lastDiagnosis);
  if (!diag) return alert('还没有诊断结果：请先点上面的「🧪 只诊断打分」，或在抖音工作台点「AI 爆款诊断 & 3秒钩子」');
  reviseJobFromDiagnosis(job.id, diag);
});

$('btnRunOptimize').addEventListener('click', () => {
  if (!selectedJobId) return alert('请先选择一个视频任务');
  const job = jobs.find((j) => j.id === selectedJobId);
  startOptimizeForJob(selectedJobId, {
    targetScore: Number($('optTargetScore').value),
    maxRounds: Number($('optMaxRounds').value),
    seedDiagnosis: job?.lastDiagnosis || null,
  });
});

$('btnStopOptimize').addEventListener('click', async () => {
  if (!selectedJobId) return;
  try {
    const { job } = await api(`/api/jobs/${encodeURIComponent(selectedJobId)}/auto-optimize/cancel`, { method: 'POST' });
    applyJobUpdate(job);
  } catch (err) {
    alert(err.message);
  }
});

$('btnDiagnoseOnly').addEventListener('click', () => {
  if (!selectedJobId) return alert('请先选择一个视频任务');
  diagnoseJob(selectedJobId);
});

$('btnAddSfx').addEventListener('click', async () => {
  try {
    const { job } = await api(`/api/jobs/${encodeURIComponent(selectedJobId)}/sfx`, { method: 'POST' });
    applyJobUpdate(job);
  } catch (err) {
    alert(err.message);
  }
});

$('btnFinalize').addEventListener('click', async () => {
  try {
    activeVideoMode = 'final';
    const { job } = await api(`/api/jobs/${encodeURIComponent(selectedJobId)}/finalize`, { method: 'POST' });
    applyJobUpdate(job);
  } catch (err) {
    alert(err.message);
  }
});

$('btnConvertAspect').addEventListener('click', async () => {
  const cur = jobs.find((j) => j.id === selectedJobId);
  if (!cur) return;
  const targetAspect = cur.aspectRatio === '16:9' ? '9:16' : '16:9';
  if (!confirm(`确定要将当前工程一键转制为 ${targetAspect} 画幅并重新生成预览吗？`)) return;
  try {
    const { job } = await api(`/api/jobs/${encodeURIComponent(selectedJobId)}/convert-aspect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetAspect }),
    });
    applyJobUpdate(job);
  } catch (err) {
    alert(err.message);
  }
});

$('btnRefreshCovers').addEventListener('click', async () => {
  try {
    const { job } = await api(`/api/jobs/${encodeURIComponent(selectedJobId)}/refresh-covers`, { method: 'POST' });
    applyJobUpdate(job);
  } catch (err) {
    alert(err.message);
  }
});

$('btnReloadSubtitles').addEventListener('click', () => loadSubtitlesEditor(selectedJobId));
$('btnSaveSubtitles').addEventListener('click', () => saveSubtitles(true));
$('btnSaveSubtitlesOnly').addEventListener('click', () => saveSubtitles(false));

async function submitAttachAudio(payload) {
  if (!selectedJobId) return;
  const keepVisuals = $('chkKeepVisuals').checked;
  const { job } = await api(`/api/jobs/${encodeURIComponent(selectedJobId)}/attach-audio`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...payload, keepVisuals }),
  });
  applyJobUpdate(job);
}

$('btnAttachDouyin').addEventListener('click', async () => {
  const douyinUrl = $('attachDouyinInput').value.trim();
  if (!douyinUrl) return alert('请先粘贴新的抖音参考链接或分享口令');
  try {
    await submitAttachAudio({ audioSource: 'douyin_url', douyinUrl });
  } catch (err) {
    alert(err.message);
  }
});

$('btnAttachLibraryBgm').addEventListener('click', async () => {
  const bgmLibraryId = $('attachLibraryBgmSelect').value;
  if (!bgmLibraryId) return alert('请先从曲库选择一首音乐');
  try {
    await submitAttachAudio({ audioSource: 'library', bgmLibraryId });
  } catch (err) {
    alert(err.message);
  }
});

$('btnUsePresetAudio').addEventListener('click', async () => {
  try {
    await submitAttachAudio({ audioSource: 'preset' });
  } catch (err) {
    alert(err.message);
  }
});

$('attachFileInput').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file || !selectedJobId) return;
  try {
    const up = await uploadBinary('/api/upload', file);
    await submitAttachAudio({ audioSource: 'upload', uploadPath: up.filePath });
  } catch (err) {
    alert(err.message);
  }
});

$('btnRunVoiceover').addEventListener('click', async () => {
  if (!selectedJobId) return;
  try {
    const { job } = await api(`/api/jobs/${encodeURIComponent(selectedJobId)}/voiceover`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        voice: $('voiceSelect').value,
        rate: $('voiceRate').value,
        bgmDuckLevel: Number($('voiceDuck').value),
      }),
    });
    applyJobUpdate(job);
  } catch (err) {
    alert(err.message);
  }
});

$('btnClearVoiceover').addEventListener('click', async () => {
  if (!selectedJobId) return;
  if (!confirm('确认清除 AI 旁白并恢复原始纯音乐 BGM 吗？')) return;
  try {
    const { job } = await api(`/api/jobs/${encodeURIComponent(selectedJobId)}/voiceover/clear`, {
      method: 'POST',
    });
    applyJobUpdate(job);
  } catch (err) {
    alert(err.message);
  }
});

$('btnAttachJobPhotos').addEventListener('click', async () => {
  const imageIds = [...document.querySelectorAll('input[name="jobRefImg"]:checked')].map((el) => el.value);
  if (imageIds.length === 0) return alert('请先勾选至少 1 张素材库照片');
  try {
    const res = await api(`/api/jobs/${encodeURIComponent(selectedJobId)}/attach-images`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ imageIds }),
    });
    applyJobUpdate(res.job);
    alert(`已导入 ${res.copied.length} 张参考图到工程目录！`);
  } catch (err) {
    alert(err.message);
  }
});

$('btnCleanCache').addEventListener('click', async () => {
  if (!selectedJobId) return;
  try {
    const res = await api(`/api/jobs/${encodeURIComponent(selectedJobId)}/clean-cache`, { method: 'POST' });
    if (res.job) applyJobUpdate(res.job);
    alert(`缓存清理完毕，释放 ${res.freedMB} MB 空间！`);
  } catch (err) {
    alert(err.message);
  }
});

async function performCancel(revertToHead) {
  if (!selectedJobId) return;
  $('btnCancelJob').disabled = true;
  $('btnCancelAndRevert').disabled = true;
  $('btnCancelJob').textContent = '正在强制停止...';
  $('btnCancelAndRevert').textContent = '正在强制停止...';
  try {
    const { job } = await api(`/api/jobs/${encodeURIComponent(selectedJobId)}/cancel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ revertToHead }),
    });
    applyJobUpdate(job);
    refreshHistory(selectedJobId);
  } catch (err) {
    alert(err.message);
    $('btnCancelJob').disabled = false;
    $('btnCancelAndRevert').disabled = false;
  }
}

$('btnCancelJob').addEventListener('click', () => performCancel(false));
$('btnCancelAndRevert').addEventListener('click', () => performCancel(true));
$('btnRefreshHistory').addEventListener('click', () => refreshHistory(selectedJobId));

$('btnStartQueued').addEventListener('click', async () => {
  if (!selectedJobId) return;
  try {
    const { job } = await api(`/api/jobs/${encodeURIComponent(selectedJobId)}/start`, { method: 'POST' });
    applyJobUpdate(job);
  } catch (err) {
    alert(err.message);
  }
});

async function triggerAutoFix(userHint = '') {
  if (!selectedJobId) return;
  try {
    const { job } = await api(`/api/jobs/${encodeURIComponent(selectedJobId)}/auto-fix`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userHint, autoContinue: true }),
    });
    if (!userHint) $('autoFixHintInput').value = '';
    applyJobUpdate(job);
  } catch (err) {
    alert(err.message);
  }
}

$('btnAutoFixTop').addEventListener('click', () => triggerAutoFix($('autoFixHintInput').value.trim()));
$('btnAutoFixRun').addEventListener('click', () => triggerAutoFix($('autoFixHintInput').value.trim()));

$('chkJobAutoFix').addEventListener('change', async () => {
  if (!selectedJobId) return;
  try {
    const { job } = await api(`/api/jobs/${encodeURIComponent(selectedJobId)}/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ autoFixEnabled: $('chkJobAutoFix').checked }),
    });
    applyJobUpdate(job);
  } catch (err) {
    alert(err.message);
  }
});

$('btnDownloadFinal').addEventListener('click', () => {
  const cur = jobs.find((j) => j.id === selectedJobId);
  if (!cur) return;
  const kind = cur.hasFinal ? 'final' : 'preview';
  window.location.href = `/api/jobs/${encodeURIComponent(selectedJobId)}/download/${kind}`;
});

$('btnDownloadCopy').addEventListener('click', () => {
  if (!selectedJobId) return;
  window.location.href = `/api/jobs/${encodeURIComponent(selectedJobId)}/download/copy`;
});

$('btnOpenProject').addEventListener('click', () => {
  if (!selectedJobId) return;
  api(`/api/jobs/${encodeURIComponent(selectedJobId)}/open-folder`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ target: 'project' }),
  }).catch((err) => alert(err.message));
});

$('btnOpenDesktop').addEventListener('click', () => {
  if (!selectedJobId) return;
  api(`/api/jobs/${encodeURIComponent(selectedJobId)}/open-folder`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ target: 'desktop' }),
  }).catch((err) => alert(err.message));
});

$('btnCopyText').addEventListener('click', async () => {
  await navigator.clipboard.writeText($('copyPre').textContent);
  $('btnCopyText').textContent = '✅ 已复制';
  setTimeout(() => ($('btnCopyText').textContent = '📋 一键复制'), 1500);
});

$('lightbox').addEventListener('click', () => $('lightbox').classList.add('hidden'));

// ── Douyin Account & Operations Workbench ──
let douyinState = { accounts: [], activeAction: null, logs: [] };
let selectedDouyinId = null;
let selectedMindmapId = null;
let selectedCarouselId = null;
let douyinSse = null;
let customCoverUploadPath = '';

const DY_AUTH_LABELS = {
  authorized: '已授权登录',
  expired: '登录已过期',
  unverified: '待扫码授权',
};

function switchDyDeck(target) {
  $('dyDeckTabs').querySelectorAll('.deck-tab').forEach((t) => t.classList.toggle('active', t.dataset.dydeck === target));
  ['dyTabPublish', 'dyTabProfile', 'dyTabMindmap', 'dyTabOps', 'dyTabHistory'].forEach((id) => {
    $(id).classList.toggle('hidden', id !== target);
  });
}

function initDouyinWorkbench() {
  renderDouyinJobSelect();
  if (!douyinSse) {
    douyinSse = new EventSource('/api/douyin/events');
    douyinSse.addEventListener('state', (ev) => {
      douyinState = JSON.parse(ev.data);
      renderDouyinState();
    });
    douyinSse.addEventListener('log', (ev) => {
      const { line } = JSON.parse(ev.data);
      const term = $('dyLogTerminal');
      term.textContent += (term.textContent ? '\n' : '') + line;
      term.scrollTop = term.scrollHeight;
    });
  } else {
    api('/api/douyin/accounts')
      .then((snap) => {
        douyinState = snap;
        renderDouyinState();
      })
      .catch(() => {});
  }
}

function getSelectedDouyinAccount() {
  const list = douyinState.accounts || [];
  if (list.length === 0) return null;
  return list.find((a) => a.id === selectedDouyinId) || list[0];
}

function renderDouyinJobSelect() {
  const sel = $('dyJobSelect');
  if (sel) {
    const readyJobs = jobs.filter((j) => j.hasFinal || j.hasPreview);
    sel.innerHTML =
      readyJobs.length > 0
        ? readyJobs
            .map(
              (j) =>
                `<option value="${escapeHtml(j.id)}">${escapeHtml(j.title)} (${j.hasFinal ? '1080p终版' : '15fps预览'} · ${j.aspectRatio})</option>`
            )
            .join('')
        : '<option value="">暂无已渲染成片的视频工程</option>';
    populateFromSelectedJob();
  }

  const mmSel = $('dyMmJobSelect');
  if (mmSel) {
    const prev = mmSel.value;
    mmSel.innerHTML = [
      '<option value="">（不关联视频 · 手动输入主题）</option>',
      ...jobs.map((j) => `<option value="${escapeHtml(j.id)}">${escapeHtml(j.title)} (${j.aspectRatio})</option>`),
    ].join('');
    if (prev && [...mmSel.options].some((o) => o.value === prev)) {
      mmSel.value = prev;
    } else if (jobs[0]) {
      mmSel.value = jobs[0].id;
      syncMindmapInputsFromJob(jobs[0].id);
    }
  }
}

function syncMindmapInputsFromJob(jobId) {
  const job = jobs.find((j) => j.id === jobId);
  if (!job) return;
  $('dyMmCustomTitle').value = job.title || '';
  $('dyMmCustomTopic').value = job.topic || '';
}

function populateFromSelectedJob() {
  const jobId = $('dyJobSelect')?.value;
  const job = jobs.find((j) => j.id === jobId);
  const img = $('dyCoverPreviewImg');
  const empty = $('dyCoverEmpty');

  if (!job) {
    img.classList.add('hidden');
    empty.classList.remove('hidden');
    return;
  }

  $('dyPostTitle').value = (job.title || '').slice(0, 30);
  $('dyTitleCount').textContent = `(${$('dyPostTitle').value.length}/30)`;
  if (job.copyTextPreview && !$('dyPostCaption').dataset.edited) {
    $('dyPostCaption').value = job.copyTextPreview.split('\n').slice(0, 6).join('\n').trim();
  }
  updateCoverPreview(job);
}

function updateCoverPreview(job) {
  const choice = $('dyCoverChoice').value;
  $('dyCustomCoverInput').classList.toggle('hidden', choice !== 'custom');
  const img = $('dyCoverPreviewImg');
  const empty = $('dyCoverEmpty');
  if (!job || choice === 'custom') {
    if (choice !== 'custom') {
      img.classList.add('hidden');
      empty.classList.remove('hidden');
    }
    return;
  }
  const rel = choice === '16x9' ? 'out/covers/douyin_cover_16x9.png' : 'out/covers/douyin_cover_3x4.png';
  const hasRel = (job.stills || []).some((s) => s.relPath === rel) || (job.stills || []).find((s) => s.isCover);
  if (hasRel) {
    const usedRel = typeof hasRel === 'object' ? hasRel.relPath : rel;
    img.src = `/api/jobs/${encodeURIComponent(job.id)}/still/${encodeURIComponent(usedRel)}?t=${Date.now()}`;
    img.classList.remove('hidden');
    empty.classList.add('hidden');
  } else {
    img.classList.add('hidden');
    empty.classList.remove('hidden');
  }
}

function renderDouyinState() {
  const accounts = douyinState.accounts || [];
  const acc = getSelectedDouyinAccount();
  if (acc) selectedDouyinId = acc.id;

  const sel = $('dyAccountSelect');
  sel.innerHTML =
    accounts.length > 0
      ? accounts.map((a) => `<option value="${escapeHtml(a.id)}">${escapeHtml(a.nickname)} (@${escapeHtml(a.douyinId)})</option>`).join('')
      : '<option value="">暂未添加账号</option>';
  if (acc) sel.value = acc.id;

  $('dyEmptyHint').classList.toggle('hidden', accounts.length > 0);
  $('dyMainBody').classList.toggle('hidden', accounts.length === 0);

  const busy = Boolean(douyinState.activeAction);
  const act = douyinState.activeAction;
  const optimizeRunning = jobs.some((j) => j && j.optimizeRun && j.optimizeRun.status === 'running');
  $('btnDyCancel').classList.toggle('hidden', !busy);
  [
    'btnDyLogin',
    'btnDySync',
    'btnDyDeleteAccount',
    'btnDyPublish',
    'btnDyAiCaption',
    'btnDyAiDiagnose',
    'btnDyAiNicknames',
    'btnDySaveProfile',
    'btnDyAiProfile',
    'btnDyRenderBanner',
    'btnDyRenderAvatar',
    'btnDyOpenProfile',
    'btnDyGenMindmap',
    'btnDyGenCarousel',
    'btnDyRerenderMm',
    'btnDySaveRerenderMm',
    'btnDyDelMm',
    'btnDyDelCar',
    'btnDyAiOpsPlan',
    'btnDyAiReview',
  ].forEach((id) => {
    if ($(id)) $(id).disabled = !acc || busy || optimizeRunning;
  });

  const showQrPanel = Boolean(acc && act && act.accountId === acc.id && act.type === '扫码登录授权');
  $('dyQrPanel').classList.toggle('hidden', !showQrPanel);
  if (showQrPanel) {
    if (act.qrUpdatedAt) {
      $('dyQrImg').src = `/api/douyin/accounts/${encodeURIComponent(acc.id)}/login-qr?t=${act.qrUpdatedAt}`;
      $('dyQrImg').classList.remove('hidden');
      $('dyQrWait').classList.add('hidden');
    } else {
      $('dyQrImg').classList.add('hidden');
      $('dyQrWait').classList.remove('hidden');
    }
  }

  if (!acc) return;

  const badge = $('dyAuthBadge');
  badge.textContent = DY_AUTH_LABELS[acc.authStatus] || acc.authStatus;
  badge.className = `status-pill ${acc.authStatus === 'authorized' ? 'st-completed' : 'st-error'}`;

  const m = acc.metrics || {};
  $('dyMetricsPills').innerHTML = [
    `<span class="pill pill-muted">赛道：${escapeHtml(acc.niche)}</span>`,
    `<span class="pill pill-ok">粉丝：${escapeHtml(m.followersLabel || '-')}</span>`,
    `<span class="pill pill-muted">获赞：${escapeHtml(m.likesLabel || '-')}</span>`,
    `<span class="pill pill-muted">作品：${escapeHtml(m.worksLabel || '-')}</span>`,
  ].join('');

  // Diagnosis Lab
  const dyDiagJob = jobs.find((j) => j.id === ($('dyJobSelect') && $('dyJobSelect').value));
  renderDiagnosisBox((dyDiagJob && dyDiagJob.lastDiagnosis) || acc.lastDiagnosis);

  // Profile fields & Nickname Lab & Avatar
  $('dyProfNickname').value = acc.nickname || '';
  $('dyProfBio').value = acc.bio || '';
  $('dyProfBannerHeadline').value = acc.bannerTagline || '';
  $('dyProfBannerSubline').value = acc.bannerSubline || '';
  $('dyProfBannerCta').value = acc.bannerCta || '✦ 点击「关注」追更全集 · 评论区领高清思维导图 ✦';
  $('dyProfBannerStyle').value = acc.bannerStyle || 'editorial_gold';

  renderNicknameIdeas(acc);

  const hasBanner = Boolean(acc.bannerImagePath);
  $('btnDyDownloadBanner').classList.toggle('hidden', !hasBanner);
  if (hasBanner) {
    $('dyBannerPreviewImg').src = `/api/douyin/accounts/${encodeURIComponent(acc.id)}/banner?t=${acc.bannerUpdatedAt || Date.now()}`;
    $('dyBannerPreviewImg').classList.remove('hidden');
    $('dyBannerEmpty').classList.add('hidden');
  } else {
    $('dyBannerPreviewImg').classList.add('hidden');
    $('dyBannerEmpty').classList.remove('hidden');
  }

  const hasAvatar = Boolean(acc.avatarImagePath);
  $('btnDyDownloadAvatar').classList.toggle('hidden', !hasAvatar);
  if (hasAvatar) {
    $('dyAvatarPreviewImg').src = `/api/douyin/accounts/${encodeURIComponent(acc.id)}/avatar?t=${acc.avatarUpdatedAt || Date.now()}`;
    $('dyAvatarPreviewImg').classList.remove('hidden');
    $('dyAvatarEmpty').classList.add('hidden');
  } else {
    $('dyAvatarPreviewImg').classList.add('hidden');
    $('dyAvatarEmpty').classList.remove('hidden');
  }

  // Mind Maps & Carousels
  renderMindmapsSection(acc);
  renderCarouselsSection(acc);

  // Ops Strategy & Calendar
  const ops = acc.opsPlan || {};
  $('dyOpsStrategy').textContent = ops.strategySummary || '点击上方按钮，AI 将结合您的赛道生成长期涨粉路线图、选题日历与高转化评论话术。';
  const cal = ops.calendar || [];
  $('dyCalendarList').innerHTML =
    cal.length > 0
      ? cal
          .map(
            (c) => `
          <div class="dy-cal-item">
            <div class="dy-cal-top">
              <span class="dy-cal-title">${escapeHtml(c.day)} · ${escapeHtml(c.title)}</span>
              <div style="display:flex; gap:6px; align-items:center;">
                <span class="pill pill-muted">${escapeHtml(c.publishTime || '19:30')}</span>
                <button type="button" class="btn btn-ghost btn-sm btn-cal-mindmap" data-title="${escapeHtml(c.title)}" data-topic="${escapeHtml(c.topic)}">🧠 导图</button>
                ${
                  c.status === 'in_production' && c.jobId
                    ? `<button type="button" class="btn btn-emerald btn-sm btn-jump-job" data-job="${escapeHtml(c.jobId)}">👁️ 查看制作进度</button>`
                    : `<button type="button" class="btn btn-primary btn-sm btn-to-factory" data-calid="${escapeHtml(c.id)}">🎬 一键送入视频工厂</button>`
                }
              </div>
            </div>
            <div class="muted">${escapeHtml(c.topic)}</div>
            ${c.hook ? `<div class="dy-cal-hook">开场钩子：${escapeHtml(c.hook)}</div>` : ''}
          </div>`
          )
          .join('')
      : '<div class="muted">暂无排期选题，请先点击「🧠 AI 制定涨粉策略与排期」</div>';

  $('dyCalendarList').querySelectorAll('.btn-cal-mindmap').forEach((btn) => {
    btn.addEventListener('click', () => {
      $('dyMmJobSelect').value = '';
      $('dyMmCustomTitle').value = btn.dataset.title || '';
      $('dyMmCustomTopic').value = btn.dataset.topic || '';
      switchDyDeck('dyTabMindmap');
    });
  });

  $('dyCalendarList').querySelectorAll('.btn-to-factory').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        btn.disabled = true;
        const { job } = await api(
          `/api/douyin/accounts/${encodeURIComponent(acc.id)}/calendar/${encodeURIComponent(btn.dataset.calid)}/to-factory`,
          { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ aspectRatio: '9:16' }) }
        );
        await loadJobs(false);
        renderDouyinJobSelect();
        alert(`已将选题《${job.title}》送入视频工厂排队制作！可在左侧任务列表查看进度。`);
      } catch (err) {
        alert(err.message);
      } finally {
        btn.disabled = false;
      }
    });
  });

  $('dyCalendarList').querySelectorAll('.btn-jump-job').forEach((btn) => {
    btn.addEventListener('click', () => selectJob(btn.dataset.job));
  });

  const scripts = [...(ops.pinnedCommentTemplates || []).map((s) => ({ type: '置顶评论', text: s })), ...(ops.replyScripts || []).map((s) => ({ type: '粉丝回复', text: s }))];
  $('dyScriptsList').innerHTML =
    scripts.length > 0
      ? scripts
          .map(
            (s) => `
          <div class="dy-script-item" style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
            <div><span class="hash-badge">${escapeHtml(s.type)}</span> <span style="font-size:12.5px;">${escapeHtml(s.text)}</span></div>
            <button type="button" class="btn btn-ghost btn-sm btn-copy-script" data-text="${escapeHtml(s.text)}">📋 复制</button>
          </div>`
          )
          .join('')
      : '<div class="muted">生成运营方案后自动出现高转化话术</div>';

  $('dyScriptsList').querySelectorAll('.btn-copy-script').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await navigator.clipboard.writeText(btn.dataset.text);
      btn.textContent = '✅ 已复制';
      setTimeout(() => (btn.textContent = '📋 复制'), 1200);
    });
  });

  // History & Review
  const rev = acc.lastReview;
  if (rev && rev.reviewSummary) {
    $('dyReviewBox').classList.remove('hidden');
    $('dyReviewBox').textContent = `复盘结论：${rev.reviewSummary}`;
  } else {
    $('dyReviewBox').classList.add('hidden');
  }

  const hist = acc.publishHistory || [];
  $('dyHistoryList').innerHTML =
    hist.length > 0
      ? hist
          .map(
            (h) => `
          <div class="dy-hist-item" data-recid="${escapeHtml(h.id)}">
            <div class="dy-cal-top">
              <span class="dy-cal-title">${escapeHtml(h.title)}</span>
              <span class="pill pill-muted">${escapeHtml(h.status)} · ${escapeHtml((h.publishedAt || '').slice(0, 16).replace('T', ' '))}</span>
            </div>
            <div class="dy-hist-metrics">
              <label>播放 <input type="number" class="hm-views" value="${Number(h.views) || 0}" /></label>
              <label>点赞 <input type="number" class="hm-likes" value="${Number(h.likes) || 0}" /></label>
              <label>评论 <input type="number" class="hm-comments" value="${Number(h.comments) || 0}" /></label>
              <button type="button" class="btn btn-ghost btn-sm btn-save-metrics">💾 保存数据</button>
            </div>
          </div>`
          )
          .join('')
      : '<div class="muted">暂无推送发布记录</div>';

  $('dyHistoryList').querySelectorAll('.btn-save-metrics').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const row = btn.closest('.dy-hist-item');
      try {
        await api(`/api/douyin/accounts/${encodeURIComponent(acc.id)}/history/${encodeURIComponent(row.dataset.recid)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            views: Number(row.querySelector('.hm-views').value),
            likes: Number(row.querySelector('.hm-likes').value),
            comments: Number(row.querySelector('.hm-comments').value),
          }),
        });
        btn.textContent = '✅ 已存';
        setTimeout(() => (btn.textContent = '💾 保存数据'), 1200);
      } catch (err) {
        alert(err.message);
      }
    });
  });

  // Logs
  const term = $('dyLogTerminal');
  term.textContent = (douyinState.logs || []).join('\n');
  term.scrollTop = term.scrollHeight;
}

function renderDiagReport(container, diag, job, opts = {}) {
  if (!container) return;
  if (!diag || typeof diag.overallScore !== 'number') {
    container.classList.add('hidden');
    container.innerHTML = '';
    return;
  }
  container.classList.remove('hidden');
  const isV2 = typeof diag.visualScore === 'number' || typeof diag.beatScore === 'number';
  const dims = isV2
    ? [
        ['黄金3秒', diag.hookScore],
        ['多动画审美', diag.visualScore],
        ['精准卡点', diag.beatScore],
        ['情绪余韵', diag.emotionScore],
        ['干货共鸣', diag.saveScore],
      ]
    : [
        ['黄金3秒', diag.hookScore],
        ['情绪张力', diag.emotionScore],
        ['收藏价值', diag.saveScore],
        ['评论争议', diag.commentScore],
        ['转粉转化', diag.followScore],
      ];
  const warns = (diag.warnings || []).map((w) => `<div class="dy-diag-warn">⚠️ ${escapeHtml(w)}</div>`).join('');
  const caps = (diag.scoreCaps || []).map((c) => `<div class="opt-cap-note">⛔ ${escapeHtml(c)}</div>`).join('');
  const audit = diag.audit || {};
  const auditBits = [];
  if (audit.hookText) auditBits.push(`前3秒字幕「${audit.hookText}」（${audit.hookLen || 0} 字）`);
  if (audit.firstSceneHeadline) auditBits.push(`前3秒画面大字「${audit.firstSceneHeadline}」`);
  if (audit.isUniversal) {
    auditBits.push(
      `多动画：${audit.uniquePropCount || 0} 种道具 · ${audit.uniqueMoodCount || 1} 种光影氛围${
        audit.adjacentPropRepeats ? `（${audit.adjacentPropRepeats} 处相邻重复）` : ''
      }`
    );
  } else if (audit.sceneCount) {
    auditBits.push(`画面：${audit.sceneCount} 幕 · ${audit.uniqueMoodCount || 1} 种氛围`);
  }
  if (audit.beatSyncAvailable && typeof audit.beatHitRate === 'number') {
    auditBits.push(
      `卡点命中率：${audit.beatHitRate}%（主高潮 ${audit.majorDropsHit ?? 0}/${audit.majorDropsTotal ?? 0}）${
        audit.maxSceneSec ? ` · 最长单幕 ${audit.maxSceneSec}s` : ''
      }`
    );
  }
  if (typeof audit.hasCheapFollowCta === 'boolean') {
    auditBits.push(`结尾质感：${audit.hasCheapFollowCta ? '⚠️ 含关注/领取推销话术' : '✅ 干净电影感'}`);
  }
  if (typeof audit.hasReversal === 'boolean') {
    auditBits.push(
      `中段反转：${audit.hasReversal ? '有' : '无'}｜干货心法：${audit.hasSaveCta ? '有' : '无'}${
        !isV2 && typeof audit.hasFollowCta === 'boolean' ? `｜关注理由：${audit.hasFollowCta ? '有' : '无'}` : ''
      }`
    );
  }
  const auditLine = auditBits.length ? `<div class="muted" style="font-size:11.5px;">🔎 客观审计：${escapeHtml(auditBits.join('；'))}</div>` : '';
  const aestheticAdvice = [
    diag.visualAdvice ? `<div class="muted" style="font-size:11.5px;">🎨 动画审美建议：${escapeHtml(diag.visualAdvice)}</div>` : '',
    diag.beatAdvice ? `<div class="muted" style="font-size:11.5px;">🥁 卡点节奏建议：${escapeHtml(diag.beatAdvice)}</div>` : '',
  ]
    .filter(Boolean)
    .join('');
  const reviews = (diag.reviewNotes || [])
    .map(
      (r) =>
        `<div class="dy-diag-warn" style="background:rgba(56,211,153,0.08);border-left-color:var(--emerald);color:#d1fae5;">${
          r.fixed ? '✅ 已修复' : '❌ 未修复'
        }：${escapeHtml(r.issue || '')}${r.evidence ? `<span class="muted">（${escapeHtml(r.evidence)}）</span>` : ''}</div>`
    )
    .join('');
  const titles = (diag.titleVariants || [])
    .map(
      (t) => `
      <div class="dy-diag-chip">
        <span>${escapeHtml(t)}</span>
        ${opts.publish ? `<button type="button" class="btn btn-primary btn-sm btn-use-diag-title" data-title="${escapeHtml(t)}">✅ 填入标题</button>` : ''}
      </div>`
    )
    .join('');
  const hooks = (diag.hookVariants || [])
    .map(
      (h) => `
      <div class="dy-diag-chip">
        <span>🎬 ${escapeHtml(h)}</span>
        <button type="button" class="btn btn-ghost btn-sm btn-copy-diag" data-text="${escapeHtml(h)}">📋 复制</button>
      </div>`
    )
    .join('');
  const endingQuoteHtml = diag.endingQuote
    ? `<div class="dy-diag-chip">
        <span>🎞️ ${escapeHtml(diag.endingQuote)}</span>
        <button type="button" class="btn btn-ghost btn-sm btn-copy-diag" data-text="${escapeHtml(diag.endingQuote)}">📋 复制</button>
      </div>`
    : '';
  const comments = (diag.pinnedComments || [])
    .map(
      (c) => `
      <div class="dy-diag-chip">
        <span>💬 ${escapeHtml(c)}</span>
        <button type="button" class="btn btn-ghost btn-sm btn-copy-diag" data-text="${escapeHtml(c)}">📋 复制</button>
      </div>`
    )
    .join('');
  const canAct = Boolean(job && !job.readonlyDemo && diag.jobId === job.id);
  const actions = canAct
    ? `<div class="opt-diag-actions">
        <button type="button" class="btn btn-amber btn-sm btn-diag-optimize">🎯 用这份诊断自动优化到高分</button>
        <button type="button" class="btn btn-secondary btn-sm btn-diag-revise">✏️ 按这份诊断改一次</button>
      </div>`
    : diag.jobId
      ? `<div class="muted" style="font-size:11.5px;">该诊断关联的视频工程当前不可改片（只读或已删除）。</div>`
      : '';

  container.innerHTML = `
    <div class="dy-diag-head">
      <span class="audio-swap-title">🧪 爆款与视听审美诊断报告 · 《${escapeHtml(diag.title || '当前作品')}》</span>
      <span class="dy-diag-score">综合潜质 ${Number(diag.overallScore)} / 100${diag.round ? ` · 第 ${diag.round} 轮` : ''}</span>
    </div>
    <div class="dy-diag-bars">
      ${dims
        .map(
          ([lbl, val]) => `
        <div class="dy-diag-bar-item">
          <div class="dy-diag-bar-top"><span>${lbl}</span><b>${Number(val) || 0}</b></div>
          <div class="dy-diag-track"><div class="dy-diag-fill" style="width:${Math.max(0, Math.min(100, Number(val) || 0))}%"></div></div>
        </div>`
        )
        .join('')}
    </div>
    ${auditLine}
    ${aestheticAdvice}
    ${caps}
    ${reviews}
    ${warns}
    ${actions}
    ${titles ? `<div><div class="muted" style="margin-bottom:4px;">🔥 3 组高点击 A/B 备选标题</div><div class="dy-diag-list">${titles}</div></div>` : ''}
    ${hooks ? `<div><div class="muted" style="margin-bottom:4px;">⚡ 黄金前 3 秒留人开场钩子（第 1 条会自动写进字幕）</div><div class="dy-diag-list">${hooks}</div></div>` : ''}
    ${endingQuoteHtml ? `<div><div class="muted" style="margin-bottom:4px;">🎞️ 电影余韵结尾金句（不含廉价关注话术）</div><div class="dy-diag-list">${endingQuoteHtml}</div></div>` : ''}
    ${comments ? `<div><div class="muted" style="margin-bottom:4px;">💬 置顶高赞共鸣神评</div><div class="dy-diag-list">${comments}</div></div>` : ''}
  `;

  container.querySelectorAll('.btn-use-diag-title').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!$('dyPostTitle')) return;
      $('dyPostTitle').value = (btn.dataset.title || '').slice(0, 30);
      $('dyTitleCount').textContent = `(${$('dyPostTitle').value.length}/30)`;
    });
  });
  container.querySelectorAll('.btn-copy-diag').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await navigator.clipboard.writeText(btn.dataset.text || '');
      btn.textContent = '✅ 已复制';
      setTimeout(() => (btn.textContent = '📋 复制'), 1200);
    });
  });
  container.querySelectorAll('.btn-diag-optimize').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!job) return;
      startOptimizeForJob(job.id, { seedDiagnosis: diag });
    });
  });
  container.querySelectorAll('.btn-diag-revise').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!job) return;
      reviseJobFromDiagnosis(job.id, diag);
    });
  });
}

function renderDiagnosisBox(diag) {
  const box = $('dyDiagnoseBox');
  if (!box) return;
  const job = diag && diag.jobId ? jobs.find((j) => j.id === diag.jobId) : null;
  renderDiagReport(box, diag, job || null, { publish: true });
}

function renderOptimizeHistory(run, diag, job) {
  const el = $('optLoopHistory');
  if (!el) return;
  const history = (run && Array.isArray(run.history) ? run.history : []).slice();
  if (history.length === 0) {
    el.innerHTML = '';
    return;
  }
  const bestScore = Math.max(...history.map((h) => Number(h.overallScore) || 0));
  const running = Boolean(run && run.status === 'running');
  const jobBusy = Boolean(job && (job.status === 'running' || job.busyWithOtherJob));
  const canRollback = Boolean(!running && job && !job.readonlyDemo && !jobBusy);

  el.innerHTML = history
    .map((h, idx) => {
      const score = Number(h.overallScore) || 0;
      const isBest = bestScore > 0 && score === bestScore;
      let deltaHtml = '';
      if (idx > 0) {
        const diff = score - (Number(history[idx - 1].overallScore) || 0);
        const cls = diff > 0 ? 'up' : diff < 0 ? 'down' : 'flat';
        const sign = diff > 0 ? `+${diff}` : `${diff}`;
        deltaHtml = `<span class="opt-delta ${cls}">${sign} 分</span>`;
      }
      const rbBtn =
        canRollback && h.commit
          ? `<button type="button" class="btn btn-ghost btn-sm btn-opt-rollback" data-hash="${escapeHtml(h.commit)}" data-round="${Number(h.round)}">⏪ 切回本轮</button>`
          : '';
      const warns = (h.warnings || []).map((w) => `<div class="opt-round-warns">⚠️ ${escapeHtml(w)}</div>`).join('');
      const caps = (h.scoreCaps || []).map((c) => `<div class="opt-cap-note">⛔ ${escapeHtml(c)}</div>`).join('');
      return `
      <div class="opt-round ${isBest ? 'best' : ''}">
        <div class="opt-round-top">
          <span>${Number(h.round) === 0 ? '第 0 轮 · 初始版本' : `第 ${Number(h.round)} 轮`}${isBest ? ' · 🏆 最高分' : ''}</span>
          <div style="display:flex; align-items:center; gap:8px;">
            ${deltaHtml}
            <b>${score} 分</b>
            ${rbBtn}
          </div>
        </div>
        <div class="opt-round-dims">
          ${
            typeof h.visualScore === 'number' || typeof h.beatScore === 'number'
              ? `<span>钩子 <b>${Number(h.hookScore) || 0}</b></span>
                 <span>动画 <b>${Number(h.visualScore) || 0}</b></span>
                 <span>卡点 <b>${Number(h.beatScore) || 0}</b></span>
                 <span>情绪 <b>${Number(h.emotionScore) || 0}</b></span>
                 <span>干货 <b>${Number(h.saveScore) || 0}</b></span>`
              : `<span>钩子 <b>${Number(h.hookScore) || 0}</b></span>
                 <span>情绪 <b>${Number(h.emotionScore) || 0}</b></span>
                 <span>收藏 <b>${Number(h.saveScore) || 0}</b></span>
                 <span>评论 <b>${Number(h.commentScore) || 0}</b></span>
                 <span>转粉 <b>${Number(h.followScore) || 0}</b></span>`
          }
          ${h.hook ? `<span>钩子句：<b>${escapeHtml(h.hook)}</b></span>` : ''}
        </div>
        ${warns || caps ? `<details><summary>查看本轮扣分点（${(h.warnings || []).length}）</summary>${warns}${caps}</details>` : ''}
      </div>`;
    })
    .join('');

  el.querySelectorAll('.btn-opt-rollback').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!job) return;
      const r = btn.dataset.round;
      if (!confirm(`确定将视频代码与预览切回「第 ${r} 轮」存档版本并重新渲染 15fps 预览吗？`)) return;
      try {
        btn.disabled = true;
        const { job: updated } = await api(`/api/jobs/${encodeURIComponent(job.id)}/rollback`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ commitHash: btn.dataset.hash, rerenderPreview: true }),
        });
        applyJobUpdate(updated);
        refreshHistory(job.id);
      } catch (err) {
        alert(err.message);
      }
    });
  });
}

function renderOptimizePanel(job) {
  const panel = $('optLoopPanel');
  if (!panel) return;
  const run = job && job.optimizeRun && typeof job.optimizeRun === 'object' ? job.optimizeRun : null;
  const diag = (run && run.lastDiagnosis) || (job && job.lastDiagnosis) || null;
  const status = (run && run.status) || '';
  const running = status === 'running';
  const pill = $('optLoopPill');
  if (pill) {
    pill.textContent = run ? OPT_STATUS_LABELS[status] || status : diag ? '已诊断' : '未启动';
    const cls = running
      ? 'running'
      : status === 'success' || status === 'best_restored'
        ? 'success'
        : status === 'failed' || status === 'interrupted'
          ? 'failed'
          : '';
    pill.className = `opt-loop-pill ${cls}`;
  }
  const score = Number(diag && diag.overallScore) || 0;
  const target = Number(run && run.targetScore) || Number($('optTargetScore') && $('optTargetScore').value) || 95;
  const fill = $('optLoopFill');
  if (fill) fill.style.width = `${Math.max(0, Math.min(100, Math.round((score / Math.max(1, target)) * 100)))}%`;
  const msg = $('optLoopMsg');
  if (msg) {
    if (run && run.message) {
      msg.textContent = `${run.message}${run.bestScore ? ` · 最高 ${run.bestScore} 分` : ''}`;
    } else if (diag) {
      msg.textContent = `当前诊断 ${score} 分（目标 ${target} 分）；点「开始诊断优化闭环」让 AI 按扣分点自动改片`;
    } else {
      msg.textContent = '尚未诊断：先点「只诊断打分」看当前分数，或直接开始闭环';
    }
  }
  const desc = $('optLoopDesc');
  if (desc && run) {
    const phaseText = {
      diagnosing: '正在诊断打分',
      revising: '正在按诊断改片并重渲预览',
      restoring: '正在回退最高分版本',
      done: '本轮优化已结束',
    };
    desc.textContent = `状态：${phaseText[run.phase] || run.phase || '进行中'} · 目标 ${target} 分 · 已诊断 ${
      (run.history || []).length
    } 次 · 已改片 ${Math.max(0, ((run.history || []).length || 0) - 1)} 轮`;
  } else if (desc) {
    desc.textContent =
      '先按抖音算法给当前预览打分，再自动把扣分点写进字幕/画面、重渲 15fps 预览、复诊；循环到目标分，最终自动保留最高分版本。';
  }

  renderOptimizeHistory(run, diag, job);
  const jobForReport = job && diag && diag.jobId === job.id ? job : null;
  renderDiagReport($('optDiagReport'), diag, jobForReport);

  const jobBusy = Boolean(job && (job.status === 'running' || job.busyWithOtherJob));
  const canOptimize = Boolean(job && !job.readonlyDemo && !jobBusy && (job.hasPreview || job.hasFinal));
  const btnRun = $('btnRunOptimize');
  const btnStop = $('btnStopOptimize');
  if (btnRun) {
    btnRun.classList.toggle('hidden', running);
    btnRun.disabled = !canOptimize;
  }
  if (btnStop) btnStop.classList.toggle('hidden', !running);
  const btnDiag = $('btnDiagnoseOnly');
  if (btnDiag) btnDiag.disabled = Boolean(!job || job.readonlyDemo || jobBusy || running);
  const btnReviseByDiag = $('btnReviseByDiag');
  if (btnReviseByDiag) btnReviseByDiag.disabled = Boolean(!job || job.readonlyDemo || jobBusy || !diag || running);
}

function switchJobDeck(target) {
  const tabs = $('deckTabs');
  if (!tabs) return;
  tabs.querySelectorAll('.deck-tab').forEach((t) => t.classList.toggle('active', t.dataset.deck === target));
  ['deckMain', 'deckSubtitles', 'deckAudio', 'deckTools'].forEach((id) => {
    if ($(id)) $(id).classList.toggle('hidden', id !== target);
  });
  if (target === 'deckSubtitles' && selectedJobId && loadedSubtitlesJobId !== selectedJobId) {
    loadSubtitlesEditor(selectedJobId);
  }
}

async function startOptimizeForJob(jobId, { targetScore, maxRounds, seedDiagnosis } = {}) {
  const job = jobs.find((j) => j.id === jobId);
  if (!job) return alert('未找到该视频工程');
  if (job.readonlyDemo) return alert('示范样片为只读项目，请新建一个视频任务再使用自动优化');
  const target = Number(targetScore) || Number($('optTargetScore') && $('optTargetScore').value) || 95;
  const rounds = Number(maxRounds) || Number($('optMaxRounds') && $('optMaxRounds').value) || 5;
  const ok = confirm(
    `AI 将启动「爆款诊断 → 按诊断改片 → 重渲 15fps 预览 → 复诊」自动闭环：\n\n目标 ${target} 分，最多改片 ${rounds} 轮。\n每轮会调用 AI 改代码并重渲预览（约 3-8 分钟），期间请勿关闭本服务。\n\n确定开始？`
  );
  if (!ok) return;
  if (selectedJobId !== jobId) selectJob(jobId);
  switchJobDeck('deckMain');
  try {
    const payload = {
      targetScore: target,
      maxRounds: rounds,
      accountId: (getSelectedDouyinAccount() && getSelectedDouyinAccount().id) || '',
      seedDiagnosis: seedDiagnosis || null,
    };
    const { job: updated } = await api(`/api/jobs/${encodeURIComponent(jobId)}/auto-optimize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    applyJobUpdate(updated);
    $('optLoopPanel')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  } catch (err) {
    alert(err.message);
  }
}

async function diagnoseJob(jobId) {
  const job = jobs.find((j) => j.id === jobId);
  if (!job) return alert('未找到该视频工程');
  const btn = $('btnDiagnoseOnly');
  try {
    if (btn) btn.disabled = true;
    const { job: updated } = await api(`/api/jobs/${encodeURIComponent(jobId)}/diagnose`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountId: (getSelectedDouyinAccount() && getSelectedDouyinAccount().id) || '', title: job.title }),
    });
    applyJobUpdate(updated);
  } catch (err) {
    alert(err.message);
  } finally {
    renderOptimizePanel(jobs.find((j) => j.id === selectedJobId));
  }
}

async function reviseJobFromDiagnosis(jobId, diag) {
  const job = jobs.find((j) => j.id === jobId);
  if (!job) return alert('未找到该视频工程');
  if (!diag) return alert('还没有诊断结果，请先点「只诊断打分」生成诊断');
  if (!confirm('AI 将按诊断扣分点改写字幕/画面，并重渲 15fps 预览（约 3-8 分钟），确定继续？')) return;
  if (selectedJobId !== jobId) selectJob(jobId);
  switchJobDeck('deckMain');
  try {
    const { job: updated } = await api(`/api/jobs/${encodeURIComponent(jobId)}/revise-from-diagnosis`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ diagnosis: diag }),
    });
    applyJobUpdate(updated);
  } catch (err) {
    alert(err.message);
  }
}

function renderNicknameIdeas(acc) {
  const listEl = $('dyNicknameIdeasList');
  if (!listEl) return;
  const ideas = acc.nicknameIdeas || [];
  if (ideas.length === 0) {
    listEl.innerHTML = '';
    return;
  }
  listEl.innerHTML = ideas
    .map(
      (item) => `
      <div class="dy-nick-card ${acc.nickname === item.name ? 'selected' : ''}">
        <div>
          <div><span class="hash-badge">${escapeHtml(item.style || '爆款')}</span> <span class="dy-nick-name">${escapeHtml(item.name)}</span></div>
          <div class="dy-nick-reason">${escapeHtml(item.reason || '')}</div>
        </div>
        <button type="button" class="btn btn-primary btn-sm btn-adopt-nick" data-nick="${escapeHtml(item.name)}">✅ 采用</button>
      </div>`
    )
    .join('');

  listEl.querySelectorAll('.btn-adopt-nick').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const nextNick = btn.dataset.nick;
      if (!nextNick) return;
      $('dyProfNickname').value = nextNick;
      try {
        const { snapshot } = await api(`/api/douyin/accounts/${encodeURIComponent(acc.id)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ nickname: nextNick }),
        });
        douyinState = snapshot;
        renderDouyinState();
      } catch (err) {
        alert(err.message);
      }
    });
  });
}

function renderMindmapsSection(acc) {
  const maps = acc.mindmaps || [];
  const pillsEl = $('dyMindmapList');
  const wrapEl = $('dyMindmapPreviewWrap');
  const emptyEl = $('dyMindmapEmpty');
  if (!pillsEl || !wrapEl) return;

  if (maps.length === 0) {
    selectedMindmapId = null;
    pillsEl.innerHTML = '';
    wrapEl.classList.add('hidden');
    emptyEl.classList.remove('hidden');
    return;
  }

  const active = maps.find((m) => m.id === selectedMindmapId) || maps[0];
  selectedMindmapId = active.id;
  emptyEl.classList.add('hidden');
  wrapEl.classList.remove('hidden');

  pillsEl.innerHTML = maps
    .map(
      (m) => `<button type="button" class="dy-asset-pill ${m.id === active.id ? 'active' : ''}" data-mmid="${escapeHtml(m.id)}">${escapeHtml(m.centralTitle || m.sourceTitle)} (${m.layout === 'vertical' ? '竖版' : '横版'})</button>`
    )
    .join('');

  pillsEl.querySelectorAll('.dy-asset-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectedMindmapId = btn.dataset.mmid;
      renderMindmapsSection(acc);
    });
  });

  $('dyMindmapPreviewImg').src = `/api/douyin/accounts/${encodeURIComponent(acc.id)}/mindmaps/${encodeURIComponent(active.id)}/image?t=${active.updatedAt || Date.now()}`;
  $('dyMmEditTitle').value = active.centralTitle || '';
  $('dyMmEditSub').value = active.subtitle || '';
  $('dyMmEditTagline').value = active.tagline || '';
  $('dyMmEditBranches').value = JSON.stringify(active.branches || [], null, 2);

  const sc = active.scripts || {};
  const scItems = [
    sc.pinnedComment ? { type: `置顶评论(扣【${active.keyword || '导图'}】)`, text: sc.pinnedComment } : null,
    sc.replyHook ? { type: '回复引导', text: sc.replyHook } : null,
    sc.dmDelivery ? { type: '私信发图话术', text: sc.dmDelivery } : null,
  ].filter(Boolean);

  $('dyMmScriptsBox').innerHTML = scItems
    .map(
      (s) => `
      <div class="dy-script-item" style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
        <div><span class="hash-badge">${escapeHtml(s.type)}</span> <span style="font-size:12.5px;">${escapeHtml(s.text)}</span></div>
        <button type="button" class="btn btn-ghost btn-sm btn-copy-mm-script" data-text="${escapeHtml(s.text)}">📋 复制</button>
      </div>`
    )
    .join('');

  $('dyMmScriptsBox').querySelectorAll('.btn-copy-mm-script').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await navigator.clipboard.writeText(btn.dataset.text || '');
      btn.textContent = '✅ 已复制';
      setTimeout(() => (btn.textContent = '📋 复制'), 1200);
    });
  });
}

function renderCarouselsSection(acc) {
  const sets = acc.carousels || [];
  const pillsEl = $('dyCarouselList');
  const wrapEl = $('dyCarouselPreviewWrap');
  const emptyEl = $('dyCarouselEmpty');
  if (!pillsEl || !wrapEl) return;

  if (sets.length === 0) {
    selectedCarouselId = null;
    pillsEl.innerHTML = '';
    wrapEl.classList.add('hidden');
    emptyEl.classList.remove('hidden');
    return;
  }

  const active = sets.find((c) => c.id === selectedCarouselId) || sets[0];
  selectedCarouselId = active.id;
  emptyEl.classList.add('hidden');
  wrapEl.classList.remove('hidden');

  pillsEl.innerHTML = sets
    .map(
      (c) => `<button type="button" class="dy-asset-pill ${c.id === active.id ? 'active' : ''}" data-carid="${escapeHtml(c.id)}">${escapeHtml(c.setTitle)} (${c.cardCount || 5}张)</button>`
    )
    .join('');

  pillsEl.querySelectorAll('.dy-asset-pill').forEach((btn) => {
    btn.addEventListener('click', () => {
      selectedCarouselId = btn.dataset.carid;
      renderCarouselsSection(acc);
    });
  });

  const count = Number(active.cardCount) || (active.cards || []).length || 5;
  const grid = $('dyCarouselGrid');
  grid.innerHTML = Array.from({ length: count }, (_, i) => {
    const idx = i + 1;
    const imgUrl = `/api/douyin/accounts/${encodeURIComponent(acc.id)}/carousels/${encodeURIComponent(active.id)}/card/${idx}`;
    return `
      <div class="dy-carousel-card">
        <img src="${imgUrl}" alt="卡片 ${idx}" class="zoomable-img" loading="lazy" />
        <div class="dy-carousel-foot">
          <span>卡片 ${idx}/${count}</span>
          <a class="icon-op" href="${imgUrl}?download=1" title="下载单张">⬇️</a>
        </div>
      </div>`;
  }).join('');

  $('dyCarouselCaption').value = active.postCaption || '';
}

$('btnDouyinView').addEventListener('click', showDouyinView);
$('btnDyToggleAdd').addEventListener('click', () => $('dyAddForm').classList.toggle('hidden'));
$('btnDyQuickShowAdd').addEventListener('click', () => $('dyAddForm').classList.remove('hidden'));
$('btnDyCancelAdd').addEventListener('click', () => $('dyAddForm').classList.add('hidden'));
$('dyAccountSelect').addEventListener('change', () => {
  selectedDouyinId = $('dyAccountSelect').value;
  renderDouyinState();
});

$('dyDeckTabs').querySelectorAll('.deck-tab').forEach((tab) => {
  tab.addEventListener('click', () => switchDyDeck(tab.dataset.dydeck));
});

$('btnJobToMindmap').addEventListener('click', () => {
  const cur = jobs.find((j) => j.id === selectedJobId);
  showDouyinView();
  switchDyDeck('dyTabMindmap');
  if (cur) {
    $('dyMmJobSelect').value = cur.id;
    syncMindmapInputsFromJob(cur.id);
  }
});

$('dyMmJobSelect').addEventListener('change', () => {
  const jid = $('dyMmJobSelect').value;
  if (jid) syncMindmapInputsFromJob(jid);
});

document.addEventListener('click', (e) => {
  const img = e.target.closest('img.zoomable-img');
  if (img && img.src) {
    $('lightboxImg').src = img.src;
    $('lightbox').classList.remove('hidden');
  }
});

$('dyAddForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const { account, snapshot } = await api('/api/douyin/accounts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        douyinId: $('dyAddDouyinId').value,
        nickname: $('dyAddNickname').value,
        niche: $('dyAddNiche').value,
        targetAudience: $('dyAddAudience').value,
        bio: $('dyAddBio').value,
      }),
    });
    douyinState = snapshot;
    selectedDouyinId = account.id;
    $('dyAddForm').classList.add('hidden');
    $('dyAddForm').reset();
    renderDouyinState();
  } catch (err) {
    alert(err.message);
  }
});

$('btnDyLogin').addEventListener('click', async () => {
  const acc = getSelectedDouyinAccount();
  if (!acc) return;
  try {
    douyinState = await api(`/api/douyin/accounts/${encodeURIComponent(acc.id)}/login`, { method: 'POST' });
    renderDouyinState();
  } catch (err) {
    alert(err.message);
  }
});

$('btnDySync').addEventListener('click', async () => {
  const acc = getSelectedDouyinAccount();
  if (!acc) return;
  try {
    douyinState = await api(`/api/douyin/accounts/${encodeURIComponent(acc.id)}/sync`, { method: 'POST' });
    renderDouyinState();
  } catch (err) {
    alert(err.message);
  }
});

$('btnDyCancel').addEventListener('click', async () => {
  try {
    douyinState = await api('/api/douyin/cancel', { method: 'POST' });
    renderDouyinState();
  } catch (err) {
    alert(err.message);
  }
});

$('btnDyCancelQr').addEventListener('click', () => $('btnDyCancel').click());

$('btnDyDeleteAccount').addEventListener('click', async () => {
  const acc = getSelectedDouyinAccount();
  if (!acc || !confirm(`确定删除抖音账号档案「${acc.nickname}」吗？`)) return;
  try {
    await api(`/api/douyin/accounts/${encodeURIComponent(acc.id)}`, { method: 'DELETE' });
    douyinState = await api('/api/douyin/accounts');
    selectedDouyinId = null;
    renderDouyinState();
  } catch (err) {
    alert(err.message);
  }
});

$('dyJobSelect').addEventListener('change', () => {
  delete $('dyPostCaption').dataset.edited;
  populateFromSelectedJob();
  const acc = getSelectedDouyinAccount();
  const job = jobs.find((j) => j.id === $('dyJobSelect').value);
  renderDiagnosisBox((job && job.lastDiagnosis) || (acc && acc.lastDiagnosis) || null);
});
$('dyPostCaption').addEventListener('input', () => ($('dyPostCaption').dataset.edited = '1'));
$('dyPostTitle').addEventListener('input', () => ($('dyTitleCount').textContent = `(${$('dyPostTitle').value.length}/30)`));
$('dyCoverChoice').addEventListener('change', () => {
  const job = jobs.find((j) => j.id === $('dyJobSelect').value);
  updateCoverPreview(job);
});

$('dyCustomCoverInput').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  try {
    const up = await uploadBinary('/api/upload', file);
    customCoverUploadPath = up.filePath;
    $('dyCoverPreviewImg').src = URL.createObjectURL(file);
    $('dyCoverPreviewImg').classList.remove('hidden');
    $('dyCoverEmpty').classList.add('hidden');
  } catch (err) {
    alert(err.message);
  }
});

$('btnDyAiCaption').addEventListener('click', async () => {
  const acc = getSelectedDouyinAccount();
  if (!acc) return;
  const job = jobs.find((j) => j.id === $('dyJobSelect').value);
  try {
    $('btnDyAiCaption').disabled = true;
    const { suggestion } = await api(`/api/douyin/accounts/${encodeURIComponent(acc.id)}/ai-caption`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jobId: job?.id || '',
        title: $('dyPostTitle').value,
        topic: job?.topic || '',
        currentCaption: $('dyPostCaption').value,
      }),
    });
    if (suggestion.title) $('dyPostTitle').value = suggestion.title.slice(0, 30);
    if (suggestion.caption) $('dyPostCaption').value = suggestion.caption;
    if (Array.isArray(suggestion.hashtags)) $('dyPostHashtags').value = suggestion.hashtags.join(' ');
    $('dyTitleCount').textContent = `(${$('dyPostTitle').value.length}/30)`;
  } catch (err) {
    alert(err.message);
  } finally {
    $('btnDyAiCaption').disabled = false;
  }
});

$('btnDyPublish').addEventListener('click', async () => {
  const acc = getSelectedDouyinAccount();
  if (!acc) return;
  const jobId = $('dyJobSelect').value;
  if (!jobId) return alert('请先选择一个已完成渲染的视频作品');
  try {
    const coverChoice = $('dyCoverChoice').value;
    const { snapshot } = await api(`/api/douyin/accounts/${encodeURIComponent(acc.id)}/publish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jobId,
        coverType: coverChoice === '16x9' ? '16x9' : '3x4',
        coverPath: coverChoice === 'custom' ? customCoverUploadPath : '',
        title: $('dyPostTitle').value,
        caption: $('dyPostCaption').value,
        hashtags: $('dyPostHashtags').value,
        mode: $('dyPublishMode').value,
      }),
    });
    douyinState = snapshot;
    renderDouyinState();
  } catch (err) {
    alert(err.message);
  }
});

$('btnDyAiDiagnose').addEventListener('click', async () => {
  const acc = getSelectedDouyinAccount();
  if (!acc) return;
  const job = jobs.find((j) => j.id === $('dyJobSelect').value);
  try {
    $('btnDyAiDiagnose').disabled = true;
    const { snapshot } = await api(`/api/douyin/accounts/${encodeURIComponent(acc.id)}/ai-diagnose`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jobId: job?.id || '',
        title: $('dyPostTitle').value,
        caption: $('dyPostCaption').value,
        topic: job?.topic || '',
      }),
    });
    douyinState = snapshot;
    await loadJobs(false);
    renderDouyinState();
  } catch (err) {
    alert(err.message);
  } finally {
    $('btnDyAiDiagnose').disabled = false;
  }
});

$('btnDyAiNicknames').addEventListener('click', async () => {
  const acc = getSelectedDouyinAccount();
  if (!acc) return;
  try {
    $('btnDyAiNicknames').disabled = true;
    const { snapshot } = await api(`/api/douyin/accounts/${encodeURIComponent(acc.id)}/ai-nicknames`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ styleHint: $('dyNickStyleHint').value.trim() }),
    });
    douyinState = snapshot;
    renderDouyinState();
  } catch (err) {
    alert(err.message);
  } finally {
    $('btnDyAiNicknames').disabled = false;
  }
});

$('btnDySaveProfile').addEventListener('click', async () => {
  const acc = getSelectedDouyinAccount();
  if (!acc) return;
  try {
    const { snapshot } = await api(`/api/douyin/accounts/${encodeURIComponent(acc.id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nickname: $('dyProfNickname').value,
        bio: $('dyProfBio').value,
        bannerTagline: $('dyProfBannerHeadline').value,
        bannerSubline: $('dyProfBannerSubline').value,
        bannerCta: $('dyProfBannerCta').value,
        bannerStyle: $('dyProfBannerStyle').value,
      }),
    });
    douyinState = snapshot;
    renderDouyinState();
  } catch (err) {
    alert(err.message);
  }
});

$('btnDyAiProfile').addEventListener('click', async () => {
  const acc = getSelectedDouyinAccount();
  if (!acc) return;
  try {
    const { snapshot } = await api(`/api/douyin/accounts/${encodeURIComponent(acc.id)}/ai-profile`, { method: 'POST' });
    douyinState = snapshot;
    renderDouyinState();
  } catch (err) {
    alert(err.message);
  }
});

$('btnDyRenderBanner').addEventListener('click', async () => {
  const acc = getSelectedDouyinAccount();
  if (!acc) return;
  try {
    const { snapshot } = await api(`/api/douyin/accounts/${encodeURIComponent(acc.id)}/render-banner`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nickname: $('dyProfNickname').value,
        headline: $('dyProfBannerHeadline').value,
        subline: $('dyProfBannerSubline').value,
        cta: $('dyProfBannerCta').value,
        style: $('dyProfBannerStyle').value,
      }),
    });
    douyinState = snapshot;
    renderDouyinState();
  } catch (err) {
    alert(err.message);
  }
});

$('btnDyRenderAvatar').addEventListener('click', async () => {
  const acc = getSelectedDouyinAccount();
  if (!acc) return;
  try {
    const { snapshot } = await api(`/api/douyin/accounts/${encodeURIComponent(acc.id)}/render-avatar`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nickname: $('dyProfNickname').value,
        style: $('dyProfBannerStyle').value,
      }),
    });
    douyinState = snapshot;
    renderDouyinState();
  } catch (err) {
    alert(err.message);
  }
});

$('btnDyDownloadBanner').addEventListener('click', () => {
  const acc = getSelectedDouyinAccount();
  if (!acc) return;
  window.location.href = `/api/douyin/accounts/${encodeURIComponent(acc.id)}/banner?download=1`;
});

$('btnDyDownloadAvatar').addEventListener('click', () => {
  const acc = getSelectedDouyinAccount();
  if (!acc) return;
  window.location.href = `/api/douyin/accounts/${encodeURIComponent(acc.id)}/avatar?download=1`;
});

$('btnDyGenMindmap').addEventListener('click', async () => {
  const acc = getSelectedDouyinAccount();
  if (!acc) return;
  const jobId = $('dyMmJobSelect').value;
  const title = $('dyMmCustomTitle').value.trim();
  const topic = $('dyMmCustomTopic').value.trim();
  if (!jobId && !title && !topic) return alert('请先选择一个关联视频，或填写思维导图主题标题');
  try {
    $('btnDyGenMindmap').disabled = true;
    const { mindmap, snapshot } = await api(`/api/douyin/accounts/${encodeURIComponent(acc.id)}/mindmaps/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jobId,
        title,
        topic,
        style: $('dyMmStyle').value,
        layout: $('dyMmLayout').value,
      }),
    });
    selectedMindmapId = mindmap.id;
    douyinState = snapshot;
    renderDouyinState();
  } catch (err) {
    alert(err.message);
  } finally {
    $('btnDyGenMindmap').disabled = false;
  }
});

$('btnDyDlMmPng').addEventListener('click', () => {
  const acc = getSelectedDouyinAccount();
  if (!acc || !selectedMindmapId) return;
  window.location.href = `/api/douyin/accounts/${encodeURIComponent(acc.id)}/mindmaps/${encodeURIComponent(selectedMindmapId)}/image?download=1`;
});

$('btnDyDlMmMd').addEventListener('click', () => {
  const acc = getSelectedDouyinAccount();
  if (!acc || !selectedMindmapId) return;
  window.location.href = `/api/douyin/accounts/${encodeURIComponent(acc.id)}/mindmaps/${encodeURIComponent(selectedMindmapId)}/markdown`;
});

$('btnDyRerenderMm').addEventListener('click', async () => {
  const acc = getSelectedDouyinAccount();
  if (!acc || !selectedMindmapId) return;
  try {
    const { snapshot } = await api(`/api/douyin/accounts/${encodeURIComponent(acc.id)}/mindmaps/${encodeURIComponent(selectedMindmapId)}/render`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ style: $('dyMmStyle').value, layout: $('dyMmLayout').value }),
    });
    douyinState = snapshot;
    renderDouyinState();
  } catch (err) {
    alert(err.message);
  }
});

$('btnDySaveRerenderMm').addEventListener('click', async () => {
  const acc = getSelectedDouyinAccount();
  if (!acc || !selectedMindmapId) return;
  let branches;
  try {
    branches = JSON.parse($('dyMmEditBranches').value);
    if (!Array.isArray(branches)) throw new Error('分支结构必须是 JSON 数组');
  } catch (err) {
    return alert(`分支 JSON 格式有误：${err.message}`);
  }
  try {
    const { snapshot } = await api(`/api/douyin/accounts/${encodeURIComponent(acc.id)}/mindmaps/${encodeURIComponent(selectedMindmapId)}/render`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        style: $('dyMmStyle').value,
        layout: $('dyMmLayout').value,
        centralTitle: $('dyMmEditTitle').value,
        subtitle: $('dyMmEditSub').value,
        tagline: $('dyMmEditTagline').value,
        branches,
      }),
    });
    douyinState = snapshot;
    renderDouyinState();
  } catch (err) {
    alert(err.message);
  }
});

$('btnDyOpenMmDir').addEventListener('click', async () => {
  const acc = getSelectedDouyinAccount();
  if (!acc || !selectedMindmapId) return;
  try {
    await api(`/api/douyin/accounts/${encodeURIComponent(acc.id)}/mindmaps/${encodeURIComponent(selectedMindmapId)}/open-folder`, { method: 'POST' });
  } catch (err) {
    alert(err.message);
  }
});

$('btnDyDelMm').addEventListener('click', async () => {
  const acc = getSelectedDouyinAccount();
  if (!acc || !selectedMindmapId || !confirm('确认删除这张思维导图吗？')) return;
  try {
    const { snapshot } = await api(`/api/douyin/accounts/${encodeURIComponent(acc.id)}/mindmaps/${encodeURIComponent(selectedMindmapId)}`, { method: 'DELETE' });
    selectedMindmapId = null;
    douyinState = snapshot;
    renderDouyinState();
  } catch (err) {
    alert(err.message);
  }
});

$('btnDyGenCarousel').addEventListener('click', async () => {
  const acc = getSelectedDouyinAccount();
  if (!acc) return;
  const jobId = $('dyMmJobSelect').value;
  const title = $('dyMmCustomTitle').value.trim();
  const topic = $('dyMmCustomTopic').value.trim();
  if (!jobId && !title && !topic) return alert('请先选择一个关联视频，或填写图文主题标题');
  try {
    $('btnDyGenCarousel').disabled = true;
    const { carousel, snapshot } = await api(`/api/douyin/accounts/${encodeURIComponent(acc.id)}/carousels/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobId, title, topic, style: $('dyMmStyle').value }),
    });
    selectedCarouselId = carousel.id;
    douyinState = snapshot;
    renderDouyinState();
  } catch (err) {
    alert(err.message);
  } finally {
    $('btnDyGenCarousel').disabled = false;
  }
});

$('btnDyCopyCarouselCap').addEventListener('click', async () => {
  await navigator.clipboard.writeText($('dyCarouselCaption').value || '');
  $('btnDyCopyCarouselCap').textContent = '✅ 已复制';
  setTimeout(() => ($('btnDyCopyCarouselCap').textContent = '📋 复制图文文案'), 1200);
});

$('btnDyOpenCarDir').addEventListener('click', async () => {
  const acc = getSelectedDouyinAccount();
  if (!acc || !selectedCarouselId) return;
  try {
    await api(`/api/douyin/accounts/${encodeURIComponent(acc.id)}/carousels/${encodeURIComponent(selectedCarouselId)}/open-folder`, { method: 'POST' });
  } catch (err) {
    alert(err.message);
  }
});

$('btnDyDelCar').addEventListener('click', async () => {
  const acc = getSelectedDouyinAccount();
  if (!acc || !selectedCarouselId || !confirm('确认删除这套图文卡片吗？')) return;
  try {
    const { snapshot } = await api(`/api/douyin/accounts/${encodeURIComponent(acc.id)}/carousels/${encodeURIComponent(selectedCarouselId)}`, { method: 'DELETE' });
    selectedCarouselId = null;
    douyinState = snapshot;
    renderDouyinState();
  } catch (err) {
    alert(err.message);
  }
});

$('btnDyOpenProfile').addEventListener('click', async () => {
  const acc = getSelectedDouyinAccount();
  if (!acc) return;
  const bioText = ($('dyProfBio').value || acc.bio || '').trim();
  if (bioText) {
    try {
      await navigator.clipboard.writeText(bioText);
    } catch {
      // ignore clipboard permission fallback
    }
  }
  window.open('https://www.douyin.com/user/self', '_blank', 'noopener');
  const term = $('dyLogTerminal');
  if (term) {
    term.textContent += `\n[前端] 🌐 已在当前可见浏览器新标签页打开抖音个人主页（新版简介已复制，Ctrl+V 可直接粘贴）；头图与头像请点击上方「⬇️ 下载」按钮保存后上传。`;
    term.scrollTop = term.scrollHeight;
  }
});

$('btnDyAiOpsPlan').addEventListener('click', async () => {
  const acc = getSelectedDouyinAccount();
  if (!acc) return;
  try {
    const { snapshot } = await api(`/api/douyin/accounts/${encodeURIComponent(acc.id)}/ai-ops-plan`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ days: Number($('dyOpsDays').value), goal: $('dyOpsGoal').value }),
    });
    douyinState = snapshot;
    renderDouyinState();
  } catch (err) {
    alert(err.message);
  }
});

$('btnDyAiReview').addEventListener('click', async () => {
  const acc = getSelectedDouyinAccount();
  if (!acc) return;
  try {
    const { snapshot } = await api(`/api/douyin/accounts/${encodeURIComponent(acc.id)}/ai-review`, { method: 'POST' });
    douyinState = snapshot;
    renderDouyinState();
  } catch (err) {
    alert(err.message);
  }
});

refreshHealth();
loadLibrary();
loadJobs(true);
setInterval(refreshHealth, 8000);
