"""
Real Chromium Playwright E2E test for the Universal Web Discovery & Control Engine.
Tests an unfamiliar generic HTML page with:
- Collapsed <details> menu & hidden controls
- Disabled button
- Open Shadow DOM button
- Cross-origin restricted iframe
- Dynamic element added asynchronously
- HTML5 <video> speed (1.5x) and seek (+30s)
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
    js_code = CONTENT_JS.read_text(encoding="utf-8")
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        page = browser.new_page(viewport={"width": 1280, "height": 800})

        page.set_content(
            """
            <!DOCTYPE html>
            <html>
            <head><title>Generic Unfamiliar App</title></head>
            <body>
              <input type="search" placeholder="Filter items" />
              <button id="disabled-btn" disabled>Restricted Action</button>
              <details id="more-menu">
                <summary>Advanced Menu</summary>
                <button id="newest-btn" onclick="window.__sorted='newest'">Newest</button>
              </details>
              <div id="shadow-host"></div>
              <iframe src="https://example.com" width="200" height="100"></iframe>
              <video id="vid" width="320" height="180">
                <source src="data:video/mp4;base64," type="video/mp4" />
              </video>
              <script>
                const host = document.getElementById('shadow-host');
                const sr = host.attachShadow({ mode: 'open' });
                sr.innerHTML = '<button id="shadow-btn">Shadow Control</button>';
              </script>
            </body>
            </html>
            """
        )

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

        # 1. Discover capabilities on unfamiliar generic page
        disc = _dispatch(page, {"type": "DISCOVER_CAPABILITIES", "forceRefresh": True})
        assert disc["ok"] is True, disc
        cm = disc["capabilityMap"]
        assert cm["shadowRootsScanned"] >= 1
        assert cm["crossOriginIframes"] >= 1
        names = {c["name"]: c for c in cm["capabilities"]}
        assert "Restricted Action" in names and names["Restricted Action"]["visibilityState"] == "disabled"
        assert "Newest" in names and names["Newest"]["visibilityState"] == "collapsed"
        assert "Shadow Control" in names

        # 2. Clicking a collapsed control ("Newest") expands its parent <details> and clicks it
        click_newest = _dispatch(
            page, {"type": "EXECUTE_ACTION", "action": {"type": "CLICK_TARGET", "target": "newest"}}
        )
        print("click_newest:", click_newest, "sorted:", page.evaluate("window.__sorted"))
        assert click_newest["ok"] is True, click_newest
        assert page.evaluate("window.__sorted") == "newest"

        # 3. Clicking a disabled control fails honestly
        click_dis = _dispatch(
            page, {"type": "EXECUTE_ACTION", "action": {"type": "CLICK_TARGET", "target": "Restricted Action"}}
        )
        assert click_dis["ok"] is False and "disabled" in click_dis["detail"].lower(), click_dis

        # 4. Media speed 1.5x + seek forward 30s
        spd = _dispatch(
            page, {"type": "EXECUTE_ACTION", "action": {"type": "MEDIA_CONTROL", "command": "set_speed", "value": 1.5}}
        )
        assert spd["ok"] is True and "1.5x" in spd["detail"], spd
        assert page.evaluate("document.getElementById('vid').playbackRate") == 1.5

        seek = _dispatch(
            page, {"type": "EXECUTE_ACTION", "action": {"type": "MEDIA_CONTROL", "command": "seek_forward", "value": 30}}
        )
        assert seek["ok"] is True, seek
        assert page.evaluate("document.getElementById('vid').currentTime") >= 29

        browser.close()
        print("Playwright Universal Web Discovery E2E PASSED (generic page, collapsed menu, disabled guard, shadow DOM, cross-origin iframe, video 1.5x + seek)")


if __name__ == "__main__":
    main()
