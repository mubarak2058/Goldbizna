import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const htmlFiles = [];

function walk(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === ".git" || entry.name === "node_modules") continue;
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.isFile() && full.toLowerCase().endsWith(".html")) htmlFiles.push(full);
  }
}

walk(root);
const failures = [];
let checkedReferences = 0;

for (const file of htmlFiles) {
  const html = fs.readFileSync(file, "utf8");
  const pattern = /\b(?:href|src)\s*=\s*(["'])(.*?)\1/gi;
  for (const match of html.matchAll(pattern)) {
    const raw = match[2].trim();
    if (!raw || raw.startsWith("#") || /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(raw)) continue;
    if (raw.includes("${") || raw.includes("{{")) continue;

    const pathname = raw.split(/[?#]/, 1)[0];
    if (!pathname) continue;
    let decoded;
    try {
      decoded = decodeURIComponent(pathname);
    } catch {
      failures.push(`${path.relative(root, file)}: invalid encoded URL "${raw}"`);
      continue;
    }

    const target = path.resolve(root, decoded.replace(/^\/+/, ""));
    if (target !== root && !target.startsWith(root + path.sep)) {
      failures.push(`${path.relative(root, file)}: path escapes site root "${raw}"`);
      continue;
    }
    const candidate = fs.existsSync(target) && fs.statSync(target).isDirectory()
      ? path.join(target, "index.html")
      : target;
    checkedReferences++;
    if (!fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) {
      failures.push(`${path.relative(root, file)}: missing local target "${raw}"`);
    }
  }
}

console.log(`Checked ${htmlFiles.length} HTML pages and ${checkedReferences} local links/assets.`);
if (failures.length) {
  console.error("Site integrity check failed:");
  for (const failure of failures) console.error(" - " + failure);
  process.exit(1);
}
console.log("Site integrity check passed.");
