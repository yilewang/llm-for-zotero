/**
 * Chat pictures travel once each, as their own attachments
 * (tmp/sync-design/picture-storage-design.md): no duplicates, "download
 * files as needed" mode, clean-up after a deletion, and the cases where a
 * picture must stay (an offline computer, a restore, Keep).
 */
import assert from "node:assert/strict";
import { scenario } from "./harness/scenario";
import type { World } from "./harness/world";

const PICTURE_TITLE = "[LLM for Zotero] Chat file ";
const DAY = 24 * 60;

function pictureItems(world: World) {
  return world.net.itemsTitled(PICTURE_TITLE);
}

function livePictureItems(world: World) {
  return pictureItems(world).filter((item) => !item.deleted);
}

describe("sync pictures", function () {
  // Each scenario starts several computers: about 2 s here, more on a
  // shared CI runner, past Mocha's 2 s default.
  this.timeout(120_000);
  scenario(
    "P1. a picture reaches a computer that downloads files as needed; nothing is uploaded twice, and a quiet cycle searches nothing",
    { computers: ["A", "B"], onDemand: ["B"] },
    async (world) => {
      const { A, B } = world.computers;
      const key = await world.newChat(A, [["q0", "a0"]]);
      await A.call("sendPicture", {
        key,
        question: "what is in this figure?",
        answer: "a bar chart",
        at: await world.later(),
        bytes: 30_000,
      });
      await world.settle();
      await world.assertConverged();
      const pictures = await world.assertPicturesEverywhere();
      assert.equal(pictures["what is in this figure?"]?.length, 1);
      const items = pictureItems(world);
      assert.equal(items.length, 1);
      assert.equal(items[0].from, "A");
      assert.equal(world.net.uploadsByTitle.get(items[0].title), 1);
      // A picture of B's travels the other way.
      await B.call("sendPicture", {
        key: await world.keyOf(B, "q0"),
        question: "and this one?",
        answer: "a scatter plot",
        at: await world.later(),
        bytes: 20_000,
      });
      await world.settle();
      await world.assertPicturesEverywhere();
      assert.equal(livePictureItems(world).length, 2);
      for (const item of pictureItems(world)) {
        assert.equal(world.net.uploadsByTitle.get(item.title), 1);
      }
      // Nothing new: no picture search, no upload.
      const uploads = [...world.net.uploadsByTitle.values()].reduce(
        (a, b) => a + b,
      );
      for (const computer of [A, B]) {
        await computer.call("searches", { on: true });
        await computer.cycle();
        const searches = await computer.call<string[]>("searches", {
          on: false,
        });
        assert.deepEqual(
          searches.filter((search) => search.includes("Chat file")),
          [],
          `${computer.name} searched for pictures in a quiet cycle`,
        );
      }
      await world.settle();
      assert.equal(
        [...world.net.uploadsByTitle.values()].reduce((a, b) => a + b),
        uploads,
      );
    },
  );

  scenario(
    "P2. two computers publish the same picture before seeing each other's: one copy stays, none is uploaded again",
    { computers: ["A", "B"] },
    async (world) => {
      const { A, B } = world.computers;
      for (const [computer, answer] of [
        [A, "seen on A"],
        [B, "seen on B"],
      ] as const) {
        const key = await computer.call<number>("createGlobalChat");
        // The same question gives the same bytes: the same picture.
        await computer.call("sendPicture", {
          key,
          question: "the same figure",
          answer,
          at: await world.later(),
          bytes: 25_000,
        });
      }
      // Both publish before either Zotero sync brings the other's.
      await A.cycle();
      await B.cycle();
      await world.net.upload(A);
      await world.net.upload(B);
      assert.equal(livePictureItems(world).length, 2);
      await world.settle();
      await world.assertConverged();
      await world.assertPicturesEverywhere();
      const items = pictureItems(world);
      assert.equal(items.length, 2);
      const live = items.filter((item) => !item.deleted);
      assert.equal(live.length, 1, "a duplicate stayed");
      assert.equal(
        live[0].key,
        [...items].sort((a, b) => (a.key < b.key ? -1 : 1))[0].key,
        "the copy with the lowest key stays",
      );
      // Each computer uploaded its copy once.
      assert.equal(world.net.uploadsByTitle.get(items[0].title), 2);
    },
  );

  scenario(
    "P3. a deleted turn's picture is trashed after a week, and restoring a backup takes it back out of the trash without a new upload",
    { computers: ["A", "B"] },
    async (world) => {
      const { A, B } = world.computers;
      await world.newChat(A, [["q0", "a0"]]);
      await world.settle();
      await B.call("sendPicture", {
        key: await world.keyOf(B, "q0"),
        question: "fig",
        answer: "chart",
        at: await world.later(),
        bytes: 20_000,
      });
      await world.settle();
      const [item] = pictureItems(world);
      assert.equal(item.from, "B");
      await A.call("deleteTurn", { key: await world.keyOf(A, "q0"), index: 1 });
      await world.settle();
      await world.assertNowhere("fig");
      // Within the week it stays.
      await world.later(6 * DAY);
      await world.settle();
      assert.equal(livePictureItems(world).length, 1);
      // After it, its computer moves it to the trash.
      await world.later(2 * DAY);
      await world.settle();
      assert.equal(livePictureItems(world).length, 0);
      assert.equal(pictureItems(world).length, 1);
      // B kept the turn in a backup when the deletion arrived.
      const backups =
        await B.call<{ folder: string; reason: string }[]>("backups");
      assert.ok(backups.length > 0, "B made no backup");
      await world.later();
      await B.call("restoreBackup", { folder: backups[0].folder });
      await world.settle();
      await world.assertConverged();
      await world.assertEverywhere("fig");
      const pictures = await world.assertPicturesEverywhere();
      assert.equal(pictures.fig?.length, 1);
      assert.equal(livePictureItems(world).length, 1);
      assert.equal(pictureItems(world).length, 1, "a second item was made");
      assert.equal(world.net.uploadsByTitle.get(item.title), 1);
    },
  );

  scenario(
    "P4. a computer that was offline and continued the chat holds the picture back; after Keep it is everywhere",
    { computers: ["A", "B"] },
    async (world) => {
      const { A, B } = world.computers;
      const key = await world.newChat(A, [["q0", "a0"]]);
      await A.call("sendPicture", {
        key,
        question: "fig",
        answer: "chart",
        at: await world.later(),
        bytes: 20_000,
      });
      await world.settle();
      // B is offline: it continues the chat; A deletes it and syncs alone.
      await world.send(B, await world.keyOf(B, "q0"), "q2", "a2");
      await A.call("deleteChat", { key: await world.keyOf(A, "q0") });
      for (let day = 0; day < 9; day++) {
        await world.later(DAY);
        await world.net.round(A);
      }
      assert.equal(
        livePictureItems(world).length,
        1,
        "the picture went while B, which still has the chat, was offline",
      );
      // B comes back: the chat returns, asking; the user keeps it.
      await world.settle();
      await world.assertConverged();
      await world.assertPicturesEverywhere();
      assert.ok(
        await A.call("chatDeletedOn", { key: await world.keyOf(A, "q0") }),
      );
      await A.call("keepChat", { key: await world.keyOf(A, "q0") });
      await world.settle();
      await world.later(9 * DAY);
      await world.settle();
      await world.assertConverged();
      const pictures = await world.assertPicturesEverywhere();
      assert.equal(pictures.fig?.length, 1);
      assert.equal(livePictureItems(world).length, 1);
    },
  );

  scenario(
    "P5. this computer's old pictures file goes to the trash once its pictures are items",
    { computers: ["A", "B"] },
    async (world) => {
      const { A } = world.computers;
      const key = await world.newChat(A, [["q0", "a0"]]);
      await A.call("sendPicture", {
        key,
        question: "fig",
        answer: "chart",
        at: await world.later(),
        bytes: 10_000,
      });
      await world.settle();
      const legacy = await A.call<string>("makeLegacyFilesItem");
      await world.settle();
      const old = world.net
        .itemsTitled("[LLM for Zotero] Sync files – ")
        .find((item) => item.key === legacy);
      assert.ok(old?.deleted, "the old pictures file is still in the library");
      await world.assertPicturesEverywhere();
    },
  );

  scenario(
    "P6. a damaged picture on the server holds back only that picture",
    { computers: ["A", "B"] },
    async (world) => {
      const { A, B } = world.computers;
      const key = await world.newChat(A, [["q0", "a0"]]);
      await world.settle();
      await B.turnSyncOff();
      await A.call("sendPicture", {
        key,
        question: "fig",
        answer: "chart",
        at: await world.later(),
        bytes: 10_000,
      });
      await world.settle();
      world.net.corruptFile(livePictureItems(world)[0].key);
      // B's Zotero brings the damaged file before B's sync starts.
      await world.net.download(B);
      await B.turnSyncOn();
      await world.send(A, key, "q2", "a2");
      await world.settle();
      // The chat's words arrive; the picture waits, and nothing fails.
      await world.assertEverywhere("chart");
      await world.assertEverywhere("a2");
      const pictures = await B.call<Record<string, string[]>>("pictures");
      assert.notDeepEqual(
        pictures.fig,
        (await A.call<Record<string, string[]>>("pictures")).fig,
      );
    },
  );

  scenario(
    "P7. after the user trashes a computer's pictures parent, it publishes nothing and undoes nothing",
    { computers: ["A", "B"] },
    async (world) => {
      const { A } = world.computers;
      const key = await world.newChat(A, [["q0", "a0"]]);
      await A.call("sendPicture", {
        key,
        question: "fig",
        answer: "chart",
        at: await world.later(),
        bytes: 10_000,
      });
      await world.settle();
      await A.call("trashOwnPicturesParent");
      await A.call("sendPicture", {
        key,
        question: "fig 2",
        answer: "chart 2",
        at: await world.later(),
        bytes: 10_000,
      });
      // settle() fails if anything keeps changing.
      await world.settle();
      assert.equal(pictureItems(world).length, 1);
      await world.assertEverywhere("chart 2");
    },
  );

  scenario(
    "P8. an image an agent generated and saved to disk shows on the other computer, uploaded once",
    { computers: ["A", "B"] },
    async (world) => {
      const { A } = world.computers;
      const key = await world.newChat(A, [["q0", "a0"]]);
      await A.call("sendGeneratedImage", {
        key,
        question: "draw the pathway",
        answer: "here is the pathway diagram",
        at: await world.later(),
        bytes: 40_000,
      });
      await world.settle();
      await world.assertConverged();
      const pictures = await world.assertPicturesEverywhere();
      assert.equal(pictures["here is the pathway diagram"]?.length, 1);
      const items = livePictureItems(world);
      assert.equal(items.length, 1);
      assert.equal(world.net.uploadsByTitle.get(items[0].title), 1);
      // Nothing keeps changing once it has arrived (settle fails if so).
      await world.settle();
      assert.equal(world.net.uploadsByTitle.get(items[0].title), 1);
    },
  );

  scenario(
    "P9. a generated image kept when written outlives its original and the clean-up of unused files, on both computers",
    { computers: ["A", "B"] },
    async (world) => {
      const { A, B } = world.computers;
      const key = await world.newChat(A, [["q0", "a0"]]);
      const original = await A.call<string>("sendGeneratedImage", {
        key,
        question: "draw the cell cycle",
        answer: "here is the cell cycle",
        at: await world.later(),
        bytes: 30_000,
        kept: true,
      });
      // The agent's folder is emptied; the chat shows its own copy.
      await A.call("removeFile", { path: original });
      await world.settle();
      await world.assertConverged();
      const before = await world.assertPicturesEverywhere();
      assert.equal(before["here is the cell cycle"]?.length, 1);
      // Both computers still show the picture's own name, not the store's.
      for (const computer of [A, B]) {
        const captions =
          await computer.call<Record<string, string[]>>("pictureCaptions");
        assert.deepEqual(captions["here is the cell cycle"], [
          original.split("/").pop(),
        ]);
      }
      for (const computer of [A, B]) await computer.call("cleanUpFiles");
      assert.deepEqual(await world.assertPicturesEverywhere(), before);
      assert.equal(livePictureItems(world).length, 1);
    },
  );

  scenario(
    "P10. a file an older version uploaded, known only by its path, reaches the other computer",
    { computers: ["A", "B"] },
    async (world) => {
      const { A, B } = world.computers;
      const key = await world.newChat(A, [["q0", "a0"]]);
      await A.call("sendOldUpload", {
        key,
        question: "summarize the attached notes",
        answer: "the notes cover three methods",
        at: await world.later(),
        bytes: 20_000,
      });
      await world.settle();
      await world.assertConverged();
      const files = await world.assertPicturesEverywhere();
      assert.equal(files["summarize the attached notes"]?.length, 1);
      // B's copy is kept by B's chat.
      await B.call("cleanUpFiles");
      await world.assertPicturesEverywhere();
      assert.equal(livePictureItems(world).length, 1);
    },
  );

  scenario(
    "P12. a chat an older version trimmed: its set-aside turns and their pictures still travel and outlive the clean-up of unused files",
    { computers: ["A", "B"] },
    async (world) => {
      const { A, B } = world.computers;
      const key = await A.call<number>("createGlobalChat");
      const original = await A.call<string>("sendGeneratedImage", {
        key,
        question: "draw the old pathway",
        answer: "here is the old pathway",
        at: await world.later(),
        bytes: 30_000,
        kept: true,
      });
      await A.call("removeFile", { path: original });
      for (let i = 0; i < 3; i++) {
        await world.send(A, key, `q${i}`, `a${i}`);
      }
      // An older version kept only the newest 6 messages as rows: the
      // image's turn is set aside, so the chat still holds it.
      await A.call("trimLikeOlderVersion", { key, keep: 6 });
      // The next turn renews the chat's file records from its rows, which
      // no longer name the image.
      await world.send(A, key, "q3", "a3");
      assert.equal(await A.chatWith("here is the old pathway"), undefined);
      // The clean-up runs before A ever synced.
      await A.call("cleanUpFiles");
      await world.settle();
      assert.ok(await B.chatWith("here is the old pathway"));
      assert.ok(await B.chatWith("a2"));
      const onB = await B.call<Record<string, string[]>>("pictures");
      assert.equal(onB["here is the old pathway"]?.length, 1);
      const items = livePictureItems(world);
      assert.equal(items.length, 1, "the set-aside turn's image was lost");
      assert.equal(world.net.uploadsByTitle.get(items[0].title), 1);
      // B keeps every message; A's set-aside turn stays where it was.
      await B.call("cleanUpFiles");
      await world.settle();
      assert.ok(await B.chatWith("here is the old pathway"));
      assert.equal(livePictureItems(world).length, 1);
    },
  );

  scenario(
    "P11. an image over the 50 MB limit stays on its computer: the answer travels without it, and nothing waits for it",
    { computers: ["A", "B"] },
    async (world) => {
      const { A, B } = world.computers;
      const key = await world.newChat(A, [["q0", "a0"]]);
      await A.call("sendGeneratedImage", {
        key,
        question: "render the full-resolution map",
        answer: "here is the full map",
        at: await world.later(),
        bytes: 51 * 1024 * 1024,
        kept: true,
      });
      await world.settle();
      assert.ok(await B.chatWith("here is the full map"));
      const onB = await B.call<Record<string, string[]>>("pictures");
      assert.equal(onB["here is the full map"], undefined);
      assert.equal(livePictureItems(world).length, 0);
      // Quiet afterwards: settle fails if a cycle keeps changing things.
      await world.settle();
    },
  );
});
