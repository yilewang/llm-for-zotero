/**
 * Storage use of chat pictures (picture-storage-design.md): three computers
 * share a picture history, one picture per turn, each synced before the
 * next. Prints what was uploaded and what Zotero's server holds, so the
 * layout's cost shows next to the pictures' own size.
 */
import assert from "node:assert/strict";
import { World } from "./harness/world";

const PICTURES = Number(process.env.SYNC_STORAGE_PICTURES || 30);
const PICTURE_BYTES = 150 * 1024;
const PICTURE_TITLE = "[LLM for Zotero] Chat file ";

describe("sync storage", function () {
  this.timeout(30 * 60_000);

  it(`${PICTURES} pictures on three computers: each stored and uploaded once`, async function () {
    const world = await World.create(["A", "B", "C"], { syncOn: true });
    try {
      const names = ["A", "B", "C"] as const;
      await world.newChat(world.computers.A, [["start", "ok"]]);
      await world.settle();
      for (let i = 0; i < PICTURES; i++) {
        const computer = world.computers[names[i % names.length]];
        await computer.call("sendPicture", {
          key: await world.keyOf(computer, "start"),
          question: `picture ${i}`,
          answer: `answer ${i}`,
          at: await world.later(),
          bytes: PICTURE_BYTES,
        });
        await world.settle();
      }
      await world.assertConverged();
      const unique = PICTURES * PICTURE_BYTES;
      const stored = world.net.storedBytes();
      let uploaded = 0;
      for (const name of names)
        uploaded += world.net.uploadedBytes.get(name) || 0;
      const mb = (bytes: number) => (bytes / 1024 / 1024).toFixed(1);
      console.log(
        `      pictures: ${PICTURES} × ${PICTURE_BYTES / 1024} KB = ${mb(unique)} MB\n` +
          `      on the server: ${mb(stored.bytes)} MB in ${stored.files} files (${stored.items} items), ${mb(stored.trashedBytes)} MB in the trash\n` +
          `      uploaded in all: ${mb(uploaded)} MB (${names
            .map(
              (name) =>
                `${name} ${mb(world.net.uploadedBytes.get(name) || 0)} MB / ${world.net.uploadedFiles.get(name) || 0} files`,
            )
            .join(", ")})`,
      );
      if (process.env.SYNC_STORAGE_BEFORE) return;
      // Every computer shows every picture.
      const pictures = await world.assertPicturesEverywhere();
      for (let i = 0; i < PICTURES; i++) {
        assert.equal(pictures[`picture ${i}`]?.length, 1, `picture ${i}`);
      }
      // One item per picture, each uploaded once.
      const items = world.net.itemsTitled(PICTURE_TITLE);
      assert.equal(items.filter((item) => !item.deleted).length, PICTURES);
      for (const item of items) {
        assert.equal(world.net.uploadsByTitle.get(item.title), 1, item.title);
      }
      // Each picture once, plus the computers' small data files.
      assert.ok(
        stored.bytes + stored.trashedBytes < unique * 1.1 + 1024 * 1024,
        `the server holds ${mb(stored.bytes)} MB for ${mb(unique)} MB of pictures`,
      );
      assert.ok(
        uploaded < unique * 1.1 + 4 * 1024 * 1024,
        `${mb(uploaded)} MB were uploaded for ${mb(unique)} MB of pictures`,
      );
    } finally {
      await world.stop();
    }
  });
});
