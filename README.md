# Octopus Inbox 🐙

A tiny installable phone app for the `00_Inbox/` of my Obsidian vault ([my-octopus-brain](https://github.com/josh-gree/my-octopus-brain)): **create, view and edit inbox items** without running Obsidian or git on the phone.

It talks straight to the GitHub API from the browser. Each save is a commit to the vault repo, and the laptop's Obsidian Git plugin pulls it in (every 10 minutes, or on demand). AI work stays on the laptop.

**App:** https://josh-gree.github.io/octopus-inbox/

## Set up on the phone (once)

1. **Make a token** at GitHub → Settings → Developer settings → *Fine-grained tokens* → **Generate new token**
   - Repository access: **Only select repositories** → `my-octopus-brain`
   - Permissions → Repository → **Contents: Read and write** (nothing else)
   - Pick an expiry and copy the token
2. **Open the app URL in Chrome** on the phone → ⋮ menu → **Install app** (or *Add to Home screen*). On iPhone use Safari → Share → *Add to Home Screen*.
3. Open it from the home screen → **Settings** → paste the token, your GitHub username, and leave repo `my-octopus-brain`, branch `main`, folder `00_Inbox` → **Save & test**.

Long-press the icon for a **New inbox item** shortcut.

The token is kept in this app's browser storage **on the phone only**. It's never in this repo or sent anywhere except `api.github.com`. Since it can only touch the one repo's contents, revoke it on GitHub if you lose the phone.

## What it does

- **List** inbox notes, newest first (`_Inbox.md` index hidden), with summary or first line.
- **New** note: written as `00_Inbox/YYYY-MM-DD-HHMM-Title-Case-Slug.md` with the same frontmatter as the vault's `scripts/capture.py` (`-1`, `-2`… if the name is taken).
- **View** with light Markdown rendering (tasks, wikilinks, callouts), and **edit** the body. Frontmatter is preserved and `updated:` is bumped.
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
```

Deploys via GitHub Pages from `main` (`/`). Bump `VERSION` in `app.js` and `CACHE` in `sw.js` when shipping changes. The version shows at the bottom of every screen.
