import { assert } from "chai";
import { AGENT_PERSONA_INSTRUCTIONS } from "../src/agent/model/agentPersona";
import { RESEARCH_RESPONSE_FORMAT_GUIDANCE } from "../src/shared/instructionContracts";
import { prepareChatRequest } from "../src/utils/llmClient";
import {
  getCanonicalSkillDir,
  getCanonicalSkillFilePath,
} from "../src/agent/skills/nativeSkillPaths";
import type {
  RuntimePromptParityInput,
  RuntimePromptParityResult,
  WorkflowTestApi,
  WorkflowTestFixture,
} from "../src/modules/contextPanel/workflowTestTypes";

/**
 * What the model sees, compared across runtimes (docs: the runtime parity
 * plan). The original agent is the reference; Claude Code, Antigravity and
 * Codex each declare, block by block, what they send
 * (agent/context/turnPromptBlocks.ts). For the same turns this checks that
 * every block a runtime declares `send` is in what its own prompt assembly
 * sends, that the blocks it shares with the original agent carry the same
 * text, and that no declared block silently renders nothing.
 *
 * The turns are the ones earlier fixes were about: a quote from a model
 * reply with a question attached (#586, #587), quotes from two papers, an
 * open note with a note-edit quote, custom instructions, a selected
 * collection, a clarification, a side chat, a raw-PDF turn and a single-paper
 * chat.
 */
describe("workflow: runtime prompt parity", function () {
  this.timeout(120000);

  let api: WorkflowTestApi;
  let paperA: WorkflowTestFixture;
  let paperB: WorkflowTestFixture;
  const results = new Map<string, RuntimePromptParityResult>();

  const RUNTIMES = ["claude_code", "antigravity", "codex"] as const;

  async function render(
    name: string,
    input: RuntimePromptParityInput,
  ): Promise<RuntimePromptParityResult> {
    const result = await api.renderRuntimePromptParity(input);
    results.set(name, result);
    return result;
  }

  function paperRef(fixture: WorkflowTestFixture, title: string) {
    return {
      itemId: fixture.parentItemId,
      contextItemId: fixture.pdfAttachmentId,
      title,
      libraryID: Zotero.Libraries.userLibraryID,
    };
  }

  /** Every block a runtime sends is in what its transport sends. */
  function assertDeclaredBlocksSent(result: RuntimePromptParityResult) {
    for (const system of RUNTIMES) {
      const runtime = result.runtimes[system];
      for (const [id, text] of Object.entries(runtime.blocks)) {
        if (!text) continue;
        const delivery = runtime.deliveries[id];
        const target =
          delivery.placement === "standing" ? runtime.standing : runtime.turn;
        assert.include(
          target,
          text,
          `${system} declares ${id} as ${delivery.placement} but does not send it`,
        );
      }
    }
  }

  /** A block shared with the original agent carries the same text. */
  function assertSharedWithNative(
    result: RuntimePromptParityResult,
    ids: readonly string[],
  ) {
    for (const system of RUNTIMES) {
      for (const id of ids) {
        const text = result.runtimes[system].blocks[id];
        if (!text) continue;
        const native =
          id === "customInstructions" ||
          id === "userMemory" ||
          id === "skillInventory"
            ? result.native.system
            : result.native.turn;
        assert.include(
          native,
          text,
          `${system}'s ${id} differs from the original agent's`,
        );
      }
    }
  }

  before(async function () {
    api = (Zotero as any).LLMForZotero.api.workflowTest as WorkflowTestApi;
    await api.reset();
    paperA = await api.createPaperWithPdfFixture({
      title: "Parity Paper Alpha",
      pages: ["Alpha studies attention in transformers."],
      creators: ["Alpha"],
      date: "2021",
    });
    paperB = await api.createPaperWithPdfFixture({
      title: "Parity Paper Beta",
      pages: ["Beta studies recurrence in language models."],
      creators: ["Beta"],
      date: "2022",
    });
  });

  after(async function () {
    if (paperA) await api.cleanupFixture(paperA);
    if (paperB) await api.cleanupFixture(paperB);
    await api.reset();
  });

  it("every block a runtime sends has a renderer, and every block has a decision", async function () {
    const result = await render("plain", {
      userText: "Hello.",
      conversationKind: "global",
    });
    for (const system of RUNTIMES) {
      const deliveries = result.runtimes[system].deliveries;
      assert.sameMembers(
        Object.keys(deliveries),
        [...result.textBlockIds, ...result.transportBlockIds],
        system,
      );
      for (const id of result.textBlockIds) {
        const delivery = deliveries[id];
        if (delivery.kind === "send") {
          assert.isTrue(
            delivery.rendered,
            `${system} sends ${id}, which has no renderer for external runtimes`,
          );
        }
      }
    }
    assertDeclaredBlocksSent(result);
  });

  it("delivers the same presentation guidance once across runtimes", async function () {
    const prompt = "How does smoothing affect a changing signal?";
    const result = await render("presentation", {
      userText: prompt,
      conversationKind: "global",
    });
    // Codex receives the panel's system message, outside the turn blocks.
    const codex = prepareChatRequest({
      prompt,
      authMode: "codex_app_server",
      model: "gpt-5",
      apiKey: "unused",
    });
    const system = codex.messages.find((message) => message.role === "system");
    for (const [name, text] of Object.entries({
      agent: result.native.system,
      claude_code: result.runtimes.claude_code.standing,
      antigravity: result.runtimes.antigravity.standing,
      codex: String(system?.content),
    })) {
      assert.equal(
        text.split(RESEARCH_RESPONSE_FORMAT_GUIDANCE).length,
        2,
        name,
      );
    }
  });

  it("a quote from a model reply reaches every runtime with its question (#586, #587)", async function () {
    const quote = "Attention lets every token weigh every other token.";
    const question = "Why every other token?";
    const result = await render("modelQuote", {
      userText: question,
      conversationKind: "global",
      selectedTextContexts: [
        { text: quote, source: "model", userQuery: question },
      ],
    });
    for (const system of RUNTIMES) {
      const turn = result.runtimes[system].turn;
      assert.include(turn, quote, system);
      assert.include(turn, `Question about this text:\n${question}`, system);
      assert.include(
        turn,
        "Answer the question attached to each selected text above.",
        system,
      );
    }
    assertDeclaredBlocksSent(result);
    assertSharedWithNative(result, ["visibleTurnContext", "turnMaterial"]);
  });

  it("quotes from two papers keep their paper and source labels in every runtime", async function () {
    const result = await render("twoPapers", {
      userText: "Compare these two claims.",
      conversationKind: "global",
      selectedTextContexts: [
        {
          text: "Alpha studies attention in transformers.",
          source: "pdf",
          paperContext: paperRef(paperA, "Parity Paper Alpha"),
          contextItemId: paperA.pdfAttachmentId,
        },
        {
          text: "Beta studies recurrence in language models.",
          source: "pdf",
          paperContext: paperRef(paperB, "Parity Paper Beta"),
          contextItemId: paperB.pdfAttachmentId,
        },
      ],
    });
    for (const system of RUNTIMES) {
      const turn = result.runtimes[system].turn;
      assert.include(turn, "paper=Parity Paper Alpha", system);
      assert.include(turn, "paper=Parity Paper Beta", system);
      assert.match(turn, /source_label=/, system);
      assert.include(turn, "Compare these two claims.", system);
    }
    assertDeclaredBlocksSent(result);
    assertSharedWithNative(result, ["visibleTurnContext", "turnMaterial"]);
  });

  it("an open note's text and a note-edit quote's identity reach every runtime", async function () {
    const noteText = "Draft: transformers replace recurrence with attention.";
    const result = await render("noteEdit", {
      userText: "Tighten this sentence.",
      conversationKind: "global",
      activeNoteContext: {
        noteId: 424242,
        title: "Parity note",
        noteKind: "standalone",
        noteText,
      },
      selectedTextContexts: [
        {
          text: "transformers replace recurrence with attention",
          source: "note-edit",
          noteContext: {
            libraryID: Zotero.Libraries.userLibraryID,
            noteItemKey: "PARITYNOTE",
            noteItemId: 424242,
            noteKind: "standalone",
            title: "Parity note",
          },
        },
      ],
    });
    for (const system of RUNTIMES) {
      const turn = result.runtimes[system].turn;
      assert.include(turn, `Current note content for this turn:`, system);
      assert.include(turn, noteText, system);
      assert.include(turn, "note_id=424242", system);
      assert.include(turn, "note_kind=standalone", system);
    }
    assertDeclaredBlocksSent(result);
    assertSharedWithNative(result, ["visibleTurnContext", "turnMaterial"]);
  });

  it("custom instructions and the skill inventory reach Claude Code and Antigravity where each keeps them current", async function () {
    const custom = "Always answer in exactly three sentences.";
    const result = await render("customInstructions", {
      userText: "Summarize attention.",
      conversationKind: "global",
      systemPrompt: custom,
    });
    assert.include(result.native.system, custom);
    assert.include(result.runtimes.claude_code.standing, custom);
    // AGENTS.md is fixed for the conversation, so agy gets it once, in the
    // session's system prompt, not as a copy piled into every turn.
    assert.include(result.runtimes.antigravity.standing, custom);
    assert.notInclude(result.runtimes.antigravity.turn, custom);
    // Both Claude Code and Antigravity keep the skill inventory in standing
    // instructions so it is cached once instead of duplicated into every turn.
    assert.include(
      result.runtimes.claude_code.standing,
      "Installed skill inventory",
    );
    assert.include(
      result.runtimes.antigravity.standing,
      "Installed skill inventory",
    );
    assert.notInclude(
      result.runtimes.antigravity.turn,
      "Installed skill inventory",
    );
    assertDeclaredBlocksSent(result);
    assertSharedWithNative(result, ["customInstructions", "skillInventory"]);
  });

  it("the user's memory reaches every runtime once, in the cached part, after the shared instructions", async function () {
    const memory =
      "## Memory\n\n### About the user (user.md)\n- Plant biologist who studies drought.";
    const custom = "Always answer in exactly three sentences.";
    const result = await render("userMemory", {
      userText: "Find drought papers.",
      conversationKind: "global",
      userMemory: memory,
      systemPrompt: custom,
    });
    // Every runtime keeps memory in the text its prompt cache reuses, never
    // as a copy added to each turn.
    assert.include(result.native.system, memory);
    assert.include(result.runtimes.claude_code.standing, memory);
    assert.include(result.runtimes.antigravity.standing, memory);
    assert.notInclude(result.runtimes.antigravity.turn, memory);
    assert.notInclude(result.runtimes.claude_code.turn, memory);
    // The user's files come after the shared instructions, so editing them
    // leaves the longest prefix, which every chat repeats, unchanged.
    // The persona's first contract opens the shared instructions everywhere.
    const persona = AGENT_PERSONA_INSTRUCTIONS[0].slice(0, 80);
    for (const text of [
      result.native.system,
      result.runtimes.claude_code.standing,
      result.runtimes.antigravity.standing,
    ]) {
      assert.isAtLeast(text.indexOf(persona), 0, "the persona is sent");
      assert.isBelow(text.indexOf(persona), text.indexOf(custom));
      assert.isBelow(text.indexOf(custom), text.indexOf(memory));
    }
    // Codex gets memory in the panel's system message (getApiConfig), not
    // through the turn blocks.
    assert.equal(result.runtimes.codex.deliveries.userMemory.kind, "replaced");
    assertDeclaredBlocksSent(result);
    assertSharedWithNative(result, ["userMemory"]);
  });

  it("a selected collection's rules reach every runtime", async function () {
    const result = await render("collection", {
      userText: "Summarize this folder.",
      conversationKind: "global",
      selectedCollectionContexts: [
        {
          collectionId: 987654,
          name: "Parity folder",
          libraryID: Zotero.Libraries.userLibraryID,
        },
      ],
    });
    for (const system of RUNTIMES) {
      const turn = result.runtimes[system].turn;
      assert.include(turn, "this folder", system);
      assert.include(
        turn,
        "Catalog rows and manifest rows are navigation context, not evidence.",
        system,
      );
      // MCP lists no task_update, so no rule declares parts with it.
      assert.notInclude(turn, "task_update", system);
    }
    assert.include(
      result.native.system,
      "Catalog rows and manifest rows are navigation context, not evidence.",
    );
    assertDeclaredBlocksSent(result);
  });

  it("a clarification reaches every runtime", async function () {
    const result = await render("clarification", {
      userText: "Write the note.",
      conversationKind: "global",
      clarificationHistory: [
        { question: "Which paper?", answer: "Parity Paper Alpha" },
      ],
    });
    for (const system of RUNTIMES) {
      assert.include(
        result.runtimes[system].turn,
        "- Which paper?: Parity Paper Alpha",
        system,
      );
    }
    assertDeclaredBlocksSent(result);
    assertSharedWithNative(result, ["clarifications"]);
  });

  it("a configured notes folder and a side chat reach the runtimes that send them", async function () {
    const notes = await render("notesFolder", {
      userText: "Save a note about attention.",
      conversationKind: "global",
      notesDirectoryPath: "/tmp/llm-for-zotero-parity-notes",
    });
    for (const system of ["claude_code", "antigravity"] as const) {
      const runtime = notes.runtimes[system];
      assert.include(
        `${runtime.standing}\n${runtime.turn}`,
        "/tmp/llm-for-zotero-parity-notes",
        system,
      );
    }
    assertDeclaredBlocksSent(notes);
    const side = await render("sideChat", {
      userText: "What does this mean?",
      conversationKind: "paper",
      sideChat: true,
    });
    // Codex reads the main chat from the panel's system message instead.
    for (const system of ["claude_code", "antigravity"] as const) {
      assert.include(
        side.runtimes[system].blocks.sideChatBackground,
        "parity main chat question",
        system,
      );
    }
    assertDeclaredBlocksSent(side);

    // A main chat with a side chat open beside it: every runtime is told so
    // in one line and how to read it; the side chat's text is not sent.
    const beside = await render("sideChatOpenBeside", {
      userText: "What did I say in the side chat?",
      conversationKind: "global",
      sideChatOpenBeside: true,
    });
    for (const system of RUNTIMES) {
      const block = beside.runtimes[system].blocks.openSideChats;
      assert.include(block, 'past_chat_read({ chat: "sidechat" })', system);
      assert.notInclude(
        `${beside.runtimes[system].standing}\n${beside.runtimes[system].turn}`,
        "parity side question",
        system,
      );
    }
    assertDeclaredBlocksSent(beside);
    assertSharedWithNative(beside, ["openSideChats"]);
  });

  it("a raw-PDF turn carries the raw-PDF policy and no paper_read hints", async function () {
    const result = await render("rawPdf", {
      userText: "Read this PDF.",
      conversationKind: "global",
      localPdf: {
        itemId: paperA.parentItemId,
        contextItemId: paperA.pdfAttachmentId,
        title: "Parity Paper Alpha",
        path: paperA.tempPdfPath,
      },
    });
    for (const system of ["claude_code", "antigravity"] as const) {
      assert.isNotEmpty(result.runtimes[system].blocks.rawPdfPolicy, system);
      assert.isEmpty(result.runtimes[system].blocks.agentFiles || "", system);
    }
    assertDeclaredBlocksSent(result);
  });

  it("a single-paper chat tells every runtime that paper questions need no skill", async function () {
    const result = await render("singlePaper", {
      userText: "What is the main claim?",
      conversationKind: "paper",
      activeItemId: paperA.parentItemId,
      selectedPaperContexts: [paperRef(paperA, "Parity Paper Alpha")],
    });
    for (const system of RUNTIMES) {
      assert.include(
        result.runtimes[system].turn,
        "do not load evidence-based-qa",
        system,
      );
    }
    assertDeclaredBlocksSent(result);
  });

  it("with Zotero MCP off, every runtime is told so and no block names a Zotero tool", async function () {
    // The persona's shared contracts name a tool only "when available".
    const ZOTERO_TOOL =
      /\b(paper_read|library_search|library_retrieve|library_read|load_skill|note_write|file_io|submit_document|zotero_script|literature_search|literature_read|past_chat_read|context_read)\b/;
    const turns = [
      await render("mcpOffPaper", {
        userText: "What is the main claim?",
        conversationKind: "paper",
        activeItemId: paperA.parentItemId,
        selectedPaperContexts: [paperRef(paperA, "Parity Paper Alpha")],
        selectedCollectionContexts: [
          {
            collectionId: 987654,
            name: "Parity folder",
            libraryID: Zotero.Libraries.userLibraryID,
          },
        ],
        zoteroToolsOff: true,
      }),
      await render("mcpOffLibrary", {
        userText: "Which papers in my library discuss lanterns?",
        conversationKind: "global",
        zoteroToolsOff: true,
      }),
    ];
    for (const result of turns) {
      for (const system of RUNTIMES) {
        const runtime = result.runtimes[system];
        assert.include(
          runtime.blocks.zoteroAccess,
          "turn on Zotero MCP",
          `${system} says the Zotero tools are off`,
        );
        for (const [id, text] of Object.entries(runtime.blocks)) {
          if (id === "persona") continue;
          assert.notMatch(text, ZOTERO_TOOL, `${system} ${id} names a tool`);
        }
      }
      assertDeclaredBlocksSent(result);
    }
    // The paper's local file is the way to its text.
    for (const system of RUNTIMES) {
      assert.include(
        turns[0].runtimes[system].blocks.paperFiles,
        "read them with your own file tools",
        system,
      );
    }
  });

  it("skills picked from the slash menu reach Claude Code and Antigravity whole, a manual one too", async function () {
    // A manual skill is left out of the inventory, so load_skill is no way
    // to it: picking it from the menu must deliver it with the turn.
    const manualId = "workflow-parity-manual-skill";
    const manualRule = "Parity manual rule: end with the word lantern.";
    const manualPath = getCanonicalSkillFilePath(manualId);
    await IOUtils.makeDirectory(getCanonicalSkillDir(manualId), {
      createAncestors: true,
      ignoreExisting: true,
    });
    await IOUtils.writeUTF8(
      manualPath,
      [
        "---",
        `id: ${manualId}`,
        "description: Parity manual-only skill",
        "version: 1",
        "contexts: any",
        "activation: manual",
        "---",
        "",
        manualRule,
      ].join("\n"),
    );
    try {
      await api.reloadUserSkills();
      const result = await render("pickedSkills", {
        userText: "Compare these.",
        conversationKind: "global",
        forcedSkillIds: [manualId, "compare-papers"],
      });
      assert.include(result.native.turn, manualRule, "the original agent");
      for (const system of ["claude_code", "antigravity"] as const) {
        const runtime = result.runtimes[system];
        assert.equal(runtime.deliveries.activeSkills.placement, "turn");
        assert.include(runtime.turn, "Active skills for this turn:", system);
        assert.include(runtime.turn, `### Skill: ${manualId}`, system);
        assert.include(runtime.turn, manualRule, system);
        assert.include(runtime.turn, "### Skill: compare-papers", system);
        assert.include(
          runtime.turn,
          "Activation: explicit slash selection",
          system,
        );
        // The inventory still lists only skills that can load on their own.
        assert.notInclude(runtime.standing, manualId, system);
      }
      // Codex gets picked skills as native skill inputs, not this block.
      assert.notProperty(result.runtimes.codex.blocks, "activeSkills");
      assertDeclaredBlocksSent(result);
      assertSharedWithNative(result, ["activeSkills"]);
    } finally {
      await IOUtils.remove(getCanonicalSkillDir(manualId), {
        recursive: true,
        ignoreAbsent: true,
      });
      await api.reloadUserSkills();
    }
  });

  it("no block a runtime sends renders empty in every turn above", function () {
    // Blocks whose text depends on the user's own setup or on Zotero's tool
    // registry, which a turn here cannot force.
    const setupDependent = new Set(["agentFiles", "toolGuidance"]);
    assert.isAtLeast(results.size, 10, "the turns above ran");
    for (const system of RUNTIMES) {
      const sent = new Set<string>();
      const declared = new Set<string>();
      for (const result of results.values()) {
        for (const [id, text] of Object.entries(
          result.runtimes[system].blocks,
        )) {
          declared.add(id);
          if (text) sent.add(id);
        }
      }
      for (const id of declared) {
        if (setupDependent.has(id)) continue;
        assert.isTrue(
          sent.has(id),
          `${system} declares ${id} as sent, but it rendered empty in every turn`,
        );
      }
    }
  });
});
