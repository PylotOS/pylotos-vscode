#!/usr/bin/env python3
"""Launcher helper for debugging or previewing MicroPython apps in `pylotos-sim`.

Emits a single structured `@@PYLOT_SIM_READY:{...}` JSON line on stdout once the
local simulator HTTP server is bound, enabling the IDE extension to embed the
live hardware canvas + responsive Web Dashboard Webview alongside debugpy.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import sys
from pathlib import Path


def _ensure_sdk_importable(sdk_src: str | None) -> None:
    if sdk_src:
        p = Path(sdk_src).resolve()
        if p.is_dir() and str(p) not in sys.path:
            sys.path.insert(0, str(p))


async def _run_with_ready_banner(
    script_path: Path,
    *,
    board_id: str,
    port: int,
    theme: str,
) -> int:
    from pylotos_sim.cli import AsyncSimServer, load_script_target
    from pylotos_sim.mock_hal import install_sim

    env = install_sim(board_id)
    from pylotos.ui.canvas import Canvas
    from pylotos.ui.theme import theme_manager

    theme_manager.set_theme(theme)
    kind, target = load_script_target(script_path)
    cv = Canvas()

    stop_evt = asyncio.Event()
    srv = AsyncSimServer(board_id=board_id, env=env, target_kind=kind, target=target, cv=cv)
    bound = await srv.start("127.0.0.1", port)
    banner = {
        "board_id": board_id,
        "board_name": env.preset["board_name"],
        "chip": env.preset["chip"],
        "width": env.preset["width"],
        "height": env.preset["height"],
        "port": bound,
        "url": f"http://127.0.0.1:{bound}",
        "theme": theme,
    }
    print("@@PYLOT_SIM_READY:" + json.dumps(banner), flush=True)

    async def _run_target() -> None:
        if kind == "app":
            await target.run_async(cv=cv, should_stop=stop_evt.is_set)
        else:
            import inspect

            res = target(cv)
            if inspect.isawaitable(res):
                await res

    app_task = asyncio.create_task(_run_target())
    try:
        while not app_task.done():
            await asyncio.sleep(0.1)
    except (KeyboardInterrupt, asyncio.CancelledError):
        pass
    finally:
        stop_evt.set()
        if kind == "app":
            target.stop()
        if not app_task.done():
            app_task.cancel()
        await srv.stop()
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="PylotOS IDE Simulator & Debug Launcher")
    parser.add_argument("script", type=Path, help="Path to MicroPython app script")
    parser.add_argument("--board", default="m5stack_cardputer_adv", help="Board ID")
    parser.add_argument("--port", type=int, default=0, help="HTTP port (0 = auto)")
    parser.add_argument("--theme", default="dark", choices=("dark", "light", "high_contrast"))
    parser.add_argument("--sdk-path", default="", help="Optional path to pylotos-sdk/src")
    parser.add_argument("--check-only", action="store_true", help="Verify pylotos_sim import and exit")
    args = parser.parse_args(argv)

    _ensure_sdk_importable(args.sdk_path or None)
    if args.check_only:
        import pylotos_sim.mock_hal as mh

        print(json.dumps({"ok": True, "boards": len(mh.BOARD_PRESETS)}))
        return 0

    try:
        return asyncio.run(
            _run_with_ready_banner(
                args.script,
                board_id=args.board,
                port=args.port,
                theme=args.theme,
            )
        )
    except KeyboardInterrupt:
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
