# VibeCut Studio 🎬

**AI 精准卡点短视频自动化工厂 × 抖音创作者运营工作台**  
*AI Beat-Synced Short Video Factory & Douyin Operations Workbench (Remotion 4 + Zero-Dependency Node.js Server)*

VibeCut Studio 是一套本地优先（Local-First）的短视频工业化生产与发布工作台：输入主题或对标爆款思路，即可完成**分镜规划 → 鼓点节拍锁定 → 多动画 Remotion 预览 → AI 爆款诊断与自动精修 → 1080p60 成品打包 → 抖音创作者中心一键上传与封面设置**的全流程闭环。

---

## ✨ 核心特性

- **三步流水线视频工厂（`lib/pipeline.mjs`）**
  - **Step 1**：初始化独立工程、提取上传音频/参考音频波形与鼓点（`KICK_FRAMES` / `HOOK_DROP_FRAME` / `BOOM_FRAME` / `MAIN_DROP_FRAME`）。
  - **Step 2**：AI 分镜规划 + 快速生成预览版（`preview_fast.mp4`），支持横屏 `16:9` 与竖屏 `9:16` 一键切换与重算对齐。
  - **Step 3**：无损音频混流与 `1080p 60fps` 高清母版渲染（`final_1080p60.mp4`），自动生成爆款文案与桌面发布包。
- **Universal 通用多动画卡点引擎（`engine/src/`）**
  - 基于 **Remotion 4 + React 18 + TypeScript**，内置 `UniversalProps` 与 `UniversalScenes`，严格与音频鼓点对齐。
  - 专为抖音竖屏 `9:16` 优化安全区：避开底部评论/文案遮挡区与右侧互动图标栏，兼顾高清封面自动出图（`DouyinCovers.tsx`，支持 `16:9` / `3:4`）。
- **零额度成本音频与配音链路**
  - **程序化音效引擎（`lib/sfx-engine.mjs`）**：自动合成转场 Whoosh、重击 Impact、打字机等音效并与节点对齐。
  - **AI 旁白配音（`lib/voiceover.mjs`）**：基于 `edge-tts`（内置多款中文主播音色）自动对齐字幕时长并压低 BGM 闪避（Ducking）；离线时自动回退 Windows 本地语音。
- **AI 爆款诊断与自动精修闭环（`lib/douyin.mjs`）**
  - 按「黄金 3 秒钩子 / 多动画与视觉审美 / 精准卡点与节奏 / 情绪张力与余韵 / 干货深度与共鸣」五维评分体系诊断，并自动执行多轮定向优化与视觉回归锁定。
- **Quota 省额调度（`lib/quota.mjs`）**
  - 内置 `eco`（极速省额）/ `balanced`（均衡高质）/ `pro`（旗舰精修）三档模型配额档位与本地响应缓存。
- **抖音运营工作台（`scripts/douyin_driver.py`）**
  - 基于 Playwright 驱动本地 Chrome / Microsoft Edge 持久化登录态（纯本地保存在 `data/douyin_profiles/`，不上传云端），支持草稿箱/直接发布、大文件 CDP 直传、双比例封面设置及作品状态回查。

---

## 🛠️ 环境要求

| 依赖 | 版本 / 说明 | 用途 |
| --- | --- | --- |
| **Node.js** | `>= 20.0.0` | 运行 Web 控制台服务（`server.mjs` 仅使用 Node 内置模块）与 Remotion CLI |
| **FFmpeg & FFprobe** | 建议最新稳定版（加入 `PATH`） | 音视频抽取、混流压制与静音检测 |
| **Python** | `>= 3.10` | 运行 `edge-tts` 语音合成与 `playwright` 抖音工作台自动化 |
| **Chrome 或 Edge** | 本地已安装浏览器 | Remotion 渲染内核与抖音创作者中心登录/发布 |
| **Git** | 最新版 | 流水线工程版本检查点存档 |
| **Antigravity CLI (`agy`)** | 已登录并加入 `PATH` | AI 分镜编排、爆款诊断与自动精修调用 |

---

## 🚀 快速开始

### 1. 克隆仓库

```bash
git clone https://github.com/dearjat/vibecut-studio.git
cd vibecut-studio
```

### 2. 安装 Remotion 视频引擎依赖

```bash
npm run setup:engine
```

> 说明：Windows 下新建视频工程时，`pipeline.mjs` 会通过 NTFS Junction 瞬时挂载 `engine/node_modules`，无需为每个新视频重复 `npm install`。

### 3. 配置 Python 虚拟环境（`edge-tts` + `playwright`）

```powershell
python -m venv .tts-venv
.\.tts-venv\Scripts\python.exe -m pip install --upgrade pip
.\.tts-venv\Scripts\python.exe -m pip install -r requirements.txt
```

> 若系统全局已安装 `edge-tts` 与 `playwright` 并可在 `PATH` 中调用，程序也会自动回退使用全局 Python 环境。

### 4. 启动 VibeCut Studio

- **方式 A（推荐）**：直接运行
  ```bash
  npm start
  ```
- **方式 B（Windows 一键启动）**：双击 [启动_VibeCut_Studio.bat](启动_VibeCut_Studio.bat)

启动后浏览器访问：**`http://localhost:3888`**

---

## 📁 目录结构

```text
vibecut-studio/
├── server.mjs               # 纯 Node.js 内置模块 Web API & 静态服务 (默认端口 3888)
├── 启动_VibeCut_Studio.bat   # Windows 一键重启端口并打开浏览器脚本
├── package.json             # 根目录启动与引擎安装脚本
├── requirements.txt         # Python 依赖 (playwright, edge-tts)
├── engine/                  # 自包含 Remotion 4 通用卡点渲染引擎与脚本模板
│   ├── package.json
│   ├── tsconfig.json
│   ├── remotion.config.ts
│   ├── scripts/             # preview/final 渲染脚本模板
│   └── src/                 # UniversalScenes / UniversalProps / SubtitleBar / DouyinCovers 等组件
├── lib/                     # 核心后端模块 (pipeline, beat-planner, douyin, sfx-engine, voiceover, quota, assets)
├── public/                  # 前端控制台界面 (index.html, app.js, style.css)
└── scripts/
    └── douyin_driver.py     # Playwright 抖音创作者中心自动化脚本
```

---

## 🔒 隐私与数据安全说明

- 所有运行期生成数据均保存在本地 `data/` 目录（包括 `data/douyin_profiles/` 登录会话、`data/douyin_accounts.json`、`data/jobs.json`、`data/uploads/`、`data/ai_cache.json` 等）。
- 本仓库 `.gitignore` 已默认严格忽略 `data/`、`.tts-venv/`、`node_modules/`、`out/` 与所有音视频产出文件，**请勿手动强制提交 `data/` 目录**，以免泄露个人账号会话或本地素材。
- 请在合规范围内使用自动化工具，遵守目标平台的服务条款与创作规范。

---

## 📄 License

[MIT](./LICENSE)
