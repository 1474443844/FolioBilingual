import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ParagraphBlock, WordLookupMode } from '../types';
import type { PdfDocumentProxy } from '../lib/pdfEngine';
import { PdfPageCanvas } from './PdfPageCanvas';

export interface PdfJumpRequest {
  pageNumber: number;
  seq: number;
  paragraphId?: string;
  bbox?: ParagraphBlock['bbox'];
}

interface VirtualizedPdfViewerProps {
  docId: string;
  pdfDoc: PdfDocumentProxy;
  initialPage?: number;
  scale: number;
  fitWidth: boolean;
  paragraphs: ParagraphBlock[];
  translations: Record<string, string>;
  translatingIds: Set<string>;
  activeParagraphId: string | null;
  highlightedParagraphId: string | null;
  lookupMode: WordLookupMode;
  hoverDelayMs: number;
  allowSelectionInHover?: boolean;
  activeLookupWord?: string;
  jumpRequest: PdfJumpRequest | null;
  onEffectiveScaleChange?: (effectiveScale: number) => void;
  onZoomChange?: (nextScale: number) => void;
  onCurrentPageChange: (pageNumber: number) => void;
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

const EMPTY_PARAGRAPHS: ParagraphBlock[] = [];

export const VirtualizedPdfViewer: React.FC<VirtualizedPdfViewerProps> = ({
  docId,
  pdfDoc,
  initialPage = 1,
  scale,
  fitWidth,
  paragraphs,
  translations,
  translatingIds,
  activeParagraphId,
  highlightedParagraphId,
  lookupMode,
  hoverDelayMs,
  allowSelectionInHover = false,
  activeLookupWord,
  jumpRequest,
  onEffectiveScaleChange,
  onZoomChange,
  onCurrentPageChange,
  onSelectParagraph,
  onTranslateParagraph,
  onTextSelection,
}) => {
  const scrollRef = useRef<HTMLDivElement>(null);
  const initialPageRef = useRef<number>(initialPage);
  initialPageRef.current = initialPage;
  const clampedInitialPage = Math.min(pdfDoc.numPages, Math.max(1, initialPage || 1));

  const currentPageRef = useRef<number>(clampedInitialPage);
  const scrollRafRef = useRef<number | null>(null);
  const ignoreScrollUntilRef = useRef<number>(0);
  const pendingInitialRestoreRef = useRef<number | null>(
    clampedInitialPage > 1 ? clampedInitialPage : null
  );
  const targetScaleRef = useRef<number>(scale);
  const pendingZoomAnchorRef = useRef<{
    fromScale: number;
    pointerX: number;
    pointerY: number;
    contentX: number;
    contentY: number;
  } | null>(null);

  const [containerWidth, setContainerWidth] = useState<number>(680);
  const [basePageSize, setBasePageSize] = useState<{ width: number; height: number }>({
    width: 595,
    height: 842,
  });
  const [visiblePages, setVisiblePages] = useState<Set<number>>(() => {
    const set = new Set<number>();
    for (
      let p = Math.max(1, clampedInitialPage - 1);
      p <= Math.min(pdfDoc.numPages, clampedInitialPage + 2);
      p++
    ) {
      set.add(p);
    }
    return set;
  });
  const [pinnedPage, setPinnedPage] = useState<number>(clampedInitialPage);

  // Measure scroll pane width so PDF pages auto-fit cleanly on small, medium, and large screens
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    const updateWidth = () => {
      const nextWidth = el.clientWidth;
      if (nextWidth > 0) {
        setContainerWidth((prev) => (Math.abs(prev - nextWidth) > 2 ? nextWidth : prev));
      }
    };
    updateWidth();

    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(updateWidth);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Measure Page 1 unscaled dimensions once per PDF and restore saved reading page
  useEffect(() => {
    let cancelled = false;
    const startPage = Math.min(pdfDoc.numPages, Math.max(1, initialPageRef.current || 1));
    currentPageRef.current = startPage;
    setPinnedPage(startPage);

    const initialSet = new Set<number>();
    for (
      let p = Math.max(1, startPage - 1);
      p <= Math.min(pdfDoc.numPages, startPage + 2);
      p++
    ) {
      initialSet.add(p);
    }
    setVisiblePages(initialSet);

    if (startPage > 1) {
      pendingInitialRestoreRef.current = startPage;
      ignoreScrollUntilRef.current = Date.now() + 400;
    } else {
      pendingInitialRestoreRef.current = null;
      if (scrollRef.current) {
        scrollRef.current.scrollTop = 0;
      }
    }

    void pdfDoc
      .getPage(1)
      .then((page) => {
        if (cancelled) return;
        const vp = page.getViewport({ scale: 1 });
        setBasePageSize({ width: vp.width, height: vp.height });
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [pdfDoc, docId]);

  // Compute responsive effective scale (auto-fits pane width by default, respects manual zoom)
  const effectiveScale = useMemo(() => {
    if (!fitWidth) {
      return Math.min(2.5, Math.max(0.45, scale));
    }
    const horizontalPad = containerWidth < 640 ? 20 : 36;
    const available = Math.max(240, containerWidth - horizontalPad);
    const computed = available / Math.max(200, basePageSize.width);
    return Number(Math.min(1.22, Math.max(0.42, computed)).toFixed(3));
  }, [fitWidth, scale, containerWidth, basePageSize.width]);

  targetScaleRef.current = effectiveScale;

  useEffect(() => {
    onEffectiveScaleChange?.(effectiveScale);
  }, [effectiveScale, onEffectiveScaleChange]);

  // Preserve focal point under cursor when zooming via Ctrl/Cmd + Wheel
  useLayoutEffect(() => {
    const anchor = pendingZoomAnchorRef.current;
    const root = scrollRef.current;
    if (!anchor || !root || anchor.fromScale <= 0) return;
    if (Math.abs(effectiveScale - anchor.fromScale) < 0.001) return;

    pendingZoomAnchorRef.current = null;
    const ratio = effectiveScale / anchor.fromScale;
    ignoreScrollUntilRef.current = Date.now() + 140;
    root.scrollLeft = Math.max(0, anchor.contentX * ratio - anchor.pointerX);
    root.scrollTop = Math.max(0, anchor.contentY * ratio - anchor.pointerY);
  }, [effectiveScale]);

  // Intercept Ctrl/Cmd + Wheel (and trackpad pinch) on the PDF viewer to zoom only PDF pages
  useEffect(() => {
    const root = scrollRef.current;
    if (!root || !onZoomChange) return;

    const handleWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      e.stopPropagation();

      if (e.deltaY === 0) return;
      const pixelDelta =
        e.deltaMode === 1
          ? e.deltaY * 16
          : e.deltaMode === 2
          ? e.deltaY * 100
          : e.deltaY;

      // Discrete mouse wheel ticks step by 10%; fine trackpad pinches scale smoothly
      const deltaScale =
        Math.abs(pixelDelta) >= 40
          ? pixelDelta < 0
            ? 0.1
            : -0.1
          : Math.max(-0.12, Math.min(0.12, -pixelDelta * 0.005));

      const currentScale = targetScaleRef.current;
      const nextScale = Number(
        Math.min(2.5, Math.max(0.45, currentScale + deltaScale)).toFixed(2)
      );
      if (Math.abs(nextScale - currentScale) < 0.005) return;

      const rect = root.getBoundingClientRect();
      const pointerX = e.clientX - rect.left;
      const pointerY = e.clientY - rect.top;
      pendingZoomAnchorRef.current = {
        fromScale: currentScale,
        pointerX,
        pointerY,
        contentX: root.scrollLeft + pointerX,
        contentY: root.scrollTop + pointerY,
      };
      targetScaleRef.current = nextScale;
      onZoomChange(nextScale);
    };

    root.addEventListener('wheel', handleWheel, { passive: false });
    return () => {
      root.removeEventListener('wheel', handleWheel);
    };
  }, [onZoomChange]);

  // Index paragraphs by pageNumber once (O(N) instead of O(Pages * N))
  const paragraphsByPage = useMemo(() => {
    const map = new Map<number, ParagraphBlock[]>();
    for (const p of paragraphs) {
      const list = map.get(p.pageNumber);
      if (list) list.push(p);
      else map.set(p.pageNumber, [p]);
    }
    return map;
  }, [paragraphs]);

  // Scroll to restored initialPage once page dimensions & layout settle
  useEffect(() => {
    const target = pendingInitialRestoreRef.current;
    if (!target || target <= 1) return;
    const root = scrollRef.current;
    if (!root || root.clientHeight === 0) return;

    const rafId = window.requestAnimationFrame(() => {
      const el = document.getElementById(`pdf-page-${target}`);
      if (!el || !scrollRef.current || scrollRef.current.clientHeight === 0) return;
      const rootRect = scrollRef.current.getBoundingClientRect();
      const elRect = el.getBoundingClientRect();
      const targetTop = Math.max(0, elRect.top - rootRect.top + scrollRef.current.scrollTop - 16);
      ignoreScrollUntilRef.current = Date.now() + 260;
      scrollRef.current.scrollTop = targetTop;
      pendingInitialRestoreRef.current = null;
    });

    return () => window.cancelAnimationFrame(rafId);
  }, [pdfDoc, docId, basePageSize.height, effectiveScale]);

  // Observe all page slots with a single IntersectionObserver (1.5-screen vertical buffer)
  useEffect(() => {
    const root = scrollRef.current;
    if (!root) return;

    const observer = new IntersectionObserver(
      (entries) => {
        // Ignore observer callbacks while the reader workspace is hidden (CSS display: none)
        if (root.clientHeight === 0 || root.clientWidth === 0) return;

        setVisiblePages((prev) => {
          let changed = false;
          const next = new Set(prev);
          for (const entry of entries) {
            const pageAttr = (entry.target as HTMLElement).dataset.pageNumber;
            const pageNum = Number(pageAttr);
            if (!pageNum) continue;
            if (entry.isIntersecting) {
              if (!next.has(pageNum)) {
                next.add(pageNum);
                changed = true;
              }
            } else {
              if (next.has(pageNum)) {
                next.delete(pageNum);
                changed = true;
              }
            }
          }
          return changed ? next : prev;
        });
      },
      {
        root,
        rootMargin: '850px 0px',
        threshold: 0,
      }
    );

    const nodes = root.querySelectorAll<HTMLElement>('[data-page-number]');
    nodes.forEach((node) => observer.observe(node));

    return () => {
      observer.disconnect();
    };
  }, [pdfDoc, docId]);

  // Track active reading page accurately during scroll via bounding rects relative to scrollRef
  useEffect(() => {
    const root = scrollRef.current;
    if (!root) return;

    const updateActivePage = () => {
      scrollRafRef.current = null;
      if (root.clientHeight === 0 || root.clientWidth === 0) return;
      if (Date.now() < ignoreScrollUntilRef.current) return;

      const pageStep = basePageSize.height * effectiveScale + 48;
      if (pageStep <= 0) return;

      // Fast O(1) estimate first, then refine against real getBoundingClientRect() around estimate
      const estimated = Math.min(
        pdfDoc.numPages,
        Math.max(1, Math.floor((root.scrollTop + root.clientHeight * 0.25) / pageStep) + 1)
      );

      const rootRect = root.getBoundingClientRect();
      const anchorY = rootRect.top + rootRect.height * 0.28;

      let bestPage = estimated;
      let bestScore = Infinity;

      const minCandidate = Math.max(1, estimated - 4);
      const maxCandidate = Math.min(pdfDoc.numPages, estimated + 4);

      for (let p = minCandidate; p <= maxCandidate; p++) {
        const el = document.getElementById(`pdf-page-${p}`);
        if (!el) continue;
        const rect = el.getBoundingClientRect();

        // If the reading anchor line lies directly inside this page, pick it immediately
        if (rect.top <= anchorY && rect.bottom >= anchorY) {
          bestPage = p;
          bestScore = 0;
          break;
        }

        const pageCenter = rect.top + rect.height * 0.35;
        const dist = Math.abs(pageCenter - anchorY);
        if (dist < bestScore) {
          bestScore = dist;
          bestPage = p;
        }
      }

      if (bestPage !== currentPageRef.current) {
        currentPageRef.current = bestPage;
        setPinnedPage(bestPage);
        onCurrentPageChange(bestPage);
      }
    };

    const onScroll = () => {
      if (scrollRafRef.current !== null) return;
      scrollRafRef.current = window.requestAnimationFrame(updateActivePage);
    };

    root.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      root.removeEventListener('scroll', onScroll);
      if (scrollRafRef.current !== null) {
        window.cancelAnimationFrame(scrollRafRef.current);
      }
    };
  }, [pdfDoc.numPages, basePageSize.height, effectiveScale, onCurrentPageChange]);

  // Handle programmatic page or paragraph jump strictly inside scrollRef (never scrolls outer window)
  useEffect(() => {
    if (!jumpRequest) return;
    const root = scrollRef.current;
    if (!root) return;

    const target = Math.min(pdfDoc.numPages, Math.max(1, jumpRequest.pageNumber));
    const distance = Math.abs(target - currentPageRef.current);
    pendingInitialRestoreRef.current = null;
    currentPageRef.current = target;
    setPinnedPage(target);
    setVisiblePages((prev) => {
      const next = new Set(prev);
      for (let p = Math.max(1, target - 1); p <= Math.min(pdfDoc.numPages, target + 1); p++) {
        next.add(p);
      }
      return next;
    });

    const scrollToTarget = (behavior: ScrollBehavior): boolean => {
      const rootRect = root.getBoundingClientRect();

      // 1. Exact rendered paragraph highlight element (pixel-accurate on rendered pages)
      if (jumpRequest.paragraphId) {
        const paraEl = document.getElementById(`pdf-para-${jumpRequest.paragraphId}`);
        if (paraEl) {
          const paraRect = paraEl.getBoundingClientRect();
          const topPad =
            paraRect.height < root.clientHeight * 0.55
              ? Math.max(24, (root.clientHeight - paraRect.height) * 0.35)
              : 28;
          const targetTop = Math.max(
            0,
            paraRect.top - rootRect.top + root.scrollTop - topPad
          );
          let targetLeft: number | undefined;
          if (root.scrollWidth > root.clientWidth + 4) {
            if (paraRect.left < rootRect.left + 12 || paraRect.right > rootRect.right - 12) {
              targetLeft = Math.max(0, paraRect.left - rootRect.left + root.scrollLeft - 24);
            }
          }
          root.scrollTo({
            top: targetTop,
            ...(targetLeft !== undefined ? { left: targetLeft } : {}),
            behavior,
          });
          return true;
        }
      }

      // 2. Page container + normalized bbox fallback (works immediately even on not-yet-rendered pages)
      const pageEl = document.getElementById(`pdf-page-${target}`);
      if (!pageEl) return false;

      if (jumpRequest.bbox) {
        const surfaceEl =
          pageEl.querySelector<HTMLElement>('[data-pdf-surface="true"]') || pageEl;
        const surfaceRect = surfaceEl.getBoundingClientRect();
        const paraTopOffset = jumpRequest.bbox.y * surfaceRect.height;
        const paraHeight = jumpRequest.bbox.height * surfaceRect.height;
        const topPad =
          paraHeight < root.clientHeight * 0.55
            ? Math.max(24, (root.clientHeight - paraHeight) * 0.35)
            : 28;
        const targetTop = Math.max(
          0,
          surfaceRect.top - rootRect.top + root.scrollTop + paraTopOffset - topPad
        );
        let targetLeft: number | undefined;
        if (root.scrollWidth > root.clientWidth + 4) {
          const paraLeft = surfaceRect.left + jumpRequest.bbox.x * surfaceRect.width;
          const paraRight = paraLeft + jumpRequest.bbox.width * surfaceRect.width;
          if (paraLeft < rootRect.left + 12 || paraRight > rootRect.right - 12) {
            targetLeft = Math.max(0, paraLeft - rootRect.left + root.scrollLeft - 24);
          }
        }
        root.scrollTo({
          top: targetTop,
          ...(targetLeft !== undefined ? { left: targetLeft } : {}),
          behavior,
        });
        return false;
      }

      const pageRect = pageEl.getBoundingClientRect();
      const targetTop = Math.max(0, pageRect.top - rootRect.top + root.scrollTop - 16);
      root.scrollTo({
        top: targetTop,
        behavior,
      });
      return true;
    };

    const isFar = distance > 8;
    ignoreScrollUntilRef.current = Date.now() + (isFar ? 220 : 480);
    const hitExactDom = scrollToTarget(isFar ? 'auto' : 'smooth');

    // If the target page was virtualized/unrendered at click time, refine onto the exact paragraph once mounted
    let refineTimer: number | null = null;
    if (!hitExactDom && jumpRequest.paragraphId) {
      refineTimer = window.setTimeout(() => {
        ignoreScrollUntilRef.current = Date.now() + 260;
        scrollToTarget('smooth');
      }, 140);
    }

    return () => {
      if (refineTimer !== null) {
        window.clearTimeout(refineTimer);
      }
    };
  }, [jumpRequest, pdfDoc.numPages]);

  const pageNumbers = useMemo(
    () => Array.from({ length: pdfDoc.numPages }, (_, i) => i + 1),
    [pdfDoc.numPages]
  );

  return (
    <div
      ref={scrollRef}
      className="relative h-full w-full overflow-y-auto overflow-x-auto px-2.5 sm:px-4 py-4 sm:py-6"
    >
      {pageNumbers.map((pageNum) => {
        const isVisible =
          visiblePages.has(pageNum) || Math.abs(pageNum - pinnedPage) <= 1;
        return (
          <PdfPageCanvas
            key={`${docId}-${pageNum}`}
            pdfDoc={pdfDoc}
            pageNumber={pageNum}
            scale={effectiveScale}
            isVisible={isVisible}
            estimatedWidth={basePageSize.width}
            estimatedHeight={basePageSize.height}
            paragraphs={paragraphsByPage.get(pageNum) || EMPTY_PARAGRAPHS}
            translations={translations}
            translatingIds={translatingIds}
            activeParagraphId={activeParagraphId}
            highlightedParagraphId={highlightedParagraphId}
            lookupMode={lookupMode}
            hoverDelayMs={hoverDelayMs}
            allowSelectionInHover={allowSelectionInHover}
            activeLookupWord={activeLookupWord}
            onSelectParagraph={onSelectParagraph}
            onTranslateParagraph={onTranslateParagraph}
            onTextSelection={onTextSelection}
          />
        );
      })}
    </div>
  );
};
