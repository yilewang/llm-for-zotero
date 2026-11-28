import importlib.util
import io
import json
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from PIL import Image, ImageDraw


def load_extractor():
    script_path = (
        Path(__file__).resolve().parents[1]
        / "addon"
        / "scripts"
        / "pdf_figure_extract.py"
    )
    spec = importlib.util.spec_from_file_location("pdf_figure_extract", script_path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"Could not load extractor from {script_path}")
    module = importlib.util.module_from_spec(spec)
    sys.modules["pdf_figure_extract"] = module
    spec.loader.exec_module(module)
    return module


class CaptionWindowTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.extractor = load_extractor()

    def text_box(self, left, top, width, height, text):
        return self.extractor.TextBox(
            self.extractor.Rect(left, top, width, height),
            text,
        )

    def test_evaluation_preserves_complete_caption_in_crop_metadata(self):
        caption = "Figure 1. " + "This source caption describes the experimental panels. " * 9 + "Final panel provenance."
        target = self.extractor.Target("Figure 1", 1, self.extractor.Rect(10, 80, 80, 10), caption, "pdf-text")
        candidate = self.extractor.Candidate("caption-region", self.extractor.Rect(10, 10, 80, 60), 0.99, (), ())
        pages = {1: {"width": 100, "height": 100, "texts": []}}
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            case = self.extractor.PdfCase(7, "PDFKEY", "PAPERKEY", "paper.pdf", root / "paper.pdf", root / "mineru")
            with patch.object(self.extractor, "parse_pdf_xml", return_value=pages), patch.object(self.extractor, "build_case_targets", return_value=[target]), patch.object(self.extractor, "resolve_candidate_on_page", return_value=(candidate, None)), patch.object(self.extractor, "render_page", return_value=Image.new("RGB", (100, 100), "white")):
                result = self.extractor.evaluate_case(case, root / "output", root, 72)
            self.assertEqual(result["cropCount"], 1)
            self.assertEqual(result["figures"][0]["captionText"], caption)
            saved = json.loads((root / "output" / "7_PDFKEY" / "summary.json").read_text())
            self.assertEqual(saved["figures"][0]["captionText"], caption)

    def test_uuid_named_content_list_preserves_full_caption_over_manifest_excerpt(self):
        caption = "Fig. 1. " + "Panel details from the source. " * 20 + "Final caption sentence."
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "manifest.json").write_text(json.dumps({"allFigures": [{"label": "Figure 1", "page": 2, "caption": caption[:300]}]}))
            (root / "33ae8c62_content_list.json").write_text(json.dumps([{"type": "image", "page_idx": 2, "image_caption": [caption]}]))
            case = self.extractor.PdfCase(7, "PDFKEY", "PAPERKEY", "paper.pdf", root / "paper.pdf", root)
            targets = self.extractor.build_case_targets(case, {3: {"width": 100, "height": 100, "texts": []}}, use_mineru_semantics=True)
            self.assertEqual(len(targets), 1)
            self.assertEqual(targets[0].caption_text, caption)
            self.assertEqual(targets[0].page_number, 3)

    def image(self, boxes):
        image = Image.new("RGB", (820, 1180), "white")
        draw = ImageDraw.Draw(image)
        for left, top, right, bottom in boxes:
            draw.rectangle((left, top, right, bottom), fill="black")
        return image

    def two_column_text(self, left_top=584, right_top=390):
        return [
            *[
                self.text_box(
                    83,
                    left_top + index * 18,
                    351,
                    13,
                    "Left column body text that should define the left column.",
                )
                for index in range(8)
            ],
            *[
                self.text_box(
                    461,
                    right_top + index * 18,
                    351,
                    13,
                    "Right column body text that should define the right column.",
                )
                for index in range(8)
            ],
        ]

    def side_caption_page(self, beside):
        # Lakshminarasimhan et al. 2020 (Neuron): the legend is a narrow
        # column at the top right, the figure fills the width beside it.
        caption = [self.text_box(560, 150, 220, 11, "Figure 3. Saccadic Eye Movements Aid Target Tracking")]
        caption += [self.text_box(560, 150 + index * 14, 220, 11, "(A) Time course of observed and predicted gaze.") for index in range(1, 11)]
        body = [self.text_box(83, 520 + index * 18, 351, 13, "Left column body text that should define the left column.") for index in range(8)]
        body += [self.text_box(461, 520 + index * 18, 351, 13, "Right column body text that should define the right column.") for index in range(8)]
        texts = caption + body + beside
        page = {"width": 820.0, "height": 1180.0, "images": [], "texts": texts}
        target = self.extractor.Target("Figure 3", 7, caption[0].rect, "Figure 3. Saccadic Eye Movements.", "pdf-text")
        return page, target, [(box.rect.left, box.rect.top, box.rect.right, box.rect.bottom) for box in texts]

    def test_figure_beside_a_side_caption(self):
        page, target, text_ink = self.side_caption_page([])
        panels = [(90, 150, 300, 300), (320, 160, 520, 300), (90, 330, 520, 470)]
        candidate = self.extractor.choose_caption_region_candidate(self.image(panels + text_ink), page, target, [target])
        self.assertIsNotNone(candidate)
        self.assertLessEqual(candidate.rect.left, 90)
        self.assertLessEqual(candidate.rect.top, 150)
        self.assertGreaterEqual(candidate.rect.right, 520)
        self.assertLess(candidate.rect.right, 560, "The legend is not part of the figure")
        self.assertGreaterEqual(candidate.rect.bottom, 470, "The panel below the legend's last line is part of the figure")
        self.assertLess(candidate.rect.bottom, 520, "The body text below is not part of the figure")

    def test_text_column_beside_a_side_caption_is_not_a_figure(self):
        beside = [self.text_box(83, 150 + index * 18, 351, 13, "Left column body text that runs beside the narrow legend.") for index in range(16)]
        page, target, text_ink = self.side_caption_page(beside)
        candidate = self.extractor.choose_caption_region_candidate(self.image(text_ink), page, target, [target])
        self.assertTrue(candidate is None or candidate.confidence < self.extractor.MIN_ACCEPTED_CONFIDENCE)

    def framed_algorithm(self, framed):
        # Saul & Roweis (LLE): an algorithm set as text in a drawn box.
        lines = [self.text_box(210, 230 + index * 30, 480, 16, "Compute the weights that best reconstruct each data point from its neighbors.") for index in range(5)]
        caption = self.text_box(189, 409, 538, 15, "Figure 2: Summary of the LLE algorithm.")
        page = {"width": 918.0, "height": 1188.0, "images": [], "texts": [*lines, caption]}
        target = self.extractor.Target("Figure 2", 5, caption.rect, "Figure 2: Summary of the LLE algorithm.", "pdf-text")
        image = Image.new("RGB", (918, 1188), "white")
        draw = ImageDraw.Draw(image)
        for box in lines:
            draw.rectangle((box.rect.left, box.rect.top, box.rect.right, box.rect.bottom), fill="black")
        if framed:
            draw.rectangle((188, 194, 723, 393), outline="black", width=2)
        return self.extractor.choose_ink_candidate(image, page, target)

    def test_text_framed_against_its_caption_is_the_figure(self):
        candidate = self.framed_algorithm(framed=True)
        self.assertIsNotNone(candidate)
        self.assertGreaterEqual(candidate.confidence, self.extractor.MIN_ACCEPTED_CONFIDENCE)
        self.assertLessEqual(candidate.rect.left, 189)
        self.assertLessEqual(candidate.rect.top, 195)
        self.assertGreaterEqual(candidate.rect.right, 722)
        self.assertGreaterEqual(candidate.rect.bottom, 392)

    def test_unframed_text_above_a_caption_is_not_a_figure(self):
        candidate = self.framed_algorithm(framed=False)
        self.assertTrue(candidate is None or candidate.confidence < self.extractor.MIN_ACCEPTED_CONFIDENCE)

    def test_publisher_report_header_is_not_figure_evidence(self):
        page = {
            "width": 820.0, "height": 1180.0, "images": [],
            "texts": [self.text_box(146, 80, 11, 22, "ll"), self.text_box(700, 104, 71, 22, "Report"), self.text_box(142, 154, 10, 12, "A")],
        }
        target = self.extractor.Target("Figure 1", 3, self.extractor.Rect(142, 445, 630, 12), "Figure 1. Experimental design.", "pdf-text")
        image = self.image([(16, 66, 210, 113), (690, 72, 800, 126), (142, 154, 152, 166), (155, 175, 780, 430)])
        candidate = self.extractor.choose_caption_region_candidate(image, page, target, [target])
        self.assertIsNotNone(candidate)
        self.assertGreater(candidate.rect.top, 126, "The publisher header must be outside the crop")
        self.assertLessEqual(candidate.rect.top, 154, "The figure panel label must survive")
        self.assertGreater(candidate.rect.left, 125, "Header logos must not leave a wide empty margin")
        self.assertGreaterEqual(candidate.rect.right, 780)

    def test_cross_page_ink_crop_keeps_panel_and_axis_labels_without_masthead(self):
        page = {
            "width": 820.0, "height": 1180.0, "images": [],
            "texts": [self.text_box(80, 104, 71, 22, "Report"), self.text_box(749, 80, 11, 22, "ll"), self.text_box(155, 154, 10, 12, "A"), self.text_box(240, 1040, 90, 12, "Days difference")],
        }
        target = self.extractor.Target("Figure 3", 6, None, "Figure 3. Correlations.", "pdf-text")
        image = self.image([(690, 66, 819, 110), (200, 180, 760, 1030), (155, 154, 165, 166), (240, 1040, 330, 1052)])
        candidate = self.extractor.choose_ink_candidate(image, page, target)
        self.assertIsNotNone(candidate)
        self.assertGreater(candidate.rect.top, 126)
        self.assertLessEqual(candidate.rect.top, 154)
        self.assertLessEqual(candidate.rect.left, 155)
        self.assertGreaterEqual(candidate.rect.bottom, 1052)

    def test_cross_page_ink_crop_takes_vector_labels_but_not_page_furniture(self):
        # Driscoll et al. 2017 (Cell): the axis labels are vector outlines,
        # one small mark per glyph; a logo tab bleeds off the page edge; a
        # "(legend on next page)" note and the running footer sit below.
        page = {
            "width": 820.0, "height": 1180.0, "images": [], "footer_top": 1130.0,
            "texts": [
                self.text_box(600, 1090, 120, 10, "(legend on next page)"),
                self.text_box(500, 1135, 150, 11, "Cell 170, 986-999, 2017"),
                self.text_box(700, 1135, 20, 11, "987"),
            ],
        }
        target = self.extractor.Target("Figure 1", 3, None, "Figure 1. Overview.", "pdf-text")
        glyphs = [(300 + index * 9, 1050, 306 + index * 9, 1060) for index in range(8)]
        image = self.image([(700, 0, 819, 90), (200, 160, 760, 1030), *glyphs, (500, 1137, 650, 1146)])
        candidate = self.extractor.choose_ink_candidate(image, page, target)
        self.assertIsNotNone(candidate)
        self.assertGreater(candidate.rect.top, 100, "The logo tab is not part of the figure")
        self.assertGreaterEqual(candidate.rect.bottom, 1060, "The vector axis label is part of the figure")
        self.assertLess(candidate.rect.bottom, 1088, "The legend note and footer are not")

    def test_image_objects_grow_to_the_drawn_figure_without_a_caption(self):
        page = {
            "width": 820.0, "height": 1180.0, "texts": [],
            "images": [self.extractor.Rect(300, 200, 400, 300), self.extractor.Rect(300, 520, 400, 300)],
        }
        target = self.extractor.Target("Figure 1", 4, self.extractor.Rect(80, 600, 600, 12), "Figure 1. Overview.", "pdf-text")
        image = self.image([(300, 200, 700, 500), (300, 520, 700, 820), (100, 200, 280, 820)])
        case = self.extractor.PdfCase(1, "K", "", "paper.pdf", Path("paper.pdf"), Path("mineru"))
        candidate, _ = self.extractor.resolve_candidate_on_page(
            case=case, pages={3: page}, render_cache={3: image}, target=target,
            all_targets=[target], page_number=3, dpi=144, poppler_bin=Path("."),
        )
        self.assertEqual(candidate.source, "rendered-ink")
        self.assertLessEqual(candidate.rect.left, 100, "The plots drawn beside the image objects belong to the figure")

    def test_caption_labels_open_their_own_line_and_paragraph(self):
        body = [self.text_box(60, 100 + index * 16, 372, 14, "Body text of the paper that fills a whole line of its column.") for index in range(3)]
        page = {"number": 2, "width": 892.0, "height": 1174.0, "images": [], "texts": [
            *body,
            # Ernst & Banks 2002 (Nature): a sentence that begins a line.
            self.text_box(60, 148, 372, 14, "Fig. 3a. The proportion of trials in which the observer said taller"),
            # A reference set apart as a link, inside a line.
            self.text_box(60, 300, 120, 14, "units in the cluster ("),
            self.text_box(180, 300, 60, 14, "Figure 2"),
            self.text_box(240, 300, 190, 14, "). Third, automated methods"),
            # A caption whose label is set in its own type, unpunctuated.
            self.text_box(60, 1001, 38, 12, "Figure 1"),
            self.text_box(100, 1001, 332, 12, "Maximum-likelihood estimation integration"),
            # A thesis figure numbered by chapter.
            self.text_box(500, 700, 120, 12, "Figure 3.2: Network implementation"),
        ]}
        targets = self.extractor.targets_from_pdf_text({2: page})
        self.assertEqual([(target.label, target.caption_box.top) for target in targets], [("Figure 1", 1001.0)])

    def test_punctuated_caption_outranks_a_linked_reference_opening_a_paragraph(self):
        reference = {"number": 3, "width": 892.0, "height": 1174.0, "images": [], "texts": [
            self.text_box(456, 465, 154, 11, "Behavioral Performance"),
            self.text_box(456, 481, 47, 12, "Figure 1"),
            self.text_box(503, 481, 312, 12, "E shows the performance of the monkeys in this task."),
        ]}
        caption = {"number": 4, "width": 892.0, "height": 1174.0, "images": [], "texts": [
            self.text_box(90, 705, 313, 10, "Figure 1. Primates Can Navigate by Integrating Optic Flow"),
        ]}
        targets = self.extractor.targets_from_pdf_text({3: reference, 4: caption})
        self.assertEqual([(target.label, target.page_number) for target in targets], [("Figure 1", 4)])

    def test_running_footer_is_marked_by_repeated_words(self):
        pages = {
            number: {"number": number, "width": 892.0, "height": 1174.0, "images": [], "texts": [
                self.text_box(60, 1142, 270, 16, "Nature Reviews Neuroscience | Volume 25"),
                self.text_box(817, 1142, 24, 16, str(428 + number)),
                self.text_box(60, 1100, 372, 14, line),
            ]}
            for number, line in enumerate(
                ["Neurons fire.", "Maps remap over days.", "Place cells drift.", "Cues anchor maps."],
                start=1,
            )
        }
        self.extractor.mark_running_furniture(pages)
        self.assertEqual(pages[2]["footer_top"], 1142)

    def test_bare_page_number_is_marked_as_footer(self):
        # Pollak et al. 2026 (bioRxiv): the footer is only a centred page
        # number, which a figure crop took in as an axis label.
        pages = {
            number: {"number": number, "width": 892.0, "height": 1174.0, "images": [], "texts": [
                self.text_box(440, 1120, 8, 14, str(number)),
                self.text_box(100, 1080, 10, 12, "1"),
            ]}
            for number in range(1, 6)
        }
        self.extractor.mark_running_furniture(pages)
        self.assertEqual(pages[3]["footer_top"], 1120)

    def test_small_capital_label_split_across_boxes_is_a_caption(self):
        # Li et al. 2003 (J Neurophysiol): "FIG" and ". 2." are separate boxes.
        page = {"number": 3, "width": 931.0, "height": 1201.0, "images": [], "texts": [
            self.text_box(488, 978, 14, 8, "FIG"),
            self.text_box(502, 976, 15, 11, ". 2."),
            self.text_box(529, 976, 325, 11, "Distribution of preferred orientation of cells in area 17."),
        ]}
        targets = self.extractor.targets_from_pdf_text({3: page})
        self.assertEqual([target.label for target in targets], ["Figure 2"])

    def test_axis_tick_row_is_not_paragraph_text(self):
        # Simsekli et al. 2020 (NeurIPS): a tick row is as wide as a text line.
        target = self.extractor.Target("Figure 2", 9, self.extractor.Rect(162, 300, 594, 13), "Figure 2: Results.", "pdf-text")
        rect = self.extractor.Rect(168, 115, 580, 176)
        ticks = {"width": 918, "height": 1188, "texts": [self.text_box(209, 239, 224, 18, "0.75 1.00 1.25 1.50 1.75 2.00 2.25")]}
        self.assertEqual(self.extractor.paragraph_text_overlap_ratio(rect, ticks, target), 0.0)
        prose = {"width": 918, "height": 1188, "texts": [self.text_box(209, 239, 224, 18, "estimating the BG index for a general process")]}
        self.assertGreater(self.extractor.paragraph_text_overlap_ratio(rect, prose, target), 0.0)

    def test_neighbour_caption_bound_stops_at_the_gutter(self):
        # Li et al. 2003, Figure 3: halfway to the next column's caption, plus
        # padding, reached into that column's body text.
        texts = [
            *[self.text_box(80, 400 + index * 16, 378, 14, "Left column body text of the article, justified to the column.") for index in range(8)],
            *[self.text_box(476, 100 + index * 16, 378, 14, "Right column body text of the article, justified to the column.") for index in range(8)],
            self.text_box(92, 353, 366, 11, "FIG. 3. Mean response amplitude as a function of preferred orientation."),
            self.text_box(488, 1043, 366, 11, "FIG. 4. Orientation tuning width as a function of preferred orientation."),
        ]
        page = {"width": 931.0, "height": 1201.0, "images": [], "texts": texts}
        target = self.extractor.Target("Figure 3", 4, self.extractor.Rect(92, 353, 366, 11), "FIG. 3.", "pdf-text")
        other = self.extractor.Target("Figure 4", 4, self.extractor.Rect(488, 1043, 366, 11), "FIG. 4.", "pdf-text")
        left, right = self.extractor.caption_x_window(page, target, [target, other], 79.0, 853.0)
        self.assertLess(right, 476, "The right column's text is not part of Figure 3")
        self.assertGreaterEqual(right, 458)

    def test_manuscript_line_numbers_bound_the_figure(self):
        # Zhao et al. 2024 (bioRxiv): numbered lines beside the figure page.
        texts = [self.text_box(53, 110 + index * 24, 33, 18, str(476 + index)) for index in range(6)]
        texts.append(self.text_box(108, 109, 225, 20, "Figures and Figure Captions"))
        page = {"width": 918.0, "height": 1188.0, "images": [], "texts": texts}
        self.extractor.mark_line_numbers({15: page})
        self.assertEqual(len(page["line_numbers"]), 6)
        target = self.extractor.Target("Figure 1", 15, self.extractor.Rect(108, 833, 700, 20), "Fig. 1| Drift.", "pdf-text")
        top, _ = self.extractor.caption_y_window(page, target, [target], (88.0, 833.0))
        self.assertGreater(top, 129, "The numbered heading is the manuscript's text")
        mask = self.extractor.np.ones((100, 918), dtype=bool)
        self.extractor.mask_margin_furniture_text(mask, page, 1.0)
        self.assertFalse(mask[:, 80].any())
        self.assertTrue(mask[:, 104].all(), "The figure beside the numbers stays")

    def test_ink_confidence_distinguishes_diagram_labels_from_body_paragraphs(self):
        target = self.extractor.Target("Figure 3", 6, None, "Figure 3.", "pdf-text")
        page = {"width": 200, "height": 200, "texts": [self.text_box(20, 20, 25, 20, "Time")]}
        rect = self.extractor.Rect(10, 10, 100, 100)
        figure = self.extractor.score_candidate("rendered-ink", rect, 2, [], page, target)
        self.assertNotIn("substantial non-caption text overlap", figure.warnings)
        page["texts"] = [self.text_box(20, 20, 90, 10, "This is a long paragraph of body text from the paper.")]
        paragraph = self.extractor.score_candidate("rendered-ink", rect, 2, [], page, target)
        self.assertIn("paragraph-like text overlap", paragraph.warnings)
        self.assertLess(paragraph.confidence, figure.confidence)

    def test_column_region_rescues_weak_full_width_candidate(self):
        page = {
            "width": 820.0,
            "height": 1180.0,
            "texts": [
                self.text_box(
                    248,
                    72,
                    399,
                    12,
                    "Two Routes to Scalable Credit Assignment without Weight Symmetry",
                ),
                *self.two_column_text(right_top=180),
            ],
        }
        target = self.extractor.Target(
            label="Figure 3",
            page_number=7,
            caption_box=self.extractor.Rect(82, 404, 49, 12),
            caption_text="Figure 3. Performance of local and non-local rules.",
            source="pdf-text",
        )

        candidate = self.extractor.choose_caption_region_candidate(
            self.image([(90, 110, 430, 380), (470, 110, 810, 280)]),
            page,
            target,
            [target],
        )

        self.assertIsNotNone(candidate)
        self.assertGreater(candidate.confidence, 0.8)
        self.assertLessEqual(candidate.rect.right, 455)

    def test_confident_full_width_region_is_not_narrowed_to_text_column(self):
        page = {
            "width": 820.0,
            "height": 1180.0,
            "texts": [
                *self.two_column_text(left_top=760, right_top=760),
            ],
        }
        target = self.extractor.Target(
            label="Figure 3",
            page_number=5,
            caption_box=self.extractor.Rect(56, 700, 360, 12),
            caption_text="Figure 3. Dynamic and selective engrams encode memory.",
            source="pdf-text",
        )

        candidate = self.extractor.choose_caption_region_candidate(
            self.image([(56, 90, 790, 680)]),
            page,
            target,
            [target],
        )

        self.assertIsNotNone(candidate)
        self.assertGreater(candidate.confidence, 0.9)
        self.assertGreater(candidate.rect.width, 700)

    def test_caption_region_ignores_vertical_page_margin_furniture(self):
        margin_text = [
            self.text_box(800, 100 + index * 24, 0, 15, "journal margin")
            for index in range(12)
        ]
        page = {
            "width": 820.0,
            "height": 1180.0,
            "texts": margin_text,
        }
        target = self.extractor.Target(
            label="Figure 1",
            page_number=3,
            caption_box=self.extractor.Rect(80, 700, 500, 12),
            caption_text="Figure 1. Full-width figure above the caption.",
            source="pdf-text",
        )
        image = self.image(
            [
                (80, 90, 700, 680),
                *[
                    (792, 100 + index * 24, 810, 115 + index * 24)
                    for index in range(12)
                ],
            ]
        )

        candidate = self.extractor.choose_caption_region_candidate(
            image,
            page,
            target,
            [target],
        )

        self.assertIsNotNone(candidate)
        self.assertLessEqual(candidate.rect.right, 710)

    def test_caption_region_keeps_axis_labels_at_page_edges(self):
        # Clark et al. 2025, Fig. 2: the last time tick ("90") starts inside
        # the right-edge margin band, next to "80"; the y-axis labels mirror it.
        tick_row = [
            self.text_box(470 + index * 30, 650, 10, 11, str(index * 10))
            for index in range(11)
        ]
        y_labels = [
            self.text_box(30, 120, 10, 11, "2π"),
            self.text_box(48, 120, 10, 11, "θ"),
        ]
        page = {
            "width": 820.0,
            "height": 1180.0,
            "texts": [*tick_row, *y_labels],
        }
        target = self.extractor.Target(
            label="Figure 2",
            page_number=4,
            caption_box=self.extractor.Rect(80, 700, 500, 12),
            caption_text="Figure 2. Full-width figure above the caption.",
            source="pdf-text",
        )
        image = self.image(
            [
                (30, 90, 785, 640),
                *[(470 + index * 30, 650, 480 + index * 30, 661) for index in range(11)],
            ]
        )

        candidate = self.extractor.choose_caption_region_candidate(
            image,
            page,
            target,
            [target],
        )

        self.assertIsNotNone(candidate)
        self.assertGreaterEqual(candidate.rect.right, 780)
        self.assertLessEqual(candidate.rect.left, 32)

    def test_crop_margin_preserves_sparse_panel_labels(self):
        self.assertEqual(self.extractor.figure_crop_margin_pixels(216), 13)
        self.assertEqual(self.extractor.figure_crop_margin_pixels(72), 4)

    def test_crop_margin_stops_short_of_a_caption_close_below(self):
        # Li et al. 2003, Figure 1 at 216 dpi: the caption sits 4 points
        # below the figure, closer than the margin.
        rect = self.extractor.Rect(100, 90, 330, 264)
        page = {"width": 820.0, "height": 1180.0, "texts": [
            self.text_box(100, 358, 330, 11, "FIG. 1. Distribution of simple and complex cells."),
            self.text_box(150, 300, 60, 10, "Modulation"),  # an axis title inside the figure
            self.text_box(500, 200, 200, 11, "Body text in the other column."),
        ]}
        image = Image.new("RGB", (1640, 2360), "white")
        _, (left, top, right, bottom) = self.extractor.crop_image(image, rect, page, margin_px=13)
        self.assertLess(bottom, 358 * 2, "The caption is not in the crop")
        self.assertGreaterEqual(bottom, 354 * 2, "The whole figure is in the crop")
        self.assertEqual((left, top), (200 - 13, 180 - 13), "Clear sides keep the full margin")
        self.assertEqual(right, 860 + 13, "Text far beside the figure leaves its margin")

    def test_adjacent_same_page_figures_use_detected_columns(self):
        page = {
            "width": 820.0,
            "height": 1180.0,
            "texts": [
                *self.two_column_text(left_top=720, right_top=720),
            ],
        }
        figure4 = self.extractor.Target(
            label="Figure 4",
            page_number=8,
            caption_box=self.extractor.Rect(82, 547, 49, 12),
            caption_text="Figure 4. Weight estimation.",
            source="pdf-text",
        )
        figure5 = self.extractor.Target(
            label="Figure 5",
            page_number=8,
            caption_box=self.extractor.Rect(460, 606, 49, 12),
            caption_text="Figure 5. Symmetric Alignment is robust.",
            source="pdf-text",
        )
        image = self.image([(90, 90, 436, 520), (461, 90, 815, 590)])

        candidate4 = self.extractor.choose_caption_region_candidate(
            image,
            page,
            figure4,
            [figure4, figure5],
        )
        candidate5 = self.extractor.choose_caption_region_candidate(
            image,
            page,
            figure5,
            [figure4, figure5],
        )

        self.assertIsNotNone(candidate4)
        self.assertIsNotNone(candidate5)
        self.assertLessEqual(candidate4.rect.right, 455)
        self.assertGreaterEqual(candidate4.rect.width, 320)
        self.assertGreaterEqual(candidate5.rect.left, 445)

    def test_mineru_semantics_ignore_all_mineru_visual_geometry(self):
        with tempfile.TemporaryDirectory() as tmp:
            mineru_dir = Path(tmp)
            (mineru_dir / "manifest.json").write_text(
                json.dumps(
                    {
                        "allFigures": [
                            {
                                "label": "Figure 1",
                                "page": 0,
                                "caption": "Figure 1. Semantic caption from MinerU.",
                                "pdfCropRange": [10, 10, 800, 900],
                            },
                        ],
                    },
                ),
            )
            (mineru_dir / "content_list.json").write_text(
                json.dumps(
                    [
                        {
                            "type": "image",
                            "page_idx": 0,
                            "bbox": [20, 30, 780, 880],
                            "img_path": "images/bogus.png",
                            "image_caption": [
                                "Figure 1. Longer semantic caption from MinerU content."
                            ],
                        },
                    ],
                ),
            )
            page = {
                "width": 820.0,
                "height": 1180.0,
                "texts": [],
                "images": [],
            }
            case = self.extractor.PdfCase(
                attachment_id=1,
                attachment_key="test",
                parent_item_key="",
                source_filename="paper.pdf",
                pdf_path=mineru_dir / "paper.pdf",
                mineru_dir=mineru_dir,
            )

            targets = self.extractor.build_case_targets(
                case,
                {1: page},
                use_mineru_semantics=True,
            )

            self.assertEqual(len(targets), 1)
            self.assertIn("mineru-manifest", targets[0].source)
            self.assertIn("mineru-caption", targets[0].source)
            self.assertEqual(targets[0].page_number, 1)
            self.assertIn("Longer semantic caption", targets[0].caption_text)
            self.assertFalse(hasattr(targets[0], "visual_box"))
            self.assertFalse(hasattr(targets[0], "visual_aspect_ratio"))

    def test_direct_mode_accepts_pdf_without_mineru_dir(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            pdf_path = root / "paper.pdf"
            pdf_path.write_bytes(b"%PDF-1.7\n")
            json_out = root / "figures.json"
            original_evaluate_case = self.extractor.evaluate_case
            self.extractor.evaluate_case = lambda *args, **kwargs: None
            try:
                exit_code = self.extractor.run_direct_mode(
                    SimpleNamespace(
                        pdf=str(pdf_path),
                        mineru_dir=None,
                        out=str(root / "work"),
                        clean_out=True,
                        attachment_id="22",
                        attachment_key="",
                        source_filename="paper.pdf",
                        poppler_bin="/tmp/poppler",
                        dpi=216,
                        json_out=str(json_out),
                        pages="",
                        selection=json.dumps({"labels": ["Figure 1"], "kind": "figures", "includeSupplementary": False}),
                        crop_dir=str(root / "crops"),
                    )
                )
            finally:
                self.extractor.evaluate_case = original_evaluate_case

            self.assertEqual(exit_code, 0)
            payload = json.loads(json_out.read_text())
            self.assertEqual(payload["status"], "no_figures")
            self.assertIsNone(payload.get("mineruDir"))
            self.assertIn("PDF text", payload["warnings"][0])

    def test_run_starts_poppler_tool_by_full_path(self):
        # Windows looks up a bare program name in the launching process's
        # PATH, not the child's, so the tool must be named by its full path
        # (issue #588).
        original_run = self.extractor.subprocess.run
        original_pathsep = self.extractor.os.pathsep
        captured = {}

        class FakeProcess:
            stdout = "ok"

        def fake_run(*args, **kwargs):
            captured["cmd"] = args[0]
            captured["env"] = kwargs.get("env", {})
            return FakeProcess()

        with tempfile.TemporaryDirectory() as tmp:
            poppler_bin = Path(tmp)
            tool = poppler_bin / ("pdfinfo.exe" if self.extractor.os.name == "nt" else "pdfinfo")
            tool.write_text("")
            try:
                self.extractor.subprocess.run = fake_run
                self.extractor.os.pathsep = ";"

                self.extractor.run(["pdfinfo", "paper.pdf"], poppler_bin=poppler_bin)

                self.assertEqual(captured["cmd"], [str(tool), "paper.pdf"])
                self.assertTrue(captured["env"]["PATH"].startswith(f"{poppler_bin};"))
            finally:
                self.extractor.subprocess.run = original_run
                self.extractor.os.pathsep = original_pathsep

    def test_run_reports_missing_poppler_tool(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaisesRegex(FileNotFoundError, "Poppler tool not found"):
                self.extractor.run(["pdfinfo", "paper.pdf"], poppler_bin=Path(tmp))

    def test_selection_requires_explicit_scope_and_never_interprets_label_prose(self):
        for raw in ("{}", '{"labels":[]}'):
            with self.assertRaises(ValueError):
                self.extractor.decode_figure_selection(raw)
        selection = self.extractor.decode_figure_selection(json.dumps({"labels": ["all figures except Figure 1"], "kind": "figures", "includeSupplementary": False}))
        self.assertFalse(self.extractor.direct_entry_matches_request({"label": "Figure 2"}, selection=selection, pages=set()))

    def test_table_selection_does_not_match_every_figure(self):
        figure = {
            "label": "Figure 1",
            "pageNumber": 1,
            "captionPageNumber": 1,
            "cropPath": "/tmp/figure-1.png",
        }

        self.assertFalse(
            self.extractor.direct_entry_matches_request(
                figure,
                selection={"labels": ["Table 1"], "kind": "tables", "includeSupplementary": False},
                pages=set(),
            )
        )

    def test_render_page_reports_missing_pdftoppm_png(self):
        original_run = self.extractor.run

        try:
            self.extractor.run = lambda *args, **kwargs: None

            with self.assertRaisesRegex(RuntimeError, "did not produce a PNG"):
                self.extractor.render_page(
                    Path("/tmp/nonexistent.pdf"),
                    1,
                    144,
                    Path("/tmp/poppler"),
                )
        finally:
            self.extractor.run = original_run

    def test_direct_mode_writes_json_error_for_extraction_failure(self):
        original_evaluate_case = self.extractor.evaluate_case

        def fail_evaluate_case(*args, **kwargs):
            raise RuntimeError("render failed for page 99")

        try:
            self.extractor.evaluate_case = fail_evaluate_case
            with tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                pdf_path = root / "paper.pdf"
                mineru_dir = root / "mineru"
                out_dir = root / "out"
                crop_dir = root / "crops"
                json_out = root / "figures.json"
                pdf_path.write_bytes(b"%PDF-1.7\n")
                mineru_dir.mkdir()
                crop_dir.mkdir()
                args = self.extractor.argparse.Namespace(
                    pdf=str(pdf_path),
                    mineru_dir=str(mineru_dir),
                    out=str(out_dir),
                    clean_out=False,
                    attachment_id=7,
                    attachment_key="PDFKEY",
                    source_filename="paper.pdf",
                    poppler_bin=str(root / "poppler"),
                    dpi=144,
                    pages="",
                    selection=json.dumps({"labels": ["Figure 1"], "kind": "figures", "includeSupplementary": False}),
                    crop_dir=str(crop_dir),
                    json_out=str(json_out),
                )

                with redirect_stdout(io.StringIO()):
                    exit_code = self.extractor.run_direct_mode(args)

                self.assertEqual(exit_code, 0)
                payload = json.loads(json_out.read_text())
                self.assertEqual(payload["status"], "error")
                self.assertEqual(payload["figures"], [])
                self.assertEqual(payload["expectedFigures"], [])
                self.assertEqual(payload["missingFigures"], [])
                self.assertIn("render failed for page 99", payload["warnings"][0])
        finally:
            self.extractor.evaluate_case = original_evaluate_case


if __name__ == "__main__":
    unittest.main()
