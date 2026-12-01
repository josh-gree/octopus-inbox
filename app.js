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
  dictationText,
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

export const VERSION = "0.12.0";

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
    b.textContent = `[${name}]${why ? ` ${why}` : ""}`;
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
// Terminal style: plain text instead of icons.
const ICON = { refresh: "sync", settings: "cfg", edit: "edit", trash: "rm" };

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
        <div class="sheet-actions"><button type="button" class="btn quiet" data-a="no">cancel</button>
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
    actions: `<button class="icon" id="install" type="button" hidden>install</button><button class="icon" id="refresh" aria-label="Refresh">${ICON.refresh}</button><a class="icon" href="#/settings" aria-label="Settings">${ICON.settings}</a>`,
  });
  syncInstallButton();

  const draw = (notes, error = "") => {
    const drafts = draftKeys();
    const draftHtml = drafts.length
      ? `<section class="group drafts"><h2 class="group-label">unsaved</h2><div class="rows">${drafts
          .map((k) => {
            const name = k.slice("draft:".length);
            const d = store.get(k, {});
            const label =
              name === "new" || name === "voice"
                ? captureTitle({ title: d.title, notes: d.notes ?? d.body ?? "", url: d.url })
                : d.fields?.title || noteTitle(d.body || "", name);
            const href = name === "new" ? "#/new" : name === "voice" ? "#/voice" : `#/edit/${enc(name)}`;
            return `<a class="slip" href="${href}"><div class="slip-top"><h3>${esc(label)}</h3></div><p>${name === "new" ? "New capture" : name === "voice" ? "Voice note" : "Edits"} not saved yet. Tap to finish.</p></a>`;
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
        proj ? `<span>[[${esc(proj)}]]</span>` : "",
        hasLink ? `<span>+url</span>` : "",
        imgs ? `<span>+${imgs} img</span>` : "",
      ].join("");
      const pv = preview(n.text);
      return `<a class="slip" href="#/note/${enc(n.name)}">
          <div class="slip-top"><h3>${esc(noteTitle(n.text, n.name))}</h3><time>${esc(timeLabel(d))}</time></div>
          ${pv ? `<p>${esc(pv)}</p>` : ""}${meta.trim() ? `<div class="slip-meta">${meta}</div>` : ""}</a>`;
    };
    const list = groups
      .map((g) => `<section class="group"><h2 class="group-label">${esc(g.label)}</h2><div class="rows">${g.items.map(slip).join("")}</div></section>`)
      .join("");

    app.innerHTML = `<header class="page-head"><h1>~/${esc(config().folder)}</h1><span class="count">${notes.length} item${notes.length === 1 ? "" : "s"}</span></header>
      ${error ? `<p class="banner">${esc(error)}</p>` : ""}
      ${draftHtml}
      ${notes.length ? list : error ? "" : `<div class="empty"><p>0 items. inbox zero.</p></div>`}
      <div class="capture-bar"><a class="capture-new" href="#/new"><span class="prompt">&gt;</span><span>new note</span><span class="cursor"></span></a>${SpeechRec ? `<a class="icon" href="#/voice">voice</a>` : ""}</div>`;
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
      title: "rm this note?",
      body: "It's removed from the vault. You can still get it back from the vault's git history.",
      confirmLabel: "rm",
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
      ...(f.project ? [`<span class="chip">[[${esc(f.project)}]]</span>`] : []),
      ...(f.area ? [`<span class="chip">[[${esc(f.area)}]]</span>`] : []),
      ...f.tags.split(",").map((t) => t.trim()).filter(Boolean).map((t) => `<span class="chip">#${esc(t)}</span>`),
    ].join("");
    app.innerHTML = `${error ? `<p class="banner">${esc(error)}</p>` : ""}
      <article class="note">
        <header class="note-head">
          <p class="note-date">${esc(d ? `${localDate(d)} ${timeLabel(d)}` : name)}</p>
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
      `<option value="">-</option>` +
      (sel && !known ? `<option value="${esc(sel)}" selected>${esc(sel.replace(/^_/, "").replace(/-/g, " "))}</option>` : "") +
      list.map((e) => `<option value="${esc(e.wikilink)}"${e.wikilink === sel ? " selected" : ""}>${esc(e.label)}</option>`).join("")
    );
  };

  app.innerHTML = `${opts.notice ? `<p class="banner">${esc(opts.notice)}</p>` : ""}
    <form class="compose" id="form">
      <input id="title" class="compose-title" placeholder="# title" aria-label="Title (optional)" autocapitalize="sentences" enterkeyhint="next">
      <textarea id="notes" class="compose-notes" placeholder="type here…" aria-label="Notes" spellcheck="true" autocapitalize="sentences"></textarea>
      <div class="tray">
        <div id="file-list" class="tiles"></div>
        <label class="tile add"><input type="file" id="camera" accept="image/*" capture="environment" hidden>+ camera</label>
        <label class="tile add"><input type="file" id="picker" multiple hidden>+ file</label>
      </div>
      <div class="group"><div class="rows">
        <label class="field"><span>link:</span><input id="url" type="url" inputmode="url" placeholder="-" autocapitalize="none" autocorrect="off"></label>
        <label class="field"><span>tags:</span><input id="tags" placeholder="-" autocapitalize="none" autocorrect="off"></label>
        <label class="field"><span>project:</span><select id="project">${options(para.projects, d.project)}</select></label>
        <label class="field"><span>area:</span><select id="area">${options(para.areas, d.area)}</select></label>
      </div></div>
      <div class="bar">
        <div class="md-tools" id="md-tools" hidden>
          <button type="button" data-cmd="heading" aria-label="Heading">#</button>
          <button type="button" data-cmd="bold" aria-label="Bold">**</button>
          <button type="button" data-cmd="italic" aria-label="Italic">_</button>
          <button type="button" data-cmd="list" aria-label="List">-</button>
          <button type="button" data-cmd="task" aria-label="Task">[ ]</button>
          <button type="button" data-cmd="quote" aria-label="Quote">&gt;</button>
          <button type="button" data-cmd="code" aria-label="Code">\`</button>
          <button type="button" data-cmd="wikilink" aria-label="Wikilink">[[</button>
        </div>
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
    const fileFace = (name) => `<span class="tile-file">.${esc((parseFilename(name).ext || "file").replace(".", "").toLowerCase())}</span>`;
    const keptHtml = kept.map(
      (name, i) =>
        `<div class="tile" title="${esc(name)}">${isImageName(name) ? `<img data-vault-src="${esc(name)}" alt="${esc(name)}">` : fileFace(name)}` +
        `<button type="button" class="tile-x" data-kept="${i}" aria-label="Remove ${esc(name)} from the note">×</button></div>`,
    );
    const newHtml = formFiles.files.map(
      (pf, i) =>
        `<div class="tile fresh" title="${esc(pf.file.name)}">${pf.file.type.startsWith("image/") ? `<img data-local="${i}" alt="${esc(pf.file.name)}">` : fileFace(pf.file.name)}` +
        `<button type="button" class="tile-x" data-new="${i}" aria-label="Remove ${esc(pf.file.name)}">×</button></div>`,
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
    // Grow in whole 24px lines (min 8) so the page stays on the grid.
    f.notes.style.height = `${Math.max(8, Math.ceil(f.notes.scrollHeight / 24)) * 24}px`;
  };
  f.notes.addEventListener("input", grow);
  grow();

  if (opts.autofocus) f.notes.focus();
  upgradeNotes(f, persist);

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

// ---------- voice capture (Chrome's built-in speech recognition: free, no key) ----------
const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
let dictation = null; // the running session, stopped when leaving the screen

function stopDictation() {
  dictation?.stop();
  dictation = null;
}

const WAVE_CHARS = " ▁▂▃▄▅▆▇█";
const WAVE_ROWS = 3; // 3 rows × 8 steps = 24 levels, drawn in the grid font

/** Live waveform from the microphone level (or, if the mic can't be shared, from detected speech). */
function startWave(el) {
  const cols = () => Math.max(8, Math.floor(el.clientWidth / 9));
  let levels = new Array(cols()).fill(0);
  let analyser = null;
  let stream = null;
  let ctx = null;
  let speaking = 0; // fallback: ms timestamp until which we treat it as speech
  let paused = false;
  let raf = 0;
  let last = 0;
  const buf = new Uint8Array(1024);

  const draw = () => {
    const rows = [];
    for (let r = WAVE_ROWS - 1; r >= 0; r--) {
      rows.push(levels.map((lvl) => WAVE_CHARS[Math.max(0, Math.min(8, lvl - r * 8))]).join(""));
    }
    el.textContent = rows.join("\n");
  };

  const tick = (t) => {
    raf = requestAnimationFrame(tick);
    if (t - last < 50) return; // ~20 fps is plenty for a terminal
    last = t;
    let v = 0;
    if (!paused) {
      if (analyser) {
        analyser.getByteTimeDomainData(buf);
        let sum = 0;
        for (const x of buf) sum += ((x - 128) / 128) ** 2;
        v = Math.min(1, Math.sqrt(sum / buf.length) * 6);
      } else if (performance.now() < speaking) v = 0.25 + Math.random() * 0.6;
    }
    const n = cols();
    if (levels.length !== n) levels = new Array(n).fill(0);
    levels.shift();
    levels.push(paused ? 0 : Math.max(1, Math.round(v * WAVE_ROWS * 8)));
    draw();
  };
  raf = requestAnimationFrame(tick);

  const releaseMic = () => {
    stream?.getTracks().forEach((tr) => tr.stop());
    ctx?.close().catch(() => {});
    analyser = stream = ctx = null;
  };

  (async () => {
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      ctx = new AudioContext();
      analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      ctx.createMediaStreamSource(stream).connect(analyser);
    } catch {
      releaseMic(); // fall back to speech-driven waves
    }
  })();

  return {
    heard: () => (speaking = performance.now() + 700),
    pause: (p) => (paused = p),
    releaseMic, // if recognition can't get the mic while we hold it
    get hasMic() {
      return !!analyser;
    },
    stop() {
      cancelAnimationFrame(raf);
      releaseMic();
    },
  };
}

function viewVoice() {
  setHeader("voice", { back: true });
  if (!SpeechRec) {
    app.innerHTML = `<p class="banner">Voice isn't available in this browser. Open the app in Chrome, or use the keyboard's mic button on a new note.</p>`;
    return;
  }
  const saved = store.get("draft:voice", { notes: "" });
  let text = saved.notes || "";
  let interim = "";

  app.innerHTML = `<section class="voice">
      <pre class="wave" id="wave" aria-hidden="true"></pre>
      <p class="voice-state" id="vstate">starting…</p>
      <p class="voice-text" id="vtext"></p>
    </section>
    <div class="bar">
      <button type="button" class="btn quiet" id="vdiscard">discard</button>
      <button type="button" class="icon" id="vpause">pause</button>
      <button type="button" class="icon" id="vedit">edit</button>
      <button type="button" class="btn primary" id="vsave">save</button>
    </div>`;
  const $ = (id) => document.getElementById(id);
  const drawText = () => {
    $("vtext").innerHTML = `${esc(text)}${interim ? `<span class="interim">${esc(dictationText(text, interim))}</span>` : ""}`;
    if (!text && !interim) $("vtext").innerHTML = `<span class="interim">Start talking.</span>`;
  };
  const keep = () => (text ? store.set("draft:voice", { notes: text }) : store.del("draft:voice"));
  drawText();

  const wave = startWave($("wave"));
  let active = false;
  let rec = null;
  let retriedWithoutMeter = false;

  const setState = (s) => ($("vstate").textContent = s);
  const listen = () => {
    active = true;
    wave.pause(false);
    $("vpause").textContent = "pause";
    rec = new SpeechRec();
    rec.lang = navigator.language || "en-GB";
    rec.interimResults = true;
    rec.continuous = false; // one phrase per session, restarted on end: avoids Android's repeated-result bug
    rec.onstart = () => setState("listening");
    rec.onspeechstart = () => wave.heard();
    rec.onresult = (e) => {
      interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) text += dictationText(text, r[0].transcript);
        else interim += r[0].transcript;
      }
      wave.heard();
      keep();
      drawText();
    };
    rec.onerror = (e) => {
      if (e.error === "no-speech" || e.error === "aborted") return; // keep listening
      if (e.error === "audio-capture" && wave.hasMic && !retriedWithoutMeter) {
        retriedWithoutMeter = true; // the level meter is holding the mic: let speech have it
        wave.releaseMic();
        return;
      }
      active = false;
      setState("stopped");
      toast(
        {
          "not-allowed": "Microphone blocked. Allow it for this site in Chrome's settings.",
          "service-not-allowed": "Microphone blocked. Allow it for this site in Chrome's settings.",
          network: "Voice needs an internet connection.",
          "audio-capture": "No microphone found.",
        }[e.error] || `Voice stopped: ${e.error}`,
        "error",
      );
    };
    rec.onend = () => {
      interim = "";
      drawText();
      if (!active) return;
      setTimeout(() => {
        if (!active) return;
        try {
          rec.start();
        } catch {}
      }, 120);
    };
    try {
      rec.start();
    } catch {
      active = false;
      setState("tap resume to start");
      $("vpause").textContent = "resume";
    }
  };
  const halt = () => {
    active = false;
    try {
      rec?.stop();
    } catch {}
    wave.pause(true);
    setState("paused");
    $("vpause").textContent = "resume";
  };

  dictation = {
    stop() {
      active = false;
      try {
        rec?.abort();
      } catch {}
      wave.stop();
    },
  };

  $("vpause").onclick = () => (active ? halt() : listen());
  $("vdiscard").onclick = () => {
    store.del("draft:voice");
    stopDictation();
    go("#/", { replace: true });
  };
  $("vedit").onclick = () => {
    const all = (text + (interim ? dictationText(text, interim) : "")).trim();
    const d = loadNewDraft();
    store.set("draft:new", { ...d, attachments: undefined, notes: [d.notes, all].filter(Boolean).join("\n\n") });
    store.del("draft:voice");
    stopDictation();
    go("#/new", { replace: true });
  };
  $("vsave").onclick = async () => {
    const all = (text + (interim ? dictationText(text, interim) : "")).trim();
    if (!all) return toast("Nothing heard yet.");
    halt();
    const btn = $("vsave");
    btn.disabled = true;
    btn.textContent = "saving";
    try {
      await saveNewCapture({ ...EMPTY_FIELDS, notes: all }, [], new Date(), 0);
      store.del("draft:voice");
    } catch (e) {
      btn.disabled = false;
      btn.textContent = "save";
      toast(`${e.message} Your words are kept on this phone.`, "error");
    }
  };

  listen();
}

// ---------- live-preview Markdown editor (CodeMirror 6, bundled in vendor/editor.js) ----------
let editorModule = null;
const loadEditor = () => (editorModule ||= import("./vendor/editor.js").catch((e) => ((editorModule = null), Promise.reject(e))));

/** Swap the notes <textarea> for the Markdown editor. If it can't load, the textarea keeps working. */
async function upgradeNotes(f, persist) {
  const ta = f.notes;
  let mod;
  try {
    mod = await loadEditor();
  } catch {
    return;
  }
  if (!ta.isConnected) return;
  const hadFocus = document.activeElement === ta;
  const host = document.createElement("div");
  host.className = "compose-notes cm-host";
  ta.replaceWith(host);
  const view = mod.createMarkdownEditor(host, { doc: ta.value, placeholder: ta.placeholder, onChange: () => persist() });
  f.notes = {
    get value() {
      return view.state.doc.toString();
    },
    set value(v) {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: v } });
    },
    focus: () => view.focus(),
  };
  if (hadFocus) view.focus();

  const tools = document.getElementById("md-tools");
  if (!tools) return;
  tools.hidden = false;
  tools.addEventListener("mousedown", (e) => e.preventDefault()); // keep the keyboard up
  tools.addEventListener("click", (e) => {
    const cmd = e.target.closest("[data-cmd]")?.dataset.cmd;
    if (!cmd) return;
    if (!view.hasFocus) view.focus();
    mod.commands[cmd](view);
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

/** Create a new inbox note (shared by the New form and the voice screen). */
async function saveNewCapture(v, attachments, now, uploaded) {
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
}

function viewNew() {
  setHeader("new", { back: true, actions: `<button class="icon" id="paste" type="button">paste</button>` });
  const d = loadNewDraft();
  mountCaptureForm({
    key: "new",
    fields: d,
    submitLabel: "save",
    autofocus: !d.title && !d.notes && !d.url,
    saveDraft: (v) => {
      const { attachments, ...rest } = v;
      if (Object.values(rest).some(Boolean)) store.set("draft:new", rest);
      else store.del("draft:new");
    },
    clearDraft: () => store.del("draft:new"),
    onSubmit: saveNewCapture,
  });
}

async function viewEdit(name) {
  setHeader("edit", { back: true, actions: `<button class="icon" id="paste" type="button">paste</button>` });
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
    submitLabel: "save",
    notice,
    discardLabel: draft ? "discard" : "",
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
  setHeader("cfg", { back: configured(), actions: `<button class="icon" id="install" type="button" hidden>install</button>` });
  syncInstallButton();
  const c = config();
  const field = (id, label, value, attrs = "") =>
    `<label class="field"><span>${label}</span><input id="${id}" value="${esc(value)}" autocapitalize="none" autocorrect="off" spellcheck="false" ${attrs}></label>`;
  app.innerHTML = `<form class="settings" id="form">
      <section class="group"><h2 class="group-label">github</h2><div class="rows">
        ${field("token", "token:", c.token, 'type="password" placeholder="github_pat_…"')}
        ${field("owner", "user:", c.owner, 'placeholder="your-username"')}
      </div>
      <p class="help">Make a fine-grained token that can only see your vault repo, with Contents set to Read and write. It's kept on this phone only.</p></section>
      <section class="group"><h2 class="group-label">vault</h2><div class="rows">
        ${field("repo", "repo:", c.repo)}
        ${field("branch", "branch:", c.branch)}
        ${field("folder", "folder:", c.folder)}
      </div></section>
      <p class="result" id="result" role="status"></p>
      <div class="bar"><button class="btn primary" id="save">save + test</button></div>
    </form>`;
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

// ---------- install to home screen ----------
let installPrompt = window.__installPrompt || null;
const isInstalled = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;

function syncInstallButton() {
  const b = document.getElementById("install");
  if (!b) return;
  b.hidden = !installPrompt || isInstalled();
  b.onclick = async () => {
    if (!installPrompt) return;
    installPrompt.prompt();
    const { outcome } = await installPrompt.userChoice;
    if (outcome === "accepted") installPrompt = null;
    syncInstallButton();
  };
}

window.addEventListener("oi-installable", () => {
  installPrompt = window.__installPrompt;
  syncInstallButton();
});
window.addEventListener("appinstalled", () => {
  installPrompt = null;
  syncInstallButton();
  toast("Installed. Open it from your home screen.", "ok");
});

// ---------- router ----------
function route() {
  stopDictation();
  const [, view, arg] = (location.hash || "#/").match(/^#\/([^/]*)\/?(.*)$/) || [];
  window.scrollTo(0, 0);
  if (!configured() && view !== "settings") return go("#/settings");
  if (view === "note" && arg) return viewNote(decodeURIComponent(arg));
  if (view === "edit" && arg) return viewEdit(decodeURIComponent(arg));
  if (view === "new") return viewNew();
  if (view === "voice") return viewVoice();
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
