import * as pdfjsLib from 'pdfjs-dist';

export interface GlyphBox {
  index: number;
  char: string;
  isSpace: boolean;
  left: number;
  top: number;
  right: number;
  bottom: number;
  fontSize: number;
  lineIndex: number;
}

export interface WordSpan {
  word: string;
  startIdx: number;
  endIdx: number;
  left: number;
  top: number;
  right: number;
  bottom: number;
  lineIndex: number;
}

export interface PageGlyphMap {
  glyphs: GlyphBox[];
  words: WordSpan[];
  pageWidth: number;
  pageHeight: number;
}

export interface HighlightRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface GlyphSelectionResult {
  text: string;
  rects: HighlightRect[];
  bounds: HighlightRect;
  startIdx: number;
  endIdx: number;
}

interface PdfFontObj {
  ascent?: number;
  descent?: number;
  vertical?: boolean;
  isType3Font?: boolean;
  fontMatrix?: number[];
}

interface PdfGlyphItem {
  unicode?: string;
  fontChar?: string;
  width?: number;
  isSpace?: boolean;
  vmetric?: number[];
}

interface GraphicsState {
  ctm: number[];
  charSpacing: number;
  wordSpacing: number;
  textHScale: number;
  leading: number;
  textRise: number;
  font: PdfFontObj | null;
  fontMatrix: number[];
  fontSize: number;
  fontDirection: number;
  textMatrix: number[] | null;
  x: number;
  y: number;
  lineX: number;
  lineY: number;
}

const FONT_IDENTITY_MATRIX = [0.001, 0, 0, 0.001, 0, 0];
const WORD_CHAR_RE = /[A-Za-z\u00C0-\u024F'-]/;
const VALID_LETTER_RE = /[A-Za-z\u00C0-\u024F]/;
const CJK_RE = /[\u3000-\u9FFF\uF900-\uFAFF\uAC00-\uD7AF]/;

const LIGATURE_MAP: Record<string, string> = {
  '\uFB00': 'ff',
  '\uFB01': 'fi',
  '\uFB02': 'fl',
  '\uFB03': 'ffi',
  '\uFB04': 'ffl',
  '\uFB05': 'ft',
  '\uFB06': 'st',
};

function normalizeGlyphUnicode(raw: string): string {
  if (!raw) return '';
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    out += LIGATURE_MAP[ch] ?? ch;
  }
  return out;
}

function cloneState(s: GraphicsState): GraphicsState {
  return {
    ctm: s.ctm.slice(),
    charSpacing: s.charSpacing,
    wordSpacing: s.wordSpacing,
    textHScale: s.textHScale,
    leading: s.leading,
    textRise: s.textRise,
    font: s.font,
    fontMatrix: s.fontMatrix.slice(),
    fontSize: s.fontSize,
    fontDirection: s.fontDirection,
    textMatrix: s.textMatrix ? s.textMatrix.slice() : null,
    x: s.x,
    y: s.y,
    lineX: s.lineX,
    lineY: s.lineY,
  };
}

function multiplyMatrix(m1: number[], m2: number[]): number[] {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function applyPoint(m: number[], x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

function getFontObj(page: pdfjsLib.PDFPageProxy, fontRefName: string): PdfFontObj | null {
  try {
    if (page.commonObjs && page.commonObjs.has(fontRefName)) {
      return page.commonObjs.get(fontRefName) as PdfFontObj;
    }
  } catch {
    // ignore
  }
  try {
    if (page.objs && page.objs.has(fontRefName)) {
      return page.objs.get(fontRefName) as PdfFontObj;
    }
  } catch {
    // ignore
  }
  return null;
}

function resolveFontAscentDescent(font: PdfFontObj | null): { ascent: number; descent: number } {
  const rawAscent = typeof font?.ascent === 'number' && Number.isFinite(font.ascent) ? font.ascent : 0.85;
  const rawDescent =
    typeof font?.descent === 'number' && Number.isFinite(font.descent) ? Math.abs(font.descent) : 0.22;
  const ascent = Math.min(1.08, Math.max(0.62, rawAscent));
  const descent = Math.min(0.42, Math.max(0.14, rawDescent));
  return { ascent, descent };
}

function buildWordsFromGlyphs(glyphs: GlyphBox[]): WordSpan[] {
  const words: WordSpan[] = [];
  let i = 0;

  while (i < glyphs.length) {
    const g = glyphs[i];
    if (g.isSpace || !WORD_CHAR_RE.test(g.char)) {
      i++;
      continue;
    }

    const startIdx = i;
    let endIdx = i;
    let text = g.char;
    let left = g.left;
    let top = g.top;
    let right = g.right;
    let bottom = g.bottom;
    const lineIndex = g.lineIndex;
    let prev = g;
    i++;

    while (i < glyphs.length) {
      const next = glyphs[i];
      if (next.lineIndex !== lineIndex) break;
      if (next.isSpace || !WORD_CHAR_RE.test(next.char)) break;

      const maxFont = Math.max(prev.fontSize, next.fontSize, 6);
      const gap = next.left - prev.right;
      // Break word if PDF TJ shift inserted a genuine inter-word space
      if (gap > maxFont * 0.16 || gap < -maxFont * 0.6) break;

      text += next.char;
      left = Math.min(left, next.left);
      top = Math.min(top, next.top);
      right = Math.max(right, next.right);
      bottom = Math.max(bottom, next.bottom);
      endIdx = i;
      prev = next;
      i++;
    }

    // Trim leading/trailing hyphens or apostrophes so double-click/hover grabs clean headwords
    let trimStart = startIdx;
    let trimEnd = endIdx;
    while (
      trimStart <= trimEnd &&
      (glyphs[trimStart].char === '-' || glyphs[trimStart].char === "'")
    ) {
      trimStart++;
    }
    while (
      trimEnd >= trimStart &&
      (glyphs[trimEnd].char === '-' || glyphs[trimEnd].char === "'")
    ) {
      trimEnd--;
    }

    if (trimStart <= trimEnd) {
      let cleanWord = '';
      let wLeft = Infinity;
      let wTop = Infinity;
      let wRight = -Infinity;
      let wBottom = -Infinity;
      for (let k = trimStart; k <= trimEnd; k++) {
        const gk = glyphs[k];
        cleanWord += gk.char;
        wLeft = Math.min(wLeft, gk.left);
        wTop = Math.min(wTop, gk.top);
        wRight = Math.max(wRight, gk.right);
        wBottom = Math.max(wBottom, gk.bottom);
      }
      if (cleanWord.length >= 2 && cleanWord.length <= 48 && VALID_LETTER_RE.test(cleanWord)) {
        words.push({
          word: cleanWord,
          startIdx: trimStart,
          endIdx: trimEnd,
          left: wLeft,
          top: wTop,
          right: wRight,
          bottom: wBottom,
          lineIndex,
        });
      }
    }
  }

  return words;
}

function assignVisualLines(glyphs: GlyphBox[]): void {
  let lineIndex = 0;
  for (let i = 0; i < glyphs.length; i++) {
    if (i === 0) {
      glyphs[i].lineIndex = 0;
      continue;
    }
    const prev = glyphs[i - 1];
    const curr = glyphs[i];
    const prevMidY = (prev.top + prev.bottom) / 2;
    const currMidY = (curr.top + curr.bottom) / 2;
    const refHeight = Math.max(prev.fontSize, curr.fontSize, 8);
    const sameVerticalBand = Math.abs(currMidY - prevMidY) <= refHeight * 0.55;
    const wrappedBackLeft = curr.left < prev.left - refHeight * 1.5;

    if (!sameVerticalBand || wrappedBackLeft) {
      lineIndex++;
    }
    curr.lineIndex = lineIndex;
  }
}

/**
 * Fallback glyph map built from getTextContent() only if operator list yielded 0 glyphs (e.g., XFA forms).
 */
async function extractFallbackFromTextContent(
  page: pdfjsLib.PDFPageProxy,
  baseViewport: pdfjsLib.PageViewport
): Promise<PageGlyphMap> {
  const textContent = await page.getTextContent();
  const glyphs: GlyphBox[] = [];

  for (const item of textContent.items) {
    if (!('str' in item) || !item.str) continue;
    const tx = pdfjsLib.Util.transform(baseViewport.transform, item.transform);
    const fontSize = Math.max(6, Math.hypot(tx[2], tx[3]) || Math.hypot(tx[0], tx[1]));
    const x0 = tx[4];
    const baselineY = tx[5];
    const totalWidth =
      Number.isFinite(item.width) && item.width > 0 ? item.width : fontSize * 0.5 * item.str.length;
    const chars = Array.from(item.str);
    const charStep = totalWidth / Math.max(1, chars.length);

    for (let c = 0; c < chars.length; c++) {
      const ch = normalizeGlyphUnicode(chars[c]);
      if (!ch) continue;
      const left = x0 + c * charStep;
      const right = left + charStep;
      glyphs.push({
        index: glyphs.length,
        char: ch,
        isSpace: /^\s+$/.test(ch),
        left,
        top: baselineY - fontSize * 0.85,
        right,
        bottom: baselineY + fontSize * 0.22,
        fontSize,
        lineIndex: 0,
      });
    }
  }

  assignVisualLines(glyphs);
  return {
    glyphs,
    words: buildWordsFromGlyphs(glyphs),
    pageWidth: baseViewport.width,
    pageHeight: baseViewport.height,
  };
}

const PAGE_CACHE_LIMIT = 60;
const docGlyphCache = new WeakMap<pdfjsLib.PDFDocumentProxy, Map<number, PageGlyphMap>>();

/**
 * Cached wrapper around extractPageGlyphMap (keeps up to 60 pages per PDF in RAM so zooming is instant).
 */
export async function getCachedPageGlyphMap(
  pdfDoc: pdfjsLib.PDFDocumentProxy,
  page: pdfjsLib.PDFPageProxy,
  pageNumber: number
): Promise<PageGlyphMap> {
  let mapByPage = docGlyphCache.get(pdfDoc);
  if (!mapByPage) {
    mapByPage = new Map();
    docGlyphCache.set(pdfDoc, mapByPage);
  }
  const existing = mapByPage.get(pageNumber);
  if (existing) {
    // Refresh LRU order
    mapByPage.delete(pageNumber);
    mapByPage.set(pageNumber, existing);
    return existing;
  }

  const computed = await extractPageGlyphMap(page);
  mapByPage.set(pageNumber, computed);
  if (mapByPage.size > PAGE_CACHE_LIMIT) {
    const oldestKey = mapByPage.keys().next().value;
    if (oldestKey !== undefined) {
      mapByPage.delete(oldestKey);
    }
  }
  return computed;
}

/**
 * Extracts exact per-glyph bounding boxes directly from PDF.js's operator list using the identical
 * matrix & glyph-advance math as CanvasGraphics.showText. Coordinates are in baseViewport (scale = 1)
 * space so zooming never requires re-extraction.
 */
export async function extractPageGlyphMap(page: pdfjsLib.PDFPageProxy): Promise<PageGlyphMap> {
  const baseViewport = page.getViewport({ scale: 1 });
  const opList = await page.getOperatorList();
  const OPS = pdfjsLib.OPS;

  const stateStack: GraphicsState[] = [];
  let current: GraphicsState = {
    ctm: Array.from(baseViewport.transform),
    charSpacing: 0,
    wordSpacing: 0,
    textHScale: 1,
    leading: 0,
    textRise: 0,
    font: null,
    fontMatrix: FONT_IDENTITY_MATRIX.slice(),
    fontSize: 0,
    fontDirection: 1,
    textMatrix: null,
    x: 0,
    y: 0,
    lineX: 0,
    lineY: 0,
  };

  const applySetFont = (fontRefName: string, size: number) => {
    const fontObj = getFontObj(page, fontRefName);
    current.font = fontObj;
    current.fontMatrix =
      fontObj?.fontMatrix && fontObj.fontMatrix.length === 6
        ? Array.from(fontObj.fontMatrix)
        : FONT_IDENTITY_MATRIX.slice();
    if (size < 0) {
      current.fontSize = -size;
      current.fontDirection = -1;
    } else {
      current.fontSize = size;
      current.fontDirection = 1;
    }
  };

  const glyphs: GlyphBox[] = [];
  const fnArray = opList.fnArray;
  const argsArray = opList.argsArray;

  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i];
    const args = argsArray[i];

    switch (fn) {
      case OPS.save:
      case OPS.beginGroup: {
        stateStack.push(cloneState(current));
        break;
      }
      case OPS.restore:
      case OPS.endGroup:
      case OPS.paintFormXObjectEnd: {
        const prev = stateStack.pop();
        if (prev) current = prev;
        break;
      }
      case OPS.paintFormXObjectBegin: {
        stateStack.push(cloneState(current));
        const matrix = args?.[0];
        if (matrix && matrix.length === 6) {
          current.ctm = multiplyMatrix(current.ctm, Array.from(matrix));
        }
        break;
      }
      case OPS.transform: {
        if (args && args.length >= 6) {
          current.ctm = multiplyMatrix(current.ctm, [
            args[0],
            args[1],
            args[2],
            args[3],
            args[4],
            args[5],
          ]);
        }
        break;
      }
      case OPS.setGState: {
        if (Array.isArray(args?.[0])) {
          for (const [key, value] of args[0]) {
            if (key === 'Font' && Array.isArray(value) && value.length >= 2) {
              applySetFont(String(value[0]), Number(value[1]));
            }
          }
        }
        break;
      }
      case OPS.beginText: {
        current.textMatrix = null;
        current.x = 0;
        current.lineX = 0;
        current.y = 0;
        current.lineY = 0;
        break;
      }
      case OPS.setTextMatrix: {
        const rawMatrix =
          args?.length === 6
            ? [args[0], args[1], args[2], args[3], args[4], args[5]]
            : args?.[0] && args[0].length === 6
            ? Array.from(args[0] as ArrayLike<number>)
            : null;
        if (rawMatrix) {
          current.textMatrix = rawMatrix;
          current.x = 0;
          current.lineX = 0;
          current.y = 0;
          current.lineY = 0;
        }
        break;
      }
      case OPS.moveText: {
        const tx = Number(args?.[0] ?? 0);
        const ty = Number(args?.[1] ?? 0);
        current.x = current.lineX += tx;
        current.y = current.lineY += ty;
        break;
      }
      case OPS.setLeadingMoveText: {
        const tx = Number(args?.[0] ?? 0);
        const ty = Number(args?.[1] ?? 0);
        current.leading = ty;
        current.x = current.lineX += tx;
        current.y = current.lineY += ty;
        break;
      }
      case OPS.nextLine: {
        current.x = current.lineX;
        current.y = current.lineY += current.leading;
        break;
      }
      case OPS.setCharSpacing: {
        current.charSpacing = Number(args?.[0] ?? 0);
        break;
      }
      case OPS.setWordSpacing: {
        current.wordSpacing = Number(args?.[0] ?? 0);
        break;
      }
      case OPS.setHScale: {
        current.textHScale = Number(args?.[0] ?? 100) / 100;
        break;
      }
      case OPS.setLeading: {
        current.leading = -Number(args?.[0] ?? 0);
        break;
      }
      case OPS.setTextRise: {
        current.textRise = Number(args?.[0] ?? 0);
        break;
      }
      case OPS.setFont: {
        if (args && args.length >= 2) {
          applySetFont(String(args[0]), Number(args[1]));
        }
        break;
      }
      case OPS.showText:
      case OPS.showSpacedText:
      case OPS.nextLineShowText:
      case OPS.nextLineSetSpacingShowText: {
        let glyphList: unknown;
        if (fn === OPS.nextLineShowText) {
          current.x = current.lineX;
          current.y = current.lineY += current.leading;
          glyphList = args?.[0];
        } else if (fn === OPS.nextLineSetSpacingShowText) {
          current.wordSpacing = Number(args?.[0] ?? 0);
          current.charSpacing = Number(args?.[1] ?? 0);
          current.x = current.lineX;
          current.y = current.lineY += current.leading;
          glyphList = args?.[2];
        } else {
          glyphList = args?.[0];
        }
        if (!Array.isArray(glyphList) || current.fontSize === 0) break;

        const font = current.font;
        const fontSize = current.fontSize;
        const fontDirection = current.fontDirection;
        const textHScale = current.textHScale * fontDirection;
        const vertical = Boolean(font?.vertical);
        const spacingDir = vertical ? 1 : -1;
        const fontMatrixX = current.fontMatrix[0] || 0.001;
        const widthAdvanceScale = fontSize * fontMatrixX;
        const { ascent, descent } = resolveFontAscentDescent(font);

        // Mirror CanvasGraphics.showText transform stack exactly:
        // ctm * textMatrix * translate(x, y + textRise) * scale(textHScale, fontDirection > 0 ? -1 : 1)
        let m = current.ctm;
        if (current.textMatrix) {
          m = multiplyMatrix(m, current.textMatrix);
        }
        m = multiplyMatrix(m, [1, 0, 0, 1, current.x, current.y + current.textRise]);
        m = multiplyMatrix(m, [textHScale, 0, 0, fontDirection > 0 ? -1 : 1, 0, 0]);

        const ascentY = -fontSize * ascent;
        const descentY = fontSize * descent;
        const visualFontSize = Math.max(
          4,
          Math.hypot(m[2], m[3]) * fontSize || Math.hypot(m[0], m[1]) * fontSize
        );

        let x = 0;
        for (let gIdx = 0; gIdx < glyphList.length; gIdx++) {
          const item = glyphList[gIdx] as number | PdfGlyphItem;
          if (typeof item === 'number') {
            x += (spacingDir * item * fontSize) / 1000;
            continue;
          }
          if (!item || typeof item !== 'object') continue;

          const spacing = (item.isSpace ? current.wordSpacing : 0) + current.charSpacing;
          const rawWidth = vertical && item.vmetric ? -item.vmetric[0] : Number(item.width ?? 0);
          const glyphAdvance = rawWidth * widthAdvanceScale;
          const charStep = vertical
            ? glyphAdvance - spacing * fontDirection
            : glyphAdvance + spacing * fontDirection;

          const rawUnicode =
            typeof item.unicode === 'string' && item.unicode.length > 0
              ? item.unicode
              : typeof item.fontChar === 'string'
              ? item.fontChar
              : '';
          const char = normalizeGlyphUnicode(rawUnicode);

          if (char && char !== '\u0000') {
            const isSpace = Boolean(item.isSpace) || /^\s+$/.test(char);

            let gx0: number;
            let gx1: number;
            let gy0: number;
            let gy1: number;

            if (vertical) {
              const half = fontSize * 0.5;
              gx0 = -half;
              gx1 = half;
              gy0 = x;
              gy1 = x + Math.max(Math.abs(glyphAdvance), fontSize * 0.5);
            } else {
              gx0 = x;
              const visualW = isSpace
                ? Math.max(Math.abs(charStep), fontSize * 0.2)
                : Math.abs(glyphAdvance) > 0.01
                ? glyphAdvance
                : fontSize * 0.35;
              gx1 = x + visualW;
              gy0 = ascentY;
              gy1 = descentY;
            }

            const p1 = applyPoint(m, gx0, gy0);
            const p2 = applyPoint(m, gx1, gy0);
            const p3 = applyPoint(m, gx1, gy1);
            const p4 = applyPoint(m, gx0, gy1);

            const left = Math.min(p1[0], p2[0], p3[0], p4[0]);
            const right = Math.max(p1[0], p2[0], p3[0], p4[0]);
            const top = Math.min(p1[1], p2[1], p3[1], p4[1]);
            const bottom = Math.max(p1[1], p2[1], p3[1], p4[1]);

            if (
              Number.isFinite(left) &&
              Number.isFinite(right) &&
              Number.isFinite(top) &&
              Number.isFinite(bottom) &&
              right > left &&
              bottom > top
            ) {
              glyphs.push({
                index: glyphs.length,
                char,
                isSpace,
                left,
                top,
                right,
                bottom,
                fontSize: visualFontSize,
                lineIndex: 0,
              });
            }
          }

          x += charStep;
        }

        if (vertical) {
          current.y -= x;
        } else {
          current.x += x * textHScale;
        }
        break;
      }
      default:
        break;
    }
  }

  if (glyphs.length === 0) {
    return extractFallbackFromTextContent(page, baseViewport);
  }

  assignVisualLines(glyphs);
  const words = buildWordsFromGlyphs(glyphs);

  return {
    glyphs,
    words,
    pageWidth: baseViewport.width,
    pageHeight: baseViewport.height,
  };
}

/**
 * Finds the exact WordSpan underneath (x, y) in baseViewport (scale = 1) coordinates.
 */
export function findWordAtPoint(map: PageGlyphMap, x: number, y: number): WordSpan | null {
  let best: WordSpan | null = null;
  let bestDist = Infinity;

  for (const w of map.words) {
    if (x >= w.left - 2.5 && x <= w.right + 2.5 && y >= w.top - 2 && y <= w.bottom + 2) {
      const cx = (w.left + w.right) / 2;
      const cy = (w.top + w.bottom) / 2;
      const d = Math.hypot(x - cx, y - cy);
      if (d < bestDist) {
        bestDist = d;
        best = w;
      }
    }
  }
  return best;
}

/**
 * Finds the closest glyph index to (x, y) in baseViewport (scale = 1) coordinates.
 * When dragging across whitespace or margins, locks onto the vertical line containing y first.
 */
export function findGlyphIndexAtPoint(
  map: PageGlyphMap,
  x: number,
  y: number,
  options?: { strict?: boolean; anchorIdx?: number }
): number {
  const { glyphs } = map;
  if (glyphs.length === 0) return -1;

  // 1. Direct glyph containment hit (exact bounding box, zero horizontal overshoot)
  for (let i = 0; i < glyphs.length; i++) {
    const g = glyphs[i];
    if (x >= g.left && x <= g.right && y >= g.top - 2 && y <= g.bottom + 2) {
      return i;
    }
  }

  if (options?.strict) {
    // Allow small tolerance around characters on the same line for pointerdown
    let nearest = -1;
    let nearestDist = Infinity;
    for (let i = 0; i < glyphs.length; i++) {
      const g = glyphs[i];
      if (y < g.top - 8 || y > g.bottom + 8) continue;
      const dx = x < g.left ? g.left - x : x > g.right ? x - g.right : 0;
      const dy = y < g.top ? g.top - y : y > g.bottom ? y - g.bottom : 0;
      if (dx <= 14 && dy <= 8) {
        const dist = dx + dy * 2;
        if (dist < nearestDist) {
          nearestDist = dist;
          nearest = i;
        }
      }
    }
    return nearest;
  }

  // 2. Same horizontal band: if pointer sits in inter-word whitespace, snap cleanly to the
  //    last glyph to the left (when dragging forward) or first glyph to the right (when dragging backward)
  //    so stopping in the space after a word never prematurely grabs the next word.
  let leftCandidate = -1;
  let leftDist = Infinity;
  let rightCandidate = -1;
  let rightDist = Infinity;

  for (let i = 0; i < glyphs.length; i++) {
    const g = glyphs[i];
    const vPad = Math.max(4, g.fontSize * 0.35);
    if (y < g.top - vPad || y > g.bottom + vPad) continue;

    if (g.right <= x) {
      const d = x - g.right;
      if (d < leftDist) {
        leftDist = d;
        leftCandidate = i;
      }
    } else if (g.left >= x) {
      const d = g.left - x;
      if (d < rightDist) {
        rightDist = d;
        rightCandidate = i;
      }
    }
  }

  if (leftCandidate !== -1 || rightCandidate !== -1) {
    const anchor = options?.anchorIdx;
    if (leftCandidate !== -1 && rightCandidate !== -1) {
      if (anchor !== undefined) {
        if (anchor <= leftCandidate) return leftCandidate;
        if (anchor >= rightCandidate) return rightCandidate;
      }
      return leftDist <= rightDist ? leftCandidate : rightCandidate;
    }
    return leftCandidate !== -1 ? leftCandidate : rightCandidate;
  }

  // 3. Nearest glyph overall (vertical distance weighted heavily so multi-line dragging stays intuitive)
  let fallbackIdx = -1;
  let fallbackScore = Infinity;
  for (let i = 0; i < glyphs.length; i++) {
    const g = glyphs[i];
    const cx = (g.left + g.right) / 2;
    const cy = (g.top + g.bottom) / 2;
    const score = Math.abs(y - cy) * 6 + Math.abs(x - cx);
    if (score < fallbackScore) {
      fallbackScore = score;
      fallbackIdx = i;
    }
  }
  return fallbackIdx;
}

/**
 * Reconstructs clean text (preserving spaces encoded via PDF TJ kerning) from a glyph slice.
 */
export function extractTextFromGlyphSlice(
  glyphs: GlyphBox[],
  startIdx: number,
  endIdx: number
): string {
  if (glyphs.length === 0) return '';
  const lo = Math.max(0, Math.min(startIdx, endIdx));
  const hi = Math.min(glyphs.length - 1, Math.max(startIdx, endIdx));
  if (lo > hi) return '';

  let result = '';
  let prev: GlyphBox | null = null;

  for (let i = lo; i <= hi; i++) {
    const curr = glyphs[i];
    if (prev) {
      if (curr.lineIndex !== prev.lineIndex) {
        // Rejoin hyphenated English line wraps cleanly; otherwise insert a space between Latin lines
        if (result.endsWith('-') && /^[a-z]/.test(curr.char)) {
          result = result.slice(0, -1);
        } else if (
          !result.endsWith(' ') &&
          !curr.isSpace &&
          !(CJK_RE.test(prev.char) && CJK_RE.test(curr.char))
        ) {
          result += ' ';
        }
      } else {
        const refFont = Math.max(prev.fontSize, curr.fontSize, 6);
        const gap = curr.left - prev.right;
        if (
          gap > refFont * 0.16 &&
          !result.endsWith(' ') &&
          !curr.isSpace &&
          !(CJK_RE.test(prev.char) && CJK_RE.test(curr.char))
        ) {
          result += ' ';
        }
      }
    }

    if (curr.isSpace) {
      if (!result.endsWith(' ')) {
        result += ' ';
      }
    } else {
      result += curr.char;
    }
    prev = curr;
  }

  return result.replace(/\s+/g, ' ').trim();
}

/**
 * Builds the exact highlight rectangles (in baseViewport scale = 1 coords) and exact text for a glyph range.
 */
export function buildSelectionFromRange(
  map: PageGlyphMap,
  anchorIdx: number,
  focusIdx: number
): GlyphSelectionResult | null {
  const { glyphs } = map;
  if (glyphs.length === 0 || anchorIdx < 0 || focusIdx < 0) return null;

  const lo = Math.max(0, Math.min(anchorIdx, focusIdx));
  const hi = Math.min(glyphs.length - 1, Math.max(anchorIdx, focusIdx));
  if (lo > hi) return null;

  const text = extractTextFromGlyphSlice(glyphs, lo, hi);
  if (!text) return null;

  const rects: HighlightRect[] = [];
  let curLine = -1;
  let curLeft = 0;
  let curTop = 0;
  let curRight = 0;
  let curBottom = 0;
  let hasRect = false;

  const flushRect = () => {
    if (!hasRect) return;
    rects.push({
      left: curLeft,
      top: curTop,
      width: Math.max(1, curRight - curLeft),
      height: Math.max(2, curBottom - curTop),
    });
    hasRect = false;
  };

  for (let i = lo; i <= hi; i++) {
    const g = glyphs[i];
    if (g.isSpace && !hasRect) continue;

    if (!hasRect) {
      curLine = g.lineIndex;
      curLeft = g.left;
      curTop = g.top;
      curRight = g.right;
      curBottom = g.bottom;
      hasRect = true;
      continue;
    }

    const sameLine = g.lineIndex === curLine;
    const horizontalGap = g.left - curRight;
    const maxJoinGap = Math.max(g.fontSize * 3.5, 24);

    if (sameLine && horizontalGap <= maxJoinGap && horizontalGap >= -g.fontSize * 1.5) {
      curLeft = Math.min(curLeft, g.left);
      curTop = Math.min(curTop, g.top);
      curRight = Math.max(curRight, g.right);
      curBottom = Math.max(curBottom, g.bottom);
    } else {
      flushRect();
      if (!g.isSpace) {
        curLine = g.lineIndex;
        curLeft = g.left;
        curTop = g.top;
        curRight = g.right;
        curBottom = g.bottom;
        hasRect = true;
      }
    }
  }
  flushRect();

  if (rects.length === 0) return null;

  let minLeft = Infinity;
  let minTop = Infinity;
  let maxRight = -Infinity;
  let maxBottom = -Infinity;
  for (const r of rects) {
    minLeft = Math.min(minLeft, r.left);
    minTop = Math.min(minTop, r.top);
    maxRight = Math.max(maxRight, r.left + r.width);
    maxBottom = Math.max(maxBottom, r.top + r.height);
  }

  return {
    text,
    rects,
    bounds: {
      left: minLeft,
      top: minTop,
      width: maxRight - minLeft,
      height: maxBottom - minTop,
    },
    startIdx: lo,
    endIdx: hi,
  };
}

/**
 * Extracts a clean surrounding sentence directly from neighboring glyphs if paragraph matching is unavailable.
 */
export function extractSurroundingTextFromGlyphs(
  map: PageGlyphMap,
  startIdx: number,
  endIdx: number
): string {
  const { glyphs } = map;
  if (glyphs.length === 0) return '';
  const windowLo = Math.max(0, Math.min(startIdx, endIdx) - 220);
  const windowHi = Math.min(glyphs.length - 1, Math.max(startIdx, endIdx) + 220);
  return extractTextFromGlyphSlice(glyphs, windowLo, windowHi);
}
