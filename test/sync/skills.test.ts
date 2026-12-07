import { strict as assert } from "node:assert";
import { scenario } from "./harness/scenario";

/**
 * Real time, as the file system keeps it: a folder gets its change time
 * from the real clock when a file is added, so file times given to a
 * skill are real times too (the computers' own clock is a test clock).
 */
function realNow(): number {
  return Math.floor((performance.timeOrigin + performance.now()) / 1000) * 1000;
}

describe("sync skills", function () {
  this.timeout(120_000);

  scenario(
    "K1. an edit to any file of a skill dates the skill, not only an edit to SKILL.md",
    { computers: ["A"] },
    async (world) => {
      const { A } = world.computers;
      const early = realNow() - 120_000;
      const late = realNow() + 60_000;
      await A.call("writeSkill", {
        name: "my-skill",
        files: {
          "SKILL.md": { text: "---\nname: my-skill\n---\nDo it.", at: early },
          "scripts/run.py": { text: "print('newer')", at: late },
        },
      });
      const changedAt = await A.call<Record<string, number>>("skillChangedAt");
      assert.ok(
        changedAt["my-skill"] >= late,
        `dated ${changedAt["my-skill"]}, the script changed at ${late}`,
      );
    },
  );

  scenario(
    "K2. a later edit to a skill's script beats an earlier edit to its SKILL.md made at once elsewhere",
    { computers: ["A", "B"] },
    async (world) => {
      const { A, B } = world.computers;
      const start = realNow() - 120_000;
      await A.call("writeSkill", {
        name: "my-skill",
        files: {
          "SKILL.md": { text: "---\nname: my-skill\n---\nDo it.", at: start },
          "scripts/run.py": { text: "print('first')", at: start },
        },
      });
      await world.settle();
      assert.equal(
        await B.call("readSkill", { name: "my-skill", file: "SKILL.md" }),
        "---\nname: my-skill\n---\nDo it.",
      );
      // At once: B edits SKILL.md, then A edits only the script, later.
      const earlier = realNow() + 60_000;
      const later = earlier + 60_000;
      await B.call("writeSkill", {
        name: "my-skill",
        files: {
          "SKILL.md": {
            text: "---\nname: my-skill\n---\nDo it on B.",
            at: earlier,
          },
        },
      });
      await A.call("writeSkill", {
        name: "my-skill",
        files: { "scripts/run.py": { text: "print('later')", at: later } },
      });
      await world.settle();
      for (const computer of [A, B]) {
        assert.equal(
          await computer.call("readSkill", {
            name: "my-skill",
            file: "scripts/run.py",
          }),
          "print('later')",
          `${computer.name} keeps the later edit active`,
        );
      }
    },
  );

  scenario(
    "K3. a skill's scripts arrive executable, and an update keeps a helper's execute permission",
    { computers: ["A", "B"] },
    async (world) => {
      const { A, B } = world.computers;
      const start = realNow() - 120_000;
      await A.call("writeSkill", {
        name: "my-skill",
        files: {
          "SKILL.md": { text: "---\nname: my-skill\n---\nRun it.", at: start },
          "scripts/run.sh": { text: "#!/bin/sh\necho run", at: start },
          "scripts/helper": { text: "echo help", at: start },
          "notes.txt": { text: "plain", at: start },
        },
      });
      await world.settle();
      // A script ("#!") new to B is made executable; other files are not.
      assert.deepEqual(await B.call("skillExecutables", { name: "my-skill" }), [
        "scripts/run.sh",
      ]);
      // B makes the helper executable by hand; then A edits SKILL.md, and
      // the whole folder is replaced on B.
      await B.call("setSkillFileExecutable", {
        name: "my-skill",
        file: "scripts/helper",
        executable: true,
      });
      await A.call("writeSkill", {
        name: "my-skill",
        files: {
          "SKILL.md": {
            text: "---\nname: my-skill\n---\nRun it again.",
            at: realNow() + 60_000,
          },
        },
      });
      await world.settle();
      assert.equal(
        await B.call("readSkill", { name: "my-skill", file: "SKILL.md" }),
        "---\nname: my-skill\n---\nRun it again.",
      );
      assert.deepEqual(await B.call("skillExecutables", { name: "my-skill" }), [
        "scripts/helper",
        "scripts/run.sh",
      ]);
    },
  );
});
