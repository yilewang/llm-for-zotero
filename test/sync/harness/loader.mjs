// Node loader for the sync harness: loads `.md` files as text, as the
// plugin build does. TypeScript comes from tsx (`--import tsx`).
import { register } from "node:module";

register(
  "data:text/javascript," +
    encodeURIComponent(`
import { readFile } from "node:fs/promises";
export async function load(url, context, next) {
  if (url.endsWith(".md")) {
    const text = await readFile(new URL(url), "utf8");
    return {
      format: "module",
      shortCircuit: true,
      source: "export default " + JSON.stringify(text) + ";",
    };
  }
  return next(url, context);
}`),
);
