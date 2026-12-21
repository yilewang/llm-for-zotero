#!/usr/bin/env python3
"""Extract PDF-native figure crops from a Zotero PDF.

The development evaluator delegates to this packaged script so evaluation and
production use the same extraction algorithm.
"""

from __future__ import annotations

import argparse
import html
import json
import math
import os
import random
import re
import shutil
import subprocess
import tempfile
import xml.etree.ElementTree as ET
import zlib
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage


REPO_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_MINERU_ROOT = Path(
    os.environ.get("LLM_FOR_ZOTERO_MINERU_ROOT", "~/Zotero/llm-for-zotero-mineru")
).expanduser()
DEFAULT_ZOTERO_STORAGE = Path(
    os.environ.get("LLM_FOR_ZOTERO_STORAGE", "~/Zotero/storage")
).expanduser()
DEFAULT_OUT = REPO_ROOT / "tmp/pdfs/figure_extraction_eval"
RESOLVED_PDFTOPPM = shutil.which("pdftoppm")
DEFAULT_POPPLER_BIN_VALUE = os.environ.get("LLM_FOR_ZOTERO_POPPLER_BIN") or (
    str(Path(RESOLVED_PDFTOPPM).parent) if RESOLVED_PDFTOPPM else "/usr/bin"
)
DEFAULT_POPPLER_BIN = Path(DEFAULT_POPPLER_BIN_VALUE).expanduser()
MIN_ACCEPTED_CONFIDENCE = 0.40
DEFAULT_COMMAND_TIMEOUT_SECONDS = 120
DIRECT_EXTRACTOR_VERSION = "raw-pdf-evaluator-v9"

# A dot after the number ends the label, unless a digit follows: a thesis
# numbers figures by chapter ("Figure 3.2"), and that is not Figure 3.
CAPTION_PATTERN = re.compile(
    r"^\s*((?:Extended\s+Data\s+)?Fig(?:ure)?\.?\s*S?\d+[A-Za-z]?|"
    r"Supplementary\s+Fig(?:ure)?\.?\s*S?\d+[A-Za-z]?|"
    r"Figure\s+S?\d+[A-Za-z]?)\s*(?:\.(?!\d)|:|\||$)",
    re.I,
)
# A note under a figure whose legend is printed on another page, such as
# Cell Press's "(legend on next page)". It points to the caption; it is not
# part of the figure.
LEGEND_ELSEWHERE_PATTERN = re.compile(
    r"\b(?:legend|caption)\s+(?:on|continued\s+on)\s+(?:the\s+)?(?:next|following|previous)\s+page\b",
    re.I,
)


@dataclass(frozen=True)
class Rect:
    left: float
    top: float
    width: float
    height: float

    @property
    def right(self) -> float:
        return self.left + self.width

    @property
    def bottom(self) -> float:
        return self.top + self.height

    @property
    def area(self) -> float:
        return max(0.0, self.width) * max(0.0, self.height)

    def to_json(self) -> dict[str, float]:
        return {
            "left": round(self.left, 3),
            "top": round(self.top, 3),
            "width": round(self.width, 3),
            "height": round(self.height, 3),
        }


@dataclass(frozen=True)
class TextBox:
    rect: Rect
    text: str


@dataclass(frozen=True)
class Target:
    label: str
    page_number: int
    caption_box: Rect | None
    caption_text: str
    source: str


@dataclass(frozen=True)
class Candidate:
    source: str
    rect: Rect
    confidence: float
    reasons: tuple[str, ...]
    warnings: tuple[str, ...]


def candidate_with_adjusted_score(
    candidate: Candidate,
    *,
    delta: float,
    reason: str,
    warning: str | None = None,
) -> Candidate:
    warnings = list(candidate.warnings)
    if warning:
        warnings.append(warning)
    return Candidate(
        candidate.source,
        candidate.rect,
        max(0.0, min(1.0, candidate.confidence + delta)),
        (*candidate.reasons, reason),
        tuple(warnings),
    )


def label_namespace(label: str) -> str:
    normalized = normalize_label(label)
    if re.match(r"(?i)^Extended Data Figure\s+\d+", normalized):
        return "extended-data"
    if re.match(r"(?i)^Supplementary Figure\s+", normalized):
        return "supplementary"
    if re.match(r"(?i)^Figure\s+S\d+", normalized):
        return "supplementary"
    return "main"





@dataclass
class PdfCase:
    attachment_id: int
    attachment_key: str
    parent_item_key: str
    source_filename: str
    pdf_path: Path
    mineru_dir: Path


def poppler_tool_path(poppler_bin: Path, tool: str) -> str:
    """The full path of a Poppler tool in poppler_bin.

    Tools are started by full path because Windows searches for a program on
    the launching process's own PATH, not the PATH handed to the child, so a
    bare name can miss poppler_bin (issue #588).
    """
    path = poppler_bin / f"{tool}{'.exe' if os.name == 'nt' else ''}"
    if not path.is_file():
        raise FileNotFoundError(f"Poppler tool not found: {path}")
    return str(path)


def run(
    cmd: list[str],
    *,
    cwd: Path | None = None,
    poppler_bin: Path,
    timeout: int = DEFAULT_COMMAND_TIMEOUT_SECONDS,
) -> str:
    """Run the Poppler tool named by cmd[0] from poppler_bin."""
    env = os.environ.copy()
    env["PATH"] = f"{poppler_bin}{os.pathsep}{env.get('PATH', '')}"
    proc = subprocess.run(
        [poppler_tool_path(poppler_bin, cmd[0]), *cmd[1:]],
        cwd=str(cwd or REPO_ROOT),
        env=env,
        check=True,
        text=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        timeout=timeout,
    )
    return proc.stdout


def pdf_page_count(pdf_path: Path, poppler_bin: Path) -> int | None:
    try:
        output = run(["pdfinfo", str(pdf_path)], poppler_bin=poppler_bin, timeout=30)
    except Exception:
        return None
    match = re.search(r"^Pages:\s+(\d+)\s*$", output, re.M)
    return int(match.group(1)) if match else None


def rect_union(rects: list[Rect]) -> Rect:
    left = min(rect.left for rect in rects)
    top = min(rect.top for rect in rects)
    right = max(rect.right for rect in rects)
    bottom = max(rect.bottom for rect in rects)
    return Rect(left, top, right - left, bottom - top)


def intersect_area(left: Rect, right: Rect) -> float:
    x1 = max(left.left, right.left)
    y1 = max(left.top, right.top)
    x2 = min(left.right, right.right)
    y2 = min(left.bottom, right.bottom)
    return max(0.0, x2 - x1) * max(0.0, y2 - y1)


def horizontal_overlap_ratio(left: Rect, right: Rect) -> float:
    overlap = min(left.right, right.right) - max(left.left, right.left)
    return max(0.0, overlap) / max(1.0, min(left.width, right.width))


def vertical_gap(left: Rect, right: Rect) -> float:
    if left.bottom < right.top:
        return right.top - left.bottom
    if right.bottom < left.top:
        return left.top - right.bottom
    return 0.0


def normalize_label(raw: str) -> str:
    text = re.sub(r"\s+", " ", raw.strip())
    text = re.sub(r"(?i)\bfig(?:ure)?\.?\s*", "Figure ", text)
    text = re.sub(r"(?i)^extended data figure", "Extended Data Figure", text)
    text = re.sub(r"(?i)^supplementary figure", "Supplementary Figure", text)
    match = re.match(
        r"(?i)^(Extended Data |Supplementary )?Figure\s+(S?\d+)[A-Za-z]?",
        text,
    )
    if not match:
        return text
    prefix = match.group(1) or ""
    return f"{prefix}Figure {match.group(2).upper()}".strip()


def caption_label(text: str) -> str:
    match = CAPTION_PATTERN.match(text)
    return normalize_label(match.group(1)) if match else ""


def normalize_manifest_label(raw: str) -> str:
    text = re.sub(r"\s+", " ", raw.strip())
    match = re.match(r"(?i)^fig(?:ure)?[-_\s]*(S?\d+)[A-Za-z]?$", text)
    if match:
        return f"Figure {match.group(1).upper()}"
    return normalize_label(text)


def strip_namespace(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def parse_attrs(raw: str) -> dict[str, str]:
    return dict(re.findall(r'([A-Za-z_:][\w:.-]*)="([^"]*)"', raw))


def parse_pdf_xml_loose(xml_text: str) -> dict[int, dict[str, Any]]:
    pages: dict[int, dict[str, Any]] = {}
    page_pattern = re.compile(r"<page\b([^>]*)>(.*?)</page>", re.S)
    text_pattern = re.compile(r"<text\b([^>]*)>(.*?)</text>", re.S)
    image_pattern = re.compile(r"<image\b([^>]*)/>", re.S)
    for page_match in page_pattern.finditer(xml_text):
        page_attrs = parse_attrs(page_match.group(1))
        try:
            number = int(page_attrs["number"])
            page = {
                "number": number,
                "width": float(page_attrs["width"]),
                "height": float(page_attrs["height"]),
                "texts": [],
                "images": [],
            }
        except (KeyError, ValueError):
            continue
        body = page_match.group(2)
        for text_match in text_pattern.finditer(body):
            attrs = parse_attrs(text_match.group(1))
            raw_text = re.sub(r"<[^>]+>", "", text_match.group(2))
            text = html.unescape(raw_text)
            text = re.sub(r"\s+", " ", text).strip()
            if not text:
                continue
            try:
                page["texts"].append(
                    TextBox(
                        Rect(
                            float(attrs.get("left", 0)),
                            float(attrs.get("top", 0)),
                            float(attrs.get("width", 0)),
                            float(attrs.get("height", 0)),
                        ),
                        text,
                    ),
                )
            except ValueError:
                continue
        for image_match in image_pattern.finditer(body):
            attrs = parse_attrs(image_match.group(1))
            try:
                page["images"].append(
                    Rect(
                        float(attrs.get("left", 0)),
                        float(attrs.get("top", 0)),
                        float(attrs.get("width", 0)),
                        float(attrs.get("height", 0)),
                    ),
                )
            except ValueError:
                continue
        pages[number] = page
    return pages


def parse_pdf_xml(pdf_path: Path, poppler_bin: Path) -> dict[int, dict[str, Any]]:
    with tempfile.TemporaryDirectory(prefix="figure-geometry-xml-") as tmp_name:
        tmp = Path(tmp_name)
        run(
            ["pdftohtml", "-xml", "-hidden", str(pdf_path), "out"],
            cwd=tmp,
            poppler_bin=poppler_bin,
        )
        xml_path = tmp / "out.xml"
        xml_text = xml_path.read_text(errors="replace")
        try:
            root = ET.fromstring(xml_text)
        except ET.ParseError:
            pages = parse_pdf_xml_loose(xml_text)
            mark_running_furniture(pages)
            mark_line_numbers(pages)
            return pages
        pages: dict[int, dict[str, Any]] = {}
        for page_el in root:
            if strip_namespace(page_el.tag) != "page":
                continue
            number = int(page_el.attrib["number"])
            page = {
                "number": number,
                "width": float(page_el.attrib["width"]),
                "height": float(page_el.attrib["height"]),
                "texts": [],
                "images": [],
            }
            for child in page_el:
                tag = strip_namespace(child.tag)
                attrs = child.attrib
                if tag == "text":
                    text = html.unescape("".join(child.itertext()))
                    text = re.sub(r"\s+", " ", text).strip()
                    if not text:
                        continue
                    page["texts"].append(
                        TextBox(
                            Rect(
                                float(attrs.get("left", 0)),
                                float(attrs.get("top", 0)),
                                float(attrs.get("width", 0)),
                                float(attrs.get("height", 0)),
                            ),
                            text,
                        ),
                    )
                elif tag == "image":
                    page["images"].append(
                        Rect(
                            float(attrs.get("left", 0)),
                            float(attrs.get("top", 0)),
                            float(attrs.get("width", 0)),
                            float(attrs.get("height", 0)),
                        ),
                    )
            pages[number] = page
        mark_running_furniture(pages)
        mark_line_numbers(pages)
        return pages


def text_lines(boxes: list[TextBox]) -> list[Rect]:
    """Runs of text, top to bottom: boxes on the same line that continue one
    another. pdftohtml splits a line at every font change, so one run can be
    several boxes; a gap wider than a character ends the run, so separate
    labels on one row (a figure's panel titles) stay separate."""
    rows: list[list[Rect]] = []
    for box in sorted(boxes, key=lambda item: (item.rect.top, item.rect.left)):
        center = box.rect.top + box.rect.height / 2
        for row in rows:
            first = row[0]
            if abs(center - (first.top + first.height / 2)) <= max(3.0, first.height * 0.5):
                row.append(box.rect)
                break
        else:
            rows.append([box.rect])
    runs: list[Rect] = []
    for row in rows:
        row.sort(key=lambda rect: rect.left)
        run = [row[0]]
        for rect in row[1:]:
            if rect.left - max(item.right for item in run) > max(6.0, rect.height * 0.8):
                runs.append(rect_union(run))
                run = []
            run.append(rect)
        runs.append(rect_union(run))
    return sorted(runs, key=lambda rect: (rect.top, rect.left))


def mark_running_furniture(pages: dict[int, dict[str, Any]]) -> None:
    """Record on each page the bottom of its running header and the top of
    its running footer, where it has them.

    A running header or footer is text near the top or bottom of the page
    that repeats on many pages, apart from its numbers; journals that
    alternate two headers between facing pages repeat each on about half.
    Matching the words, not the height, keeps a page's first or last body
    line out: body text starts at the same height on every page but never
    repeats. A page number is furniture too, alone or beside other text:
    a bare number whose value rises by one with each page.
    A figure lies between the two.
    """
    if len(pages) < 3:
        return

    def furniture_key(text: str) -> str:
        return re.sub(r"[\d\s]+", " ", text).strip().lower()

    bands: dict[str, dict[int, list[TextBox]]] = {"header": {}, "footer": {}}
    recurrence: dict[tuple[str, str], int] = {}

    def page_number_key(box: TextBox, number: int) -> str | None:
        text = box.text.strip()
        return f"page {int(text) - number}" if re.fullmatch(r"\d{1,4}", text) else None

    for number, page in pages.items():
        bands["header"][number] = [box for box in page["texts"] if box.rect.top <= page["height"] * 0.10]
        bands["footer"][number] = [box for box in page["texts"] if box.rect.bottom >= page["height"] * 0.90]
        for band, by_page in bands.items():
            for key in {furniture_key(box.text) for box in by_page[number]}:
                # Furniture names the journal, article or authors; a short
                # label such as a figure's "(a)" can also open many pages.
                if len(re.findall(r"[^\W\d_]", key)) >= 6:
                    recurrence[(band, key)] = recurrence.get((band, key), 0) + 1
            for key in {page_number_key(box, number) for box in by_page[number]} - {None}:
                recurrence[(band, key)] = recurrence.get((band, key), 0) + 1
    needed = max(3, math.ceil(len(pages) * 0.25))
    for band, by_page in bands.items():
        for number, boxes in by_page.items():
            repeated = [
                box.rect for box in boxes
                if recurrence.get((band, furniture_key(box.text)), 0) >= needed
                or recurrence.get((band, page_number_key(box, number)), 0) >= needed
            ]
            if not repeated:
                continue
            if band == "header":
                pages[number]["header_bottom"] = max(rect.bottom for rect in repeated)
            else:
                pages[number]["footer_top"] = min(rect.top for rect in repeated)


def mark_line_numbers(pages: dict[int, dict[str, Any]]) -> None:
    """Record on each page the line numbers of a manuscript, if it has them.

    A preprint often numbers its lines in the margin: a column of bare
    numbers, aligned on their right edge, counting up by one down the page.
    They are page furniture, and a row that carries one and holds text is
    a line of the manuscript's own text, not part of a figure, whose inner
    text is in its image.
    """
    for page in pages.values():
        columns: dict[int, list[TextBox]] = {}
        for box in page["texts"]:
            if not re.fullmatch(r"\d{1,5}", box.text.strip()):
                continue
            outer = box.rect.right <= page["width"] * 0.15 or box.rect.left >= page["width"] * 0.85
            if outer:
                columns.setdefault(round(box.rect.right / 4.0), []).append(box)
        for column in columns.values():
            column.sort(key=lambda box: box.rect.top)
            steps = [int(b.text) - int(a.text) for a, b in zip(column, column[1:])]
            if len(column) >= 5 and sum(step == 1 for step in steps) >= len(steps) * 0.8:
                page.setdefault("line_numbers", []).extend(box.rect for box in column)


def body_text_floor(
    page: dict[str, Any],
    x_window: tuple[float, float],
    caption_top: float,
    top: float,
) -> float:
    """The bottom of the lowest block of body text above the caption.

    Body text is two or more wide lines at regular spacing, with the
    paragraph's shorter last line. A figure's own labels are short, so they
    do not form such a block. Pixel gaps cannot make this cut: the space
    between a paragraph and a figure is often no wider than the space
    between a figure's panels.
    """
    left, right = x_window
    width = max(1.0, right - left)
    boxes = [
        box
        for box in page["texts"]
        if top <= box.rect.top
        and box.rect.bottom <= caption_top
        and min(box.rect.right, right) - max(box.rect.left, left) >= box.rect.width * 0.6
    ]
    lines = text_lines(boxes)
    wide = [line for line in lines if line.width >= width * 0.5]
    floor = top
    for previous, line in zip(wide, wide[1:]):
        spacing = line.top - previous.top
        if spacing <= 0 or spacing > max(line.height, previous.height) * 1.8:
            continue
        bottom = line.bottom
        for following in lines:
            if (
                following.width < width * 0.5
                and 0 < following.top - line.top <= line.height * 1.8
                and abs(following.left - line.left) <= 6.0
            ):
                bottom = max(bottom, following.bottom)
        floor = max(floor, bottom)
    return floor


def load_cases(
    mineru_root: Path,
    zotero_storage: Path,
) -> list[PdfCase]:
    cases: list[PdfCase] = []
    for source_path in sorted(mineru_root.glob("*/_llm_source.json")):
        try:
            data = json.loads(source_path.read_text())
        except Exception:
            continue
        key = str(data.get("attachmentKey") or "").strip()
        filename = str(data.get("sourceFilename") or "").strip()
        attachment_id = int(data.get("attachmentId") or source_path.parent.name)
        if not key or not filename:
            continue
        pdf_path = zotero_storage / key / filename
        if not pdf_path.exists():
            continue
        cases.append(
            PdfCase(
                attachment_id=attachment_id,
                attachment_key=key,
                parent_item_key=str(data.get("parentItemKey") or ""),
                source_filename=filename,
                pdf_path=pdf_path,
                mineru_dir=source_path.parent,
            ),
        )
    return cases


def load_storage_pdf_cases(
    zotero_storage: Path,
    existing_cases: list[PdfCase],
    mineru_root: Path,
) -> list[PdfCase]:
    existing_paths = {case.pdf_path.resolve() for case in existing_cases}
    cases: list[PdfCase] = []
    for pdf_path in sorted(zotero_storage.glob("*/*.pdf")):
        resolved = pdf_path.resolve()
        if resolved in existing_paths:
            continue
        attachment_key = pdf_path.parent.name
        stable_id = 900000 + zlib.crc32(str(resolved).encode("utf-8")) % 100000
        cases.append(
            PdfCase(
                attachment_id=stable_id,
                attachment_key=attachment_key,
                parent_item_key="",
                source_filename=pdf_path.name,
                pdf_path=pdf_path,
                mineru_dir=mineru_root / f"storage-only-{attachment_key}",
            ),
        )
    return cases


def targets_from_pdf_text(pages: dict[int, dict[str, Any]]) -> list[Target]:
    targets: list[Target] = []
    # A label set in its own type ("Figure 1" in bold, then the title) needs
    # no punctuation after it: the font change marks where the label ends.
    # A figure reference set apart as a link looks the same and can open a
    # paragraph ("Figure 1 E shows ..."), so such a label stands for a
    # caption only when no punctuated one has that label.
    unpunctuated: list[Target] = []
    seen: set[tuple[str, int]] = set()
    for page_number, page in pages.items():
        for text_box in page["texts"]:
            caption_text = merged_caption_line(text_box, page)
            label = caption_label(caption_text)
            found = targets
            if not label:
                label = caption_label(text_box.text)
                found = unpunctuated
            if not label or not opens_caption_line(text_box.rect, page):
                continue
            key = (label, page_number)
            if key in seen:
                continue
            seen.add(key)
            found.append(
                Target(
                    label=label,
                    page_number=page_number,
                    caption_box=caption_line_extent(text_box.rect, page),
                    caption_text=caption_text,
                    source="pdf-text",
                ),
            )
    punctuated_labels = {target.label for target in targets}
    targets.extend(target for target in unpunctuated if target.label not in punctuated_labels)
    targets.sort(key=lambda target: target.page_number)
    return targets


def opens_caption_line(label: Rect, page: dict[str, Any]) -> bool:
    """Whether a figure label here can open a caption.

    A caption's label starts its line, and that line starts a paragraph.
    Body text refers to figures too, often with the reference set apart as
    a link ("... units in the same cluster (Figure 1D). Third, ..."), and
    a sentence can even begin a line with one ("Fig. 3a. The proportion of
    trials ..."); either way the reference is inside a paragraph: there is
    text before it on its line, or a full line of the same size directly
    above it.
    """
    line = next(
        (run for run in text_lines([box for box in page["texts"] if abs(box.rect.top - label.top) <= label.height])
         if run.left <= label.left + 1 and run.right >= label.right - 1),
        label,
    )
    if line.left < label.left - 1:
        return False
    for run in text_lines(
        [box for box in page["texts"] if line.top - line.height * 2 <= box.rect.top < line.top - 1]
    ):
        if (
            0 < line.top - run.top <= line.height * 1.5
            and abs(run.height - line.height) <= line.height * 0.2
            and abs(run.right - line.right) <= 6.0
            and run.left <= line.left + line.height * 2
            and run.width >= line.width * 0.8
        ):
            return False
    return True


def merged_caption_line(text_box: TextBox, page: dict[str, Any]) -> str:
    """The line of text that starts with this box.

    pdftohtml splits a line at every font change, and a label can be split
    itself: in small capitals "FIG" and ". 2." are separate boxes. Boxes
    that touch are one word and join without a space.
    """
    # Only a box that could begin a label ("Fig", "Supplementary",
    # "Extended Data") needs its line.
    if not re.match(r"(?i)\s*[fse]", text_box.text):
        return text_box.text
    center_y = text_box.rect.top + text_box.rect.height / 2
    same_line: list[TextBox] = []
    for other in page["texts"]:
        if other is text_box or other.rect.left < text_box.rect.right - 2:
            continue
        other_center_y = other.rect.top + other.rect.height / 2
        if abs(other_center_y - center_y) > max(6.0, text_box.rect.height * 0.75):
            continue
        if other.rect.left - text_box.rect.right > page["width"] * 0.08:
            continue
        same_line.append(other)
    line = text_box.text
    current_right = text_box.rect.right
    for other in sorted(same_line, key=lambda box: box.rect.left):
        gap = other.rect.left - current_right
        if gap > page["width"] * 0.08:
            break
        line += ("" if gap <= 1.0 else " ") + other.text
        current_right = max(current_right, other.rect.right)
        if len(line) >= 800:
            break
    return re.sub(r"\s+", " ", line).strip()


def mineru_entry_captions(entry: dict[str, Any]) -> list[str]:
    captions: list[str] = []
    if isinstance(entry.get("image_caption"), list):
        captions.extend(str(caption) for caption in entry["image_caption"])
    if isinstance(entry.get("table_caption"), list):
        captions.extend(str(caption) for caption in entry["table_caption"])
    return captions


def manifest_page_number(entry: dict[str, Any]) -> int | None:
    for key in ("pdfCropPage", "page"):
        value = entry.get(key)
        if isinstance(value, (int, float)) and math.isfinite(value) and value >= 0:
            return int(value) + 1
    return None


def manifest_figure_label(entry: dict[str, Any]) -> str:
    caption = entry.get("caption")
    if isinstance(caption, str):
        label = caption_label(caption)
        if label:
            return label
    for key in ("label", "baseLabel"):
        value = entry.get(key)
        if not isinstance(value, str) or not value.strip():
            continue
        label = normalize_manifest_label(value)
        if re.match(r"(?i)^(?:Extended Data |Supplementary )?Figure\s+S?\d+", label):
            return label
    return ""


def manifest_figure_entries(manifest: dict[str, Any]) -> list[dict[str, Any]]:
    entries: list[dict[str, Any]] = []
    for section in manifest.get("sections") or []:
        if not isinstance(section, dict):
            continue
        for figure in section.get("figures") or []:
            if isinstance(figure, dict):
                entries.append(figure)
    for figure in manifest.get("allFigures") or []:
        if isinstance(figure, dict):
            entries.append(figure)
    return entries


def targets_from_manifest(case: PdfCase) -> list[Target]:
    manifest_path = case.mineru_dir / "manifest.json"
    if not manifest_path.exists():
        return []
    try:
        manifest = json.loads(manifest_path.read_text())
    except Exception:
        return []
    if not isinstance(manifest, dict):
        return []
    targets: list[Target] = []
    seen: set[tuple[str, int]] = set()
    for entry in manifest_figure_entries(manifest):
        label = manifest_figure_label(entry)
        page_number = manifest_page_number(entry)
        if not label or not page_number:
            continue
        caption = entry.get("caption")
        caption_text = str(caption) if isinstance(caption, str) else label
        key = (label, page_number)
        if key in seen:
            continue
        seen.add(key)
        targets.append(
            Target(
                label=label,
                page_number=page_number,
                caption_box=None,
                caption_text=caption_text,
                source="mineru-manifest",
            ),
        )
    return targets


def targets_from_mineru_semantics(case: PdfCase) -> list[Target]:
    content_path = case.mineru_dir / "content_list.json"
    if not content_path.exists():
        candidates = sorted(case.mineru_dir.glob("*_content_list.json"))
        if len(candidates) != 1:
            return []
        content_path = candidates[0]
    try:
        content = json.loads(content_path.read_text())
    except Exception:
        return []
    targets: list[Target] = []
    seen: set[tuple[str, int]] = set()
    for entry in content:
        captions = mineru_entry_captions(entry)
        for caption in captions:
            label = caption_label(str(caption))
            page_idx = entry.get("page_idx")
            if not label or page_idx is None:
                continue
            page_number = int(page_idx) + 1
            key = (label, page_number)
            if key in seen:
                continue
            seen.add(key)
            targets.append(
                Target(
                    label=label,
                    page_number=page_number,
                    caption_box=None,
                    caption_text=str(caption),
                    source="mineru-caption",
                ),
            )
    return targets


def merge_targets(
    pdf_targets: list[Target],
    mineru_targets: list[Target],
    pages: dict[int, dict[str, Any]],
) -> list[Target]:
    by_label: dict[str, Target] = {}
    for target in pdf_targets + mineru_targets:
        existing = by_label.get(target.label)
        if not existing:
            by_label[target.label] = target
            continue
        page_number = existing.page_number
        if (
            target.source == "mineru-manifest"
            and existing.source != "mineru-manifest"
        ):
            page_number = target.page_number
        caption_text = existing.caption_text
        if len(target.caption_text) > len(caption_text):
            caption_text = target.caption_text
        sources = []
        for source in (existing.source, target.source):
            for part in source.split("+"):
                if part not in sources:
                    sources.append(part)
        caption_box = (
            existing.caption_box if existing.page_number == page_number else None
        )
        if not caption_box and target.caption_box and target.page_number == page_number:
            caption_box = target.caption_box
        by_label[target.label] = Target(
            label=existing.label,
            page_number=page_number,
            caption_box=caption_box,
            caption_text=caption_text,
            source="+".join(sources),
        )
    targets = list(by_label.values())
    targets.sort(key=lambda item: (item.page_number, item.label))
    resolved: list[Target] = []
    for target in targets:
        if target.caption_box or target.page_number not in pages:
            resolved.append(target)
            continue
        label_pattern = re.compile(re.escape(target.label).replace(r"\ ", r"\s+"), re.I)
        caption_box = None
        for box in pages[target.page_number]["texts"]:
            if label_pattern.search(normalize_label(box.text)):
                caption_box = box.rect
                break
        resolved.append(
            Target(
                label=target.label,
                page_number=target.page_number,
                caption_box=caption_box,
                caption_text=target.caption_text,
                source=target.source,
            ),
        )
    return resolved


def is_page_furniture(rect: Rect, page: dict[str, Any]) -> bool:
    width_ratio = rect.width / max(1.0, page["width"])
    height_ratio = rect.height / max(1.0, page["height"])
    area_ratio = rect.area / max(1.0, page["width"] * page["height"])
    return (
        (width_ratio < 0.08 and height_ratio > 0.45)
        or area_ratio < 0.0015
        or rect.width < 18
        or rect.height < 18
    )


def is_caption_text_box(box: TextBox, target: Target) -> bool:
    if target.caption_box and intersect_area(box.rect, target.caption_box) > 0:
        return True
    return target.label.lower() in normalize_label(box.text).lower()


def text_overlap_ratio(rect: Rect, page: dict[str, Any], target: Target) -> float:
    overlap = 0.0
    for box in page["texts"]:
        if is_caption_text_box(box, target):
            continue
        overlap += intersect_area(rect, box.rect)
    return overlap / max(1.0, rect.area)


def paragraph_text_overlap_ratio(
    rect: Rect,
    page: dict[str, Any],
    target: Target,
) -> float:
    overlap = 0.0
    for box in page["texts"]:
        if is_caption_text_box(box, target):
            continue
        if not is_paragraph_like_box(box, rect) or box.rect.height > 32:
            continue
        box_overlap = intersect_area(rect, box.rect)
        if box_overlap / max(1.0, box.rect.area) < 0.65:
            continue
        overlap += box_overlap
    return overlap / max(1.0, rect.area)


def candidate_is_near_caption(rect: Rect, page: dict[str, Any], target: Target) -> bool:
    if not target.caption_box:
        return True
    gap_ratio = vertical_gap(rect, target.caption_box) / max(1.0, page["height"])
    horizontal = horizontal_overlap_ratio(rect, target.caption_box)
    return gap_ratio <= 0.34 and horizontal >= 0.18


def score_candidate(
    source: str,
    rect: Rect,
    box_count: int,
    reasons: list[str],
    page: dict[str, Any],
    target: Target,
    framed: bool = False,
) -> Candidate:
    """`framed`: the candidate is a drawn frame and all inside it, so the
    text it holds is the figure's content, not body text."""
    confidence = 0.64 if source == "pdf-image-object" else 0.48
    area_ratio = rect.area / max(1.0, page["width"] * page["height"])
    confidence += min(0.08, area_ratio * 0.55)
    if target.caption_box:
        gap_ratio = vertical_gap(rect, target.caption_box) / max(1.0, page["height"])
        horizontal = horizontal_overlap_ratio(rect, target.caption_box)
        if gap_ratio <= 0.04:
            confidence += 0.18
            reasons.append("touches caption band")
        elif gap_ratio <= 0.18:
            confidence += 0.12
            reasons.append("near caption")
        elif gap_ratio <= 0.32:
            confidence += 0.07
            reasons.append("same page as caption")
        if horizontal >= 0.65:
            confidence += 0.10
            reasons.append("same column as caption")
        elif horizontal >= 0.25:
            confidence += 0.05
            reasons.append("partial caption-column overlap")
    if box_count > 1:
        confidence += 0.04
    warnings: list[str] = []
    if framed:
        reasons.append("text framed against caption")
        return Candidate(source, rect, max(0.0, min(1.0, confidence)), tuple(reasons), tuple(warnings))
    # The ink fallback deliberately removed text during component detection.
    # Restored short axis/panel labels are figure evidence, not body-text noise.
    overlap = (paragraph_text_overlap_ratio(rect, page, target)
               if source == "rendered-ink" else text_overlap_ratio(rect, page, target))
    if overlap > 0.03:
        confidence -= min(0.50, overlap * 2.4)
        warnings.append("substantial non-caption text overlap")
    paragraph_overlap = paragraph_text_overlap_ratio(rect, page, target)
    if paragraph_overlap > 0.04:
        confidence -= min(0.55, paragraph_overlap * 4.0)
        warnings.append("paragraph-like text overlap")
    confidence = max(0.0, min(1.0, confidence))
    return Candidate(source, rect, confidence, tuple(reasons), tuple(warnings))


def choose_image_candidate(page: dict[str, Any], target: Target) -> Candidate | None:
    boxes = [box for box in page["images"] if not is_page_furniture(box, page)]
    candidates: list[Candidate] = []
    for box in boxes:
        candidates.append(
            score_candidate(
                "pdf-image-object",
                box,
                1,
                ["pdf image object"],
                page,
                target,
            ),
        )
    near = [box for box in boxes if candidate_is_near_caption(box, page, target)]
    if len(near) > 1:
        candidates.append(
            score_candidate(
                "pdf-image-object",
                rect_union(near),
                len(near),
                ["compound pdf image object group"],
                page,
                target,
            ),
        )
    if not candidates:
        return None
    return max(candidates, key=lambda item: item.confidence)


def should_caption_region_override(
    candidate: Candidate | None,
    region_candidate: Candidate,
    page: dict[str, Any],
) -> bool:
    if not candidate:
        return True
    # An image object covers the figure's picture but not the labels and
    # titles set as text around it. A region that holds the whole image and
    # no body text is the same figure, whole.
    if (
        candidate.source == "pdf-image-object"
        and not region_candidate.warnings
        and region_candidate.confidence >= MIN_ACCEPTED_CONFIDENCE
        and intersect_area(candidate.rect, region_candidate.rect)
        >= candidate.rect.area * 0.95
    ):
        return True
    if candidate.source == "pdf-image-object" and candidate.confidence >= 0.84:
        overlap = intersect_area(candidate.rect, region_candidate.rect)
        overlap_ratio = overlap / max(
            1.0,
            min(candidate.rect.area, region_candidate.rect.area),
        )
        if overlap_ratio < 0.20:
            return False
    return (
        region_candidate.confidence >= candidate.confidence + 0.02
        or (
            region_candidate.confidence >= 0.50
            and region_candidate.rect.area >= candidate.rect.area * 1.25
        )
        or (
            candidate.confidence <= 0.86
            and region_candidate.confidence >= candidate.confidence - 0.06
        )
    )


def render_page(pdf_path: Path, page_number: int, dpi: int, poppler_bin: Path) -> Image.Image:
    with tempfile.TemporaryDirectory(prefix="figure-render-") as tmp_name:
        prefix = Path(tmp_name) / "page"
        run(
            [
                "pdftoppm",
                "-png",
                "-r",
                str(dpi),
                "-f",
                str(page_number),
                "-l",
                str(page_number),
                str(pdf_path),
                str(prefix),
            ],
            poppler_bin=poppler_bin,
        )
        paths = sorted(Path(tmp_name).glob("page-*.png"))
        if not paths:
            raise RuntimeError(
                f"pdftoppm did not produce a PNG for page {page_number}"
            )
        path = paths[0]
        return Image.open(path).convert("RGB")


def scale_rect(rect: Rect, sx: float, sy: float) -> tuple[int, int, int, int]:
    return (
        int(math.floor(rect.left * sx)),
        int(math.floor(rect.top * sy)),
        int(math.ceil(rect.right * sx)),
        int(math.ceil(rect.bottom * sy)),
    )


def rect_from_pixels(
    bbox: tuple[int, int, int, int],
    sx: float,
    sy: float,
) -> Rect:
    left, top, right, bottom = bbox
    return Rect(left / sx, top / sy, (right - left) / sx, (bottom - top) / sy)


def boolean_intervals(active: np.ndarray) -> list[tuple[int, int]]:
    intervals: list[tuple[int, int]] = []
    start: int | None = None
    for index, value in enumerate(active.tolist()):
        if value and start is None:
            start = index
        elif not value and start is not None:
            intervals.append((start, index))
            start = None
    if start is not None:
        intervals.append((start, len(active)))
    return intervals


def merge_intervals(
    intervals: list[tuple[int, int]],
    max_gap: int,
) -> list[tuple[int, int]]:
    if not intervals:
        return []
    merged = [intervals[0]]
    for start, end in intervals[1:]:
        prev_start, prev_end = merged[-1]
        if start - prev_end <= max_gap:
            merged[-1] = (prev_start, end)
        else:
            merged.append((start, end))
    return merged


def rendered_content_x_bounds(
    mask: np.ndarray,
    page: dict[str, Any],
    sx: float,
) -> tuple[float, float]:
    col_counts = mask.sum(axis=0)
    active = col_counts >= max(8, int(mask.shape[0] * 0.0015))
    intervals = boolean_intervals(active)
    if not intervals:
        return page["width"] * 0.05, page["width"] * 0.95
    left = min(start for start, _ in intervals) / sx
    right = max(end for _, end in intervals) / sx
    left = max(page["width"] * 0.02, left)
    right = min(page["width"] * 0.98, right)
    if right - left < page["width"] * 0.25:
        return page["width"] * 0.05, page["width"] * 0.95
    return left, right


def is_same_row_label_neighbor(
    rect: Rect,
    other: Rect,
    max_gap: float,
    right_edge: bool,
) -> bool:
    overlap = min(rect.bottom, other.bottom) - max(rect.top, other.top)
    if overlap < 0.5 * max(1.0, min(rect.height, other.height)):
        return False
    gap = rect.left - other.right if right_edge else other.left - rect.right
    return -1.0 <= gap <= max_gap


def drop_edge_figure_labels(
    margin: list[Rect],
    inner: list[Rect],
    max_gap: float,
    right_edge: bool,
) -> list[Rect]:
    """Return the margin boxes that are not part of a row of figure labels.

    Axis tick labels at the page edge sit beside other short labels on the
    same row ("80" next to "90"); vertical journal text in the margin has no
    such neighbour. Boxes are linked from the inside out, so a run of edge
    labels counts when its innermost member touches a label outside the margin.
    """
    ordered = sorted(margin, key=lambda rect: rect.left if right_edge else -rect.right)
    labels = list(inner)
    furniture: list[Rect] = []
    for rect in ordered:
        if any(is_same_row_label_neighbor(rect, other, max_gap, right_edge) for other in labels):
            labels.append(rect)
        else:
            furniture.append(rect)
    return furniture


def mask_margin_furniture_text(
    mask: np.ndarray,
    page: dict[str, Any],
    sx: float,
) -> None:
    page_width = max(1.0, page["width"])
    narrow_boxes = [
        box.rect
        for box in page["texts"]
        if box.rect.width <= page_width * 0.04
    ]
    left_margin = [rect for rect in narrow_boxes if rect.right <= page_width * 0.07]
    right_margin = [rect for rect in narrow_boxes if rect.left >= page_width * 0.93]
    inner = [
        rect
        for rect in narrow_boxes
        if page_width * 0.07 < rect.right and rect.left < page_width * 0.93
    ]
    margin_padding = page_width * 0.035
    left_margin = drop_edge_figure_labels(left_margin, inner, margin_padding, right_edge=False)
    right_margin = drop_edge_figure_labels(right_margin, inner, margin_padding, right_edge=True)
    for rect in page.get("line_numbers", []):
        if rect.right <= page_width * 0.5:
            mask[:, : min(mask.shape[1], int(math.ceil((rect.right + 2.0) * sx)))] = False
        else:
            mask[:, max(0, int(math.floor((rect.left - 2.0) * sx))) :] = False
    if left_margin:
        boundary = max(rect.right for rect in left_margin) + margin_padding
        mask[:, : min(mask.shape[1], int(math.ceil(boundary * sx)))] = False
    if right_margin:
        boundary = min(rect.left for rect in right_margin) - margin_padding
        mask[:, max(0, int(math.floor(boundary * sx))) :] = False


def detect_two_column_text_windows(
    page: dict[str, Any],
    content_left: float,
    content_right: float,
) -> list[tuple[float, float]]:
    content_width = max(1.0, content_right - content_left)
    midpoint = (content_left + content_right) / 2
    boxes: list[Rect] = []
    for box in page["texts"]:
        rect = box.rect
        if rect.top < page["height"] * 0.09:
            continue
        if rect.height > 32:
            continue
        if rect.left < content_left - 20 or rect.right > content_right + 20:
            continue
        if rect.width < max(140.0, content_width * 0.20):
            continue
        if rect.width > content_width * 0.60:
            continue
        boxes.append(rect)
    left_boxes = [box for box in boxes if (box.left + box.right) / 2 < midpoint]
    right_boxes = [box for box in boxes if (box.left + box.right) / 2 >= midpoint]
    if len(left_boxes) < 4 or len(right_boxes) < 4:
        return []
    # The inner edges come from the typical line, not the extreme one:
    # justified body text shares one edge per column, while a fragment of a
    # full-width caption can cross the gutter.
    left_rights = sorted(box.right for box in left_boxes)
    right_lefts = sorted(box.left for box in right_boxes)
    raw_left = (
        min(box.left for box in left_boxes),
        left_rights[(len(left_rights) * 3) // 4],
    )
    raw_right = (
        right_lefts[len(right_lefts) // 4],
        max(box.right for box in right_boxes),
    )
    gutter = raw_right[0] - raw_left[1]
    if gutter < max(8.0, page["width"] * 0.009):
        return []
    left = (
        max(content_left, raw_left[0] - 10.0),
        min(content_right, raw_left[1] + min(10.0, gutter * 0.35)),
    )
    right = (
        max(content_left, raw_right[0] - min(10.0, gutter * 0.35)),
        min(content_right, raw_right[1] + 10.0),
    )
    min_width = content_width * 0.20
    max_width = content_width * 0.70
    if not (min_width <= left[1] - left[0] <= max_width):
        return []
    if not (min_width <= right[1] - right[0] <= max_width):
        return []
    return [left, right]


def caption_line_rect(page: dict[str, Any], target: Target) -> Rect | None:
    caption = target.caption_box
    if not caption:
        return None
    return caption_line_extent(caption, page)


def caption_line_extent(caption: Rect, page: dict[str, Any]) -> Rect:
    """The caption's first line: the label fragment joined with the text
    fragments that continue it on the same line. pdftohtml splits a line at
    every font change, so the label alone ("Fig. 2") is often a small part
    of the line, and the line is what places the caption on the page."""
    caption_center_y = (caption.top + caption.bottom) / 2
    same_line: list[Rect] = [caption]
    for box in page["texts"]:
        rect = box.rect
        center_y = (rect.top + rect.bottom) / 2
        if abs(center_y - caption_center_y) > max(4.0, caption.height * 0.5):
            continue
        if rect.left < caption.left - 4.0:
            continue
        same_line.append(rect)
    same_line.sort(key=lambda rect: rect.left)
    connected: list[Rect] = []
    right = caption.right
    for rect in same_line:
        if rect.right < caption.left - 4.0:
            continue
        if rect.left > right + max(12.0, caption.height * 1.2):
            break
        connected.append(rect)
        right = max(right, rect.right)
    return rect_union(connected or [caption])


def caption_paragraph_extent(page: dict[str, Any], target: Target) -> Rect | None:
    """The caption's whole paragraph: its first line and the lines that
    follow at the same left edge, line height and spacing. A caption can
    open with a short title line (Cell Press journals) above a legend that
    spans the full page, so the first line alone does not tell how wide the
    figure is."""
    caption = target.caption_box
    if not caption:
        return None
    first = caption_line_extent(caption, page)
    runs = text_lines(
        [box for box in page["texts"] if box.rect.top > first.top and box.rect.top < first.top + page["height"] * 0.5]
    )
    paragraph = [first]
    for run in runs:
        last = paragraph[-1]
        spacing = run.top - last.top
        if spacing <= 0:
            continue
        if spacing > last.height * 1.8:
            break
        if abs(run.left - first.left) <= 6.0 and abs(run.height - first.height) <= first.height * 0.5:
            paragraph.append(run)
    return rect_union(paragraph)


def caption_column_window(
    page: dict[str, Any],
    target: Target,
    content_left: float,
    content_right: float,
) -> tuple[float, float] | None:
    caption = target.caption_box
    if not caption:
        return None
    columns = detect_two_column_text_windows(page, content_left, content_right)
    if len(columns) != 2:
        return None
    caption_center = (caption.left + caption.right) / 2
    column = None
    for candidate in columns:
        if candidate[0] - 8.0 <= caption_center <= candidate[1] + 8.0:
            column = candidate
            break
    if column is None:
        column = min(
            columns,
            key=lambda candidate: min(
                abs(caption_center - candidate[0]),
                abs(caption_center - candidate[1]),
            ),
        )
    paragraph = caption_paragraph_extent(page, target)
    if paragraph:
        column_width = max(1.0, column[1] - column[0])
        crosses_column = paragraph.right > column[1] + 12.0 or paragraph.left < column[0] - 12.0
        if crosses_column and paragraph.width > column_width * 1.18:
            return None
    return column


TABLE_CAPTION_PATTERN = re.compile(r"^\s*Table\s+S?\d+[A-Za-z]?\s*(?:\.|:|\||$)", re.I)


def table_caption_lines(page: dict[str, Any]) -> list[Rect]:
    """The first lines of the page's table captions."""
    return [
        caption_line_extent(box.rect, page)
        for box in page["texts"]
        if TABLE_CAPTION_PATTERN.match(box.text)
    ]


def caption_x_window(
    page: dict[str, Any],
    target: Target,
    page_targets: list[Target],
    content_left: float,
    content_right: float,
) -> tuple[float, float]:
    caption = target.caption_box
    if not caption:
        return content_left, content_right
    content_width = max(1.0, content_right - content_left)
    center = (caption.left + caption.right) / 2
    paragraph = caption_paragraph_extent(page, target) or caption
    if paragraph.width >= content_width * 0.62:
        return content_left, content_right

    # Another figure's or a table's caption beside this one marks where a
    # different object sits on the page.
    neighbor_boxes = [
        item.caption_box for item in page_targets if item.caption_box and item is not target
    ] + table_caption_lines(page)
    centers = sorted(
        (box.left + box.right) / 2
        for box in neighbor_boxes
        if abs(((box.left + box.right) / 2) - center) > content_width * 0.12
    )
    left_neighbors = [value for value in centers if value < center]
    right_neighbors = [value for value in centers if value > center]
    left = content_left
    right = content_right
    if left_neighbors:
        left = (max(left_neighbors) + center) / 2
    elif center > content_left + content_width * 0.58:
        left = content_left + content_width * 0.50
    if right_neighbors:
        right = (min(right_neighbors) + center) / 2
    elif left_neighbors or center >= content_left + content_width * 0.42:
        pass
    else:
        return content_left, content_right

    if not right_neighbors and center < content_left + content_width * 0.42:
        right = content_left + content_width * 0.50

    pad = 10.0
    left = max(content_left, min(caption.left - pad, left - pad))
    right = min(content_right, max(caption.right + pad, right + pad))
    if right - left < max(page["width"] * 0.18, caption.width * 1.05):
        extra = max(20.0, caption.width * 0.15)
        left = max(content_left, caption.left - extra)
        right = min(content_right, caption.right + extra)
    # Halfway to the neighbour's caption can reach past the gutter into the
    # other column's text. When the page has two text columns, the other
    # object's column starts at the gutter, however narrow that leaves
    # the window.
    columns = detect_two_column_text_windows(page, content_left, content_right)
    if columns:
        (_, left_column_right), (right_column_left, _) = columns
        if right_neighbors and caption.right <= right_column_left:
            right = min(right, right_column_left)
        if left_neighbors and caption.left >= left_column_right:
            left = max(left, left_column_right)
    return left, right


def caption_y_window(
    page: dict[str, Any],
    target: Target,
    page_targets: list[Target],
    x_window: tuple[float, float],
) -> tuple[float, float]:
    caption = target.caption_box
    if not caption:
        return page["height"] * 0.05, page["height"] * 0.95
    left, right = x_window
    window_rect = Rect(left, 0, right - left, page["height"])
    top = 0.0
    for item in page_targets:
        other = item.caption_box
        if not other or item is target or other.bottom >= caption.top:
            continue
        same_window = (
            intersect_area(window_rect, other) / max(1.0, other.area) >= 0.25
            or left <= (other.left + other.right) / 2 <= right
        )
        if same_window:
            top = max(top, other.bottom + 12.0)
    if caption.top > page["height"] * 0.28:
        top = max(top, page["height"] * 0.055)
    if "header_bottom" in page:
        top = max(top, page["header_bottom"] + 4.0)
    # A numbered line with text on it is the manuscript's text.
    numbers = page.get("line_numbers", [])
    for box in page["texts"]:
        rect = box.rect
        if rect in numbers or rect.bottom > caption.top or rect.right < left or rect.left > right:
            continue
        center = (rect.top + rect.bottom) / 2
        if any(number.top <= center <= number.bottom for number in numbers):
            top = max(top, rect.bottom + 4.0)
    floor = body_text_floor(page, x_window, caption.top, top)
    if floor > top:
        top = floor + 4.0
    bottom = max(top + 12.0, caption.top - 4.0)
    return top, bottom


def side_caption_window(
    page: dict[str, Any],
    target: Target,
    page_targets: list[Target],
    content_left: float,
    content_right: float,
) -> tuple[tuple[float, float], tuple[float, float], Rect] | None:
    """Where a figure beside its caption can be: the x and y windows and the
    caption paragraph the figure sits level with.

    Some journals set a legend in a narrow column beside the figure instead
    of below it (Cell Press, many preprints). The figure then fills the rest
    of the page's width, level with the legend, and can run above or below
    it, up to the page's header, footer, body text or another caption.
    """
    paragraph = caption_paragraph_extent(page, target)
    if not paragraph:
        return None
    content_width = max(1.0, content_right - content_left)
    if paragraph.width > content_width * 0.45:
        return None
    gap = 6.0
    if paragraph.left >= content_left + content_width * 0.5:
        x_window = (content_left, paragraph.left - gap)
    elif paragraph.right <= content_left + content_width * 0.5:
        x_window = (paragraph.right + gap, content_right)
    else:
        return None
    left, right = x_window
    window = Rect(left, 0, right - left, page["height"])
    top = page.get("header_bottom", page["height"] * 0.05 - 4.0) + 4.0
    bottom = page.get("footer_top", page["height"] * 0.95 + 4.0) - 4.0
    others = [
        item.caption_box for item in page_targets if item.caption_box and item is not target
    ] + table_caption_lines(page)
    for other in others:
        if intersect_area(window, other) <= 0:
            continue
        if other.bottom <= paragraph.top:
            top = max(top, other.bottom + 12.0)
        else:
            bottom = min(bottom, other.top - 4.0)
    # Body text beside the legend is a text column, not a figure; above or
    # below the legend it bounds the figure.
    for box in page["texts"]:
        rect = box.rect
        if intersect_area(window, rect) / max(1.0, rect.area) < 0.65:
            continue
        if not is_paragraph_like_box(box, window) or rect.height > 32:
            continue
        if rect.bottom <= paragraph.top + 2.0:
            top = max(top, rect.bottom + 4.0)
        elif rect.top >= paragraph.bottom - 2.0:
            bottom = min(bottom, rect.top - 4.0)
        else:
            return None
    if bottom - top < page["height"] * 0.05:
        return None
    return x_window, (top, bottom), paragraph


def trim_leading_header_rows(
    row_counts: np.ndarray,
    start: int,
    end: int,
    window_width: int,
    sy: float,
) -> int:
    if end - start < max(24, int(18 * sy)):
        return start
    segment = row_counts[start:end]
    window = max(4, int(8 * sy))
    if len(segment) <= window:
        return start
    rolling = np.convolve(segment, np.ones(window, dtype=np.int32), mode="valid")
    dense_threshold = max(
        window * max(5, int(window_width * 0.006)),
        int(window_width * window * 0.010),
    )
    dense_indexes = np.where(rolling >= dense_threshold)[0]
    if dense_indexes.size == 0:
        return start
    trimmed = start + int(dense_indexes[0]) - int(10 * sy)
    return max(start, trimmed)


def looks_like_page_header_text(text: str) -> bool:
    normalized = re.sub(r"\s+", " ", text.strip()).lower()
    if not normalized:
        return True
    # Publisher mastheads may contain only a logo glyph and article type.
    # These occur in the header probe, not among the figure's panel labels.
    if normalized in ("ll", "report"):
        return True
    header_terms = (
        "article",
        "research article",
        "open access",
        "cellpress",
        "cell press",
        "neuron",
        "nature",
        "science",
        "downloaded from",
        "https://",
        "doi.org",
    )
    return any(term in normalized for term in header_terms)


def has_top_figure_evidence(
    rect: Rect,
    header_floor: float,
    page: dict[str, Any],
    target: Target,
) -> bool:
    top_band_height = header_floor - rect.top
    if top_band_height <= 0:
        return False
    top_band = Rect(rect.left, rect.top, rect.width, top_band_height)
    text_boxes = [
        box
        for box in page["texts"]
        if not is_caption_text_box(box, target)
        and not looks_like_page_header_text(box.text)
        and intersect_area(box.rect, top_band) / max(1.0, box.rect.area) >= 0.35
    ]
    if len(text_boxes) >= 5:
        return True
    text_area = sum(intersect_area(box.rect, top_band) for box in text_boxes)
    if text_area / max(1.0, top_band.area) >= 0.012:
        return True
    image_area = sum(
        intersect_area(image_box, top_band)
        for image_box in page["images"]
        if not is_page_furniture(image_box, page)
    )
    return image_area / max(1.0, top_band.area) >= 0.012


def is_paragraph_like_box(box: TextBox, rect: Rect) -> bool:
    """Whether a text box reads as a line of prose: long or wide, and made
    of words. A row of axis tick values ("0.75 1.00 1.25 ...") is as wide
    as a line of text but has no words, and belongs to its figure."""
    text = box.text.strip()
    if len(re.findall(r"[^\W\d_]{2,}", text)) < 3:
        return False
    return len(text) >= 38 or box.rect.width >= min(240.0, rect.width * 0.34)


def trim_leading_paragraph_text(rect: Rect, page: dict[str, Any], target: Target) -> Rect:
    paragraph_boxes = [
        box
        for box in page["texts"]
        if not is_caption_text_box(box, target)
        and is_paragraph_like_box(box, rect)
        and box.rect.top < rect.top + rect.height * 0.35
        and intersect_area(box.rect, rect) / max(1.0, box.rect.area) >= 0.65
    ]
    if len(paragraph_boxes) < 4:
        return rect
    top = max(box.rect.bottom for box in paragraph_boxes) + 6
    if rect.bottom - top < max(48.0, page["height"] * 0.12):
        return rect
    return Rect(rect.left, top, rect.width, rect.bottom - top)


def choose_caption_region_candidate(
    image: Image.Image,
    page: dict[str, Any],
    target: Target,
    page_targets: list[Target],
) -> Candidate | None:
    if not target.caption_box:
        return None
    sx = image.width / page["width"]
    sy = image.height / page["height"]
    arr = np.asarray(image)
    visual = np.any(arr < 250, axis=2)
    visual = visual.copy()
    mask_margin_furniture_text(visual, page, sx)
    content_left, content_right = rendered_content_x_bounds(visual, page, sx)

    def build_candidate(
        x_window: tuple[float, float],
        reason: str | None = None,
        y_window: tuple[float, float] | None = None,
        level_with: Rect | None = None,
    ) -> Candidate | None:
        """The ink in a window next to the caption. Above the caption, the
        figure is the ink cluster nearest it; beside the caption
        (`level_with` its paragraph), the cluster level with it, grown up
        and down."""
        x_left, x_right = x_window
        y_top, y_bottom = y_window or caption_y_window(
            page,
            target,
            page_targets,
            (x_left, x_right),
        )
        x0 = max(0, int(math.floor(x_left * sx)))
        x1 = min(image.width, int(math.ceil(x_right * sx)))
        y0 = max(0, int(math.floor(y_top * sy)))
        y1 = min(image.height, int(math.ceil(y_bottom * sy)))
        if x1 - x0 < 24 or y1 - y0 < 24:
            return None

        window = visual[y0:y1, x0:x1]
        row_counts = window.sum(axis=1)
        row_threshold = max(5, int(window.shape[1] * 0.003))
        intervals = boolean_intervals(row_counts >= row_threshold)
        intervals = merge_intervals(intervals, max(2, int(6 * sy)))
        intervals = [
            (start, end)
            for start, end in intervals
            if end - start >= max(4, int(3 * sy))
            and int(row_counts[start:end].sum()) >= (end - start) * row_threshold
        ]
        if not intervals:
            return None

        max_cluster_gap = max(8, int(36 * sy))
        if level_with is None:
            seeds = [intervals[-1]]
        else:
            level_top = level_with.top * sy - y0
            level_bottom = level_with.bottom * sy - y0
            seeds = [
                (s, e) for s, e in intervals if e >= level_top and s <= level_bottom
            ]
            if not seeds:
                return None
        start, end = seeds[0][0], seeds[-1][1]
        for prev_start, prev_end in reversed([iv for iv in intervals if iv[1] <= start]):
            if start - prev_end > max_cluster_gap:
                break
            start = prev_start
        for next_start, next_end in [iv for iv in intervals if iv[0] >= end]:
            if next_start - end > max_cluster_gap:
                break
            end = next_end
        start = trim_leading_header_rows(row_counts, start, end, window.shape[1], sy)
        pad_y = max(2, int(3 * sy))
        start = max(0, start - pad_y)
        end = min(window.shape[0], end + pad_y)
        if end - start < max(10, int(8 * sy)):
            return None

        band = window[start:end, :]
        col_counts = band.sum(axis=0)
        col_threshold = max(4, int(band.shape[0] * 0.004))
        col_intervals = boolean_intervals(col_counts >= col_threshold)
        col_intervals = merge_intervals(col_intervals, max(2, int(8 * sx)))
        col_intervals = [
            (start_col, end_col)
            for start_col, end_col in col_intervals
            if end_col - start_col >= max(6, int(6 * sx))
        ]
        if not col_intervals:
            return None
        col_start = min(start_col for start_col, _ in col_intervals)
        col_end = max(end_col for _, end_col in col_intervals)
        pad_x = max(2, int(4 * sx))
        bbox = (
            max(0, x0 + col_start - pad_x),
            max(0, y0 + start),
            min(image.width, x0 + col_end + pad_x),
            min(image.height, y0 + end),
        )
        rect = rect_from_pixels(bbox, sx, sy)
        warnings: list[str] = []
        header_floor = page["height"] * 0.11
        header_probe = Rect(rect.left, 0, rect.width, header_floor + 8)
        has_header_text = any(
            box.rect.top < page["height"] * 0.12
            and not is_caption_text_box(box, target)
            and intersect_area(box.rect, header_probe) > 0
            for box in page["texts"]
        )
        if (
            has_header_text
            and rect.top <= page["height"] * 0.055 + 1
            and rect.top < header_floor
            and target.caption_box.top > page["height"] * 0.30
            and rect.bottom - header_floor >= page["height"] * 0.08
            and not has_top_figure_evidence(rect, header_floor, page, target)
        ):
            rect = Rect(rect.left, header_floor, rect.width, rect.bottom - header_floor)
            warnings.append("trimmed page header band")
        trimmed_rect = trim_leading_paragraph_text(rect, page, target)
        if trimmed_rect != rect:
            rect = trimmed_rect
            warnings.append("trimmed leading paragraph text")
        if "trimmed page header band" in warnings or "trimmed leading paragraph text" in warnings:
            # Recompute both axes after removing page furniture: a masthead
            # at the page edge must not determine the figure's left margin.
            tx0 = max(0, int(rect.left * sx))
            ty0 = max(0, int(rect.top * sy))
            tx1 = min(image.width, int(math.ceil(rect.right * sx)))
            ty1 = min(image.height, int(math.ceil(rect.bottom * sy)))
            ys, xs = np.nonzero(visual[ty0:ty1, tx0:tx1])
            if xs.size:
                rect = rect_from_pixels((
                    max(tx0, tx0 + int(xs.min()) - pad_x),
                    max(ty0, ty0 + int(ys.min()) - pad_y),
                    min(tx1, tx0 + int(xs.max()) + 1 + pad_x),
                    min(ty1, ty0 + int(ys.max()) + 1 + pad_y),
                ), sx, sy)
        page_area = max(1.0, page["width"] * page["height"])
        if rect.width < page["width"] * 0.12 or rect.height < page["height"] * 0.035:
            return None
        if rect.area / page_area > 0.72:
            return None

        reasons = ["rendered pixels bounded by caption"]
        if reason:
            reasons.append(reason)
        confidence = 0.76
        gap_ratio = vertical_gap(rect, target.caption_box) / max(1.0, page["height"])
        if gap_ratio <= 0.035:
            confidence += 0.11
            reasons.append("touches caption band")
        elif gap_ratio <= 0.12:
            confidence += 0.07
            reasons.append("near caption")
        if horizontal_overlap_ratio(rect, target.caption_box) >= 0.60:
            confidence += 0.06
            reasons.append("caption-aligned region")
        area_ratio = rect.area / page_area
        confidence += min(0.04, area_ratio * 0.20)
        overlap = text_overlap_ratio(rect, page, target)
        if overlap > 0.12:
            confidence -= min(0.35, overlap * 1.4)
            warnings.append("substantial non-caption text overlap")
        paragraph_overlap = paragraph_text_overlap_ratio(rect, page, target)
        if paragraph_overlap > 0.04:
            confidence -= min(0.60, paragraph_overlap * 4.4)
            warnings.append("paragraph-like text overlap")
        if paragraph_overlap > 0.12:
            confidence = min(confidence, 0.36)
        if rect.top <= page["height"] * 0.055 + 1 and target.caption_box.top > page["height"] * 0.35:
            confidence -= 0.04
            warnings.append("touches page header band")
        confidence = max(0.0, min(1.0, confidence))
        return Candidate(
            "caption-bounded-region",
            rect,
            confidence,
            tuple(reasons),
            tuple(warnings),
        )

    default_window = caption_x_window(
        page,
        target,
        page_targets,
        content_left,
        content_right,
    )
    column_window = caption_column_window(page, target, content_left, content_right)
    column_candidate = None
    if column_window and (
        abs(column_window[0] - default_window[0]) > 4
        or abs(column_window[1] - default_window[1]) > 4
    ):
        column_candidate = build_candidate(column_window, "detected text column")
    candidate = prefer_window_candidate(
        build_candidate(default_window), column_candidate, len(page_targets)
    )
    if candidate and candidate.confidence >= MIN_ACCEPTED_CONFIDENCE:
        return candidate
    # Nothing confident above the caption: the figure may be beside it.
    side = side_caption_window(page, target, page_targets, content_left, content_right)
    if side:
        x_window, y_window, paragraph = side
        side_candidate = build_candidate(x_window, "beside caption", y_window, paragraph)
        if side_candidate and not any(
            other is not target
            and other.caption_box
            and vertical_gap(side_candidate.rect, other.caption_box) <= page["height"] * 0.12
            and horizontal_overlap_ratio(side_candidate.rect, other.caption_box) >= 0.10
            for other in page_targets
        ) and (not candidate or side_candidate.confidence > candidate.confidence):
            return side_candidate
    return candidate


def prefer_window_candidate(
    default_candidate: Candidate | None,
    column_candidate: Candidate | None,
    page_target_count: int,
) -> Candidate | None:
    """Between the regions above the caption in its own window and in its
    text column's window, the one that better holds the figure."""
    if not default_candidate:
        return column_candidate
    if not column_candidate:
        return default_candidate
    if (
        default_candidate.confidence < MIN_ACCEPTED_CONFIDENCE
        and column_candidate.confidence >= default_candidate.confidence + 0.05
    ):
        return column_candidate
    if (
        page_target_count > 1
        and column_candidate.confidence >= default_candidate.confidence - 0.08
        and (
            column_candidate.rect.area >= default_candidate.rect.area * 1.12
            or column_candidate.rect.area <= default_candidate.rect.area * 0.92
            or column_candidate.confidence >= default_candidate.confidence
        )
    ):
        return column_candidate
    if column_candidate.confidence > default_candidate.confidence + 0.03:
        return column_candidate
    if (
        column_candidate.confidence >= default_candidate.confidence - 0.02
        and column_candidate.rect.area >= default_candidate.rect.area * 1.25
    ):
        return column_candidate
    return default_candidate


def choose_ink_candidate(
    image: Image.Image,
    page: dict[str, Any],
    target: Target,
) -> Candidate | None:
    sx = image.width / page["width"]
    sy = image.height / page["height"]
    arr = np.asarray(image)
    ink = np.any(arr < 245, axis=2)
    header_floor = page["height"] * 0.11
    has_publisher_header = any(
        box.rect.top < header_floor and looks_like_page_header_text(box.text)
        for box in page["texts"]
    )
    if has_publisher_header and not has_top_figure_evidence(
        Rect(0, 0, page["width"], header_floor), header_floor, page, target,
    ):
        ink[:int(header_floor * sy), :] = False
    # The running header and footer bound the figure.
    body_top = page.get("header_bottom", 0.0)
    body_bottom = page.get("footer_top", page["height"])
    ink[: max(0, math.ceil(body_top * sy)), :] = False
    ink[min(ink.shape[0], math.floor(body_bottom * sy)) :, :] = False
    for box in page["texts"]:
        left, top, right, bottom = scale_rect(box.rect, sx, sy)
        pad = 3
        ink[
            max(0, top - pad) : min(ink.shape[0], bottom + pad),
            max(0, left - pad) : min(ink.shape[1], right + pad),
        ] = False
    # Labels drawn as vector outlines rather than PDF text are one small
    # component per glyph, each too small to keep. Joining ink across gaps
    # narrower than a word space makes a word one component; its box is still
    # measured on the ink itself, so a thin rule stays thin.
    joined, count = ndimage.label(
        ndimage.binary_dilation(ink, iterations=max(1, round(1.5 * sx))),
    )
    labeled = np.where(ink, joined, 0)
    slices = ndimage.find_objects(labeled)
    boxes: list[Rect] = []
    # Words of a vector-drawn label: too small to place a figure, but part
    # of one when they sit beside it.
    small_marks: list[Rect] = []
    frames: list[Rect] = []
    for index in range(count):
        slc = slices[index] if index < len(slices) else None
        if slc is None:
            continue
        ys, xs = slc
        # A decoration that bleeds off the page edge, such as a journal's
        # logo tab, is page furniture; figures sit inside the margins.
        if xs.start <= 1 or ys.start <= 1 or xs.stop >= ink.shape[1] - 1 or ys.stop >= ink.shape[0] - 1:
            continue
        width = xs.stop - xs.start
        height = ys.stop - ys.start
        area = int((labeled[slc] == index + 1).sum())
        if width < 8 or height < 8 or area < 45:
            continue
        rect = rect_from_pixels((xs.start, ys.start, xs.stop, ys.stop), sx, sy)
        if is_page_furniture(rect, page):
            if rect.height <= 32 and rect.width <= page["width"] * 0.30:
                small_marks.append(rect)
            continue
        if not candidate_is_near_caption(rect, page, target):
            continue
        if target.caption_box:
            caption = target.caption_box
            same_column = horizontal_overlap_ratio(rect, caption) >= 0.08
            above = rect.bottom <= caption.top and caption.top - rect.bottom <= page["height"] * 0.62
            below = rect.top >= caption.bottom and rect.top - caption.bottom <= page["height"] * 0.40
            if not same_column or not (above or below):
                continue
            # A frame drawn right against the caption is the figure's edge:
            # an algorithm or a listing set as text in a box.
            if (
                vertical_gap(rect, caption) <= page["height"] * 0.04
                and horizontal_overlap_ratio(rect, caption) >= 0.80
                and is_drawn_frame(labeled[slc] == index + 1)
            ):
                frames.append(rect)
        boxes.append(rect)
    if not boxes:
        return None
    union = rect_union(boxes)
    # Component detection removes PDF text to isolate graphics. Restore nearby
    # panel labels and axis text to the crop bounds, especially when the caption
    # is on another page and cannot provide a containing region.
    # The caption bounds the figure on its side.
    if target.caption_box:
        if union.bottom <= target.caption_box.top + 2.0:
            body_bottom = min(body_bottom, target.caption_box.top)
        elif union.top >= target.caption_box.bottom - 2.0:
            body_top = max(body_top, target.caption_box.bottom)
    padding = page["width"] * 0.06
    vicinity = Rect(union.left - padding, union.top - padding,
                    union.width + 2 * padding, union.height + 2 * padding)
    marks = [
        rect for rect in small_marks
        if body_top < rect.top and rect.bottom < body_bottom
        and vicinity.left <= rect.left <= vicinity.right
        and vicinity.top <= rect.top <= vicinity.bottom
    ]
    labels = [
        box.rect for box in page["texts"]
        if not looks_like_page_header_text(box.text)
        and not is_caption_text_box(box, target)
        and not LEGEND_ELSEWHERE_PATTERN.search(box.text)
        and body_top < box.rect.top
        and box.rect.bottom < body_bottom
        and box.rect.width <= page["width"] * 0.30
        and box.rect.height <= 32
        and len(box.text) <= 80
        and vicinity.left <= box.rect.left <= vicinity.right
        and vicinity.top <= box.rect.top <= vicinity.bottom
    ]
    union = rect_union([union, *marks, *labels])
    return score_candidate(
        "rendered-ink",
        union,
        len(boxes),
        ["compound rendered ink component group"],
        page,
        target,
        framed=any(
            frame.left <= union.left + 1.0
            and frame.top <= union.top + 1.0
            and frame.right >= union.right - 1.0
            and frame.bottom >= union.bottom - 1.0
            for frame in frames
        ),
    )


def is_drawn_frame(component: np.ndarray) -> bool:
    """Whether a component's ink is a rectangle's outline: its four edges
    drawn, its inside empty once text is masked."""
    height, width = component.shape
    if height < 40 or width < 40:
        return False
    edge = 3
    edges = (
        component[:edge, :].any(axis=0).mean(),
        component[-edge:, :].any(axis=0).mean(),
        component[:, :edge].any(axis=1).mean(),
        component[:, -edge:].any(axis=1).mean(),
    )
    inside = component[edge * 2 : -edge * 2, edge * 2 : -edge * 2]
    return min(edges) >= 0.85 and inside.mean() <= 0.05


def target_for_candidate_page(target: Target, page_number: int) -> Target:
    same_page = page_number == target.page_number
    return Target(
        label=target.label,
        page_number=page_number,
        caption_box=target.caption_box if same_page else None,
        caption_text=target.caption_text,
        source=target.source,
    )


def candidate_page_numbers(target: Target, pages: dict[int, dict[str, Any]]) -> list[int]:
    numbers: list[int] = []
    for page_number in (
        target.page_number,
        target.page_number - 1,
        target.page_number + 1,
    ):
        if page_number in pages and page_number not in numbers:
            numbers.append(page_number)
    return numbers


def caption_near_page_boundary(target: Target, pages: dict[int, dict[str, Any]]) -> bool:
    if not target.caption_box:
        return False
    page = pages.get(target.page_number)
    if not page:
        return False
    height = max(1.0, page["height"])
    return (
        target.caption_box.top <= height * 0.16
        or target.caption_box.bottom >= height * 0.84
    )


def caption_boundary_direction(
    target: Target,
    pages: dict[int, dict[str, Any]],
) -> str | None:
    if not target.caption_box:
        return None
    page = pages.get(target.page_number)
    if not page:
        return None
    height = max(1.0, page["height"])
    if target.caption_box.bottom >= height * 0.84:
        return "next"
    if target.caption_box.top <= height * 0.16:
        return "previous"
    return None


def caption_requests_next_page(target: Target) -> bool:
    return bool(re.search(r"\bsee\s+next\s+page\b", target.caption_text, re.I))


def page_has_other_caption_target(
    *,
    page_number: int,
    target: Target,
    all_targets: list[Target],
) -> bool:
    return any(
        other.page_number == page_number
        and other.label != target.label
        and other.caption_box is not None
        for other in all_targets
    )


def candidate_is_near_other_caption(
    *,
    candidate: Candidate,
    page: dict[str, Any],
    page_number: int,
    target: Target,
    all_targets: list[Target],
) -> bool:
    for other in all_targets:
        if (
            other.page_number != page_number
            or other.label == target.label
            or not other.caption_box
        ):
            continue
        gap_ratio = vertical_gap(candidate.rect, other.caption_box) / max(
            1.0,
            page["height"],
        )
        horizontal = horizontal_overlap_ratio(candidate.rect, other.caption_box)
        caption_below_candidate = other.caption_box.top >= candidate.rect.bottom - 4
        if gap_ratio <= 0.12 and (horizontal >= 0.10 or caption_below_candidate):
            return True
    return False


def adjust_cross_page_candidate(
    candidate: Candidate,
    *,
    target: Target,
    candidate_page_number: int,
    caption_page_candidate: Candidate | None,
    pages: dict[int, dict[str, Any]],
    all_targets: list[Target],
) -> Candidate:
    if candidate_page_number == target.page_number:
        return candidate_with_adjusted_score(
            candidate,
            delta=0.0,
            reason="candidate on caption page",
        )

    previous_page = candidate_page_number < target.page_number
    weak_caption_page = (
        caption_page_candidate is None
        or caption_page_candidate.confidence < MIN_ACCEPTED_CONFIDENCE
    )
    delta = -0.04
    reasons = ["previous page visual candidate" if previous_page else "next page visual candidate"]
    if weak_caption_page:
        delta += 0.16
        reasons.append("caption page has no strong visual candidate")
    if caption_near_page_boundary(target, pages):
        delta += 0.06
        reasons.append("caption near page boundary")
    boundary_direction = caption_boundary_direction(target, pages)
    if boundary_direction == "next":
        if previous_page:
            delta -= 0.10
            reasons.append("caption is at bottom of page")
        else:
            delta += 0.10
            reasons.append("caption bottom suggests next page visual")
    elif boundary_direction == "previous":
        if previous_page:
            delta += 0.10
            reasons.append("caption top suggests previous page visual")
        else:
            delta -= 0.10
            reasons.append("caption is at top of page")
    if page_has_other_caption_target(
        page_number=candidate_page_number,
        target=target,
        all_targets=all_targets,
    ):
        delta -= 0.16
        reasons.append("adjacent page has a different figure caption")
        page = pages.get(candidate_page_number)
        if page and candidate_is_near_other_caption(
            candidate=candidate,
            page=page,
            page_number=candidate_page_number,
            target=target,
            all_targets=all_targets,
        ):
            delta -= 0.50
            reasons.append("candidate is aligned to that different caption")
    if caption_requests_next_page(target) and not previous_page:
        delta += 0.16
        reasons.append("caption says see next page")
    return candidate_with_adjusted_score(
        candidate,
        delta=delta,
        reason="; ".join(reasons),
        warning=f"caption detected on page {target.page_number}",
    )


def resolve_candidate_on_page(
    *,
    case: PdfCase,
    pages: dict[int, dict[str, Any]],
    render_cache: dict[int, Image.Image],
    target: Target,
    all_targets: list[Target],
    page_number: int,
    dpi: int,
    poppler_bin: Path,
) -> tuple[Candidate | None, Image.Image | None]:
    page = pages.get(page_number)
    if not page:
        return None, None
    page_target = target_for_candidate_page(target, page_number)
    page_targets = [
        item
        for item in all_targets
        if item.page_number == page_number and item.caption_box
    ]
    image: Image.Image | None = None
    candidate = choose_image_candidate(page, page_target)
    region_candidate: Candidate | None = None
    if page_target.caption_box:
        image = render_cache.get(page_number)
        if image is None:
            image = render_page(case.pdf_path, page_number, dpi, poppler_bin)
            render_cache[page_number] = image
        region_candidate = choose_caption_region_candidate(
            image,
            page,
            page_target,
            page_targets,
        )
        if region_candidate and should_caption_region_override(
            candidate,
            region_candidate,
            page,
        ):
            candidate = region_candidate
    page_area = max(1.0, page["width"] * page["height"])
    # Without a caption on the page there is no region to bound the figure,
    # and PDF image objects cover only its raster panels, not the plots and
    # labels drawn as vectors around them.
    image_objects_without_caption = (
        candidate is not None
        and candidate.source == "pdf-image-object"
        and not page_target.caption_box
    )
    should_try_ink = (
        not candidate
        or candidate.confidence < 0.72
        or image_objects_without_caption
        or (
            candidate.source == "pdf-image-object"
            and candidate.rect.area / page_area < 0.12
        )
    )
    if should_try_ink:
        image = render_cache.get(page_number)
        if image is None:
            image = render_page(case.pdf_path, page_number, dpi, poppler_bin)
            render_cache[page_number] = image
        ink_candidate = choose_ink_candidate(image, page, page_target)
        # The ink group leaves out text it cannot see as graphics. When the
        # caption-bounded region already holds the group, the group is part
        # of the same figure, and the region is the whole of it.
        if (
            ink_candidate
            and candidate
            and candidate.source == "caption-bounded-region"
            and candidate.confidence >= MIN_ACCEPTED_CONFIDENCE
            and intersect_area(candidate.rect, ink_candidate.rect)
            >= ink_candidate.rect.area * 0.95
        ):
            ink_candidate = None
        # The rendered ink holds every drawn part; when it holds all of the
        # image objects too and no body text, it is the same figure, whole.
        if (
            ink_candidate
            and image_objects_without_caption
            and not ink_candidate.warnings
            and intersect_area(candidate.rect, ink_candidate.rect)
            >= candidate.rect.area * 0.95
        ):
            return Candidate(
                ink_candidate.source,
                ink_candidate.rect,
                max(candidate.confidence, ink_candidate.confidence),
                (*ink_candidate.reasons, "holds the pdf image objects"),
                ink_candidate.warnings,
            ), image
        if (
            ink_candidate
            and (
                not candidate
                or ink_candidate.confidence >= candidate.confidence - 0.04
                or (
                    candidate.source != "caption-bounded-region"
                    and ink_candidate.confidence >= 0.45
                    and ink_candidate.rect.area >= candidate.rect.area * 1.8
                )
            )
        ):
            candidate = ink_candidate
    return candidate, image


def figure_panel_rows(
    page: dict[str, Any], target: Target, rect: Rect, targets: list[Target]
) -> tuple[Rect, list[list[TextBox]], str]:
    """Keep detached headings only when the caption and printed panel labels agree."""
    original = (rect, [], target.caption_text)
    caption = caption_paragraph_extent(page, target)
    if not caption or intersect_area(rect, caption):
        return original
    caption_text = " ".join(
        box.text for box in sorted(page["texts"], key=lambda box: (box.rect.top, box.rect.left))
        if intersect_area(box.rect, caption) > box.rect.area * 0.8
    )
    labels = list(dict.fromkeys(re.findall(r"\(([a-zA-Z])\)", caption_text)))
    if len(labels) < 2:
        return original

    # The nearest ink cluster may only contain the last row. Search back to
    # the same prose and caption boundaries as the original cropper.
    top = rect.top
    if rect.bottom <= caption.top:
        top, _ = caption_y_window(
            page, target, [t for t in targets if t.page_number == target.page_number],
            (rect.left, rect.right),
        )
    boxes: list[TextBox] = []
    for box in page["texts"]:
        b = box.rect
        if not (rect.left - rect.width * 0.15 <= b.left < rect.right and
                top <= b.top < rect.bottom):
            continue
        match = re.fullmatch(r"(?:\(([a-zA-Z])\)|([a-zA-Z])\.?)", box.text)
        if match and not intersect_area(b, caption):
            boxes.append(TextBox(b, match[1] or match[2]))
    if len(boxes) != len(labels):
        return original
    height = max(box.rect.height for box in boxes)
    if not height or any(box.rect.height < height * 0.75 for box in boxes):
        return original

    rows: list[list[TextBox]] = []
    for box in sorted(boxes, key=lambda box: box.rect.top):
        if not rows or box.rect.top - rows[-1][0].rect.top > height * 0.5:
            rows.append([])
        rows[-1].append(box)
    for row in rows:
        row.sort(key=lambda box: box.rect.left)
    if [box.text for row in rows for box in row] != labels:
        return original
    if any(abs(row[0].rect.left - rect.left) > 2 * height for row in rows):
        return original
    expanded = rect_union([rect, *(box.rect for box in boxes)])
    if intersect_area(expanded, caption):
        return original
    for box in page["texts"]:
        if (intersect_area(box.rect, expanded) and not intersect_area(box.rect, rect)
                and is_paragraph_like_box(box, expanded)):
            return original
    return expanded, rows, caption_text


def figure_panel_regions(
    crop: Image.Image, bbox: tuple[int, int, int, int],
    rows: list[list[TextBox]], sx: float, sy: float,
) -> list[dict[str, Any]]:
    """Separate panels only along clear gutters next to their printed labels.

    Coordinates are fractions of the final, padded image. Connected plots,
    missing labels and ambiguous layouts keep the complete figure.
    """
    if not rows:
        return []
    ink = np.any(np.asarray(crop) < 240, axis=2)
    def gutter(blank: np.ndarray, edge: float, size: float) -> int | None:
        gaps = [
            (start + min(end, round(edge))) // 2
            for start, end in boolean_intervals(blank)
            if edge - size * 0.5 <= end <= edge + size * 0.5
            and min(end, edge) - start >= max(3, size * 0.18)
        ]
        return gaps[0] if len(gaps) == 1 else None

    tops = [0]
    for row in rows[1:]:
        head = row[0].rect
        cut = gutter(~ink.any(axis=1), head.top * sy - bbox[1], head.height * sy)
        if cut is None or cut <= tops[-1]:
            return []
        tops.append(cut)
    tops.append(crop.height)
    regions: list[dict[str, Any]] = []
    for row, top, bottom in zip(rows, tops, tops[1:]):
        blank = ~ink[top:bottom].any(axis=0)
        lefts = [0]
        for box in row[1:]:
            head = box.rect
            cut = gutter(blank, head.left * sx - bbox[0], head.height * sx)
            if cut is None or cut <= lefts[-1]:
                return []
            lefts.append(cut)
        lefts.append(crop.width)
        for box, left, right in zip(row, lefts, lefts[1:]):
            x, y, x2, y2 = scale_rect(box.rect, sx, sy)
            if not (left <= x - bbox[0] < x2 - bbox[0] <= right and
                    top <= y - bbox[1] < y2 - bbox[1] < bottom):
                return []
            body = ink[y2 - bbox[1]:bottom, left:right]
            if (body.any(axis=1).sum() < y2 - y or
                    body.any(axis=0).sum() < 2 * (x2 - x)):
                return []
            regions.append({
                "label": box.text, "left": left / crop.width, "top": top / crop.height,
                "width": (right - left) / crop.width, "height": (bottom - top) / crop.height,
            })
    return regions


def crop_image(
    image: Image.Image,
    rect: Rect,
    page: dict[str, Any],
    margin_px: int,
) -> tuple[Image.Image, tuple[int, int, int, int]]:
    """The figure's rect plus a white margin. The margin is only white
    space: on each side it stops short of page text outside the figure,
    such as a caption set close below it."""
    sx = image.width / page["width"]
    sy = image.height / page["height"]
    left, top, right, bottom = scale_rect(rect, sx, sy)
    room = {"left": left, "top": top, "right": image.width - right, "bottom": image.height - bottom}
    for box in page.get("texts", []):
        text = box.rect
        if intersect_area(text, rect) > 0:
            continue
        beside_rows = text.top < rect.bottom and text.bottom > rect.top
        beside_columns = text.left < rect.right and text.right > rect.left
        if beside_columns and text.top >= rect.bottom:
            room["bottom"] = min(room["bottom"], math.floor(text.top * sy) - bottom - 1)
        elif beside_columns and text.bottom <= rect.top:
            room["top"] = min(room["top"], top - math.ceil(text.bottom * sy) - 1)
        elif beside_rows and text.left >= rect.right:
            room["right"] = min(room["right"], math.floor(text.left * sx) - right - 1)
        elif beside_rows and text.right <= rect.left:
            room["left"] = min(room["left"], left - math.ceil(text.right * sx) - 1)
    pad = {side: max(0, min(margin_px, space)) for side, space in room.items()}
    bbox = (
        max(0, left - pad["left"]),
        max(0, top - pad["top"]),
        min(image.width, right + pad["right"]),
        min(image.height, bottom + pad["bottom"]),
    )
    return image.crop(bbox), bbox


def figure_crop_margin_pixels(dpi: int) -> int:
    return max(4, int(round(dpi * 0.06)))


def draw_overlay(
    image: Image.Image,
    bbox: tuple[int, int, int, int],
    label: str,
) -> Image.Image:
    overlay = image.copy()
    draw = ImageDraw.Draw(overlay)
    draw.rectangle(bbox, outline=(220, 0, 0), width=max(4, image.width // 300))
    draw.text((bbox[0] + 6, max(0, bbox[1] - 18)), label, fill=(220, 0, 0))
    overlay.thumbnail((900, 1200))
    return overlay


def safe_stem(value: str) -> str:
    value = re.sub(r"[^A-Za-z0-9]+", "_", value).strip("_").lower()
    return value[:90] or "figure"


def decode_figure_selection(raw: str) -> dict[str, Any]:
    selection = json.loads(raw)
    if (not isinstance(selection, dict)
            or not isinstance(selection.get("labels"), list)
            or not all(isinstance(label, str) and label.strip() for label in selection["labels"])
            or selection.get("kind") not in ("figures", "tables", "both")
            or not isinstance(selection.get("includeSupplementary"), bool)):
        raise ValueError("A structured figure selection is required")
    return selection


def direct_entry_matches_request(
    figure: dict[str, Any],
    *,
    selection: dict[str, Any],
    pages: set[int],
) -> bool:
    requested_labels = {normalize_label(label) for label in selection["labels"]}
    all_requested = not requested_labels and selection["kind"] != "tables"
    label = normalize_label(str(figure.get("label") or ""))
    page_number = int(figure.get("pageNumber") or 0)
    caption_page_number = int(figure.get("captionPageNumber") or page_number or 0)
    if pages and page_number not in pages and caption_page_number not in pages:
        return False
    if all_requested:
        return label_namespace(label) == "main" or selection["includeSupplementary"]
    return label in requested_labels


def filter_direct_figures(
    figures: list[dict[str, Any]],
    selection: dict[str, Any],
    pages: set[int],
) -> list[dict[str, Any]]:
    filtered: list[dict[str, Any]] = []
    for figure in figures:
        crop_path = figure.get("cropPath")
        if not crop_path:
            continue
        if direct_entry_matches_request(figure, selection=selection, pages=pages):
            filtered.append(figure)
    return filtered


def direct_expected_figures(
    result: dict[str, Any],
    *,
    selection: dict[str, Any],
    pages: set[int],
) -> list[dict[str, Any]]:
    expected: list[dict[str, Any]] = []
    seen: set[str] = set()
    for figure in result.get("figures", []):
        if not isinstance(figure, dict):
            continue
        if not direct_entry_matches_request(figure, selection=selection, pages=pages):
            continue
        label = normalize_label(str(figure.get("label") or ""))
        page_number = int(figure.get("pageNumber") or 0)
        caption_page_number = int(figure.get("captionPageNumber") or page_number or 0)
        key = f"{label}|{caption_page_number}"
        if not label or key in seen:
            continue
        seen.add(key)
        expected.append(
            {
                "label": label,
                "baseLabel": label,
                "pageNumber": page_number or caption_page_number,
                "captionPageNumber": caption_page_number or page_number,
                "status": "ok" if figure.get("cropPath") else figure.get("status", "missing"),
                "cropPath": str(figure.get("cropPath") or ""),
                "source": str(figure.get("source") or ""),
                "confidence": float(figure.get("confidence") or 0),
            }
        )
    return expected


def stable_figure_id(label: str, page_number: int, index: int) -> str:
    stem = safe_stem(normalize_label(label)).replace("_", "-")
    page = f"p{max(1, int(page_number or 1))}"
    if index <= 1:
        return f"{stem}-{page}"
    return f"{stem}-{page}-{index}"


def direct_output_figures(
    result: dict[str, Any],
    *,
    selection: dict[str, Any],
    pages: set[int],
    crop_dir: Path,
) -> list[dict[str, Any]]:
    crop_dir.mkdir(parents=True, exist_ok=True)
    selected = filter_direct_figures(result.get("figures", []), selection, pages)
    id_counts: dict[str, int] = {}
    outputs: list[dict[str, Any]] = []
    for figure in selected:
        label = normalize_label(str(figure.get("label") or "Figure"))
        page_number = int(figure.get("pageNumber") or 1)
        base_id = stable_figure_id(label, page_number, 1)
        id_counts[base_id] = id_counts.get(base_id, 0) + 1
        figure_id = stable_figure_id(label, page_number, id_counts[base_id])
        source_crop = Path(str(figure.get("cropPath")))
        final_crop = crop_dir / f"{figure_id}.png"
        if source_crop.resolve() != final_crop.resolve():
            shutil.copyfile(source_crop, final_crop)
        warnings = list(figure.get("warnings") or [])
        reasons = list(figure.get("reasons") or [])
        if reasons:
            warnings.append("reasons: " + "; ".join(str(reason) for reason in reasons[:4]))
        outputs.append(
            {
                "id": figure_id,
                "label": label,
                "baseLabel": label,
                "pageNumber": page_number,
                "captionPageNumber": int(
                    figure.get("captionPageNumber") or page_number
                ),
                "cropPath": str(final_crop),
                "captionText": str(figure.get("captionText") or ""),
                "rect": figure.get("rect") or {},
                **(
                    {
                        "cropRect": figure["cropRect"],
                        "pageSize": figure.get("pageSize") or {},
                        "renderDpi": figure.get("renderDpi"),
                        **({"panels": figure["panels"]} if figure.get("panels") else {}),
                    }
                    if figure.get("cropRect")
                    else {}
                ),
                "confidence": float(figure.get("confidence") or 0),
                "source": str(figure.get("source") or "raw-pdf-evaluator"),
                "warnings": warnings,
                "mineruImagePaths": [],
            }
        )
    return outputs


def parse_page_set(raw: str | None) -> set[int]:
    pages: set[int] = set()
    if not raw:
        return pages
    for part in re.split(r"[,;\s]+", raw):
        if not part:
            continue
        if "-" in part:
            left, right = part.split("-", 1)
            try:
                start = int(left)
                end = int(right)
            except ValueError:
                continue
            if start <= end and end - start <= 200:
                pages.update(range(start, end + 1))
            continue
        try:
            pages.add(int(part))
        except ValueError:
            continue
    return {page for page in pages if page > 0}


def run_direct_mode(args: argparse.Namespace) -> int:
    selection = decode_figure_selection(args.selection)
    pdf_path = Path(args.pdf).expanduser()
    if not pdf_path.exists():
        raise FileNotFoundError(f"PDF not found: {pdf_path}")
    work_dir = Path(args.out).expanduser()
    mineru_dir = Path(args.mineru_dir).expanduser() if args.mineru_dir else None
    if mineru_dir is not None and not mineru_dir.exists():
        raise FileNotFoundError(f"MinerU cache directory not found: {mineru_dir}")
    if args.clean_out and work_dir.exists():
        shutil.rmtree(work_dir)
    work_dir.mkdir(parents=True, exist_ok=True)
    source_data: dict[str, Any] = {}
    source_path = mineru_dir / "_llm_source.json" if mineru_dir else None
    if source_path and source_path.exists():
        try:
            source_data = json.loads(source_path.read_text())
        except Exception:
            source_data = {}
    case_mineru_dir = mineru_dir or (work_dir / "_pdf_only_no_mineru")
    case = PdfCase(
        attachment_id=int(args.attachment_id or source_data.get("attachmentId") or 0),
        attachment_key=str(args.attachment_key or source_data.get("attachmentKey") or "source"),
        parent_item_key=str(source_data.get("parentItemKey") or ""),
        source_filename=str(args.source_filename or source_data.get("sourceFilename") or pdf_path.name),
        pdf_path=pdf_path,
        mineru_dir=case_mineru_dir,
    )
    try:
        result = evaluate_case(
            case,
            work_dir,
            Path(args.poppler_bin),
            int(args.dpi),
            use_mineru_semantics=mineru_dir is not None,
        )
    except Exception as error:
        payload = {
            "status": "error",
            "algorithmVersion": DIRECT_EXTRACTOR_VERSION,
            "pdfPath": str(pdf_path),
            "mineruDir": str(mineru_dir) if mineru_dir else None,
            "expectedFigures": [],
            "missingFigures": [],
            "figures": [],
            "warnings": [f"Source-PDF figure extraction failed: {error}"],
        }
        encoded = json.dumps(payload, indent=2)
        if args.json_out:
            Path(args.json_out).expanduser().write_text(encoded)
        print(encoded)
        return 0
    if not result:
        target_source = "PDF text or MinerU semantics" if mineru_dir else "PDF text"
        payload = {
            "status": "no_figures",
            "algorithmVersion": DIRECT_EXTRACTOR_VERSION,
            "pdfPath": str(pdf_path),
            "mineruDir": str(mineru_dir) if mineru_dir else None,
            "figures": [],
            "warnings": [f"No figure targets were resolved from {target_source}."],
        }
    else:
        pages = parse_page_set(args.pages)
        figures = direct_output_figures(
            result,
            selection=selection,
            pages=pages,
            crop_dir=Path(args.crop_dir).expanduser(),
        )
        expected_figures = direct_expected_figures(
            result,
            selection=selection,
            pages=pages,
        )
        missing_figures = [
            entry
            for entry in expected_figures
            if not entry.get("cropPath")
        ]
        warnings = []
        if missing_figures:
            warnings.append(
                "Missing requested figure crops: "
                + ", ".join(str(entry["label"]) for entry in missing_figures)
            )
        if not figures and not missing_figures:
            warnings.append("No requested figure crops matched the query/page constraint.")
        payload = {
            "status": "ok" if figures else "no_figures",
            "algorithmVersion": DIRECT_EXTRACTOR_VERSION,
            "pdfPath": str(pdf_path),
            "mineruDir": str(mineru_dir) if mineru_dir else None,
            "contactSheet": result.get("contactSheet"),
            "overlaySheet": result.get("overlaySheet"),
            "targetCount": result.get("targetCount", 0),
            "cropCount": len(figures),
            "expectedFigures": expected_figures,
            "missingFigures": missing_figures,
            "figures": figures,
            "warnings": warnings,
        }
    encoded = json.dumps(payload, indent=2)
    if args.json_out:
        Path(args.json_out).expanduser().write_text(encoded)
    print(encoded)
    return 0


def make_contact_sheet(
    items: list[tuple[str, Path]],
    out_path: Path,
    thumb_w: int = 360,
    thumb_h: int = 280,
    cols: int = 4,
) -> None:
    if not items:
        return
    tiles: list[Image.Image] = []
    for label, path in items:
        image = Image.open(path).convert("RGB")
        image.thumbnail((thumb_w, thumb_h), Image.Resampling.LANCZOS)
        tile = Image.new("RGB", (thumb_w, thumb_h + 42), "white")
        tile.paste(image, ((thumb_w - image.width) // 2, 34 + (thumb_h - image.height) // 2))
        draw = ImageDraw.Draw(tile)
        draw.text((8, 8), label[:70], fill=(0, 0, 0))
        tiles.append(tile)
    gap = 16
    width = cols * thumb_w + (cols + 1) * gap
    # JPEG caps each side at 65,535 px; a large sweep is split into numbered parts.
    rows_per_sheet = max(1, (65000 - gap) // (thumb_h + 42 + gap))
    per_sheet = rows_per_sheet * cols
    sheets = [tiles[start : start + per_sheet] for start in range(0, len(tiles), per_sheet)]
    for sheet_index, sheet_tiles in enumerate(sheets):
        rows = math.ceil(len(sheet_tiles) / cols)
        height = rows * (thumb_h + 42) + (rows + 1) * gap
        canvas = Image.new("RGB", (width, height), (242, 242, 242))
        for index, tile in enumerate(sheet_tiles):
            row, col = divmod(index, cols)
            canvas.paste(tile, (gap + col * (thumb_w + gap), gap + row * (thumb_h + 42 + gap)))
        path = out_path if sheet_index == 0 else out_path.with_name(
            f"{out_path.stem}_part{sheet_index + 1}{out_path.suffix}"
        )
        canvas.save(path, quality=92)


def build_case_targets(
    case: PdfCase,
    pages: dict[int, dict[str, Any]],
    *,
    use_mineru_semantics: bool = False,
) -> list[Target]:
    pdf_targets = targets_from_pdf_text(pages)
    if not use_mineru_semantics:
        return merge_targets(pdf_targets, [], pages)
    return merge_targets(
        targets_from_manifest(case) + pdf_targets,
        targets_from_mineru_semantics(case),
        pages,
    )


def evaluate_case(
    case: PdfCase,
    out_dir: Path,
    poppler_bin: Path,
    dpi: int,
    *,
    use_mineru_semantics: bool = False,
) -> dict[str, Any] | None:
    pages = parse_pdf_xml(case.pdf_path, poppler_bin)
    targets = build_case_targets(
        case,
        pages,
        use_mineru_semantics=use_mineru_semantics,
    )
    if not targets:
        return None
    case_dir = out_dir / f"{case.attachment_id}_{case.attachment_key}"
    case_dir.mkdir(parents=True, exist_ok=True)
    render_cache: dict[int, Image.Image] = {}
    outputs: list[dict[str, Any]] = []
    contact_items: list[tuple[str, Path]] = []
    overlay_items: list[tuple[str, Path]] = []
    for index, target in enumerate(targets, start=1):
        caption_page_candidate, _ = resolve_candidate_on_page(
            case=case,
            pages=pages,
            render_cache=render_cache,
            target=target,
            all_targets=targets,
            page_number=target.page_number,
            dpi=dpi,
            poppler_bin=poppler_bin,
        )
        page_candidates: list[tuple[int, Candidate]] = []
        for page_number in candidate_page_numbers(target, pages):
            if page_number == target.page_number:
                candidate = caption_page_candidate
            else:
                candidate, _ = resolve_candidate_on_page(
                    case=case,
                    pages=pages,
                    render_cache=render_cache,
                    target=target,
                    all_targets=targets,
                    page_number=page_number,
                    dpi=dpi,
                    poppler_bin=poppler_bin,
                )
            if not candidate:
                continue
            page_candidates.append(
                (
                    page_number,
                    adjust_cross_page_candidate(
                        candidate,
                        target=target,
                        candidate_page_number=page_number,
                        caption_page_candidate=caption_page_candidate,
                        pages=pages,
                        all_targets=targets,
                    ),
                )
            )
        if page_candidates:
            selected_page_number, candidate = max(
                page_candidates,
                key=lambda item: (
                    item[1].confidence,
                    1 if item[0] == target.page_number else 0,
                ),
            )
        else:
            selected_page_number = target.page_number
            candidate = None
        page = pages.get(selected_page_number)
        if not page:
            continue
        if not candidate or candidate.confidence < MIN_ACCEPTED_CONFIDENCE:
            outputs.append(
                {
                    "label": target.label,
                    "pageNumber": target.page_number,
                    "captionPageNumber": target.page_number,
                    "status": "no_confident_candidate",
                    "candidateConfidence": (
                        round(
                            max(
                                (item[1].confidence for item in page_candidates),
                                default=0.0,
                            ),
                            3,
                        )
                        if page_candidates
                        else None
                    ),
                }
            )
            continue
        image = render_cache.get(selected_page_number)
        if image is None:
            image = render_page(case.pdf_path, selected_page_number, dpi, poppler_bin)
            render_cache[selected_page_number] = image
        rect, rows, caption_text = candidate.rect, [], target.caption_text
        if selected_page_number == target.page_number:
            rect, rows, caption_text = figure_panel_rows(page, target, rect, targets)
        crop, bbox = crop_image(
            image,
            rect,
            page,
            margin_px=figure_crop_margin_pixels(dpi),
        )
        # The final box, margin included, in the page geometry's own
        # coordinates: with the page size and resolution, any computer can
        # cut the same region from the same PDF.
        crop_sx = image.width / page["width"]
        crop_sy = image.height / page["height"]
        panels = figure_panel_regions(crop, bbox, rows, crop_sx, crop_sy)
        crop_rect = {
            "left": round(bbox[0] / crop_sx, 3),
            "top": round(bbox[1] / crop_sy, 3),
            "width": round((bbox[2] - bbox[0]) / crop_sx, 3),
            "height": round((bbox[3] - bbox[1]) / crop_sy, 3),
        }
        stem = f"{index:02d}_{safe_stem(target.label)}"
        crop_path = case_dir / f"{stem}.png"
        overlay_path = case_dir / f"{stem}_overlay.png"
        crop.save(crop_path)
        draw_overlay(image, bbox, f"{target.label} {candidate.source}").save(overlay_path)
        contact_items.append((f"{target.label} p{selected_page_number}", crop_path))
        overlay_items.append((f"{target.label} p{selected_page_number}", overlay_path))
        relation = (
            "same-page"
            if selected_page_number == target.page_number
            else "previous-page"
            if selected_page_number < target.page_number
            else "next-page"
        )
        outputs.append(
            {
                "label": target.label,
                "pageNumber": selected_page_number,
                "captionPageNumber": target.page_number,
                "pageRelation": relation,
                "captionSource": target.source,
                "captionText": caption_text,
                "source": candidate.source,
                "confidence": round(candidate.confidence, 3),
                "rect": rect.to_json(),
                **({"panels": panels} if panels else {}),
                "cropRect": crop_rect,
                "pageSize": {
                    "width": round(page["width"], 3),
                    "height": round(page["height"], 3),
                },
                "renderDpi": dpi,
                "cropPath": str(crop_path),
                "overlayPath": str(overlay_path),
                "reasons": list(candidate.reasons),
                "warnings": list(candidate.warnings),
            }
        )
    make_contact_sheet(contact_items, case_dir / "contact_sheet.jpg")
    make_contact_sheet(overlay_items, case_dir / "overlay_sheet.jpg", thumb_h=430, cols=3)
    result = {
        "attachmentId": case.attachment_id,
        "attachmentKey": case.attachment_key,
        "parentItemKey": case.parent_item_key,
        "sourceFilename": case.source_filename,
        "pdfPath": str(case.pdf_path),
        "mineruDir": str(case.mineru_dir),
        "targetCount": len(targets),
        "cropCount": len([entry for entry in outputs if entry.get("cropPath")]),
        "contactSheet": str(case_dir / "contact_sheet.jpg"),
        "overlaySheet": str(case_dir / "overlay_sheet.jpg"),
        "figures": outputs,
    }
    (case_dir / "summary.json").write_text(json.dumps(result, indent=2))
    return result


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--pdf", type=Path)
    parser.add_argument("--mineru-dir", type=Path)
    parser.add_argument("--selection", type=str, help="Host-resolved figure selection JSON for direct extraction")
    parser.add_argument(
        "--pages",
        type=str,
        default="",
        help="1-based page numbers or ranges, for example 2,4-6.",
    )
    parser.add_argument("--crop-dir", type=Path)
    parser.add_argument("--json-out", type=Path)
    parser.add_argument("--attachment-id", type=int, default=0)
    parser.add_argument("--attachment-key", type=str, default="")
    parser.add_argument("--source-filename", type=str, default="")
    parser.add_argument(
        "--clean-out",
        action="store_true",
        help="Remove --out before direct extraction.",
    )
    parser.add_argument("--limit", type=int, default=10)
    parser.add_argument("--seed", type=int, default=20260624)
    parser.add_argument("--dpi", type=int, default=220)
    parser.add_argument(
        "--max-pages",
        type=int,
        default=80,
        help="Skip PDFs with more pages than this. Use 0 to disable.",
    )
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT)
    parser.add_argument("--mineru-root", type=Path, default=DEFAULT_MINERU_ROOT)
    parser.add_argument("--zotero-storage", type=Path, default=DEFAULT_ZOTERO_STORAGE)
    parser.add_argument("--poppler-bin", type=Path, default=DEFAULT_POPPLER_BIN)
    parser.add_argument(
        "--include-storage-pdfs",
        action="store_true",
        help="Add Zotero storage PDFs even when they do not have a MinerU cache.",
    )
    parser.add_argument(
        "--case-id",
        action="append",
        type=int,
        default=[],
        help="Evaluate one attachment id. Repeat for multiple ids.",
    )
    args = parser.parse_args()

    if args.pdf or args.mineru_dir:
        if not args.pdf:
            parser.error("--pdf is required in direct extraction mode")
        if not args.crop_dir:
            parser.error("--crop-dir is required in direct extraction mode")
        raise SystemExit(run_direct_mode(args))

    out_dir: Path = args.out
    if out_dir.exists():
        shutil.rmtree(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    cases = load_cases(args.mineru_root, args.zotero_storage)
    if args.include_storage_pdfs:
        cases.extend(
            load_storage_pdf_cases(args.zotero_storage, cases, args.mineru_root),
        )
    if args.case_id:
        wanted = set(args.case_id)
        cases = [case for case in cases if case.attachment_id in wanted]
        cases.sort(key=lambda case: args.case_id.index(case.attachment_id))
        args.limit = len(cases)
    else:
        rng = random.Random(args.seed)
        rng.shuffle(cases)
    results: list[dict[str, Any]] = []
    for case in cases:
        if len(results) >= args.limit:
            break
        if args.max_pages > 0:
            page_count = pdf_page_count(case.pdf_path, args.poppler_bin)
            if page_count and page_count > args.max_pages:
                print(
                    f"[skip] {case.attachment_id} pages={page_count} "
                    f"{case.source_filename}",
                    flush=True,
                )
                continue
        try:
            result = evaluate_case(
                case,
                out_dir,
                args.poppler_bin,
                args.dpi,
                use_mineru_semantics=case.mineru_dir.exists(),
            )
        except Exception as error:
            result = {
                "attachmentId": case.attachment_id,
                "attachmentKey": case.attachment_key,
                "sourceFilename": case.source_filename,
                "pdfPath": str(case.pdf_path),
                "mineruDir": str(case.mineru_dir),
                "error": str(error),
            }
        if result and result.get("cropCount", 0) > 0:
            results.append(result)
            print(
                f"[{len(results):02d}/{args.limit}] "
                f"{case.attachment_id} {case.source_filename} "
                f"figures={result.get('cropCount')}",
                flush=True,
            )

    all_items: list[tuple[str, Path]] = []
    all_overlay_items: list[tuple[str, Path]] = []
    for result in results:
        for figure in result.get("figures", []):
            path = figure.get("cropPath")
            if path:
                all_items.append(
                    (
                        f"{result['attachmentId']} {figure['label']} p{figure['pageNumber']}",
                        Path(path),
                    )
                )
            overlay_path = figure.get("overlayPath")
            if overlay_path:
                all_overlay_items.append(
                    (
                        f"{result['attachmentId']} {figure['label']} p{figure['pageNumber']}",
                        Path(overlay_path),
                    )
                )
    (out_dir / "summary.json").write_text(json.dumps(results, indent=2))
    make_contact_sheet(all_items, out_dir / "all_crops_contact_sheet.jpg", cols=5)
    make_contact_sheet(
        all_overlay_items,
        out_dir / "all_overlays_contact_sheet.jpg",
        thumb_h=430,
        cols=4,
    )
    print(json.dumps(
        {
            "pdfCount": len(results),
            "figureCount": len(all_items),
            "summary": str(out_dir / "summary.json"),
            "contactSheet": str(out_dir / "all_crops_contact_sheet.jpg"),
            "overlaySheet": str(out_dir / "all_overlays_contact_sheet.jpg"),
        },
        indent=2,
    ))


if __name__ == "__main__":
    main()
