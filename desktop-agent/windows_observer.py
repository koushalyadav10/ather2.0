"""
AETHERA Windows Screen & UI Automation Observer.
Inspects the foreground window, open windows, accessible UIA controls,
and optionally captures screenshot + local RapidOCR for visual-only text.
"""

from __future__ import annotations

import os
from typing import Any

import uiautomation as auto
import win32gui
import win32process


def _safe_rect(ctrl: Any) -> dict[str, int] | None:
    try:
        r = ctrl.BoundingRectangle
        w = int(r.right - r.left)
        h = int(r.bottom - r.top)
        if w <= 0 or h <= 0:
            return None
        return {"x": int(r.left), "y": int(r.top), "w": w, "h": h}
    except Exception:
        return None


def list_open_windows(limit: int = 15) -> list[dict[str, Any]]:
    windows: list[dict[str, Any]] = []

    def _enum_cb(hwnd: int, _extra: Any) -> bool:
        if not win32gui.IsWindowVisible(hwnd):
            return True
        title = (win32gui.GetWindowText(hwnd) or "").strip()
        if not title:
            return True
        try:
            _, pid = win32process.GetWindowThreadProcessId(hwnd)
        except Exception:
            pid = 0
        windows.append({"hwnd": hwnd, "title": title[:120], "pid": pid})
        return True

    win32gui.EnumWindows(_enum_cb, None)
    return windows[:limit]


def observe_windows_screen(include_ocr: bool = False, max_controls: int = 35) -> dict[str, Any]:
    with auto.UIAutomationInitializerInThread():
        fg = auto.GetForegroundControl()
        fg_title = ""
        fg_class = ""
        controls: list[dict[str, Any]] = []

        if fg is not None:
            try:
                fg_title = (fg.Name or "").strip()[:150]
                fg_class = (fg.ClassName or "").strip()[:80]
            except Exception:
                pass

            # Walk shallow breadth-first UIA tree (skip password fields)
            queue: list[tuple[Any, int]] = [(fg, 0)]
            visited = 0
            while queue and len(controls) < max_controls and visited < 180:
                node, depth = queue.pop(0)
                visited += 1
                try:
                    is_pwd = getattr(node, "IsPassword", False)
                    if is_pwd:
                        continue
                    ctype = (node.ControlTypeName or "").replace("Control", "")
                    name = (node.Name or "").strip()
                    auto_id = (node.AutomationId or "").strip()
                    rect = _safe_rect(node)
                    if rect and name and ctype in {
                        "Button",
                        "Edit",
                        "ComboBox",
                        "CheckBox",
                        "RadioButton",
                        "MenuItem",
                        "TabItem",
                        "ListItem",
                        "TreeItem",
                        "Hyperlink",
                        "Text",
                    }:
                        controls.append(
                            {
                                "name": name[:100],
                                "type": ctype,
                                "automationId": auto_id[:60],
                                "rect": rect,
                            }
                        )
                    if depth < 4:
                        for child in node.GetChildren():
                            queue.append((child, depth + 1))
                except Exception:
                    continue

    result: dict[str, Any] = {
        "foreground": {"title": fg_title, "className": fg_class},
        "openWindows": list_open_windows(12),
        "controls": controls,
    }

    if include_ocr:
        result["ocrText"] = _capture_foreground_ocr()

    return result


def _capture_foreground_ocr() -> list[str]:
    try:
        import mss
        import numpy as np
        from PIL import Image
        from rapidocr_onnxruntime import RapidOCR

        hwnd = win32gui.GetForegroundWindow()
        if not hwnd:
            return []
        left, top, right, bottom = win32gui.GetWindowRect(hwnd)
        w = max(1, right - left)
        h = max(1, bottom - top)
        with mss.mss() as sct:
            shot = sct.grab({"left": left, "top": top, "width": w, "height": h})
            img = Image.frombytes("RGB", shot.size, shot.rgb)
            arr = np.array(img)
        ocr = RapidOCR()
        res, _ = ocr(arr)
        if not res:
            return []
        return [str(item[1]).strip() for item in res if len(item) >= 2 and str(item[1]).strip()][:30]
    except Exception:
        return []
