"""
AETHERA Trusted Windows Desktop Agent & Local NLU Server.
Binds strictly to 127.0.0.1:8765 with a local per-install bearer token.
"""

from __future__ import annotations

import os
import re
import secrets
from pathlib import Path
from typing import Any

from fastapi import FastAPI, Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
import uvicorn

from local_nlu import get_model_path, get_process_rss_mb, is_model_available, plan_with_local_llm
from windows_executor import ALLOWED_HOTKEYS, APP_LAUNCH_MAP, execute_desktop_action
from windows_observer import observe_windows_screen

ALLOWED_DESKTOP_TYPES = {
    "OPEN_APP",
    "WINDOW_OP",
    "UIA_CLICK",
    "UIA_TYPE",
    "HOTKEY",
    "FIND_LATEST_FILE",
    "DESKTOP_SCROLL",
}
ALLOWED_ORIGIN_RE = re.compile(
    r"^(?:chrome-extension://[a-z0-9]+|moz-extension://[a-z0-9-]+|http://(?:127\.0\.0\.1|localhost)(?::\d+)?)$",
    re.IGNORECASE,
)


def _load_or_create_token() -> str:
    local_app = Path(os.environ.get("LOCALAPPDATA", str(Path.home() / "AppData" / "Local")))
    tok_path = local_app / "Aethera" / "desktop_agent_token.txt"
    tok_path.parent.mkdir(parents=True, exist_ok=True)
    if tok_path.exists():
        val = tok_path.read_text(encoding="utf-8").strip()
        if len(val) >= 16:
            return val
    val = secrets.token_urlsafe(24)
    tok_path.write_text(val, encoding="utf-8")
    return val


AGENT_TOKEN = _load_or_create_token()

app = FastAPI(title="AETHERA Desktop Agent", version="1.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=ALLOWED_ORIGIN_RE.pattern,
    allow_methods=["GET", "POST"],
    allow_headers=["Authorization", "Content-Type"],
)


def _require_auth(authorization: str | None) -> None:
    if not authorization or authorization != f"Bearer {AGENT_TOKEN}":
        raise HTTPException(status_code=401, detail="Unauthorized local agent request")


class PlanReq(BaseModel):
    instruction: str
    browserObservation: dict[str, Any] | None = None
    includeWindows: bool = True
    history: list[dict[str, str]] | None = None


class ExecReq(BaseModel):
    action: dict[str, Any]


@app.get("/pair")
def pair_local_extension(origin: str | None = Header(default=None)) -> dict[str, str]:
    """Allows local Chrome/Edge extension on 127.0.0.1 to retrieve the session token."""
    if origin and not ALLOWED_ORIGIN_RE.match(origin.strip()):
        raise HTTPException(status_code=403, detail="Unauthorized origin for local pairing")
    return {"token": AGENT_TOKEN}


@app.get("/health")
def health() -> dict[str, Any]:
    return {
        "ok": True,
        "modelAvailable": is_model_available(),
        "modelPath": str(get_model_path()),
        "rssMb": get_process_rss_mb(),
    }


@app.get("/observe")
def observe(include_ocr: bool = False, authorization: str | None = Header(default=None)) -> dict[str, Any]:
    _require_auth(authorization)
    return {"ok": True, "observation": observe_windows_screen(include_ocr=include_ocr)}


@app.post("/plan")
def plan(req: PlanReq, authorization: str | None = Header(default=None)) -> dict[str, Any]:
    _require_auth(authorization)
    win_obs = observe_windows_screen(include_ocr=False) if req.includeWindows else None
    try:
        return plan_with_local_llm(
            instruction=req.instruction,
            browser_obs=req.browserObservation,
            windows_obs=win_obs,
            history=req.history,
        )
    except Exception as exc:
        return {"ok": False, "error": str(exc)}


@app.post("/execute")
def execute(req: ExecReq, authorization: str | None = Header(default=None)) -> dict[str, Any]:
    _require_auth(authorization)
    atype = str(req.action.get("type", "")).upper().strip()
    if atype not in ALLOWED_DESKTOP_TYPES:
        raise HTTPException(status_code=400, detail=f"Blocked or unknown desktop action type: {atype}")
    if atype == "OPEN_APP":
        app_name = str(req.action.get("app", "")).lower().strip()
        if app_name not in APP_LAUNCH_MAP:
            raise HTTPException(status_code=400, detail=f"App '{app_name}' is not allowlisted")
    if atype == "HOTKEY":
        combo = str(req.action.get("combo", "")).lower().strip().replace(" ", "")
        if combo not in ALLOWED_HOTKEYS:
            raise HTTPException(status_code=400, detail=f"Hotkey '{combo}' is not allowlisted")
    return execute_desktop_action(req.action)


if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=8765, log_level="warning")
