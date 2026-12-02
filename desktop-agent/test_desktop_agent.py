"""
Real integration & benchmark suite for AETHERA Windows Desktop Agent + Local NLU.
Tests actual Windows UI Automation, File Explorer metadata, Notepad launch/close,
and Qwen2.5-1.5B-Instruct Q4_K_M latency/memory/reasoning on Tests A-F.
"""

from __future__ import annotations

import json
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from local_nlu import is_model_available, plan_with_local_llm
from windows_executor import find_latest_file, open_app, window_action
from windows_observer import observe_windows_screen


def main() -> None:
    print("=== 1. Windows UIA Screen Observation (Real OS) ===")
    win_obs = observe_windows_screen(include_ocr=False)
    print("Foreground:", win_obs["foreground"])
    print("Open windows count:", len(win_obs["openWindows"]))
    print("Visible UIA controls count:", len(win_obs["controls"]))
    if len(win_obs["openWindows"]) == 0:
        print("[INFO] Non-interactive desktop session detected (0 visible GUI windows in this shell).")

    print("\n=== 2. Real File Explorer / Downloads PDF Metadata ===")
    dl_res = find_latest_file("Downloads", ".pdf", open_explorer=False)
    print("Downloads PDF check:", dl_res)
    assert dl_res["ok"] is True

    if len(win_obs["openWindows"]) > 0:
        print("\n=== 3. Real Windows App Launch & Close (Notepad) ===")
        launch_res = open_app("notepad")
        print("Launch Notepad:", launch_res)
        assert launch_res["ok"] is True
        time.sleep(0.8)
        win_after = observe_windows_screen(include_ocr=False)
        has_notepad = any("notepad" in w["title"].lower() for w in win_after["openWindows"])
        print("Notepad visible in UIA openWindows:", has_notepad)
        close_res = window_action("close", "Notepad")
        print("Close Notepad:", close_res)
    else:
        print("\n=== 3. Windows App Launch & Close (Skipped in non-interactive shell) ===")

    print("\n=== 4. Local NLU Benchmark & Tests A-F ===")
    # Ensure partial GGUF from earlier test doesn't interfere; get_llm() downloads/caches Qwen2.5-0.5B-Instruct on first call.
    tests = [
        (
            "Test A (YouTube multi-step)",
            "Chrome kholo, YouTube par Khesari Lal Yadav ka latest song search karo, doosra result play karo.",
            {"page": {"origin": "https://www.google.com", "app": "google"}, "results": []},
        ),
        (
            "Test B (Next song)",
            "Ab agla song chalao.",
            {
                "page": {"origin": "https://www.youtube.com", "app": "youtube"},
                "media": {"hasVideo": True, "playing": True, "title": "Song 1"},
            },
        ),
        (
            "Test C (WhatsApp compose with preview)",
            "WhatsApp kholo, Mummy ki chat open karo, unhe message likho: main ghar pahunch gaya hoon. Bhejne se pehle mujhe dikhao.",
            {"page": {"origin": "https://www.youtube.com", "app": "youtube"}},
        ),
        (
            "Test D (Page understanding)",
            "Is page ko achhe se padho aur mujhe batao ki ismein kya important hai.",
            {
                "page": {"origin": "https://example.com", "title": "Quarterly Report", "app": "generic"},
                "headings": ["Quarterly Report", "Revenue up 18%"],
                "summaryText": "Quarterly Report. Revenue grew 18% YoY. Deadline for filing is Friday.",
            },
        ),
        (
            "Test E (File Explorer Downloads PDF)",
            "File Explorer kholo, Downloads mein jao aur meri latest PDF dhoondo.",
            None,
        ),
        (
            "Test F (Recovery / Clarification)",
            "Doosra song play karo.",
            {"page": {"origin": "https://example.com", "app": "generic"}, "results": []},
        ),
    ]

    for name, instr, b_obs in tests:
        res = plan_with_local_llm(instr, browser_obs=b_obs, windows_obs=win_obs, history=[])
        print(f"\n--- {name} ---")
        print("Metrics:", res["metrics"])
        print("Plan:", json.dumps(res["plan"], ensure_ascii=False))


if __name__ == "__main__":
    main()
