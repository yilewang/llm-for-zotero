/**
 * The people the last page names. All of it ships with the plugin, so showing
 * it asks nothing of the network; it is brought up to date before a release.
 */
export const RECAP_MAKER = { name: "Yile Wang", login: "yilewang" };

/**
 * GitHub logins of the last ten months, by commits or merged pull requests,
 * without bots. Each has a picture in `addon/content/icons/contributors`.
 */
export const RECAP_CONTRIBUTORS: readonly string[] = [
  "jianghao-zhang",
  "boltma",
  "AkimioJR",
  "Liu8Can",
  "renyong18",
  "Fona1347",
  "asp345",
  "RoxyRhHg",
  "HRXWEB",
  "smart-wcm",
  "pcbeingused33",
  "neltharion11",
  "devamkakoty",
  "YuyueminAustin",
  "AlumiCh",
  "erzhu419",
  "THUFanZd",
  "relativity143",
  "AnselBlume",
  "ycheoo",
  "leo-chen-ai",
  "jwd12138",
  "feiiiiii5",
  "TRLWeiss",
  "TCXM",
  "SaluteYan",
  "ProudBenzene",
  "KristianHolme",
  "KakaQK",
  "HengyiXu",
  "EvanMa1",
  "ZiHao256",
];

/** Contributors whose GitHub account no longer exists. */
export const RECAP_WITHOUT_PROFILE: ReadonlySet<string> = new Set(["AkimioJR"]);

/** The names donors gave themselves; never amounts or messages. */
export const RECAP_SUPPORTERS: readonly string[] = [
  "Qiyuan Liang",
  "Leocaolion",
  "Corey Wright",
  "great!",
  "A",
  "润庭",
  "阿鱼",
  "无力挽回",
  "鑫",
];

export const RECAP_COFFEE_URL = "https://buymeacoffee.com/yat.lok";
export const RECAP_COFFEE_LABEL = "buymeacoffee.com/yat.lok";
