import {
  ATTACHMENTS_DIR,
  attachmentFilename,
  applyCapture,
  buildCapture,
  isImageName,
  parseCapture,
  bytesToBase64,
  candidateFilename,
  captureTitle,
  isHttpUrl,
  paraEntities,
  parseFilename,
  parseShare,
  decodeBase64,
  encodeBase64,
  escapeHtml,
  filenameDate,
  fmField,
  localDate,
  noteTitle,
  preview,
  renderMarkdown,
  skippedTags,
  splitFrontmatter,
} from "./lib.js";

export const VERSION = "0.6.1";

const app = document.getElementById("app");
document.getElementById("ver-footer").textContent = `Octopus Inbox v${VERSION}`;
const toastEl = document.getElementById("toast");
const esc = escapeHtml;

// ---------- storage (this browser only) ----------
const store = {
  get(k, d = null) {
    try {
      const v = localStorage.getItem("oi:" + k);
      return v == null ? d : JSON.parse(v);
    } catch {
      return d;
    }
  },
  set(k, v) {
    try {
      localStorage.setItem("oi:" + k, JSON.stringify(v));
    } catch {}
  },
  del(k) {
    try {
      localStorage.removeItem("oi:" + k);
    } catch {}
  },
  keys(prefix) {
    const out = [];
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith("oi:" + prefix)) out.push(k.slice(3));
      }
    } catch {}
    return out;
  },
};

const DEFAULTS = { token: "", owner: "", repo: "my-octopus-brain", branch: "main", folder: "00_Inbox" };
const config = () => ({ ...DEFAULTS, ...store.get("config", {}) });
const configured = () => {
  const c = config();
  return c.token && c.owner && c.repo;
};

// ---------- GitHub API ----------
class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function gh(path, { method = "GET", body } = {}) {
  const c = config();
  let res;
  try {
    res = await fetch("https://api.github.com" + path, {
      method,
      cache: "no-store",
      headers: {
        Authorization: `Bearer ${c.token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, "Can't reach GitHub. Are you offline?");
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const msg = res.status === 401 ? "GitHub rejected the token. Check it in Settings." : data?.message || res.statusText;
    throw new ApiError(res.status, msg);
  }
  return data;
}

const enc = encodeURIComponent;
function repoContentsPath(fullPath) {
  const c = config();
  const p = fullPath.split("/").filter(Boolean).map(enc).join("/");
  return `/repos/${enc(c.owner)}/${enc(c.repo)}/contents/${p}`;
}
const contentsPath = (name) => repoContentsPath(`${config().folder}/${name}`);

async function fetchList() {
  const c = config();
  const data = await gh("/graphql", {
    method: "POST",
    body: {
      query: `query($owner:String!,$repo:String!,$expr:String!){repository(owner:$owner,name:$repo){object(expression:$expr){... on Tree{entries{name type oid object{... on Blob{text}}}}}}}`,
      variables: { owner: c.owner, repo: c.repo, expr: `${c.branch}:${c.folder}` },
    },
  });
  if (data?.errors?.length) throw new ApiError(0, data.errors[0].message);
  const tree = data?.data?.repository?.object;
  if (!tree) throw new ApiError(404, `Folder ${c.folder} not found on ${c.branch}.`);
  const notes = tree.entries
    .filter((e) => e.type === "blob" && e.name.endsWith(".md") && !e.name.startsWith("_"))
    .map((e) => ({ name: e.name, sha: e.oid, text: e.object?.text ?? "" }))
    .sort((a, b) => b.name.localeCompare(a.name));
  store.set("notes", notes);
  return notes;
}

async function fetchNote(name) {
  const data = await gh(contentsPath(name) + `?ref=${enc(config().branch)}`);
  const note = { name, sha: data.sha, text: decodeBase64(data.content) };
  cacheNote(note);
  return note;
}

function cacheNote(note) {
  const notes = store.get("notes", []);
  const i = notes.findIndex((n) => n.name === note.name);
  if (i >= 0) notes[i] = note;
  else notes.unshift(note);
  notes.sort((a, b) => b.name.localeCompare(a.name));
  store.set("notes", notes);
}

async function putNote(name, text, { sha, message }) {
  const data = await gh(contentsPath(name), {
    method: "PUT",
    body: { message, content: encodeBase64(text), branch: config().branch, ...(sha ? { sha } : {}) },
  });
  const note = { name, sha: data.content.sha, text };
  cacheNote(note);
  return note;
}

async function deleteNote(name, sha) {
  await gh(contentsPath(name), {
    method: "DELETE",
    body: { message: `inbox: delete ${name} (phone)`, sha, branch: config().branch },
  });
  store.set("notes", store.get("notes", []).filter((n) => n.name !== name));
  store.del(`draft:${name}`);
}

// ---------- vault images / files (private repo, so fetched with the token) ----------
const MIME = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
  ".svg": "image/svg+xml", ".avif": "image/avif", ".bmp": "image/bmp", ".heic": "image/heic", ".pdf": "application/pdf",
  ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".wav": "audio/wav", ".ogg": "audio/ogg", ".mp4": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm" };
const blobUrls = new Map();

function vaultBlobUrl(name) {
  if (!blobUrls.has(name)) {
    const p = (async () => {
      const c = config();
      const full = name.includes("/") ? name : `${ATTACHMENTS_DIR}/${name}`;
      let res;
      try {
        res = await fetch(`https://api.github.com${repoContentsPath(full)}?ref=${enc(c.branch)}`, {
          headers: { Authorization: `Bearer ${c.token}`, Accept: "application/vnd.github.raw", "X-GitHub-Api-Version": "2022-11-28" },
        });
      } catch {
        throw new ApiError(0, "offline");
      }
      if (!res.ok) throw new ApiError(res.status, { 401: "token rejected", 403: "no access", 404: "not found" }[res.status] || `error ${res.status}`);
      const type = MIME[parseFilename(name).ext.toLowerCase()] || "application/octet-stream";
      return URL.createObjectURL(new Blob([await res.arrayBuffer()], { type }));
    })();
    blobUrls.set(name, p);
    p.catch(() => blobUrls.delete(name));
  }
  return blobUrls.get(name);
}

function hydrateEmbeds(root) {
  const openButton = (name, why) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "attachment";
    b.dataset.vaultFile = name;
    b.innerHTML = `${ICON.image}<span>${esc(name)}${why ? ` · ${esc(why)}` : ""}</span>`;
    return b;
  };
  root.querySelectorAll("img[data-vault-src]").forEach(async (img) => {
    const name = img.dataset.vaultSrc;
    img.onerror = () => img.replaceWith(openButton(name, "can't preview here, tap to open"));
    try {
      img.src = await vaultBlobUrl(name);
    } catch (e) {
      img.replaceWith(openButton(name, `couldn't load, ${e.message}`));
    }
  });
  root.addEventListener("click", async (ev) => {
    const b = ev.target.closest("button[data-vault-file]");
    if (!b) return;
    try {
      window.open(await vaultBlobUrl(b.dataset.vaultFile), "_blank");
    } catch (e) {
      toast(`Couldn't open ${b.dataset.vaultFile}: ${e.message}`, "error");
    }
  });
}

// ---------- UI helpers ----------
const svg = (d, extra = "") =>
  `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ${extra}>${d}</svg>`;
const ICON = {
  back: svg('<path d="M15 5l-7 7 7 7"/>'),
  refresh: svg('<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/>'),
  settings: svg('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3h0a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8v0a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>'),
  edit: svg('<path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4z"/><path d="M13.5 6.5l4 4"/>'),
  trash: svg('<path d="M4 7h16"/><path d="M10 11v6M14 11v6"/><path d="M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12"/><path d="M9 7V4h6v3"/>'),
  camera: svg('<path d="M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13" r="3.5"/>'),
  clip: svg('<path d="M20 11.5l-8.2 8.2a5 5 0 0 1-7.1-7.1l8.6-8.6a3.3 3.3 0 0 1 4.7 4.7l-8.6 8.6a1.7 1.7 0 0 1-2.4-2.4l7.9-7.9"/>'),
  plus: svg('<path d="M12 5v14M5 12h14"/>', 'stroke-width="2.4"'),
  x: svg('<path d="M6 6l12 12M18 6L6 18"/>', 'stroke-width="2.4" width="14" height="14"'),
  link: svg('<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>', 'width="16" height="16"'),
  image: svg('<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M21 16l-5-5-9 9"/>', 'width="16" height="16"'),
};

let toastTimer;
function toast(msg, kind = "") {
  toastEl.textContent = msg;
  toastEl.className = `toast show ${kind}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toastEl.className = "toast"), kind === "error" ? 6000 : 3200);
}

function setHeader(title, { back = false, actions = "" } = {}) {
  document.getElementById("hdr-title").textContent = title;
  document.getElementById("hdr-back").hidden = !back;
  document.getElementById("hdr-actions").innerHTML = actions;
  setSync("");
}

function setSync(state, text = "") {
  const el = document.getElementById("hdr-sync");
  el.className = `sync ${state}`;
  el.textContent = text;
}

/** In-page confirm sheet (never a browser dialog). Resolves true/false. */
function confirmSheet({ title, body, confirmLabel }) {
  return new Promise((resolve) => {
    const wrap = document.createElement("div");
    wrap.className = "sheet-wrap";
    wrap.innerHTML = `<div class="sheet" role="dialog" aria-modal="true" aria-labelledby="sheet-title">
        <h2 id="sheet-title">${esc(title)}</h2><p>${esc(body)}</p>
        <div class="sheet-actions"><button type="button" class="btn quiet" data-a="no">Cancel</button>
        <button type="button" class="btn destroy" data-a="yes">${esc(confirmLabel)}</button></div></div>`;
    const done = (v) => {
      wrap.classList.remove("open");
      setTimeout(() => wrap.remove(), 200);
      resolve(v);
    };
    wrap.addEventListener("click", (ev) => {
      const a = ev.target.closest("[data-a]")?.dataset.a;
      if (a) done(a === "yes");
      else if (ev.target === wrap) done(false);
    });
    document.body.append(wrap);
    requestAnimationFrame(() => wrap.classList.add("open"));
    wrap.querySelector('[data-a="no"]').focus();
  });
}

const go = (hash, { replace = false } = {}) => (replace ? location.replace(hash) : (location.hash = hash));

const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
function dayLabel(d) {
  if (!d) return "Undated";
  const days = Math.round((startOfDay(new Date()) - startOfDay(d)) / 864e5);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 7) return d.toLocaleDateString(undefined, { weekday: "long" });
  return d.toLocaleDateString(undefined, { day: "numeric", month: "long", ...(d.getFullYear() !== new Date().getFullYear() ? { year: "numeric" } : {}) });
}
const timeLabel = (d) => (d ? d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }) : "");

function draftKeys() {
  return store.keys("draft:");
}

// ---------- views ----------
async function viewList() {
  setHeader("", {
    actions: `<button class="icon" id="refresh" aria-label="Refresh">${ICON.refresh}</button><a class="icon" href="#/settings" aria-label="Settings">${ICON.settings}</a>`,
  });

  const draw = (notes, error = "") => {
    const drafts = draftKeys();
    const draftHtml = drafts.length
      ? `<section class="group drafts"><h2 class="group-label">Unsaved on this phone</h2><div class="rows">${drafts
          .map((k) => {
            const name = k.slice("draft:".length);
            const d = store.get(k, {});
            const label =
              name === "new"
                ? captureTitle({ title: d.title, notes: d.notes ?? d.body ?? "", url: d.url })
                : d.fields?.title || noteTitle(d.body || "", name);
            const href = name === "new" ? "#/new" : `#/edit/${enc(name)}`;
            return `<a class="slip" href="${href}"><div class="slip-top"><h3>${esc(label)}</h3></div><p>${name === "new" ? "New capture" : "Edits"} not saved yet. Tap to finish.</p></a>`;
          })
          .join("")}</div></section>`
      : "";

    const groups = [];
    for (const n of notes) {
      const d = filenameDate(n.name);
      const label = dayLabel(d);
      if (!groups.length || groups[groups.length - 1].label !== label) groups.push({ label, items: [] });
      groups[groups.length - 1].items.push({ n, d });
    }
    const slip = ({ n, d }) => {
      const { frontmatter } = splitFrontmatter(n.text);
      const imgs = (n.text.match(/!\[\[[^\]]+\.(png|jpe?g|gif|webp|heic|avif)/gi) || []).length;
      const proj = fmField(frontmatter, "project").replace(/^\[\[(.*)\]\]$/, "$1");
      const hasLink = !!fmField(frontmatter, "source");
      const meta = [
        proj ? `<span class="chip">${esc(proj.replace(/^_/, "").replace(/-/g, " "))}</span>` : "",
        hasLink ? `<span class="glyph" title="Has a link">${ICON.link}</span>` : "",
        imgs ? `<span class="glyph" title="${imgs} image${imgs > 1 ? "s" : ""}">${ICON.image}${imgs > 1 ? imgs : ""}</span>` : "",
      ].join("");
      const pv = preview(n.text);
      return `<a class="slip" href="#/note/${enc(n.name)}">
          <div class="slip-top"><h3>${esc(noteTitle(n.text, n.name))}</h3><time>${esc(timeLabel(d))}</time></div>
          ${pv ? `<p>${esc(pv)}</p>` : ""}${meta.trim() ? `<div class="slip-meta">${meta}</div>` : ""}</a>`;
    };
    const list = groups
      .map((g) => `<section class="group"><h2 class="group-label">${esc(g.label)}</h2><div class="rows">${g.items.map(slip).join("")}</div></section>`)
      .join("");

    app.innerHTML = `<header class="page-head"><h1>Inbox</h1><span class="count">${notes.length || ""}</span></header>
      ${error ? `<p class="banner">${esc(error)}</p>` : ""}
      ${draftHtml}
      ${notes.length ? list : error ? "" : `<div class="empty"><p class="empty-title">Inbox zero.</p><p>Nothing waiting to be sorted. Capture something below.</p></div>`}
      <a class="capture-bar" href="#/new"><span>Capture something…</span><span class="capture-plus">${ICON.plus}</span></a>`;
  };

  const load = async () => {
    draw(store.get("notes", []));
    setSync("busy", "Syncing");
    try {
      draw(await fetchList());
      setSync("");
    } catch (e) {
      setSync("");
      draw(store.get("notes", []), `${e.message} Showing what was last synced.`);
    }
  };
  document.getElementById("refresh").onclick = load;
  await load();
}

async function viewNote(name) {
  setHeader("", {
    back: true,
    actions: `<button class="icon" id="hdr-del" aria-label="Delete note">${ICON.trash}</button><a class="icon" href="#/edit/${enc(name)}" aria-label="Edit note">${ICON.edit}</a>`,
  });
  let current = null;
  document.getElementById("hdr-del").onclick = async () => {
    if (!current) return toast("Still loading…");
    const ok = await confirmSheet({
      title: "Delete this note?",
      body: "It's removed from the vault. You can still get it back from the vault's git history.",
      confirmLabel: "Delete note",
    });
    if (!ok) return;
    setSync("busy", "Deleting");
    try {
      await deleteNote(name, current.sha);
      toast("Note deleted", "ok");
      go("#/", { replace: true });
    } catch (e) {
      setSync("");
      const changed = e.status === 409 || (e.status === 422 && /sha/i.test(e.message));
      toast(changed ? "This note changed somewhere else. Reopen it, then delete." : e.message, "error");
    }
  };

  const draw = (note, error = "") => {
    current = note;
    const { frontmatter, body } = splitFrontmatter(note.text);
    const title = noteTitle(note.text, name);
    const rest = body.replace(/^\s*#[ \t]+.+\n?/, ""); // title is shown as the page heading
    const f = parseCapture(note.text);
    const d = filenameDate(name);
    const chips = [
      ...(f.project ? [`<span class="chip strong">${esc(f.project.replace(/^_/, "").replace(/-/g, " "))}</span>`] : []),
      ...(f.area ? [`<span class="chip strong">${esc(f.area.replace(/^_/, "").replace(/-/g, " "))}</span>`] : []),
      ...f.tags.split(",").map((t) => t.trim()).filter(Boolean).map((t) => `<span class="chip">#${esc(t)}</span>`),
    ].join("");
    app.innerHTML = `${error ? `<p class="banner">${esc(error)}</p>` : ""}
      <article class="note">
        <header class="note-head">
          <p class="note-date">${esc(d ? `${dayLabel(d)}, ${timeLabel(d)}` : name)}</p>
          <h1>${esc(title)}</h1>
          ${chips ? `<div class="chips">${chips}</div>` : ""}
        </header>
        <div class="md">${renderMarkdown(rest)}</div>
      </article>
      ${frontmatter ? `<details class="fm"><summary>All properties</summary><pre>${esc(frontmatter.trim())}</pre><p>${esc(name)}</p></details>` : ""}`;
    hydrateEmbeds(app.querySelector(".md"));
  };
  const cached = store.get("notes", []).find((n) => n.name === name);
  if (cached) draw(cached);
  else app.innerHTML = `<p class="loading">Loading…</p>`;
  setSync("busy", "Syncing");
  try {
    draw(await fetchNote(name));
    setSync("");
  } catch (e) {
    setSync("");
    if (cached) draw(cached, `${e.message} Showing what was last synced.`);
    else app.innerHTML = `<p class="banner">${esc(e.message)}</p>`;
  }
}

// ---------- Capture form (same UI for New and Edit; mirrors the Raycast "Capture to Inbox" form) ----------
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const EMPTY_FIELDS = { title: "", notes: "", url: "", tags: "", project: "", area: "", attachments: [] };
// Photos picked in a form live in memory (too big for drafts) until saved: { key, files: [{ file, savedName? }], now }
let formFiles = { key: null, files: [], now: null };

async function fetchPara() {
  const c = config();
  const data = await gh("/graphql", {
    method: "POST",
    body: {
      query: `query($o:String!,$r:String!,$p:String!,$a:String!){repository(owner:$o,name:$r){p:object(expression:$p){...T} a:object(expression:$a){...T}}}
        fragment T on Tree{entries{name type object{... on Tree{entries{name}}}}}`,
      variables: { o: c.owner, r: c.repo, p: `${c.branch}:10_Projects`, a: `${c.branch}:20_Areas` },
    },
  });
  if (data?.errors?.length) throw new ApiError(0, data.errors[0].message);
  const conv = (tree) =>
    paraEntities((tree?.entries || []).map((e) => ({ name: e.name, type: e.type, children: (e.object?.entries || []).map((k) => k.name) })));
  const para = { projects: conv(data.data.repository.p), areas: conv(data.data.repository.a) };
  store.set("para", para);
  return para;
}

async function uploadAttachment(pf, now) {
  if (pf.savedName) return;
  if (pf.file.size > MAX_FILE_BYTES) throw new ApiError(0, `${pf.file.name} is over 20 MB. Add big files from the laptop.`);
  const b64 = bytesToBase64(new Uint8Array(await pf.file.arrayBuffer()));
  for (let attempt = 0; attempt < 20; attempt++) {
    const name = attachmentFilename(now, pf.file.name, attempt);
    try {
      await gh(repoContentsPath(`${ATTACHMENTS_DIR}/${name}`), {
        method: "PUT",
        body: { message: `inbox: attach ${name} (phone)`, content: b64, branch: config().branch },
      });
      pf.savedName = name;
      return;
    } catch (e) {
      if (e.status === 422) continue; // name taken: try the next suffix
      throw e;
    }
  }
  throw new ApiError(0, "Couldn't find a free attachment filename.");
}

/**
 * Render the capture form into #app.
 * opts: { key, fields, submitLabel, notice, saveDraft(fields), clearDraft(), onSubmit(fields, attachments) }
 * attachments passed to onSubmit: [{ name, originalFilename }] (kept vault files first, then new uploads)
 */
function mountCaptureForm(opts) {
  if (formFiles.key !== opts.key) formFiles = { key: opts.key, files: [], now: null };
  const d = { ...EMPTY_FIELDS, ...opts.fields };
  let kept = [...(d.attachments || [])]; // vault filenames already in the note
  const para = store.get("para", { projects: [], areas: [] });
  const options = (list, sel) => {
    const known = list.some((e) => e.wikilink === sel);
    return (
      `<option value="">None</option>` +
      (sel && !known ? `<option value="${esc(sel)}" selected>${esc(sel.replace(/^_/, "").replace(/-/g, " "))}</option>` : "") +
      list.map((e) => `<option value="${esc(e.wikilink)}"${e.wikilink === sel ? " selected" : ""}>${esc(e.label)}</option>`).join("")
    );
  };

  app.innerHTML = `${opts.notice ? `<p class="banner">${esc(opts.notice)}</p>` : ""}
    <form class="compose" id="form">
      <input id="title" class="compose-title" placeholder="Title" aria-label="Title (optional)" autocapitalize="sentences" enterkeyhint="next">
      <textarea id="notes" class="compose-notes" placeholder="What's on your mind?" aria-label="Notes" spellcheck="true" autocapitalize="sentences"></textarea>
      <div class="tray">
        <div id="file-list" class="tiles"></div>
        <label class="tile add"><input type="file" id="camera" accept="image/*" capture="environment" hidden>${ICON.camera}<span>Camera</span></label>
        <label class="tile add"><input type="file" id="picker" multiple hidden>${ICON.clip}<span>Files</span></label>
      </div>
      <div class="group"><div class="rows">
        <label class="field"><span>Link</span><input id="url" type="url" inputmode="url" placeholder="https://" autocapitalize="none" autocorrect="off"></label>
        <label class="field"><span>Tags</span><input id="tags" placeholder="idea, reading" autocapitalize="none" autocorrect="off"></label>
        <label class="field"><span>Project</span><select id="project">${options(para.projects, d.project)}</select></label>
        <label class="field"><span>Area</span><select id="area">${options(para.areas, d.area)}</select></label>
      </div></div>
      <div class="bar">
        ${opts.discardLabel ? `<button type="button" class="btn quiet" id="discard">${esc(opts.discardLabel)}</button>` : ""}
        <button class="btn primary" id="save">${esc(opts.submitLabel)}</button>
      </div>
    </form>`;

  const f = {};
  for (const id of ["title", "notes", "url", "tags", "project", "area"]) f[id] = document.getElementById(id);
  for (const id of ["title", "notes", "url", "tags"]) f[id].value = d[id] || "";
  const values = () => ({ ...d, ...Object.fromEntries(Object.entries(f).map(([k, el]) => [k, el.value])), attachments: [...kept] });
  const persist = () => opts.saveDraft(values());
  Object.values(f).forEach((el) => el.addEventListener(el.tagName === "SELECT" ? "change" : "input", persist));

  const fileList = document.getElementById("file-list");
  const drawFiles = () => {
    const fileFace = (name) => `<span class="tile-file">${ICON.clip}<em>${esc((parseFilename(name).ext || "file").replace(".", ""))}</em></span>`;
    const keptHtml = kept.map(
      (name, i) =>
        `<div class="tile" title="${esc(name)}">${isImageName(name) ? `<img data-vault-src="${esc(name)}" alt="${esc(name)}">` : fileFace(name)}` +
        `<button type="button" class="tile-x" data-kept="${i}" aria-label="Remove ${esc(name)} from the note">${ICON.x}</button></div>`,
    );
    const newHtml = formFiles.files.map(
      (pf, i) =>
        `<div class="tile fresh" title="${esc(pf.file.name)}">${pf.file.type.startsWith("image/") ? `<img data-local="${i}" alt="${esc(pf.file.name)}">` : fileFace(pf.file.name)}` +
        `<button type="button" class="tile-x" data-new="${i}" aria-label="Remove ${esc(pf.file.name)}">${ICON.x}</button></div>`,
    );
    fileList.innerHTML = [...keptHtml, ...newHtml].join("");
    fileList.querySelectorAll("img[data-local]").forEach((img) => {
      img.src = URL.createObjectURL(formFiles.files[+img.dataset.local].file);
    });
    fileList.querySelectorAll("img[data-vault-src]").forEach(async (img) => {
      try {
        img.src = await vaultBlobUrl(img.dataset.vaultSrc);
      } catch {
        img.remove();
      }
    });
  };
  fileList.addEventListener("click", (ev) => {
    const b = ev.target.closest("button");
    if (!b) return;
    if (b.dataset.kept != null) {
      kept.splice(+b.dataset.kept, 1);
      persist();
      toast("Removed from the note. The file stays in Attachments.");
    } else if (b.dataset.new != null) formFiles.files.splice(+b.dataset.new, 1);
    drawFiles();
  });
  for (const id of ["camera", "picker"]) {
    document.getElementById(id).addEventListener("change", (ev) => {
      for (const file of ev.target.files) formFiles.files.push({ file });
      ev.target.value = "";
      drawFiles();
    });
  }
  drawFiles();

  // Refresh the Project / Area lists in the background, keeping any selection.
  fetchPara()
    .then((p) => {
      const pv = f.project.value;
      const av = f.area.value;
      f.project.innerHTML = options(p.projects, pv);
      f.area.innerHTML = options(p.areas, av);
    })
    .catch(() => {});

  const paste = document.getElementById("paste");
  if (paste)
    paste.onclick = async () => {
      try {
        const text = (await navigator.clipboard.readText()).trim();
        if (!text) return toast("Clipboard is empty.");
        if (isHttpUrl(text) && !f.url.value.trim()) f.url.value = text;
        else f.notes.value = f.notes.value ? `${f.notes.value}\n${text}` : text;
        persist();
        toast("Filled from clipboard");
      } catch {
        toast("Couldn't read the clipboard. Long-press a field and paste instead.");
      }
    };

  document.getElementById("discard")?.addEventListener("click", () => {
    opts.clearDraft();
    formFiles = { key: null, files: [], now: null };
    opts.onDiscard?.();
  });

  // Notes grow with their content, like a notes app.
  const grow = () => {
    f.notes.style.height = "auto";
    f.notes.style.height = `${Math.max(f.notes.scrollHeight + 2, Math.round(innerHeight * 0.28))}px`;
  };
  f.notes.addEventListener("input", grow);
  grow();

  if (opts.autofocus) f.notes.focus();

  document.getElementById("form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const v = values();
    if (!v.title.trim() && !v.notes.trim() && !v.url.trim() && !kept.length && !formFiles.files.length) {
      return toast("Nothing to capture. Add a title, notes, URL or file.");
    }
    persist();
    const btn = document.getElementById("save");
    btn.disabled = true;
    formFiles.now ||= new Date();
    const now = formFiles.now;
    try {
      for (const [i, pf] of formFiles.files.entries()) {
        btn.textContent = `Uploading ${i + 1}/${formFiles.files.length}…`;
        await uploadAttachment(pf, now);
        drawFiles();
      }
      btn.textContent = "Saving…";
      const attachments = [
        ...kept.map((name) => ({ name, originalFilename: name })),
        ...formFiles.files.map((pf) => ({ name: pf.savedName, originalFilename: pf.file.name })),
      ];
      await opts.onSubmit(v, attachments, now, formFiles.files.length);
      opts.clearDraft();
      formFiles = { key: null, files: [], now: null };
    } catch (e) {
      btn.disabled = false;
      btn.textContent = opts.submitLabel;
      const changed = e.status === 409 || (e.status === 422 && /sha/i.test(e.message));
      toast(
        changed
          ? "This note changed somewhere else since you opened it. Your changes are kept as a draft: copy them, tap Discard, and reapply."
          : `${e.message} Your changes are kept on this phone. Try again.`,
        "error",
      );
    }
  });
}

function skippedNote(tags) {
  const skipped = skippedTags(tags);
  return skipped.length ? ` Skipped tag${skipped.length > 1 ? "s" : ""} ${skipped.join(", ")}: tags need a letter.` : "";
}

function loadNewDraft() {
  const d = store.get("draft:new", {});
  return { ...EMPTY_FIELDS, ...d, notes: d.notes ?? d.body ?? "", attachments: [] };
}

function viewNew() {
  setHeader("New capture", { back: true, actions: `<button class="btn quiet small" id="paste" type="button">Paste</button>` });
  const d = loadNewDraft();
  mountCaptureForm({
    key: "new",
    fields: d,
    submitLabel: "Capture",
    autofocus: !d.title && !d.notes && !d.url,
    saveDraft: (v) => {
      const { attachments, ...rest } = v;
      if (Object.values(rest).some(Boolean)) store.set("draft:new", rest);
      else store.del("draft:new");
    },
    clearDraft: () => store.del("draft:new"),
    onSubmit: async (v, attachments, now, uploaded) => {
      const { title, content } = buildCapture({ ...v, attachments, now });
      const existing = new Set(store.get("notes", []).map((n) => n.name));
      let saved;
      for (let attempt = 0; attempt < 20 && !saved; attempt++) {
        const name = candidateFilename(now, title, attempt);
        if (existing.has(name)) continue;
        try {
          saved = await putNote(name, content, { message: `inbox: add ${name} (phone)` });
        } catch (e) {
          if (e.status === 422) continue; // file already exists: try the next suffix
          throw e;
        }
      }
      if (!saved) throw new ApiError(0, "Couldn't find a free filename.");
      const extra = uploaded ? ` (+${uploaded} attachment${uploaded === 1 ? "" : "s"})` : "";
      toast(`Captured: ${title}${extra}${skippedNote(v.tags)}`, "ok");
      go("#/", { replace: true });
    },
  });
}

async function viewEdit(name) {
  setHeader("Edit note", { back: true, actions: `<button class="btn quiet small" id="paste" type="button">Paste</button>` });
  const key = `draft:${name}`;
  let draft = store.get(key);
  if (draft && !draft.fields) {
    // Drafts from older versions stored the raw body.
    draft = draft.body != null ? { sha: draft.sha, fields: parseCapture((draft.frontmatter || "") + draft.body) } : null;
  }
  let note = store.get("notes", []).find((n) => n.name === name);
  let notice = "";
  app.innerHTML = `<p class="loading">Loading…</p>`;
  try {
    note = await fetchNote(name);
  } catch (e) {
    if (!note) {
      app.innerHTML = `<p class="banner">${esc(e.message)}</p>`;
      return;
    }
    notice = `${e.message} You can keep editing. It'll stay saved on this phone until you're back online.`;
  }
  const parsed = parseCapture(note.text);
  const sha = draft ? draft.sha : note.sha;
  if (draft && !notice) {
    notice =
      draft.sha !== note.sha
        ? "Restored your unsaved changes, but this note has changed on GitHub since. Saving will tell you if it clashes."
        : "Restored your unsaved changes.";
  }
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const fieldsOf = (v) => ({ title: v.title, notes: v.notes, url: v.url, tags: v.tags, project: v.project, area: v.area, attachments: v.attachments });

  mountCaptureForm({
    key: name,
    fields: draft ? { ...parsed, ...draft.fields } : parsed,
    submitLabel: "Save changes",
    notice,
    discardLabel: draft ? "Discard changes" : "",
    onDiscard: () => go(`#/note/${enc(name)}`, { replace: true }),
    saveDraft: (v) => {
      if (same(fieldsOf(v), fieldsOf(parsed)) && !formFiles.files.length) store.del(key);
      else store.set(key, { sha, fields: fieldsOf(v) });
    },
    clearDraft: () => store.del(key),
    onSubmit: async (v, attachments, now, uploaded) => {
      if (same(fieldsOf(v), fieldsOf(parsed)) && !uploaded && sha === note.sha) {
        go(`#/note/${enc(name)}`, { replace: true });
        return;
      }
      const label = v.url.trim() === parsed.url.trim() ? parsed.label : "";
      const text = applyCapture(note.text, { ...v, hadHeading: parsed.hadHeading, label, attachments }, localDate(now));
      await putNote(name, text, { sha, message: `inbox: edit ${name} (phone)` });
      toast(`Saved ✓${skippedNote(v.tags)}`, "ok");
      go(`#/note/${enc(name)}`, { replace: true });
    },
  });
}

/** Android "Share to Inbox": fold shared title/text/url into the new-note draft. */
function takeShare() {
  const q = new URLSearchParams(location.search);
  if (!["title", "text", "url"].some((k) => q.has(k))) return;
  const s = parseShare({ title: q.get("title") || "", text: q.get("text") || "", url: q.get("url") || "" });
  const d = loadNewDraft();
  store.set("draft:new", {
    ...d,
    title: d.title || s.title,
    url: d.url || s.url,
    notes: [d.notes, s.notes].filter(Boolean).join("\n"),
  });
  history.replaceState(null, "", location.pathname + "#/new");
}

function viewSettings() {
  setHeader("Settings", { back: configured() });
  const c = config();
  const field = (id, label, value, attrs = "") =>
    `<label class="field"><span>${label}</span><input id="${id}" value="${esc(value)}" autocapitalize="none" autocorrect="off" spellcheck="false" ${attrs}></label>`;
  app.innerHTML = `<form class="settings" id="form">
      <section class="group"><h2 class="group-label">GitHub access</h2><div class="rows">
        ${field("token", "Token", c.token, 'type="password" placeholder="github_pat_…"')}
        ${field("owner", "Username", c.owner, 'placeholder="your-username"')}
      </div>
      <p class="help">Make a fine-grained token that can only see your vault repo, with Contents set to Read and write. It's kept on this phone only.</p></section>
      <section class="group"><h2 class="group-label">Vault</h2><div class="rows">
        ${field("repo", "Repo", c.repo)}
        ${field("branch", "Branch", c.branch)}
        ${field("folder", "Inbox folder", c.folder)}
      </div></section>
      <p class="result" id="result" role="status"></p>
      <div class="bar"><button class="btn primary" id="save">Save and test</button></div>
      <p class="help center">Octopus Inbox <span id="ver"></span></p>
    </form>`;
  document.getElementById("ver").textContent = VERSION;
  document.getElementById("form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const next = {};
    for (const k of Object.keys(DEFAULTS)) next[k] = document.getElementById(k).value.trim();
    store.set("config", next);
    const out = document.getElementById("result");
    out.className = "result";
    out.textContent = "Testing the connection…";
    try {
      const repo = await gh(`/repos/${enc(next.owner)}/${enc(next.repo)}`);
      if (repo.permissions && !repo.permissions.push) throw new ApiError(403, "Token can read but not write. Give it Contents: Read and write.");
      const notes = await fetchList();
      out.className = "result ok";
      out.textContent = `Connected ✓ Found ${notes.length} inbox item${notes.length === 1 ? "" : "s"}.`;
      setTimeout(() => go("#/"), 900);
    } catch (e) {
      out.className = "result error";
      out.textContent = e.status === 404 ? "Repo not found, or the token can't see it." : e.message;
    }
  });
}

// ---------- router ----------
function route() {
  const [, view, arg] = (location.hash || "#/").match(/^#\/([^/]*)\/?(.*)$/) || [];
  window.scrollTo(0, 0);
  if (!configured() && view !== "settings") return go("#/settings");
  if (view === "note" && arg) return viewNote(decodeURIComponent(arg));
  if (view === "edit" && arg) return viewEdit(decodeURIComponent(arg));
  if (view === "new") return viewNew();
  if (view === "settings") return viewSettings();
  return viewList();
}

document.getElementById("hdr-back").addEventListener("click", () => {
  if (history.length > 1) history.back();
  else go("#/");
});
window.addEventListener("hashchange", route);
takeShare();
window.addEventListener("online", () => toast("Back online"));
window.addEventListener("offline", () => toast("Offline. Drafts are kept on this phone."));
route();

if ("serviceWorker" in navigator) {
  const hadController = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (hadController && !reloaded) {
      reloaded = true;
      location.reload();
    }
  });
  navigator.serviceWorker
    .register("./sw.js", { updateViaCache: "none" })
    .then((reg) => {
      reg.update();
      document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && reg.update());
    })
    .catch(() => {});
}
