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
    "K3. a skill's scripts survive an update and keep execute permissions on Unix",
    { computers: ["A", "B"] },
    async (world) => {
      const { A, B } = world.computers;
      const start = realNow() - 120_000;
      const windows = process.platform === "win32";
      const scripts = {
        "scripts/run.sh": { text: "#!/bin/sh\necho run", at: start },
        "scripts/helper": { text: "echo help", at: start },
      };
      async function checkScripts(executables: string[]) {
        for (const [file, { text }] of Object.entries(scripts)) {
          assert.equal(
            await B.call("readSkill", { name: "my-skill", file }),
            text,
          );
        }
        assert.deepEqual(
          await B.call("skillExecutables", { name: "my-skill" }),
          windows ? [] : executables,
        );
      }
      await A.call("writeSkill", {
        name: "my-skill",
        files: {
          "SKILL.md": { text: "---\nname: my-skill\n---\nRun it.", at: start },
          ...scripts,
          "notes.txt": { text: "plain", at: start },
        },
      });
      await world.settle();
      // On Unix only the new script ("#!") is made executable. Windows
      // keeps the bytes but has no Unix execute bit to set or preserve.
      await checkScripts(["scripts/run.sh"]);
      if (!windows) {
        await B.call("setSkillFileExecutable", {
          name: "my-skill",
          file: "scripts/helper",
          executable: true,
        });
      }
      // A edits SKILL.md, and the whole folder is replaced on B.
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
      await checkScripts(["scripts/helper", "scripts/run.sh"]);
    },
  );
});
