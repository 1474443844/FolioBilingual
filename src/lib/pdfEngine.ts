import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import type { DocumentRecord, ParagraphBlock, PdfOutlineItem } from '../types';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export type PdfDocumentProxy = pdfjsLib.PDFDocumentProxy;

const loadingTaskMap = new WeakMap<PdfDocumentProxy, pdfjsLib.PDFDocumentLoadingTask>();

export async function loadPdfDocument(
  bytes: Uint8Array,
  options?: { transfer?: boolean }
): Promise<PdfDocumentProxy> {
  // Pass directly when caller owns a fresh buffer (avoids duplicating 20MB+ PDFs in RAM)
  const data = options?.transfer ? bytes : bytes.slice();
  const loadingTask = pdfjsLib.getDocument({
    data,
    disableAutoFetch: false,
    disableStream: false,
  });
  const doc = await loadingTask.promise;
  loadingTaskMap.set(doc, loadingTask);
  return doc;
}

export async function disposePdfDocument(pdfDoc: PdfDocumentProxy | null | undefined): Promise<void> {
  if (!pdfDoc) return;
  try {
    await pdfDoc.cleanup();
  } catch {
    // ignore cleanup errors
  }
  const task = loadingTaskMap.get(pdfDoc);
  if (task) {
    loadingTaskMap.delete(pdfDoc);
    try {
      await task.destroy();
      return;
    } catch {
      // fall through
    }
  }
  const maybeDestroy = (pdfDoc as unknown as { destroy?: () => Promise<void> }).destroy;
  if (typeof maybeDestroy === 'function') {
    await maybeDestroy.call(pdfDoc).catch(() => {});
  }
}

interface RawTextLine {
  y: number;
  xMin: number;
  xMax: number;
  height: number;
  fontSize: number;
  text: string;
}

/**
 * Extracts semantic paragraphs for a SINGLE page (fast & memory-safe for 500+ page PDFs).
 */
export async function extractPageParagraphs(
  pdfDoc: PdfDocumentProxy,
  pageNum: number
): Promise<ParagraphBlock[]> {
  if (pageNum < 1 || pageNum > pdfDoc.numPages) return [];
  const page = await pdfDoc.getPage(pageNum);
  const viewport = page.getViewport({ scale: 1 });
  const textContent = await page.getTextContent();

  const spans: Array<{
    str: string;
    x: number;
    yTop: number;
    width: number;
    height: number;
    fontSize: number;
  }> = [];

  for (const item of textContent.items) {
    if (!('str' in item) || !item.str.trim()) continue;
    const tx = pdfjsLib.Util.transform(viewport.transform, item.transform);
    if (!Number.isFinite(tx[4]) || !Number.isFinite(tx[5])) continue;
    const fontSize = Math.max(6, Math.hypot(tx[2], tx[3]) || Math.hypot(tx[0], tx[1]));
    const x = tx[4];
    const baselineY = tx[5];
    const yTop = baselineY - fontSize;
    const rawWidth = Number.isFinite(item.width) ? Math.abs(item.width) * viewport.scale : 0;

    spans.push({
      str: item.str,
      x,
      yTop,
      width: Math.max(rawWidth, fontSize * 0.4),
      height: fontSize * 1.15,
      fontSize,
    });
  }

  if (spans.length === 0) return [];

  spans.sort((a, b) => {
    if (Math.abs(a.yTop - b.yTop) > Math.min(a.fontSize, b.fontSize) * 0.45) {
      return a.yTop - b.yTop;
    }
    return a.x - b.x;
  });

  const lines: RawTextLine[] = [];
  for (const span of spans) {
    const lastLine = lines[lines.length - 1];
    const sameLine =
      lastLine &&
      Math.abs(span.yTop - lastLine.y) <= Math.max(span.fontSize, lastLine.fontSize) * 0.48;

    if (sameLine) {
      const gap = span.x - lastLine.xMax;
      const needsSpace =
        gap > span.fontSize * 0.16 &&
        !lastLine.text.endsWith(' ') &&
        !span.str.startsWith(' ');
      lastLine.text += (needsSpace ? ' ' : '') + span.str;
      lastLine.xMin = Math.min(lastLine.xMin, span.x);
      lastLine.xMax = Math.max(lastLine.xMax, span.x + span.width);
      lastLine.height = Math.max(lastLine.height, span.height);
      lastLine.fontSize = Math.max(lastLine.fontSize, span.fontSize);
    } else {
      lines.push({
        y: span.yTop,
        xMin: span.x,
        xMax: span.x + span.width,
        height: span.height,
        fontSize: span.fontSize,
        text: span.str,
      });
    }
  }

  const sortedSizes = lines.map((l) => l.fontSize).sort((a, b) => a - b);
  const medianFont = sortedSizes[Math.floor(sortedSizes.length / 2)] || 11;

  const pageBlocks: Array<{
    lines: RawTextLine[];
    isHeading: boolean;
  }> = [];

  for (const line of lines) {
    const trimmed = line.text.trim();
    if (!trimmed) continue;
    if (
      /^\d{1,4}$/.test(trimmed) &&
      (line.y < viewport.height * 0.06 || line.y > viewport.height * 0.92)
    ) {
      continue;
    }

    const prevBlock = pageBlocks[pageBlocks.length - 1];
    const isLineHeading = line.fontSize > medianFont * 1.18 && trimmed.length < 160;

    if (!prevBlock) {
      pageBlocks.push({ lines: [line], isHeading: isLineHeading });
      continue;
    }

    const lastLine = prevBlock.lines[prevBlock.lines.length - 1];
    const verticalGap = line.y - (lastLine.y + lastLine.height);
    const fontJump = Math.abs(line.fontSize - lastLine.fontSize) > medianFont * 0.18;
    const lineSpacingBreak = verticalGap > lastLine.fontSize * 0.65;
    const prevLooksFinished =
      /[.!?:"')\u3002\uff01\uff1f]$/.test(lastLine.text.trim()) &&
      lastLine.xMax - lastLine.xMin < viewport.width * 0.58;

    if (lineSpacingBreak || fontJump || prevBlock.isHeading !== isLineHeading || prevLooksFinished) {
      pageBlocks.push({ lines: [line], isHeading: isLineHeading });
    } else {
      prevBlock.lines.push(line);
    }
  }

  const pageParagraphs: ParagraphBlock[] = [];
  pageBlocks.forEach((blk, idx) => {
    let combined = '';
    for (const l of blk.lines) {
      const piece = l.text.trim();
      if (!combined) {
        combined = piece;
      } else if (combined.endsWith('-') && /^[a-z]/.test(piece)) {
        combined = combined.slice(0, -1) + piece;
      } else {
        combined += ' ' + piece;
      }
    }
    combined = combined.replace(/\s+/g, ' ').trim();
    if (!combined) return;

    const minX = Math.min(...blk.lines.map((l) => l.xMin));
    const maxX = Math.max(...blk.lines.map((l) => l.xMax));
    const minY = Math.min(...blk.lines.map((l) => l.y));
    const maxY = Math.max(...blk.lines.map((l) => l.y + l.height));

    pageParagraphs.push({
      id: `p${pageNum}_${idx + 1}`,
      pageNumber: pageNum,
      indexOnPage: idx,
      text: combined,
      isHeading: blk.isHeading,
      bbox: {
        x: Math.max(0, minX / viewport.width),
        y: Math.max(0, minY / viewport.height),
        width: Math.min(1, (maxX - minX) / viewport.width),
        height: Math.min(1, (maxY - minY) / viewport.height),
      },
    });
  });

  return pageParagraphs;
}

export async function extractPageRange(
  pdfDoc: PdfDocumentProxy,
  pageNumbers: number[]
): Promise<{ paragraphs: ParagraphBlock[]; extractedPages: number[] }> {
  const unique = Array.from(
    new Set(pageNumbers.filter((n) => n >= 1 && n <= pdfDoc.numPages))
  ).sort((a, b) => a - b);

  const paragraphs: ParagraphBlock[] = [];
  for (const pageNum of unique) {
    const blocks = await extractPageParagraphs(pdfDoc, pageNum);
    paragraphs.push(...blocks);
  }
  return { paragraphs, extractedPages: unique };
}

export async function extractPdfParagraphs(
  pdfDoc: PdfDocumentProxy
): Promise<ParagraphBlock[]> {
  const allPages = Array.from({ length: pdfDoc.numPages }, (_, i) => i + 1);
  const { paragraphs } = await extractPageRange(pdfDoc, allPages);
  return paragraphs;
}

/**
 * Extracts native PDF bookmarks / table of contents without scanning page bodies.
 */
export async function extractPdfOutline(
  pdfDoc: PdfDocumentProxy,
  maxItems = 250
): Promise<PdfOutlineItem[]> {
  try {
    const rawOutline = await pdfDoc.getOutline();
    if (!rawOutline || rawOutline.length === 0) return [];

    const result: PdfOutlineItem[] = [];

    const walk = async (
      nodes: Awaited<ReturnType<PdfDocumentProxy['getOutline']>>,
      level: number
    ) => {
      if (!nodes) return;
      for (const node of nodes) {
        if (result.length >= maxItems) return;
        let pageNumber = 1;
        try {
          let dest = node.dest;
          if (typeof dest === 'string') {
            dest = await pdfDoc.getDestination(dest);
          }
          if (Array.isArray(dest) && dest[0]) {
            const pageIndex = await pdfDoc.getPageIndex(dest[0] as never);
            pageNumber = pageIndex + 1;
          }
        } catch {
          // fallback page 1
        }
        const title = (node.title || '').replace(/\s+/g, ' ').trim();
        if (title) {
          result.push({ title, pageNumber, level });
        }
        if (node.items && node.items.length > 0 && level < 2) {
          await walk(node.items, level + 1);
        }
      }
    };

    await walk(rawOutline, 0);
    return result;
  } catch {
    return [];
  }
}

export function extractContextSentence(fullText: string, selectedText: string): string {
  const cleanFull = fullText.replace(/\s+/g, ' ').trim();
  const cleanSel = selectedText.replace(/\s+/g, ' ').trim();
  if (!cleanFull) return cleanSel;

  const sentences = cleanFull.match(/[^.!?。！？]+[.!?。！？]?/g) || [cleanFull];
  const lowerSel = cleanSel.toLowerCase();
  const matched = sentences.find((s) => s.toLowerCase().includes(lowerSel));
  if (matched) return matched.trim().slice(0, 800);
  return cleanFull.slice(0, 600);
}

interface SampleSpec {
  id: string;
  title: string;
  fileName: string;
  kicker: string;
  subtitle: string;
  byline: string;
  pages: Array<Array<{ heading?: boolean; text: string }>>;
}

const SAMPLE_SPECS: SampleSpec[] = [
  {
    id: 'sample_bilingual_reading_2026',
    title: 'The Cognitive Architecture of Bilingual Reading',
    fileName: 'cognitive-architecture-bilingual-reading.pdf',
    kicker: 'JOURNAL OF EDITORIAL COGNITION  |  MONOGRAPH NO. 14',
    subtitle: 'How Parallel Text Alignment Reduces Cognitive Load in Academic Comprehension',
    byline: 'Dr. Eleanor Vance & Prof. Marcus Lin  -  Department of Reading Sciences',
    pages: [
      [
        { heading: true, text: '1. Introduction: Friction in Cross-Lingual Study' },
        {
          text: 'Scholars and engineers routinely navigate dense primary literature composed in a second language. Whenever an unfamiliar idiom or specialized term disrupts comprehension, the reader must abandon the paragraph, open an external dictionary, and reconstruct the surrounding syntax from memory. These micro-interruptions fragment sustained attention and erode deep retention.',
        },
        {
          text: 'Empirical eye-tracking investigations demonstrate that lexical uncertainty imposes an asymmetric tax on working memory. Rather than failing on isolated nouns, readers stumble over nuanced verbs and polysemous modifiers whose precise connotation emerges only inside a full clause.',
        },
        { heading: true, text: '2. Parallel Alignment & Typographic Calm' },
        {
          text: 'Side-by-side bilingual editions have accompanied scholarly humanism since the Renaissance polyglot folios. When source prose and target translation occupy synchronized vertical coordinates, the eye glides horizontally to verify a subtle metaphor without forfeiting spatial orientation on the page.',
        },
        {
          text: 'Equally consequential is surface ergonomics. Harsh pure-white screens accelerate visual fatigue during prolonged seminars, whereas archival warm-paper luminance paired with generous leading preserves contrast while calming peripheral glare.',
        },
      ],
      [
        { heading: true, text: '3. Contextual Vocabulary Consolidation' },
        {
          text: 'Passive translation alone seldom converts fleeting recognition into active command of a lexicon. Durable acquisition requires capturing an expression alongside its authentic source sentence, phonetic articulation, and spatial provenance within the original document.',
        },
        {
          text: 'Spaced retrieval through concise flashcards bridges this gap. When learners revisit a saved term days later and can leap directly back to the exact paragraph where they first encountered it, episodic memory reinforces semantic recall.',
        },
        { heading: true, text: '4. Portable Knowledge Ownership' },
        {
          text: 'Modern reading workflows span laboratory desktops, personal laptops, and offline transit hours. Combining immediate local persistence with optional cloud synchronization and open WebDAV archival ensures that every curated glossary and translated manuscript remains permanently accessible under the reader\'s control.',
        },
      ],
    ],
  },
  {
    id: 'sample_attention_systems_2026',
    title: 'Attention Mechanisms & Scientific Synthesis',
    fileName: 'attention-mechanisms-scientific-synthesis.pdf',
    kicker: 'COMPUTATIONAL HUMANITIES REVIEW  |  ISSUE 08',
    subtitle: 'From Sequential Token Processing to Long-Horizon Document Understanding',
    byline: 'Hannah Sterling & Kenji Takahashi  -  Institute for Knowledge Systems',
    pages: [
      [
        { heading: true, text: 'Abstract & Motivation' },
        {
          text: 'Scientific manuscripts weave together formal definitions, empirical caveats, and cross-referenced figures across dozens of pages. Traditional machine translation pipelines processed isolated sentences independently, frequently introducing terminological drift between the introduction and the experimental discussion.',
        },
        {
          text: 'Paragraph-aware contextual translation mitigates this inconsistency by preserving discourse cohesion across neighboring sentences. Technical phrases maintain stable rendering while rhetorical transitions read naturally in the target language.',
        },
        { heading: true, text: '1. Discourse Coherence in Technical Prose' },
        {
          text: 'Consider an interdisciplinary paper uniting statistical thermodynamics with neural optimization. Words such as entropy, annealing, and equilibrium carry rigorous mathematical weight that collapses if rendered through colloquial synonyms.',
        },
      ],
      [
        { heading: true, text: '2. Interactive Human-in-the-Loop Reading' },
        {
          text: 'The most resilient comprehension tools do not replace original texts with opaque summaries; instead, they illuminate the primary artifact. Readers inspect exact equations and diagrams on the original canvas while consulting interleaved or parallel translations at their own cadence.',
        },
        {
          text: 'As digital libraries expand exponentially, thoughtful reading interfaces become indispensable instruments of scholarship—transforming formidable foreign monographs into lucid, navigable dialogues across languages.',
        },
      ],
    ],
  },
];

function wrapTextLines(
  text: string,
  font: { widthOfTextAtSize: (t: string, s: number) => number },
  fontSize: number,
  maxWidth: number
): string[] {
  const words = text.split(' ');
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (font.widthOfTextAtSize(candidate, fontSize) <= maxWidth) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines;
}

async function buildRealPdfBytes(spec: SampleSpec): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.create();
  const serifRegular = await pdfDoc.embedFont(StandardFonts.TimesRoman);
  const serifBold = await pdfDoc.embedFont(StandardFonts.TimesRomanBold);
  const serifItalic = await pdfDoc.embedFont(StandardFonts.TimesRomanItalic);
  const sansRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);

  const pageWidth = 595.28; // A4
  const pageHeight = 841.89;
  const marginX = 62;
  const contentWidth = pageWidth - marginX * 2;
  const ink = rgb(0.11, 0.1, 0.09);
  const muted = rgb(0.42, 0.39, 0.36);
  const accent = rgb(0.12, 0.23, 0.54);
  const ruleColor = rgb(0.84, 0.8, 0.74);

  spec.pages.forEach((blocks, pageIdx) => {
    const page = pdfDoc.addPage([pageWidth, pageHeight]);
    let cursorY = pageHeight - 60;

    if (pageIdx === 0) {
      page.drawText(spec.kicker, {
        x: marginX,
        y: cursorY,
        size: 8.5,
        font: sansRegular,
        color: accent,
      });
      cursorY -= 26;

      const titleLines = wrapTextLines(spec.title, serifBold, 21, contentWidth);
      for (const line of titleLines) {
        page.drawText(line, {
          x: marginX,
          y: cursorY,
          size: 21,
          font: serifBold,
          color: ink,
        });
        cursorY -= 26;
      }

      const subLines = wrapTextLines(spec.subtitle, serifItalic, 12, contentWidth);
      for (const line of subLines) {
        page.drawText(line, {
          x: marginX,
          y: cursorY,
          size: 12,
          font: serifItalic,
          color: muted,
        });
        cursorY -= 17;
      }

      cursorY -= 4;
      page.drawText(spec.byline, {
        x: marginX,
        y: cursorY,
        size: 9.5,
        font: sansRegular,
        color: muted,
      });
      cursorY -= 16;

      page.drawLine({
        start: { x: marginX, y: cursorY },
        end: { x: pageWidth - marginX, y: cursorY },
        thickness: 0.75,
        color: ruleColor,
      });
      cursorY -= 28;
    } else {
      page.drawText(spec.title, {
        x: marginX,
        y: pageHeight - 44,
        size: 8.5,
        font: serifItalic,
        color: muted,
      });
      page.drawLine({
        start: { x: marginX, y: pageHeight - 52 },
        end: { x: pageWidth - marginX, y: pageHeight - 52 },
        thickness: 0.5,
        color: ruleColor,
      });
      cursorY = pageHeight - 84;
    }

    for (const blk of blocks) {
      if (blk.heading) {
        cursorY -= 6;
        const hLines = wrapTextLines(blk.text, serifBold, 13.5, contentWidth);
        for (const l of hLines) {
          page.drawText(l, {
            x: marginX,
            y: cursorY,
            size: 13.5,
            font: serifBold,
            color: ink,
          });
          cursorY -= 19;
        }
        cursorY -= 6;
      } else {
        const bodyLines = wrapTextLines(blk.text, serifRegular, 11.2, contentWidth);
        for (const l of bodyLines) {
          page.drawText(l, {
            x: marginX,
            y: cursorY,
            size: 11.2,
            font: serifRegular,
            color: ink,
          });
          cursorY -= 17.5;
        }
        cursorY -= 16;
      }
    }

    page.drawText(String(pageIdx + 1), {
      x: pageWidth / 2 - 4,
      y: 34,
      size: 9,
      font: sansRegular,
      color: muted,
    });
  });

  return pdfDoc.save();
}

export async function buildSampleDocuments(): Promise<
  Array<{ record: DocumentRecord; bytes: Uint8Array }>
> {
  const results: Array<{ record: DocumentRecord; bytes: Uint8Array }> = [];
  for (const spec of SAMPLE_SPECS) {
    const bytes = await buildRealPdfBytes(spec);
    const pdfDoc = await loadPdfDocument(bytes);
    const paragraphs = await extractPdfParagraphs(pdfDoc);
    const now = Date.now();
    const extractedPages = Array.from({ length: pdfDoc.numPages }, (_, i) => i + 1);
    await disposePdfDocument(pdfDoc);
    results.push({
      bytes,
      record: {
        id: spec.id,
        title: spec.title,
        fileName: spec.fileName,
        pageCount: spec.pages.length,
        currentPage: 1,
        isSample: true,
        hasLocalPdf: true,
        paragraphs,
        extractedPages,
        createdAt: now,
        updatedAt: now,
      },
    });
  }
  return results;
}
