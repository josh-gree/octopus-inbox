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
  localDate,
  noteTitle,
  preview,
  renderMarkdown,
  skippedTags,
  splitFrontmatter,
} from "./lib.js";

export const VERSION = "0.5.0";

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
      if (!res.ok) throw new ApiError(res.status, res.status === 404 ? "not found" : res.statusText);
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
    b.textContent = `🖼 ${name}${why ? ` (${why})` : ""}`;
    return b;
  };
  root.querySelectorAll("img[data-vault-src]").forEach(async (img) => {
    const name = img.dataset.vaultSrc;
    img.onerror = () => img.replaceWith(openButton(name, "can't preview, tap to open"));
    try {
      img.src = await vaultBlobUrl(name);
    } catch (e) {
      img.replaceWith(openButton(name, `couldn't load: ${e.message}`));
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
let toastTimer;
function toast(msg, kind = "") {
  toastEl.textContent = msg;
  toastEl.className = `toast show ${kind}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toastEl.className = "toast"), 3500);
}

function setHeader(title, { back = false, actions = "" } = {}) {
  document.getElementById("hdr-title").textContent = title;
  document.getElementById("hdr-back").hidden = !back;
  document.getElementById("hdr-actions").innerHTML = actions;
}

const go = (hash, { replace = false } = {}) => (replace ? location.replace(hash) : (location.hash = hash));
const fmtDate = (d) =>
  d ? d.toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "";

function draftKeys() {
  return store.keys("draft:");
}

// ---------- views ----------
async function viewList() {
  setHeader("Inbox", {
    actions: `<button class="icon" id="refresh" aria-label="Refresh">⟳</button><a class="icon" href="#/settings" aria-label="Settings">⚙</a>`,
  });

  const draw = (notes, status = "") => {
    const drafts = draftKeys();
    const draftHtml = drafts.length
      ? `<section class="drafts"><h2>Unsaved on this phone</h2>${drafts
          .map((k) => {
            const name = k.slice("draft:".length);
            const d = store.get(k, {});
            const label =
              name === "new"
                ? captureTitle({ title: d.title, notes: d.notes ?? d.body ?? "", url: d.url })
                : d.fields?.title || noteTitle(d.body || "", name);
            const href = name === "new" ? "#/new" : `#/edit/${enc(name)}`;
            return `<a class="item draft" href="${href}"><span class="title">${esc(label)}</span><span class="meta">Draft. Tap to finish saving.</span></a>`;
          })
          .join("")}</section>`
      : "";
    const items = notes.length
      ? notes
          .map(
            (n) => `<a class="item" href="#/note/${enc(n.name)}">
              <span class="title">${esc(noteTitle(n.text, n.name))}</span>
              <span class="meta">${esc(fmtDate(filenameDate(n.name)))}</span>
              <span class="preview">${esc(preview(n.text))}</span></a>`,
          )
          .join("")
      : `<p class="empty">${status ? "" : "Inbox zero. 🐙"}</p>`;
    app.innerHTML = `${status ? `<p class="status">${esc(status)}</p>` : ""}${draftHtml}<div class="list">${items}</div>
      <a class="fab" href="#/new" aria-label="New inbox item">＋</a>`;
  };

  const load = async () => {
    draw(store.get("notes", []), "Syncing…");
    try {
      draw(await fetchList());
    } catch (e) {
      draw(store.get("notes", []), `${e.message} Showing the last synced copy.`);
    }
  };
  document.getElementById("refresh").onclick = load;
  await load();
}

async function viewNote(name) {
  setHeader("", {
    back: true,
    actions: `<button class="icon" id="hdr-del" aria-label="Delete note">🗑</button><a class="btn small" href="#/edit/${enc(name)}">Edit</a>`,
  });
  document.getElementById("hdr-del").onclick = () => {
    const del = document.getElementById("del");
    if (!del) return toast("Still loading…");
    del.click();
    document.getElementById("confirm").scrollIntoView({ behavior: "smooth", block: "center" });
  };
  const draw = (note, status = "") => {
    const { frontmatter, body } = splitFrontmatter(note.text);
    document.getElementById("hdr-title").textContent = noteTitle(note.text, name);
    app.innerHTML = `${status ? `<p class="status">${esc(status)}</p>` : ""}
      <article class="md">${renderMarkdown(body)}</article>
      ${frontmatter ? `<details class="fm"><summary>Properties</summary><pre>${esc(frontmatter.trim())}</pre></details>` : ""}
      <p class="filename">${esc(name)}</p>
      <div class="danger-zone">
        <button type="button" class="btn danger" id="del">Delete note</button>
        <div class="confirm" id="confirm" hidden>
          <p>Delete this note from the vault? You can still recover it from the vault's git history.</p>
          <div class="row">
            <button type="button" class="btn ghost" id="del-cancel">Cancel</button>
            <button type="button" class="btn danger solid" id="del-yes">Delete</button>
          </div>
        </div>
      </div>`;
    hydrateEmbeds(app.querySelector(".md"));
    const delBtn = document.getElementById("del");
    const confirmBox = document.getElementById("confirm");
    delBtn.onclick = () => {
      delBtn.hidden = true;
      confirmBox.hidden = false;
    };
    document.getElementById("del-cancel").onclick = () => {
      delBtn.hidden = false;
      confirmBox.hidden = true;
    };
    document.getElementById("del-yes").onclick = async (ev) => {
      const btn = ev.currentTarget;
      btn.disabled = true;
      btn.textContent = "Deleting…";
      try {
        await deleteNote(name, note.sha);
        toast("Deleted", "ok");
        go("#/", { replace: true });
      } catch (e) {
        btn.disabled = false;
        btn.textContent = "Delete";
        const changed = e.status === 409 || (e.status === 422 && /sha/i.test(e.message));
        toast(changed ? "This note changed somewhere else. Reload it before deleting." : e.message, "error");
      }
    };
  };
  const cached = store.get("notes", []).find((n) => n.name === name);
  if (cached) draw(cached, "Syncing…");
  else app.innerHTML = `<p class="status">Loading…</p>`;
  try {
    draw(await fetchNote(name));
  } catch (e) {
    if (cached) draw(cached, `${e.message} Showing the last synced copy.`);
    else app.innerHTML = `<p class="status error">${esc(e.message)}</p>`;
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
      `<option value="">None (triage later)</option>` +
      (sel && !known ? `<option value="${esc(sel)}" selected>${esc(sel.replace(/^_/, "").replace(/-/g, " "))}</option>` : "") +
      list.map((e) => `<option value="${esc(e.wikilink)}"${e.wikilink === sel ? " selected" : ""}>${esc(e.label)}</option>`).join("")
    );
  };

  app.innerHTML = `${opts.notice ? `<p class="status">${esc(opts.notice)}</p>` : ""}
    <form class="editor capture" id="form">
      <input id="title" placeholder="Title (optional)" autocapitalize="sentences" enterkeyhint="next">
      <textarea id="notes" class="${opts.tallNotes ? "" : "short"}" placeholder="Quick thought, pasted snippet, meeting dump…" spellcheck="true" autocapitalize="sentences"></textarea>
      <input id="url" type="url" inputmode="url" placeholder="URL (optional)" autocapitalize="none" autocorrect="off">
      <div class="files">
        <div class="row">
          <label class="btn small"><input type="file" id="camera" accept="image/*" capture="environment" hidden>📷 Camera</label>
          <label class="btn small"><input type="file" id="picker" multiple hidden>📎 Images / files</label>
        </div>
        <ul id="file-list" class="file-list"></ul>
      </div>
      <input id="tags" placeholder="Tags: onboarding, idea, reading" autocapitalize="none" autocorrect="off">
      <label class="select">Project<select id="project">${options(para.projects, d.project)}</select></label>
      <label class="select">Area<select id="area">${options(para.areas, d.area)}</select></label>
      <div class="bar">
        ${opts.discardLabel ? `<button type="button" class="btn ghost" id="discard">${esc(opts.discardLabel)}</button>` : ""}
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
    const keptHtml = kept.map(
      (name, i) =>
        `<li class="kept">${isImageName(name) ? `<img data-vault-src="${esc(name)}" alt="">` : "📎"}<span>${esc(name)}</span><small>in note</small>` +
        `<button type="button" class="icon" data-kept="${i}" aria-label="Remove ${esc(name)} from note">✕</button></li>`,
    );
    const newHtml = formFiles.files.map(
      (pf, i) =>
        `<li>${pf.file.type.startsWith("image/") ? `<img data-local="${i}" alt="">` : "📎"}<span>${esc(pf.file.name)}</span>` +
        `<small>${Math.max(1, Math.round(pf.file.size / 1024))} KB${pf.savedName ? " · uploaded" : " · new"}</small>` +
        `<button type="button" class="icon" data-new="${i}" aria-label="Remove ${esc(pf.file.name)}">✕</button></li>`,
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
  setHeader("New", { back: true, actions: `<button class="btn small" id="paste" type="button">Paste</button>` });
  const d = loadNewDraft();
  mountCaptureForm({
    key: "new",
    fields: d,
    submitLabel: "Capture to inbox",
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
  setHeader("Edit", { back: true, actions: `<button class="btn small" id="paste" type="button">Paste</button>` });
  const key = `draft:${name}`;
  let draft = store.get(key);
  if (draft && !draft.fields) {
    // Drafts from older versions stored the raw body.
    draft = draft.body != null ? { sha: draft.sha, fields: parseCapture((draft.frontmatter || "") + draft.body) } : null;
  }
  let note = store.get("notes", []).find((n) => n.name === name);
  let notice = "";
  app.innerHTML = `<p class="status">Loading…</p>`;
  try {
    note = await fetchNote(name);
  } catch (e) {
    if (!note) {
      app.innerHTML = `<p class="status error">${esc(e.message)}</p>`;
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
    submitLabel: "Save",
    tallNotes: parsed.notes.split("\n").length > 8,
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
    `<label>${label}<input id="${id}" value="${esc(value)}" autocapitalize="none" autocorrect="off" spellcheck="false" ${attrs}></label>`;
  app.innerHTML = `<form class="settings" id="form">
      <p class="hint">Use a <strong>fine-grained</strong> GitHub token that can only access your vault repo, with <em>Contents: Read and write</em>. It's stored on this phone only.</p>
      ${field("token", "GitHub token", c.token, 'type="password" placeholder="github_pat_…"')}
      ${field("owner", "GitHub username", c.owner, 'placeholder="your-username"')}
      ${field("repo", "Vault repo", c.repo)}
      ${field("branch", "Branch", c.branch)}
      ${field("folder", "Inbox folder", c.folder)}
      <div class="bar"><button class="btn primary" id="save">Save &amp; test</button></div>
      <p class="status" id="result"></p>
      <p class="hint">Version <span id="ver"></span></p>
    </form>`;
  document.getElementById("ver").textContent = VERSION;
  document.getElementById("form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const next = {};
    for (const k of Object.keys(DEFAULTS)) next[k] = document.getElementById(k).value.trim();
    store.set("config", next);
    const out = document.getElementById("result");
    out.className = "status";
    out.textContent = "Testing…";
    try {
      const repo = await gh(`/repos/${enc(next.owner)}/${enc(next.repo)}`);
      if (repo.permissions && !repo.permissions.push) throw new ApiError(403, "Token can read but not write. Give it Contents: Read and write.");
      const notes = await fetchList();
      out.className = "status ok";
      out.textContent = `Connected ✓ Found ${notes.length} inbox item${notes.length === 1 ? "" : "s"}.`;
      setTimeout(() => go("#/"), 900);
    } catch (e) {
      out.className = "status error";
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
