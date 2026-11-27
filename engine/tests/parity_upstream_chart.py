"""Compare a Portra 400 / Endura print with the public spektrafilm Python runtime.

Set PYTHONPATH to the pinned upstream checkout's src directory. The chart is
scene-linear sRGB. Both renderers use the Windows product's manual exposure
policy and return an sRGB print. The one-stop exposure control exercises the
same pipeline a second time.
"""
from __future__ import annotations

import argparse
from contextlib import nullcontext
import os
from pathlib import Path

import numpy as np

from parity_render import Case, compare, to_counts
from spk_ctypes import Engine
from spk_test_paths import add_engine_arguments, engine_options

FILM = "kodak_portra_400"
PAPER = "kodak_portra_endura"
TILE = 48
PATCHES = {
    "18% grey": (0.18, 0.18, 0.18),
    "white": (0.9, 0.9, 0.9),
    "red": (0.90, 0.01, 0.01),
    "green": (0.01, 0.90, 0.01),
    "blue": (0.01, 0.01, 0.90),
    "cyan": (0.01, 0.90, 0.90),
    "magenta": (0.90, 0.01, 0.90),
    "yellow": (0.90, 0.90, 0.01),
}


def upstream_print(frame: np.ndarray, ev: float) -> np.ndarray:
    from spektrafilm.runtime.params_builder import digest_params, init_params
    from spektrafilm.runtime.pipeline import SimulationPipeline

    p = init_params(film_profile=FILM, print_profile=PAPER)
    p.io.input_color_space = p.io.output_color_space = "sRGB"
    p.io.input_cctf_decoding = False
    p.io.output_cctf_encoding = True
    p.camera.auto_exposure = False
    p.camera.exposure_compensation_ev = ev
    p.enlarger.print_exposure_compensation = False  # SpektraLab product default
    p.film_render.grain.active = False
    p.print_render.glare.active = False
    return SimulationPipeline(digest_params(p)).process(frame.copy())


def native_print(engine: Engine, frame: np.ndarray, ev: float) -> np.ndarray:
    delta = {
        "product_defaults": True, "film_stock": FILM, "print_stock": PAPER,
        "input_color_space": "sRGB", "input_cctf_decoding": False,
        "output_color_space": "sRGB", "output_cctf_encoding": True,
        "auto_exposure": False, "exposure_compensation_ev": ev,
        "grain_active": False, "glare_active": False,
    }
    with engine.open(frame, delta) as session:
        rgba, _ = session.render("full")
    return rgba


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    add_engine_arguments(parser)
    parser.add_argument("--dll-directory", type=Path,
                        help="Windows directory containing the engine's compiler runtime DLLs")
    args = parser.parse_args()
    if args.dll_directory and os.name != "nt":
        parser.error("--dll-directory is only available on Windows")
    tiles = np.asarray(list(PATCHES.values()), dtype=np.float32).reshape(2, 4, 3)
    frame = tiles.repeat(TILE, axis=0).repeat(TILE, axis=1)
    dlls = os.add_dll_directory(str(args.dll_directory.resolve())) if args.dll_directory else nullcontext()
    passed = True
    previous = None
    with dlls, Engine(**engine_options(args)) as engine:
        backend = engine.capabilities()["backend"]
        print(f"{backend['render_core']} on {backend['gpu']}")
        for ev in (0.0, 1.0):
            rgba = native_print(engine, frame, ev)
            ref = upstream_print(frame, ev)
            if ref.shape != frame.shape or rgba.shape != (*frame.shape[:2], 4) or not np.isfinite(ref).all():
                raise ValueError("Both renderers must return a finite full-size chart")
            ref16 = to_counts(ref)
            native_grey = rgba[TILE // 2, TILE // 2, :3]
            ref_grey = ref16[TILE // 2, TILE // 2]
            print(f"{ev:+g} EV patch centres, encoded sRGB16 (native / upstream)")
            for i, name in enumerate(PATCHES):
                row, col = divmod(i, tiles.shape[1])
                y, x = row * TILE + TILE // 2, col * TILE + TILE // 2
                print(f"  {name:9}  {rgba[y, x, :3].tolist()} / {ref16[y, x].tolist()}")
            passed &= compare(Case(f"full chart at {ev:+g} EV"), rgba, ref, verbose=False)
            if previous is not None and (np.array_equal(previous[0], native_grey)
                                         or np.array_equal(previous[1], ref_grey)):
                raise ValueError("The one-stop exposure control did not move midgrey in both prints")
            previous = (native_grey.copy(), ref_grey.copy())
    return 0 if passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
