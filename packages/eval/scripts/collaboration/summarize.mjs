import { readFile } from "node:fs/promises";
import { summarizeCollaboration } from "./summary.mjs";

if (process.argv.length !== 3) throw new Error("Usage: node summarize.mjs <report.json>");
const report = JSON.parse(await readFile(process.argv[2], "utf8"));
console.log(JSON.stringify(summarizeCollaboration(report), null, 2));
