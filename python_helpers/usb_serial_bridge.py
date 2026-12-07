#!/usr/bin/env python3
"""Cross-platform USB Serial, `pylot>` TTY, Raw REPL, and `esptool` bridge for PylotOS IDE."""

from __future__ import annotations

import argparse
import glob
import json
import os
import subprocess
import sys
import threading
import time
from pathlib import Path

ESP_VIDS = {0x303A, 0x10C4, 0x1A86, 0x0403}


def list_serial_ports() -> list[dict]:
    """List candidate ESP32 USB-CDC / UART serial ports as JSON records."""
    ports: list[dict] = []
    try:
        from serial.tools import list_ports  # type: ignore

        for p in list_ports.comports():
            vid = getattr(p, "vid", None)
            pid = getattr(p, "pid", None)
            ports.append(
                {
                    "path": p.device,
                    "description": p.description or "",
                    "manufacturer": getattr(p, "manufacturer", "") or "",
                    "vid": f"0x{vid:04X}" if vid is not None else "",
                    "pid": f"0x{pid:04X}" if pid is not None else "",
                    "is_esp32": bool(vid in ESP_VIDS),
                }
            )
        ports.sort(key=lambda item: (not item["is_esp32"], item["path"]))
        return ports
    except ImportError:
        patterns = ("/dev/ttyACM*", "/dev/ttyUSB*", "/dev/cu.usbmodem*", "/dev/cu.usbserial*")
        seen: set[str] = set()
        for pat in patterns:
            for dev in sorted(glob.glob(pat)):
                if dev not in seen:
                    seen.add(dev)
                    ports.append(
                        {
                            "path": dev,
                            "description": "Serial Port (pyserial not installed)",
                            "manufacturer": "",
                            "vid": "",
                            "pid": "",
                            "is_esp32": True,
                        }
                    )
        return ports


def run_serial_terminal(port: str, baud: int = 115200) -> int:
    """Bridge stdin/stdout to a 115200 baud PylotOS USB `pylot>` / MicroPython REPL port."""
    try:
        import serial  # type: ignore
    except ImportError:
        sys.stderr.write(
            "pyserial is not installed. Run `pip install pyserial` to use the integrated USB TTY.\n"
        )
        return 2

    ser = serial.Serial(port, baudrate=baud, timeout=0.05)
    stop_evt = threading.Event()

    def _reader() -> None:
        while not stop_evt.is_set():
            try:
                chunk = ser.read(256)
                if chunk:
                    sys.stdout.buffer.write(chunk)
                    sys.stdout.buffer.flush()
            except OSError:
                break

    t = threading.Thread(target=_reader, daemon=True)
    t.start()
    try:
        ser.write(b"\r\n")
        while not stop_evt.is_set():
            data = os.read(sys.stdin.fileno(), 256)
            if not data:
                break
            ser.write(data)
    except KeyboardInterrupt:
        pass
    finally:
        stop_evt.set()
        ser.close()
    return 0


def run_tty_oneshot(port: str, command: str, baud: int = 115200, timeout_s: float = 2.5) -> dict:
    """Send a single `pylot>` CLI command over USB Serial and capture output until next prompt."""
    import serial  # type: ignore

    ser = serial.Serial(port, baudrate=baud, timeout=0.1)
    try:
        ser.reset_input_buffer()
        ser.write((command.strip() + "\r\n").encode("utf-8"))
        buf = bytearray()
        deadline = time.monotonic() + timeout_s
        while time.monotonic() < deadline:
            chunk = ser.read(512)
            if chunk:
                buf.extend(chunk)
                if b"pylot> " in buf:
                    break
        text = buf.decode("utf-8", "replace")
        lines = [ln for ln in text.replace("\r", "").split("\n") if ln.strip() and not ln.strip().startswith("pylot>")]
        if lines and lines[0].strip() == command.strip():
            lines = lines[1:]
        return {"ok": True, "command": command, "output": "\n".join(lines)}
    finally:
        ser.close()


def run_esptool_flash(port: str, chip: str, offset: str, bin_path: Path, baud: int = 460800) -> int:
    """Invoke `python -m esptool` to flash a merged `*-full.bin` image."""
    cmd = [
        sys.executable,
        "-m",
        "esptool",
        "--chip",
        chip,
        "--port",
        port,
        "--baud",
        str(baud),
        "write_flash",
        "-z",
        offset,
        str(bin_path),
    ]
    return subprocess.call(cmd)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="PylotOS IDE USB Serial & Flash Bridge")
    sub = parser.add_subparsers(dest="cmd", required=True)

    sub.add_parser("list", help="List available serial ports as JSON")

    p_term = sub.add_parser("terminal", help="Interactive 115200 baud pylot> / REPL bridge")
    p_term.add_argument("--port", required=True)
    p_term.add_argument("--baud", type=int, default=115200)

    p_exec = sub.add_parser("exec", help="Execute a single pylot> command and print JSON output")
    p_exec.add_argument("--port", required=True)
    p_exec.add_argument("--baud", type=int, default=115200)
    p_exec.add_argument("--command", required=True)

    p_flash = sub.add_parser("flash", help="Flash a PylotOS binary using esptool")
    p_flash.add_argument("--port", required=True)
    p_flash.add_argument("--chip", required=True)
    p_flash.add_argument("--offset", required=True)
    p_flash.add_argument("--bin", required=True, type=Path)
    p_flash.add_argument("--baud", type=int, default=460800)

    args = parser.parse_args(argv)
    if args.cmd == "list":
        print(json.dumps({"ports": list_serial_ports()}))
        return 0
    if args.cmd == "terminal":
        return run_serial_terminal(args.port, baud=args.baud)
    if args.cmd == "exec":
        print(json.dumps(run_tty_oneshot(args.port, args.command, baud=args.baud)))
        return 0
    if args.cmd == "flash":
        return run_esptool_flash(args.port, args.chip, args.offset, args.bin, baud=args.baud)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
