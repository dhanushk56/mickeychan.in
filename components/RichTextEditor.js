"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import useBodyScrollLock from "@/lib/useBodyScrollLock";
import {
  RICH_TEXT_FONTS,
  RICH_TEXT_SIZES,
  blocksToHtml,
  normalizeRichText,
  plainTextToHtml,
  safeLinkHref,
  splitLinkText,
} from "@/lib/rich-text";

const BLOCK_TAGS = new Set([
  "DIV",
  "P",
  "LI",
  "UL",
  "OL",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "BLOCKQUOTE",
  "PRE",
  "TABLE",
  "TR",
  "SECTION",
  "ARTICLE",
]);

const SIZE_PREFIX = "rt-size-";
const FONT_PREFIX = "rt-font-";

const FORMAT_COMMANDS = {
  b: "bold",
  i: "italic",
  u: "underline",
  s: "strikeThrough",
};

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function formatOf(element) {
  const format = {};
  try {
    const style = window.getComputedStyle(element);
    const weight = parseInt(style.fontWeight, 10);
    if (Number.isFinite(weight) && weight >= 600) format.b = true;
    if (style.fontStyle === "italic" || style.fontStyle === "oblique") format.i = true;
    const decoration = `${style.textDecorationLine || ""} ${style.textDecoration || ""}`;
    if (decoration.includes("underline")) format.u = true;
    if (decoration.includes("line-through")) format.s = true;
  } catch {
  }
  for (const name of Array.from(element.classList || [])) {
    if (name.startsWith(SIZE_PREFIX)) format.size = name.slice(SIZE_PREFIX.length);
    if (name.startsWith(FONT_PREFIX)) format.font = name.slice(FONT_PREFIX.length);
  }
  return format;
}

function readArea(root) {
  const blocks = [];
  const marks = {};
  let current = [];
  let blockStart = 0;
  let blockLength = 0;

  const pushRun = (run) => {
    if (!run.text) return;
    const last = current[current.length - 1];
    const same =
      last &&
      Boolean(last.b) === Boolean(run.b) &&
      Boolean(last.i) === Boolean(run.i) &&
      Boolean(last.u) === Boolean(run.u) &&
      Boolean(last.s) === Boolean(run.s) &&
      (last.size || "md") === (run.size || "md") &&
      (last.font || "body") === (run.font || "body") &&
      (last.link || "") === (run.link || "");
    if (same) {
      last.text += run.text;
    } else {
      current.push(run);
    }
    blockLength += run.text.length;
  };

  const flush = () => {
    blocks.push({ runs: current });
    current = [];
    blockStart += blockLength + 1;
    blockLength = 0;
  };

  const walk = (node, format) => {
    if (node.nodeType === 3) {
      const text = node.nodeValue.replace(/\u00a0/g, " ");
      if (text) pushRun({ ...format, text });
      return;
    }
    if (node.nodeType !== 1) return;
    if (node.dataset?.rtMark) marks[node.dataset.rtMark] = blockStart + blockLength;
    if (node.tagName === "BR") {
      flush();
      return;
    }
    if (node.tagName === "SCRIPT" || node.tagName === "STYLE") return;

    const isBlock = BLOCK_TAGS.has(node.tagName);
    if (isBlock && current.length > 0) flush();
    const anchorHref = node.tagName === "A" ? safeLinkHref(node.getAttribute("href")) : "";
    const next = anchorHref
      ? { ...format, ...formatOf(node), link: anchorHref }
      : { ...format, ...formatOf(node) };
    for (const child of Array.from(node.childNodes)) walk(child, next);
    if (isBlock && current.length > 0) flush();
  };

  walk(root, {});
  if (current.length > 0) flush();
  return { blocks, marks };
}

function htmlToBlocks(root) {
  return readArea(root).blocks;
}

// Writing the new HTML through the editing command keeps one undo step for the
// formatting change. Assigning innerHTML drops the browser's undo history.
function replaceHtml(area, html) {
  area.focus();
  const range = document.createRange();
  range.selectNodeContents(area);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  if (!document.execCommand("insertHTML", false, html)) area.innerHTML = html;
}

function changeRuns(blocks, start, end, change) {
  let base = 0;
  return blocks.map((block) => {
    const runs = [];
    let cursor = base;
    for (const run of block.runs) {
      const from = Math.max(cursor, start);
      const to = Math.min(cursor + run.text.length, end);
      if (from < to) {
        if (from > cursor) runs.push({ ...run, text: run.text.slice(0, from - cursor) });
        runs.push(change({ ...run, text: run.text.slice(from - cursor, to - cursor) }));
        if (to < cursor + run.text.length) runs.push({ ...run, text: run.text.slice(to - cursor) });
      } else {
        runs.push(run);
      }
      cursor += run.text.length;
    }
    base = cursor + 1;
    return { runs };
  });
}

function selectionMatches(blocks, start, end, matches) {
  let base = 0;
  let sawText = false;
  let all = true;
  for (const block of blocks) {
    let cursor = base;
    for (const run of block.runs) {
      const from = Math.max(cursor, start);
      const to = Math.min(cursor + run.text.length, end);
      if (from < to) {
        const text = run.text.slice(from - cursor, to - cursor);
        if (text.trim()) {
          sawText = true;
          if (!matches(run)) all = false;
        }
      }
      cursor += run.text.length;
    }
    base = cursor + 1;
  }
  return sawText && all;
}

function locatePoint(block, offset) {
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  let remaining = Math.max(0, offset);
  let last = null;
  let node = walker.nextNode();
  while (node) {
    if (remaining <= node.nodeValue.length) return { node, offset: remaining };
    remaining -= node.nodeValue.length;
    last = node;
    node = walker.nextNode();
  }
  if (last) return { node: last, offset: last.nodeValue.length };
  return { node: block, offset: 0 };
}

function setSelectionByOffset(area, start, end) {
  const selection = window.getSelection();
  if (!selection) return;
  const blockNodes = Array.from(area.childNodes).filter(
    (node) => node.nodeType === 1 && BLOCK_TAGS.has(node.tagName)
  );
  const blocks = blockNodes.length ? blockNodes : [area];
  const total = blocks.reduce((sum, block) => sum + block.textContent.length + 1, 0) - 1;
  const from = Math.max(0, Math.min(start, total));
  const to = Math.max(from, Math.min(end, total));
  const range = document.createRange();
  let base = 0;
  let started = false;
  let ended = false;
  for (const block of blocks) {
    const length = block.textContent.length;
    if (!started && from <= base + length) {
      const point = locatePoint(block, from - base);
      range.setStart(point.node, point.offset);
      started = true;
    }
    if (!ended && to <= base + length) {
      const point = locatePoint(block, to - base);
      range.setEnd(point.node, point.offset);
      ended = true;
    }
    base += length + 1;
    if (started && ended) break;
  }
  if (!started || !ended) return;
  selection.removeAllRanges();
  selection.addRange(range);
  area.focus();
}

export default function RichTextEditor({
  label = "Text",
  value,
  onChange,
  placeholder = "",
  minHeight = "3.25rem",
}) {
  const areaRef = useRef(null);
  const lastEmitted = useRef("");
  const savedRange = useRef(null);
  const linkInputRef = useRef(null);
  const [linkOpen, setLinkOpen] = useState(false);
  useBodyScrollLock(linkOpen);
  const [linkValue, setLinkValue] = useState("");
  const [linkSelection, setLinkSelection] = useState("");
  const valueKey = JSON.stringify(normalizeRichText(value));

  useEffect(() => {
    const area = areaRef.current;
    if (!area) return;
    if (lastEmitted.current === valueKey) return;
    area.innerHTML = blocksToHtml(value);
    lastEmitted.current = valueKey;
  }, [value, valueKey]);

  useEffect(() => {
    try {
      document.execCommand("styleWithCSS", false, false);
      document.execCommand("defaultParagraphSeparator", false, "div");
    } catch {
    }
  }, []);

  useEffect(() => {
    if (!linkOpen) return;
    const onKey = (event) => {
      if (event.key === "Escape") closeLinkDialog();
    };
    document.addEventListener("keydown", onKey);
    linkInputRef.current?.focus();
    linkInputRef.current?.select();
    return () => document.removeEventListener("keydown", onKey);
  }, [linkOpen]);

  function emit() {
    const area = areaRef.current;
    if (!area) return;
    const blocks = htmlToBlocks(area);
    lastEmitted.current = JSON.stringify(normalizeRichText(blocks));
    onChange?.(blocks);
  }

  function updateSelection(change) {
    const area = areaRef.current;
    if (!area) return false;
    area.focus();
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return false;
    const range = selection.getRangeAt(0);
    if (range.collapsed || !area.contains(range.commonAncestorContainer)) return false;

    const startRange = range.cloneRange();
    startRange.collapse(true);
    const endRange = range.cloneRange();
    endRange.collapse(false);
    const startMark = document.createElement("span");
    startMark.dataset.rtMark = "start";
    const endMark = document.createElement("span");
    endMark.dataset.rtMark = "end";
    endRange.insertNode(endMark);
    startRange.insertNode(startMark);

    const { blocks, marks } = readArea(area);
    if (!Number.isFinite(marks.start) || !Number.isFinite(marks.end)) {
      area.querySelectorAll("[data-rt-mark]").forEach((node) => node.remove());
      return false;
    }

    const start = Math.min(marks.start, marks.end);
    const end = Math.max(marks.start, marks.end);
    area.querySelectorAll("[data-rt-mark]").forEach((node) => node.remove());
    area.normalize();
    replaceHtml(area, blocksToHtml(change(blocks, start, end)));
    setSelectionByOffset(area, start, end);
    emit();
    return true;
  }

  function toggleFlag(key) {
    const area = areaRef.current;
    if (!area) return;
    area.focus();
    const selection = window.getSelection();
    const range = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
    if (!range || !area.contains(range.commonAncestorContainer)) return;

    if (range.collapsed) {
      const element =
        range.startContainer.nodeType === 1
          ? range.startContainer
          : range.startContainer.parentElement;
      const format = element ? formatOf(element) : {};
      if (!format[key]) document.execCommand(FORMAT_COMMANDS[key], false, null);
      return;
    }

    updateSelection((blocks, start, end) => {
      const remove = selectionMatches(blocks, start, end, (run) => Boolean(run[key]));
      return changeRuns(blocks, start, end, (run) => {
        const next = { ...run };
        if (remove) delete next[key];
        else next[key] = true;
        return next;
      });
    });
  }

  function applyStyle(key, fallback, value) {
    updateSelection((blocks, start, end) => {
      const remove = selectionMatches(
        blocks,
        start,
        end,
        (run) => (run[key] || fallback) === value
      );
      return changeRuns(blocks, start, end, (run) => {
        const next = { ...run };
        if (remove || value === fallback) delete next[key];
        else next[key] = value;
        return next;
      });
    });
  }

  function handleKeyDown(event) {
    if (event.defaultPrevented || event.isComposing) return;
    if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
    const key = event.key.toLowerCase();
    if (event.shiftKey) {
      if (key === "x") {
        event.preventDefault();
        toggleFlag("s");
      }
      return;
    }
    if (key === "b" || key === "i" || key === "u") {
      event.preventDefault();
      toggleFlag(key);
      return;
    }
    if (key === "k") {
      event.preventDefault();
      linkShortcut();
    }
  }

  function caretOffset(area) {
    const selection = window.getSelection();
    if (!selection || selection.rangeCount === 0) return null;
    const range = selection.getRangeAt(0);
    if (!area.contains(range.startContainer)) return null;
    let offset = 0;
    const walker = document.createTreeWalker(area, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node) {
      if (node === range.startContainer) return offset + range.startOffset;
      offset += node.nodeValue.length;
      node = walker.nextNode();
    }
    return range.startContainer === area ? offset : null;
  }

  function placeCaret(area, offset) {
    const selection = window.getSelection();
    if (!selection) return;
    const walker = document.createTreeWalker(area, NodeFilter.SHOW_TEXT);
    let remaining = offset;
    let node = walker.nextNode();
    while (node) {
      if (remaining <= node.nodeValue.length) {
        const range = document.createRange();
        range.setStart(node, remaining);
        range.collapse(true);
        selection.removeAllRanges();
        selection.addRange(range);
        return;
      }
      remaining -= node.nodeValue.length;
      node = walker.nextNode();
    }
  }

  function linkifyArea() {
    const area = areaRef.current;
    if (!area) return false;
    const targets = [];
    const walker = document.createTreeWalker(area, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node) {
      if (!node.parentElement?.closest("a")) {
        const pieces = splitLinkText(node.nodeValue);
        if (pieces.some((piece) => piece.href)) targets.push({ node, pieces });
      }
      node = walker.nextNode();
    }
    if (!targets.length) return false;

    const offset = caretOffset(area);
    for (const target of targets) {
      const fragment = document.createDocumentFragment();
      for (const piece of target.pieces) {
        if (!piece.text) continue;
        if (piece.href) {
          const anchor = document.createElement("a");
          anchor.setAttribute("href", piece.href);
          if (/^https?:/i.test(piece.href)) {
            anchor.setAttribute("target", "_blank");
            anchor.setAttribute("rel", "noopener noreferrer");
          }
          anchor.textContent = piece.text;
          fragment.appendChild(anchor);
        } else {
          fragment.appendChild(document.createTextNode(piece.text));
        }
      }
      target.node.parentNode?.replaceChild(fragment, target.node);
    }
    if (offset !== null) placeCaret(area, offset);
    return true;
  }

  function openLinkDialog() {
    const area = areaRef.current;
    if (!area) return;
    area.focus();
    const selection = window.getSelection();
    const range = selection && selection.rangeCount > 0 ? selection.getRangeAt(0).cloneRange() : null;
    const inside = Boolean(range && area.contains(range.commonAncestorContainer));
    const selectedText = inside && !range.collapsed ? range.toString().trim() : "";
    savedRange.current = inside ? range : null;
    setLinkSelection(selectedText);
    setLinkValue(/^(https?:\/\/|www\.|mailto:)/i.test(selectedText) ? selectedText : "");
    setLinkOpen(true);
  }

  function closeLinkDialog() {
    savedRange.current = null;
    setLinkOpen(false);
    setLinkValue("");
    setLinkSelection("");
  }

  function insertLink(href, target) {
    const area = areaRef.current;
    if (!area || !href) return;
    area.focus();
    const selection = window.getSelection();
    const range = target && area.contains(target.commonAncestorContainer) ? target : null;
    const point = range
      ? range.commonAncestorContainer.nodeType === 1
        ? range.commonAncestorContainer
        : range.commonAncestorContainer.parentElement
      : null;
    const existing = point?.closest("a");

    let anchor;
    if (existing && area.contains(existing)) {
      anchor = existing;
      anchor.setAttribute("href", href);
    } else {
      anchor = document.createElement("a");
      anchor.setAttribute("href", href);
      if (range && !range.collapsed) {
        anchor.appendChild(range.extractContents());
        range.insertNode(anchor);
      } else {
        anchor.textContent = href;
        if (range) {
          range.collapse(false);
          range.insertNode(anchor);
        } else {
          area.appendChild(anchor);
        }
      }
    }

    if (/^https?:/i.test(href)) {
      anchor.setAttribute("target", "_blank");
      anchor.setAttribute("rel", "noopener noreferrer");
    } else {
      anchor.removeAttribute("target");
      anchor.removeAttribute("rel");
    }

    const after = document.createRange();
    after.setStartAfter(anchor);
    after.collapse(true);
    selection?.removeAllRanges();
    selection?.addRange(after);
    emit();
  }

  function applyLink(event) {
    event?.preventDefault();
    event?.stopPropagation();
    const href = safeLinkHref(linkValue);
    const area = areaRef.current;
    if (!area || !href) return;
    const saved = savedRange.current;
    const range = saved && area.contains(saved.commonAncestorContainer) ? saved : null;
    insertLink(href, range);
    closeLinkDialog();
  }

  function linkShortcut() {
    const area = areaRef.current;
    if (!area) return;
    area.focus();
    const selection = window.getSelection();
    const range = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
    if (!range || range.collapsed || !area.contains(range.commonAncestorContainer)) {
      openLinkDialog();
      return;
    }
    const text = range.toString().trim();
    let href = /^(https?:\/\/|mailto:)/i.test(text) ? safeLinkHref(text) : "";
    if (!href && EMAIL_PATTERN.test(text)) href = safeLinkHref(`mailto:${text}`);
    if (!href) {
      openLinkDialog();
      return;
    }
    insertLink(href, range.cloneRange());
  }

  function removeLink() {
    const area = areaRef.current;
    if (!area) return;
    const saved = savedRange.current;
    const start = saved?.commonAncestorContainer;
    const anchor = start ? (start.nodeType === 1 ? start : start.parentElement)?.closest("a") : null;
    if (anchor && area.contains(anchor)) {
      const parent = anchor.parentNode;
      while (anchor.firstChild) parent.insertBefore(anchor.firstChild, anchor);
      parent.removeChild(anchor);
    }
    emit();
    closeLinkDialog();
    area.focus();
  }

  function handleDialogKey(event) {
    if (event.key !== "Enter") return;
    if (event.target && event.target.tagName === "INPUT") {
      event.preventDefault();
      event.stopPropagation();
      applyLink(event);
    }
  }

  function handleKeyUp(event) {
    if (event.key !== " " && event.key !== "Enter") return;
    if (linkifyArea()) emit();
  }

  function handleBlur() {
    linkifyArea();
    emit();
  }

  function handlePaste(event) {
    const text = event.clipboardData?.getData("text/plain");
    if (text == null) return;
    event.preventDefault();
    document.execCommand("insertHTML", false, plainTextToHtml(text));
    emit();
  }

  return (
    <div className="rte">
      <div className="rte-toolbar" role="toolbar" aria-label="Formatting">
        <button
          type="button"
          className="rte-btn"
          title="Bold (Ctrl/Cmd+B)"
          aria-label="Bold"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => toggleFlag("b")}
        >
          <span style={{ fontWeight: 700 }}>B</span>
        </button>
        <button
          type="button"
          className="rte-btn"
          title="Italic (Ctrl/Cmd+I)"
          aria-label="Italic"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => toggleFlag("i")}
        >
          <span style={{ fontStyle: "italic" }}>I</span>
        </button>
        <button
          type="button"
          className="rte-btn"
          title="Underline (Ctrl/Cmd+U)"
          aria-label="Underline"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => toggleFlag("u")}
        >
          <span style={{ textDecoration: "underline" }}>U</span>
        </button>
        <button
          type="button"
          className="rte-btn"
          title="Strikethrough (Ctrl/Cmd+Shift+X)"
          aria-label="Strikethrough"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => toggleFlag("s")}
        >
          <span style={{ textDecoration: "line-through" }}>S</span>
        </button>

        <button
          type="button"
          className="rte-btn"
          title="Add a link (Ctrl/Cmd+K)"
          aria-label="Add a link"
          onMouseDown={(event) => event.preventDefault()}
          onClick={openLinkDialog}
        >
          <span style={{ textDecoration: "underline", textUnderlineOffset: "2px" }}>link</span>
        </button>

        <span className="rte-divider" aria-hidden="true" />

        <select
          className="rte-select"
          aria-label="Text size"
          value=""
          onChange={(event) => {
            if (event.target.value) applyStyle("size", "md", event.target.value);
          }}
        >
          <option value="">Size</option>
          {RICH_TEXT_SIZES.map((size) => (
            <option key={size.id} value={size.id}>
              {size.label}
            </option>
          ))}
        </select>

        <select
          className="rte-select"
          aria-label="Font"
          value=""
          onChange={(event) => {
            if (event.target.value) applyStyle("font", "body", event.target.value);
          }}
        >
          <option value="">Font</option>
          {RICH_TEXT_FONTS.map((font) => (
            <option key={font.id} value={font.id}>
              {font.label}
            </option>
          ))}
        </select>
      </div>

      <div
        ref={areaRef}
        className="rte-area"
        contentEditable
        suppressContentEditableWarning
        role="textbox"
        aria-multiline="true"
        aria-label={label}
        data-placeholder={placeholder}
        style={{ minHeight }}
        onInput={emit}
        onKeyDown={handleKeyDown}
        onKeyUp={handleKeyUp}
        onBlur={handleBlur}
        onPaste={handlePaste}
      />

      {linkOpen &&
        typeof document !== "undefined" &&
        createPortal(
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="rte-link-title"
        >
          <button
            type="button"
            aria-label="Close"
            className="absolute inset-0 w-full h-full"
            style={{ background: "rgba(9, 6, 18, 0.55)", backdropFilter: "blur(12px)", cursor: "default" }}
            onClick={closeLinkDialog}
          />
          <div
            className="glass-card p-6 relative w-full animate-rise"
            style={{ maxWidth: "26rem" }}
            onKeyDown={handleDialogKey}
          >
            <span className="badge badge-neutral">Link</span>
            <h2 id="rte-link-title" className="font-display text-xl font-bold mt-3">
              Add a hyperlink
            </h2>
            <p className="muted text-sm mt-2 leading-relaxed">
              {linkSelection
                ? `"${linkSelection.slice(0, 80)}" will link to this address.`
                : "This address will be shown as the link text."}
            </p>
            <label className="grid gap-1 mt-4">
              <span className="faint text-xs">Address</span>
              <input
                ref={linkInputRef}
                className="input"
                value={linkValue}
                onChange={(event) => setLinkValue(event.target.value)}
                placeholder="https://mickeychan.in or mailto:hello@mickeychan.in"
                spellCheck={false}
                autoComplete="off"
              />
            </label>
            <div className="flex flex-wrap gap-2 mt-5">
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={!safeLinkHref(linkValue)}
                onClick={applyLink}
              >
                Add link
              </button>
              {linkSelection && savedRange.current && (
                <button type="button" className="btn btn-secondary btn-sm" onClick={removeLink}>
                  Remove link
                </button>
              )}
              <button type="button" className="btn btn-secondary btn-sm" onClick={closeLinkDialog}>
                Cancel
              </button>
            </div>
          </div>
        </div>,
          document.body
        )}
    </div>
  );
}
