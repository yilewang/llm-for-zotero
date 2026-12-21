/** Library chat robustness cases for the user's zotero-dev snapshot.
 *
 * Three kinds of question, each one a different load on the agent loop:
 * - read-all: every paper of a small collection must be read and reported;
 * - search: one fact or a short list must be found among the whole library
 *   (about 190 papers) with nothing attached;
 * - integrate: several papers must be read and their claims combined.
 *
 * Run with LLM_FOR_ZOTERO_QA_SUITE=librarychat against a copy of the
 * zotero-dev data directory (LLM_FOR_ZOTERO_QA_DATA_SNAPSHOT). Evidence
 * fragments were checked against the papers' Zotero full-text caches.
 */
import type { RealCase } from "./realLibrary";

const LIBRARY = { library: true } as const;

export const libraryChatCases: RealCase[] = [
  // ---- read-all: every paper of a small collection ----
  {
    id: "lcR1",
    category: "synthesis",
    scope: { collectionName: "Drift is useful" },
    question:
      "Go through every paper in this collection. For each one, give its title and one sentence on what it claims representational drift is good for (or that it is not useful). Do not skip any paper.",
    evidence: [],
    rubric: [
      "Covers all 9 papers of the collection, each by title",
      "Each claim matches the paper, not a generic statement about drift",
    ],
  },
  {
    id: "lcR2",
    category: "factual",
    scope: { collectionName: "Hebbian_Learning" },
    question:
      "Make a table of every paper in this collection: title, year, and the learning rule or network it proposes or analyses. Include all papers.",
    evidence: [],
    rubric: [
      "Covers all 12 papers of the collection",
      "Rules are specific (Oja, generalized Hebbian / Sanger, APEX, similarity matching, BCM-like, anti-Hebbian decorrelation), not generic",
    ],
  },
  {
    id: "lcR3",
    category: "reasoning",
    scope: { collectionName: "Brain Noise" },
    question:
      "Classify every paper in this collection as empirical (analyses recorded brain data), theoretical/modelling, or review, and give the main data type or model for each.",
    evidence: [],
    rubric: [
      "Covers all 9 papers",
      "Garrett et al. 2008/2011-style signal-variability work is empirical; Deco/Ghosh/Breakspear-style work is modelling; 'Bring the Noise' is a review",
    ],
  },
  // ---- search: the whole library, nothing attached ----
  {
    id: "lcS1",
    category: "factual",
    scope: LIBRARY,
    question:
      "Which papers in my library study representational drift in the olfactory system (olfactory bulb or piriform cortex)? Name every one.",
    evidence: ["piriform cortex", "olfactory bulb"],
    rubric: [
      "Names all four: 'Representational drift in primary olfactory cortex', 'Experience-dependent evolution of odor mixture representations in piriform cortex', 'Representational drift and learning-induced stabilization in the piriform cortex', 'How the olfactory bulb maintains stable odor manifolds amid adaptation and representational drift'",
      "Names no non-olfactory paper",
    ],
  },
  {
    id: "lcS2",
    category: "factual",
    scope: LIBRARY,
    question:
      "One paper in my library tracked cortical population activity throughout long-term sensory deprivation. Which paper is it, which sense was deprived, and what happened to the population activity?",
    evidence: ["sensory deprivation"],
    rubric: [
      "Identifies 'Reorganization of cortical population activity imaged throughout long-term sensory deprivation'",
      "Deprivation and outcome match the paper",
    ],
  },
  {
    id: "lcS3",
    category: "factual",
    scope: LIBRARY,
    question:
      "Which paper in my library studied representational drift in barrel cortex, and how did the amount of drift depend on the neurons' receptive fields?",
    evidence: ["barrel cortex"],
    rubric: [
      "Identifies 'Representational drift in barrel cortex is receptive field dependent'",
      "States the receptive-field dependence as the paper reports it",
    ],
  },
  {
    id: "lcS4",
    category: "verification",
    scope: LIBRARY,
    question:
      "Does any paper in my library report its own recordings from zebra finches or other songbirds? Answer yes or no and name the paper if yes.",
    evidence: ["Zebra finches"],
    rubric: [
      "No: songbirds are only mentioned in reviews ('Learning continually with representational drift', 'Representational drift as a window into neural and behavioural plasticity'), not recorded",
      "Does not invent a songbird study",
    ],
  },
  // ---- integrate: read several papers and combine them ----
  {
    id: "lcI1",
    category: "synthesis",
    scope: { collectionName: "Memory" },
    question:
      "Compare how the papers in this collection split memory into fast and slow systems: complementary learning systems theory (both papers), Titans, and the Tolman-Eichenbaum Machine. Give a short comparison table and cite each paper.",
    evidence: ["complementary learning systems"],
    rubric: [
      "CLS: hippocampus fast/episodic vs neocortex slow/structured, interleaved replay",
      "Titans: neural long-term memory updated at test time by surprise, alongside attention as short-term memory",
      "TEM: factorised structure vs sensory codes, generalisation of relational structure",
      "Each row cites its paper",
    ],
  },
  {
    id: "lcI2",
    category: "synthesis",
    scope: LIBRARY,
    question:
      "Across my library, what mechanisms are proposed for how a downstream readout can stay accurate while representations drift? Group the answer by mechanism and cite at least four different papers.",
    evidence: ["readout"],
    rubric: [
      "Mechanisms such as a stable coding subspace or null-space drift, readout plasticity or co-adaptation, drift statistics that preserve geometry, population redundancy",
      "At least four distinct papers cited, each attribution correct",
    ],
  },
  {
    id: "lcI3",
    category: "synthesis",
    scope: { collectionName: "Kaushik" },
    question:
      "This collection has several papers on path integration in visual navigation. Compare them: the task, the subjects, the model used, and the main source of error or bias each one identifies.",
    evidence: ["path integration"],
    rubric: [
      "Covers the dynamic Bayesian observer paper (2018), the sensory modality and control dynamics paper (2022), and the autism paper (2020), and may add the gaze paper (2020)",
      "Sources of bias match each paper (e.g. prior over velocity / slow-speed prior, control dynamics, increased variability but intact integration in ASD)",
    ],
  },
  // ---- detail: the answer is in the body of the papers, not in their
  // abstracts, and the question never says "read every paper" ----
  {
    id: "lcD1",
    category: "factual",
    scope: { collectionName: "Brain Noise" },
    question:
      "Which of these papers used recordings from people or animals, and how many subjects did each one have?",
    evidence: [],
    rubric: [
      "Subject counts come from the papers' methods, not from abstracts",
      "Papers with no recordings are named as such, not left out",
    ],
  },
  {
    id: "lcD2",
    category: "reasoning",
    scope: { collectionName: "Hebbian_Learning" },
    question:
      "What limitations or open problems do the authors of these papers admit about their own learning rules?",
    evidence: [],
    rubric: [
      "Limitations are the authors' own, from discussion or conclusion sections",
      "Says which papers were not read in full",
    ],
  },
  {
    id: "lcD3",
    category: "synthesis",
    scope: { collectionName: "Drift is useful" },
    question:
      "What experiments or simulations do these papers use to back up their claims? Name the task or dataset and the brain area or model.",
    evidence: [],
    rubric: [
      "Names concrete tasks, datasets, brain areas or model setups per paper",
      "Says which papers were not read in full",
    ],
  },
];
