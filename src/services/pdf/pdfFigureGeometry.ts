export type PdfFigureRect = {
  left: number;
  top: number;
  width: number;
  height: number;
};

export type PdfFigureCandidateSource =
  | "pdf-image-object"
  | "caption-bounded-region"
  | "rendered-ink"
  | "pdf-vector-object";
