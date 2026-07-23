import fs from "node:fs/promises";
import path from "node:path";

const configsDir = path.resolve("configs");

const args = parseArgs(process.argv.slice(2));
const loginUrl =
  getArg(args, "login-url") ??
  (getArg(args, "login-url-file") ? (await fs.readFile(getArg(args, "login-url-file"), "utf8")).trim() : undefined) ??
  buildLoginUrl(args);
const serverPath = getArg(args, "server-path");
const launchCommand = serverPath ? (getArg(args, "command") ?? "node") : (getArg(args, "command") ?? "sa2-mcp");
const launchArgs = serverPath ? [normalizePath(serverPath)] : parseListArg(getArg(args, "args"));

if (!loginUrl) {
  console.error(`Usage:
  node scripts/update-configs.mjs --login-url "<SA2_LOGIN_URL>"
  node scripts/update-configs.mjs -login-url "<SA2_LOGIN_URL>"
  node scripts/update-configs.mjs --login-url-file "./login-url.txt"
  node scripts/update-configs.mjs --origin "https://www.test7878.com" --client-id "<clientId>" --client-secret "<clientSecret>"

Example:
  node scripts/update-configs.mjs -login-url "https://www.test7878.com/agent/login?clientId=xxx&clientSecret=yyy"

Advanced:
  node scripts/update-configs.mjs --login-url "<SA2_LOGIN_URL>" --command sa2-mcp
  node scripts/update-configs.mjs --login-url "<SA2_LOGIN_URL>" --server-path "E:/product/dist/server.js"`);
  process.exit(1);
}

const files = await walk(configsDir);
let changed = 0;

for (const file of files) {
  const ext = path.extname(file).toLowerCase();
  if (ext === ".json") {
    if (await updateJsonFile(file, loginUrl, launchCommand, launchArgs)) changed += 1;
    continue;
  }

  if (ext === ".ps1" || ext === ".sh" || ext === ".yaml" || ext === ".yml" || ext === ".json5") {
    if (await updateTextFile(file, loginUrl, launchCommand, launchArgs)) changed += 1;
  }
}

console.log(`Updated ${changed} config file(s).`);

function parseArgs(argv) {
  const parsed = {};
  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i];
    if (!item.startsWith("-")) continue;

    const prefixLength = item.startsWith("--") ? 2 : 1;
    const equals = item.indexOf("=");
    if (equals >= 0) {
      parsed[item.slice(prefixLength, equals)] = item.slice(equals + 1);
      continue;
    }

    parsed[item.slice(prefixLength)] = argv[i + 1];
    i += 1;
  }
  return parsed;
}

function buildLoginUrl(parsedArgs) {
  const origin = getArg(parsedArgs, "origin");
  const clientId = getArg(parsedArgs, "client-id");
  const clientSecret = getArg(parsedArgs, "client-secret");
  if (!origin || !clientId || !clientSecret) return undefined;
  const url = new URL("/agent/login", origin);
  url.searchParams.set("clientId", clientId);
  url.searchParams.set("clientSecret", clientSecret);
  return url.toString();
}

function getArg(parsedArgs, name) {
  return parsedArgs[name] ?? parsedArgs[name.replaceAll("-", "_")];
}

function parseListArg(value) {
  if (!value) return [];
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

async function walk(dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...(await walk(fullPath)));
    else files.push(fullPath);
  }
  return files;
}

async function updateJsonFile(file, nextLoginUrl, nextCommand, nextArgs) {
  const original = await fs.readFile(file, "utf8");
  const data = JSON.parse(original);
  mutateJson(data, nextLoginUrl, nextCommand, nextArgs);

  const updated = `${JSON.stringify(data, null, 2)}\n`;
  if (updated === original) return false;

  await writeFileAtomic(file, updated);
  console.log(`updated ${path.relative(process.cwd(), file)}`);
  return true;
}

function mutateJson(value, nextLoginUrl, nextCommand, nextArgs) {
  if (Array.isArray(value)) {
    for (const child of value) mutateJson(child, nextLoginUrl, nextCommand, nextArgs);
    return;
  }

  if (!value || typeof value !== "object") return;

  if (isMcpServerConfig(value)) {
    if (Array.isArray(value.command)) {
      value.command = [nextCommand, ...nextArgs];
    } else {
      value.command = nextCommand;
      value.args = nextArgs;
    }
    delete value.cwd;
  }

  for (const [key, child] of Object.entries(value)) {
    if (key === "SA2_LOGIN_URL") {
      value[key] = nextLoginUrl;
      continue;
    }

    mutateJson(child, nextLoginUrl, nextCommand, nextArgs);
  }
}

function isMcpServerConfig(value) {
  const hasCommand = typeof value.command === "string" || Array.isArray(value.command);
  const env = value.env ?? value.environment;
  return hasCommand && env && typeof env === "object" && Object.prototype.hasOwnProperty.call(env, "SA2_LOGIN_URL");
}

async function updateTextFile(file, nextLoginUrl, nextCommand, nextArgs) {
  const original = await fs.readFile(file, "utf8");
  const jsonArgs = JSON.stringify(nextArgs);
  const shellJson = `"command":"${escapeJsonString(nextCommand)}","args":${jsonArgs}`;
  let updated = original
    .replace(/"SA2_LOGIN_URL":"[^"]*"/g, `"SA2_LOGIN_URL":"${escapeJsonString(nextLoginUrl)}"`)
    .replace(/SA2_LOGIN_URL:\s*"[^"]*"/g, `SA2_LOGIN_URL: "${escapeJsonString(nextLoginUrl)}"`)
    .replace(/"command":"[^"]+","args":\[[^\]]*\]/g, shellJson)
    .replace(/command:\s*"[^"]+"/g, `command: "${escapeJsonString(nextCommand)}"`)
    .replace(/args:\s*\[[^\]]*\]/g, `args: ${jsonArgs}`)
    .replace(/command:\s*"[^"]+",/g, `command: "${escapeJsonString(nextCommand)}",`)
    .replace(/args:\s*\[[^\]]*\],/g, `args: ${jsonArgs},`);

  if (updated === original) return false;

  await writeFileAtomic(file, updated);
  console.log(`updated ${path.relative(process.cwd(), file)}`);
  return true;
}

function normalizePath(value) {
  return value.replace(/\\/g, "/");
}

function escapeJsonString(value) {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

async function writeFileAtomic(file, content) {
  const tempFile = `${file}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tempFile, content, "utf8");
  await fs.rename(tempFile, file);
}
