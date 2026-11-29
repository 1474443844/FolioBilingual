export interface HoveredWordHit {
  word: string;
  rect: DOMRect;
}

const WORD_CHAR_RE = /[A-Za-z\u00C0-\u024F'-]/;
const VALID_LETTER_RE = /[A-Za-z\u00C0-\u024F]/;

interface CaretPositionCompat {
  offsetNode: Node | null;
  offset: number;
}

type DocumentWithCaret = Document & {
  caretPositionFromPoint?: (x: number, y: number) => CaretPositionCompat | null;
  caretRangeFromPoint?: (x: number, y: number) => Range | null;
};

/**
 * Extracts the complete word directly underneath a viewport point (clientX, clientY)
 * inside a given container element, along with its exact client bounding box.
 */
export function extractWordAtPoint(
  clientX: number,
  clientY: number,
  container: HTMLElement
): HoveredWordHit | null {
  const doc = document as DocumentWithCaret;
  let textNode: Text | null = null;
  let offset = 0;

  if (typeof doc.caretPositionFromPoint === 'function') {
    const pos = doc.caretPositionFromPoint(clientX, clientY);
    if (pos && pos.offsetNode && pos.offsetNode.nodeType === Node.TEXT_NODE) {
      textNode = pos.offsetNode as Text;
      offset = pos.offset;
    }
  } else if (typeof doc.caretRangeFromPoint === 'function') {
    const range = doc.caretRangeFromPoint(clientX, clientY);
    if (range && range.startContainer.nodeType === Node.TEXT_NODE) {
      textNode = range.startContainer as Text;
      offset = range.startOffset;
    }
  }

  if (!textNode || !container.contains(textNode)) return null;

  const content = textNode.textContent || '';
  if (!content) return null;

  // Clamp offset to a valid character index; if caret landed right after a word char, step back 1
  let idx = Math.min(Math.max(0, offset), content.length - 1);
  if (!WORD_CHAR_RE.test(content[idx]) && idx > 0 && WORD_CHAR_RE.test(content[idx - 1])) {
    idx -= 1;
  }

  if (!WORD_CHAR_RE.test(content[idx])) {
    return null;
  }

  let start = idx;
  while (start > 0 && WORD_CHAR_RE.test(content[start - 1])) {
    start--;
  }

  let end = idx + 1;
  while (end < content.length && WORD_CHAR_RE.test(content[end])) {
    end++;
  }

  // Trim leading/trailing punctuation such as hyphens or apostrophes
  while (start < end && (content[start] === "'" || content[start] === '-')) {
    start++;
  }
  while (end > start && (content[end - 1] === "'" || content[end - 1] === '-')) {
    end--;
  }

  const word = content.slice(start, end).trim();
  if (word.length < 2 || word.length > 48 || !VALID_LETTER_RE.test(word)) {
    return null;
  }

  const wordRange = document.createRange();
  wordRange.setStart(textNode, start);
  wordRange.setEnd(textNode, end);
  const rect = wordRange.getBoundingClientRect();

  if (rect.width === 0 || rect.height === 0) return null;

  // Ensure the pointer is genuinely over this word's bounding box (prevents false hits in margins)
  const padX = 10;
  const padY = 6;
  if (
    clientX < rect.left - padX ||
    clientX > rect.right + padX ||
    clientY < rect.top - padY ||
    clientY > rect.bottom + padY
  ) {
    return null;
  }

  return { word, rect };
}
