# Octopus Inbox 🐙

A tiny installable phone app for the `00_Inbox/` of my Obsidian vault ([my-octopus-brain](https://github.com/josh-gree/my-octopus-brain)): **create, view and edit inbox items** without running Obsidian or git on the phone.

It talks straight to the GitHub API from the browser. Each save is a commit to the vault repo, and the laptop's Obsidian Git plugin pulls it in (every 10 minutes, or on demand). AI work stays on the laptop.

**App:** https://josh-gree.github.io/octopus-inbox/

## Set up on the phone (once)

1. **Make a token** at GitHub → Settings → Developer settings → *Fine-grained tokens* → **Generate new token**
   - Repository access: **Only select repositories** → `my-octopus-brain`
   - Permissions → Repository → **Contents: Read and write** (nothing else)
   - Pick an expiry and copy the token
2. **Open the app URL in Chrome** on the phone and tap **[install]** at the top of the inbox (or ⋮ menu → **Install app**). It then opens full-screen from its own home-screen icon, shows up in the app drawer, and appears in Android's **Share** menu. On iPhone use Safari → Share → *Add to Home Screen*.
3. Open it from the home screen → **Settings** → paste the token, your GitHub username, and leave repo `my-octopus-brain`, branch `main`, folder `00_Inbox` → **Save & test**.

Long-press the icon for a **New inbox item** shortcut.

The token is kept in this app's browser storage **on the phone only**. It's never in this repo or sent anywhere except `api.github.com`. Since it can only touch the one repo's contents, revoke it on GitHub if you lose the phone.

## What it does

- **List** inbox notes, newest first (`_Inbox.md` index hidden), with summary or first line.
- **New** capture, matching the vault's Raycast **Capture to Inbox** form field for field: title, notes, URL, images/files (camera or picker), tags, Project and Area. Notes are byte-for-byte what Raycast writes (`node tools/parity-raycast.mjs` checks this):
  - `00_Inbox/YYYY-MM-DD-HHMM-Title-Case-Slug.md` (`-1`, `-2`… if taken); title from the title field, else first line of notes, else the URL, else the file name.
  - A URL adds `source:` to the frontmatter, a `**Source:**` link and the `link` tag.
  - Files go to `90_System/Attachments/YYYY-MM-DD-HHMM-name.ext` and are embedded with `![[…]]` (images add the `image` tag). Max 20 MB each.
  - **Paste** fills the URL or notes from the clipboard. **Share → Inbox** from any Android app (Chrome, YouTube…) opens a prefilled capture.
  - Unlike Raycast, the phone can't fetch a page's title for a typed URL (browsers block it), but sharing from Chrome passes the page title along.
- **View** with light Markdown rendering (tasks, wikilinks, callouts) and images: `![[photo.jpg]]` embeds are loaded from `90_System/Attachments` with your token (the vault is private); other files open on tap.
- **Edit** uses the same form as New: title, notes, URL, images/files (add new, or remove from the note), tags, project, area. Frontmatter the form doesn't own (summary, people, ai_processed…) is kept in place, and `updated:` is bumped. Saving without changes writes nothing.
- **Live-preview Markdown editor** (CodeMirror 6, the engine Obsidian uses): lines you aren't editing look like the rendered note; the line with the cursor shows raw Markdown. Lists and tasks continue on Enter, brackets auto-close, tap a checkbox to tick it, and a shortcut row above the keyboard does `#` `**` `_` `-` `[ ]` `>` `` ` `` `[[`.
- **Voice notes**: tap `[voice]` on the inbox (or long-press the app icon → *Voice note*), watch the live waves while you speak, then `[save]` (or `[edit]` to tidy it in the editor first). Uses Chrome's built-in speech recognition: free and no key, but the audio is usually transcribed by Google, so it needs a connection.
- **Drafts survive** closing the app or being offline. Unsaved work is listed at the top until it's saved.
- **Delete** a note (with an in-app confirm). It's a normal commit, so it can be recovered from the vault's git history.
- **No silent overwrites**: if the note changed elsewhere since you opened it, the save is refused and your text is kept as a draft.
- Works offline for reading the last synced list (app shell is cached by a service worker).

Triage (moving notes into PARA folders) is left to the laptop.

## Develop

No build step. Plain ES modules.

```bash
npm test                     # node --test (pure helpers in lib.js)
python3 -m http.server 8000  # then open http://localhost:8000
python3 tools/make_icons.py  # regenerate icons/
node tools/parity-raycast.mjs   # compare with the Raycast capture (needs the vault checked out at ~/src/my-octopus-brain)
cd editor && npm install && npm run build   # rebuild vendor/editor.js (CodeMirror 6 editor) and vendor/wave.js (SiriWave)
```

Deploys via GitHub Pages from `main` (`/`). Bump `VERSION` in `app.js` and `CACHE` in `sw.js` when shipping changes. The version shows at the bottom of every screen.
