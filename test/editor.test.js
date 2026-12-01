import { test } from "node:test";
import assert from "node:assert/strict";
import { EditorState, headingSpec, prefixSpec, wikilinkSpec, wrapSpec } from "../vendor/editor.js";
import { EditorSelection } from "../vendor/editor.js";

const at = (doc, anchor, head = anchor) => EditorState.create({ doc, selection: EditorSelection.single(anchor, head) });
const run = (state, spec) => state.update(spec).state;

test("bold wraps and unwraps the selection", () => {
  let s = at("make this bold", 10, 14);
  s = run(s, wrapSpec(s, "**"));
  assert.equal(s.doc.toString(), "make this **bold**");
  assert.equal(s.sliceDoc(s.selection.main.from, s.selection.main.to), "bold");
  s = run(s, wrapSpec(s, "**"));
  assert.equal(s.doc.toString(), "make this bold");
});

test("bold on an empty selection puts the cursor between the marks", () => {
  let s = at("x ", 2);
  s = run(s, wrapSpec(s, "**"));
  assert.equal(s.doc.toString(), "x ****");
  assert.equal(s.selection.main.head, 4);
});

test("list / task / quote prefixes toggle and replace each other", () => {
  let s = at("one\ntwo", 0, 7);
  s = run(s, prefixSpec(s, "- "));
  assert.equal(s.doc.toString(), "- one\n- two");
  s = run(s, prefixSpec(s, "- [ ] "));
  assert.equal(s.doc.toString(), "- [ ] one\n- [ ] two");
  s = run(s, prefixSpec(s, "- [ ] "));
  assert.equal(s.doc.toString(), "one\ntwo");
  s = run(s, prefixSpec(s, "> "));
  assert.equal(s.doc.toString(), "> one\n> two");
});

test("heading cycles none → # → ## → ### → none", () => {
  let s = at("Title", 2);
  const seen = [];
  for (let i = 0; i < 4; i++) {
    s = run(s, headingSpec(s));
    seen.push(s.doc.toString());
  }
  assert.deepEqual(seen, ["# Title", "## Title", "### Title", "Title"]);
});

test("wikilink brackets go around the cursor", () => {
  let s = at("see ", 4);
  s = run(s, wikilinkSpec(s));
  assert.equal(s.doc.toString(), "see [[]]");
  assert.equal(s.selection.main.head, 6);
});
