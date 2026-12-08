/**
 * Helpers for writing sync scenarios: a set of computers with sync on, a
 * shared notion of "now", and the checks every scenario ends with.
 */
import assert from "node:assert/strict";
import {
  canonical,
  Network,
  type ChatSnapshot,
  type Computer,
} from "./network";

export const START = 1_700_000_000_000;
const MINUTE = 60_000;

export class World {
  readonly net: Network;
  readonly computers: Record<string, Computer> = {};
  now = START;

  private constructor(seed: number) {
    this.net = new Network(seed);
  }

  /** Computers by name, each signed in to the same Zotero account, sync on. */
  static async create(
    names: string[],
    options: {
      seed?: number;
      syncOn?: boolean;
      /** Computers whose Zotero downloads files only as needed. */
      onDemand?: string[];
    } = {},
  ): Promise<World> {
    const world = new World(options.seed ?? 1);
    const started = await Promise.all(
      names.map((name) =>
        world.net.addComputer(name, {
          downloadMode: options.onDemand?.includes(name)
            ? "on-demand"
            : "always",
        }),
      ),
    );
    started.forEach((computer) => (world.computers[computer.name] = computer));
    await world.net.setTime(world.now);
    for (const computer of started) await world.net.zoteroSync(computer);
    if (options.syncOn !== false) {
      for (const computer of started) {
        await computer.turnSyncOn();
        await world.net.round(computer);
      }
    }
    return world;
  }

  /** Moves time on by some minutes on every computer. */
  async later(minutes = 1): Promise<number> {
    this.now += minutes * MINUTE;
    await this.net.setTime(this.now);
    return this.now;
  }

  /** A new chat on one computer with some turns; returns its local key. */
  async newChat(
    computer: Computer,
    turns: [question: string, answer: string][],
  ): Promise<number> {
    const key = await computer.call<number>("createGlobalChat");
    for (const [question, answer] of turns) {
      await this.send(computer, key, question, answer);
    }
    return key;
  }

  async send(
    computer: Computer,
    key: number,
    question: string,
    answer: string,
  ): Promise<void> {
    const at = await this.later();
    await computer.call("sendTurn", { key, question, answer, at });
  }

  /** The local key of the chat holding this text on that computer. */
  async keyOf(computer: Computer, text: string): Promise<number> {
    const chat = await computer.chatWith(text);
    assert.ok(chat, `${computer.name} has no chat with "${text}"`);
    return chat.key;
  }

  async settle(): Promise<number> {
    return this.net.settle();
  }

  /** Every computer holds the same chats, messages, order and titles. */
  async assertConverged(): Promise<ChatSnapshot[]> {
    const names = Object.keys(this.computers);
    const views = await Promise.all(
      names.map(async (name) => ({
        name,
        chats: (await this.computers[name].chats()).map((chat) =>
          canonical(chat),
        ),
      })),
    );
    if (process.env.SYNC_VERBOSE) {
      for (const view of views) {
        console.log(`    ${view.name}:`);
        for (const chat of view.chats) console.log(`      ${chat}`);
      }
    }
    for (const view of views.slice(1)) {
      assert.deepEqual(
        view.chats,
        views[0].chats,
        `${view.name} differs from ${views[0].name}`,
      );
    }
    return this.computers[names[0]].chats();
  }

  /** Every computer has a message with this text (in some chat). */
  async assertEverywhere(text: string): Promise<void> {
    for (const computer of Object.values(this.computers)) {
      assert.ok(
        await computer.chatWith(text),
        `"${text}" is missing on ${computer.name}`,
      );
    }
  }

  /**
   * Every computer shows the same pictures in the same messages, each with
   * its bytes here. Returns them (message text → picture hashes).
   */
  async assertPicturesEverywhere(): Promise<Record<string, string[]>> {
    const names = Object.keys(this.computers);
    const views = await Promise.all(
      names.map((name) =>
        this.computers[name].call<Record<string, string[]>>("pictures"),
      ),
    );
    for (const [index, view] of views.entries()) {
      for (const [text, hashes] of Object.entries(view)) {
        assert.ok(
          !hashes.includes("missing"),
          `${names[index]} lacks the picture of "${text}"`,
        );
      }
      assert.deepEqual(
        view,
        views[0],
        `${names[index]}'s pictures differ from ${names[0]}'s`,
      );
    }
    return views[0];
  }

  /** No computer has a message with this text. */
  async assertNowhere(text: string): Promise<void> {
    for (const computer of Object.values(this.computers)) {
      assert.equal(
        await computer.chatWith(text),
        undefined,
        `"${text}" is still on ${computer.name}`,
      );
    }
  }

  async stop(): Promise<void> {
    await this.net.stop();
  }
}
