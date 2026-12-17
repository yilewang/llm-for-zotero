"""Check that the figure extractor crops a figure with a managed runtime.

Builds a one-page PDF with a drawn chart under a "Figure 1:" caption, then
runs addon/scripts/pdf_figure_extract.py with the runtime's Python and
Poppler, the way the plugin does. The Poppler folder is left off the
process's PATH, since a user's own PATH can win over the one the plugin
sets (issue #588). The check fails unless Figure 1 comes back as a crop.

Usage: python scripts/check_pdf_figure_extraction.py --runtime-dir <dir>
where <dir> holds an extracted runtime ZIP (its runtime.json).
Uses only the standard library, so any Python 3.8+ can run it.
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
EXTRACTOR = REPO_ROOT / "addon" / "scripts" / "pdf_figure_extract.py"

BODY_LINES = [
    "Introduction. Neurons in the prefrontal cortex hold information across",
    "delays of several seconds. We recorded population activity while animals",
    "performed a delayed match task and measured how stable the code remains.",
]
CAPTION = "Figure 1: Population firing rate across the delay period."
AFTER_LINES = [
    "Results. The firing rate rises during the cue and decays over the delay,",
    "while the decoded stimulus identity stays above chance throughout.",
]


def text_ops(lines: list[str], x: float, y: float, size: float) -> str:
    ops = [f"BT /F1 {size} Tf {size * 1.4} TL {x} {y} Td"]
    for line in lines:
        escaped = line.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
        ops.append(f"({escaped}) Tj T*")
    ops.append("ET")
    return "\n".join(ops)


def chart_ops() -> str:
    """A bar chart with axes, drawn as vector paths."""
    ops = ["0 0 0 RG 1.5 w", "120 400 m 120 620 l S", "120 400 m 480 400 l S"]
    heights = [60, 140, 200, 170, 110, 80]
    for index, height in enumerate(heights):
        shade = 0.2 + 0.1 * index
        left = 140 + index * 55
        ops.append(f"{shade:.2f} 0.35 0.75 rg {left} 400 40 {height} re f")
    ops.append("0 0 0 rg")
    ops.append(text_ops(["Rate (Hz)"], 60, 630, 9))
    ops.append(text_ops(["Time from cue (s)"], 260, 385, 9))
    return "\n".join(ops)


def build_fixture_pdf(path: Path) -> None:
    content = "\n".join(
        [
            text_ops(BODY_LINES, 72, 720, 11),
            chart_ops(),
            text_ops([CAPTION], 72, 360, 10),
            text_ops(AFTER_LINES, 72, 320, 11),
        ]
    ).encode("latin-1")
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] "
        b"/Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        b"<< /Length %d >>\nstream\n" % len(content) + content + b"\nendstream",
    ]
    out = bytearray(b"%PDF-1.4\n")
    offsets = []
    for number, body in enumerate(objects, start=1):
        offsets.append(len(out))
        out += b"%d 0 obj\n" % number + body + b"\nendobj\n"
    xref = len(out)
    out += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objects) + 1)
    for offset in offsets:
        out += b"%010d 00000 n \n" % offset
    out += (
        b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n"
        % (len(objects) + 1, xref)
    )
    path.write_bytes(bytes(out))


def environment_without_poppler() -> dict[str, str]:
    """The current environment with a PATH that holds only system folders."""
    env = {
        key: value
        for key, value in os.environ.items()
        if key.upper() != "PATH"
    }
    if os.name == "nt":
        system_root = os.environ.get("SystemRoot", r"C:\Windows")
        env["PATH"] = os.pathsep.join([str(Path(system_root) / "System32"), system_root])
    else:
        env["PATH"] = os.pathsep.join(["/usr/bin", "/bin"])
    return env


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--runtime-dir", type=Path, required=True)
    args = parser.parse_args()

    runtime_dir = args.runtime_dir.resolve()
    manifest = json.loads((runtime_dir / "runtime.json").read_text())
    python_path = runtime_dir / manifest["pythonPath"]
    poppler_bin = runtime_dir / manifest["popplerBinDir"]
    # ZIP extraction drops the executable bit; the plugin sets it the same way.
    if os.name != "nt":
        for entry in manifest.get("executablePaths", []):
            path = runtime_dir / entry
            if path.is_file():
                path.chmod(path.stat().st_mode | 0o111)

    with tempfile.TemporaryDirectory(prefix="pdf-figure-check-") as tmp_name:
        tmp = Path(tmp_name)
        pdf_path = tmp / "fixture.pdf"
        build_fixture_pdf(pdf_path)
        json_out = tmp / "figures.json"
        crop_dir = tmp / "crops"
        env = environment_without_poppler()
        env["XDG_CACHE_HOME"] = str(tmp)
        proc = subprocess.run(
            [
                str(python_path),
                str(EXTRACTOR),
                "--pdf",
                str(pdf_path),
                "--selection",
                json.dumps({"labels": ["Figure 1"], "kind": "figures", "includeSupplementary": False}),
                "--crop-dir",
                str(crop_dir),
                "--out",
                str(tmp / "work"),
                "--json-out",
                str(json_out),
                "--dpi",
                "216",
                "--attachment-id",
                "1",
                "--source-filename",
                "fixture.pdf",
                "--poppler-bin",
                str(poppler_bin),
                "--clean-out",
            ],
            env=env,
            text=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
        )
        if proc.returncode != 0:
            print(proc.stdout)
            print(f"FAIL: the extractor exited with code {proc.returncode}")
            return 1
        result = json.loads(json_out.read_text())
        figures = [
            figure
            for figure in result.get("figures", [])
            if figure.get("label") == "Figure 1"
        ]
        crop_paths = [Path(str(figure.get("cropPath") or "")) for figure in figures]
        if result.get("status") != "ok" or not figures:
            print(json.dumps(result, indent=2))
            print("FAIL: Figure 1 was not extracted")
            return 1
        if not all(path.is_file() and path.stat().st_size > 0 for path in crop_paths):
            print(json.dumps(result, indent=2))
            print("FAIL: Figure 1 has no crop image")
            return 1
        figure = figures[0]
        print(
            f"OK: Figure 1 on page {figure.get('pageNumber')}, "
            f"rect {figure.get('rect')}, crop {crop_paths[0].stat().st_size} bytes"
        )
    return 0


if __name__ == "__main__":
    sys.exit(main())
