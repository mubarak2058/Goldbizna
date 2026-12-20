import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (name) => fs.readFileSync(path.join(root, name), "utf8");
const pos = read("pos.html");
const inventory = read("inventory.html");

const checks = [
  ["POS uses Firestore runTransaction for each sale", /await\s+runTransaction\s*\(\s*db\s*,\s*async\s+tx\s*=>/.test(pos)],
  ["POS checks invoice uniqueness inside the transaction", /const\s+saleSnap\s*=\s*await\s+tx\.get\(saleRef\)[\s\S]{0,300}saleSnap\.exists\(\)/.test(pos)],
  ["POS reads current inventory documents inside the transaction", /productRefs\.map\(entry\s*=>\s*tx\.get\(entry\.ref\)\)/.test(pos)],
  ["POS rejects missing products and insufficient live stock", /!snap\.exists\(\)/.test(pos) && /current\s*<\s*requested/.test(pos)],
  ["POS writes stock deductions and sale record in the same transaction", /updates\.forEach\(update\s*=>\s*tx\.update\(update\.ref/.test(pos) && /tx\.set\(saleRef,\s*sale\)/.test(pos)],
  ["POS caches the completed sale only after the cloud transaction", /\}\s*catch\(e\)\s*\{[\s\S]{0,500}\}\s*sales\.push\(sale\)/.test(pos)],
  ["Company-specific POS sales carry their company ID", /const\s+sale\s*=\s*\{id:invoiceNo,\.\.\.\(companyId\?\{companyId\}:\{\}\)/.test(pos)],
  ["Inventory listener filters by company ID and uses live snapshots", /query\(inventoryRef,where\("companyId","==",companyId\)\)/.test(inventory) && /onSnapshot\(inventorySource/.test(inventory)],
  ["New inventory products retain their company ID", /\.\.\.\(companyId\?\{companyId\}:\{\}\)/.test(inventory)],
];

let failed = 0;
for (const [label, passed] of checks) {
  console.log(`${passed ? "PASS" : "FAIL"} · ${label}`);
  if (!passed) failed++;
}
console.log(`\\nPOS concurrency checks: ${checks.length - failed}/${checks.length} passed.`);
if (failed) process.exit(1);
