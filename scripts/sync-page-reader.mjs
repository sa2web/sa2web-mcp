import { readFile, writeFile, mkdir } from "node:fs/promises";
import { resolve, dirname, basename } from "node:path";
import ts from "typescript";

const root = resolve(process.env.REDOM_WEB_DIR ?? "../redom/web");
const output = new URL("../src/browser/reader/", import.meta.url);
await mkdir(output, { recursive: true });
const pending = ["AgentPerception", "AgentPageReader", "AgentSnapshot", "AgentVisibility", "AgentPointer", "AgentEditable", "AgentKeyboard"]
  .map(name => resolve(root, `src/main/agent/${name}.ts`));
const visited = new Set();
while (pending.length) {
  const file = pending.shift();
  if (visited.has(file)) continue;
  visited.add(file);
  let code = ts.transpileModule(await readFile(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 }
  }).outputText;
  const parsed = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const edits = [];
  for (const statement of parsed.statements) {
    if (!(ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) || !statement.moduleSpecifier) continue;
    const specifier = statement.moduleSpecifier;
    const path = specifier.text;
    // AgentKeyboard needs only the two key tables generated from the same proto source.
    if (basename(file) === "AgentKeyboard.ts" && path === "proto-common/build/AgentBuiltinTools") {
      edits.push([specifier.getStart(parsed) + 1, specifier.getEnd() - 1, "../../tools/web-agent-catalog.js"]);
      continue;
    }
    if (!path.startsWith(".")) throw new Error(`Reader must not depend on application services: ${path}`);
    const dependency = resolve(dirname(file), path.replace(/\.js$/, "") + ".ts");
    pending.push(dependency);
    edits.push([specifier.getStart(parsed) + 1, specifier.getEnd() - 1, `./${basename(dependency, ".ts")}.js`]);
  }
  for (const [start, end, replacement] of edits.reverse()) code = code.slice(0, start) + replacement + code.slice(end);
  const content = `// Synced from redom ${basename(file)} by scripts/sync-page-reader.mjs.\n` + code;
  const target = new URL(basename(file, ".ts") + ".js", output);
  if (process.argv.includes("--check")) {
    if (await readFile(target, "utf8") !== content) throw new Error(`Reader changed: ${basename(file)}`);
  } else await writeFile(target, content);
}
process.stdout.write(`Standalone page reader: ${visited.size} pure DOM modules ${process.argv.includes("--check") ? "verified" : "synced"}.\n`);
