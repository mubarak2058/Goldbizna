import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (name) => fs.readFileSync(path.join(root, name), "utf8");
const pos = read("pos.html");
const inventory = read("inventory.html");
const customers = read("customers.html");
const debts = read("debts.html");
const savings = read("savings.html");
const nav = read("app-nav.js");
const controlRoom = read("control-room.html");

const checks = [
  ["POS declares companyId before company-scoped Firestore queries", (() => { const declaration = pos.indexOf('const companyId=new URLSearchParams(location.search).get("companyId")||"";'); return declaration >= 0 && declaration < pos.indexOf("const salesSource=") && declaration < pos.indexOf("const debtsSource=") && declaration < pos.indexOf("const inventorySource="); })()],
  ["POS uses Firestore runTransaction for each sale", /await\s+runTransaction\s*\(\s*db\s*,\s*async\s+tx\s*=>/.test(pos)],
  ["POS checks invoice uniqueness inside the transaction", /const\s+saleSnap\s*=\s*await\s+tx\.get\(saleRef\)[\s\S]{0,300}saleSnap\.exists\(\)/.test(pos)],
  ["POS reads current inventory documents inside the transaction", /productRefs\.map\(entry\s*=>\s*tx\.get\(entry\.ref\)\)/.test(pos)],
  ["POS rejects missing products and insufficient live stock", /!snap\.exists\(\)/.test(pos) && /current\s*<\s*requested/.test(pos)],
  ["POS writes stock deductions and sale record in the same transaction", /updates\.forEach\(update\s*=>\s*tx\.update\(update\.ref/.test(pos) && /tx\.set\(saleRef,\s*sale\)/.test(pos)],
  ["POS caches the completed sale only after the cloud transaction", /\}\s*catch\(e\)\s*\{[\s\S]{0,500}\}\s*sales\.push\(sale\)/.test(pos)],
  ["Company-specific POS sales carry their company ID", /const\s+sale\s*=\s*\{id:invoiceNo,\.\.\.\(companyId\?\{companyId\}:\{\}\)/.test(pos)],
  ["Inventory listener filters by company ID and uses live snapshots", /query\(inventoryRef,where\("companyId","==",companyId\)\)/.test(inventory) && /onSnapshot\(inventorySource/.test(inventory)],
  ["New inventory products retain their company ID", /\.\.\.\(companyId\?\{companyId\}:\{\}\)/.test(inventory)],
  ["Inventory edits use a Firestore transaction", /runTransaction/.test(inventory) && /await\s+runTransaction\(db,async\s+tx\s*=>/.test(inventory)],
  ["Inventory edit transaction reads the latest product before updating", /const\s+latest\s*=\s*await\s+tx\.get\(productRef\)/.test(inventory) && /tx\.update\(productRef/.test(inventory)],
  ["Customers page listens for live customer and sales changes", /onSnapshot\(customersSource/.test(customers) && /onSnapshot\(salesSource/.test(customers)],
  ["Company-specific customer and sales views are filtered by company ID", /where\('companyId',\s*'==',\s*companyId\)/.test(customers)],
  ["New customer records keep their company ID", /\.\.\.\(companyId\?\{companyId\}:\{\}\)/.test(customers)],
  ["Company-specific customer views exclude other-company local caches", /localSales=localSales\.filter\(x=>x&&x\.companyId===companyId\)/.test(customers) && /localCustomers=localCustomers\.filter\(x=>x&&x\.companyId===companyId\)/.test(customers)],
  ["POS credit sales create a matching debt record atomically", /paymentMethod===.Credit./.test(pos) && /tx\.set\(debtRef/.test(pos)],
  ["POS summary receives live company-scoped sales and debt updates", /onSnapshot\(salesSource/.test(pos) && /onSnapshot\(debtsSource/.test(pos) && /salesCloudReady\?cloudSales/.test(pos)],
  ["Debt ledger listens for live Firestore updates", /onSnapshot\(debtsSource/.test(debts)],
  ["Debt payments update balances and payment history in one transaction", /runTransaction\(db,async tx/.test(debts) && /tx\.set\(paymentRef/.test(debts) && /tx\.update\(debtRef/.test(debts)],
  ["Savings and savings customers use live company-scoped listeners", /onSnapshot\(savingsSource/.test(savings) && /onSnapshot\(customersSource/.test(savings) && /where\("companyId","==",companyId\)/.test(savings)],
  ["New savings and savings customers retain company ID", /\.\.\.\(companyId\?\{companyId\}:\{\}\)/.test(savings)],
  ["Navigation preserves the active company ID", /companySuffix/.test(nav) && /a\.href = href \+ companySuffix/.test(nav)],
  ["Control Room opens company-scoped customer, debt and savings pages", /Customers.*customers\.html.*Debts.*debts\.html.*Savings.*savings\.html/.test(controlRoom)],
];

let failed = 0;
for (const [label, passed] of checks) {
  console.log(`${passed ? "PASS" : "FAIL"} · ${label}`);
  if (!passed) failed++;
}
console.log(`\\nPOS concurrency checks: ${checks.length - failed}/${checks.length} passed.`);
if (failed) process.exit(1);
