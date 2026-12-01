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

// ---------- Capture: mirrors raycast/src/lib/vault.ts `saveInboxCapture` ----------

export const ATTACHMENTS_DIR = "90_System/Attachments";

const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".heic", ".svg", ".bmp", ".tiff", ".tif", ".avif"]);
const EMBEDDABLE_EXTENSIONS = new Set([...IMAGE_EXTENSIONS, ".pdf", ".mp3", ".wav", ".m4a", ".ogg", ".mp4", ".mov", ".webm"]);

/** Split "photo.final.JPG" into { name: "photo.final", ext: ".JPG" } like Node's path.parse. */
export function parseFilename(filename) {
  const base = String(filename).split(/[\\/]/).pop() || "";
  const i = base.lastIndexOf(".");
  if (i <= 0) return { name: base, ext: "" };
  return { name: base.slice(0, i), ext: base.slice(i) };
}

export const isImageName = (n) => IMAGE_EXTENSIONS.has(parseFilename(n).ext.toLowerCase());
export const isEmbeddableName = (n) => EMBEDDABLE_EXTENSIONS.has(parseFilename(n).ext.toLowerCase());

export function isHttpUrl(value) {
  const trimmed = String(value || "").trim();
  if (!/^https?:\/\/\S+$/i.test(trimmed)) return false;
  try {
    const p = new URL(trimmed);
    return p.protocol === "http:" || p.protocol === "https:";
  } catch {
    return false;
  }
}

export function isDirectImageUrl(url) {
  try {
    return isImageName(new URL(url).pathname);
  } catch {
    return false;
  }
}

export function sanitizeAttachmentBaseName(name, maxLen = 48) {
  const cleaned = String(name).trim().replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  return (cleaned || "attachment").slice(0, maxLen).replace(/-+$/g, "") || "attachment";
}

/** `YYYY-MM-DD-HHMM-base.ext`, then `-1`, `-2`... (copyAttachmentToVault). */
export function attachmentFilename(now, originalFilename, attempt = 0) {
  const { name, ext } = parseFilename(originalFilename);
  const base = `${stamp(now)}-${sanitizeAttachmentBaseName(name)}`;
  const e = ext.toLowerCase() || ".bin";
  return attempt === 0 ? `${base}${e}` : `${base}-${attempt}${e}`;
}

export function deriveUrlFallbackTitle(url) {
  try {
    const p = new URL(url);
    const host = p.hostname.replace(/^www\./, "");
    const segments = p.pathname.split("/").filter(Boolean);
    if (segments.length > 0) {
      const last = decodeURIComponent(segments[segments.length - 1]).replace(/\.[a-z0-9]+$/i, "");
      if (last && last.length > 2) return `${host} - ${last.replace(/[-_]+/g, " ")}`.slice(0, 80);
    }
    return host;
  } catch {
    return "Web Link";
  }
}

const cleanTag = (part) =>
  part.trim().toLowerCase().replace(/^#/, "").replace(/\s+/g, "-").replace(/[^a-z0-9-]/g, "").replace(/^-+|-+$/g, "");
// Obsidian tags need at least one letter; "3" or "67" would also be YAML numbers.
const validTag = (t) => /[a-z]/.test(t);

export function normalizeTags(raw, extraTags = []) {
  const tags = ["inbox"];
  for (const part of [...String(raw || "").split(","), ...extraTags]) {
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

const yamlEscape = (v) => v.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r?\n/g, " ");

/** Title rules from the Raycast capture: given title > notes > URL > attachments > "Quick Capture". */
export function captureTitle({ title = "", notes = "", url = "", attachments = [] }) {
  const t = title.trim();
  if (t) return t;
  const n = notes.trim();
  if (n) {
    const first = n.split(/\r?\n/)[0].replace(/^#+\s*/, "").slice(0, 72).trim();
    if (first) return first;
  }
  if (url.trim()) return deriveUrlFallbackTitle(url.trim());
  if (attachments.length === 1) {
    const orig = parseFilename(attachments[0].originalFilename).name.replace(/[-_]+/g, " ").trim();
    return orig || (isImageName(attachments[0].name) ? "Image Capture" : "File Capture");
  }
  if (attachments.length > 1) {
    const allImages = attachments.every((a) => isImageName(a.name));
    return allImages ? `Images Capture (${attachments.length})` : `Files Capture (${attachments.length})`;
  }
  return "Quick Capture";
}

function captureExtraTags(url, attachments) {
  const extra = [];
  if (url) extra.push("link");
  if (attachments.some((a) => isImageName(a.name)) || (url && isDirectImageUrl(url))) extra.push("image");
  return extra;
}

/** The project / area / source / tags frontmatter lines a capture writes (in that order). */
function captureFmLines({ project = "", area = "", url = "", tags = "", attachments = [] }) {
  const u = url.trim();
  return {
    project: project.trim() ? `project: "[[${project.trim()}]]"` : null,
    area: area.trim() ? `area: "[[${area.trim()}]]"` : null,
    source: u ? `source: "${yamlEscape(u)}"` : null,
    tags: `tags: [${normalizeTags(tags, captureExtraTags(u, attachments)).join(", ")}]`,
  };
}

/** Body sections as Raycast lays them out: heading, source link, notes, attachments. */
function captureBody({ heading, label, notes = "", url = "", attachments = [] }) {
  const u = url.trim();
  const n = notes.trim();
  const body = heading ? [`# ${heading}`] : [];
  if (u) {
    body.push(`**Source:** [${label}](${u})`);
    if (isDirectImageUrl(u) && !attachments.some((a) => isImageName(a.name))) body.push(`![${label}](${u})`);
  }
  if (n) body.push(n);
  if (attachments.length) {
    const lines = attachments.map((a) => (isEmbeddableName(a.name) ? `![[${a.name}]]` : `- [[${a.name}]]`));
    body.push(n || u ? `## Attachments\n\n${lines.join("\n\n")}` : lines.join("\n\n"));
  }
  return body.join("\n\n");
}

/**
 * Build an inbox note exactly as the Raycast "Capture to Inbox" command does.
 * attachments: [{ name: saved vault filename, originalFilename }]
 */
export function buildCapture({ title = "", notes = "", url = "", attachments = [], tags = "", project = "", area = "", now }) {
  const today = localDate(now);
  const finalTitle = captureTitle({ title, notes, url, attachments });
  const l = captureFmLines({ project, area, url, tags, attachments });
  const fm = ["---", "type: inbox", "status: inbox", `created: ${today}`, `updated: ${today}`, "para: inbox"];
  for (const k of ["project", "area", "source"]) if (l[k]) fm.push(l[k]);
  fm.push(l.tags, 'summary: ""', "ai_processed: false", "---");
  const label = title.trim() || url.trim();
  const body = captureBody({ heading: finalTitle, label, notes, url, attachments });
  return { title: finalTitle, content: `${fm.join("\n")}\n\n${body}\n` };
}

const AUTO_TAGS = new Set(["inbox", "link", "image"]);
const EMBED_LINE = /^(?:!\[\[([^\]|]+)(?:\|[^\]]*)?\]\]|- \[\[([^\]|]+)\]\])\s*$/;
const unquoteYaml = (v) => v.replace(/\\"/g, '"').replace(/\\\\/g, "\\");

function fmTags(frontmatter) {
  const lines = frontmatter.split(/\r?\n/);
  const i = lines.findIndex((l) => /^tags:/.test(l));
  if (i < 0) return [];
  const inline = /^tags:\s*\[(.*)\]\s*$/.exec(lines[i]);
  if (inline) return inline[1].split(",").map((t) => t.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
  const out = [];
  for (let j = i + 1; j < lines.length && /^\s+-\s+/.test(lines[j]); j++) out.push(lines[j].replace(/^\s+-\s+/, "").replace(/^["']|["']$/g, "").trim());
  return out;
}

/** Read a note back into the capture form's fields (inverse of buildCapture's layout). */
export function parseCapture(text) {
  const { frontmatter, body } = splitFrontmatter(text || "");
  const lines = body.replace(/\r\n/g, "\n").split("\n");
  let i = 0;
  const skipBlank = () => {
    while (i < lines.length && !lines[i].trim()) i++;
  };
  skipBlank();
  let title = "";
  let hadHeading = false;
  const h = /^#\s+(.+?)\s*$/.exec(lines[i] || "");
  if (h) {
    title = h[1];
    hadHeading = true;
    i++;
    skipBlank();
  }
  let url = "";
  let label = "";
  const src = /^\*\*Source:\*\* \[(.*)\]\((\S+)\)\s*$/.exec(lines[i] || "");
  if (src) {
    label = src[1];
    url = src[2];
    i++;
    skipBlank();
    if (lines[i] === `![${label}](${url})`) i++;
  }
  let rest = lines.slice(i);
  let attachments = [];
  const names = (ls) => ls.map((l) => EMBED_LINE.exec(l)).filter(Boolean).map((m) => m[1] || m[2]);
  const onlyEmbeds = (ls) => ls.every((l) => !l.trim() || EMBED_LINE.test(l));
  let j = -1;
  for (let k = rest.length - 1; k >= 0; k--) if (/^## Attachments\s*$/.test(rest[k])) { j = k; break; }
  if (j >= 0 && onlyEmbeds(rest.slice(j + 1))) {
    attachments = names(rest.slice(j + 1));
    rest = rest.slice(0, j);
  } else if (rest.some((l) => l.trim()) && onlyEmbeds(rest)) {
    attachments = names(rest);
    rest = [];
  }
  const fmSource = fmField(frontmatter, "source");
  const tags = fmTags(frontmatter).filter((t) => !AUTO_TAGS.has(t));
  const link = (k) => fmField(frontmatter, k).replace(/^\[\[(.*)\]\]$/, "$1");
  return {
    title,
    hadHeading,
    notes: rest.join("\n").trim(),
    url: fmSource ? unquoteYaml(fmSource) : url,
    label,
    tags: tags.join(", "),
    project: link("project"),
    area: link("area"),
    attachments,
  };
}

/**
 * Write edited capture fields back into a note. Frontmatter keys the form doesn't own are kept as they are;
 * project / area / source / tags are replaced in place (or added before `summary:`), and `updated` is bumped.
 * fields.attachments: [{ name }]
 */
export function applyCapture(text, fields, today) {
  const { frontmatter } = splitFrontmatter(text || "");
  const { title = "", notes = "", url = "", label = "", attachments = [] } = fields;
  const want = captureFmLines(fields);
  const inner = frontmatter ? frontmatter.replace(/\r?\n---[ \t]*(\r?\n)?$/, "").split(/\r?\n/).slice(1) : [];
  const out = [];
  const seen = new Set();
  for (let i = 0; i < inner.length; i++) {
    const key = (/^([A-Za-z_][\w-]*):/.exec(inner[i]) || [])[1];
    if (key && key in want) {
      while (i + 1 < inner.length && /^\s+\S|^\s*-\s/.test(inner[i + 1])) i++; // drop block-list items
      seen.add(key);
      if (want[key]) out.push(want[key]);
      continue;
    }
    out.push(inner[i]);
  }
  const missing = ["project", "area", "source", "tags"].filter((k) => want[k] && !seen.has(k)).map((k) => want[k]);
  const at = out.findIndex((l) => /^summary:/.test(l));
  out.splice(at >= 0 ? at : out.length, 0, ...missing);
  const u = out.findIndex((l) => /^updated:/.test(l));
  if (u >= 0) out[u] = `updated: ${today}`;
  else out.push(`updated: ${today}`);
  const u2 = url.trim();
  const heading = title.trim() || (fields.hadHeading ? captureTitle({ notes, url, attachments: [] }) : "");
  const body = captureBody({ heading, label: label || title.trim() || u2, notes, url, attachments });
  return `${["---", ...out, "---"].join("\n")}\n\n${body}\n`;
}

/** `YYYY-MM-DD-HHMM-Slug.md`, then `-1`, `-2`... */
export function candidateFilename(now, title, attempt = 0) {
  const base = `${stamp(now)}-${slugify(title)}`;
  return attempt === 0 ? `${base}.md` : `${base}-${attempt}.md`;
}

/**
 * Project/Area picker entries from a folder's subfolders (listParaEntities):
 * entries: [{ name, type, children: [names] }]
 */
export function paraEntities(entries) {
  return entries
    .filter((e) => e.type === "tree" && !e.name.startsWith("."))
    .map((e) => {
      const kids = new Set(e.children || []);
      const wikilink = kids.has(`${e.name}.md`) ? e.name : kids.has(`_${e.name}.md`) ? `_${e.name}` : e.name;
      return { label: e.name.replace(/-/g, " "), wikilink };
    })
    .sort((a, b) => a.label.localeCompare(b.label));
}

/** Android "Share to" data: the URL often arrives inside `text`. */
export function parseShare({ title = "", text = "", url = "" }) {
  let u = url.trim();
  let t = text.trim();
  if (!u) {
    const m = /https?:\/\/\S+/.exec(t);
    if (m) {
      u = m[0];
      t = t.replace(m[0], "").trim();
    }
  } else if (t === u) {
    t = "";
  }
  return { title: title.trim(), url: u, notes: t };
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

/** Strip inline Markdown for one-line previews. */
export function plainText(s) {
  return s
    .replace(/^\s*(?:[-*+]\s+)?(?:\[[ xX]\]\s+)?(?:\d+[.)]\s+)?/, "")
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/(\*\*|__|\*|_|`)(.+?)\1/g, "$2")
    .trim();
}

export function preview(text, max = 140) {
  const { frontmatter, body } = splitFrontmatter(text || "");
  const summary = fmField(frontmatter, "summary");
  if (summary) return summary.slice(0, max);
  const line = body
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l && !/^(#|\*\*Source:\*\*|!\[|>|```|---)/.test(l));
  return plainText(line || "").slice(0, max);
}

// UTF-8 safe base64 for the GitHub contents API.
export function encodeBase64(text) {
  return bytesToBase64(new TextEncoder().encode(text));
}

export function bytesToBase64(bytes) {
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
  // Obsidian embeds: images are loaded from the vault by the app (data-vault-src); other files become a tap-to-open button.
  s = s.replace(/!\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g, (_, t) =>
    isImageName(t)
      ? `<img class="embed" data-vault-src="${t}" alt="${t}">`
      : `<button type="button" class="attachment" data-vault-file="${t}">📎 ${t}</button>`,
  );
  s = s.replace(/!\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g, '<img class="embed" src="$2" alt="$1" loading="lazy" referrerpolicy="no-referrer">');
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

/**
 * Text to insert for a dictated phrase, given what's just before the cursor:
 * adds a separating space and capitalises at the start of a note, line or sentence.
 */
export function dictationText(before, phrase) {
  let p = String(phrase).trim().replace(/\s+/g, " ");
  if (!p) return "";
  const prev = String(before).replace(/[ \t]+$/, "");
  const sentenceStart = !prev || /[\n.!?:]$/.test(prev) || /^\s*([-*+]|\d+[.)]|>|#{1,6})( \[[ xX]\])?$/.test(prev.split("\n").pop());
  if (sentenceStart) p = p[0].toUpperCase() + p.slice(1);
  const needsSpace = before && !/\s$/.test(before);
  return (needsSpace ? " " : "") + p;
}

/**
 * Join speech-recognition results into one transcript. Chrome on Android sometimes returns each
 * new result with the earlier words repeated ("pick up", "pick up the milk"); keep only the longest.
 */
export function mergeSpeechResults(transcripts) {
  const parts = [];
  for (const raw of transcripts) {
    const t = String(raw).trim().replace(/\s+/g, " ");
    if (!t) continue;
    const prev = parts[parts.length - 1];
    if (prev && t.toLowerCase().startsWith(prev.toLowerCase())) parts[parts.length - 1] = t;
    else if (prev && prev.toLowerCase().startsWith(t.toLowerCase())) continue;
    else parts.push(t);
  }
  return parts.join(" ");
}
