"""
Interactive Windows Desktop Acceptance Test Suite (Section 2).
Run this from an interactive Windows desktop session:
    python desktop-agent/run_interactive_acceptance.py
"""

from __future__ import annotations

import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from windows_executor import find_latest_file, open_app, uia_click, uia_type, window_action
from windows_observer import observe_windows_screen


def main() -> None:
    obs0 = observe_windows_screen(include_ocr=False)
    if len(obs0["openWindows"]) == 0:
        print("BLOCKED: Non-interactive Windows session detected (0 visible GUI windows).")
        print("Run this script from your interactive Windows desktop terminal.")
        sys.exit(2)

    print("1) Testing Notepad launch, focus, type, re-observe, and verify...")
    assert open_app("notepad")["ok"] is True
    time.sleep(1.0)
    assert window_action("focus", "Notepad")["ok"] is True
    time.sleep(0.3)
    assert uia_type("Hello AETHERA")["ok"] is True
    time.sleep(0.4)
    obs_np = observe_windows_screen(include_ocr=True)
    print("   Notepad foreground:", obs_np["foreground"])
    print("   Notepad OCR excerpt:", obs_np.get("ocrText", [])[:5])
    assert "notepad" in obs_np["foreground"]["title"].lower()
    window_action("close", "Notepad")

    print("2) Testing Calculator launch and UIA button clicks (2 + 3 =)...")
    assert open_app("calculator")["ok"] is True
    time.sleep(1.2)
    assert window_action("focus", "Calculator")["ok"] is True
    for btn in ["Two", "Plus", "Three", "Equals"]:
        r = uia_click(btn)
        print(f"   Click '{btn}':", r)
    obs_calc = observe_windows_screen(include_ocr=False)
    print("   Calculator controls:", [c["name"] for c in obs_calc["controls"][:10]])
    window_action("close", "Calculator")

    print("3) Testing File Explorer Downloads latest PDF discovery...")
    dl = find_latest_file("Downloads", ".pdf", open_explorer=True)
    print("   Downloads PDF:", dl)
    assert dl["ok"] is True

    print("\nALL INTERACTIVE WINDOWS DESKTOP ACCEPTANCE TESTS PASSED.")


if __name__ == "__main__":
    main()
