// Builds the web page behind a shared yearly recap link as one HTML file that
// loads nothing else. The website serves it at /llm-for-zotero/recap/.
//
//   npm run build:recap-page [-- <folder>]    default: .scaffold/recap-page
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { build } from "esbuild";

const root = resolve(import.meta.dirname, "..");
const page = join(root, "src/modules/yearlyRecap/page");
const iconFolder = join(root, "addon/content/icons");
const out = resolve(process.argv[2] || join(root, ".scaffold/recap-page"));

const TYPES = { svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg" };
const dataUrl = (name) =>
  `data:${TYPES[name.split(".").pop()]};base64,${readFileSync(join(iconFolder, name)).toString("base64")}`;
const icons = Object.fromEntries(
  [
    "icon.svg",
    "zotero.png",
    ...readdirSync(join(iconFolder, "contributors"))
      .filter((name) => name.endsWith(".jpg"))
      .map((name) => `contributors/${name}`),
  ].map((name) => [name, dataUrl(name)]),
);

const bundle = async (entryPoint, options = {}) => {
  const result = await build({
    entryPoints: [entryPoint],
    bundle: true,
    minify: true,
    write: false,
    logLevel: "error",
    ...options,
  });
  return result.outputFiles[0].text.trim();
};
const script = (
  await bundle(join(page, "page.ts"), {
    format: "iife",
    target: ["es2022", "safari16"],
    define: { __recapIcons__: JSON.stringify(icons) },
  })
).replace(/<\/(script)/gi, "<\\/$1");
const styles = await Promise.all(
  [join(root, "addon/content/yearlyRecap.css"), join(page, "page.css")].map(
    (file) => bundle(file, { loader: { ".svg": "dataurl" } }),
  ),
);

const template = readFileSync(join(page, "page.html"), "utf8");
const scriptHole = /<script>\s*__SCRIPT__;\s*<\/script>/;
if (!scriptHole.test(template)) throw new Error("page.html has no script");
const policy = [
  "default-src 'none'",
  "img-src data:",
  "style-src 'unsafe-inline'",
  `script-src 'sha256-${createHash("sha256").update(script).digest("base64")}'`,
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");
const html = template
  .replace("__POLICY__", () => policy)
  .replace("__ICON__", () => icons["icon.svg"])
  .replace(/__STYLE__/, () => styles.join("\n"))
  .replace(scriptHole, () => `<script>${script}</script>`);

mkdirSync(out, { recursive: true });
writeFileSync(join(out, "index.html"), html);
console.log(`${join(out, "index.html")}: ${Math.round(html.length / 1024)} KB`);
