import test from "node:test";
import assert from "node:assert/strict";
import { parsePatch, placeFindings } from "./patch";

test("lines are numbered on both sides across hunks", () => {
  const lines = parsePatch("@@ -1,2 +1,2 @@\n a\n-b\n+c\n@@ -10 +10,2 @@ function f() {\n d\n+e\n\\ No newline at end of file");
  assert.deepEqual(lines.map((l) => [l.kind, l.oldLine, l.newLine, l.text]), [
    ["hunk", null, null, "@@ -1,2 +1,2 @@"],
    ["context", 1, 1, "a"],
    ["del", 2, null, "b"],
    ["add", null, 2, "c"],
    ["hunk", null, null, "@@ -10 +10,2 @@ function f() {"],
    ["context", 10, 10, "d"],
    ["add", null, 11, "e"],
  ]);
});

test("an empty patch has no lines", () => {
  assert.deepEqual(parsePatch(""), []);
});

test("findings sit on their new-file line, only hunks with findings are kept", () => {
  const lines = parsePatch("@@ -1,2 +1,2 @@\n a\n+b\n@@ -20 +20,2 @@\n c\n+d");
  const placed = placeFindings(lines, [{ line: 21 }, { line: 99 }, { line: 21 }]);
  assert.deepEqual(placed.hunks.map((hunk) => hunk[0].text), ["@@ -20 +20,2 @@"]);
  assert.equal(placed.byLine.get(21)?.length, 2);
  assert.deepEqual(placed.unplaced, [{ line: 99 }]);
  assert.equal(placed.hiddenHunks, 1);
});
