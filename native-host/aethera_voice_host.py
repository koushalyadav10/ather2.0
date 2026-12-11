"""
AETHERA Offline Voice Native Messaging Host (Windows)
- Communicates with Chrome/Edge via 4-byte length-prefixed UTF-8 JSON on stdin/stdout.
- Captures 16 kHz mono 16-bit PCM audio locally via Windows winmm.dll (no cloud audio upload).
- Verifies whisper.cpp model integrity via SHA-256 before loading.
- Runs whisper-cli.exe locally and deletes temporary WAV buffers immediately.
"""

from __future__ import annotations

import collections
import ctypes
from ctypes import wintypes
import hashlib
import io
import json
import math
import os
import queue
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
import wave
from pathlib import Path

if sys.platform == "win32":
    import msvcrt

    try:
        if hasattr(sys.stdin, "fileno"):
            msvcrt.setmode(sys.stdin.fileno(), os.O_BINARY)
        if hasattr(sys.stdout, "fileno"):
            msvcrt.setmode(sys.stdout.fileno(), os.O_BINARY)
    except (io.UnsupportedOperation, AttributeError, OSError, ValueError):
        pass

MODEL_FILENAME = "ggml-small-q5_1.bin"
MODEL_VERSION = "whisper-small-q5_1-v1"
SAMPLE_RATE = 16000
CHANNELS = 1
BITS_PER_SAMPLE = 16
CHUNK_MS = 100
CHUNK_BYTES = int(SAMPLE_RATE * (BITS_PER_SAMPLE // 8) * CHANNELS * (CHUNK_MS / 1000.0))


def get_aethera_dirs() -> tuple[Path, Path, Path]:
    local_app = Path(os.environ.get("LOCALAPPDATA", str(Path.home() / "AppData" / "Local")))
    base = local_app / "Aethera"
    return base / "models", base / "bin", base / "native-host"


def compute_sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while True:
            chunk = f.read(1024 * 1024)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest().lower()


def verify_model_and_binary(
    models_dir: Path | None = None,
    bin_dir: Path | None = None,
) -> dict:
    m_dir, b_dir, _ = get_aethera_dirs()
    models_dir = models_dir or m_dir
    bin_dir = bin_dir or b_dir

    model_path = models_dir / MODEL_FILENAME
    manifest_path = models_dir / "manifest.sha256"
    whisper_cli = bin_dir / "whisper-cli.exe"

    if not whisper_cli.exists():
        return {
            "ready": False,
            "model": MODEL_FILENAME,
            "modelPath": str(model_path),
            "sha256Ok": False,
            "version": MODEL_VERSION,
            "detail": f"whisper-cli.exe not found at {whisper_cli}. Run setup_model.ps1 first.",
        }

    if not model_path.exists():
        return {
            "ready": False,
            "model": MODEL_FILENAME,
            "modelPath": str(model_path),
            "sha256Ok": False,
            "version": MODEL_VERSION,
            "detail": f"Offline model {MODEL_FILENAME} missing at {model_path}. Run setup_model.ps1 first.",
        }

    if not manifest_path.exists():
        return {
            "ready": False,
            "model": MODEL_FILENAME,
            "modelPath": str(model_path),
            "sha256Ok": False,
            "version": MODEL_VERSION,
            "detail": f"Checksum manifest missing at {manifest_path}. Re-run setup_model.ps1 to verify model integrity.",
        }

    try:
        manifest_data = json.loads(manifest_path.read_text(encoding="utf-8-sig"))
        expected_hash = str(manifest_data.get("sha256", "")).strip().lower()
        version = str(manifest_data.get("version", MODEL_VERSION))
        if len(expected_hash) != 64:
            raise ValueError("Invalid SHA-256 entry in manifest.sha256")
    except Exception as exc:
        return {
            "ready": False,
            "model": MODEL_FILENAME,
            "modelPath": str(model_path),
            "sha256Ok": False,
            "version": MODEL_VERSION,
            "detail": f"Invalid manifest.sha256: {exc}",
        }

    actual_hash = compute_sha256(model_path)
    if actual_hash != expected_hash:
        return {
            "ready": False,
            "model": MODEL_FILENAME,
            "modelPath": str(model_path),
            "sha256Ok": False,
            "version": version,
            "detail": "Model SHA-256 checksum mismatch (corrupted or tampered file). Re-run setup_model.ps1.",
        }

    return {
        "ready": True,
        "model": MODEL_FILENAME,
        "modelPath": str(model_path),
        "sha256Ok": True,
        "version": version,
        "detail": f"Ready ({MODEL_FILENAME}, SHA-256 verified)",
    }


def pcm_rms(pcm_bytes: bytes) -> float:
    if len(pcm_bytes) < 2:
        return 0.0
    count = len(pcm_bytes) // 2
    samples = struct.unpack(f"<{count}h", pcm_bytes[: count * 2])
    mean_sq = sum(s * s for s in samples) / count
    return math.sqrt(mean_sq)


def transcribe_pcm_with_whisper(
    pcm_bytes: bytes,
    language: str = "auto",
    models_dir: Path | None = None,
    bin_dir: Path | None = None,
) -> dict:
    status = verify_model_and_binary(models_dir=models_dir, bin_dir=bin_dir)
    if not status["ready"]:
        return {"ok": False, "detail": status["detail"]}

    m_dir, b_dir, _ = get_aethera_dirs()
    model_path = (models_dir or m_dir) / MODEL_FILENAME
    whisper_cli = (bin_dir or b_dir) / "whisper-cli.exe"

    lang_arg = "auto" if language not in ("en", "hi") else language
    threads = max(2, min(6, (os.cpu_count() or 4) // 2))

    tmp_wav = None
    t0 = time.perf_counter()
    try:
        with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tf:
            tmp_wav = tf.name
        with wave.open(tmp_wav, "wb") as wf:
            wf.setnchannels(CHANNELS)
            wf.setsampwidth(BITS_PER_SAMPLE // 8)
            wf.setframerate(SAMPLE_RATE)
            wf.writeframes(pcm_bytes)

        creation_flags = 0x08000000 if sys.platform == "win32" else 0  # CREATE_NO_WINDOW
        proc = subprocess.run(
            [
                str(whisper_cli),
                "-m",
                str(model_path),
                "-f",
                tmp_wav,
                "-l",
                lang_arg,
                "-nt",
                "-np",
                "-t",
                str(threads),
            ],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=30,
            creationflags=creation_flags,
        )
        latency_ms = int((time.perf_counter() - t0) * 1000)
        if proc.returncode != 0:
            err = (proc.stderr or proc.stdout or "").strip()
            return {"ok": False, "detail": f"whisper-cli failed (code {proc.returncode}): {err[:200]}"}

        lines = [ln.strip() for ln in proc.stdout.splitlines() if ln.strip()]
        text = " ".join(lines).strip()
        return {"ok": True, "text": text, "language": lang_arg, "latencyMs": latency_ms}
    except subprocess.TimeoutExpired:
        return {"ok": False, "detail": "Whisper transcription timed out."}
    except Exception as exc:
        return {"ok": False, "detail": f"Transcription error: {exc}"}
    finally:
        if tmp_wav and os.path.exists(tmp_wav):
            try:
                os.unlink(tmp_wav)
            except OSError:
                pass


# ---------------- Windows winmm.dll 16kHz Mono PCM Capture ----------------

class WAVEFORMATEX(ctypes.Structure):
    _fields_ = [
        ("wFormatTag", wintypes.WORD),
        ("nChannels", wintypes.WORD),
        ("nSamplesPerSec", wintypes.DWORD),
        ("nAvgBytesPerSec", wintypes.DWORD),
        ("nBlockAlign", wintypes.WORD),
        ("wBitsPerSample", wintypes.WORD),
        ("cbSize", wintypes.WORD),
    ]


class WAVEHDR(ctypes.Structure):
    _fields_ = [
        ("lpData", ctypes.c_char_p),
        ("dwBufferLength", wintypes.DWORD),
        ("dwBytesRecorded", wintypes.DWORD),
        ("dwUser", ctypes.c_size_t),
        ("dwFlags", wintypes.DWORD),
        ("dwLoops", wintypes.DWORD),
        ("lpNext", ctypes.c_void_p),
        ("reserved", ctypes.c_size_t),
    ]


class WinMicCapture:
    """Pure-Windows winmm.dll 16kHz 16-bit mono PCM capture (zero external audio dependencies)."""

    def __init__(self) -> None:
        self._winmm = ctypes.windll.winmm
        self._hwi = ctypes.c_void_p()
        self._running = False
        self._thread: threading.Thread | None = None
        self.audio_queue: queue.Queue[bytes] = queue.Queue()

    def start(self) -> None:
        if self._running:
            return
        num_devs = self._winmm.waveInGetNumDevs()
        if num_devs == 0:
            raise RuntimeError("No microphone input device detected on this Windows system.")

        wfx = WAVEFORMATEX(
            wFormatTag=1,  # WAVE_FORMAT_PCM
            nChannels=CHANNELS,
            nSamplesPerSec=SAMPLE_RATE,
            nAvgBytesPerSec=SAMPLE_RATE * CHANNELS * (BITS_PER_SAMPLE // 8),
            nBlockAlign=CHANNELS * (BITS_PER_SAMPLE // 8),
            wBitsPerSample=BITS_PER_SAMPLE,
            cbSize=0,
        )
        res = self._winmm.waveInOpen(ctypes.byref(self._hwi), 0xFFFFFFFF, ctypes.byref(wfx), 0, 0, 0)
        if res != 0:
            raise RuntimeError(f"waveInOpen failed with error code {res}")

        self._running = True
        self._thread = threading.Thread(target=self._capture_loop, daemon=True)
        self._thread.start()

    def _capture_loop(self) -> None:
        num_bufs = 6
        raw_bufs = [ctypes.create_string_buffer(CHUNK_BYTES) for _ in range(num_bufs)]
        hdrs = [WAVEHDR() for _ in range(num_bufs)]

        for i in range(num_bufs):
            hdrs[i].lpData = ctypes.cast(raw_bufs[i], ctypes.c_char_p)
            hdrs[i].dwBufferLength = CHUNK_BYTES
            self._winmm.waveInPrepareHeader(self._hwi, ctypes.byref(hdrs[i]), ctypes.sizeof(WAVEHDR))
            self._winmm.waveInAddBuffer(self._hwi, ctypes.byref(hdrs[i]), ctypes.sizeof(WAVEHDR))

        self._winmm.waveInStart(self._hwi)
        try:
            while self._running:
                progressed = False
                for i in range(num_bufs):
                    if hdrs[i].dwFlags & 0x00000001:  # WHDR_DONE
                        recorded = hdrs[i].dwBytesRecorded
                        if recorded > 0:
                            self.audio_queue.put(raw_bufs[i].raw[:recorded])
                        hdrs[i].dwFlags &= ~0x00000001
                        hdrs[i].dwBytesRecorded = 0
                        if self._running:
                            self._winmm.waveInAddBuffer(self._hwi, ctypes.byref(hdrs[i]), ctypes.sizeof(WAVEHDR))
                        progressed = True
                if not progressed:
                    time.sleep(0.02)
        finally:
            self._winmm.waveInStop(self._hwi)
            self._winmm.waveInReset(self._hwi)
            for i in range(num_bufs):
                self._winmm.waveInUnprepareHeader(self._hwi, ctypes.byref(hdrs[i]), ctypes.sizeof(WAVEHDR))
            self._winmm.waveInClose(self._hwi)

    def stop(self) -> None:
        self._running = False
        if self._thread and self._thread.is_alive():
            self._thread.join(timeout=1.5)
        self._thread = None


# ---------------- Native Messaging IO & Session Controller ----------------

_write_lock = threading.Lock()


def send_native_message(payload: dict) -> None:
    encoded = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    header = struct.pack("<I", len(encoded))
    with _write_lock:
        sys.stdout.buffer.write(header)
        sys.stdout.buffer.write(encoded)
        sys.stdout.buffer.flush()


def read_native_message() -> dict | None:
    raw_len = sys.stdin.buffer.read(4)
    if not raw_len or len(raw_len) < 4:
        return None
    msg_len = struct.unpack("<I", raw_len)[0]
    if msg_len == 0 or msg_len > 10 * 1024 * 1024:
        return None
    raw_body = sys.stdin.buffer.read(msg_len)
    if not raw_body or len(raw_body) < msg_len:
        return None
    return json.loads(raw_body.decode("utf-8"))


def build_wav_bytes(pcm_bytes: bytes) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(CHANNELS)
        wf.setsampwidth(BITS_PER_SAMPLE // 8)
        wf.setframerate(SAMPLE_RATE)
        wf.writeframes(pcm_bytes)
    return buf.getvalue()


class WarmWhisperServer:
    """Keeps whisper-server.exe warm on 127.0.0.1 (100% offline loopback) for ~1s real-time inference."""

    def __init__(self) -> None:
        self._proc: subprocess.Popen | None = None
        self._port: int | None = None
        self._lock = threading.Lock()

    def ensure_started(self, models_dir: Path | None = None, bin_dir: Path | None = None) -> int | None:
        with self._lock:
            if self._proc is not None and self._proc.poll() is None and self._port is not None:
                return self._port
            m_dir, b_dir, _ = get_aethera_dirs()
            server_exe = (bin_dir or b_dir) / "whisper-server.exe"
            model_path = (models_dir or m_dir) / MODEL_FILENAME
            if not server_exe.exists() or not model_path.exists():
                return None

            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
                s.bind(("127.0.0.1", 0))
                port = s.getsockname()[1]

            threads = max(2, min(6, (os.cpu_count() or 4) // 2))
            creation_flags = 0x08000000 if sys.platform == "win32" else 0
            self._proc = subprocess.Popen(
                [
                    str(server_exe),
                    "--host",
                    "127.0.0.1",
                    "--port",
                    str(port),
                    "-m",
                    str(model_path),
                    "-t",
                    str(threads),
                    "-nt",
                ],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                creationflags=creation_flags,
            )
            self._port = port

            # Wait up to 12s for loopback HTTP server to accept connections
            deadline = time.perf_counter() + 12.0
            while time.perf_counter() < deadline:
                if self._proc.poll() is not None:
                    self._proc = None
                    self._port = None
                    return None
                try:
                    with socket.create_connection(("127.0.0.1", port), timeout=0.3):
                        return port
                except OSError:
                    time.sleep(0.15)
            return None

    def transcribe(self, pcm_bytes: bytes, language: str = "auto") -> dict | None:
        port = self.ensure_started()
        if port is None:
            return None
        lang_arg = "auto" if language not in ("en", "hi") else language
        wav_bytes = build_wav_bytes(pcm_bytes)
        boundary = f"----AetheraBoundary{int(time.time() * 1000)}"
        body = (
            f"--{boundary}\r\n"
            f'Content-Disposition: form-data; name="file"; filename="audio.wav"\r\n'
            f"Content-Type: audio/wav\r\n\r\n"
        ).encode("utf-8") + wav_bytes + (
            f"\r\n--{boundary}\r\n"
            f'Content-Disposition: form-data; name="language"\r\n\r\n{lang_arg}\r\n'
            f"--{boundary}\r\n"
            f'Content-Disposition: form-data; name="response_format"\r\n\r\njson\r\n'
            f"--{boundary}--\r\n"
        ).encode("utf-8")

        req = urllib.request.Request(
            f"http://127.0.0.1:{port}/inference",
            data=body,
            headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
            method="POST",
        )
        t0 = time.perf_counter()
        try:
            with urllib.request.urlopen(req, timeout=20) as resp:
                data = json.loads(resp.read().decode("utf-8", errors="replace"))
            latency_ms = int((time.perf_counter() - t0) * 1000)
            text = str(data.get("text", "")).strip()
            return {"ok": True, "text": text, "language": lang_arg, "latencyMs": latency_ms}
        except Exception:
            return None

    def shutdown(self) -> None:
        with self._lock:
            if self._proc is not None and self._proc.poll() is None:
                try:
                    self._proc.terminate()
                    self._proc.wait(timeout=2.0)
                except Exception:
                    try:
                        self._proc.kill()
                    except Exception:
                        pass
            self._proc = None
            self._port = None


_warm_server = WarmWhisperServer()


class VoiceSessionManager:
    def __init__(self) -> None:
        self._mic: WinMicCapture | None = None
        self._worker: threading.Thread | None = None
        self._stop_event = threading.Event()
        self._cancel_event = threading.Event()
        self._continuous = False
        self._language = "auto"

    def start(self, language: str = "auto", continuous: bool = False) -> None:
        self.cancel()
        status = verify_model_and_binary()
        if not status["ready"]:
            send_native_message({"type": "MODEL_STATUS", **status})
            send_native_message({"type": "ERROR", "code": "model-not-ready", "detail": status["detail"]})
            return

        self._language = language
        self._continuous = continuous
        self._stop_event.clear()
        self._cancel_event.clear()

        try:
            self._mic = WinMicCapture()
            self._mic.start()
        except Exception as exc:
            self._mic = None
            send_native_message({"type": "ERROR", "code": "audio-capture", "detail": str(exc)})
            return

        send_native_message({"type": "STATUS", "state": "listening", "detail": "Offline microphone listening"})
        self._worker = threading.Thread(target=self._vad_loop, daemon=True)
        self._worker.start()

    def _vad_loop(self) -> None:
        assert self._mic is not None
        pre_roll: collections.deque[bytes] = collections.deque(maxlen=4)  # 400ms pre-speech buffer
        speech_buf = bytearray()
        speaking = False
        silence_chunks = 0
        rms_threshold = 260.0  # Lower threshold so quiet speech is not discarded
        end_silence_chunks = 12  # 1.2s pause avoids cutting natural mid-sentence pauses
        single_shot_end_chunks = 14  # 1.4s pause auto-finalizes single-shot utterances
        max_utterance_bytes = SAMPLE_RATE * 2 * 30  # 30s safety cap

        while not self._cancel_event.is_set():
            try:
                chunk = self._mic.audio_queue.get(timeout=0.1)
            except queue.Empty:
                if self._stop_event.is_set():
                    break
                continue

            rms = pcm_rms(chunk)
            if rms >= rms_threshold:
                if not speaking:
                    for pre in pre_roll:
                        speech_buf.extend(pre)
                    pre_roll.clear()
                speaking = True
                silence_chunks = 0
                if len(speech_buf) < max_utterance_bytes:
                    speech_buf.extend(chunk)
            elif speaking:
                if len(speech_buf) < max_utterance_bytes:
                    speech_buf.extend(chunk)
                silence_chunks += 1
                threshold_chunks = end_silence_chunks if self._continuous else single_shot_end_chunks
                if silence_chunks >= threshold_chunks:
                    if self._continuous:
                        self._flush_utterance(bytes(speech_buf))
                        speech_buf.clear()
                        speaking = False
                        silence_chunks = 0
                        if not self._cancel_event.is_set() and not self._stop_event.is_set():
                            send_native_message({"type": "STATUS", "state": "listening", "detail": "Listening..."})
                    else:
                        # Single-shot: finalize cleanly on post-speech silence
                        self._stop_event.set()
                        if self._mic:
                            self._mic.stop()
                            self._mic = None
                        break
            else:
                pre_roll.append(chunk)

            if self._stop_event.is_set() and (self._mic is None or self._mic.audio_queue.empty()):
                break

        if not self._cancel_event.is_set() and len(speech_buf) >= CHUNK_BYTES * 2:
            self._flush_utterance(bytes(speech_buf))
        elif not self._cancel_event.is_set() and self._stop_event.is_set() and not speaking:
            send_native_message({"type": "ERROR", "code": "no-speech", "detail": "No speech detected."})

        send_native_message({"type": "STATUS", "state": "idle", "detail": "Stopped"})

    def _flush_utterance(self, pcm_bytes: bytes) -> None:
        send_native_message({"type": "STATUS", "state": "processing", "detail": "Transcribing locally with Whisper.cpp..."})
        res = _warm_server.transcribe(pcm_bytes, language=self._language)
        if res is None:
            res = transcribe_pcm_with_whisper(pcm_bytes, language=self._language)
        if self._cancel_event.is_set():
            return
        if not res["ok"]:
            send_native_message({"type": "ERROR", "code": "transcribe-failed", "detail": res["detail"]})
            return
        text = res["text"].strip()
        if not text:
            if not self._continuous:
                send_native_message({"type": "ERROR", "code": "no-speech", "detail": "No speech detected."})
            return
        send_native_message(
            {
                "type": "TRANSCRIPT",
                "text": text,
                "language": res["language"],
                "latencyMs": res["latencyMs"],
            }
        )

    def stop(self) -> None:
        self._stop_event.set()
        if self._mic:
            self._mic.stop()
            self._mic = None
        if self._worker and self._worker.is_alive():
            self._worker.join(timeout=5.0)
        self._worker = None

    def cancel(self) -> None:
        self._cancel_event.set()
        self._stop_event.set()
        if self._mic:
            self._mic.stop()
            self._mic = None
        if self._worker and self._worker.is_alive():
            self._worker.join(timeout=1.5)
        self._worker = None


def main() -> int:
    if len(sys.argv) >= 3 and sys.argv[1] == "--selftest-wav":
        wav_path = Path(sys.argv[2])
        lang = sys.argv[3] if len(sys.argv) >= 4 else "auto"
        with wave.open(str(wav_path), "rb") as wf:
            pcm = wf.readframes(wf.getnframes())
        print(json.dumps(transcribe_pcm_with_whisper(pcm, language=lang), ensure_ascii=False))
        return 0

    manager = VoiceSessionManager()
    try:
        while True:
            msg = read_native_message()
            if msg is None:
                break
            mtype = str(msg.get("type", "")).upper()
            if mtype == "HEALTH_CHECK":
                st = verify_model_and_binary()
                send_native_message({"type": "MODEL_STATUS", **st})
            elif mtype == "START_LISTENING":
                manager.start(
                    language=str(msg.get("language", "auto")),
                    continuous=bool(msg.get("continuous", False)),
                )
            elif mtype == "STOP_LISTENING":
                manager.stop()
            elif mtype == "CANCEL_LISTENING":
                manager.cancel()
                send_native_message({"type": "STATUS", "state": "idle", "detail": "Cancelled"})
            elif mtype == "SHUTDOWN":
                break
            else:
                send_native_message({"type": "ERROR", "code": "bad-request", "detail": f"Unknown message type: {mtype}"})
    finally:
        manager.cancel()
        _warm_server.shutdown()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
