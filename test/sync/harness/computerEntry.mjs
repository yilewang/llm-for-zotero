// Worker-thread entry for one simulated computer: registers TypeScript and
// `.md` loading in this thread, then starts computer.ts.
import { register } from "tsx/esm/api";
import "./loader.mjs";

register();
await import("./computer.ts");
