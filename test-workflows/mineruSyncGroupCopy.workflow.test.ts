import { assert } from "chai";
import { createPdfFixture } from "../test/helpers/pdfFixture";
import { composeRetrievalCandidateInvalidation } from "../test/helpers/hostSurfaces";
import {
  getMineruItemDir,
  invalidateMineruMd,
  writeMineruCacheFiles,
  writeMineruSourceProvenanceForAttachment,
} from "../src/services/mineru/mineruCache";
import {
  MINERU_SYNC_ATTACHMENT_TITLE_PREFIX,
  cleanupMineruArtifactsForRemovedAttachment,
  deleteMineruCacheArtifactsForAttachment,
  ensureMineruRuntimeCacheForAttachment,
  getMineruAvailabilityForAttachment,
  MINERU_SYNC_METADATA_FILE,
  publishMineruCachePackageForAttachment,
  readMineruSyncMetadataFromPackageBytes,
  repairMineruCaches,
} from "../src/services/mineru/sync";
import { unzipSync, zipSync } from "fflate";

function packageIdsUnder(parent: Zotero.Item): number[] {
  return parent
    .getAttachments()
    .map((id: number) => Zotero.Items.get(id))
    .filter(
      (item: Zotero.Item) =>
        !item.deleted &&
        String(item.getField("title")).startsWith(
          MINERU_SYNC_ATTACHMENT_TITLE_PREFIX,
        ),
    )
    .map((item: Zotero.Item) => item.id)
    .sort((a: number, b: number) => a - b);
}

async function importPdf(
  parent: Zotero.Item,
  files: string[],
  pageCount = 1,
): Promise<Zotero.Item> {
  const file = PathUtils.join(
    Zotero.getTempDirectory().path,
    `mineru-group-copy-${Date.now()}-${files.length}.pdf`,
  );
  files.push(file);
  await (globalThis as any).IOUtils.write(file, createPdfFixture(pageCount));
  return Zotero.Attachments.importFromFile({
    file,
    parentItemID: parent.id,
    contentType: "application/pdf",
  } as any);
}

async function readPackageBytes(packageId: number): Promise<Uint8Array> {
  return (globalThis as any).IOUtils.read(
    await Zotero.Items.get(packageId).getFilePathAsync(),
  );
}

/** Rewrites a package as one made before packages recorded the PDF's MD5. */
async function dropPdfFingerprint(packageId: number): Promise<void> {
  const entries = unzipSync(await readPackageBytes(packageId));
  const metadata = JSON.parse(
    new TextDecoder().decode(entries[MINERU_SYNC_METADATA_FILE]),
  );
  delete metadata.sourcePdfMd5;
  entries[MINERU_SYNC_METADATA_FILE] = new TextEncoder().encode(
    JSON.stringify(metadata),
  );
  await (globalThis as any).IOUtils.write(
    await Zotero.Items.get(packageId).getFilePathAsync(),
    zipSync(entries),
  );
}

async function createGroup(): Promise<Zotero.Group> {
  const group = new Zotero.Group({
    groupID:
      Number(
        await Zotero.DB.valueQueryAsync("SELECT MAX(groupID) FROM groups"),
      ) + 1,
    name: `MineruGroupCopy-${Date.now()}`,
    description: "Disposable MinerU group copy regression",
    version: 0,
  });
  group.editable = true;
  group.filesEditable = true;
  await group.saveTx();
  return group;
}

/**
 * Copies a regular item and its stored files to another library the way
 * Zotero's drag and drop does: new keys, each copy linked to its original.
 */
async function copyItemToLibrary(
  item: Zotero.Item,
  libraryID: number,
): Promise<Zotero.Item> {
  let copy!: Zotero.Item;
  await Zotero.DB.executeTransaction(async () => {
    copy = item.clone(libraryID);
    await copy.save({ skipSelect: true });
    await copy.addLinkedItem(item);
    for (const attachment of Zotero.Items.get(item.getAttachments())) {
      await Zotero.Attachments.copyAttachmentToLibrary(
        attachment,
        libraryID,
        copy.id,
      );
    }
  });
  return copy;
}

describe("workflow: MinerU sync package copied to another library", function () {
  this.timeout(120000);

  // Same background-index pause as the stranded-package workflow.
  const indexPref = "extensions.zotero.llmforzotero.libraryTextIndexEnabled";
  const syncPref = "extensions.zotero.llmforzotero.mineruSyncEnabled";
  const syncOnPref = "extensions.zotero.llmforzotero.syncEnabled";
  let oldIndex: unknown;
  let oldSync: unknown;
  let oldSyncOn: unknown;
  let originalToolkit: unknown;
  let restoreInvalidator: () => void = () => undefined;
  before(function () {
    oldIndex = Zotero.Prefs.get(indexPref, true);
    Zotero.Prefs.set(indexPref, false, true);
    oldSync = Zotero.Prefs.get(syncPref, true);
    Zotero.Prefs.set(syncPref, true, true);
    oldSyncOn = Zotero.Prefs.get(syncOnPref, true);
    Zotero.Prefs.set(syncOnPref, true, true);
    originalToolkit = (globalThis as any).ztoolkit;
    (globalThis as any).ztoolkit = (Zotero as any).LLMForZotero.data.ztoolkit;
    restoreInvalidator = composeRetrievalCandidateInvalidation();
  });
  after(function () {
    restoreInvalidator();
    (globalThis as any).ztoolkit = originalToolkit;
    if (oldSync === undefined) Zotero.Prefs.clear(syncPref, true);
    else Zotero.Prefs.set(syncPref, oldSync as boolean, true);
    if (oldSyncOn === undefined) Zotero.Prefs.clear(syncOnPref, true);
    else Zotero.Prefs.set(syncOnPref, oldSyncOn as boolean, true);
    if (oldIndex === undefined) Zotero.Prefs.clear(indexPref, true);
    else Zotero.Prefs.set(indexPref, oldIndex as boolean, true);
  });

  it("reuses the copied package for the copied PDF, and only for it", async function () {
    const group = await createGroup();
    const files: string[] = [];
    let original: Zotero.Item | null = null;
    const pdfIds: number[] = [];
    try {
      original = new Zotero.Item("journalArticle");
      original.setField("title", "Group copy fixture");
      await original.saveTx();
      const pdf = await importPdf(original, files);
      pdfIds.push(pdf.id);
      const markdown = "# Extraction\n\nParsed in My Library.";
      await writeMineruCacheFiles(pdf.id, markdown, []);
      const published = await publishMineruCachePackageForAttachment(pdf.id);
      assert.equal(published.status, "published", published.reason);
      const originalPackageId = published.packageAttachmentId!;

      const copy = await copyItemToLibrary(original, group.libraryID);
      const copiedPdf = Zotero.Items.get(copy.getAttachments()).find(
        (item: Zotero.Item) => item.attachmentContentType === "application/pdf",
      )!;
      pdfIds.push(copiedPdf.id);
      const [copiedPackageId] = packageIdsUnder(copy);
      assert.isDefined(copiedPackageId, "the package was copied");
      assert.notEqual(copiedPdf.key, pdf.key, "the copy has a new key");

      // The copy has no local cache yet: only the package copied with it.
      assert.equal(
        (await getMineruAvailabilityForAttachment(copiedPdf)).status,
        "synced",
      );
      const restored = await ensureMineruRuntimeCacheForAttachment(copiedPdf);
      assert.equal(restored.status, "restored", restored.reason);
      assert.equal(restored.packageAttachmentId, copiedPackageId);
      assert.equal(
        await Zotero.File.getContentsAsync(
          PathUtils.join(getMineruItemDir(copiedPdf.id), "full.md"),
        ),
        markdown,
      );

      const republish = await publishMineruCachePackageForAttachment(
        copiedPdf.id,
      );
      assert.equal(republish.status, "up_to_date", republish.reason);
      assert.equal(republish.packageAttachmentId, copiedPackageId);
      assert.deepEqual(packageIdsUnder(copy), [copiedPackageId]);

      // Another PDF beside it was not copied from that PDF.
      const sibling = await importPdf(copy, files, 2);
      pdfIds.push(sibling.id);
      assert.equal(
        (await getMineruAvailabilityForAttachment(sibling)).status,
        "missing",
      );

      // Deleting the copy's cache takes its package, not the original's.
      const cleanup = await deleteMineruCacheArtifactsForAttachment(
        copiedPdf.id,
      );
      assert.equal(cleanup.removedSyncPackages, 1);
      assert.equal(cleanup.failed, 0);
      assert.deepEqual(packageIdsUnder(copy), []);
      assert.deepEqual(packageIdsUnder(original), [originalPackageId]);
    } finally {
      for (const id of pdfIds) await invalidateMineruMd(id);
      if (original) {
        for (const id of original.getAttachments()) {
          await Zotero.Items.get(id).eraseTx();
        }
        await original.eraseTx();
      }
      await group.eraseTx();
      for (const file of files) {
        await (globalThis as any).IOUtils.remove(file, { ignoreAbsent: true });
      }
    }
  });

  it("reuses the copied package after the original is deleted, a move", async function () {
    const group = await createGroup();
    const files: string[] = [];
    let original: Zotero.Item | null = null;
    const pdfIds: number[] = [];
    try {
      original = new Zotero.Item("journalArticle");
      original.setField("title", "Group move fixture");
      await original.saveTx();
      const pdf = await importPdf(original, files);
      pdfIds.push(pdf.id);
      const markdown = "# Extraction\n\nParsed before the move.";
      // As a MinerU parse does: the cache, then the PDF it was made from.
      await writeMineruCacheFiles(pdf.id, markdown, []);
      await writeMineruSourceProvenanceForAttachment(pdf);
      const published = await publishMineruCachePackageForAttachment(pdf.id);
      assert.equal(published.status, "published", published.reason);
      const packageBytes = await (globalThis as any).IOUtils.read(
        await Zotero.Items.get(
          published.packageAttachmentId!,
        ).getFilePathAsync(),
      );
      assert.equal(
        readMineruSyncMetadataFromPackageBytes(packageBytes)?.sourcePdfMd5,
        await (pdf as any).attachmentHash,
        "the package records its PDF's fingerprint",
      );

      const copy = await copyItemToLibrary(original, group.libraryID);
      const copiedPdf = Zotero.Items.get(copy.getAttachments()).find(
        (item: Zotero.Item) => item.attachmentContentType === "application/pdf",
      )!;
      pdfIds.push(copiedPdf.id);
      const [copiedPackageId] = packageIdsUnder(copy);
      assert.isDefined(copiedPackageId, "the package was copied");

      // A move is a copy, then the original goes to the trash and the trash
      // is emptied. That also drops Zotero's link between the two.
      await Zotero.Items.trashTx([original.id]);
      const pdfId = pdf.id;
      await original.eraseTx();
      original = null;
      // The plugin's own delete observer may run the same cleanup.
      await cleanupMineruArtifactsForRemovedAttachment(pdfId, {
        libraryID: Zotero.Libraries.userLibraryID,
      });
      assert.deepEqual(
        packageIdsUnder(copy),
        [copiedPackageId],
        "the copy keeps its package",
      );
      // The quick check the chat and the queues use reads no package bytes
      // up front, yet must still see the fingerprint match.
      assert.equal(
        (
          await getMineruAvailabilityForAttachment(copiedPdf, {
            validateSyncedPackage: false,
          })
        ).status,
        "synced",
      );

      assert.equal(
        (await getMineruAvailabilityForAttachment(copiedPdf)).status,
        "synced",
      );
      const restored = await ensureMineruRuntimeCacheForAttachment(copiedPdf);
      assert.equal(restored.status, "restored", restored.reason);
      assert.equal(restored.packageAttachmentId, copiedPackageId);
      assert.equal(
        await Zotero.File.getContentsAsync(
          PathUtils.join(getMineruItemDir(copiedPdf.id), "full.md"),
        ),
        markdown,
      );

      // A different PDF beside it does not match the fingerprint.
      const sibling = await importPdf(copy, files, 2);
      pdfIds.push(sibling.id);
      assert.equal(
        (await getMineruAvailabilityForAttachment(sibling)).status,
        "missing",
      );
      const siblingRestore =
        await ensureMineruRuntimeCacheForAttachment(sibling);
      assert.notEqual(siblingRestore.status, "restored");
    } finally {
      for (const id of pdfIds) await invalidateMineruMd(id);
      if (original) await original.eraseTx();
      await group.eraseTx();
      for (const file of files) {
        await (globalThis as any).IOUtils.remove(file, { ignoreAbsent: true });
      }
    }
  });
  it("Repair caches fingerprints older packages, so a later move keeps them", async function () {
    const group = await createGroup();
    const files: string[] = [];
    let original: Zotero.Item | null = null;
    const pdfIds: number[] = [];
    try {
      original = new Zotero.Item("journalArticle");
      original.setField("title", "Group repair fixture");
      await original.saveTx();
      const pdf = await importPdf(original, files);
      pdfIds.push(pdf.id);
      const markdown = "# Extraction\n\nParsed before fingerprints.";
      await writeMineruCacheFiles(pdf.id, markdown, []);
      await writeMineruSourceProvenanceForAttachment(pdf);
      const published = await publishMineruCachePackageForAttachment(pdf.id);
      assert.equal(published.status, "published", published.reason);
      await dropPdfFingerprint(published.packageAttachmentId!);

      const copy = await copyItemToLibrary(original, group.libraryID);
      const copiedPdf = Zotero.Items.get(copy.getAttachments()).find(
        (item: Zotero.Item) => item.attachmentContentType === "application/pdf",
      )!;
      pdfIds.push(copiedPdf.id);
      const [copiedPackageId] = packageIdsUnder(copy);
      assert.isUndefined(
        readMineruSyncMetadataFromPackageBytes(
          await readPackageBytes(copiedPackageId),
        )?.sourcePdfMd5,
        "the copied package predates fingerprints",
      );

      const repair = await repairMineruCaches({ yieldMs: 0 });
      assert.isAtLeast(repair.fingerprinted, 2);
      const pdfMd5 = await (pdf as any).attachmentHash;
      for (const packageId of [
        published.packageAttachmentId!,
        copiedPackageId,
      ]) {
        assert.equal(
          readMineruSyncMetadataFromPackageBytes(
            await readPackageBytes(packageId),
          )?.sourcePdfMd5,
          pdfMd5,
        );
      }
      await invalidateMineruMd(copiedPdf.id);

      // Then the move: the original is trashed and the trash emptied.
      await Zotero.Items.trashTx([original.id]);
      const pdfId = pdf.id;
      await original.eraseTx();
      original = null;
      await cleanupMineruArtifactsForRemovedAttachment(pdfId, {
        libraryID: Zotero.Libraries.userLibraryID,
      });
      assert.deepEqual(packageIdsUnder(copy), [copiedPackageId]);
      const restored = await ensureMineruRuntimeCacheForAttachment(copiedPdf);
      assert.equal(restored.status, "restored", restored.reason);
      assert.equal(restored.packageAttachmentId, copiedPackageId);
      assert.equal(
        await Zotero.File.getContentsAsync(
          PathUtils.join(getMineruItemDir(copiedPdf.id), "full.md"),
        ),
        markdown,
      );
    } finally {
      for (const id of pdfIds) await invalidateMineruMd(id);
      if (original) await original.eraseTx();
      await group.eraseTx();
      for (const file of files) {
        await (globalThis as any).IOUtils.remove(file, { ignoreAbsent: true });
      }
    }
  });
  it("Repair Cache keeps the MinerU cache of a paper in a group library", async function () {
    const group = await createGroup();
    const files: string[] = [];
    let pdfId: number | null = null;
    try {
      const parent = new Zotero.Item("journalArticle");
      parent.libraryID = group.libraryID;
      parent.setField("title", "Group-only fixture");
      await parent.saveTx();
      const pdf = await importPdf(parent, files);
      pdfId = pdf.id;
      assert.equal(pdf.libraryID, group.libraryID);
      const markdown = "# Extraction\n\nParsed in the group.";
      await writeMineruCacheFiles(pdf.id, markdown, []);
      await writeMineruSourceProvenanceForAttachment(pdf);

      await repairMineruCaches({ yieldMs: 0 });
      assert.equal(
        await Zotero.File.getContentsAsync(
          PathUtils.join(getMineruItemDir(pdf.id), "full.md"),
        ),
        markdown,
        "the group paper's cache survives Repair",
      );
    } finally {
      if (pdfId !== null) await invalidateMineruMd(pdfId);
      await group.eraseTx();
      for (const file of files) {
        await (globalThis as any).IOUtils.remove(file, { ignoreAbsent: true });
      }
    }
  });
});
