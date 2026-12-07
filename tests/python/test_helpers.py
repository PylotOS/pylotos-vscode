"""Unit tests for PylotOS IDE Python helpers (`sim_debug_launcher.py` & `usb_serial_bridge.py`)."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
HELPERS = ROOT / "python_helpers"


def test_usb_serial_bridge_list_outputs_valid_json() -> None:
    """`usb_serial_bridge.py list` returns a valid JSON payload even without hardware attached."""
    proc = subprocess.run(
        [sys.executable, str(HELPERS / "usb_serial_bridge.py"), "list"],
        capture_output=True,
        text=True,
        check=True,
    )
    data = json.loads(proc.stdout)
    assert "ports" in data
    assert isinstance(data["ports"], list)


def test_sim_debug_launcher_check_only_with_sdk() -> None:
    """`sim_debug_launcher.py --check-only` verifies all 30 boards in pylotos_sim."""
    sdk_src = ROOT.parent / "pylotos-sdk" / "src"
    if not sdk_src.is_dir():
        return
    dummy = ROOT / "README.md"
    proc = subprocess.run(
        [
            sys.executable,
            str(HELPERS / "sim_debug_launcher.py"),
            str(dummy),
            "--sdk-path",
            str(sdk_src),
            "--check-only",
        ],
        capture_output=True,
        text=True,
        check=True,
    )
    info = json.loads(proc.stdout)
    assert info["ok"] is True
    assert info["boards"] >= 30


def test_setup_toolchain_detect_outputs_valid_json() -> None:
    """`setup_toolchain.py --detect` returns structured environment status JSON."""
    proc = subprocess.run(
        [sys.executable, str(HELPERS / "setup_toolchain.py"), "--detect"],
        capture_output=True,
        text=True,
        check=True,
    )
    info = json.loads(proc.stdout)
    assert "platform" in info
    assert "native_ready" in info
    assert isinstance(info["missing"], list)

