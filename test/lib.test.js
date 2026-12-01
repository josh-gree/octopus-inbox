import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildNote,
  candidateFilename,
  decodeBase64,
  deriveTitle,
  encodeBase64,
  filenameDate,
  fmField,
  noteTitle,
  normalizeTags,
  skippedTags,
  preview,
  renderMarkdown,
  slugify,
  splitFrontmatter,
  touchUpdated,
  uniqueFilename,
} from "../lib.js";

const now = new Date(2026, 11, 1, 14, 54);

test("slugify matches scripts/capture.py", () => {
  assert.equal(slugify("Investigate simple phone inbox capture"), "Investigate-Simple-Phone-Inbox-Capture");
  assert.equal(slugify("  follow up w/ Alex!! "), "Follow-Up-W-Alex");
  assert.equal(slugify("MacBook bootstrap"), "Macbook-Bootstrap");
  assert.equal(slugify("🐙"), "Note");
  assert.equal(slugify("a".repeat(30) + " " + "b".repeat(30)).length, 48);
  assert.ok(!slugify("x".repeat(47) + " yy").endsWith("-"));
});

test("filenames follow the vault convention, with -1, -2 suffixes", () => {
  assert.equal(candidateFilename(now, "Phone sync test"), "2026-12-01-1454-Phone-Sync-Test.md");
  const taken = new Set(["2026-12-01-1454-Phone-Sync-Test.md", "2026-12-01-1454-Phone-Sync-Test-1.md"]);
  assert.equal(uniqueFilename(now, "Phone sync test", taken), "2026-12-01-1454-Phone-Sync-Test-2.md");
  assert.equal(filenameDate("2026-12-01-1454-X.md").getTime(), now.getTime());
});

test("title falls back to the first line of the body", () => {
  assert.equal(deriveTitle("", "Buy milk\nand eggs"), "Buy milk");
  assert.equal(deriveTitle("  Real title ", "body"), "Real title");
});

test("tags are normalised like capture.py", () => {
  assert.deepEqual(normalizeTags("Onboarding, #People ,inbox,,"), ["inbox", "onboarding", "people"]);
  assert.deepEqual(normalizeTags("one, two, 3, 67, q4, --"), ["inbox", "one", "two", "q4"]);
  assert.deepEqual(skippedTags("one, 3, 67, q4"), ["3", "67"]);
});

test("buildNote produces capture.py-shaped markdown", () => {
  const text = buildNote({ title: "", body: "  Ring the bank\nabout the card ", tags: "admin", now });
  assert.equal(
    text,
    "---\ntype: inbox\nstatus: inbox\ncreated: 2026-12-01\nupdated: 2026-12-01\npara: inbox\ntags: [inbox, admin]\n" +
      'summary: ""\nai_processed: false\n---\n\n# Ring the bank\n\nRing the bank\nabout the card\n',
  );
});

test("frontmatter round-trips and `updated` is bumped", () => {
  const text = buildNote({ title: "T", body: "b", tags: "", now });
  const { frontmatter, body } = splitFrontmatter(text);
  assert.equal(frontmatter + body, text);
  assert.equal(body, "\n# T\n\nb\n");
  const bumped = touchUpdated(frontmatter, "2026-12-25");
  assert.equal(fmField(bumped, "updated"), "2026-12-25");
  assert.equal(fmField(bumped, "created"), "2026-12-01");
  const added = touchUpdated("---\ntype: inbox\n---\n", "2026-12-25");
  assert.equal(added, "---\ntype: inbox\nupdated: 2026-12-25\n---\n");
  assert.deepEqual(splitFrontmatter("no fm"), { frontmatter: "", body: "no fm" });
});

test("titles and previews for the list", () => {
  const text = '---\nsummary: "One line."\n---\n\n# Heading\n\nBody';
  assert.equal(noteTitle(text, "2026-12-01-1454-File.md"), "Heading");
  assert.equal(noteTitle("no heading", "2026-12-01-1454-Some-File.md"), "Some File");
  assert.equal(preview(text), "One line.");
  assert.equal(preview('---\nsummary: ""\n---\n# H\n\nFirst para'), "First para");
});

test("base64 handles UTF-8", () => {
  const s = "Café 🐙 — “quotes”";
  assert.equal(decodeBase64(encodeBase64(s)), s);
  assert.equal(decodeBase64("SGVs\nbG8="), "Hello");
});

test("markdown renderer escapes HTML and handles vault syntax", () => {
  const html = renderMarkdown(
    "# Hi <b>\n\n- [ ] task **bold**\n- [x] done\n\nSee [[Chris-Williams|Chris]] and [site](https://x.dev).\n\n> [!note]- Raw Notes\n> raw <script>",
  );
  assert.ok(html.includes("<h1>Hi &lt;b&gt;</h1>"));
  assert.ok(html.includes('<input type="checkbox" disabled> task <strong>bold</strong>'));
  assert.ok(html.includes("checked"));
  assert.ok(html.includes('<span class="wikilink">Chris</span>'));
  assert.ok(html.includes('<a href="https://x.dev" target="_blank" rel="noopener">site</a>'));
  assert.ok(html.includes('<details class="callout"><summary>Raw Notes</summary>'));
  assert.ok(!html.includes("<script>"));
  assert.ok(!renderMarkdown("[x](javascript:alert(1))").includes("<a"));
});
