import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Languages, Loader2 } from 'lucide-react';
import type { ParagraphBlock, WordLookupMode } from '../types';
import type { PdfDocumentProxy } from '../lib/pdfEngine';
import { extractContextSentence } from '../lib/pdfEngine';
import { copyTextToClipboard } from '../lib/clipboard';
import {
  buildSelectionFromRange,
  extractSurroundingTextFromGlyphs,
  findGlyphIndexAtPoint,
  findWordAtPoint,
  getCachedPageGlyphMap,
  type GlyphSelectionResult,
  type PageGlyphMap,
  type WordSpan,
} from '../lib/pdfGlyphMap';

interface PdfPageCanvasProps {
  pdfDoc: PdfDocumentProxy;
  pageNumber: number;
  scale: number;
  isVisible: boolean;
  estimatedWidth: number;
  estimatedHeight: number;
  paragraphs: ParagraphBlock[];
  translations: Record<string, string>;
  translatingIds: Set<string>;
  activeParagraphId: string | null;
  highlightedParagraphId: string | null;
  lookupMode: WordLookupMode;
  hoverDelayMs: number;
  allowSelectionInHover?: boolean;
  activeLookupWord?: string;
  onSelectParagraph: (paragraphId: string) => void;
  onTranslateParagraph: (paragraph: ParagraphBlock) => void;
  onTextSelection: (payload: {
    word: string;
    contextSentence: string;
    pageNumber: number;
    paragraphId: string;
    x: number;
    y: number;
  }) => void;
}

const PdfPageCanvasInner: React.FC<PdfPageCanvasProps> = ({
  pdfDoc,
  pageNumber,
  scale,
  isVisible,
  estimatedWidth,
  estimatedHeight,
  paragraphs,
  translations,
  translatingIds,
  activeParagraphId,
  highlightedParagraphId,
  lookupMode,
  hoverDelayMs,
  allowSelectionInHover = false,
  activeLookupWord,
  onSelectParagraph,
  onTranslateParagraph,
  onTextSelection,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const glyphMapRef = useRef<PageGlyphMap | null>(null);
  const hoverTimerRef = useRef<number | null>(null);
  const lastHoverKeyRef = useRef<string>('');
  const isDraggingRef = useRef<boolean>(false);

  const [measuredBase, setMeasuredBase] = useState<{ width: number; height: number } | null>(null);
  const [hoveredParaId, setHoveredParaId] = useState<string | null>(null);
  const [hoveredWord, setHoveredWord] = useState<WordSpan | null>(null);
  const [selectionResult, setSelectionResult] = useState<GlyphSelectionResult | null>(null);

  const pageWidthBase = measuredBase?.width || estimatedWidth;
  const pageHeightBase = measuredBase?.height || estimatedHeight;
  const dimensions = {
    width: Math.floor(pageWidthBase * scale),
    height: Math.floor(pageHeightBase * scale),
  };

  useEffect(() => {
    if (!isVisible) return;
    let cancelled = false;
    let renderTask: { cancel: () => void; promise: Promise<void> } | null = null;

    async function renderPage() {
      try {
        const page = await pdfDoc.getPage(pageNumber);
        if (cancelled) return;

        const baseViewport = page.getViewport({ scale: 1 });
        setMeasuredBase((prev) =>
          prev &&
          Math.abs(prev.width - baseViewport.width) < 0.5 &&
          Math.abs(prev.height - baseViewport.height) < 0.5
            ? prev
            : { width: baseViewport.width, height: baseViewport.height }
        );

        const viewport = page.getViewport({ scale });
        const cssWidth = Math.floor(viewport.width);
        const cssHeight = Math.floor(viewport.height);
        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        // Cap DPR at 1.75 for crisp retina text while keeping GPU bitmap RAM lean on 500+ page PDFs
        const dpr = Math.min(window.devicePixelRatio || 1, 1.75);
        canvas.width = Math.max(1, Math.floor(cssWidth * dpr));
        canvas.height = Math.max(1, Math.floor(cssHeight * dpr));
        canvas.style.width = `${cssWidth}px`;
        canvas.style.height = `${cssHeight}px`;

        const transformScaleX = canvas.width / viewport.width;
        const transformScaleY = canvas.height / viewport.height;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, canvas.width, canvas.height);

        renderTask = page.render({
          canvasContext: ctx,
          viewport,
          canvas,
          transform: [transformScaleX, 0, 0, transformScaleY, 0, 0],
        });
        await renderTask.promise;
        if (cancelled) return;

        // Extract exact per-glyph geometry straight from PDF.js's operator list (cached per page)
        const map = await getCachedPageGlyphMap(pdfDoc, page, pageNumber);
        if (cancelled) return;
        glyphMapRef.current = map;
      } catch (err) {
        if (
          err instanceof Error &&
          (err.name === 'RenderingCancelledException' || err.name === 'AbortException')
        ) {
          return;
        }
        console.error('PDF page render error:', err);
      }
    }

    void renderPage();
    return () => {
      cancelled = true;
      if (renderTask) {
        try {
          renderTask.cancel();
        } catch {
          // ignore
        }
      }
      // Explicitly free GPU backing store when page scrolls outside active viewport window
      const canvas = canvasRef.current;
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
    };
  }, [pdfDoc, pageNumber, scale, isVisible]);

  // Clear stale selection if page scrolls out of view or active document changes
  useEffect(() => {
    if (!isVisible) {
      setSelectionResult(null);
      setHoveredWord(null);
    }
  }, [isVisible, pdfDoc]);

  const clearHoverState = useCallback(() => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    lastHoverKeyRef.current = '';
    setHoveredWord(null);
  }, []);

  useEffect(() => {
    if (lookupMode !== 'hover') {
      clearHoverState();
    }
    return () => {
      if (hoverTimerRef.current !== null) {
        window.clearTimeout(hoverTimerRef.current);
      }
    };
  }, [lookupMode, clearHoverState]);

  // Clear selection when clicking outside this page or pressing Escape; support Ctrl/Cmd+C & native copy event
  useEffect(() => {
    if (!selectionResult) return;

    const canInterceptCopy = (): boolean => {
      const nativeSel = window.getSelection();
      if (nativeSel && !nativeSel.isCollapsed && nativeSel.toString().trim().length > 0) {
        return false;
      }
      const activeEl = document.activeElement as HTMLElement | null;
      const activeTag = activeEl?.tagName;
      if (activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeEl?.isContentEditable) {
        return false;
      }
      return Boolean(selectionResult.text);
    };

    const handleGlobalPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (containerRef.current && target && containerRef.current.contains(target)) {
        return;
      }
      // Keep highlight visible while interacting with the dictionary popover
      if (target instanceof Element && target.closest('[role="dialog"]')) {
        return;
      }
      setSelectionResult(null);
    };

    const handleNativeCopy = (e: ClipboardEvent) => {
      if (!canInterceptCopy() || !selectionResult.text) return;
      if (e.clipboardData) {
        e.clipboardData.setData('text/plain', selectionResult.text);
        e.preventDefault();
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSelectionResult(null);
        return;
      }
      if (
        (e.ctrlKey || e.metaKey) &&
        !e.altKey &&
        !e.shiftKey &&
        e.key.toLowerCase() === 'c'
      ) {
        if (!canInterceptCopy() || !selectionResult.text) return;
        e.preventDefault();
        void copyTextToClipboard(selectionResult.text);
      }
    };

    window.addEventListener('pointerdown', handleGlobalPointerDown, true);
    document.addEventListener('copy', handleNativeCopy);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointerdown', handleGlobalPointerDown, true);
      document.removeEventListener('copy', handleNativeCopy);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [selectionResult]);

  const clientToBaseCoords = useCallback(
    (clientX: number, clientY: number): { bx: number; by: number; containerRect: DOMRect } | null => {
      const container = containerRef.current;
      const map = glyphMapRef.current;
      if (!container || !map) return null;
      const containerRect = container.getBoundingClientRect();
      if (containerRect.width <= 0 || containerRect.height <= 0) return null;
      const bx = ((clientX - containerRect.left) / containerRect.width) * map.pageWidth;
      const by = ((clientY - containerRect.top) / containerRect.height) * map.pageHeight;
      return { bx, by, containerRect };
    },
    []
  );

  const findClosestParagraphByRelY = useCallback(
    (relY: number): ParagraphBlock | undefined => {
      let bestPara: ParagraphBlock | undefined = paragraphs[0];
      let bestDist = Infinity;
      for (const p of paragraphs) {
        const mid = p.bbox.y + p.bbox.height / 2;
        const dist = Math.abs(relY - mid);
        if (dist < bestDist) {
          bestDist = dist;
          bestPara = p;
        }
      }
      return bestPara;
    },
    [paragraphs]
  );

  const submitGlyphSelection = useCallback(
    (sel: GlyphSelectionResult, map: PageGlyphMap, containerRect: DOMRect) => {
      const cleanText = sel.text.trim();
      if (!cleanText || cleanText.length > 260) return;

      const relMidY = (sel.bounds.top + sel.bounds.height / 2) / map.pageHeight;
      const bestPara = findClosestParagraphByRelY(relMidY);
      const fallbackSurrounding = extractSurroundingTextFromGlyphs(map, sel.startIdx, sel.endIdx);
      const contextSentence = bestPara
        ? extractContextSentence(bestPara.text, cleanText)
        : extractContextSentence(fallbackSurrounding, cleanText);

      const screenCenterX =
        containerRect.left + ((sel.bounds.left + sel.bounds.width / 2) / map.pageWidth) * containerRect.width;
      const screenBottomY =
        containerRect.top + ((sel.bounds.top + sel.bounds.height) / map.pageHeight) * containerRect.height;

      onTextSelection({
        word: cleanText,
        contextSentence,
        pageNumber,
        paragraphId: bestPara?.id || '',
        x: screenCenterX,
        y: screenBottomY + 8,
      });
    },
    [findClosestParagraphByRelY, onTextSelection, pageNumber]
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const map = glyphMapRef.current;
    const coords = clientToBaseCoords(e.clientX, e.clientY);
    if (!map || !coords || map.glyphs.length === 0) return;

    // Clear any leftover browser selection outside the canvas
    window.getSelection()?.removeAllRanges();
    clearHoverState();

    const anchorIdx = findGlyphIndexAtPoint(map, coords.bx, coords.by, { strict: true });
    if (anchorIdx < 0) {
      setSelectionResult(null);
      return;
    }

    isDraggingRef.current = true;
    const startClientX = e.clientX;
    const startClientY = e.clientY;
    let dragged = false;
    let latestSelection: GlyphSelectionResult | null = null;

    const handleWindowPointerMove = (moveEvt: PointerEvent) => {
      if (!isDraggingRef.current) return;
      const dist = Math.hypot(moveEvt.clientX - startClientX, moveEvt.clientY - startClientY);
      if (!dragged && dist < 3) return;
      dragged = true;

      const moveCoords = clientToBaseCoords(moveEvt.clientX, moveEvt.clientY);
      if (!moveCoords) return;

      const focusIdx = findGlyphIndexAtPoint(map, moveCoords.bx, moveCoords.by, { anchorIdx });
      if (focusIdx < 0) return;

      const built = buildSelectionFromRange(map, anchorIdx, focusIdx);
      latestSelection = built;
      setSelectionResult(built);
    };

    const handleWindowPointerUp = () => {
      isDraggingRef.current = false;
      window.removeEventListener('pointermove', handleWindowPointerMove);
      window.removeEventListener('pointerup', handleWindowPointerUp);
      window.removeEventListener('pointercancel', handleWindowPointerUp);

      if (!dragged) {
        setSelectionResult(null);
        return;
      }

      if (lookupMode !== 'selection' && !allowSelectionInHover) {
        return;
      }

      const finalRect = containerRef.current?.getBoundingClientRect();
      if (latestSelection && finalRect) {
        submitGlyphSelection(latestSelection, map, finalRect);
      }
    };

    window.addEventListener('pointermove', handleWindowPointerMove);
    window.addEventListener('pointerup', handleWindowPointerUp);
    window.addEventListener('pointercancel', handleWindowPointerUp);
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const map = glyphMapRef.current;
    const coords = clientToBaseCoords(e.clientX, e.clientY);
    if (!map || !coords) return;

    const word = findWordAtPoint(map, coords.bx, coords.by);
    if (!word) return;

    clearHoverState();
    const built = buildSelectionFromRange(map, word.startIdx, word.endIdx);
    if (!built) return;
    setSelectionResult(built);
    if (lookupMode === 'selection' || allowSelectionInHover) {
      submitGlyphSelection(built, map, coords.containerRect);
    }
  };

  const handleSurfaceMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (lookupMode !== 'hover') return;
    if (isDraggingRef.current || e.buttons !== 0 || selectionResult) return;

    const map = glyphMapRef.current;
    const coords = clientToBaseCoords(e.clientX, e.clientY);
    if (!map || !coords) {
      clearHoverState();
      return;
    }

    const hit = findWordAtPoint(map, coords.bx, coords.by);
    if (!hit) {
      clearHoverState();
      return;
    }

    setHoveredWord(hit);

    const hoverKey = `${hit.word.toLowerCase()}@${hit.startIdx}-${hit.endIdx}`;
    if (hoverKey === lastHoverKeyRef.current) return;

    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    lastHoverKeyRef.current = hoverKey;

    if (activeLookupWord && activeLookupWord.toLowerCase() === hit.word.toLowerCase()) {
      return;
    }

    const relMidY = (hit.top + hit.bottom) / 2 / map.pageHeight;
    const bestPara = findClosestParagraphByRelY(relMidY);
    const fallbackSurrounding = extractSurroundingTextFromGlyphs(map, hit.startIdx, hit.endIdx);
    const contextSentence = bestPara
      ? extractContextSentence(bestPara.text, hit.word)
      : extractContextSentence(fallbackSurrounding, hit.word);

    const triggerX =
      coords.containerRect.left +
      (((hit.left + hit.right) / 2) / map.pageWidth) * coords.containerRect.width;
    const triggerY =
      coords.containerRect.top + (hit.bottom / map.pageHeight) * coords.containerRect.height + 8;

    hoverTimerRef.current = window.setTimeout(() => {
      hoverTimerRef.current = null;
      onTextSelection({
        word: hit.word,
        contextSentence,
        pageNumber,
        paragraphId: bestPara?.id || '',
        x: triggerX,
        y: triggerY,
      });
    }, hoverDelayMs);
  };

  if (!isVisible) {
    return (
      <div
        id={`pdf-page-${pageNumber}`}
        data-page-number={pageNumber}
        className="relative mx-auto mb-5 sm:mb-8"
        style={{ width: dimensions.width }}
      >
        <div
          className="flex items-center justify-between mb-2 px-1 text-xs"
          style={{ color: 'var(--text-muted)' }}
        >
          <span className="font-mono-num">第 {pageNumber} 页</span>
        </div>
        <div
          data-pdf-surface="true"
          className="rounded-md border flex items-center justify-center text-xs font-mono-num"
          style={{
            width: dimensions.width,
            height: dimensions.height,
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-hairline)',
            color: 'var(--text-muted)',
          }}
        >
          第 {pageNumber} 页
        </div>
      </div>
    );
  }

  const mapPageW = glyphMapRef.current?.pageWidth || pageWidthBase;
  const mapPageH = glyphMapRef.current?.pageHeight || pageHeightBase;

  return (
    <div
      id={`pdf-page-${pageNumber}`}
      data-page-number={pageNumber}
      className="relative mx-auto mb-5 sm:mb-8 transition-shadow"
      style={{ width: dimensions.width }}
    >
      {/* Subtle archival page header */}
      <div
        className="flex items-center justify-between gap-2 mb-1.5 sm:mb-2 px-1 text-xs"
        style={{ color: 'var(--text-muted)' }}
      >
        <span className="font-mono-num shrink-0">第 {pageNumber} 页</span>
        <span className="hidden xl:inline truncate">
          {lookupMode === 'hover'
            ? allowSelectionInHover
              ? '悬停单词即译，拖选短语亦可弹窗 · 点击段落右侧图标可译单段'
              : '悬停单词即译（拖选仅用于选中复制，不弹窗） · 点击段落右侧图标可译单段'
            : '拖选或双击任意词语即译 · 点击段落右侧图标可译单段'}
        </span>
      </div>

      {/* Paper page surface (box-content keeps 1px border outside exact canvas pixel box) */}
      <div
        className="rounded-md border shadow-sm block box-content"
        style={{
          width: dimensions.width,
          height: dimensions.height,
          backgroundColor: 'var(--pdf-paper-bg)',
          borderColor: 'var(--border-hairline)',
        }}
      >
        <div
          ref={containerRef}
          data-pdf-surface="true"
          onPointerDown={handlePointerDown}
          onDoubleClick={handleDoubleClick}
          onMouseMove={handleSurfaceMouseMove}
          onMouseLeave={clearHoverState}
          className="relative overflow-visible select-none cursor-text"
          style={{
            width: dimensions.width,
            height: dimensions.height,
          }}
        >
          <canvas
            ref={canvasRef}
            className="block rounded-[5px] pointer-events-none"
            style={{ filter: 'var(--pdf-filter)' }}
          />

          {/* Paragraph subtle hover & jump-back highlight boxes */}
          <div className="pointer-events-none absolute inset-0">
            {paragraphs.map((p) => {
              const isActive = activeParagraphId === p.id;
              const isJumpHighlighted = highlightedParagraphId === p.id;
              const isHovered = hoveredParaId === p.id;
              const hasTrans = Boolean(translations[p.id]);
              return (
                <div
                  key={p.id}
                  id={`pdf-para-${p.id}`}
                  className={`absolute rounded transition-all duration-150 ${
                    isJumpHighlighted ? 'animate-jump-highlight' : ''
                  }`}
                  style={{
                    left: `${Math.max(1, p.bbox.x * 100 - 1.5)}%`,
                    top: `${Math.max(0.5, p.bbox.y * 100 - 0.5)}%`,
                    width: `${Math.min(98, p.bbox.width * 100 + 3)}%`,
                    height: `${Math.min(98, p.bbox.height * 100 + 1)}%`,
                    backgroundColor:
                      isActive || isHovered ? 'var(--highlight-bg)' : 'transparent',
                    outline: isActive
                      ? '1px solid var(--highlight-ring)'
                      : hasTrans && isHovered
                      ? '1px dashed var(--highlight-ring)'
                      : 'none',
                  }}
                />
              );
            })}
          </div>

          {/* Hover word visual cue in hover-translate mode (exact PDF glyph coordinates) */}
          {lookupMode === 'hover' && hoveredWord && (
            <div
              className="pointer-events-none absolute rounded-[2px] transition-opacity duration-75"
              style={{
                left: `${(hoveredWord.left / mapPageW) * 100}%`,
                top: `${(hoveredWord.top / mapPageH) * 100}%`,
                width: `${((hoveredWord.right - hoveredWord.left) / mapPageW) * 100}%`,
                height: `${((hoveredWord.bottom - hoveredWord.top) / mapPageH) * 100}%`,
                backgroundColor: 'var(--hover-word-bg)',
                borderBottom: '1.5px solid var(--hover-word-underline)',
              }}
            />
          )}

          {/* Pixel-exact drag / double-click selection highlights (100% locked to submitted glyph text) */}
          {selectionResult && selectionResult.rects.length > 0 && (
            <div className="pointer-events-none absolute inset-0">
              {selectionResult.rects.map((r, idx) => (
                <div
                  key={idx}
                  className="absolute rounded-[2px]"
                  style={{
                    left: `${(r.left / mapPageW) * 100}%`,
                    top: `${(r.top / mapPageH) * 100}%`,
                    width: `${(r.width / mapPageW) * 100}%`,
                    height: `${(r.height / mapPageH) * 100}%`,
                    backgroundColor: 'var(--selection-pdf-bg)',
                  }}
                />
              ))}
            </div>
          )}

          {/* Right-margin quick paragraph translate triggers */}
          <div className="pointer-events-none absolute inset-0">
            {paragraphs.map((p) => {
              const isTranslating = translatingIds.has(p.id);
              const isTranslated = Boolean(translations[p.id]);
              const isBtnVisible =
                hoveredParaId === p.id || activeParagraphId === p.id || isTranslating;

              return (
                <button
                  key={`btn-${p.id}`}
                  type="button"
                  title={isTranslated ? '已翻译（点击聚焦/重新查看）' : '一键翻译此段'}
                  onPointerDown={(e) => e.stopPropagation()}
                  onMouseEnter={() => setHoveredParaId(p.id)}
                  onMouseLeave={() => setHoveredParaId(null)}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelectParagraph(p.id);
                    if (!isTranslated) {
                      onTranslateParagraph(p);
                    }
                  }}
                  className="pointer-events-auto absolute right-2 flex items-center justify-center w-7 h-7 rounded-md border text-xs transition-all duration-150 cursor-pointer"
                  style={{
                    top: `${Math.max(1, p.bbox.y * 100)}%`,
                    opacity: isBtnVisible ? 1 : isTranslated ? 0.55 : 0.28,
                    backgroundColor: isTranslated
                      ? 'var(--accent-ink-soft)'
                      : 'var(--bg-elevated)',
                    borderColor: isTranslated
                      ? 'var(--accent-ink)'
                      : 'var(--border-strong)',
                    color: isTranslated
                      ? 'var(--accent-ink)'
                      : 'var(--accent-primary)',
                  }}
                >
                  {isTranslating ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Languages className="w-3.5 h-3.5" />
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};

export const PdfPageCanvas = React.memo(PdfPageCanvasInner);
