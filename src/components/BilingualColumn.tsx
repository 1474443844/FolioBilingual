import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Copy,
  Languages,
  Loader2,
  RefreshCw,
} from 'lucide-react';
import type { ParagraphBlock, ReaderViewMode, WordLookupMode } from '../types';
import { extractContextSentence } from '../lib/pdfEngine';
import { extractWordAtPoint } from '../lib/wordAtPoint';

interface BilingualColumnProps {
  mode: Extract<ReaderViewMode, 'split' | 'interleaved'>;
  pageCount: number;
  currentPage: number;
  paragraphs: ParagraphBlock[];
  extractedPages?: Set<number>;
  extractingPages?: Set<number>;
  translations: Record<string, string>;
  translatingIds: Set<string>;
  activeParagraphId: string | null;
  highlightedParagraphId: string | null;
  lookupMode: WordLookupMode;
  hoverDelayMs: number;
  allowSelectionInHover?: boolean;
  activeLookupWord?: string;
  scrollContainerRef?: React.RefObject<HTMLDivElement | null>;
  syncTarget?: { pageNumber: number; seq: number; instant?: boolean } | null;
  onNavigatePage?: (pageNumber: number) => void;
  onReextractPage?: (pageNumber: number) => void;
  onSelectParagraph: (paragraph: ParagraphBlock) => void;
  onTranslateParagraph: (paragraph: ParagraphBlock) => void;
  onTranslatePage: (pageNumber: number) => void;
  onTextSelection: (payload: {
    word: string;
    contextSentence: string;
    pageNumber: number;
    paragraphId: string;
    x: number;
    y: number;
  }) => void;
}

interface SplitSourceSnippetProps {
  paragraph: ParagraphBlock;
  expanded: boolean;
  onToggleExpand: (paragraphId: string) => void;
  lookupMode: WordLookupMode;
  hoveredIndicator: {
    paraId: string;
    left: number;
    top: number;
    width: number;
    height: number;
  } | null;
  onMouseDown: () => void;
  onMouseUp: () => void;
  onMouseMove: (e: React.MouseEvent<HTMLDivElement>) => void;
  onMouseLeave: () => void;
}

const SplitSourceSnippet: React.FC<SplitSourceSnippetProps> = ({
  paragraph,
  expanded,
  onToggleExpand,
  lookupMode,
  hoveredIndicator,
  onMouseDown,
  onMouseUp,
  onMouseMove,
  onMouseLeave,
}) => {
  const textRef = useRef<HTMLParagraphElement>(null);
  const [isOverflowing, setIsOverflowing] = useState(false);

  useEffect(() => {
    const el = textRef.current;
    if (!el || expanded) return;

    const measure = () => {
      if (!textRef.current) return;
      setIsOverflowing(textRef.current.scrollHeight > textRef.current.clientHeight + 1);
    };

    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [paragraph.text, expanded]);

  return (
    <div className="mb-2">
      <div
        onMouseDown={onMouseDown}
        onMouseUp={onMouseUp}
        onMouseMove={onMouseMove}
        onMouseLeave={onMouseLeave}
        className="relative flex items-start justify-between gap-2"
      >
        {lookupMode === 'hover' && hoveredIndicator?.paraId === paragraph.id && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute rounded-xs"
            style={{
              left: hoveredIndicator.left,
              top: hoveredIndicator.top,
              width: hoveredIndicator.width,
              height: hoveredIndicator.height,
              backgroundColor: 'var(--hover-word-bg)',
              borderBottom: '1.5px solid var(--hover-word-underline)',
            }}
          />
        )}
        <p
          ref={textRef}
          className={`font-serif-read text-xs leading-relaxed select-text min-w-0 flex-1 ${
            expanded ? '' : 'line-clamp-2'
          }`}
          style={{ color: expanded ? 'var(--text-secondary)' : 'var(--text-muted)' }}
        >
          {paragraph.text}
        </p>
        <span
          className="font-mono-num text-[11px] shrink-0"
          style={{ color: 'var(--text-muted)' }}
        >
          §{paragraph.indexOnPage + 1}
        </span>
      </div>

      {(isOverflowing || expanded) && (
        <div className="mt-1 flex justify-start">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleExpand(paragraph.id);
            }}
            className="inline-flex items-center gap-0.5 text-[11px] font-medium hover:underline cursor-pointer whitespace-nowrap"
            style={{ color: 'var(--accent-primary)' }}
          >
            {expanded ? (
              <>
                收起原文
                <ChevronUp className="w-3 h-3" />
              </>
            ) : (
              <>
                展开原文
                <ChevronDown className="w-3 h-3" />
              </>
            )}
          </button>
        </div>
      )}
    </div>
  );
};

export const BilingualColumn: React.FC<BilingualColumnProps> = ({
  mode,
  pageCount,
  currentPage,
  paragraphs,
  extractedPages,
  extractingPages,
  translations,
  translatingIds,
  activeParagraphId,
  highlightedParagraphId,
  lookupMode,
  hoverDelayMs,
  allowSelectionInHover = false,
  activeLookupWord,
  scrollContainerRef,
  syncTarget,
  onNavigatePage,
  onReextractPage,
  onSelectParagraph,
  onTranslateParagraph,
  onTranslatePage,
  onTextSelection,
}) => {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [expandedParaIds, setExpandedParaIds] = useState<Set<string>>(() => new Set());
  const hoverTimerRef = useRef<number | null>(null);

  const handleToggleExpandPara = useCallback((paragraphId: string) => {
    setExpandedParaIds((prev) => {
      const next = new Set(prev);
      if (next.has(paragraphId)) next.delete(paragraphId);
      else next.add(paragraphId);
      return next;
    });
  }, []);
  const lastHoverKeyRef = useRef<string>('');
  const isDraggingRef = useRef<boolean>(false);
  const [hoveredIndicator, setHoveredIndicator] = useState<{
    paraId: string;
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);

  // Index paragraphs by pageNumber once (O(N))
  const paragraphsByPage = useMemo(() => {
    const map = new Map<number, ParagraphBlock[]>();
    for (const p of paragraphs) {
      const list = map.get(p.pageNumber);
      if (list) list.push(p);
      else map.set(p.pageNumber, [p]);
    }
    return map;
  }, [paragraphs]);

  // For large PDFs (>15 pages), render a focused 3-page window around currentPage so DOM stays tiny and 60fps
  const isWindowed = pageCount > 15;
  const visiblePageNumbers = useMemo(() => {
    const safeTotal = Math.max(1, pageCount);
    const safeCurrent = Math.min(safeTotal, Math.max(1, currentPage));
    if (!isWindowed) {
      return Array.from({ length: safeTotal }, (_, i) => i + 1);
    }
    if (mode === 'split') {
      const start = Math.max(1, safeCurrent - 1);
      const end = Math.min(safeTotal, safeCurrent + 1);
      const nums: number[] = [];
      for (let p = start; p <= end; p++) nums.push(p);
      return nums;
    }
    // Interleaved mode: show 3 consecutive pages starting at currentPage
    const start = safeCurrent;
    const end = Math.min(safeTotal, safeCurrent + 2);
    const nums: number[] = [];
    for (let p = start; p <= end; p++) nums.push(p);
    return nums;
  }, [pageCount, currentPage, isWindowed, mode]);

  // Automatically follow the active PDF page inside the translation scroll container
  useEffect(() => {
    if (!syncTarget) return;
    const container = scrollContainerRef?.current;
    if (!container) return;

    const rafId = window.requestAnimationFrame(() => {
      const el = container.querySelector<HTMLElement>(
        `#bilingual-page-${syncTarget.pageNumber}`
      );
      if (!el) return;
      const containerRect = container.getBoundingClientRect();
      const elRect = el.getBoundingClientRect();
      const targetTop = Math.max(0, elRect.top - containerRect.top + container.scrollTop - 16);
      if (Math.abs(container.scrollTop - targetTop) < 6) return;
      container.scrollTo({
        top: targetTop,
        behavior: syncTarget.instant ? 'auto' : 'smooth',
      });
    });

    return () => window.cancelAnimationFrame(rafId);
  }, [syncTarget, scrollContainerRef]);

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((curr) => (curr === id ? null : curr)), 1500);
    } catch {
      // clipboard blocked
    }
  };

  const clearHover = useCallback(() => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    lastHoverKeyRef.current = '';
    setHoveredIndicator(null);
  }, []);

  useEffect(() => {
    if (lookupMode !== 'hover') {
      clearHover();
    }
    return () => {
      if (hoverTimerRef.current !== null) {
        window.clearTimeout(hoverTimerRef.current);
      }
    };
  }, [lookupMode, clearHover]);

  const handleSelectionInParagraph = (p: ParagraphBlock) => {
    isDraggingRef.current = false;
    if (lookupMode !== 'selection' && !allowSelectionInHover) {
      clearHover();
      return;
    }
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) return;
    const raw = sel.toString().replace(/\s+/g, ' ').trim();
    if (!raw || raw.length > 260) return;

    const range = sel.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    if (rect.width === 0) return;

    clearHover();
    onTextSelection({
      word: raw,
      contextSentence: extractContextSentence(p.text, raw),
      pageNumber: p.pageNumber,
      paragraphId: p.id,
      x: rect.left + rect.width / 2,
      y: rect.bottom + 8,
    });
  };

  const handleHoverInParagraph = (
    e: React.MouseEvent<HTMLDivElement>,
    p: ParagraphBlock
  ) => {
    if (lookupMode !== 'hover') return;
    if (isDraggingRef.current || e.buttons !== 0) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed) return;

    const container = e.currentTarget;
    const hit = extractWordAtPoint(e.clientX, e.clientY, container);
    if (!hit) {
      clearHover();
      return;
    }

    const containerRect = container.getBoundingClientRect();
    setHoveredIndicator({
      paraId: p.id,
      left: hit.rect.left - containerRect.left - 2,
      top: hit.rect.top - containerRect.top - 1,
      width: hit.rect.width + 4,
      height: hit.rect.height + 2,
    });

    const key = `${p.id}:${hit.word.toLowerCase()}@${Math.round(hit.rect.left / 4)},${Math.round(
      hit.rect.top / 4
    )}`;
    if (key === lastHoverKeyRef.current) return;

    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    lastHoverKeyRef.current = key;

    if (activeLookupWord && activeLookupWord.toLowerCase() === hit.word.toLowerCase()) {
      return;
    }

    const triggerX = hit.rect.left + hit.rect.width / 2;
    const triggerY = hit.rect.bottom + 8;
    hoverTimerRef.current = window.setTimeout(() => {
      hoverTimerRef.current = null;
      onTextSelection({
        word: hit.word,
        contextSentence: extractContextSentence(p.text, hit.word),
        pageNumber: p.pageNumber,
        paragraphId: p.id,
        x: triggerX,
        y: triggerY,
      });
    }, hoverDelayMs);
  };

  if (pageCount === 0 && paragraphs.length === 0) {
    return (
      <div
        className="py-16 text-center text-sm"
        style={{ color: 'var(--text-muted)' }}
      >
        当前文档未提取到可选文本段落（可能为纯扫描图片 PDF）。
      </div>
    );
  }

  const firstVisible = visiblePageNumbers[0] || 1;
  const lastVisible = visiblePageNumbers[visiblePageNumbers.length - 1] || firstVisible;

  const renderWindowPager = () => {
    if (!isWindowed || !onNavigatePage) return null;
    const step = mode === 'interleaved' ? 3 : 1;
    const prevTarget = Math.max(1, currentPage - step);
    const nextTarget = Math.min(pageCount, currentPage + step);
    return (
      <div
        className="flex items-center justify-between gap-3 px-3.5 py-2 rounded-lg border text-xs"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-hairline)',
          color: 'var(--text-secondary)',
        }}
      >
        <span className="font-mono-num">
          {firstVisible === lastVisible
            ? `第 ${firstVisible} 页`
            : `第 ${firstVisible}–${lastVisible} 页`}{' '}
          / 共 {pageCount} 页（按需加载）
        </span>
        <div className="inline-flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            disabled={currentPage <= 1}
            onClick={() => onNavigatePage(prevTarget)}
            className="inline-flex items-center gap-0.5 px-2 py-1 rounded border cursor-pointer disabled:opacity-35 whitespace-nowrap"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-hairline)',
              color: 'var(--text-primary)',
            }}
          >
            <ChevronLeft className="w-3.5 h-3.5" />
            上一页
          </button>
          <button
            type="button"
            disabled={lastVisible >= pageCount}
            onClick={() => onNavigatePage(nextTarget)}
            className="inline-flex items-center gap-0.5 px-2 py-1 rounded border cursor-pointer disabled:opacity-35 whitespace-nowrap"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-hairline)',
              color: 'var(--text-primary)',
            }}
          >
            下一页
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    );
  };

  return (
    <div
      className={
        mode === 'interleaved'
          ? 'max-w-3xl mx-auto px-3.5 sm:px-6 py-5 sm:py-8 space-y-6 sm:space-y-8'
          : 'px-3 sm:px-5 py-4 sm:py-6 space-y-5 sm:space-y-6'
      }
    >
      {renderWindowPager()}

      {visiblePageNumbers.map((pageNumber) => {
        const pageParagraphs = paragraphsByPage.get(pageNumber) || [];
        const isPageExtracted = !extractedPages || extractedPages.has(pageNumber);
        const isPageExtracting = Boolean(extractingPages?.has(pageNumber)) || !isPageExtracted;
        const translatedInPage = pageParagraphs.filter((p) => Boolean(translations[p.id])).length;
        const allTranslated =
          pageParagraphs.length > 0 && translatedInPage === pageParagraphs.length;
        const isCurrentSyncedPage = mode === 'split' && pageNumber === currentPage;

        return (
          <section
            key={pageNumber}
            id={`bilingual-page-${pageNumber}`}
            className="space-y-3.5 sm:space-y-4"
          >
            {/* Editorial page header divider */}
            <div
              className="flex items-center justify-between gap-3 pb-2 border-b"
              style={{
                borderColor: isCurrentSyncedPage
                  ? 'var(--accent-primary)'
                  : 'var(--border-hairline)',
              }}
            >
              <div
                className="flex items-center gap-2 text-xs min-w-0"
                style={{ color: 'var(--text-muted)' }}
              >
                <span
                  className="font-mono-num font-semibold shrink-0"
                  style={{
                    color: isCurrentSyncedPage
                      ? 'var(--accent-primary)'
                      : 'var(--text-primary)',
                  }}
                >
                  第 {pageNumber} 页
                </span>
                <span aria-hidden="true">·</span>
                {isPageExtracting ? (
                  <span className="inline-flex items-center gap-1.5 truncate">
                    <Loader2 className="w-3 h-3 animate-spin shrink-0" style={{ color: 'var(--accent-primary)' }} />
                    正在解析文本段落…
                  </span>
                ) : (
                  <span className="font-mono-num truncate">
                    已译 {translatedInPage} / {pageParagraphs.length} 段
                  </span>
                )}
              </div>

              {!isPageExtracting && pageParagraphs.length > 0 && !allTranslated && (
                <button
                  type="button"
                  onClick={() => onTranslatePage(pageNumber)}
                  className="inline-flex items-center gap-1.5 text-xs font-medium hover:underline cursor-pointer whitespace-nowrap shrink-0"
                  style={{ color: 'var(--accent-primary)' }}
                >
                  <Languages className="w-3.5 h-3.5" />
                  翻译本页
                </button>
              )}
            </div>

            {/* Paragraphs */}
            {isPageExtracting ? (
              <div
                className="rounded-lg p-5 border space-y-2.5"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-hairline)',
                }}
              >
                <div
                  className="h-3.5 rounded w-3/4 animate-pulse"
                  style={{ backgroundColor: 'var(--bg-subtle)' }}
                />
                <div
                  className="h-3.5 rounded w-11/12 animate-pulse"
                  style={{ backgroundColor: 'var(--bg-subtle)' }}
                />
                <div
                  className="h-3.5 rounded w-2/3 animate-pulse"
                  style={{ backgroundColor: 'var(--bg-subtle)' }}
                />
              </div>
            ) : pageParagraphs.length === 0 ? (
              <div
                className="rounded-lg p-4 border text-xs flex items-center justify-between gap-3 flex-wrap"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--text-muted)',
                }}
              >
                <span>本页无可提取文本（可能为空白页、封面图或纯扫描图像）。</span>
                {onReextractPage && (
                  <button
                    type="button"
                    onClick={() => onReextractPage(pageNumber)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-xs font-medium cursor-pointer shrink-0 transition-colors"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: 'var(--border-strong)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    <RefreshCw className="w-3 h-3" />
                    重新解析本页
                  </button>
                )}
              </div>
            ) : (
            <div className="space-y-5">
              {pageParagraphs.map((p) => {
                const trans = translations[p.id];
                const isTranslating = translatingIds.has(p.id);
                const isActive = activeParagraphId === p.id;
                const isJumpHighlighted = highlightedParagraphId === p.id;

                return (
                  <article
                    key={p.id}
                    id={`bilingual-para-${p.id}`}
                    title={mode === 'split' ? '点击定位至左侧 PDF 对应段落' : undefined}
                    onClick={() => {
                      const selectedText = window.getSelection()?.toString().trim();
                      if (selectedText) return;
                      onSelectParagraph(p);
                    }}
                    className={`group rounded-lg p-4 border transition-colors duration-150 ${
                      mode === 'split' ? 'cursor-pointer' : ''
                    } ${isJumpHighlighted ? 'animate-jump-highlight' : ''}`}
                    style={{
                      backgroundColor: isActive
                        ? 'var(--bg-elevated)'
                        : mode === 'interleaved'
                        ? 'var(--bg-elevated)'
                        : 'var(--bg-surface)',
                      borderColor: isActive
                        ? 'var(--accent-primary)'
                        : 'var(--border-hairline)',
                    }}
                  >
                    {/* Source text shown in interleaved view, OR compact source snippet in split view */}
                    {mode === 'interleaved' ? (
                      <div
                        onMouseDown={() => {
                          isDraggingRef.current = true;
                          clearHover();
                        }}
                        onMouseUp={() => handleSelectionInParagraph(p)}
                        onMouseMove={(e) => handleHoverInParagraph(e, p)}
                        onMouseLeave={clearHover}
                        className={`relative font-serif-read select-text ${
                          p.isHeading
                            ? 'text-lg font-semibold leading-snug mb-2.5'
                            : 'text-[16px] leading-[1.8] mb-3.5'
                        }`}
                        style={{ color: 'var(--text-primary)' }}
                      >
                        {lookupMode === 'hover' && hoveredIndicator?.paraId === p.id && (
                          <span
                            aria-hidden="true"
                            className="pointer-events-none absolute rounded-xs"
                            style={{
                              left: hoveredIndicator.left,
                              top: hoveredIndicator.top,
                              width: hoveredIndicator.width,
                              height: hoveredIndicator.height,
                              backgroundColor: 'var(--hover-word-bg)',
                              borderBottom: '1.5px solid var(--hover-word-underline)',
                            }}
                          />
                        )}
                        {p.text}
                      </div>
                    ) : (
                      <SplitSourceSnippet
                        paragraph={p}
                        expanded={expandedParaIds.has(p.id)}
                        onToggleExpand={handleToggleExpandPara}
                        lookupMode={lookupMode}
                        hoveredIndicator={hoveredIndicator}
                        onMouseDown={() => {
                          isDraggingRef.current = true;
                          clearHover();
                        }}
                        onMouseUp={() => handleSelectionInParagraph(p)}
                        onMouseMove={(e) => handleHoverInParagraph(e, p)}
                        onMouseLeave={clearHover}
                      />
                    )}

                    {/* Translation block */}
                    {isTranslating ? (
                      <div className="space-y-2 py-1" aria-busy="true">
                        <div className="flex items-center gap-2 text-xs" style={{ color: 'var(--accent-primary)' }}>
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          <span>正在翻译本段…</span>
                        </div>
                        <div
                          className="h-3.5 rounded w-11/12 animate-pulse"
                          style={{ backgroundColor: 'var(--bg-subtle)' }}
                        />
                        <div
                          className="h-3.5 rounded w-4/5 animate-pulse"
                          style={{ backgroundColor: 'var(--bg-subtle)' }}
                        />
                      </div>
                    ) : trans ? (
                      <div
                        className={
                          mode === 'interleaved'
                            ? 'pt-3 border-t'
                            : 'pt-2 border-t'
                        }
                        style={{ borderColor: 'var(--border-hairline)' }}
                      >
                        <p
                          className={
                            p.isHeading
                              ? 'text-[15px] font-semibold leading-snug'
                              : 'text-[15px] leading-[1.8]'
                          }
                          style={{
                            color:
                              mode === 'interleaved'
                                ? 'var(--text-secondary)'
                                : 'var(--text-primary)',
                          }}
                        >
                          {trans}
                        </p>
                        <div className="mt-2.5 flex items-center justify-end gap-3 opacity-100 md:opacity-0 md:group-hover:opacity-100 focus-within:opacity-100 transition-opacity duration-150">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleCopy(p.id, trans);
                            }}
                            className="inline-flex items-center gap-1 text-xs cursor-pointer hover:underline"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            {copiedId === p.id ? (
                              <>
                                <Check className="w-3.5 h-3.5" style={{ color: 'var(--accent-ink)' }} />
                                已复制
                              </>
                            ) : (
                              <>
                                <Copy className="w-3.5 h-3.5" />
                                复制译文
                              </>
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onTranslateParagraph(p);
                            }}
                            className="inline-flex items-center gap-1 text-xs cursor-pointer hover:underline"
                            style={{ color: 'var(--text-muted)' }}
                          >
                            <RefreshCw className="w-3.5 h-3.5" />
                            重新翻译
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div
                        className="flex items-center justify-between pt-2.5 border-t"
                        style={{ borderColor: 'var(--border-hairline)' }}
                      >
                        <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                          尚未翻译
                        </span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onTranslateParagraph(p);
                          }}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium border transition-colors cursor-pointer whitespace-nowrap shrink-0"
                          style={{
                            borderColor: 'var(--border-strong)',
                            color: 'var(--accent-primary)',
                            backgroundColor: 'var(--bg-elevated)',
                          }}
                        >
                          <Languages className="w-3.5 h-3.5" />
                          翻译此段
                        </button>
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
            )}
          </section>
        );
      })}

      {mode === 'interleaved' && renderWindowPager()}
    </div>
  );
};
