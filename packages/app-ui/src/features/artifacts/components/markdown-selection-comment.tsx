import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { ArtifactTextQuoteAnchor } from "@silverhand/shared";
import { artifactAnchorDraftKey } from "@/features/artifacts/model/comment-draft-cache";
import type { ComposerDirectory } from "@/features/conversations/pane-mode";
import { useCompactLayout } from "@/navigation/layout";
import {
  FloatingCommentPopover,
  MobileSelectionCommentBar,
  type FloatingPopoverRect,
} from "./floating-comment-popover";

const CONTEXT_CHARS = 32;
const MAX_QUOTE_CHARS = 240;

interface FloatingSelection {
  rect: FloatingPopoverRect;
  anchor: ArtifactTextQuoteAnchor;
}

function nearestElement(node: Node | null): HTMLElement | null {
  if (!node) return null;
  return node.nodeType === Node.TEXT_NODE ? node.parentElement : (node as HTMLElement);
}

interface TextSegment {
  node: Text;
  start: number;
  end: number;
}

function collectTextSegments(root: HTMLElement): { fullText: string; segments: TextSegment[] } {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const segments: TextSegment[] = [];
  let fullText = "";
  let current = walker.nextNode();
  while (current) {
    const textNode = current as Text;
    const val = textNode.nodeValue ?? "";
    if (val.length > 0) {
      const start = fullText.length;
      fullText += val;
      segments.push({ node: textNode, start, end: fullText.length });
    }
    current = walker.nextNode();
  }
  return { fullText, segments };
}

function computeRangeOffset(
  root: HTMLElement,
  range: Range,
): { startOffset: number; endOffset: number; fullText: string } | null {
  const { fullText, segments } = collectTextSegments(root);
  if (segments.length === 0) return null;

  let startOffset: number | null = null;
  let endOffset: number | null = null;

  for (const seg of segments) {
    if (startOffset === null) {
      if (seg.node === range.startContainer) {
        startOffset = seg.start + range.startOffset;
      } else if (
        range.startContainer.nodeType !== Node.TEXT_NODE &&
        range.comparePoint(seg.node, 0) >= 0
      ) {
        startOffset = seg.start;
      }
    }
    if (seg.node === range.endContainer) {
      endOffset = seg.start + range.endOffset;
      break;
    } else if (
      range.endContainer.nodeType !== Node.TEXT_NODE &&
      range.comparePoint(seg.node, seg.node.length) <= 0
    ) {
      endOffset = seg.end;
    }
  }

  if (startOffset === null || endOffset === null || endOffset <= startOffset) {
    return null;
  }
  return { startOffset, endOffset, fullText };
}

function extractContextAround(
  root: HTMLElement,
  range: Range,
  rawQuote: string,
): { quote: string; prefix?: string; suffix?: string } {
  const quote = rawQuote.slice(0, MAX_QUOTE_CHARS);
  const offsets = computeRangeOffset(root, range);
  if (!offsets) {
    return { quote };
  }
  const prefixRaw = offsets.fullText
    .slice(Math.max(0, offsets.startOffset - CONTEXT_CHARS), offsets.startOffset)
    .replace(/\s+/g, " ")
    .trimStart();
  const suffixRaw = offsets.fullText
    .slice(offsets.endOffset, offsets.endOffset + CONTEXT_CHARS)
    .replace(/\s+/g, " ")
    .trimEnd();
  return {
    quote,
    prefix: prefixRaw || undefined,
    suffix: suffixRaw || undefined,
  };
}

/**
 * Opens a floating comment box directly next to any settled text selection
 * inside a Markdown artifact preview.
 */
export function MarkdownSelectionComment({
  boundaryRef,
  scrollContainerRef,
  entryPath,
  artifactId,
  conversationId,
  workspaceId,
  composerDirectory,
  activeVersion,
  onOpenChange,
}: {
  boundaryRef: RefObject<HTMLElement | null>;
  scrollContainerRef?: RefObject<HTMLElement | null>;
  entryPath: string;
  artifactId: string;
  conversationId: string;
  workspaceId?: string | null;
  composerDirectory?: ComposerDirectory;
  activeVersion: number;
  onOpenChange?: (open: boolean) => void;
}): JSX.Element | null {
  const compact = useCompactLayout();
  const [selection, setSelection] = useState<FloatingSelection | null>(null);
  const [stagedSelection, setStagedSelection] = useState<FloatingSelection | null>(null);
  const mouseDownRef = useRef(false);

  useEffect(() => {
    onOpenChange?.(Boolean(selection || stagedSelection));
  }, [onOpenChange, selection, stagedSelection]);

  useEffect(() => {
    return () => onOpenChange?.(false);
  }, [onOpenChange]);

  const hide = useCallback(() => {
    setSelection(null);
    setStagedSelection(null);
  }, []);

  const readSelection = useCallback((): FloatingSelection | null => {
    const boundary = boundaryRef.current;
    if (!boundary) return null;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
    const text = sel.toString().trim();
    if (!text) return null;
    const anchorEl = nearestElement(sel.anchorNode);
    const focusEl = nearestElement(sel.focusNode);
    if (!anchorEl || !focusEl || !boundary.contains(anchorEl) || !boundary.contains(focusEl)) {
      return null;
    }
    const range = sel.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return null;
    const extracted = extractContextAround(boundary, range, text);
    return {
      rect: {
        top: rect.top,
        bottom: rect.bottom,
        centerX: rect.left + rect.width / 2,
      },
      anchor: {
        kind: "text_quote",
        file: entryPath,
        ...extracted,
      },
    };
  }, [boundaryRef, entryPath]);

  const sync = useCallback(() => {
    const next = readSelection();
    if (!next) {
      if (compact) setStagedSelection(null);
      return;
    }
    if (compact) {
      setStagedSelection(next);
    } else {
      setSelection(next);
    }
  }, [compact, readSelection]);

  useEffect(() => {
    let selTimer: number | null = null;
    const schedule = (): void => {
      if (selTimer !== null) window.clearTimeout(selTimer);
      selTimer = window.setTimeout(() => {
        selTimer = null;
        sync();
      }, 180);
    };
    const onMouseDown = (): void => {
      mouseDownRef.current = true;
    };
    const onMouseUp = (event: MouseEvent): void => {
      mouseDownRef.current = false;
      if (selTimer !== null) {
        window.clearTimeout(selTimer);
        selTimer = null;
      }
      const boundary = boundaryRef.current;
      if (!boundary || !boundary.contains(event.target as Node)) return;
      window.setTimeout(sync, 0);
    };
    const onTouchEnd = (): void => {
      schedule();
    };
    const onKeyUp = (event: KeyboardEvent): void => {
      if (event.shiftKey) window.setTimeout(sync, 0);
    };
    const onSelectionChange = (): void => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
        if (selTimer !== null) {
          window.clearTimeout(selTimer);
          selTimer = null;
        }
        if (compact) setStagedSelection(null);
        return;
      }
      if (!mouseDownRef.current) {
        schedule();
      }
    };
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("mouseup", onMouseUp);
    document.addEventListener("touchend", onTouchEnd, { passive: true });
    document.addEventListener("keyup", onKeyUp);
    document.addEventListener("selectionchange", onSelectionChange);
    return () => {
      if (selTimer !== null) window.clearTimeout(selTimer);
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("mouseup", onMouseUp);
      document.removeEventListener("touchend", onTouchEnd);
      document.removeEventListener("keyup", onKeyUp);
      document.removeEventListener("selectionchange", onSelectionChange);
    };
  }, [boundaryRef, compact, sync]);

  if (selection) {
    return (
      <FloatingCommentPopover
        key={artifactAnchorDraftKey(artifactId, selection.anchor)}
        rect={selection.rect}
        anchor={selection.anchor}
        artifactId={artifactId}
        conversationId={conversationId}
        workspaceId={workspaceId}
        composerDirectory={composerDirectory}
        activeVersion={activeVersion}
        scrollContainerRef={scrollContainerRef}
        onClose={hide}
      />
    );
  }

  if (compact && stagedSelection) {
    return (
      <MobileSelectionCommentBar
        anchor={stagedSelection.anchor}
        onComment={() => {
          setSelection(stagedSelection);
          setStagedSelection(null);
        }}
        onDismiss={() => setStagedSelection(null)}
      />
    );
  }

  return null;
}

let activeHighlightCleanup: (() => void) | null = null;

function findBestQuoteSpan(
  fullText: string,
  anchor: ArtifactTextQuoteAnchor,
): { start: number; end: number } | null {
  const needle = anchor.quote.trim();
  if (!needle) return null;

  const candidates: number[] = [];
  let from = 0;
  while (from <= fullText.length) {
    const idx = fullText.indexOf(needle, from);
    if (idx === -1) break;
    candidates.push(idx);
    from = idx + Math.max(1, needle.length);
  }

  if (candidates.length === 1) {
    return { start: candidates[0]!, end: candidates[0]! + needle.length };
  }
  if (candidates.length > 1) {
    const wantPrefix = anchor.prefix?.trim() ?? "";
    const wantSuffix = anchor.suffix?.trim() ?? "";
    let bestIdx = candidates[0]!;
    let bestScore = -1;
    for (const idx of candidates) {
      let score = 0;
      if (wantPrefix) {
        const before = fullText
          .slice(Math.max(0, idx - CONTEXT_CHARS - 8), idx)
          .replace(/\s+/g, " ")
          .trimEnd();
        if (before.endsWith(wantPrefix)) score += 2;
        else if (before.includes(wantPrefix.slice(-12))) score += 1;
      }
      if (wantSuffix) {
        const after = fullText
          .slice(idx + needle.length, idx + needle.length + CONTEXT_CHARS + 8)
          .replace(/\s+/g, " ")
          .trimStart();
        if (after.startsWith(wantSuffix)) score += 2;
        else if (after.includes(wantSuffix.slice(0, 12))) score += 1;
      }
      if (score > bestScore) {
        bestScore = score;
        bestIdx = idx;
      }
    }
    return { start: bestIdx, end: bestIdx + needle.length };
  }

  // Fallback: whitespace-collapsed case-insensitive match so cross-line selections still resolve.
  const normChars: string[] = [];
  const normToOrig: number[] = [];
  let inSpace = false;
  for (let i = 0; i < fullText.length; i++) {
    const ch = fullText[i]!;
    if (/\s/.test(ch)) {
      if (!inSpace && normChars.length > 0) {
        normChars.push(" ");
        normToOrig.push(i);
        inSpace = true;
      }
    } else {
      normChars.push(ch.toLowerCase());
      normToOrig.push(i);
      inSpace = false;
    }
  }
  const normFull = normChars.join("");
  const normNeedle = needle.replace(/\s+/g, " ").toLowerCase();
  const hit = normFull.indexOf(normNeedle);
  if (hit === -1) return null;
  const origStart = normToOrig[hit]!;
  const origEndIdx = Math.min(normToOrig.length - 1, hit + normNeedle.length - 1);
  const origEnd = normToOrig[origEndIdx]! + 1;
  return { start: origStart, end: origEnd };
}

/**
 * Locates a `text_quote` anchor inside the rendered Markdown container, scrolls
 * it smoothly into view, and paints a temporary overlay highlight inside
 * `overlayContainer` without mutating React-managed DOM text nodes.
 */
export function highlightMarkdownTextQuote(
  container: HTMLElement,
  anchor: ArtifactTextQuoteAnchor,
  overlayContainer?: HTMLElement | null,
): boolean {
  if (activeHighlightCleanup) {
    activeHighlightCleanup();
    activeHighlightCleanup = null;
  }

  const { fullText, segments } = collectTextSegments(container);
  const span = findBestQuoteSpan(fullText, anchor);
  if (!span) return false;

  const overlapping = segments.filter((seg) => seg.end > span.start && seg.start < span.end);
  if (overlapping.length === 0) return false;

  const firstSeg = overlapping[0]!;
  const lastSeg = overlapping[overlapping.length - 1]!;
  const startOffset = Math.max(0, span.start - firstSeg.start);
  const endOffset = Math.min(lastSeg.node.length, span.end - lastSeg.start);
  if (endOffset <= 0 && firstSeg === lastSeg) return false;

  const range = document.createRange();
  range.setStart(firstSeg.node, startOffset);
  range.setEnd(lastSeg.node, endOffset);

  firstSeg.node.parentElement?.scrollIntoView({ behavior: "smooth", block: "center" });

  const host = overlayContainer ?? container;
  const hostRect = host.getBoundingClientRect();
  const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0 && r.height > 0);
  if (rects.length === 0) {
    const fallbackRect = range.getBoundingClientRect();
    if (fallbackRect.width > 0 && fallbackRect.height > 0) {
      rects.push(fallbackRect);
    }
  }

  const layer = document.createElement("div");
  layer.setAttribute("data-artifact-highlight-overlay", "");
  layer.setAttribute("aria-hidden", "true");
  layer.style.position = "absolute";
  layer.style.inset = "0";
  layer.style.pointerEvents = "none";
  layer.style.opacity = "1";
  layer.style.transition = "opacity 420ms ease";

  for (const r of rects) {
    const box = document.createElement("div");
    box.style.position = "absolute";
    box.style.left = `${r.left - hostRect.left - 2}px`;
    box.style.top = `${r.top - hostRect.top - 1}px`;
    box.style.width = `${r.width + 4}px`;
    box.style.height = `${r.height + 2}px`;
    box.style.backgroundColor = "var(--search-hit-bg-active)";
    box.style.opacity = "0.45";
    box.style.borderRadius = "3px";
    layer.appendChild(box);
  }
  host.appendChild(layer);

  const fadeTimer = window.setTimeout(() => {
    layer.style.opacity = "0";
  }, 2000);

  const removeTimer = window.setTimeout(() => {
    layer.remove();
    activeHighlightCleanup = null;
  }, 2450);

  activeHighlightCleanup = () => {
    window.clearTimeout(fadeTimer);
    window.clearTimeout(removeTimer);
    layer.remove();
  };

  return true;
}
