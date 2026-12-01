import test from "node:test";
import assert from "node:assert/strict";
import { normalizeKenyanPhone } from "../lib/phone.js";

test("normalizes common Kenyan mobile formats", () => {
  assert.equal(normalizeKenyanPhone("0712345678"), "+254712345678");
  assert.equal(normalizeKenyanPhone("+254712345678"), "+254712345678");
  assert.equal(normalizeKenyanPhone("254712345678"), "+254712345678");
  assert.equal(normalizeKenyanPhone("712345678"), "+254712345678");
  assert.equal(normalizeKenyanPhone("001254712345678"), "");
  assert.equal(normalizeKenyanPhone("+254 712-345-678"), "+254712345678");
});

test("rejects invalid and non-Kenyan numbers", () => {
  assert.equal(normalizeKenyanPhone("071234567"), "");
  assert.equal(normalizeKenyanPhone("07999999999"), "");
  assert.equal(normalizeKenyanPhone("+255712345678"), "");
  assert.equal(normalizeKenyanPhone("not a phone"), "");
  assert.equal(normalizeKenyanPhone(null), "");
});
