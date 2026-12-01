#!/usr/bin/env node
// Check that the phone app writes the same notes as the Raycast "Capture to Inbox" command.
// Bundles raycast/src/lib/vault.ts with esbuild (from the Raycast extension's node_modules),
// runs saveInboxCapture against a throwaway vault, and diffs it with lib.js buildCapture.
//
//   node tools/parity-raycast.mjs [path/to/my-octopus-brain]

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { attachmentFilename, buildCapture, candidateFilename } from "../lib.js";

const vault = path.resolve(process.argv[2] || path.join(os.homedir(), "src/my-octopus-brain"));
const raycast = path.join(vault, "raycast");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "oi-parity-"));
const stub = path.join(tmp, "raycast-api-stub.js");
fs.writeFileSync(stub, "export const getPreferenceValues = () => ({});\n");
const bundle = path.join(tmp, "vault.mjs");
execFileSync(
  path.join(raycast, "node_modules/.bin/esbuild"),
  [path.join(raycast, "src/lib/vault.ts"), "--bundle", "--platform=node", "--format=esm", `--alias:@raycast/api=${stub}`, `--outfile=${bundle}`],
  { stdio: "inherit" },
);
const { saveInboxCapture } = await import(pathToFileURL(bundle));

const src = path.join(tmp, "src");
fs.mkdirSync(src);
for (const f of ["IMG_2041.JPG", "Meeting notes.pdf", "data.csv", "screenshot"]) fs.writeFileSync(path.join(src, f), "x");

const cases = [
  { notes: "Just a quick thought" },
  { notes: "## Heading line\nsecond line", tags: "Idea, #Reading List, 3, 67" },
  { title: "Explicit", notes: "body", project: "Phone-Inbox", area: "_Glossary" },
  { url: "https://www.example.com/blog/my-great_post.html" },
  { title: "Shared page", url: "https://example.com/a?q=1", notes: "why it matters" },
  { url: "https://example.com/pic.png" },
  { url: 'https://example.com/"quoted"' },
  { files: ["IMG_2041.JPG"] },
  { files: ["IMG_2041.JPG", "Meeting notes.pdf"] },
  { files: ["data.csv", "screenshot"], notes: "two files" },
  { files: ["IMG_2041.JPG"], url: "https://example.com/pic.png" },
  {},
];

let failures = 0;
for (const [i, c] of cases.entries()) {
  const v = path.join(tmp, `vault${i}`);
  fs.mkdirSync(v);
  const r = await saveInboxCapture({
    vaultPath: v,
    title: c.title,
    notes: c.notes,
    url: c.url,
    attachmentPaths: (c.files || []).map((f) => path.join(src, f)),
    tags: c.tags ? [c.tags] : [],
    project: c.project,
    area: c.area,
    fetchUrlTitle: false,
  });
  const now = new Date();
  const attachments = (c.files || []).map((f) => ({ name: attachmentFilename(now, f), originalFilename: f }));
  const phone = buildCapture({ ...c, attachments, now });
  const want = fs.readFileSync(r.filePath, "utf8");
  const sameName = path.basename(r.filePath) === candidateFilename(now, phone.title);
  const sameAtt = JSON.stringify(r.attachmentNames) === JSON.stringify(attachments.map((a) => a.name));
  if (phone.content !== want || !sameName || !sameAtt) {
    failures++;
    console.log(`✗ case ${i}`, JSON.stringify(c), { sameName, sameAtt });
    console.log("--- raycast\n" + want + "--- phone\n" + phone.content);
  } else console.log(`✓ case ${i}`);
}
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(failures ? 1 : 0);
