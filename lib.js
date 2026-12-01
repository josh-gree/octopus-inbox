// Pure helpers shared by the app and the tests. No DOM, no network.

const pad = (n) => String(n).padStart(2, "0");

/** Same rules as scripts/capture.py `slugify` in the vault. */
export function slugify(text, maxLen = 48) {
  let cleaned = String(text).trim().replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  if (!cleaned) cleaned = "Note";
  const parts = cleaned
    .split("-")
    .filter(Boolean)
    .map((p) => p[0].toUpperCase() + p.slice(1).toLowerCase());
  const slug = parts.join("-").slice(0, maxLen).replace(/-+$/, "");
  return slug || "Note";
}

export const localDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const stamp = (d) => `${localDate(d)}-${pad(d.getHours())}${pad(d.getMinutes())}`;

export function deriveTitle(title, body) {
  const t = (title || "").trim();
  if (t) return t;
  const first = String(body || "").trim().split(/\r?\n/)[0] || "";
  return first.slice(0, 60).trim() || "Note";
}

/** `YYYY-MM-DD-HHMM-Slug.md`, then `-1`, `-2`, ... if taken (like capture.py). */
export function candidateFilename(now, title, attempt = 0) {
  const base = `${stamp(now)}-${slugify(title)}`;
  return attempt === 0 ? `${base}.md` : `${base}-${attempt}.md`;
}

export function uniqueFilename(now, title, existing) {
  for (let i = 0; ; i++) {
    const name = candidateFilename(now, title, i);
    if (!existing.has(name)) return name;
  }
}

const cleanTag = (part) => part.trim().toLowerCase().replace(/[^a-z0-9-]/g, "");
// Obsidian tags need at least one letter; "3" or "67" would also be YAML numbers.
const validTag = (t) => /[a-z]/.test(t);

export function normalizeTags(raw) {
  const tags = ["inbox"];
  for (const part of String(raw || "").split(",")) {
    const t = cleanTag(part);
    if (validTag(t) && !tags.includes(t)) tags.push(t);
  }
  return tags;
}

/** Tags the user typed that will be skipped (no letters). */
export function skippedTags(raw) {
  return String(raw || "")
    .split(",")
    .map((p) => p.trim())
    .filter((p) => p && !validTag(cleanTag(p)));
}

/** Note content identical in shape to scripts/capture.py output. */
export function buildNote({ title, body, tags, now }) {
  const today = localDate(now);
  const text = String(body || "").trim();
  return (
    "---\n" +
    "type: inbox\n" +
    "status: inbox\n" +
    `created: ${today}\n` +
    `updated: ${today}\n` +
    "para: inbox\n" +
    `tags: [${normalizeTags(tags).join(", ")}]\n` +
    'summary: ""\n' +
    "ai_processed: false\n" +
    "---\n\n" +
    `# ${deriveTitle(title, text)}\n\n` +
    `${text}\n`
  );
}

const FM_RE = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

/** Split into the raw frontmatter block (kept byte-for-byte) and the body. */
export function splitFrontmatter(text) {
  const m = FM_RE.exec(text);
  if (!m) return { frontmatter: "", body: text };
  return { frontmatter: m[0], body: text.slice(m[0].length) };
}

export function touchUpdated(frontmatter, date) {
  if (!frontmatter) return frontmatter;
  if (/^updated:.*$/m.test(frontmatter)) return frontmatter.replace(/^updated:.*$/m, `updated: ${date}`);
  return frontmatter.replace(/\r?\n---[ \t]*(\r?\n|$)/, `\nupdated: ${date}\n---$1`);
}

export function fmField(frontmatter, key) {
  const m = new RegExp(`^${key}:[ \\t]*(.*)$`, "m").exec(frontmatter || "");
  if (!m) return "";
  return m[1].trim().replace(/^(["'])(.*)\1$/, "$2");
}

export function noteTitle(text, filename) {
  const { body } = splitFrontmatter(text || "");
  const h = /^#[ \t]+(.+)$/m.exec(body);
  if (h) return h[1].trim();
  return filename.replace(/\.md$/, "").replace(/^\d{4}-\d{2}-\d{2}-\d{4}-/, "").replace(/-/g, " ");
}

/** "2026-12-01-1454-..." -> Date (local), or null. */
export function filenameDate(filename) {
  const m = /^(\d{4})-(\d{2})-(\d{2})-(\d{2})(\d{2})-/.exec(filename);
  if (!m) return null;
  return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
}

export function preview(text, max = 140) {
  const { frontmatter, body } = splitFrontmatter(text || "");
  const summary = fmField(frontmatter, "summary");
  if (summary) return summary.slice(0, max);
  const line = body
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith("#"));
  return (line || "").slice(0, max);
}

// UTF-8 safe base64 for the GitHub contents API.
export function encodeBase64(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export function decodeBase64(b64) {
  const bin = atob(String(b64).replace(/\s+/g, ""));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

// --- Minimal, safe Markdown renderer (escapes everything first) ---

export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

function inline(raw) {
  let s = escapeHtml(raw);
  const codes = [];
  s = s.replace(/`([^`]+)`/g, (_, c) => `\u0000${codes.push(c) - 1}\u0000`);
  s = s.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, t, a) => `<span class="wikilink">${a || t}</span>`);
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  s = s.replace(/(^|[^*\w])\*([^*\s][^*]*)\*/g, "$1<em>$2</em>");
  s = s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[i]}</code>`);
  return s;
}

export function renderMarkdown(md) {
  const lines = String(md || "").replace(/\r\n/g, "\n").split("\n");
  const out = [];
  let para = [];
  let list = null; // { tag, items: [] }

  const flushPara = () => {
    if (para.length) out.push(`<p>${para.map(inline).join("<br>")}</p>`);
    para = [];
  };
  const flushList = () => {
    if (list) out.push(`<${list.tag}>${list.items.join("")}</${list.tag}>`);
    list = null;
  };
  const flush = () => {
    flushPara();
    flushList();
  };
  const pushItem = (tag, html) => {
    flushPara();
    if (!list || list.tag !== tag) {
      flushList();
      list = { tag, items: [] };
    }
    list.items.push(html);
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let m;
    if (/^\s*```/.test(line)) {
      flush();
      const code = [];
      while (++i < lines.length && !/^\s*```/.test(lines[i])) code.push(lines[i]);
      out.push(`<pre><code>${escapeHtml(code.join("\n"))}</code></pre>`);
    } else if ((m = /^(#{1,6})\s+(.*)$/.exec(line))) {
      flush();
      out.push(`<h${m[1].length}>${inline(m[2])}</h${m[1].length}>`);
    } else if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) {
      flush();
      out.push("<hr>");
    } else if ((m = /^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/.exec(line))) {
      const done = m[1] !== " ";
      pushItem("ul", `<li class="task${done ? " done" : ""}"><input type="checkbox" disabled${done ? " checked" : ""}> ${inline(m[2])}</li>`);
    } else if ((m = /^\s*[-*+]\s+(.*)$/.exec(line))) {
      pushItem("ul", `<li>${inline(m[1])}</li>`);
    } else if ((m = /^\s*\d+[.)]\s+(.*)$/.exec(line))) {
      pushItem("ol", `<li>${inline(m[1])}</li>`);
    } else if (/^\s*>/.test(line)) {
      flush();
      const quote = [];
      for (; i < lines.length && /^\s*>/.test(lines[i]); i++) quote.push(lines[i].replace(/^\s*>\s?/, ""));
      i--;
      const callout = /^\[!(\w+)\]([+-]?)\s*(.*)$/.exec(quote[0] || "");
      if (callout) {
        const title = callout[3] || callout[1];
        const open = callout[2] === "-" ? "" : " open";
        out.push(`<details class="callout"${open}><summary>${inline(title)}</summary>${renderMarkdown(quote.slice(1).join("\n"))}</details>`);
      } else {
        out.push(`<blockquote>${renderMarkdown(quote.join("\n"))}</blockquote>`);
      }
    } else if (!line.trim()) {
      flush();
    } else {
      flushList();
      para.push(line);
    }
  }
  flush();
  return out.join("\n");
}
