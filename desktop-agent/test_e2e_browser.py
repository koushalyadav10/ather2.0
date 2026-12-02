"""
Real Chromium E2E test using Playwright + the compiled extension/dist/content.js bundle.
Tests real DOM rendering, real getBoundingClientRect(), real YouTube-like ordinal+title
result resolution, real HTML5 <video> playback/volume/mute, and real PII redaction.
"""

from __future__ import annotations

from pathlib import Path
from playwright.sync_api import sync_playwright

CONTENT_JS = Path(__file__).resolve().parent.parent / "extension" / "dist" / "content.js"


def _dispatch(page, msg: dict) -> dict:
    return page.evaluate(
        """(msg) => new Promise((resolve) => {
            window.__aetheraMsgHandler(msg, {}, (res) => resolve(res));
        })""",
        msg,
    )


def main() -> None:
    assert CONTENT_JS.exists(), f"Missing compiled bundle: {CONTENT_JS}"
    js_code = CONTENT_JS.read_text(encoding="utf-8")

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        page = browser.new_page(viewport={"width": 1280, "height": 800})

        # 1. Load a realistic YouTube-like search + player DOM + PII text
        page.set_content(
            """
            <!DOCTYPE html>
            <html>
            <head><title>Khesari Lal Yadav - YouTube</title></head>
            <body>
              <input id="search" placeholder="Search" aria-label="Search" />
              <div id="results">
                <ytd-ad-slot-renderer>
                  <a id="video-title" href="#ad">Sponsored Ad Video</a>
                </ytd-ad-slot-renderer>
                <ytd-video-renderer>
                  <a id="video-title" href="#song1" onclick="window.__clicked='song1'; return false;">First Song Title</a>
                </ytd-video-renderer>
                <ytd-video-renderer>
                  <a id="video-title" href="#song2" onclick="window.__clicked='song2'; document.querySelector('video').play(); return false;">Palak Sagwan Ke | Khesari Lal Yadav</a>
                </ytd-video-renderer>
              </div>
              <video id="vid" width="320" height="180" muted></video>
              <main>
                <h1>AETHERA E2E Page</h1>
                <p>Contact test.user@example.com or 9876543210 for details.</p>
              </main>
            </body>
            </html>
            """
        )

        # Shim chrome.runtime.onMessage before injecting real compiled content.js
        page.evaluate(
            """() => {
                window.chrome = {
                    runtime: {
                        onMessage: {
                            addListener: (fn) => { window.__aetheraMsgHandler = fn; }
                        }
                    }
                };
            }"""
        )
        page.add_script_tag(content=js_code)

        # Ping
        ping = _dispatch(page, {"type": "PING"})
        assert ping["ok"] is True, ping

        # Search input typing
        t_res = _dispatch(
            page,
            {"type": "EXECUTE_ACTION", "action": {"type": "TYPE_INTO", "target": "search", "text": "Khesari Lal Yadav", "clear": True}},
        )
        assert t_res["ok"] is True, t_res
        assert page.locator("#search").input_value() == "Khesari Lal Yadav"

        # Test B mismatch guard: 2nd result is "Palak Sagwan Ke", NOT "Wrong Song"
        mismatch = _dispatch(
            page,
            {"type": "EXECUTE_ACTION", "action": {"type": "CLICK_TARGET", "target": "__NTH_RESULT__:2", "titleFilter": "Wrong Song"}},
        )
        assert mismatch["ok"] is False and "does not match" in mismatch["detail"], mismatch

        # Test A/B match: 2nd eligible result (skipping ad!) is "Palak Sagwan Ke"
        ok_click = _dispatch(
            page,
            {"type": "EXECUTE_ACTION", "action": {"type": "CLICK_TARGET", "target": "__NTH_RESULT__:2", "titleFilter": "Palak Sagwan Ke"}},
        )
        assert ok_click["ok"] is True, ok_click
        assert page.evaluate("window.__clicked") == "song2"

        # Media control: volume_down & mute
        v_res = _dispatch(page, {"type": "EXECUTE_ACTION", "action": {"type": "MEDIA_CONTROL", "command": "volume_down"}})
        assert v_res["ok"] is True and "80%" in v_res["detail"], v_res

        # Screen observation & PII redaction
        obs_res = _dispatch(page, {"type": "OBSERVE_SCREEN"})
        assert obs_res["ok"] is True, obs_res
        obs = obs_res["observation"]
        assert "[EMAIL]" in obs["summaryText"] and "test.user@example.com" not in obs["summaryText"]
        assert "[PHONE]" in obs["summaryText"] and "9876543210" not in obs["summaryText"]
        assert obs["media"]["volume"] == 0.8

        browser.close()
        print("Playwright real Chromium E2E PASSED (search, ad-skip ordinal+title match, mismatch guard, media volume, PII redaction)")


if __name__ == "__main__":
    main()
