#!/usr/bin/env python3
"""Cross-platform local PylotOS firmware toolchain detector & 1-click installer.

Detects or installs:
- ESP-IDF v5.5.6 (matching pinned MicroPython v1.29.0)
- GNU make / mingw32-make & gcc (needed to compile micropython/mpy-cross)
- Required MicroPython git submodules (`lib/berkeley-db-1.xx`, `lib/micropython-lib`)
- Optional Docker Desktop + `espressif/idf:v5.5.6` image
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

ESP_IDF_TAG = "v5.5.6"
ESP_TARGETS = "esp32,esp32s3,esp32c3,esp32c6"


def default_idf_dir() -> Path:
    return Path.home() / ".pylotos" / "esp-idf"


def find_existing_idf(configured: str = "") -> Path | None:
    candidates: list[Path] = []
    if configured:
        candidates.append(Path(configured).expanduser())
    if os.environ.get("IDF_PATH"):
        candidates.append(Path(os.environ["IDF_PATH"]).expanduser())
    candidates.append(default_idf_dir())
    candidates.append(Path.home() / "esp" / "esp-idf")
    if os.name == "nt":
        candidates.extend(
            [
                Path("C:/Espressif/frameworks/esp-idf-v5.5.6"),
                Path("C:/Espressif/frameworks/esp-idf"),
                Path("C:/esp/esp-idf"),
            ]
        )

    for cand in candidates:
        if (cand / "tools" / "idf.py").is_file():
            return cand
    return None


def detect_environment(configured_idf: str = "") -> dict:
    idf = find_existing_idf(configured_idf)
    make_cmd = shutil.which("make") or shutil.which("mingw32-make") or ""
    gcc_cmd = shutil.which("gcc") or shutil.which("clang") or ""
    docker_cmd = shutil.which("docker") or ""
    git_cmd = shutil.which("git") or ""
    winget_cmd = shutil.which("winget") or ""
    brew_cmd = shutil.which("brew") or ""

    missing: list[str] = []
    if not git_cmd:
        missing.append("git")
    if not make_cmd:
        missing.append("make")
    if not gcc_cmd:
        missing.append("gcc")
    if idf is None:
        missing.append(f"esp-idf-{ESP_IDF_TAG}")

    return {
        "platform": sys.platform,
        "idf_path": str(idf) if idf else "",
        "idf_ready": idf is not None,
        "make_cmd": make_cmd,
        "gcc_cmd": gcc_cmd,
        "git_cmd": git_cmd,
        "docker_ready": bool(docker_cmd),
        "winget_ready": bool(winget_cmd),
        "brew_ready": bool(brew_cmd),
        "native_ready": len(missing) == 0,
        "missing": missing,
    }


def _run(cmd: list[str], cwd: Path | None = None) -> None:
    print(f"[pylotos-setup] $ {' '.join(cmd)}", flush=True)
    subprocess.run(cmd, cwd=cwd, check=True)


def _install_host_build_tools() -> None:
    env = detect_environment()
    if env["make_cmd"] and env["gcc_cmd"]:
        print("[pylotos-setup] Host C compiler & make already installed.", flush=True)
        return

    if sys.platform == "win32":
        if shutil.which("winget"):
            print("[pylotos-setup] Installing WinLibs (GCC + GNU make) via winget...", flush=True)
            _run(
                [
                    "winget",
                    "install",
                    "-e",
                    "--id",
                    "BrechtSanders.WinLibs.POSIX.UCRT",
                    "--accept-package-agreements",
                    "--accept-source-agreements",
                ]
            )
            print(
                "[pylotos-setup] WinLibs installed. Note: open a fresh terminal if PATH did not refresh immediately.",
                flush=True,
            )
        else:
            raise RuntimeError(
                "winget not found. Install WinLibs (GCC + make) or MSYS2 manually, or install Docker Desktop."
            )
    elif sys.platform == "darwin":
        if shutil.which("brew"):
            _run(["brew", "install", "cmake", "ninja", "dfu-util", "ccache"])
        else:
            print("[pylotos-setup] Install Xcode Command Line Tools (`xcode-select --install`) and Homebrew.", flush=True)
    else:
        if shutil.which("apt-get"):
            _run(
                [
                    "sudo",
                    "apt-get",
                    "update",
                ]
            )
            _run(
                [
                    "sudo",
                    "apt-get",
                    "install",
                    "-y",
                    "git",
                    "wget",
                    "flex",
                    "bison",
                    "gperf",
                    "python3",
                    "python3-pip",
                    "python3-venv",
                    "cmake",
                    "ninja-build",
                    "ccache",
                    "libffi-dev",
                    "libssl-dev",
                    "dfu-util",
                    "libusb-1.0-0",
                    "build-essential",
                ]
            )


def install_native_toolchain(idf_dir: Path, repo_dir: Path | None = None) -> int:
    """Install host build tools (make/gcc), ESP-IDF v5.5.6, and PylotOS git submodules."""
    _install_host_build_tools()

    if not (idf_dir / "tools" / "idf.py").is_file():
        idf_dir.parent.mkdir(parents=True, exist_ok=True)
        print(f"[pylotos-setup] Cloning ESP-IDF {ESP_IDF_TAG} into {idf_dir}...", flush=True)
        _run(
            [
                "git",
                "clone",
                "-b",
                ESP_IDF_TAG,
                "--depth",
                "1",
                "--recursive",
                "--shallow-submodules",
                "https://github.com/espressif/esp-idf.git",
                str(idf_dir),
            ]
        )
    else:
        print(f"[pylotos-setup] Found existing ESP-IDF at {idf_dir}.", flush=True)

    print(f"[pylotos-setup] Installing ESP-IDF toolchains for {ESP_TARGETS}...", flush=True)
    if sys.platform == "win32":
        _run(["cmd", "/c", str(idf_dir / "install.bat"), ESP_TARGETS], cwd=idf_dir)
    else:
        _run(["bash", str(idf_dir / "install.sh"), ESP_TARGETS], cwd=idf_dir)

    if repo_dir is not None and (repo_dir / ".gitmodules").is_file():
        print(f"[pylotos-setup] Initializing PylotOS submodules in {repo_dir}...", flush=True)
        _run(["git", "submodule", "update", "--init", "--depth", "1"], cwd=repo_dir)
        mpy_dir = repo_dir / "micropython"
        if mpy_dir.is_dir():
            _run(
                ["git", "submodule", "update", "--init", "--depth", "1", "lib/berkeley-db-1.xx", "lib/micropython-lib"],
                cwd=mpy_dir,
            )

    print(f"\n[pylotos-setup] DONE! Local ESP-IDF {ESP_IDF_TAG} toolchain is ready at: {idf_dir}", flush=True)
    return 0


def install_docker_toolchain() -> int:
    """Install Docker Desktop (if missing) and pull `espressif/idf:v5.5.6`."""
    if shutil.which("docker") is None:
        if sys.platform == "win32" and shutil.which("winget"):
            print("[pylotos-setup] Installing Docker Desktop via winget...", flush=True)
            _run(
                [
                    "winget",
                    "install",
                    "-e",
                    "--id",
                    "Docker.DockerDesktop",
                    "--accept-package-agreements",
                    "--accept-source-agreements",
                ]
            )
            print(
                "[pylotos-setup] Docker Desktop installed! Start Docker Desktop once, then re-run PylotOS Docker Build.",
                flush=True,
            )
            return 0
        if sys.platform == "darwin" and shutil.which("brew"):
            _run(["brew", "install", "--cask", "docker"])
            print("[pylotos-setup] Docker Desktop installed! Launch Docker.app once, then re-run build.", flush=True)
            return 0
        raise RuntimeError("Could not auto-install Docker on this platform; install Docker Engine/Desktop manually.")

    print(f"[pylotos-setup] Pulling espressif/idf:{ESP_IDF_TAG}...", flush=True)
    _run(["docker", "pull", f"espressif/idf:{ESP_IDF_TAG}"])
    print("[pylotos-setup] Docker firmware image ready!", flush=True)
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="PylotOS Local Firmware Toolchain Auto-Setup")
    parser.add_argument("--detect", action="store_true", help="Detect local toolchain state and print JSON")
    parser.add_argument("--install-native", action="store_true", help="Install native ESP-IDF v5.5.6 + make/gcc")
    parser.add_argument("--install-docker", action="store_true", help="Install Docker Desktop + pull espressif/idf:v5.5.6")
    parser.add_argument("--idf-dir", type=Path, default=default_idf_dir(), help="Target ESP-IDF directory")
    parser.add_argument("--configured-idf", default="", help="Currently configured pylotos.espIdfPath")
    parser.add_argument("--repo", type=Path, default=None, help="Optional PylotOS firmware repo for submodule init")
    args = parser.parse_args(argv)

    if args.detect:
        print(json.dumps(detect_environment(args.configured_idf)))
        return 0
    if args.install_native:
        return install_native_toolchain(args.idf_dir.expanduser(), args.repo)
    if args.install_docker:
        return install_docker_toolchain()
    parser.print_help()
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
