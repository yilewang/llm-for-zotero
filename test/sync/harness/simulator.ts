/**
 * The random simulator (step1-harness-design.md, section 5).
 *
 * From a seed it builds a random history on 3 to 5 computers: turns, edits,
 * deletions, renames, sync cycles, staggered downloads, sync turned off and
 * on, and crashes. Then everything settles, and two checks run:
 *
 * 1. every computer holds the same chats (messages, order, titles);
 * 2. every message the user did not delete or replace is on every computer.
 *
 * Steps that show a known fault of the next-stage plan are left out until
 * the step that fixes it lands (see KNOWN_FAULTS).
 */
import { World } from "./world";
import type { Computer } from "./network";

/** Kinds of step left out because they show a fault a plan step fixes. */
export const KNOWN_FAULTS = {
  /** A retry changes a message's identity (step 3.2). */
  retries: "3.2",
  /** A chat deleted while sync is off is never sent (step 3.3). */
  deleteChatWhileOff: "3.3",
  /** The 200-message trim travels as a deletion (step 3.3); chats stay short. */
  longChats: "3.3",
} as const;

export function seededRandom(seed: number): () => number {
  let state = seed >>> 0 || 1;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type Step =
  | { kind: "newChat"; on: string }
  | { kind: "send"; on: string; chat: number }
  | { kind: "edit"; on: string; chat: number }
  | { kind: "deleteTurn"; on: string; chat: number; turn: number }
  | { kind: "deleteChat"; on: string; chat: number }
  | { kind: "rename"; on: string; chat: number }
  | { kind: "round"; on: string }
  | { kind: "partial"; on: string; from: string }
  | { kind: "syncOff"; on: string }
  | { kind: "syncOn"; on: string }
  | { kind: "crash"; on: string; after: number }
  | { kind: "later"; minutes: number };

/** A random history: computer names and steps. */
export function randomHistory(
  seed: number,
  length = 30,
): {
  computers: string[];
  steps: Step[];
} {
  const random = seededRandom(seed);
  const pick = <T>(items: readonly T[]): T =>
    items[Math.floor(random() * items.length)];
  const count = 3 + Math.floor(random() * 3);
  const computers = ["A", "B", "C", "D", "E"].slice(0, count);
  const steps: Step[] = [{ kind: "newChat", on: pick(computers) }];
  const weights: [Step["kind"], number][] = [
    ["send", 30],
    ["round", 25],
    ["partial", 8],
    ["newChat", 5],
    ["edit", 5],
    ["deleteTurn", 6],
    ["deleteChat", 3],
    ["rename", 4],
    ["syncOff", 3],
    ["syncOn", 4],
    ["crash", 2],
    ["later", 5],
  ];
  const total = weights.reduce((sum, [, w]) => sum + w, 0);
  for (let i = 1; i < length; i++) {
    let roll = random() * total;
    let kind: Step["kind"] = "send";
    for (const [k, w] of weights) {
      if ((roll -= w) < 0) {
        kind = k;
        break;
      }
    }
    const on = pick(computers);
    // Chats are named by their order of creation in the history.
    const chat = Math.floor(random() * 4);
    switch (kind) {
      case "send":
      case "edit":
      case "deleteChat":
      case "rename":
        steps.push({ kind, on, chat });
        break;
      case "deleteTurn":
        steps.push({ kind, on, chat, turn: Math.floor(random() * 4) });
        break;
      case "partial":
        steps.push({ kind, on, from: pick(computers.filter((c) => c !== on)) });
        break;
      case "crash":
        steps.push({ kind, on, after: Math.floor(random() * 4) });
        break;
      case "later":
        steps.push({ kind, minutes: 1 + Math.floor(random() * 600) });
        break;
      default:
        steps.push({ kind, on } as Step);
    }
  }
  return { computers, steps };
}

/** What the user did, to check the result against. */
class Ledger {
  /** Texts the user wrote or got as answers, still meant to exist. */
  readonly live = new Set<string>();
  /** Texts the user deleted or replaced. */
  readonly gone = new Set<string>();
  add(...texts: string[]): void {
    for (const text of texts) this.live.add(text);
  }
  remove(...texts: string[]): void {
    for (const text of texts) {
      this.live.delete(text);
      this.gone.add(text);
    }
  }
}

export type RunResult = {
  seed: number;
  ok: boolean;
  /** The step that failed, or "settle"/"check 1"/"check 2". */
  where?: string;
  message?: string;
  steps: Step[];
  computers: string[];
  ms: number;
};

/** Texts of one chat on one computer, by its first message's text. */
async function chatByName(computer: Computer, name: string) {
  return (await computer.chats()).find((chat) =>
    chat.messages.some((m) => m.endsWith(`: ${name}`)),
  );
}

const textOf = (message: string) => message.slice(message.indexOf(": ") + 2);

/**
 * Runs a history. Steps that do not apply where they land (a chat this
 * computer does not have yet, a turn that is not there) are skipped, so any
 * subset of a history is still a valid history (used for shrinking).
 */
export async function runHistory(
  seed: number,
  history: { computers: string[]; steps: Step[] },
): Promise<RunResult> {
  const started = Date.now();
  const world = await World.create(history.computers, { seed });
  const ledger = new Ledger();
  /** The first question of each chat, by creation order. */
  const chatNames: string[] = [];
  let n = 0;
  const result = (extra: Partial<RunResult>): RunResult => ({
    seed,
    ok: false,
    steps: history.steps,
    computers: history.computers,
    ms: Date.now() - started,
    ...extra,
  });
  try {
    for (const [index, step] of history.steps.entries()) {
      const where = `step ${index} ${JSON.stringify(step)}`;
      try {
        if (step.kind === "later") {
          await world.later(step.minutes);
          continue;
        }
        const computer = world.computers[step.on];
        if (!computer.running) await computer.restart();
        const name = "chat" in step ? chatNames[step.chat] : undefined;
        const chat = name ? await chatByName(computer, name) : undefined;
        switch (step.kind) {
          case "newChat": {
            const q = `q${++n}`;
            const a = `a${n}`;
            await world.newChat(computer, [[q, a]]);
            chatNames.push(q);
            ledger.add(q, a);
            break;
          }
          case "send": {
            if (!chat) break;
            const q = `q${++n}`;
            const a = `a${n}`;
            await world.send(computer, chat.key, q, a);
            ledger.add(q, a);
            break;
          }
          case "edit": {
            if (!chat || chat.messages.length < 2) break;
            const [lastQ, lastA] = chat.messages.slice(-2).map(textOf);
            const q = `q${++n}e`;
            const a = `a${n}e`;
            await world.later();
            await computer.call("editLastQuestion", {
              key: chat.key,
              question: q,
              answer: a,
            });
            ledger.remove(lastQ, lastA);
            ledger.add(q, a);
            break;
          }
          case "deleteTurn": {
            if (!chat) break;
            const turns = chat.messages.length / 2;
            // The first turn names the chat; it stays.
            if (step.turn < 1 || step.turn >= turns) break;
            const [q, a] = chat.messages
              .slice(step.turn * 2, step.turn * 2 + 2)
              .map(textOf);
            await computer.call("deleteTurn", {
              key: chat.key,
              index: step.turn,
            });
            ledger.remove(q, a);
            break;
          }
          case "deleteChat": {
            if (!chat) break;
            if (!computer.syncOn && KNOWN_FAULTS.deleteChatWhileOff) break;
            await computer.call("deleteChat", { key: chat.key });
            ledger.remove(...chat.messages.map(textOf));
            break;
          }
          case "rename": {
            if (!chat) break;
            await world.later();
            await computer.call("renameChat", {
              key: chat.key,
              title: `title ${++n}`,
            });
            break;
          }
          case "round":
            await world.net.round(computer);
            break;
          case "partial":
            await world.net.download(computer, { from: [step.from] });
            if (computer.syncOn) await computer.cycle();
            await world.net.upload(computer);
            break;
          case "syncOff":
            if (computer.syncOn) await computer.turnSyncOff();
            break;
          case "syncOn":
            if (!computer.syncOn) await computer.turnSyncOn();
            break;
          case "crash": {
            if (!computer.syncOn) break;
            await world.net.zoteroSync(computer);
            await computer.call("crashAt", {
              pattern:
                "INSERT INTO llm_for_zotero_chat_messages|UPDATE llm_for_zotero_sync",
              after: step.after,
            });
            try {
              await computer.cycle();
            } catch {
              // It stopped, as asked.
            }
            await computer.restart();
            break;
          }
        }
      } catch (err) {
        return result({
          where,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }
    // Everyone back on, everything settles.
    for (const computer of Object.values(world.computers)) {
      if (!computer.running) await computer.restart();
      if (!computer.syncOn) await computer.turnSyncOn();
    }
    try {
      await world.settle();
    } catch (err) {
      return result({
        where: "settle",
        message: err instanceof Error ? err.message : String(err),
      });
    }
    try {
      await world.assertConverged();
    } catch (err) {
      return result({
        where: "check 1 (same everywhere)",
        message: (err as Error).message,
      });
    }
    // A deleted chat continued elsewhere comes back with its old turns
    // (an edit beats a delete), so only texts never deleted are required.
    const present = new Set(
      (await Object.values(world.computers)[0].chats()).flatMap((chat) =>
        chat.messages.map(textOf),
      ),
    );
    const lost = [...ledger.live].filter((text) => !present.has(text));
    if (lost.length) {
      return result({
        where: "check 2 (nothing lost)",
        message: `lost without a delete: ${lost.join(", ")}`,
      });
    }
    return result({ ok: true });
  } finally {
    await world.stop();
  }
}

/** Removes steps one at a time while the run still fails the same way. */
export async function shrink(failed: RunResult): Promise<RunResult> {
  let best = failed;
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = best.steps.length - 1; i >= 1; i--) {
      const steps = best.steps.filter((_, j) => j !== i);
      const again = await runHistory(best.seed, {
        computers: best.computers,
        steps,
      });
      if (
        !again.ok &&
        again.where?.split(" ")[0] === best.where?.split(" ")[0]
      ) {
        best = again;
        changed = true;
      }
    }
  }
  return best;
}
