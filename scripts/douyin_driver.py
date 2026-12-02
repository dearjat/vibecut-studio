import argparse
import base64
import ctypes
import html
import json
import math
import os
import re
import socket
import subprocess
import sys
import time
import urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")


def emit(event: str, message: str = "", data: dict | None = None):
    payload = {"event": event, "message": message}
    if data is not None:
        payload["data"] = data
    print(json.dumps(payload, ensure_ascii=False), flush=True)


def find_browser_exe() -> str | None:
    candidates = [
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
    ]
    for p in candidates:
        if os.path.exists(p):
            return p
    return None


def find_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def bring_pid_to_front(target_pid: int):
    if sys.platform != "win32" or not target_pid:
        return
    try:
        user32 = ctypes.windll.user32
        WNDENUMPROC = ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_void_p)
        matched = []

        def callback(hwnd, _lparam):
            pid = ctypes.c_ulong(0)
            user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
            if pid.value == target_pid and user32.IsWindowVisible(hwnd):
                matched.append(hwnd)
            return True

        user32.EnumWindows(WNDENUMPROC(callback), 0)
        for hwnd in matched:
            user32.ShowWindow(hwnd, 9)  # SW_RESTORE
            user32.SetForegroundWindow(hwnd)
    except Exception:
        pass


def copy_to_clipboard(text: str):
    if not text:
        return
    try:
        subprocess.run(
            ["powershell.exe", "-NoProfile", "-Command", "Set-Clipboard -Value ([Console]::In.ReadToEnd())"],
            input=text,
            text=True,
            encoding="utf-8",
            check=False,
            creationflags=subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0,
        )
    except Exception:
        pass


def is_login_or_captcha_page(page) -> bool:
    url = (page.url or "").lower()
    if any(k in url for k in ["login", "passport", "verify", "captcha"]):
        return True
    try:
        has_qr = page.locator("text=/扫码登录|验证码登录|请完成安全验证|滑块验证/").count() > 0
        return has_qr
    except Exception:
        return False


def extract_creator_info(page) -> dict:
    info = {"nickname": "", "metrics": {}}
    try:
        js = """() => {
            const out = { nickname: '', texts: [] };
            const nameEl = document.querySelector('[class*="name" i], [class*="nick" i], [class*="author" i]');
            if (nameEl && nameEl.innerText) {
                const t = nameEl.innerText.trim().split('\\n')[0];
                if (t && t.length <= 30) out.nickname = t;
            }
            const bodyTxt = (document.body && document.body.innerText) ? document.body.innerText : '';
            out.texts = bodyTxt.split('\\n').map(s => s.trim()).filter(Boolean).slice(0, 60);
            return out;
        }"""
        res = page.evaluate(js)
        if res.get("nickname"):
            info["nickname"] = res["nickname"]
        texts = res.get("texts") or []
        for idx, line in enumerate(texts):
            if line in ("粉丝", "总粉丝数", "关注我的") and idx > 0 and texts[idx - 1]:
                info["metrics"]["followersLabel"] = texts[idx - 1]
            elif line in ("获赞", "总获赞", "点赞") and idx > 0 and texts[idx - 1]:
                info["metrics"]["likesLabel"] = texts[idx - 1]
            elif line in ("作品", "作品数", "发布作品") and idx > 0 and texts[idx - 1]:
                info["metrics"]["worksLabel"] = texts[idx - 1]
    except Exception:
        pass
    return info


def launch_visible_chrome_cdp(p, profile_dir: str, exe: str):
    Path(profile_dir).mkdir(parents=True, exist_ok=True)
    port = find_free_port()

    cmd = [
        exe,
        f"--user-data-dir={profile_dir}",
        f"--remote-debugging-port={port}",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-blink-features=AutomationControlled",
        "--window-size=1320,860",
        "--window-position=100,60",
        "--new-window",
        "about:blank",
    ]

    popen_kwargs = {}
    if sys.platform == "win32":
        si = subprocess.STARTUPINFO()
        si.dwFlags |= subprocess.STARTF_USESHOWWINDOW
        si.wShowWindow = 1  # SW_SHOWNORMAL
        popen_kwargs["startupinfo"] = si
        popen_kwargs["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP

    proc = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, **popen_kwargs)

    # Wait up to 15s for CDP endpoint
    cdp_url = f"http://127.0.0.1:{port}/json/version"
    ready = False
    for _ in range(30):
        if proc.poll() is not None:
            raise RuntimeError("Chrome 进程意外退出，可能配置文件被占用")
        try:
            with urllib.request.urlopen(cdp_url, timeout=1.0) as resp:
                if resp.status == 200:
                    ready = True
                    break
        except Exception:
            time.sleep(0.5)

    if not ready:
        proc.terminate()
        raise RuntimeError("等待 Chrome CDP 调试端口超时")

    bring_pid_to_front(proc.pid)
    browser = p.chromium.connect_over_cdp(f"http://127.0.0.1:{port}")
    ctx = browser.contexts[0] if browser.contexts else browser.new_context(viewport={"width": 1320, "height": 860})
    page = ctx.pages[0] if ctx.pages else ctx.new_page()
    return proc, browser, ctx, page


def close_chrome_cdp(proc, browser):
    try:
        if browser:
            browser.close()
    except Exception:
        pass
    try:
        if proc and proc.poll() is None:
            proc.terminate()
            proc.wait(timeout=3)
    except Exception:
        try:
            if proc and proc.poll() is None:
                proc.kill()
        except Exception:
            pass


def wait_until_proc_exits(proc, max_seconds: int = 900):
    deadline = time.time() + max_seconds
    while time.time() < deadline:
        if proc.poll() is not None:
            break
        time.sleep(1.0)


def cmd_login(args):
    exe = find_browser_exe()
    if not exe:
        emit("error", "未检测到 Chrome 或 Edge 浏览器")
        sys.exit(1)

    qr_out = args.qr_out
    if qr_out:
        Path(qr_out).parent.mkdir(parents=True, exist_ok=True)

    emit("status", "🌐 正在启动可见 Chrome 窗口并加载抖音创作者中心扫码页...")
    with sync_playwright() as p:
        proc, browser, ctx, page = launch_visible_chrome_cdp(p, args.profile, exe)
        try:
            page.goto("https://creator.douyin.com/", wait_until="domcontentloaded", timeout=45000)
            time.sleep(2.5)
            bring_pid_to_front(proc.pid)

            # Click "我是创作者" / "扫码登录" / "立即登录" if landing page shows a trigger button
            for btn_txt in ["我是创作者", "扫码登录", "立即登录", "登录"]:
                try:
                    btn = page.locator(f"button:has-text('{btn_txt}'), a:has-text('{btn_txt}'), text='{btn_txt}'").first
                    if btn.count() > 0 and btn.is_visible():
                        btn.click()
                        time.sleep(1.5)
                        break
                except Exception:
                    pass

            emit("need_user_action", "📱 二维码已同步到下方预览框与弹出 Chrome 窗口，请用手机抖音 App 扫码登录！")

            deadline = time.time() + 180
            authorized = False
            last_qr_ts = 0.0

            while time.time() < deadline:
                if proc.poll() is not None:
                    break
                url = (page.url or "").lower()
                if "creator.douyin.com" in url and not is_login_or_captcha_page(page):
                    if any(k in url for k in ["creator-micro", "/home", "/content"]):
                        authorized = True
                        break

                now = time.time()
                if qr_out and now - last_qr_ts >= 2.2:
                    try:
                        # Prefer cropping onto login modal if visible, else full page
                        modal = page.locator("[class*='login' i], [class*='qrcode' i], [role='dialog']").first
                        if modal.count() > 0 and modal.is_visible():
                            box = modal.bounding_box()
                            if box and box["width"] >= 220 and box["height"] >= 220:
                                modal.screenshot(path=qr_out, type="png")
                            else:
                                page.screenshot(path=qr_out, type="png")
                        else:
                            page.screenshot(path=qr_out, type="png")
                        last_qr_ts = now
                        emit("qr_updated", "", {"path": qr_out})
                    except Exception:
                        pass

                time.sleep(1.0)

            if qr_out and os.path.exists(qr_out):
                try:
                    os.remove(qr_out)
                except Exception:
                    pass

            if authorized:
                time.sleep(2.0)
                info = extract_creator_info(page)
                emit("auth_result", "✅ 抖音创作者中心登录成功！本地凭证已永久保存。", {
                    "authorized": True,
                    "nickname": info.get("nickname", ""),
                    "metrics": info.get("metrics", {}),
                })
            else:
                emit("auth_result", "⚠️ 等待扫码超时或窗口被关闭，未检测到完整授权状态。", {"authorized": False})
        finally:
            close_chrome_cdp(proc, browser)


def cmd_check(args):
    exe = find_browser_exe()
    if not exe:
        emit("error", "未检测到 Chrome 或 Edge 浏览器")
        sys.exit(1)

    emit("status", "🔄 正在检查本地持久化抖音授权与账号数据...")
    with sync_playwright() as p:
        proc, browser, ctx, page = launch_visible_chrome_cdp(p, args.profile, exe)
        try:
            page.goto("https://creator.douyin.com/creator-micro/home", wait_until="domcontentloaded", timeout=45000)
            time.sleep(3.5)

            if is_login_or_captcha_page(page):
                emit("auth_result", "⚠️ 账号尚未登录或登录凭证已过期，请点击「扫码登录创作者中心」。", {"authorized": False})
            else:
                info = extract_creator_info(page)
                emit("auth_result", "✅ 抖音账号授权有效，已刷新创作者数据。", {
                    "authorized": True,
                    "nickname": info.get("nickname", ""),
                    "metrics": info.get("metrics", {}),
                })
        finally:
            close_chrome_cdp(proc, browser)


def set_local_file_via_cdp(ctx, page, file_path: str):
    """通过 CDP DOM.setFileInputFiles 直接传入本地绝对路径，绕过 Playwright connect_over_cdp 50MB 传输限制。"""
    abs_path = os.path.abspath(file_path)
    cdp = ctx.new_cdp_session(page)
    try:
        cdp.send("DOM.enable")
        res = cdp.send(
            "Runtime.evaluate",
            {
                "expression": (
                    "document.querySelector(\"input[type='file'][accept*='video' i]\") || "
                    "document.querySelector(\"input[type='file']\")"
                ),
                "returnByValue": False,
            },
        )
        obj_id = (res.get("result") or {}).get("objectId")
        if obj_id:
            desc = cdp.send("DOM.describeNode", {"objectId": obj_id})
            backend_id = (desc.get("node") or {}).get("backendNodeId")
            if backend_id:
                cdp.send("DOM.setFileInputFiles", {"backendNodeId": backend_id, "files": [abs_path]})
            else:
                cdp.send("DOM.setFileInputFiles", {"objectId": obj_id, "files": [abs_path]})
            return
        doc = cdp.send("DOM.getDocument", {"depth": -1, "pierce": True})
        root_id = (doc.get("root") or {}).get("nodeId")
        node = cdp.send("DOM.querySelector", {"nodeId": root_id, "selector": "input[type='file']"})
        node_id = node.get("nodeId")
        if not node_id:
            raise RuntimeError("未能定位到页面上的 <input type='file'> 上传控件")
        cdp.send("DOM.setFileInputFiles", {"nodeId": node_id, "files": [abs_path]})
    finally:
        try:
            cdp.detach()
        except Exception:
            pass


def _dismiss_popups(page):
    try:
        page.keyboard.press("Escape")
        time.sleep(0.3)
        hdr = page.locator("text=基础信息").first
        if hdr.count() > 0 and hdr.is_visible():
            hdr.click(force=True)
            time.sleep(0.4)
    except Exception:
        pass


def _upload_single_cover_slot(page, slot_selectors, img_path: str) -> bool:
    if not img_path or not os.path.exists(img_path):
        return False
    _dismiss_popups(page)
    for sel in slot_selectors:
        try:
            btn = page.locator(sel).first
            if btn.count() == 0 or not btn.is_visible():
                continue
            btn.scroll_into_view_if_needed()
            time.sleep(0.3)
            # If selector is the caption label below the thumbnail ("竖封面3:4"/"横封面4:3"), click the thumbnail card 60px above it first
            if "竖封面" in sel or "横封面" in sel:
                box = btn.bounding_box()
                if box:
                    page.mouse.click(box["x"] + box["width"] / 2, box["y"] - 60)
                else:
                    btn.click(force=True)
            else:
                btn.click(force=True)
            time.sleep(2.2)

            up_btn = page.locator("text=上传封面").last
            uploaded = False
            if up_btn.count() > 0 and up_btn.is_visible():
                try:
                    with page.expect_file_chooser(timeout=5000) as fc_info:
                        up_btn.click(force=True)
                    fc_info.value.set_files(img_path)
                    uploaded = True
                except Exception:
                    pass
            if not uploaded:
                inp = page.locator("input[type='file'][accept*='image' i]").last
                if inp.count() > 0:
                    inp.set_input_files(img_path)
                    uploaded = True
            if not uploaded:
                continue

            time.sleep(2.5)
            clicked_any = False
            for confirm_txt in ["保存", "完成", "确认", "应用"]:
                c_btns = page.locator(f"button:has-text('{confirm_txt}')")
                for idx in range(c_btns.count() - 1, -1, -1):
                    c_btn = c_btns.nth(idx)
                    if c_btn.is_visible() and not c_btn.is_disabled():
                        c_btn.click()
                        time.sleep(2.0)
                        clicked_any = True
                        break
            if clicked_any:
                return True
        except Exception:
            pass
    return False


def apply_custom_covers(page, cover_path: str):
    """在视频转码就绪后上传自定义竖/横封面，避免被抖音转码首帧覆盖。"""
    if not cover_path or not os.path.exists(cover_path):
        return
    emit("status", f"🖼️ 正在上传自定义高清封面图：{cover_path}")
    v_ok = _upload_single_cover_slot(
        page,
        ["text=竖封面3:4", "text=/选择封面|上传封面|设置封面|修改封面/"],
        cover_path,
    )
    sibling_16x9 = Path(cover_path).parent / "douyin_cover_16x9.png"
    h_ok = False
    if sibling_16x9.exists() and str(sibling_16x9) != str(cover_path):
        h_ok = _upload_single_cover_slot(page, ["text=横封面4:3"], str(sibling_16x9))
    if v_ok or h_ok:
        emit("status", f"✅ 已自动上传并保存自定义封面（竖封面={v_ok}, 横封面={h_ok}）！")


def cmd_publish(args):
    exe = find_browser_exe()
    if not exe:
        emit("error", "未检测到 Chrome 或 Edge 浏览器")
        sys.exit(1)

    cfg = json.loads(Path(args.config).read_text(encoding="utf-8-sig"))
    video_path = cfg.get("videoPath", "")
    cover_path = cfg.get("coverPath", "")
    title = (cfg.get("title") or "").strip()[:30]
    caption = (cfg.get("caption") or "").strip()
    hashtags = [str(h).strip().lstrip("#") for h in (cfg.get("hashtags") or []) if str(h).strip()]
    mode = cfg.get("mode", "review")

    if not video_path or not os.path.exists(video_path):
        emit("error", f"视频文件不存在: {video_path}")
        sys.exit(1)

    full_caption = caption
    if hashtags:
        tag_str = " ".join(f"#{h}" for h in hashtags[:5])
        if tag_str not in full_caption:
            full_caption = f"{full_caption}\n{tag_str}".strip()

    copy_to_clipboard(f"{title}\n{full_caption}".strip())
    emit("status", "🌐 正在打开可见 Chrome 进入抖音创作者发布页（文案已同步复制剪贴板兜底）...")

    with sync_playwright() as p:
        proc, browser, ctx, page = launch_visible_chrome_cdp(p, args.profile, exe)
        try:
            page.goto("https://creator.douyin.com/creator-micro/content/upload", wait_until="domcontentloaded", timeout=45000)
            time.sleep(2.5)
            bring_pid_to_front(proc.pid)

            if is_login_or_captcha_page(page):
                emit("need_user_action", "⚠️ 检测到抖音登录或安全验证，请直接在弹出的 Chrome 窗口中手动完成验证，完成后将自动继续上传...")

            file_ready = False
            deadline = time.time() + 180
            while time.time() < deadline:
                if proc.poll() is not None:
                    emit("error", "浏览器窗口被手动关闭")
                    sys.exit(1)
                try:
                    loc = page.locator("input[type='file']").first
                    if loc.count() > 0:
                        file_ready = True
                        break
                except Exception:
                    pass
                time.sleep(1.5)

            if not file_ready:
                emit("error", "等待上传界面超时，请确认已成功进入抖音上传页。")
                sys.exit(1)

            emit("status", f"📤 正在上传视频文件: {os.path.basename(video_path)} ...")
            set_local_file_via_cdp(ctx, page, video_path)

            form_deadline = time.time() + 120
            title_filled = False
            caption_filled = False
            while time.time() < form_deadline:
                if proc.poll() is not None:
                    break
                try:
                    t_loc = page.locator("input[placeholder*='标题' i], input[maxlength='30']").first
                    if not title_filled and t_loc.count() > 0 and t_loc.is_visible():
                        if title:
                            t_loc.click()
                            t_loc.fill(title)
                        title_filled = True

                    c_loc = page.locator("[contenteditable='true'], textarea[placeholder*='作品简介' i], textarea[placeholder*='描述' i]").first
                    if not caption_filled and c_loc.count() > 0 and c_loc.is_visible():
                        if full_caption:
                            c_loc.click()
                            page.keyboard.press("Control+A")
                            page.keyboard.press("Backspace")
                            try:
                                c_loc.fill(full_caption)
                            except Exception:
                                page.keyboard.insert_text(full_caption)
                        _dismiss_popups(page)
                        caption_filled = True

                    if title_filled and caption_filled:
                        break
                except Exception:
                    pass
                time.sleep(1.5)

            out_dir = Path(video_path).parent

            if mode == "publish":
                emit("status", "⏳ 正在等待视频上传转码完成，然后再锁定自定义封面并点击「发布」...")
                pub_deadline = time.time() + 180
                pub_clicked = False
                last_diag_ts = 0.0
                cover_applied = False
                while time.time() < pub_deadline:
                    if proc.poll() is not None:
                        emit("error", "浏览器窗口被手动关闭")
                        sys.exit(1)

                    if is_login_or_captcha_page(page):
                        shot = out_dir / "douyin_verify_needed.png"
                        try:
                            page.screenshot(path=str(shot), type="png")
                        except Exception:
                            pass
                        emit("need_user_action", "⚠️ 检测到抖音登录或安全验证，请在弹出的 Chrome 窗口中手动完成后再发布。")
                        wait_until_proc_exits(proc, max_seconds=900)
                        return

                    # Dismiss lingering cover modal if "设置封面" + "保存" is still covering the page
                    try:
                        modal_save = page.locator("[class*='modal' i] button:has-text('保存'), [role='dialog'] button:has-text('保存'), button:has-text('保存')").last
                        if page.locator("text=设置封面").count() > 0 and modal_save.count() > 0 and modal_save.is_visible():
                            modal_save.click()
                            time.sleep(1.5)
                    except Exception:
                        pass

                    try:
                        state = page.evaluate("""() => {
                            const rawTxt = (document.body && document.body.innerText) || '';
                            // Exclude static tooltip "点击发布后，如作品还在上传中，请勿关闭页面，等待上传发布完成。"
                            const txt = rawTxt.replace(/点击发布后[^。]*上传发布完成[。.]?/g, '');
                            const uploading = /正在上传|视频上传中|转码中|校验中|\\b\\d{1,2}(?:\\.\\d+)?%/.test(txt);
                            const btns = Array.from(document.querySelectorAll('button, [role="button"], div, span'));
                            let targetIdx = -1;
                            let bestScore = -1;
                            btns.forEach((b, idx) => {
                                if (b.children && b.children.length > 2) return;
                                const t = (b.innerText || '').replace(/\\s+/g, '');
                                if (t !== '发布' && t !== '立即发布') return;
                                const r = b.getBoundingClientRect();
                                const st = window.getComputedStyle(b);
                                if (r.width < 55 || r.width > 260 || r.height < 26 || r.height > 64 || st.display === 'none' || st.visibility === 'hidden') return;
                                const disabled = b.disabled || b.getAttribute('aria-disabled') === 'true' || st.pointerEvents === 'none';
                                if (disabled) return;
                                const isBtnTag = b.tagName === 'BUTTON' || b.getAttribute('role') === 'button' ? 10000 : 0;
                                const score = isBtnTag + r.top;
                                if (score >= bestScore) {
                                    bestScore = score;
                                    targetIdx = idx;
                                }
                            });
                            return { uploading, targetIdx };
                        }""")
                        now = time.time()
                        if now - last_diag_ts >= 15.0:
                            emit("status", f"🔎 发布前状态检测: uploading={state.get('uploading')}, publishBtnFound={state.get('targetIdx', -1) >= 0}")
                            last_diag_ts = now

                        if not state.get("uploading") and state.get("targetIdx", -1) >= 0:
                            if not cover_applied:
                                apply_custom_covers(page, cover_path)
                                cover_applied = True
                                continue
                            try:
                                page.evaluate("() => window.scrollTo(0, document.body.scrollHeight)")
                            except Exception:
                                pass
                            btn = page.locator("button, [role='button'], div, span").nth(state["targetIdx"])
                            btn.scroll_into_view_if_needed()
                            time.sleep(0.4)
                            pre_shot = out_dir / "douyin_pre_publish.png"
                            try:
                                page.screenshot(path=str(pre_shot), type="png")
                            except Exception:
                                pass
                            btn.click()
                            pub_clicked = True
                            emit("status", "🚀 已点击「发布」，正在等待抖音提交结果...")
                            break
                    except Exception:
                        pass
                    time.sleep(2.0)

                if not pub_clicked:
                    timeout_shot = out_dir / "douyin_pre_publish.png"
                    try:
                        page.screenshot(path=str(timeout_shot), type="png")
                    except Exception:
                        pass
                    emit(
                        "need_user_action",
                        "⚠️ 等待上传就绪或定位「发布」按钮超时，已保留发布页，请在 Chrome 窗口手动核对并点击「发布」。",
                    )
                    wait_until_proc_exits(proc, max_seconds=900)
                    return

                verify_deadline = time.time() + 45
                published_ok = False
                while time.time() < verify_deadline:
                    if proc.poll() is not None:
                        break
                    cur_url = (page.url or "").lower()
                    try:
                        body_txt = page.evaluate("() => (document.body && document.body.innerText) || ''")
                    except Exception:
                        body_txt = ""
                    if is_login_or_captcha_page(page) or any(
                        w in body_txt for w in ["安全验证", "短信验证", "获取验证码", "滑块", "验证手机号", "扫码验证"]
                    ):
                        shot = out_dir / "douyin_verify_needed.png"
                        try:
                            page.screenshot(path=str(shot), type="png")
                        except Exception:
                            pass
                        emit("need_user_action", "⚠️ 发布前触发了抖音短信/滑块安全验证，请在 Chrome 窗口中手动完成验证后即可发表！")
                        wait_until_proc_exits(proc, max_seconds=900)
                        return
                    if "content/manage" in cur_url or "发布成功" in body_txt or "作品已发布" in body_txt or "作品管理" in body_txt:
                        published_ok = True
                        break
                    time.sleep(1.5)

                if "content/manage" not in (page.url or "").lower():
                    try:
                        page.goto("https://creator.douyin.com/creator-micro/content/manage", wait_until="domcontentloaded", timeout=30000)
                    except Exception:
                        pass
                time.sleep(4.0)
                verify_shot = out_dir / "douyin_published_verify.png"
                try:
                    page.screenshot(path=str(verify_shot), type="png")
                except Exception:
                    pass
                try:
                    manage_txt = page.evaluate("() => (document.body && document.body.innerText) || ''")
                except Exception:
                    manage_txt = ""
                snippet = (title or "")[:10].strip()
                found_in_manage = bool(snippet and snippet in manage_txt)
                emit(
                    "published",
                    f"✅ 作品已提交发布！已跳转到抖音「作品管理」并保存核验截图（{'已检索到标题' if found_in_manage else '请查看截图确认审核中状态'}）。",
                    {
                        "published": published_ok or found_in_manage or ("content/manage" in (page.url or "").lower()),
                        "titleFoundInManage": found_in_manage,
                        "url": page.url,
                        "screenshot": str(verify_shot),
                    },
                )
                return

            apply_custom_covers(page, cover_path)

            if mode == "draft":
                try:
                    draft_btn = page.locator("button:has-text('存草稿')").first
                    if draft_btn.count() > 0 and draft_btn.is_visible():
                        draft_btn.click()
                        emit("status", "💾 已为您点击「存草稿」，请等待数秒确认提示...")
                        time.sleep(4.0)
                except Exception:
                    pass

            emit(
                "ready_for_confirm",
                "✅ 视频与标题文案已推送至抖音创作者中心！请在弹出的 Chrome 窗口中核对画面、封面与发布设置，点击「发布」或「存草稿」后再关闭该 Chrome 窗口。",
            )
            wait_until_proc_exits(proc, max_seconds=900)
        finally:
            close_chrome_cdp(proc, browser)


def cmd_profile(args):
    exe = find_browser_exe()
    if not exe:
        emit("error", "未检测到 Chrome 或 Edge 浏览器")
        sys.exit(1)

    cfg = json.loads(Path(args.config).read_text(encoding="utf-8-sig"))
    bio = (cfg.get("bio") or "").strip()
    cover_img = cfg.get("coverImagePath", "")

    if bio:
        copy_to_clipboard(bio)

    Path(args.profile).mkdir(parents=True, exist_ok=True)
    emit("status", "🌐 正在启动独立 Chrome 窗口打开抖音个人主页（新版简介已复制到剪贴板）...")

    cmd = [
        exe,
        f"--user-data-dir={args.profile}",
        "--no-first-run",
        "--no-default-browser-check",
        "--window-size=1320,860",
        "--window-position=100,60",
        "--new-window",
        "https://www.douyin.com/user/self",
        "https://creator.douyin.com/creator-micro/home",
    ]

    popen_kwargs = {}
    if sys.platform == "win32":
        si = subprocess.STARTUPINFO()
        si.dwFlags |= subprocess.STARTF_USESHOWWINDOW
        si.wShowWindow = 1  # SW_SHOWNORMAL
        popen_kwargs["startupinfo"] = si
        popen_kwargs["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.DETACHED_PROCESS

    proc = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, **popen_kwargs)
    time.sleep(1.5)
    bring_pid_to_front(proc.pid)

    msg = "✅ 已打开抖音主页与创作者中心（新版简介已复制到剪贴板，Ctrl+V 即可粘贴）；"
    if cover_img:
        msg += f" 主页头图路径：{cover_img}。"
    emit("ready_for_confirm", msg)


THEMES = {
    "editorial_gold": {
        "bg": "radial-gradient(circle at 75% 25%, #1d2a44 0%, #0a101d 55%, #05080f 100%)",
        "card_bg": "rgba(15, 23, 42, 0.88)",
        "accent": "#f7d68d",
        "accent2": "#e89249",
        "text": "#f8fafc",
        "muted": "#cbd5e1",
        "grid": "rgba(247, 214, 141, 0.08)",
        "border": "rgba(247, 214, 141, 0.34)",
    },
    "vintage_newspaper": {
        "bg": "linear-gradient(135deg, #f3ead6 0%, #e7dac1 60%, #d8c6a6 100%)",
        "card_bg": "rgba(255, 250, 240, 0.90)",
        "accent": "#991b1b",
        "accent2": "#78350f",
        "text": "#1c1917",
        "muted": "#44403c",
        "grid": "rgba(120, 53, 15, 0.09)",
        "border": "rgba(153, 27, 27, 0.32)",
    },
    "cyber_tech": {
        "bg": "radial-gradient(circle at 80% 20%, #0d3349 0%, #071320 55%, #040911 100%)",
        "card_bg": "rgba(7, 22, 38, 0.88)",
        "accent": "#38bdf8",
        "accent2": "#38d399",
        "text": "#f0f9ff",
        "muted": "#bae6fd",
        "grid": "rgba(56, 189, 248, 0.10)",
        "border": "rgba(56, 189, 248, 0.36)",
    },
    "warm_story": {
        "bg": "radial-gradient(circle at 75% 30%, #432417 0%, #1c100d 55%, #0c0706 100%)",
        "card_bg": "rgba(32, 16, 12, 0.88)",
        "accent": "#fbbf24",
        "accent2": "#fb7185",
        "text": "#fffbeb",
        "muted": "#fde68a",
        "grid": "rgba(251, 191, 36, 0.08)",
        "border": "rgba(251, 191, 36, 0.34)",
    },
}


def extract_clean_monogram(nickname: str, fallback: str = "破局") -> str:
    cleaned = re.sub(r"[^\u4e00-\u9fffA-Za-z0-9]", "", str(nickname or ""))
    if not cleaned:
        return fallback
    return cleaned[:2].upper() if cleaned[:2].isascii() else cleaned[:2]


def cmd_render_banner(args):
    exe = find_browser_exe()
    if not exe:
        emit("error", "未检测到 Chrome 或 Edge 浏览器")
        sys.exit(1)

    cfg = json.loads(Path(args.config).read_text(encoding="utf-8-sig"))
    style = cfg.get("style", "editorial_gold")
    raw_nick = cfg.get("nickname") or "财经破局者"
    nickname = html.escape(raw_nick)
    douyin_id = html.escape(cfg.get("douyinId") or "VibeCut")
    headline = html.escape(cfg.get("headline") or "每天 90 秒 · 看懂大佬绝境翻盘心法")
    subline = html.escape(cfg.get("subline") or "深度拆解商业史 · 硬核传记动画 · 关注不迷路")
    badge = html.escape(cfg.get("badge") or "CREATOR STUDIO · 主页头图")
    cta = html.escape(cfg.get("cta") or "✦ 点击「关注」追更全集 · 评论区领高清思维导图 ✦")
    photo_path = cfg.get("photoPath", "")

    photo_data_uri = ""
    if photo_path and os.path.exists(photo_path):
        ext = Path(photo_path).suffix.lower().lstrip(".") or "jpeg"
        mime = "png" if ext == "png" else "webp" if ext == "webp" else "jpeg"
        b64 = base64.b64encode(Path(photo_path).read_bytes()).decode("ascii")
        photo_data_uri = f"data:image/{mime};base64,{b64}"

    t = THEMES.get(style, THEMES["editorial_gold"])
    emblem_core = html.escape(extract_clean_monogram(raw_nick, "破局"))
    photo_block = (
        f'<div class="photo-frame"><img src="{photo_data_uri}" /></div>'
        if photo_data_uri
        else f'''<div class="emblem-card">
                <div class="emblem-core">{emblem_core}</div>
                <div class="emblem-id">抖音号：{douyin_id}</div>
              </div>'''
    )

    doc_html = f"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<style>
  * {{ box-sizing: border-box; margin: 0; padding: 0; }}
  body {{
    width: 1125px; height: 633px; overflow: hidden; position: relative;
    background: {t['bg']};
    font-family: "Microsoft YaHei UI", "PingFang SC", sans-serif;
    color: {t['text']};
    display: flex; align-items: center; justify-content: space-between;
    padding: 58px 72px;
  }}
  .grid-bg {{
    position: absolute; inset: 0;
    background-image: linear-gradient({t['grid']} 1px, transparent 1px),
                      linear-gradient(90deg, {t['grid']} 1px, transparent 1px);
    background-size: 46px 46px;
    pointer-events: none;
  }}
  .glow-bar {{
    position: absolute; top: 0; left: 0; right: 0; height: 7px;
    background: linear-gradient(90deg, {t['accent2']}, {t['accent']}, {t['accent2']});
  }}
  .left {{
    position: relative; z-index: 2; max-width: 690px;
    display: flex; flex-direction: column; gap: 20px;
  }}
  .badge {{
    display: inline-block; align-self: flex-start;
    padding: 7px 16px; border-radius: 999px;
    border: 1.5px solid {t['accent']};
    color: {t['accent']}; font-size: 15px; font-weight: 800; letter-spacing: 1.4px;
    background: rgba(0,0,0,0.18);
  }}
  .nick {{
    font-size: 26px; font-weight: 800; color: {t['accent2']}; letter-spacing: 0.5px;
  }}
  h1 {{
    font-family: "Songti SC", "SimSun", Georgia, serif;
    font-size: 54px; line-height: 1.22; font-weight: 900;
    text-shadow: 0 6px 24px rgba(0,0,0,0.35);
  }}
  .sub {{
    font-size: 22px; line-height: 1.5; color: {t['muted']}; font-weight: 500;
  }}
  .cta {{
    margin-top: 8px; display: flex; gap: 14px; align-items: center; font-size: 17px; font-weight: 700;
    color: {t['accent']};
  }}
  .right {{
    position: relative; z-index: 2; display: flex; align-items: center; justify-content: center;
  }}
  .photo-frame {{
    width: 270px; height: 340px; border-radius: 18px; overflow: hidden;
    border: 3px solid {t['accent']}; box-shadow: 0 24px 60px rgba(0,0,0,0.45);
    transform: rotate(2deg);
  }}
  .photo-frame img {{ width: 100%; height: 100%; object-fit: cover; }}
  .emblem-card {{
    width: 268px; height: 268px; border-radius: 28px;
    border: 2px solid {t['accent']}; background: rgba(0,0,0,0.22);
    display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 12px;
    box-shadow: 0 24px 60px rgba(0,0,0,0.38); position: relative;
  }}
  .emblem-core {{
    font-family: "Songti SC", Georgia, serif;
    font-size: 64px; font-weight: 900; color: {t['accent']};
  }}
  .emblem-id {{ font-size: 16px; color: {t['muted']}; font-weight: 700; }}
</style>
</head>
<body>
  <div class="grid-bg"></div>
  <div class="glow-bar"></div>
  <div class="left">
    <div class="badge">{badge}</div>
    <div class="nick">@{nickname}</div>
    <h1>{headline}</h1>
    <div class="sub">{subline}</div>
    <div class="cta">{cta}</div>
  </div>
  <div class="right">{photo_block}</div>
</body>
</html>"""

    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=exe, headless=True, args=["--disable-gpu-sandbox"])
        page = browser.new_page(viewport={"width": 1125, "height": 633}, device_scale_factor=1)
        page.set_content(doc_html, wait_until="load")
        page.screenshot(path=str(out_path), type="png")
        browser.close()

    emit("banner_done", "✅ 已渲染 1125×633 高清抖音主页背景头图！", {"path": str(out_path)})


def cmd_render_avatar(args):
    exe = find_browser_exe()
    if not exe:
        emit("error", "未检测到 Chrome 或 Edge 浏览器")
        sys.exit(1)

    cfg = json.loads(Path(args.config).read_text(encoding="utf-8-sig"))
    style = cfg.get("style", "editorial_gold")
    raw_nick = cfg.get("nickname") or "商海破局志"
    monogram = html.escape((cfg.get("monogram") or "").strip()[:4] or extract_clean_monogram(raw_nick, "破局"))
    badge = html.escape((cfg.get("badge") or raw_nick or "商业破局录").strip()[:12])
    t = THEMES.get(style, THEMES["editorial_gold"])
    mono_size = "310px" if len(monogram) <= 2 else "220px" if len(monogram) == 3 else "175px"

    doc_html = f"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<style>
  * {{ box-sizing: border-box; margin: 0; padding: 0; }}
  body {{
    width: 1080px; height: 1080px; overflow: hidden; position: relative;
    background: {t['bg']};
    font-family: "Microsoft YaHei UI", "PingFang SC", sans-serif;
    color: {t['text']};
    display: flex; align-items: center; justify-content: center;
  }}
  .grid {{
    position: absolute; inset: 0;
    background-image: linear-gradient({t['grid']} 2px, transparent 2px),
                      linear-gradient(90deg, {t['grid']} 2px, transparent 2px);
    background-size: 60px 60px;
  }}
  .halo {{
    position: absolute; width: 880px; height: 880px; border-radius: 50%;
    background: radial-gradient(circle, {t['accent']}24 0%, transparent 66%);
  }}
  .outer-ring {{
    position: relative; z-index: 2;
    width: 900px; height: 900px; border-radius: 50%;
    border: 6px solid {t['accent']};
    box-shadow: 0 0 80px {t['accent']}33, inset 0 0 60px rgba(0,0,0,0.42);
    background: rgba(0, 0, 0, 0.22);
    display: flex; flex-direction: column; align-items: center; justify-content: center;
    padding: 72px;
  }}
  .inner-ring {{
    position: absolute; inset: 26px; border-radius: 50%;
    border: 2px dashed {t['border']};
    pointer-events: none;
  }}
  .kline {{
    position: absolute; bottom: 135px; left: 120px; right: 120px; height: 140px; opacity: 0.28;
    pointer-events: none;
  }}
  .top-pill {{
    padding: 10px 28px; border-radius: 999px;
    border: 2px solid {t['accent']};
    background: rgba(0, 0, 0, 0.26);
    color: {t['accent']}; font-size: 26px; font-weight: 800; letter-spacing: 5px;
    margin-bottom: 18px;
  }}
  .mono {{
    font-family: "Songti SC", "SimSun", Georgia, serif;
    font-size: {mono_size}; line-height: 1.04; font-weight: 900;
    background: linear-gradient(160deg, {t['accent']} 0%, {t['text']} 48%, {t['accent2']} 100%);
    -webkit-background-clip: text; -webkit-text-fill-color: transparent;
    filter: drop-shadow(0 16px 32px rgba(0,0,0,0.45));
    letter-spacing: 8px;
  }}
  .sub {{
    margin-top: 22px; font-size: 36px; font-weight: 800; letter-spacing: 6px;
    color: {t['muted']}; text-align: center;
  }}
</style>
</head>
<body>
  <div class="grid"></div>
  <div class="halo"></div>
  <div class="outer-ring">
    <div class="inner-ring"></div>
    <svg class="kline" viewBox="0 0 660 140" fill="none">
      <polyline points="10,120 130,95 230,108 350,65 460,78 640,14" stroke="{t['accent']}" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>
      <circle cx="640" cy="14" r="10" fill="{t['accent2']}"/>
    </svg>
    <div class="top-pill">CREATOR IP</div>
    <div class="mono">{monogram}</div>
    <div class="sub">{badge}</div>
  </div>
</body>
</html>"""

    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=exe, headless=True, args=["--disable-gpu-sandbox"])
        page = browser.new_page(viewport={"width": 1080, "height": 1080}, device_scale_factor=1)
        page.set_content(doc_html, wait_until="load")
        page.screenshot(path=str(out_path), type="png")
        browser.close()

    emit("avatar_done", "✅ 已渲染 1080×1080 高清抖音品牌头像！", {"path": str(out_path)})


def cmd_render_mindmap(args):
    exe = find_browser_exe()
    if not exe:
        emit("error", "未检测到 Chrome 或 Edge 浏览器")
        sys.exit(1)

    cfg = json.loads(Path(args.config).read_text(encoding="utf-8-sig"))
    style = cfg.get("style", "editorial_gold")
    layout = cfg.get("layout", "horizontal")
    t = THEMES.get(style, THEMES["editorial_gold"])

    nickname = html.escape(cfg.get("nickname") or "商海破局志")
    douyin_id = html.escape(cfg.get("douyinId") or "VibeCut")
    central_title = html.escape(cfg.get("centralTitle") or "商业人物绝境翻盘复盘导图")
    subtitle = html.escape(cfg.get("subtitle") or "看懂底层商业决策与破局杠杆")
    tagline = html.escape(cfg.get("tagline") or "关注主页 · 评论区领完整高清导图")
    branches = cfg.get("branches") or []
    takeaways = [html.escape(str(x)) for x in (cfg.get("takeaways") or [])[:3] if str(x).strip()]

    def render_branch_card(b, idx, side=""):
        icon = html.escape(str(b.get("icon") or "💡"))
        b_title = html.escape(str(b.get("title") or f"核心维度 {idx + 1}"))
        b_sum = html.escape(str(b.get("summary") or ""))
        pts = [html.escape(str(p)) for p in (b.get("points") or [])[:4] if str(p).strip()]
        pts_html = "".join(f"<li>{p}</li>" for p in pts)
        sum_html = f'<div class="b-sum">{b_sum}</div>' if b_sum else ""
        side_attr = f' data-side="{side}"' if side else ""
        return f"""
        <div class="branch-card"{side_attr} id="branch-{idx}">
          <div class="b-head">
            <span class="b-num">0{idx + 1}</span>
            <span class="b-icon">{icon}</span>
            <span class="b-title">{b_title}</span>
          </div>
          {sum_html}
          <ul class="b-points">{pts_html}</ul>
        </div>"""

    takeaways_html = "".join(
        f'<div class="tk-item"><span class="tk-idx">心法 0{i + 1}</span><div class="tk-txt">{txt}</div></div>'
        for i, txt in enumerate(takeaways)
    )

    if layout == "vertical":
        width, height = 1080, 1920
        cards_html = "".join(render_branch_card(b, i) for i, b in enumerate(branches))
        doc_html = f"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<style>
  * {{ box-sizing: border-box; margin: 0; padding: 0; }}
  body {{
    width: 1080px; min-height: 1920px; position: relative;
    background: {t['bg']};
    font-family: "Microsoft YaHei UI", "PingFang SC", sans-serif;
    color: {t['text']};
    padding: 52px 54px 44px;
    display: flex; flex-direction: column; gap: 24px;
  }}
  .grid-bg {{
    position: fixed; inset: 0; pointer-events: none;
    background-image: linear-gradient({t['grid']} 1px, transparent 1px),
                      linear-gradient(90deg, {t['grid']} 1px, transparent 1px);
    background-size: 44px 44px;
  }}
  .top-bar {{
    position: relative; z-index: 2;
    display: flex; justify-content: space-between; align-items: center;
    font-size: 18px; font-weight: 800; color: {t['accent']}; letter-spacing: 1px;
  }}
  .pill-badge {{
    padding: 7px 18px; border-radius: 999px;
    border: 1.5px solid {t['accent']}; background: rgba(0,0,0,0.22);
  }}
  .hero-card {{
    position: relative; z-index: 2;
    border-radius: 22px; padding: 30px 34px;
    background: {t['card_bg']};
    border: 2px solid {t['accent']};
    box-shadow: 0 22px 50px rgba(0,0,0,0.34);
  }}
  .hero-kicker {{ font-size: 16px; font-weight: 800; color: {t['accent2']}; letter-spacing: 2px; margin-bottom: 10px; }}
  .hero-card h1 {{
    font-family: "Songti SC", "SimSun", Georgia, serif;
    font-size: 46px; line-height: 1.24; font-weight: 900; margin-bottom: 12px;
  }}
  .hero-sub {{ font-size: 22px; line-height: 1.48; color: {t['muted']}; }}
  .spine-wrap {{
    position: relative; z-index: 2;
    padding-left: 44px;
    display: flex; flex-direction: column; gap: 18px;
  }}
  .spine-line {{
    position: absolute; left: 16px; top: 18px; bottom: 18px; width: 4px;
    border-radius: 4px;
    background: linear-gradient(180deg, {t['accent']}, {t['accent2']});
  }}
  .branch-card {{
    position: relative;
    background: {t['card_bg']};
    border: 1.5px solid {t['border']};
    border-radius: 18px; padding: 20px 24px;
    box-shadow: 0 12px 30px rgba(0,0,0,0.24);
  }}
  .branch-card::before {{
    content: ""; position: absolute; left: -37px; top: 28px;
    width: 18px; height: 18px; border-radius: 50%;
    background: {t['accent']}; border: 4px solid {t['accent2']};
    box-shadow: 0 0 14px {t['accent']};
  }}
  .b-head {{ display: flex; align-items: center; gap: 10px; margin-bottom: 8px; }}
  .b-num {{
    padding: 3px 10px; border-radius: 6px; font-size: 15px; font-weight: 900;
    background: {t['accent']}; color: #0b0f17;
  }}
  .b-icon {{ font-size: 22px; }}
  .b-title {{ font-size: 24px; font-weight: 800; color: {t['accent']}; }}
  .b-sum {{ font-size: 18px; font-weight: 700; color: {t['accent2']}; margin-bottom: 10px; }}
  .b-points {{ padding-left: 22px; display: flex; flex-direction: column; gap: 7px; }}
  .b-points li {{ font-size: 18px; line-height: 1.48; color: {t['text']}; }}
  .takeaways {{
    position: relative; z-index: 2;
    background: {t['card_bg']};
    border: 2px solid {t['accent2']}; border-radius: 18px; padding: 20px 24px;
  }}
  .tk-title {{ font-size: 20px; font-weight: 900; color: {t['accent']}; margin-bottom: 12px; }}
  .tk-grid {{ display: flex; flex-direction: column; gap: 10px; }}
  .tk-item {{ display: flex; align-items: flex-start; gap: 12px; }}
  .tk-idx {{
    flex-shrink: 0; padding: 3px 10px; border-radius: 6px; font-size: 14px; font-weight: 900;
    background: {t['accent2']}; color: #0b0f17;
  }}
  .tk-txt {{ font-size: 18px; line-height: 1.45; color: {t['text']}; font-weight: 600; }}
  .footer {{
    margin-top: auto; position: relative; z-index: 2;
    display: flex; justify-content: space-between; align-items: center;
    padding-top: 14px; border-top: 1px solid {t['border']};
    font-size: 17px; color: {t['muted']}; font-weight: 700;
  }}
  .footer strong {{ color: {t['accent']}; }}
</style>
</head>
<body>
  <div class="grid-bg"></div>
  <div class="top-bar">
    <span class="pill-badge">商业实战复盘 · 高清思维导图</span>
    <span>@{nickname}</span>
  </div>
  <div class="hero-card">
    <div class="hero-kicker">DEEP BREAKDOWN MINDMAP</div>
    <h1>{central_title}</h1>
    <div class="hero-sub">{subtitle}</div>
  </div>
  <div class="spine-wrap">
    <div class="spine-line"></div>
    {cards_html}
  </div>
  {f'<div class="takeaways"><div class="tk-title">⚡ 普通人可抄作业 · 核心心法</div><div class="tk-grid">{takeaways_html}</div></div>' if takeaways else ''}
  <div class="footer">
    <span><strong>@{nickname}</strong> · 抖音号：{douyin_id}</span>
    <span>{tagline}</span>
  </div>
</body>
</html>"""
    else:
        width, height = 1920, 1280
        split_idx = math.ceil(len(branches) / 2)
        left_cards = "".join(render_branch_card(b, i, "left") for i, b in enumerate(branches[:split_idx]))
        right_cards = "".join(render_branch_card(b, i + split_idx, "right") for i, b in enumerate(branches[split_idx:]))
        doc_html = f"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<style>
  * {{ box-sizing: border-box; margin: 0; padding: 0; }}
  body {{
    width: 1920px; min-height: 1280px; position: relative;
    background: {t['bg']};
    font-family: "Microsoft YaHei UI", "PingFang SC", sans-serif;
    color: {t['text']};
    padding: 42px 52px 34px;
    display: flex; flex-direction: column; gap: 22px;
  }}
  .grid-bg {{
    position: fixed; inset: 0; pointer-events: none;
    background-image: linear-gradient({t['grid']} 1px, transparent 1px),
                      linear-gradient(90deg, {t['grid']} 1px, transparent 1px);
    background-size: 48px 48px;
  }}
  .header-strip {{
    position: relative; z-index: 3;
    display: flex; justify-content: space-between; align-items: center;
  }}
  .pill-badge {{
    padding: 8px 20px; border-radius: 999px; font-size: 17px; font-weight: 800;
    border: 1.5px solid {t['accent']}; color: {t['accent']}; background: rgba(0,0,0,0.22);
    letter-spacing: 1px;
  }}
  .brand-tag {{ font-size: 20px; font-weight: 800; color: {t['accent2']}; }}
  .canvas-stage {{
    position: relative; z-index: 2; flex: 1;
    display: grid; grid-template-columns: 1fr 440px 1fr; gap: 58px; align-items: center;
  }}
  #connectorSvg {{
    position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; z-index: 1;
  }}
  .col-branches {{
    position: relative; z-index: 2;
    display: flex; flex-direction: column; justify-content: center; gap: 20px;
  }}
  .core-node {{
    position: relative; z-index: 2;
    border-radius: 28px; padding: 36px 32px;
    background: {t['card_bg']};
    border: 3px solid {t['accent']};
    box-shadow: 0 0 60px {t['accent']}28, 0 24px 50px rgba(0,0,0,0.42);
    text-align: center;
    display: flex; flex-direction: column; gap: 14px; align-items: center;
  }}
  .core-kicker {{
    padding: 5px 14px; border-radius: 999px; font-size: 14px; font-weight: 900;
    background: {t['accent']}; color: #0a0f18; letter-spacing: 1.5px;
  }}
  .core-node h1 {{
    font-family: "Songti SC", "SimSun", Georgia, serif;
    font-size: 40px; line-height: 1.26; font-weight: 900;
  }}
  .core-sub {{ font-size: 19px; line-height: 1.5; color: {t['muted']}; }}
  .branch-card {{
    background: {t['card_bg']};
    border: 1.5px solid {t['border']};
    border-radius: 18px; padding: 18px 22px;
    box-shadow: 0 14px 32px rgba(0,0,0,0.28);
  }}
  .b-head {{ display: flex; align-items: center; gap: 9px; margin-bottom: 6px; }}
  .b-num {{
    padding: 2px 9px; border-radius: 6px; font-size: 13px; font-weight: 900;
    background: {t['accent']}; color: #0a0f18;
  }}
  .b-icon {{ font-size: 20px; }}
  .b-title {{ font-size: 22px; font-weight: 800; color: {t['accent']}; }}
  .b-sum {{ font-size: 16px; font-weight: 700; color: {t['accent2']}; margin-bottom: 8px; }}
  .b-points {{ padding-left: 20px; display: flex; flex-direction: column; gap: 5px; }}
  .b-points li {{ font-size: 16px; line-height: 1.45; color: {t['text']}; }}
  .takeaways {{
    position: relative; z-index: 3;
    background: {t['card_bg']};
    border: 1.5px solid {t['accent2']}; border-radius: 18px; padding: 18px 24px;
  }}
  .tk-title {{ font-size: 18px; font-weight: 900; color: {t['accent']}; margin-bottom: 10px; }}
  .tk-grid {{ display: grid; grid-template-columns: repeat(3, 1fr); gap: 18px; }}
  .tk-item {{ display: flex; align-items: flex-start; gap: 10px; }}
  .tk-idx {{
    flex-shrink: 0; padding: 3px 9px; border-radius: 6px; font-size: 13px; font-weight: 900;
    background: {t['accent2']}; color: #0a0f18;
  }}
  .tk-txt {{ font-size: 16px; line-height: 1.44; color: {t['text']}; font-weight: 600; }}
  .footer {{
    position: relative; z-index: 3;
    display: flex; justify-content: space-between; align-items: center;
    padding-top: 12px; border-top: 1px solid {t['border']};
    font-size: 16px; color: {t['muted']}; font-weight: 700;
  }}
  .footer strong {{ color: {t['accent']}; }}
</style>
</head>
<body>
  <div class="grid-bg"></div>
  <div class="header-strip">
    <span class="pill-badge">商业实战复盘 · 高清思维导图</span>
    <span class="brand-tag">@{nickname} · 抖音号：{douyin_id}</span>
  </div>
  <div class="canvas-stage" id="stage">
    <svg id="connectorSvg"></svg>
    <div class="col-branches">{left_cards}</div>
    <div class="core-node" id="coreNode">
      <div class="core-kicker">核心商业母题</div>
      <h1>{central_title}</h1>
      <div class="core-sub">{subtitle}</div>
    </div>
    <div class="col-branches">{right_cards}</div>
  </div>
  {f'<div class="takeaways"><div class="tk-title">⚡ 普通人可抄作业 · 核心破局心法</div><div class="tk-grid">{takeaways_html}</div></div>' if takeaways else ''}
  <div class="footer">
    <span><strong>@{nickname}</strong> · 商业人物与底层认知拆解</span>
    <span>{tagline}</span>
  </div>
  <script>
    window.addEventListener('DOMContentLoaded', () => {{
      const stage = document.getElementById('stage');
      const svg = document.getElementById('connectorSvg');
      const core = document.getElementById('coreNode');
      const sr = stage.getBoundingClientRect();
      const cr = core.getBoundingClientRect();
      svg.setAttribute('viewBox', `0 0 ${{sr.width}} ${{sr.height}}`);
      const coreLeftX = cr.left - sr.left;
      const coreRightX = cr.right - sr.left;
      const coreCenterY = cr.top + cr.height / 2 - sr.top;

      document.querySelectorAll('.branch-card').forEach((card) => {{
        const r = card.getBoundingClientRect();
        const side = card.dataset.side;
        const startX = side === 'left' ? coreLeftX : coreRightX;
        const startY = coreCenterY;
        const endX = side === 'left' ? (r.right - sr.left) : (r.left - sr.left);
        const endY = r.top + r.height / 2 - sr.top;
        const dx = (endX - startX) * 0.55;
        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        path.setAttribute('d', `M ${{startX}} ${{startY}} C ${{startX + dx}} ${{startY}}, ${{endX - dx}} ${{endY}}, ${{endX}} ${{endY}}`);
        path.setAttribute('fill', 'none');
        path.setAttribute('stroke', '{t["accent"]}');
        path.setAttribute('stroke-width', '3.5');
        path.setAttribute('stroke-opacity', '0.78');
        svg.appendChild(path);

        const dot = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
        dot.setAttribute('cx', endX);
        dot.setAttribute('cy', endY);
        dot.setAttribute('r', '6');
        dot.setAttribute('fill', '{t["accent2"]}');
        svg.appendChild(dot);
      }});
    }});
  </script>
</body>
</html>"""

    out_path = Path(args.out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=exe, headless=True, args=["--disable-gpu-sandbox"])
        page = browser.new_page(viewport={"width": width, "height": height}, device_scale_factor=1.5)
        page.set_content(doc_html, wait_until="load")
        page.wait_for_timeout(120)
        page.screenshot(path=str(out_path), type="png", full_page=True)
        browser.close()

    emit("mindmap_done", "✅ 已渲染高清商业复盘思维导图！", {"path": str(out_path)})


def cmd_render_carousel(args):
    exe = find_browser_exe()
    if not exe:
        emit("error", "未检测到 Chrome 或 Edge 浏览器")
        sys.exit(1)

    cfg = json.loads(Path(args.config).read_text(encoding="utf-8-sig"))
    style = cfg.get("style", "editorial_gold")
    t = THEMES.get(style, THEMES["editorial_gold"])
    nickname = html.escape(cfg.get("nickname") or "商海破局志")
    douyin_id = html.escape(cfg.get("douyinId") or "VibeCut")
    cards = cfg.get("cards") or []

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    output_files = []

    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=exe, headless=True, args=["--disable-gpu-sandbox"])
        page = browser.new_page(viewport={"width": 1080, "height": 1440}, device_scale_factor=1)

        total = len(cards)
        for idx, card in enumerate(cards):
            ctype = card.get("type") or ("cover" if idx == 0 else "cta" if idx == total - 1 else "point")
            badge = html.escape(str(card.get("badge") or f"第 {idx + 1} 页"))
            headline = html.escape(str(card.get("headline") or ""))
            subline = html.escape(str(card.get("subline") or ""))
            stat = html.escape(str(card.get("highlightStat") or ""))
            quote = html.escape(str(card.get("quote") or ""))
            keyword = html.escape(str(card.get("keyword") or "导图"))
            bullets = [html.escape(str(b)) for b in (card.get("bullets") or [])[:4] if str(b).strip()]

            dots = "".join(
                f'<span class="dot{" active" if i == idx else ""}"></span>'
                for i in range(total)
            )

            if ctype == "cover":
                body_block = f"""
                <div class="cover-wrap">
                  <div class="badge-pill">{badge}</div>
                  <h1 class="cover-h1">{headline}</h1>
                  {f'<div class="stat-hero">{stat}</div>' if stat else ''}
                  <div class="cover-sub">{subline}</div>
                  <div class="swipe-hint">左滑看核心商业拆解 →</div>
                </div>"""
            elif ctype == "cta":
                body_block = f"""
                <div class="cta-wrap">
                  <div class="badge-pill">{badge}</div>
                  <h2 class="cta-h2">{headline}</h2>
                  {f'<div class="quote-box">“{quote}”</div>' if quote else ''}
                  <div class="keyword-box">
                    <div class="kw-label">🎁 免费领全套高清思维导图</div>
                    <div class="kw-main">关注 + 评论区扣【{keyword}】</div>
                    <div class="kw-sub">{subline}</div>
                  </div>
                </div>"""
            else:
                bullets_html = "".join(f'<li><span class="li-bar"></span><span>{b}</span></li>' for b in bullets)
                body_block = f"""
                <div class="point-wrap">
                  <div class="point-top">
                    <span class="point-num">0{idx}</span>
                    <span class="badge-pill">{badge}</span>
                  </div>
                  <h2 class="point-h2">{headline}</h2>
                  {f'<div class="stat-callout">{stat}</div>' if stat else ''}
                  {f'<div class="point-sub">{subline}</div>' if subline else ''}
                  <ul class="point-list">{bullets_html}</ul>
                  {f'<div class="quote-mini">💡 {quote}</div>' if quote else ''}
                </div>"""

            card_html = f"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<style>
  * {{ box-sizing: border-box; margin: 0; padding: 0; }}
  body {{
    width: 1080px; height: 1440px; overflow: hidden; position: relative;
    background: {t['bg']};
    font-family: "Microsoft YaHei UI", "PingFang SC", sans-serif;
    color: {t['text']};
    padding: 76px 76px 64px;
    display: flex; flex-direction: column; justify-content: space-between;
  }}
  .grid-bg {{
    position: absolute; inset: 0;
    background-image: linear-gradient({t['grid']} 1.5px, transparent 1.5px),
                      linear-gradient(90deg, {t['grid']} 1.5px, transparent 1.5px);
    background-size: 54px 54px;
  }}
  .top-bar {{
    position: relative; z-index: 2;
    display: flex; justify-content: space-between; align-items: center;
    font-size: 24px; font-weight: 800; color: {t['muted']};
  }}
  .top-bar strong {{ color: {t['accent']}; }}
  .main-stage {{ position: relative; z-index: 2; flex: 1; display: flex; align-items: center; }}
  .badge-pill {{
    display: inline-block; padding: 10px 24px; border-radius: 999px;
    border: 2px solid {t['accent']}; color: {t['accent']};
    background: rgba(0,0,0,0.22); font-size: 24px; font-weight: 800; letter-spacing: 1.5px;
  }}
  .cover-wrap, .point-wrap, .cta-wrap {{
    width: 100%; display: flex; flex-direction: column; gap: 34px;
  }}
  .cover-h1 {{
    font-family: "Songti SC", "SimSun", Georgia, serif;
    font-size: 86px; line-height: 1.18; font-weight: 900;
    text-shadow: 0 12px 30px rgba(0,0,0,0.38);
  }}
  .stat-hero {{
    display: inline-block; align-self: flex-start;
    padding: 18px 32px; border-radius: 18px;
    background: linear-gradient(90deg, {t['accent']}, {t['accent2']});
    color: #090d16; font-size: 38px; font-weight: 900;
  }}
  .cover-sub {{ font-size: 36px; line-height: 1.52; color: {t['muted']}; font-weight: 600; }}
  .swipe-hint {{
    margin-top: 18px; font-size: 28px; font-weight: 800; color: {t['accent']}; letter-spacing: 2px;
  }}
  .point-top {{ display: flex; align-items: center; gap: 20px; }}
  .point-num {{
    font-family: "Songti SC", Georgia, serif;
    font-size: 86px; font-weight: 900; line-height: 1; color: {t['accent']};
  }}
  .point-h2 {{
    font-family: "Songti SC", "SimSun", Georgia, serif;
    font-size: 58px; line-height: 1.24; font-weight: 900;
  }}
  .stat-callout {{
    padding: 20px 26px; border-radius: 16px;
    background: {t['card_bg']}; border-left: 8px solid {t['accent2']};
    font-size: 32px; font-weight: 900; color: {t['accent']};
  }}
  .point-sub {{ font-size: 30px; line-height: 1.48; color: {t['muted']}; }}
  .point-list {{ list-style: none; display: flex; flex-direction: column; gap: 24px; }}
  .point-list li {{
    display: flex; align-items: flex-start; gap: 18px;
    background: {t['card_bg']}; border: 1.5px solid {t['border']};
    border-radius: 18px; padding: 24px 28px;
    font-size: 30px; line-height: 1.48; font-weight: 600;
  }}
  .li-bar {{
    width: 14px; height: 14px; border-radius: 50%; flex-shrink: 0; margin-top: 15px;
    background: {t['accent']};
  }}
  .quote-mini {{
    font-size: 26px; line-height: 1.48; color: {t['accent']}; font-weight: 700;
  }}
  .cta-h2 {{
    font-family: "Songti SC", "SimSun", Georgia, serif;
    font-size: 64px; line-height: 1.24; font-weight: 900;
  }}
  .quote-box {{
    padding: 30px 34px; border-radius: 22px;
    background: {t['card_bg']}; border: 2px solid {t['border']};
    font-size: 34px; line-height: 1.55; font-weight: 700; color: {t['text']};
  }}
  .keyword-box {{
    padding: 36px 38px; border-radius: 24px;
    background: linear-gradient(135deg, {t['accent']}24, {t['accent2']}24);
    border: 3px solid {t['accent']};
    display: flex; flex-direction: column; gap: 14px;
  }}
  .kw-label {{ font-size: 26px; font-weight: 800; color: {t['accent2']}; }}
  .kw-main {{ font-size: 46px; font-weight: 900; color: {t['accent']}; }}
  .kw-sub {{ font-size: 26px; line-height: 1.48; color: {t['muted']}; }}
  .foot-bar {{
    position: relative; z-index: 2;
    padding-top: 24px; border-top: 1.5px solid {t['border']};
    display: flex; justify-content: space-between; align-items: center;
    font-size: 22px; font-weight: 700; color: {t['muted']};
  }}
  .dots {{ display: flex; gap: 10px; }}
  .dot {{ width: 12px; height: 12px; border-radius: 50%; background: {t['border']}; }}
  .dot.active {{ width: 34px; border-radius: 999px; background: {t['accent']}; }}
</style>
</head>
<body>
  <div class="grid-bg"></div>
  <div class="top-bar">
    <span><strong>@{nickname}</strong> · 商业认知卡片</span>
    <span>{idx + 1} / {total}</span>
  </div>
  <div class="main-stage">{body_block}</div>
  <div class="foot-bar">
    <span>抖音号：{douyin_id} · 点击关注追更</span>
    <div class="dots">{dots}</div>
  </div>
</body>
</html>"""
            out_file = out_dir / f"card_{idx + 1}.png"
            page.set_content(card_html, wait_until="load")
            page.screenshot(path=str(out_file), type="png")
            output_files.append(str(out_file))

        browser.close()

    emit("carousel_done", f"✅ 已渲染 {len(output_files)} 张 1080×1440 爆款图文套卡！", {"files": output_files})


def main():
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_login = sub.add_parser("login")
    p_login.add_argument("--profile", required=True)
    p_login.add_argument("--qr-out", default="")

    p_check = sub.add_parser("check")
    p_check.add_argument("--profile", required=True)

    p_pub = sub.add_parser("publish")
    p_pub.add_argument("--profile", required=True)
    p_pub.add_argument("--config", required=True)

    p_prof = sub.add_parser("profile")
    p_prof.add_argument("--profile", required=True)
    p_prof.add_argument("--config", required=True)

    p_ban = sub.add_parser("render-banner")
    p_ban.add_argument("--config", required=True)
    p_ban.add_argument("--out", required=True)

    p_ava = sub.add_parser("render-avatar")
    p_ava.add_argument("--config", required=True)
    p_ava.add_argument("--out", required=True)

    p_mm = sub.add_parser("render-mindmap")
    p_mm.add_argument("--config", required=True)
    p_mm.add_argument("--out", required=True)

    p_car = sub.add_parser("render-carousel")
    p_car.add_argument("--config", required=True)
    p_car.add_argument("--out-dir", required=True)

    args = parser.parse_args()
    if args.cmd == "login":
        cmd_login(args)
    elif args.cmd == "check":
        cmd_check(args)
    elif args.cmd == "publish":
        cmd_publish(args)
    elif args.cmd == "profile":
        cmd_profile(args)
    elif args.cmd == "render-banner":
        cmd_render_banner(args)
    elif args.cmd == "render-avatar":
        cmd_render_avatar(args)
    elif args.cmd == "render-mindmap":
        cmd_render_mindmap(args)
    elif args.cmd == "render-carousel":
        cmd_render_carousel(args)


if __name__ == "__main__":
    main()
