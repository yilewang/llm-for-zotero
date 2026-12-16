import { FilePickerHelper } from "zotero-plugin-toolkit";
import { t } from "../../utils/i18n";
import { SAVED_FILE_PREVIEW_EXTENSIONS } from "./savedFileCards";

export function pickSidePanelFiles(win: Window) {
  const pattern = SAVED_FILE_PREVIEW_EXTENSIONS.map((ext) => "*." + ext).join(
    "; ",
  );
  return new FilePickerHelper(
    t("Open file…"),
    "multiple",
    [[t("Supported files"), pattern]],
    undefined,
    win,
  ).open();
}

const NATIVE_FILE = "application/x-moz-file";

export function isSidePanelFileDrag(
  transfer: DataTransfer | null,
): transfer is DataTransfer {
  return (
    !!transfer &&
    (transfer.types.includes(NATIVE_FILE) || transfer.types.includes("Files"))
  );
}

export function sidePanelDroppedPaths(transfer: DataTransfer): string[] {
  // Zotero's drop reader handles native path escaping on macOS and skips directories.
  const { DragDrop } = Zotero as typeof Zotero & {
    DragDrop: {
      getDataFromDataTransfer(transfer: DataTransfer): {
        dataType: string;
        data: nsIFile[];
      };
    };
  };
  const dropped = DragDrop.getDataFromDataTransfer(transfer);
  return dropped.dataType === NATIVE_FILE
    ? dropped.data.map((file) => file.path)
    : [];
}
