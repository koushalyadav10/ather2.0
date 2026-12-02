"""
AETHERA Windows Desktop Automation Executor.
Uses Windows UI Automation (uiautomation), Win32 APIs, and safe Path metadata.
Enforces strict safety boundaries: never bypasses UAC, never runs admin elevation
or arbitrary destructive shell commands.
"""

from __future__ import annotations

import os
import subprocess
import time
from pathlib import Path
from typing import Any

import uiautomation as auto
import win32api
import win32con
import win32gui


APP_LAUNCH_MAP: dict[str, list[str]] = {
    "chrome": ["chrome.exe"],
    "google chrome": ["chrome.exe"],
    "edge": ["msedge.exe"],
    "microsoft edge": ["msedge.exe"],
    "explorer": ["explorer.exe"],
    "file explorer": ["explorer.exe"],
    "files": ["explorer.exe"],
    "notepad": ["notepad.exe"],
    "calculator": ["calc.exe"],
    "calc": ["calc.exe"],
    "whatsapp": ["explorer.exe", "shell:AppsFolder\\5319275A.WhatsAppDesktop_cv1g1gvanyjgm!App"],
    "settings": ["explorer.exe", "ms-settings:"],
}

ALLOWED_HOTKEYS: dict[str, tuple[int, ...]] = {
    "ctrl+l": (win32con.VK_CONTROL, ord("L")),
    "ctrl+t": (win32con.VK_CONTROL, ord("T")),
    "ctrl+w": (win32con.VK_CONTROL, ord("W")),
    "ctrl+c": (win32con.VK_CONTROL, ord("C")),
    "ctrl+v": (win32con.VK_CONTROL, ord("V")),
    "ctrl+a": (win32con.VK_CONTROL, ord("A")),
    "alt+tab": (win32con.VK_MENU, win32con.VK_TAB),
    "alt+f4": (win32con.VK_MENU, win32con.VK_F4),
    "win+d": (win32con.VK_LWIN, ord("D")),
    "win+e": (win32con.VK_LWIN, ord("E")),
    "enter": (win32con.VK_RETURN,),
    "escape": (win32con.VK_ESCAPE,),
}


def _find_window_by_title(query: str) -> int | None:
    q = query.lower().strip()
    matches: list[tuple[int, str]] = []

    def _cb(hwnd: int, _extra: Any) -> bool:
        if not win32gui.IsWindowVisible(hwnd):
            return True
        title = (win32gui.GetWindowText(hwnd) or "").strip()
        if title and q in title.lower():
            matches.append((hwnd, title))
        return True

    win32gui.EnumWindows(_cb, None)
    return matches[0][0] if matches else None


def open_app(app_name: str) -> dict[str, Any]:
    key = app_name.lower().strip()
    cmd = APP_LAUNCH_MAP.get(key)
    if not cmd:
        return {
            "ok": False,
            "detail": f"App '{app_name}' is not in the safe desktop allowlist ({', '.join(sorted(APP_LAUNCH_MAP))}).",
        }
    try:
        subprocess.Popen(cmd, shell=False)
        time.sleep(0.6)
        return {"ok": True, "detail": f"Launched {app_name}"}
    except Exception as exc:
        return {"ok": False, "detail": f"Failed to launch {app_name}: {exc}"}


def window_action(op: str, title_query: str = "") -> dict[str, Any]:
    hwnd = _find_window_by_title(title_query) if title_query else win32gui.GetForegroundWindow()
    if not hwnd:
        return {"ok": False, "detail": f"No visible window matching '{title_query}'"}
    title = win32gui.GetWindowText(hwnd) or title_query
    try:
        if op == "focus":
            win32gui.ShowWindow(hwnd, win32con.SW_RESTORE)
            win32gui.SetForegroundWindow(hwnd)
            return {"ok": True, "detail": f"Switched to window '{title}'"}
        if op == "minimize":
            win32gui.ShowWindow(hwnd, win32con.SW_MINIMIZE)
            return {"ok": True, "detail": f"Minimized '{title}'"}
        if op == "maximize":
            win32gui.ShowWindow(hwnd, win32con.SW_MAXIMIZE)
            return {"ok": True, "detail": f"Maximized '{title}'"}
        if op == "close":
            win32gui.PostMessage(hwnd, win32con.WM_CLOSE, 0, 0)
            return {"ok": True, "detail": f"Sent close request to '{title}'"}
        return {"ok": False, "detail": f"Unsupported window operation: {op}"}
    except Exception as exc:
        return {"ok": False, "detail": f"Window operation failed (OS permission boundary?): {exc}"}


def uia_click(target_name: str) -> dict[str, Any]:
    q = target_name.lower().strip()
    with auto.UIAutomationInitializerInThread():
        fg = auto.GetForegroundControl()
        if fg is None:
            return {"ok": False, "detail": "No foreground window"}
        queue: list[tuple[Any, int]] = [(fg, 0)]
        visited = 0
        while queue and visited < 220:
            node, depth = queue.pop(0)
            visited += 1
            try:
                name = (node.Name or "").strip()
                if name and q in name.lower():
                    r = node.BoundingRectangle
                    if r.right > r.left and r.bottom > r.top:
                        try:
                            node.Click()
                            return {"ok": True, "detail": f"Clicked UIA control '{name}'"}
                        except Exception:
                            cx = int((r.left + r.right) / 2)
                            cy = int((r.top + r.bottom) / 2)
                            auto.Click(cx, cy)
                            return {"ok": True, "detail": f"Clicked '{name}' at ({cx}, {cy})"}
                if depth < 5:
                    for child in node.GetChildren():
                        queue.append((child, depth + 1))
            except Exception:
                continue
    return {"ok": False, "detail": f"No accessible UI control matching '{target_name}'"}


def uia_type(text: str, target_name: str = "") -> dict[str, Any]:
    with auto.UIAutomationInitializerInThread():
        fg = auto.GetForegroundControl()
        if fg is None:
            return {"ok": False, "detail": "No foreground window"}
        if target_name:
            res = uia_click(target_name)
            if not res.get("ok"):
                return res
        auto.SendKeys(text, waitTime=0.05)
        return {"ok": True, "detail": f"Typed {len(text)} chars into active Windows control"}


def send_hotkey(combo: str) -> dict[str, Any]:
    key = combo.lower().strip().replace(" ", "")
    vks = ALLOWED_HOTKEYS.get(key)
    if not vks:
        return {"ok": False, "detail": f"Hotkey '{combo}' is not in safe allowlist"}
    for vk in vks:
        win32api.keybd_event(vk, 0, 0, 0)
    time.sleep(0.05)
    for vk in reversed(vks):
        win32api.keybd_event(vk, 0, win32con.KEYEVENTF_KEYUP, 0)
    return {"ok": True, "detail": f"Pressed hotkey {combo}"}


def find_latest_file(folder_name: str = "Downloads", extension: str = ".pdf", open_explorer: bool = True) -> dict[str, Any]:
    folder_map = {
        "downloads": Path.home() / "Downloads",
        "documents": Path.home() / "Documents",
        "desktop": Path.home() / "Desktop",
    }
    target_dir = folder_map.get(folder_name.lower().strip(), Path.home() / "Downloads")
    if not target_dir.exists():
        return {"ok": False, "detail": f"Folder does not exist: {target_dir}"}

    if open_explorer:
        try:
            subprocess.Popen(["explorer.exe", str(target_dir)], shell=False)
        except Exception:
            pass

    ext = extension.lower().strip()
    if ext and not ext.startswith("."):
        ext = "." + ext

    files = [
        p for p in target_dir.iterdir()
        if p.is_file() and (not ext or p.suffix.lower() == ext)
    ]
    if not files:
        return {"ok": True, "detail": f"Opened {target_dir}. No {ext or 'matching'} files found.", "files": []}

    files.sort(key=lambda p: p.stat().st_mtime, reverse=True)
    latest = files[0]
    st = latest.stat()
    return {
        "ok": True,
        "detail": f"Latest {ext or ''} file in {target_dir.name}: {latest.name} ({st.st_size} bytes)",
        "latestFile": {
            "name": latest.name,
            "path": str(latest),
            "sizeBytes": st.st_size,
            "modifiedEpoch": st.st_mtime,
        },
    }


def execute_desktop_action(action: dict[str, Any]) -> dict[str, Any]:
    atype = str(action.get("type", "")).upper()
    if atype == "OPEN_APP":
        return open_app(str(action.get("app", "")))
    if atype == "WINDOW_OP":
        return window_action(str(action.get("op", "focus")), str(action.get("title", "")))
    if atype == "UIA_CLICK":
        return uia_click(str(action.get("target", "")))
    if atype == "UIA_TYPE":
        return uia_type(str(action.get("text", "")), str(action.get("target", "")))
    if atype == "HOTKEY":
        return send_hotkey(str(action.get("combo", "")))
    if atype == "FIND_LATEST_FILE":
        return find_latest_file(
            str(action.get("folder", "Downloads")),
            str(action.get("extension", ".pdf")),
            bool(action.get("openExplorer", True)),
        )
    if atype == "DESKTOP_SCROLL":
        dy = int(action.get("dy", -3))
        auto.WheelDown(abs(dy)) if dy < 0 else auto.WheelUp(abs(dy))
        return {"ok": True, "detail": f"Scrolled desktop window ({dy})"}
    return {"ok": False, "detail": f"Unsupported desktop action: {atype}"}
