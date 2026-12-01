import {
  buildNote,
  candidateFilename,
  decodeBase64,
  deriveTitle,
  encodeBase64,
  escapeHtml,
  filenameDate,
  localDate,
  noteTitle,
  preview,
  renderMarkdown,
  skippedTags,
  splitFrontmatter,
  touchUpdated,
} from "./lib.js";

export const VERSION = "0.3.0";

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
function contentsPath(name) {
  const c = config();
  const folder = c.folder.split("/").filter(Boolean).map(enc).join("/");
  return `/repos/${enc(c.owner)}/${enc(c.repo)}/contents/${folder}/${enc(name)}`;
}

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
            const label = name === "new" ? deriveTitle(d.title, d.body) || "New note" : noteTitle(d.body || "", name);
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

async function viewEdit(name) {
  setHeader("Edit", { back: true });
  const key = `draft:${name}`;
  const draft = store.get(key);
  let note = store.get("notes", []).find((n) => n.name === name);
  let warning = "";
  try {
    note = await fetchNote(name);
  } catch (e) {
    if (!note && !draft) {
      app.innerHTML = `<p class="status error">${esc(e.message)}</p>`;
      return;
    }
    warning = `${e.message} You can keep editing. It'll stay saved on this phone until you're back online.`;
  }

  const base = draft ? { sha: draft.sha, text: draft.frontmatter + draft.body } : note;
  const { frontmatter, body } = splitFrontmatter(base.text);
  if (draft) {
    warning ||=
      note && note.sha !== draft.sha
        ? "Restored your unsaved draft, but this note has changed on GitHub since. Saving will tell you if it clashes."
        : "Restored your unsaved draft.";
  }

  app.innerHTML = `${warning ? `<p class="status">${esc(warning)}</p>` : ""}
    <form class="editor" id="form">
      <textarea id="body" spellcheck="true" autocapitalize="sentences" aria-label="Note"></textarea>
      <div class="bar">
        ${draft ? `<button type="button" class="btn ghost" id="discard">Discard draft</button>` : ""}
        <button class="btn primary" id="save">Save</button>
      </div>
    </form>`;
  const ta = document.getElementById("body");
  ta.value = draft ? draft.body : body;

  ta.addEventListener("input", () => store.set(key, { sha: base.sha, frontmatter, body: ta.value }));
  document.getElementById("discard")?.addEventListener("click", () => {
    store.del(key);
    go(`#/note/${enc(name)}`);
  });

  document.getElementById("form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const original = splitFrontmatter(note?.text || "").body;
    if (note && ta.value === original && note.sha === base.sha) {
      store.del(key);
      return go(`#/note/${enc(name)}`, { replace: true });
    }
    store.set(key, { sha: base.sha, frontmatter, body: ta.value });
    let text = touchUpdated(frontmatter, localDate(new Date())) + ta.value;
    if (!text.endsWith("\n")) text += "\n";
    const btn = document.getElementById("save");
    btn.disabled = true;
    btn.textContent = "Saving…";
    try {
      await putNote(name, text, { sha: base.sha, message: `inbox: edit ${name} (phone)` });
      store.del(key);
      toast("Saved ✓", "ok");
      go(`#/note/${enc(name)}`, { replace: true });
    } catch (e) {
      btn.disabled = false;
      btn.textContent = "Save";
      if (e.status === 409 || (e.status === 422 && /sha/i.test(e.message))) {
        toast("This note changed somewhere else. Your text is kept as a draft. Copy it, discard the draft, and reapply it.", "error");
      } else {
        toast(`${e.message} Your text is saved on this phone.`, "error");
      }
    }
  });
}

function viewNew() {
  setHeader("New", { back: true });
  const key = "draft:new";
  const d = store.get(key, { title: "", tags: "", body: "" });
  app.innerHTML = `<form class="editor" id="form">
      <input id="title" placeholder="Title (optional)" autocapitalize="sentences" enterkeyhint="next">
      <textarea id="body" placeholder="What's on your mind?" spellcheck="true" autocapitalize="sentences"></textarea>
      <input id="tags" placeholder="Tags, comma separated, e.g. idea, q4 (optional)" autocapitalize="none" autocorrect="off">
      <div class="bar"><button class="btn primary" id="save">Save to inbox</button></div>
    </form>`;
  const f = { title: document.getElementById("title"), body: document.getElementById("body"), tags: document.getElementById("tags") };
  f.title.value = d.title;
  f.body.value = d.body;
  f.tags.value = d.tags;
  const persist = () => {
    const v = { title: f.title.value, tags: f.tags.value, body: f.body.value };
    if (v.title || v.tags || v.body) store.set(key, v);
    else store.del(key);
  };
  Object.values(f).forEach((el) => el.addEventListener("input", persist));
  f.body.focus();

  document.getElementById("form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (!f.body.value.trim() && !f.title.value.trim()) return toast("Write something first.");
    persist();
    const btn = document.getElementById("save");
    btn.disabled = true;
    btn.textContent = "Saving…";
    const now = new Date();
    const title = deriveTitle(f.title.value, f.body.value);
    const content = buildNote({ title: f.title.value, body: f.body.value || f.title.value, tags: f.tags.value, now });
    const existing = new Set(store.get("notes", []).map((n) => n.name));
    try {
      let saved;
      for (let attempt = 0; attempt < 20 && !saved; attempt++) {
        const name = candidateFilename(now, title, attempt);
        if (existing.has(name)) continue;
        try {
          saved = await putNote(name, content, { message: `inbox: add ${name} (phone)` });
        } catch (e) {
          // 422 without a sha means the file already exists: try the next suffix.
          if (e.status === 422) continue;
          throw e;
        }
      }
      if (!saved) throw new ApiError(0, "Couldn't find a free filename.");
      store.del(key);
      const skipped = skippedTags(f.tags.value);
      toast(skipped.length ? `Saved ✓ Skipped tag${skipped.length > 1 ? "s" : ""} ${skipped.join(", ")}: tags need a letter.` : "Saved to inbox ✓", "ok");
      go("#/", { replace: true });
    } catch (e) {
      btn.disabled = false;
      btn.textContent = "Save to inbox";
      toast(`${e.message} Your note is kept on this phone. Try again later.`, "error");
    }
  });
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
