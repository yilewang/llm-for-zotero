import {
  UPSTREAM_GLOBAL_CONVERSATION_KEY_BASE,
  UPSTREAM_PAPER_CONVERSATION_KEY_BASE,
} from "../../src/shared/conversationKeySpace";
import { initUsageStore } from "../../src/utils/usageStore";

/** A made-up year of use, written straight into the test profile. */
export type RecapYear = {
  year: number;
  questions: number;
  paperIDs: number[];
  cleanup: () => Promise<void>;
};

const MODELS: Array<[string, string, number]> = [
  ["opus", "claude-code", 30000],
  ["gpt-5.4", "codex", 16000],
  ["gemini-3-pro", "antigravity", 18000],
  ["deepseek-v3", "chat", 8000],
  ["claude-opus-4-8", "agent", 24000],
];

const TITLES = [
  ["Place cells across weeks", "Moreau", "2021"],
  ["Attention as inference", "Whitcombe", "2020"],
  ["Representational drift in posterior parietal cortex", "Okafor", "2022"],
  ["Remapping without a map", "Lindqvist", "2019"],
];
const WAITING = [
  ["A stable code for a changing brain", "Adeyemi", "2025"],
  ["What grid cells forget", "Castellanos", "2024"],
  ["Sleep, replay and the cost of remembering", "Hofmann", "2025"],
];

const PAPER_CHAT = UPSTREAM_PAPER_CONVERSATION_KEY_BASE + 77000;
const LIBRARY_CHAT = UPSTREAM_GLOBAL_CONVERSATION_KEY_BASE + 77000;
const JOURNAL = "workflow-recap-";

const db = () => (Zotero as any).DB;

async function addPaper(
  [title, author, year]: string[],
  added: Date,
  collection: number | null,
): Promise<Zotero.Item> {
  const item = new Zotero.Item("journalArticle");
  item.setField("title", title);
  item.setField("date", year);
  item.setCreators([
    { creatorType: "author", firstName: "", lastName: author } as any,
  ]);
  item.setField("dateAdded" as any, sqlDate(added));
  if (collection) item.setCollections([collection]);
  await item.saveTx();
  return item;
}

const sqlDate = (date: Date) =>
  date.toISOString().slice(0, 19).replace("T", " ");

export async function seedRecapYear(options: {
  year: number;
  questions: number;
  /** Papers added to the library besides the ones asked about. */
  added?: number;
  highlights?: number;
  agentWork?: Record<string, number>;
}): Promise<RecapYear> {
  const { year, questions } = options;
  await initUsageStore();
  let seed = 11;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const created: Zotero.Item[] = [];
  const collections: Zotero.Collection[] = [];
  for (const name of ["Memory and place", "Attention"]) {
    const collection = new Zotero.Collection();
    collection.name = name;
    (collection as any).libraryID = Zotero.Libraries.userLibraryID;
    await collection.saveTx();
    collections.push(collection);
  }
  const papers: Zotero.Item[] = [];
  for (const [i, words] of TITLES.entries())
    papers.push(
      await addPaper(
        words,
        new Date(year, i * 2, 3, 12),
        collections[i === 1 ? 1 : 0].id,
      ),
    );
  created.push(...papers);
  for (let i = 0; i < (options.added || 0); i++) {
    const words = WAITING[i] || [`Unread paper ${i}`, "Someone", String(year)];
    created.push(
      await addPaper(
        words,
        new Date(year, i % 12, 5 + (i % 20), 12),
        i < 3 ? collections[0].id : null,
      ),
    );
  }
  for (const item of created.slice(papers.length, papers.length + 3)) {
    const file = new Zotero.Item("attachment");
    file.parentID = item.id;
    (file as any).attachmentLinkMode =
      Zotero.Attachments.LINK_MODE_IMPORTED_FILE;
    file.attachmentContentType = "application/pdf";
    (file as any).attachmentPath = "storage:recap.pdf";
    await file.saveTx();
  }

  const rows: unknown[][] = [];
  for (let i = 0; i < questions; i++) {
    const day = Math.floor(Math.pow(random(), 0.8) * 340) + 10;
    const hour = Math.min(23, Math.floor(8 + (random() + random()) * 8));
    const at = new Date(year, 0, day, hour, Math.floor(random() * 60));
    const early = at.getMonth() < 8;
    const pick = random();
    const model =
      MODELS[
        early
          ? pick < 0.6
            ? 1
            : pick < 0.8
              ? 2
              : pick < 0.9
                ? 3
                : 0
          : pick < 0.65
            ? 0
            : pick < 0.8
              ? 1
              : pick < 0.9
                ? 4
                : 2
      ];
    const paper =
      random() < 0.75 ? papers[Math.floor(random() ** 2 * 4)] : null;
    const chat = Math.floor(random() ** 3 * 30);
    const tokens = Math.round(model[2] * (0.5 + random()));
    const wrote = Math.round(tokens * 0.06);
    rows.push([
      at.getTime(),
      `${year}-01-01`,
      paper ? "paper" : "library",
      (paper ? PAPER_CHAT : LIBRARY_CHAT) + chat,
      paper?.id ?? null,
      model[0],
      model[1],
      tokens - wrote,
      wrote,
      tokens,
    ]);
  }
  await db().executeTransaction(async () => {
    for (const row of rows)
      await db().queryAsync(
        `INSERT INTO llm_for_zotero_usage_events
          (timestamp, local_date, mode, conversation_key, paper_item_id, model,
           runtime, prompt_tokens, completion_tokens, total_tokens)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        row,
      );
    const first = new Date(year, 0, 9, 21, 42).getTime();
    for (const [role, text, at, model] of [
      [
        "user",
        "If place cells drift every week, how does the animal still know where it is?",
        first,
        null,
      ],
      ["assistant", "It reads the whole population.", first + 9000, "gpt-5.4"],
    ])
      await db().queryAsync(
        `INSERT INTO llm_for_zotero_chat_messages
          (conversation_key, role, text, timestamp, model_name)
         VALUES (?, ?, ?, ?, ?)`,
        [LIBRARY_CHAT, role, text, at, model],
      );
    let action = 0;
    for (const [operation, count] of Object.entries(options.agentWork || {})) {
      const id = `${JOURNAL}${action++}`;
      const at = new Date(year, 9, 4).getTime();
      await db().queryAsync(
        `INSERT INTO llm_for_zotero_agent_journal_actions_v2
          (action_id, run_id, conversation_key, tool_name, description, effect,
           reversibility, status, affected_count, created_at, updated_at)
         VALUES (?, ?, ?, 'workflow', '', 'write', 'full', 'applied', ?, ?, ?)`,
        [id, id, LIBRARY_CHAT, count, at, at],
      );
      const steps = operation === "create_note" ? count : 1;
      for (let i = 0; i < steps; i++)
        await db().queryAsync(
          `INSERT INTO llm_for_zotero_agent_journal_steps_v2
            (step_id, action_id, sequence_no, operation, forward_json,
             reversibility, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, '{}', 'full', 'applied', ?, ?)`,
          [`${id}-${i}`, id, i, operation, at, at],
        );
    }
  });

  if (options.highlights) {
    const file = new Zotero.Item("attachment");
    file.parentID = papers[0].id;
    (file as any).attachmentLinkMode =
      Zotero.Attachments.LINK_MODE_IMPORTED_FILE;
    file.attachmentContentType = "application/pdf";
    (file as any).attachmentPath = "storage:recap.pdf";
    await file.saveTx();
    const colors = ["#ffd400", "#5fb236", "#2ea8e5", "#ff6666", "#a28ae5"];
    await db().executeTransaction(async () => {
      for (let i = 0; i < options.highlights!; i++) {
        const mark = new Zotero.Item("annotation");
        (mark as any).libraryID = file.libraryID;
        mark.parentID = file.id;
        (mark as any).annotationType = "highlight";
        (mark as any).annotationText = "words";
        (mark as any).annotationColor =
          colors[Math.floor(random() ** 2 * colors.length)];
        (mark as any).annotationSortIndex =
          `00000|${String(i).padStart(6, "0")}|00000`;
        (mark as any).annotationPosition = JSON.stringify({
          pageIndex: 0,
          rects: [[0, 0, 1, 1]],
        });
        mark.setField("dateAdded" as any, sqlDate(new Date(year, 5, 6)));
        await mark.save();
      }
    });
  }

  return {
    year,
    questions,
    paperIDs: papers.map((paper) => paper.id),
    async cleanup() {
      const [from, to] = [year, year + 1].map((y) =>
        new Date(y, 0, 1).getTime(),
      );
      await db().queryAsync(
        "DELETE FROM llm_for_zotero_usage_events WHERE timestamp >= ? AND timestamp < ?",
        [from, to],
      );
      await db().queryAsync(
        "DELETE FROM llm_for_zotero_chat_messages WHERE conversation_key = ? AND timestamp < ?",
        [LIBRARY_CHAT, to],
      );
      for (const table of ["steps", "actions"])
        await db().queryAsync(
          `DELETE FROM llm_for_zotero_agent_journal_${table}_v2 WHERE action_id LIKE ?`,
          [`${JOURNAL}%`],
        );
      await Zotero.Items.erase(created.map((item) => item.id));
      for (const collection of collections) await collection.eraseTx();
    },
  };
}
