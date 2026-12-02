import hashlib
import json
import struct
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import aethera_voice_host as host


def test_missing_and_corrupted_model():
    with tempfile.TemporaryDirectory() as td:
        base = Path(td)
        m_dir = base / "models"
        b_dir = base / "bin"
        m_dir.mkdir()
        b_dir.mkdir()

        # 1. Missing whisper-cli.exe
        st1 = host.verify_model_and_binary(models_dir=m_dir, bin_dir=b_dir)
        assert not st1["ready"]
        assert "whisper-cli.exe" in st1["detail"]

        # 2. Missing model file
        (b_dir / "whisper-cli.exe").write_bytes(b"MZ")
        st2 = host.verify_model_and_binary(models_dir=m_dir, bin_dir=b_dir)
        assert not st2["ready"]
        assert "missing" in st2["detail"].lower()

        # 3. Corrupted SHA-256 mismatch
        model_file = m_dir / host.MODEL_FILENAME
        model_file.write_bytes(b"fake-model-bytes")
        (m_dir / "manifest.sha256").write_text(
            json.dumps({"sha256": "0" * 64, "version": "test-v1"}),
            encoding="utf-8",
        )
        st3 = host.verify_model_and_binary(models_dir=m_dir, bin_dir=b_dir)
        assert not st3["ready"]
        assert not st3["sha256Ok"]
        assert "mismatch" in st3["detail"].lower()

        # 4. Valid SHA-256 passes
        real_hash = hashlib.sha256(b"fake-model-bytes").hexdigest()
        (m_dir / "manifest.sha256").write_text(
            json.dumps({"sha256": real_hash, "version": "test-v1"}),
            encoding="utf-8",
        )
        st4 = host.verify_model_and_binary(models_dir=m_dir, bin_dir=b_dir)
        assert st4["ready"]
        assert st4["sha256Ok"]


def test_native_messaging_stdio_protocol():
    host_py = Path(__file__).parent / "aethera_voice_host.py"
    req = json.dumps({"type": "HEALTH_CHECK"}).encode("utf-8")
    req2 = json.dumps({"type": "SHUTDOWN"}).encode("utf-8")
    stdin_bytes = (
        struct.pack("<I", len(req)) + req + struct.pack("<I", len(req2)) + req2
    )
    proc = subprocess.run(
        [sys.executable, str(host_py)],
        input=stdin_bytes,
        capture_output=True,
        timeout=10,
    )
    assert proc.returncode == 0
    assert len(proc.stdout) >= 4
    resp_len = struct.unpack("<I", proc.stdout[:4])[0]
    resp = json.loads(proc.stdout[4 : 4 + resp_len].decode("utf-8"))
    assert resp["type"] == "MODEL_STATUS"
    assert "model" in resp


if __name__ == "__main__":
    test_missing_and_corrupted_model()
    test_native_messaging_stdio_protocol()
    print("ALL NATIVE HOST PYTHON TESTS PASSED")
