// Octopus Inbox Markdown editor: CodeMirror 6 with an Obsidian-style live preview.
// Lines you're not editing look like the rendered note; the line(s) with the cursor show raw Markdown.
// Built to ../vendor/editor.js with `npm run build` (see package.json).

import { EditorSelection, EditorState, RangeSet } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, keymap, placeholder as placeholderExt } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { HighlightStyle, syntaxHighlighting, syntaxTree } from "@codemirror/language";
import { markdown, markdownKeymap, markdownLanguage } from "@codemirror/lang-markdown";
import { closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import { tags as t } from "@lezer/highlight";

// ---------- syntax colours (used where raw Markdown is visible) ----------
const highlight = HighlightStyle.define([
  { tag: t.heading1, class: "cm-h1" },
  { tag: t.heading2, class: "cm-h2" },
  { tag: [t.heading3, t.heading4, t.heading5, t.heading6], class: "cm-h3" },
  { tag: t.strong, class: "cm-strong" },
  { tag: t.emphasis, class: "cm-em" },
  { tag: t.strikethrough, class: "cm-strike" },
  { tag: t.link, class: "cm-link" },
  { tag: t.url, class: "cm-mark" },
  { tag: t.monospace, class: "cm-code" },
  { tag: t.quote, class: "cm-quote-text" },
  { tag: [t.processingInstruction, t.contentSeparator, t.labelName], class: "cm-mark" },
]);

// ---------- widgets ----------
class CheckboxWidget extends WidgetType {
  constructor(checked, pos) {
    super();
    this.checked = checked;
    this.pos = pos;
  }
  eq(o) {
    return o.checked === this.checked && o.pos === this.pos;
  }
  toDOM(view) {
    const el = document.createElement("span");
    el.className = `cm-task-box${this.checked ? " checked" : ""}`;
    el.setAttribute("role", "checkbox");
    el.setAttribute("aria-checked", String(this.checked));
    el.addEventListener("mousedown", (e) => {
      e.preventDefault();
      // TaskMarker is "[ ]" / "[x]": toggle the middle character.
      const at = this.pos + 1;
      view.dispatch({ changes: { from: at, to: at + 1, insert: this.checked ? " " : "x" } });
    });
    return el;
  }
  ignoreEvent() {
    return false;
  }
}

const hide = Decoration.replace({});
const line = (cls) => Decoration.line({ class: cls });
const mark = (cls) => Decoration.mark({ class: cls });

function activeLines(view) {
  const set = new Set();
  if (!view.hasFocus) return set;
  for (const r of view.state.selection.ranges) {
    const a = view.state.doc.lineAt(r.from).number;
    const b = view.state.doc.lineAt(r.to).number;
    for (let n = a; n <= b; n++) set.add(n);
  }
  return set;
}

const WIKI = /(!?)\[\[([^\]|\n]+)(?:\|([^\]\n]+))?\]\]/g;

function buildDecorations(view) {
  const { state } = view;
  const doc = state.doc;
  const active = activeLines(view);
  const isActive = (pos) => active.has(doc.lineAt(pos).number);
  const decos = [];
  const add = (from, to, d) => {
    if (from < to) decos.push(d.range(from, to));
  };
  const addLine = (pos, cls) => decos.push(line(cls).range(doc.lineAt(pos).from));
  const codeRanges = [];

  for (const { from, to } of view.visibleRanges) {
    syntaxTree(state).iterate({
      from,
      to,
      enter(node) {
        const n = node.name;
        const off = !isActive(node.from);

        const heading = /^ATXHeading(\d)$/.exec(n);
        if (heading) {
          addLine(node.from, `cm-hline cm-hline${heading[1]}`);
          return;
        }
        if (n === "HeaderMark" && off) {
          const after = doc.sliceString(node.to, node.to + 1) === " " ? 1 : 0;
          add(node.from, node.to + after, hide);
          return;
        }
        if ((n === "EmphasisMark" || n === "StrikethroughMark") && off) {
          add(node.from, node.to, hide);
          return;
        }
        if (n === "InlineCode") {
          codeRanges.push([node.from, node.to]);
          if (off) {
            const c = node.node;
            for (let m = c.firstChild; m; m = m.nextSibling) if (m.name === "CodeMark") add(m.from, m.to, hide);
          }
          return;
        }
        if (n === "Link" && off) {
          const c = node.node;
          let seenClose = false;
          for (let m = c.firstChild; m; m = m.nextSibling) {
            if (m.name === "LinkMark") {
              const s = doc.sliceString(m.from, m.to);
              add(m.from, m.to, hide);
              if (s === "]") seenClose = true;
            } else if (seenClose && (m.name === "URL" || m.name === "LinkTitle")) add(m.from, m.to, hide);
          }
          return;
        }
        if (n === "Blockquote") {
          for (let p = node.from; p <= node.to; ) {
            const l = doc.lineAt(p);
            addLine(l.from, isActive(l.from) ? "cm-qline" : "cm-qline cm-qpad");
            p = l.to + 1;
          }
          return;
        }
        if (n === "QuoteMark" && off) {
          const after = doc.sliceString(node.to, node.to + 1) === " " ? 1 : 0;
          add(node.from, node.to + after, hide);
          return;
        }
        if (n === "ListItem") {
          // Hanging indent so wrapped lines line up under the text, like the rendered list.
          const lm = node.node.getChild("ListMark");
          if (lm) {
            const l = doc.lineAt(lm.from);
            const indent = lm.from - l.from;
            const task = node.node.getChild("Task");
            const marker = lm.to - lm.from + 1; // "- " or "1. "
            const w = indent + (task ? (off ? 2 : marker + 4) : marker);
            decos.push(Decoration.line({ attributes: { style: `padding-left:${w}ch;text-indent:-${w}ch` } }).range(l.from));
          }
        }
        if (n === "Task" && off) {
          // "- [ ] text": hide "- " and draw the box in place of "[ ]".
          const marker = node.node.getChild("TaskMarker");
          const item = node.node.parent;
          const listMark = item && item.getChild("ListMark");
          if (marker) {
            const checked = /x/i.test(doc.sliceString(marker.from, marker.to));
            if (listMark) add(listMark.from, marker.from, hide);
            decos.push(Decoration.replace({ widget: new CheckboxWidget(checked, marker.from) }).range(marker.from, marker.to));
            if (checked) addLine(node.from, "cm-done");
          }
          return;
        }
        if (n === "FencedCode") {
          codeRanges.push([node.from, node.to]);
          for (let p = node.from; p <= node.to; ) {
            const l = doc.lineAt(p);
            addLine(l.from, "cm-codeline");
            p = l.to + 1;
          }
          if (off) {
            const c = node.node;
            for (let m = c.firstChild; m; m = m.nextSibling) if (m.name === "CodeMark" || m.name === "CodeInfo") add(m.from, m.to, hide);
          }
          return false;
        }
        if (n === "HorizontalRule" && off) {
          addLine(node.from, "cm-hr");
          add(node.from, node.to, hide);
          return;
        }
      },
    });

    // [[wikilinks]] aren't standard Markdown: style them like the note view.
    const text = doc.sliceString(from, to);
    for (const m of text.matchAll(WIKI)) {
      const s = from + m.index;
      const e = s + m[0].length;
      if (m[1] || codeRanges.some(([a, b]) => s >= a && e <= b)) continue; // embeds / code stay raw
      if (isActive(s)) {
        decos.push(mark("cm-wikilink").range(s, e));
        continue;
      }
      const shownFrom = m[3] ? s + 2 + m[2].length + 1 : s + 2;
      add(s, shownFrom, hide);
      decos.push(mark("cm-wikilink").range(shownFrom, e - 2));
      add(e - 2, e, hide);
    }
  }
  return RangeSet.of(decos, true);
}

const livePreview = ViewPlugin.fromClass(
  class {
    constructor(view) {
      this.decorations = buildDecorations(view);
    }
    update(u) {
      if (u.docChanged || u.selectionSet || u.viewportChanged || u.focusChanged || syntaxTree(u.startState) !== syntaxTree(u.state)) {
        this.decorations = buildDecorations(u.view);
      }
    }
  },
  { decorations: (v) => v.decorations },
);

// ---------- toolbar commands (keep the keyboard up: callers prevent default on pointerdown) ----------
function lineRanges(state) {
  const lines = new Set();
  for (const r of state.selection.ranges) {
    for (let p = r.from; p <= r.to; ) {
      const l = state.doc.lineAt(p);
      lines.add(l.from);
      p = l.to + 1;
    }
  }
  return [...lines].sort((a, b) => a - b).map((from) => state.doc.lineAt(from));
}

/** Wrap each selection in `mark` (or unwrap if already wrapped). Pure: returns a transaction spec. */
export function wrapSpec(state, mark) {
  return state.changeByRange((r) => {
    const len = mark.length;
    const before = state.sliceDoc(r.from - len, r.from);
    const after = state.sliceDoc(r.to, r.to + len);
    if (before === mark && after === mark) {
      return {
        changes: [{ from: r.from - len, to: r.from }, { from: r.to, to: r.to + len }],
        range: EditorSelection.range(r.from - len, r.to - len),
      };
    }
    return {
      changes: [{ from: r.from, insert: mark }, { from: r.to, insert: mark }],
      range: EditorSelection.range(r.from + len, r.to + len),
    };
  });
}

const LINE_PREFIX = /^(\s*)(#{1,6} |> |- \[[ xX]\] |[-*+] |\d+[.)] )?/;

/** Toggle a line prefix ("- ", "> ", "- [ ] ") on every selected line, replacing any other block prefix. */
export function prefixSpec(state, prefix) {
  const lines = lineRanges(state);
  const all = lines.every((l) => (LINE_PREFIX.exec(l.text)[2] || "") === prefix);
  const changes = lines.map((l) => {
    const m = LINE_PREFIX.exec(l.text);
    const from = l.from + m[1].length;
    const to = from + (m[2] || "").length;
    return { from, to, insert: all ? "" : prefix };
  });
  return { changes };
}

/** Cycle the heading level of selected lines: none → # → ## → ### → none. */
export function headingSpec(state) {
  const lines = lineRanges(state);
  const cur = /^(#{1,6}) /.exec(lines[0].text);
  const level = cur ? cur[1].length : 0;
  const next = level >= 3 ? "" : "#".repeat(level + 1) + " ";
  return {
    changes: lines.map((l) => {
      const m = LINE_PREFIX.exec(l.text);
      const from = l.from + m[1].length;
      return { from, to: from + (m[2] || "").length, insert: next };
    }),
  };
}

/** Insert [[ ]] around the selection, cursor inside. */
export function wikilinkSpec(state) {
  return state.changeByRange((r) => ({
    changes: [{ from: r.from, insert: "[[" }, { from: r.to, insert: "]]" }],
    range: r.empty ? EditorSelection.cursor(r.from + 2) : EditorSelection.range(r.from + 2, r.to + 2),
  }));
}

export const commands = {
  heading: (view) => view.dispatch(headingSpec(view.state)),
  bold: (view) => view.dispatch(wrapSpec(view.state, "**")),
  italic: (view) => view.dispatch(wrapSpec(view.state, "_")),
  code: (view) => view.dispatch(wrapSpec(view.state, "`")),
  list: (view) => view.dispatch(prefixSpec(view.state, "- ")),
  task: (view) => view.dispatch(prefixSpec(view.state, "- [ ] ")),
  quote: (view) => view.dispatch(prefixSpec(view.state, "> ")),
  wikilink: (view) => view.dispatch(wikilinkSpec(view.state)),
};

// ---------- editor ----------
export function createMarkdownEditor(parent, { doc = "", placeholder = "", onChange } = {}) {
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc,
      extensions: [
        history(),
        closeBrackets(),
        markdown({ base: markdownLanguage, addKeymap: false }),
        syntaxHighlighting(highlight),
        livePreview,
        EditorView.lineWrapping,
        placeholderExt(placeholder),
        EditorView.contentAttributes.of({ autocapitalize: "sentences", autocorrect: "on", spellcheck: "true", "aria-label": "Notes" }),
        keymap.of([...markdownKeymap, ...closeBracketsKeymap, ...historyKeymap, ...defaultKeymap]),
        EditorView.updateListener.of((u) => {
          if (u.docChanged && onChange) onChange(u.state.doc.toString());
        }),
      ],
    }),
  });
  return view;
}

export { EditorSelection, EditorState };
