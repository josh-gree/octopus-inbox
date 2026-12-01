import { test } from "node:test";
import assert from "node:assert/strict";
import {
  attachmentFilename,
  applyCapture,
  buildCapture,
  parseCapture,
  captureTitle,
  dictationText,
  mergeSpeechResults,
  paraEntities,
  parseShare,
  candidateFilename,
  decodeBase64,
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
  assert.equal(candidateFilename(now, "Phone sync test", 2), "2026-12-01-1454-Phone-Sync-Test-2.md");
  assert.equal(filenameDate("2026-12-01-1454-X.md").getTime(), now.getTime());
});

test("title rules match Raycast", () => {
  assert.equal(captureTitle({ notes: "## Buy milk\nand eggs" }), "Buy milk");
  assert.equal(captureTitle({ title: "  Real title ", notes: "body" }), "Real title");
  assert.equal(captureTitle({ url: "https://www.example.com/blog/my-post.html" }), "example.com - my post");
  assert.equal(captureTitle({ attachments: [{ name: "x.jpg", originalFilename: "IMG_2041.JPG" }] }), "IMG 2041");
  assert.equal(captureTitle({}), "Quick Capture");
});

test("attachment names", () => {
  assert.equal(attachmentFilename(now, "My Photo (1).JPG"), "2026-12-01-1454-My-Photo-1.jpg");
  assert.equal(attachmentFilename(now, "noext", 2), "2026-12-01-1454-noext-2.bin");
});

test("share data and project pickers", () => {
  assert.deepEqual(parseShare({ title: "Page", text: "Look https://x.dev/a" }), { title: "Page", url: "https://x.dev/a", notes: "Look" });
  assert.deepEqual(parseShare({ url: "https://x.dev", text: "https://x.dev" }), { title: "", url: "https://x.dev", notes: "" });
  assert.deepEqual(
    paraEntities([
      { name: "Phone-Inbox", type: "tree", children: ["Phone-Inbox.md"] },
      { name: "Glossary", type: "tree", children: ["_Glossary.md"] },
      { name: "_Projects.md", type: "blob" },
    ]),
    [
      { label: "Glossary", wikilink: "_Glossary" },
      { label: "Phone Inbox", wikilink: "Phone-Inbox" },
    ],
  );
});

test("tags are normalised like capture.py", () => {
  assert.deepEqual(normalizeTags("Onboarding, #People ,inbox,,"), ["inbox", "onboarding", "people"]);
  assert.deepEqual(normalizeTags("one, two, 3, 67, q4, --"), ["inbox", "one", "two", "q4"]);
  assert.deepEqual(skippedTags("one, 3, 67, q4"), ["3", "67"]);
});

test("buildCapture writes Raycast-shaped notes (full parity: tools/parity-raycast.mjs)", () => {
  const { title, content } = buildCapture({ notes: "  Ring the bank\nabout the card ", tags: "admin, 3", url: "https://x.dev", project: "Phone-Inbox", now });
  assert.equal(title, "Ring the bank");
  assert.equal(
    content,
    '---\ntype: inbox\nstatus: inbox\ncreated: 2026-12-01\nupdated: 2026-12-01\npara: inbox\nproject: "[[Phone-Inbox]]"\nsource: "https://x.dev"\n' +
      'tags: [inbox, admin, link]\nsummary: ""\nai_processed: false\n---\n\n# Ring the bank\n\n**Source:** [https://x.dev](https://x.dev)\n\nRing the bank\nabout the card\n',
  );
});

test("frontmatter round-trips and `updated` is bumped", () => {
  const { content: text } = buildCapture({ title: "T", notes: "b", now });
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
  assert.equal(preview("# H\n\n**Source:** [x](https://x.dev)\n\nWorth **sharing** with [[Chris-Williams|Chris]]"), "Worth sharing with Chris");
  assert.equal(preview("# H\n\n- [ ] How often do we [ship](https://x.dev)?"), "How often do we ship?");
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

test("image and file embeds", () => {
  const html = renderMarkdown("![[2026-12-01-1454-IMG.jpg]]\n\n![[notes.pdf]]\n\n![pic](https://x.dev/a.png)\n\n![[a\"b.png|300]]");
  assert.ok(html.includes('<img class="embed" data-vault-src="2026-12-01-1454-IMG.jpg"'));
  assert.ok(html.includes('data-vault-file="notes.pdf"'));
  assert.ok(html.includes('<img class="embed" src="https://x.dev/a.png" alt="pic"'));
  assert.ok(html.includes('data-vault-src="a&quot;b.png"'));
  assert.ok(!html.includes("!<span"));
});

test("edit round-trip: parse then apply gives back the same note", () => {
  const cases = [
    { notes: "Just a thought" },
    { title: "Explicit", notes: "body\n\n## Sub\n- [ ] task", tags: "idea, reading-list", project: "Phone-Inbox", area: "_Glossary" },
    { url: "https://www.example.com/blog/my-post.html" },
    { title: "Shared", url: 'https://example.com/"q"', notes: "why" },
    { url: "https://example.com/pic.png" },
    { attachments: [{ name: "2026-12-01-1454-IMG.jpg", originalFilename: "IMG.jpg" }] },
    { notes: "two", attachments: [{ name: "a.pdf", originalFilename: "a.pdf" }, { name: "b.csv", originalFilename: "b.csv" }] },
    { url: "https://x.dev", attachments: [{ name: "c.png", originalFilename: "c.png" }] },
  ];
  for (const c of cases) {
    const { content } = buildCapture({ ...c, now });
    const f = parseCapture(content);
    const again = applyCapture(content, { ...f, attachments: f.attachments.map((name) => ({ name })) }, "2026-12-01");
    assert.equal(again, content, JSON.stringify(c));
  }
});

test("edit keeps frontmatter it doesn't own, in place", () => {
  const text =
    '---\ntype: inbox\nstatus: inbox\ncreated: 2026-11-26\nupdated: 2026-11-26\npara: inbox\ntags:\n  - inbox\n  - people\nsummary: "S."\nai_processed: false\npeople: ["[[Chris-Williams]]"]\nproject: "[[Technical-Onboarding]]"\n---\n\n# Questions\n\nAsk [[Chris-Williams|Chris]].\n\n## Part\n\n1. One\n';
  const f = parseCapture(text);
  assert.deepEqual(
    { title: f.title, tags: f.tags, project: f.project, area: f.area, url: f.url, attachments: f.attachments },
    { title: "Questions", tags: "people", project: "Technical-Onboarding", area: "", url: "", attachments: [] },
  );
  const same = applyCapture(text, { ...f, attachments: [] }, "2026-11-26");
  assert.equal(same, text.replace("tags:\n  - inbox\n  - people", "tags: [inbox, people]"));
  const edited = applyCapture(text, { ...f, notes: f.notes + "\nMore.", area: "_Glossary", attachments: [{ name: "p.jpg" }] }, "2026-12-01");
  assert.ok(edited.includes('updated: 2026-12-01\npara: inbox\narea: "[[_Glossary]]"') === false);
  assert.ok(edited.includes('area: "[[_Glossary]]"\nsummary: "S."'));
  assert.ok(edited.includes('people: ["[[Chris-Williams]]"]\nproject: "[[Technical-Onboarding]]"\n---'));
  assert.ok(edited.includes("created: 2026-11-26\nupdated: 2026-12-01"));
  assert.ok(edited.endsWith("1. One\nMore.\n\n## Attachments\n\n![[p.jpg]]\n"));
});

test("dictation joins phrases naturally", () => {
  assert.equal(dictationText("", "buy milk"), "Buy milk");
  assert.equal(dictationText("Buy milk", "and eggs"), " and eggs");
  assert.equal(dictationText("Buy milk.", "then call mum"), " Then call mum");
  assert.equal(dictationText("Buy milk. ", "then call mum"), "Then call mum");
  assert.equal(dictationText("Notes\n", "first point"), "First point");
  assert.equal(dictationText("- ", "keep it simple"), "Keep it simple");
  assert.equal(dictationText("- [ ] ", "make a token"), "Make a token");
  assert.equal(dictationText("x", "   "), "");
});

test("speech results merge, dropping Android's repeated prefixes", () => {
  assert.equal(mergeSpeechResults(["pick up", " the milk"]), "pick up the milk");
  assert.equal(mergeSpeechResults(["pick up", "pick up the milk", "pick up the milk today"]), "pick up the milk today");
  assert.equal(mergeSpeechResults(["call the bank", "and the dentist"]), "call the bank and the dentist");
  assert.equal(mergeSpeechResults(["Hello world", "hello"]), "Hello world");
  assert.equal(mergeSpeechResults(["", "  "]), "");
});
