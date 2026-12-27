/** The recap's words, in English and Chinese, and how it writes numbers. */
import type { RecapShapeId, RecapShapes } from "./recapShapes";
import {
  RECAP_OTHER,
  RECAP_UNKNOWN,
  type RecapAgentKind,
  type RecapData,
  type RecapShare,
} from "./recapTypes";

export type RecapPageId =
  | "cover"
  | "first"
  | "year"
  | "hours"
  | "paper"
  | "topics"
  | "models"
  | "months"
  | "tokens"
  | "runtimes"
  | "bigchat"
  | "library"
  | "marks"
  | "agent"
  | "share";

export type RecapPageText = { title: string; body: string; note: string };

/** Zotero's highlight colours, by what its menu calls them. */
const COLOR_NAMES: Record<string, [string, string]> = {
  "#ffd400": ["Yellow", "黄色"],
  "#ff6666": ["Red", "红色"],
  "#5fb236": ["Green", "绿色"],
  "#2ea8e5": ["Blue", "蓝色"],
  "#a28ae5": ["Purple", "紫色"],
  "#e56eee": ["Magenta", "洋红色"],
  "#f19837": ["Orange", "橙色"],
  "#aaaaaa": ["Gray", "灰色"],
};

/** What the coloured dots are in each shape. */
const SHAPE_PARTS: Record<RecapShapeId, [string, string]> = {
  flower: ["heart", "花蕊"],
  windmill: ["hub", "中心"],
  dna: ["stretch", "一段"],
  moon: ["moon", "月亮"],
  jellyfish: ["heart", "中心"],
  tree: ["branch", "树枝"],
  hourglass: ["falling sand", "流沙"],
  coffee: ["steam", "热气"],
};

const WEBSITE = "yilewang.github.io/llm-for-zotero";
export const RECAP_WEBSITE_LABEL = WEBSITE;
export const RECAP_WEBSITE_URL = `https://${WEBSITE}/`;

/** The owner's words as the owner says them to a friend: "your" is "my". */
function inFirstPerson(words: string, zh: boolean): string {
  if (zh) return words.replace(/你/g, "我").replace("这台电脑", "我的电脑");
  return words
    .replace(/\bfor you\b/g, "for me")
    .replace(/\bYour\b/g, "My")
    .replace(/\byour\b/g, "my")
    .replace(/\byou\b/gi, "I")
    .replace("this computer", "my computer");
}

export type RecapText = ReturnType<typeof createRecapText>;

export function createRecapText(
  data: RecapData,
  /** How many questions one dot stands for. */
  unit: number,
  zh: boolean,
  shapes: RecapShapes,
  /** For the web page behind a shared link, which a friend reads. */
  shared = false,
) {
  const locale = zh ? "zh-CN" : "en-US";
  const pick = (en: string, cn: string) => (zh ? cn : en);
  const count = (n: number) => n.toLocaleString(locale);
  const plural = (n: number, one: string, many: string) =>
    `${count(n)} ${n === 1 ? one : many}`;
  const date = (value: Date) =>
    value.toLocaleDateString(zh ? "zh-CN" : "en-GB", {
      day: "numeric",
      month: "long",
    });
  const monthDay = (value: { month: number; day: number }) =>
    date(new Date(data.year, value.month, value.day));
  const monthName = (month: number, style: "long" | "short" | "narrow") =>
    zh
      ? style === "narrow"
        ? String(month + 1)
        : `${month + 1}月`
      : new Date(2026, month, 1).toLocaleDateString("en-US", { month: style });
  const hour = (h: number) =>
    zh
      ? `${h} 点`
      : h === 0
        ? "midnight"
        : h === 12
          ? "noon"
          : h < 12
            ? `${h} am`
            : `${h - 12} pm`;
  /** "1.2 million", "212,000", "120 万". */
  const tokens = (n: number) => {
    if (zh)
      return n >= 1e8
        ? `${(n / 1e8).toFixed(1)} 亿`
        : n >= 1e4
          ? `${Number((n / 1e4).toPrecision(3))} 万`
          : count(n);
    if (n >= 1e9) return `${(n / 1e9).toFixed(1)} billion`;
    if (n >= 1e6) return `${(n / 1e6).toFixed(1)} million`;
    return count(n >= 1e4 ? Math.round(n / 1e3) * 1e3 : Math.round(n));
  };
  /** "1.2M", "212K", "120万". */
  const shortTokens = (n: number, tight = false) => {
    // Twelve months side by side leave no room for the unit; the note names it.
    if (zh && tight) return String(Math.round(n / 1e4));
    if (zh) return tokens(n).replace(" ", "");
    if (n >= 1e9) return `${(n / 1e9).toFixed(1)}B`;
    if (n >= 1e6) return `${(n / 1e6).toFixed(tight && n >= 1e7 ? 0 : 1)}M`;
    return n >= 1e3 ? `${Math.round(n / 1e3)}K` : count(n);
  };
  const percent = (part: number, whole: number) =>
    `${Math.round((part / (whole || 1)) * 100)}%`;
  const modelName = (name: string) =>
    name === RECAP_OTHER
      ? pick("Others", "其他")
      : name === RECAP_UNKNOWN
        ? pick("Unknown model", "未知模型")
        : name;
  const runtimeName = (name: string) =>
    name === "agent"
      ? pick("Built-in agent", "内置 Agent")
      : name === "chat"
        ? pick("Plain chat", "普通对话")
        : name;
  const colorName = (color: string) =>
    COLOR_NAMES[color]?.[zh ? 1 : 0] ?? pick("Other", "其他");
  const quote = (text: string) =>
    zh
      ? `“${text}”`
      : `“${text.replace(/“/g, "‘").replace(/”/g, "’").replace(/"/g, "'")}”`;

  const namedModels = data.models.filter((model) => model.name !== RECAP_OTHER);
  const lead: RecapShare | undefined =
    namedModels.find((model) => model.name !== RECAP_UNKNOWN) || namedModels[0];
  const leadName = lead ? modelName(lead.name) : "";
  const leadRuntime = data.runtimes[0];
  const topMonth = data.months.reduce(
    (best, month, index) =>
      month.questions > data.months[best].questions ? index : best,
    0,
  );
  const peakHour = data.hours.indexOf(Math.max(...data.hours));
  const highlightTotal = data.highlights.reduce((n, x) => n + x.count, 0);
  const agentTotal = data.agent.reduce((n, x) => n + x.count, 0);
  const waiting = data.library.waiting.reduce((a, b) => a + b, 0);

  /** One model all along, or one and then another; else the picture tells. */
  const monthLeaders = (): string => {
    const active = data.months
      .map((month, index) => ({ month, index }))
      .filter(({ month }) => month.questions > 0);
    const leaders = active.map(({ month }) =>
      month.byModel.indexOf(Math.max(...month.byModel)),
    );
    const change = leaders.findIndex((leader) => leader !== leaders[0]);
    const name = (index: number) => modelName(data.models[index].name);
    if (change < 0)
      return zh
        ? `每个月用得最多的都是 ${name(leaders[0])}。`
        : ` ${name(leaders[0])} led every month.`;
    if (leaders.slice(change).some((leader) => leader !== leaders[change]))
      return "";
    const until = monthName(active[change - 1].index, "long");
    return zh
      ? `到 ${until}为止是 ${name(leaders[0])}，之后换成了 ${name(leaders[change])}。`
      : ` ${name(leaders[0])} led until ${until}, then ${name(leaders[change])}.`;
  };

  /** What one dot is, on the pages where it is a number of things. */
  const dotIs = (per: number, one: string, many: (n: string) => string) =>
    per > 1 ? many(count(per)) : one;

  const page = (id: RecapPageId, per = 1): RecapPageText => {
    const voice = (words: string) =>
      shared && id !== "share" ? inFirstPerson(words, zh) : words;
    const make = (title: string, body: string, note: string) => ({
      title: zh ? keepWordsWhole(voice(title)) : voice(title),
      body: voice(body),
      note: voice(note),
    });
    const onlyInLink = pick(
      "The numbers are only in the link. The website never gets them.",
      "这些数字只在链接里，不会发送给网站。",
    );
    const q = count(data.questions);
    switch (id) {
      case "cover": {
        const total = tokens(data.tokens);
        const spent = data.tokens
          ? pick(`, and it took ${total} tokens`, `，一共用了 ${total} token`)
          : "";
        return make(
          pick(
            `Your ${data.year}, in ${q} questions`,
            `你的 ${data.year}，${q} 个问题`,
          ),
          pick(
            `${unit > 1 ? `Every dot is about ${unit} questions` : "Every dot is one question"}. You put them to ${plural(data.modelCount, "model", "models")}${spent}.`,
            `${unit > 1 ? `每个点大约是 ${unit} 个问题` : "每个点是一个问题"}。你问了 ${data.modelCount} 个模型${spent}。`,
          ),
          shared
            ? onlyInLink
            : pick(
                "Made on this computer. Nothing is sent anywhere.",
                "在这台电脑上生成，不会发送到任何地方。",
              ),
        );
      }
      case "first": {
        const text = data.first?.text || "";
        const short =
          text.length > 150
            ? `${text.slice(0, 150).replace(/\s+\S*$/, "")}…`
            : text;
        return make(
          pick("It started with one question", "一切从一个问题开始"),
          quote(short),
          pick(
            `The oldest question of ${data.year} still on this computer.`,
            `这台电脑上还保存着的 ${data.year} 年第一个问题。`,
          ),
        );
      }
      case "year":
        return make(
          pick(
            `They fell on ${plural(data.activeDays, "day", "days")}`,
            `你在 ${count(data.activeDays)} 天里提过问`,
          ),
          pick(
            `The bright cluster is ${monthDay(data.busiestDay)}, with ${count(data.busiestDay.count)}. Your longest run was ${plural(data.longestRun, "day", "days")}.`,
            `最亮的一簇是 ${monthDay(data.busiestDay)}，问了 ${count(data.busiestDay.count)} 个问题。最长连续 ${count(data.longestRun)} 天。`,
          ),
          pick(
            "WebChat questions are not counted.",
            "不包括 WebChat 里的问题。",
          ),
        );
      case "hours":
        return make(
          pick(`Most came at ${hour(peakHour)}`, `${hour(peakHour)}问得最多`),
          pick("Each arm is an hour of the day.", "每一条是一天里的一个小时。"),
          pick("By this computer's clock.", "按这台电脑的时间计算。"),
        );
      case "paper": {
        const paper = data.topPaper!;
        const oneDay = date(paper.first) === date(paper.last);
        return make(
          pick(
            `${count(paper.questions)} went to a single paper`,
            `${count(paper.questions)} 个问题都问了同一篇论文`,
          ),
          pick(
            `You came back to it in ${plural(paper.chats, "chat", "chats")}, ${oneDay ? `on ${date(paper.first)}` : `from ${date(paper.first)} to ${date(paper.last)}`}.`,
            `你在 ${count(paper.chats)} 个对话里谈到它，${oneDay ? date(paper.first) : `从 ${date(paper.first)}到 ${date(paper.last)}`}。`,
          ),
          pick(
            `The orange ${SHAPE_PARTS[shapes.paper][0]} is that paper, the rest are your other questions.`,
            `橙色的${SHAPE_PARTS[shapes.paper][1]}是这篇论文，其余是你的其他问题。`,
          ),
        );
      }
      case "topics":
        return make(
          pick("They gathered around these", "你最关心的主题"),
          pick(
            `${data.topics[0].name} had the most.`,
            `关于“${data.topics[0].name}”的问题最多。`,
          ),
          pick(
            "Questions about papers, by collection. A paper in two collections counts in both.",
            "按论文所在的分类统计。同一篇论文在两个分类里，两边都算。",
          ),
        );
      case "models": {
        const thousands = data.models.some((model) => model.tokens < 1e6);
        return make(
          pick(
            `${leadName} was your model of the year`,
            `${leadName} 是你的年度模型`,
          ),
          pick(
            `It took ${count(lead!.questions)} of your ${q} questions${data.tokens ? `, and ${percent(lead!.tokens, data.tokens)} of all your tokens` : ""}. You used ${plural(data.modelCount, "model", "models")}.`,
            `你的 ${q} 个问题里有 ${count(lead!.questions)} 个问了它${data.tokens ? `，占全部 token 的 ${percent(lead!.tokens, data.tokens)}` : ""}。你一共用了 ${data.modelCount} 个模型。`,
          ),
          pick(
            thousands
              ? "K is a thousand tokens, M a million, from every agent."
              : "M is million tokens, from every agent.",
            "后面的数字是 token，包括所有 Agent。",
          ),
        );
      }
      case "months": {
        const top = data.months[topMonth];
        const name = monthName(topMonth, "long");
        return make(
          pick("Your year, month by month", "你的一年，逐月来看"),
          pick(
            `${name} was the busiest, with ${plural(top.questions, "question", "questions")}${top.tokens ? ` and ${tokens(top.tokens)} tokens` : ""}.${monthLeaders()}`,
            `${name}最忙，有 ${count(top.questions)} 个问题${top.tokens ? `，用了 ${tokens(top.tokens)} token` : ""}。${monthLeaders()}`,
          ),
          pick(
            "Above each month: questions. Below: tokens.",
            "每个月上面是问题数，下面是 token，单位万。",
          ),
        );
      }
      case "tokens": {
        const each = Number((data.tokens / per).toPrecision(2));
        return make(
          pick(
            `${tokens(data.tokens)} tokens went back and forth`,
            `一共用了 ${tokens(data.tokens)} token`,
          ),
          pick(
            `Now a dot is about ${count(each)} tokens. The models read ${tokens(data.tokens - data.wroteTokens)} and wrote ${tokens(data.wroteTokens)}, the yellow ${SHAPE_PARTS[shapes.tokens][0]}.`,
            `这里一个点大约是 ${count(each)} token。模型读了 ${tokens(data.tokens - data.wroteTokens)}，写了 ${tokens(data.wroteTokens)}，也就是黄色的${SHAPE_PARTS[shapes.tokens][1]}。`,
          ),
          data.estimated
            ? pick(
                "Partly an estimate, for chats from before tokens were counted.",
                "其中一部分是估算，来自开始统计 token 之前的对话。",
              )
            : pick("As the providers reported them.", "数字来自各个模型服务。"),
        );
      }
      case "runtimes":
        return make(
          pick(
            `${leadRuntime.name === "agent" ? "The built-in agent" : runtimeName(leadRuntime.name)} did the heavy lifting`,
            `${runtimeName(leadRuntime.name)} 出力最多`,
          ),
          pick(
            `It used ${percent(leadRuntime.tokens, data.tokens)} of your tokens. You worked in ${data.runtimes.length} different ways this year.`,
            `它用了你 ${percent(leadRuntime.tokens, data.tokens)} 的 token。这一年你用了 ${data.runtimes.length} 种方式。`,
          ),
          pick(
            "A bigger planet used more tokens.",
            "星球越大，用的 token 越多。",
          ),
        );
      case "bigchat": {
        const chat = data.biggestChat!;
        return make(
          pick(
            `One chat used ${tokens(chat.tokens)} tokens`,
            `有一个对话用了 ${tokens(chat.tokens)} token`,
          ),
          pick(
            `${chat.title ? `${quote(chat.title)}, with` : "It had"} ${plural(chat.questions, "question", "questions")}, up to ${date(chat.last)}.`,
            `${chat.title ? `${quote(chat.title)}，` : ""}${count(chat.questions)} 个问题，最后一次在 ${date(chat.last)}。`,
          ),
          pick(
            `The yellow ${SHAPE_PARTS[shapes.bigchat][0]} is that chat, the rest are your other tokens.`,
            `黄色的${SHAPE_PARTS[shapes.bigchat][1]}是这个对话，其余是你的其他 token。`,
          ),
        );
      }
      case "library": {
        const dot = dotIs(
          per,
          pick("Now a dot is a paper.", "这里一个点是一篇论文。"),
          (n) =>
            pick(`Now a dot is ${n} papers.`, `这里一个点是 ${n} 篇论文。`),
        );
        const added = count(data.library.added);
        return make(
          waiting
            ? pick(
                `You added ${added} papers. ${count(waiting)} are still waiting`,
                `你添加了 ${added} 篇论文，${count(waiting)} 篇还在等你`,
              )
            : pick(`You added ${added} papers`, `你添加了 ${added} 篇论文`),
          waiting
            ? pick(
                `${dot} The orange ones have no question and no highlight yet.${data.library.picks.length ? " Start with these:" : ""}`,
                `${dot}橙色的还没有提问，也没有高亮。${data.library.picks.length ? "可以从这些开始：" : ""}`,
              )
            : dot,
          data.library.picks.length
            ? pick(
                "Picked from the collections you asked about most.",
                "从你提问最多的分类里挑选。",
              )
            : pick("Papers in My Library.", "只统计“我的文库”。"),
        );
      }
      case "marks":
        return make(
          pick(
            `${count(highlightTotal)} highlights, in your colours`,
            `${count(highlightTotal)} 处高亮，用了你的颜色`,
          ),
          mergedColors()
            .map(([name, n]) => `${name} ${count(n)}`)
            .join(pick(", ", "，")) + pick(".", "。"),
          dotIs(
            per,
            pick("One dot is one highlight here.", "这里一个点是一处高亮。"),
            (n) =>
              pick(
                `One dot is ${n} highlights here.`,
                `这里一个点是 ${n} 处高亮。`,
              ),
          ),
        );
      case "agent":
        return make(
          pick(
            `${count(agentTotal)} jobs the agent did for you`,
            `Agent 替你做了 ${count(agentTotal)} 件事`,
          ),
          dotIs(
            per,
            pick(
              "Now a dot is one change you kept.",
              "这里一个点是一处你留下的改动。",
            ),
            (n) =>
              pick(
                `Now a dot is ${n} changes you kept.`,
                `这里一个点是 ${n} 处你留下的改动。`,
              ),
          ),
          data.year === 2026
            ? pick("Counted since 19 August.", "从 8 月 19 日开始统计。")
            : pick("Changes you undid are left out.", "不包括你撤销的改动。"),
        );
      case "share":
        if (shared)
          return make(
            pick(
              `What did your ${data.year} look like?`,
              `也来看看你的 ${data.year}？`,
            ),
            pick(
              "LLM-for-Zotero is an open-source plugin for reading papers in Zotero.",
              "LLM-for-Zotero 是开源的 Zotero 插件，陪你一起读论文。",
            ),
            onlyInLink,
          );
        return make(
          pick("Thank you for reading with us", "谢谢你，和我们一起读论文"),
          pick(
            `Here is your ${data.year}, to keep or to share.`,
            `这是你的 ${data.year}，留作纪念，或分享给朋友。`,
          ),
          pick(
            "Nothing is sent unless you share it.",
            "除非你自己分享，否则不会发送任何内容。",
          ),
        );
    }
  };

  const mergedColors = (): Array<[string, number]> => {
    const merged = new Map<string, number>();
    for (const { color, count: n } of data.highlights)
      merged.set(colorName(color), (merged.get(colorName(color)) || 0) + n);
    return [...merged].sort((a, b) => b[1] - a[1]);
  };

  const agentKind: Record<RecapAgentKind, string> = {
    tagged: pick("items tagged", "篇加了标签"),
    filed: pick("papers filed", "篇归入分类"),
    notes: pick("notes written", "条笔记"),
    imported: pick("papers imported", "篇导入"),
  };

  return {
    page,
    count,
    tokens,
    shortTokens,
    hour,
    date,
    monthName,
    modelName,
    runtimeName,
    peakHour,
    highlightTotal,
    leadName,
    agentKind,
    clock: [
      pick("midnight", "0 点"),
      pick("6 am", "6 点"),
      pick("noon", "12 点"),
      pick("6 pm", "18 点"),
    ],
    questions: (n: number) =>
      zh ? `${count(n)} 个问题` : plural(n, "question", "questions"),
    others: pick("Others", "其他"),
    when: (value: Date) =>
      value.toLocaleString(zh ? "zh-CN" : "en-GB", {
        day: "numeric",
        month: "long",
        hour: "numeric",
        minute: "2-digit",
        hour12: !zh,
      }),
    facts: {
      asked: pick("asked", "提问时间"),
      answeredBy: pick("answered by", "回答的模型"),
      later: (n: number) =>
        pick(
          n === 1
            ? "later question, the small dot"
            : "later questions, the small dots",
          "之后的问题，也就是小点",
        ),
      marks: (n: number) =>
        pick(n === 1 ? "highlight in it" : "highlights in it", "其中的高亮"),
      questions: (n: number) =>
        pick(n === 1 ? "question" : "questions", "问题"),
      chats: (n: number) => pick(n === 1 ? "chat" : "chats", "对话"),
    },
    picture: {
      title: pick(`My ${data.year} in papers`, `我的 ${data.year} 论文回顾`),
      mostly: leadName
        ? pick(`Mostly with ${leadName}`, `用得最多的是 ${leadName}`)
        : "",
      onePaper: pick("questions, 1 paper", "问同一篇论文"),
      tokens: pick("tokens", "token"),
      oneChat: pick("in one chat", "在一个对话里"),
      hour: pick("my hour", "最常提问"),
      highlights: pick("highlights", "处高亮"),
      questions: pick("questions", "个问题"),
      days: pick("days", "天"),
      models: pick("models", "个模型"),
    },
    few: {
      title: pick("Not much to look back on yet", "还没有太多可以回顾的"),
      body: pick(
        `You asked ${plural(data.questions, "question", "questions")} in ${data.year}. Next year's recap will have more to say.`,
        `你在 ${data.year} 年问了 ${q0(data.questions)} 个问题。明年的回顾会更丰富。`,
      ),
    },
    credits: {
      // Chinese names the maker first, so it has nothing before the name.
      before: pick("Proudly presented by", ""),
      after: pick(
        "and the LLM-for-Zotero contributors",
        "和 LLM-for-Zotero 贡献者倾情呈现",
      ),
      thanks: pick("Thank you to our supporters: ", "感谢支持者："),
      between: pick(", ", "、"),
      others: pick(" and others", " 等"),
      support: pick("Support this project by", "支持这个项目："),
      coffee: pick("Buy me a coffee", "请我喝咖啡"),
      alipay: pick("Alipay", "支付宝"),
      scan: pick("Scan with Alipay", "用支付宝扫一扫"),
    },
    open: pick("Open", "打开"),
    copyPicture: pick("Copy picture", "复制图片"),
    savePicture: pick("Save picture", "保存图片"),
    /** The same under a small picture. */
    copyShort: pick("Copy", "复制"),
    saveShort: pick("Save", "保存"),
    copyLink: pick("Copy link", "复制链接"),
    pictureCopied: pick(
      "Picture copied, ready to paste into a post.",
      "图片已复制，可以直接粘贴发布。",
    ),
    pictureSaved: pick("Picture saved.", "图片已保存。"),
    linkCopied: pick("Link copied.", "链接已复制。"),
    linkHolds: pick(
      "This recap as a web page: your numbers, no paper titles",
      "网页版回顾：只有数字，没有论文标题",
    ),
    again: pick("Watch again", "再看一遍"),
    failed: pick("That did not work. Please try again.", "没有成功，请重试。"),
    paperGone: pick(
      "This paper has no PDF to open.",
      "这篇论文没有可以打开的 PDF。",
    ),
    comma: pick(", ", "，"),
    previous: pick("Previous", "上一页"),
    next: pick("Next", "下一页"),
    play: pick("Play", "播放"),
    pause: pick("Pause", "暂停"),
    of: (page: number, total: number) =>
      pick(`${page} of ${total}`, `${page} / ${total}`),
  };

  function q0(n: number): string {
    return n.toLocaleString(locale);
  }
}

/**
 * Chinese may break a line between any two characters; a headline breaks only
 * between words, never before a particle, and never inside "82 篇论文".
 */
function keepWordsWhole(title: string): string {
  const words = new Intl.Segmenter("zh-CN", { granularity: "word" });
  return [...words.segment(title)]
    .map(({ segment }) =>
      /\p{Script=Han}/u.test(segment) ? [...segment].join("\u2060") : segment,
    )
    .join("")
    .replace(/(?<=\p{Script=Han})(?=[了过的])/gu, "\u2060")
    .replace(
      /(\d) (\p{Script=Han})(\u2060| )?/gu,
      (_all, digit, unit, after) =>
        `${digit}\u00a0${unit}${after === " " ? "\u00a0" : "\u2060"}`,
    );
}

/** Words that need no recap data: the card, the Preferences row, the window. */
export function recapInvitation(year: number, zh: boolean) {
  const pick = (en: string, cn: string) => (zh ? cn : en);
  const count = (n: number) => n.toLocaleString(zh ? "zh-CN" : "en-US");
  return {
    ready: pick(`Your ${year} is ready`, `你的 ${year} 回顾来了`),
    counts: ({ questions, papers }: { questions: number; papers: number }) =>
      papers
        ? pick(
            `${count(questions)} questions, ${count(papers)} ${papers === 1 ? "paper" : "papers"}`,
            `${count(questions)} 个问题，${count(papers)} 篇论文`,
          )
        : pick(`${count(questions)} questions`, `${count(questions)} 个问题`),
    watch: pick("Watch", "观看"),
    hide: pick("Hide", "隐藏"),
    name: pick(`Your ${year}`, `你的 ${year}`),
    again: pick(
      "Watch your year again. Made on this computer.",
      "再看一遍你的这一年。在这台电脑上生成。",
    ),
    language: pick("Language", "语言"),
    close: pick("Close (Esc)", "关闭 (Esc)"),
    loading: pick("Putting your year together…", "正在整理你的一年…"),
    failed: pick(
      "The recap could not be made. Please try again.",
      "回顾没有生成成功，请重试。",
    ),
  };
}

/** The words around the recap on the web page behind a shared link. */
export function sharedRecapWords(zh: boolean) {
  const pick = (en: string, cn: string) => (zh ? cn : en);
  return {
    pageTitle: (year: number) =>
      pick(
        `A friend shared their ${year} with you`,
        `朋友分享了 TA 的 ${year}`,
      ),
    cut: pick("This link is not complete", "这个链接不完整"),
    cutHelp: pick(
      "Some apps cut long links. Ask your friend to send it again, or in another app.",
      "有些应用会截断长链接。请让朋友重新发送，或换一个应用发送。",
    ),
    getByName: pick("Get LLM-for-Zotero", "获取 LLM-for-Zotero"),
    /** Zotero plugins cannot be installed on a phone. */
    get: pick("Get the plugin", "获取插件"),
    see: pick("See the plugin", "了解插件"),
    url: RECAP_WEBSITE_URL + pick("", "zh/"),
    language: pick("Language", "语言"),
  };
}
