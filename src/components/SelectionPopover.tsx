import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Bookmark,
  BookmarkCheck,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Loader2,
  RotateCcw,
  Sparkles,
  Tag,
  Volume2,
  X,
} from 'lucide-react';
import type {
  SelectionPopoverState,
  VocabItem,
  WordFormItem,
  WordLookupEngine,
} from '../types';
import { playPronunciation } from '../lib/pronunciation';
import { copyTextToClipboard } from '../lib/clipboard';

interface SelectionPopoverProps {
  state: SelectionPopoverState;
  existingVocab: VocabItem | undefined;
  existingLemmaVocab?: VocabItem | undefined;
  lookupEngine: WordLookupEngine;
  onClose: () => void;
  onRetry: () => void;
  onAnalyzeContext: () => void;
  onEnrichDictionary: () => void;
  onInspectWord: (word: string) => void;
  onReturnToOrigin: () => void;
  onSaveVocab: (tags: string[], options?: { preferLemma?: boolean }) => void;
}

function isMatchingFormValue(formValue: string, targetWord: string): boolean {
  const target = targetWord.trim().toLowerCase();
  if (!target) return false;
  const normalized = formValue.trim().toLowerCase();
  if (normalized === target) return true;
  const parts = normalized
    .split(/[/,，或]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  return parts.includes(target);
}

function extractInspectableToken(formValue: string): string | null {
  const first = formValue
    .split(/[/,，或]+/)
    .map((p) => p.trim())
    .find(Boolean);
  if (!first) return null;
  // Multi-word comparative/superlative forms like "more interested" are display-only
  if (!/^[a-zA-Z][a-zA-Z'-]{0,40}$/.test(first)) return null;
  return first;
}

const VIEWPORT_MARGIN = 12;
const ANCHOR_WORD_HEIGHT = 28;

function computePopoverPosition(
  anchorX: number,
  anchorY: number,
  cardWidth: number,
  cardHeight: number,
  vw: number,
  vh: number
): { left: number; top: number; maxHeight: number } {
  const maxHeight = Math.min(560, Math.max(220, vh - VIEWPORT_MARGIN * 2));
  const effectiveHeight = Math.min(Math.max(cardHeight, 120), maxHeight);
  const effectiveWidth = Math.min(
    Math.max(cardWidth, 260),
    Math.max(260, vw - VIEWPORT_MARGIN * 2)
  );

  const maxLeft = Math.max(VIEWPORT_MARGIN, vw - effectiveWidth - VIEWPORT_MARGIN);
  const left = Math.min(Math.max(VIEWPORT_MARGIN, anchorX - effectiveWidth / 2), maxLeft);

  const spaceBelow = vh - VIEWPORT_MARGIN - anchorY;
  const anchorTopY = Math.max(VIEWPORT_MARGIN, anchorY - ANCHOR_WORD_HEIGHT);
  const spaceAbove = anchorTopY - VIEWPORT_MARGIN;

  let rawTop: number;
  if (spaceBelow >= effectiveHeight) {
    rawTop = anchorY;
  } else if (spaceAbove >= effectiveHeight) {
    rawTop = anchorTopY - effectiveHeight;
  } else if (spaceAbove > spaceBelow) {
    rawTop = anchorTopY - effectiveHeight;
  } else {
    rawTop = anchorY;
  }

  const maxTop = Math.max(VIEWPORT_MARGIN, vh - VIEWPORT_MARGIN - effectiveHeight);
  const top = Math.min(Math.max(VIEWPORT_MARGIN, rawTop), maxTop);

  return {
    left: Math.round(left),
    top: Math.round(top),
    maxHeight: Math.round(maxHeight),
  };
}

export const SelectionPopover: React.FC<SelectionPopoverProps> = ({
  state,
  existingVocab,
  existingLemmaVocab,
  lookupEngine,
  onClose,
  onRetry,
  onAnalyzeContext,
  onEnrichDictionary,
  onInspectWord,
  onReturnToOrigin,
  onSaveVocab,
}) => {
  const popoverRef = useRef<HTMLDivElement>(null);
  const [tagInput, setTagInput] = useState(
    existingVocab?.tags?.join(', ') || existingLemmaVocab?.tags?.join(', ') || ''
  );
  const [savedTarget, setSavedTarget] = useState<'word' | 'lemma' | null>(null);
  const [showAllSenses, setShowAllSenses] = useState(false);
  const [showLemmaParadigm, setShowLemmaParadigm] = useState(false);
  const [copiedWord, setCopiedWord] = useState(false);

  useEffect(() => {
    setTagInput(
      existingVocab?.tags?.join(', ') || existingLemmaVocab?.tags?.join(', ') || ''
    );
    setSavedTarget(null);
    setShowAllSenses(false);
    setShowLemmaParadigm(false);
    setCopiedWord(false);
  }, [state.word, existingVocab?.id, existingLemmaVocab?.id]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const onMouseDown = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('mousedown', onMouseDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('mousedown', onMouseDown);
    };
  }, [onClose]);

  const result = state.result;
  const displayWord = result?.word || state.word;

  const [popoverPos, setPopoverPos] = useState<{
    left: number;
    top: number;
    maxHeight: number;
  }>(() => {
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1024;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 768;
    return computePopoverPosition(state.x, state.y, 428, 560, vw, vh);
  });

  const updatePopoverPosition = useCallback(() => {
    if (typeof window === 'undefined') return;
    const vw = window.innerWidth;
    const vh = window.visualViewport?.height || window.innerHeight;
    const el = popoverRef.current;
    const measuredW = el ? el.offsetWidth : Math.min(428, vw - VIEWPORT_MARGIN * 2);
    const measuredH = el ? el.offsetHeight : 480;
    const next = computePopoverPosition(state.x, state.y, measuredW, measuredH, vw, vh);
    setPopoverPos((prev) =>
      prev.left === next.left && prev.top === next.top && prev.maxHeight === next.maxHeight
        ? prev
        : next
    );
  }, [state.x, state.y]);

  useLayoutEffect(() => {
    updatePopoverPosition();
  }, [
    updatePopoverPosition,
    state.loading,
    state.word,
    state.result,
    state.error,
    state.contextLoading,
    state.contextError,
    showAllSenses,
    showLemmaParadigm,
  ]);

  useEffect(() => {
    const el = popoverRef.current;
    if (!el || typeof window === 'undefined') return;

    const handleResize = () => updatePopoverPosition();
    window.addEventListener('resize', handleResize);
    window.visualViewport?.addEventListener('resize', handleResize);

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => {
        updatePopoverPosition();
      });
      ro.observe(el);
    }

    return () => {
      window.removeEventListener('resize', handleResize);
      window.visualViewport?.removeEventListener('resize', handleResize);
      ro?.disconnect();
    };
  }, [updatePopoverPosition]);

  const parseTags = () =>
    tagInput
      .split(/[,，\s]+/)
      .map((t) => t.trim())
      .filter(Boolean)
      .slice(0, 10);

  const handleSave = (preferLemma = false) => {
    onSaveVocab(parseTags(), { preferLemma });
    setSavedTarget(preferLemma ? 'lemma' : 'word');
  };

  const senses = result?.senses || [];
  const visibleSenses = showAllSenses ? senses : senses.slice(0, 3);
  const hasMoreSenses = senses.length > 3;

  const hasDistinctAccents = Boolean(
    result?.phoneticUk &&
      result?.phoneticUs &&
      result.phoneticUk !== result.phoneticUs
  );

  const canAnalyzeContext =
    Boolean(result) &&
    result?.source === 'dictionary' &&
    Boolean(state.contextSentence) &&
    !result.contextMeaning;

  const isSingleEnglishTerm = (() => {
    const cleaned = displayWord
      .replace(/[\u2018\u2019]/g, "'")
      .replace(/[\u2010-\u2015]/g, '-')
      .trim()
      .replace(/^[^a-zA-Z]+|[^a-zA-Z]+$/g, '');
    return (
      cleaned.length > 0 &&
      cleaned.length <= 48 &&
      /^[a-zA-Z][a-zA-Z'-]*(?:\s+[a-zA-Z][a-zA-Z'-]*)?$/.test(cleaned)
    );
  })();

  const canEnrichDictionary =
    Boolean(result) &&
    result?.source === 'llm' &&
    senses.length === 0 &&
    isSingleEnglishTerm;

  // Morphology & lemma structure
  const lemmaWord =
    result?.lemma && result.lemma.toLowerCase() !== displayWord.toLowerCase()
      ? result.lemma
      : undefined;
  const morphologyType = lemmaWord
    ? result?.morphologyType || 'inflection'
    : 'base';
  const isPureInflection = Boolean(lemmaWord && morphologyType === 'inflection');
  const isIndependentDerived = Boolean(
    lemmaWord && morphologyType === 'independent_derived'
  );

  const ownWordForms: WordFormItem[] = result?.wordForms || [];
  const rawLemmaForms: WordFormItem[] = result?.lemmaPreview?.wordForms || [];
  const lemmaParadigmForms: WordFormItem[] =
    lemmaWord && rawLemmaForms.length > 0
      ? [
          { label: '原形', value: lemmaWord },
          ...rawLemmaForms.filter((wf) => wf.label !== '原形'),
        ]
      : [];

  // Primary displayed word forms:
  // - Base word or dual-identity word with own forms (e.g. interested -> more/most interested): show own forms first
  // - Inflected word or dual-identity word without own forms (e.g. inquiries, went, embarrassed): show lemma paradigm directly
  const primaryForms: WordFormItem[] =
    ownWordForms.length > 0 ? ownWordForms : lemmaParadigmForms;
  const primaryFormsFromLemma =
    ownWordForms.length === 0 && lemmaParadigmForms.length > 0;
  const hasSecondaryLemmaForms =
    ownWordForms.length > 0 && lemmaParadigmForms.length > 0;

  const showReturnBreadcrumb = Boolean(
    state.originWord &&
      state.originWord.toLowerCase() !== state.word.toLowerCase()
  );

  const renderWordFormsGrid = (forms: WordFormItem[]) => (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 mt-1.5">
      {forms.map((wf, idx) => {
        const isCurrent = isMatchingFormValue(wf.value, displayWord);
        const inspectableToken = !isCurrent
          ? extractInspectableToken(wf.value)
          : null;
        return (
          <div
            key={`${wf.label}-${wf.value}-${idx}`}
            className="flex items-baseline justify-between gap-2 min-w-0 text-xs"
          >
            <dt
              className="text-[11px] shrink-0"
              style={{ color: 'var(--text-muted)' }}
            >
              {wf.label}
            </dt>
            <dd className="min-w-0 text-right truncate">
              {isCurrent ? (
                <span
                  className="font-serif-read font-semibold"
                  style={{ color: 'var(--accent-primary)' }}
                  title="当前所查词形"
                >
                  {wf.value}
                  <span
                    className="ml-1 font-sans text-[10px] font-normal"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    当前
                  </span>
                </span>
              ) : inspectableToken ? (
                <button
                  type="button"
                  onClick={() => onInspectWord(inspectableToken)}
                  className="font-serif-read hover:underline cursor-pointer truncate max-w-full"
                  style={{ color: 'var(--text-primary)' }}
                  title={`查看 ${inspectableToken} 词条`}
                >
                  {wf.value}
                </button>
              ) : (
                <span
                  className="font-serif-read"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  {wf.value}
                </span>
              )}
            </dd>
          </div>
        );
      })}
    </dl>
  );

  return (
    <div
      ref={popoverRef}
      role="dialog"
      aria-label="词典与划词释义卡片"
      className="fixed z-50 w-[428px] max-w-[calc(100vw-24px)] flex flex-col rounded-xl border shadow-lg transition-opacity duration-150"
      style={{
        left: popoverPos.left,
        top: popoverPos.top,
        maxHeight: popoverPos.maxHeight,
        backgroundColor: 'var(--bg-elevated)',
        borderColor: 'var(--border-strong)',
        color: 'var(--text-primary)',
      }}
    >
      {/* Header: Optional return breadcrumb, Headword, Source, UK/US Phonetics & Native Audio */}
      <div
        className="shrink-0 flex items-start justify-between gap-3 px-4 pt-3.5 pb-2.5 border-b"
        style={{ borderColor: 'var(--border-hairline)' }}
      >
        <div className="min-w-0 flex-1">
          {showReturnBreadcrumb && state.originWord && (
            <button
              type="button"
              onClick={onReturnToOrigin}
              className="mb-1 inline-flex items-center gap-1 text-[11px] font-medium hover:underline cursor-pointer"
              style={{ color: 'var(--accent-primary)' }}
            >
              <ArrowLeft className="w-3 h-3" />
              返回原文所选词 {state.originWord}
            </button>
          )}

          <div className="flex items-center gap-2 flex-wrap">
            <h4 className="font-display text-lg font-semibold leading-snug break-words">
              {displayWord}
            </h4>
            {!hasDistinctAccents && (
              <button
                type="button"
                onClick={() =>
                  playPronunciation({
                    word: displayWord,
                    audioUrl: result?.audioUsUrl || result?.audioUrl,
                    accent: 'us',
                  })
                }
                title="播放发音"
                className="p-1 rounded hover:opacity-80 transition-opacity cursor-pointer"
                style={{ color: 'var(--accent-primary)' }}
              >
                <Volume2 className="w-4 h-4" />
              </button>
            )}
            {result?.sourceName && (
              <span
                className="inline-flex items-center gap-1 text-[11px] font-medium"
                style={{
                  color:
                    result.source === 'dictionary'
                      ? 'var(--accent-ink)'
                      : 'var(--text-muted)',
                }}
              >
                {result.source === 'dictionary' ? (
                  <BookOpen className="w-3 h-3" />
                ) : (
                  <Sparkles className="w-3 h-3" />
                )}
                {result.sourceName}
              </span>
            )}
          </div>

          {/* Phonetics row */}
          {result && (
            <div
              className="flex items-center flex-wrap gap-x-3 gap-y-1 mt-1 text-xs"
              style={{ color: 'var(--text-muted)' }}
            >
              {hasDistinctAccents ? (
                <>
                  <button
                    type="button"
                    onClick={() =>
                      playPronunciation({
                        word: displayWord,
                        audioUrl: result.audioUkUrl || result.audioUrl,
                        accent: 'uk',
                      })
                    }
                    className="inline-flex items-center gap-1 hover:opacity-80 cursor-pointer"
                    title="播放英式发音"
                  >
                    <span>英</span>
                    <span className="font-mono-num">{result.phoneticUk}</span>
                    <Volume2
                      className="w-3.5 h-3.5"
                      style={{ color: 'var(--accent-primary)' }}
                    />
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      playPronunciation({
                        word: displayWord,
                        audioUrl: result.audioUsUrl || result.audioUrl,
                        accent: 'us',
                      })
                    }
                    className="inline-flex items-center gap-1 hover:opacity-80 cursor-pointer"
                    title="播放美式发音"
                  >
                    <span>美</span>
                    <span className="font-mono-num">{result.phoneticUs}</span>
                    <Volume2
                      className="w-3.5 h-3.5"
                      style={{ color: 'var(--accent-primary)' }}
                    />
                  </button>
                </>
              ) : (
                <>
                  {(result.phoneticUs || result.phoneticUk || result.phonetic) && (
                    <span className="font-mono-num">
                      {result.phoneticUs || result.phoneticUk || result.phonetic}
                    </span>
                  )}
                  {(result.phoneticUs || result.phoneticUk || result.phonetic) &&
                    result.partOfSpeech && <span aria-hidden="true">·</span>}
                  {result.partOfSpeech && (
                    <span className="italic">{result.partOfSpeech}</span>
                  )}
                </>
              )}
            </div>
          )}

          {/* Exam frequency tags as crisp editorial metadata */}
          {result?.examTags && result.examTags.length > 0 && (
            <div
              className="mt-1 text-[11px] tracking-wide"
              style={{ color: 'var(--text-muted)' }}
            >
              {result.examTags.join(' · ')}
            </div>
          )}
        </div>

        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            onClick={() => {
              void copyTextToClipboard(state.word).then((ok) => {
                if (ok) {
                  setCopiedWord(true);
                  window.setTimeout(() => setCopiedWord(false), 1500);
                }
              });
            }}
            title={copiedWord ? '已复制' : '复制选中文本'}
            aria-label="复制选中文本"
            className="p-1 rounded-md transition-colors cursor-pointer"
            style={{ color: copiedWord ? 'var(--accent-ink)' : 'var(--text-muted)' }}
          >
            {copiedWord ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭词卡"
            className="p-1 rounded-md transition-colors cursor-pointer"
            style={{ color: 'var(--text-muted)' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3 space-y-3">
        {state.loading && (
          <div
            className="py-5 flex items-center justify-center gap-2.5 text-sm"
            style={{ color: 'var(--text-secondary)' }}
          >
            <Loader2
              className="w-4 h-4 animate-spin"
              style={{ color: 'var(--accent-primary)' }}
            />
            <span>
              {lookupEngine === 'llm' ? '正在结合语境 AI 解析…' : '正在查询权威词典…'}
            </span>
          </div>
        )}

        {!state.loading && state.error && (
          <div className="space-y-2.5 py-1">
            <p
              className="text-xs leading-relaxed"
              style={{ color: 'var(--accent-danger)' }}
            >
              {state.error}
            </p>
            <button
              type="button"
              onClick={onRetry}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer"
              style={{
                borderColor: 'var(--border-strong)',
                color: 'var(--text-primary)',
              }}
            >
              <RotateCcw className="w-3.5 h-3.5" />
              重新查询
            </button>
          </div>
        )}

        {!state.loading && result && (
          <>
            {/* Morphology / Lemma strip: distinguishes pure inflection vs independent derived entry (e.g. embarrassed) */}
            {lemmaWord && (
              <div
                className="rounded-lg px-3 py-2 border flex items-start justify-between gap-3"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-hairline)',
                }}
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div
                    className="text-[11px] leading-relaxed"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    {isIndependentDerived ? (
                      <>
                        <span
                          className="font-medium"
                          style={{ color: 'var(--accent-ink)' }}
                        >
                          独立词条
                        </span>
                        <span className="mx-1.5" aria-hidden="true">
                          ·
                        </span>
                        <span>
                          亦可作{' '}
                          <span
                            className="font-serif-read font-semibold"
                            style={{ color: 'var(--text-primary)' }}
                          >
                            {lemmaWord}
                          </span>
                          {result.inflectionRelation
                            ? ` 的${result.inflectionRelation}`
                            : ' 的词形变化'}
                        </span>
                      </>
                    ) : (
                      <>
                        <span>原形 </span>
                        <span
                          className="font-serif-read font-semibold"
                          style={{ color: 'var(--text-primary)' }}
                        >
                          {lemmaWord}
                        </span>
                        {result.inflectionRelation && (
                          <>
                            <span className="mx-1.5" aria-hidden="true">
                              ·
                            </span>
                            <span>当前为{result.inflectionRelation}</span>
                          </>
                        )}
                      </>
                    )}
                  </div>
                  {result.lemmaPreview?.translation && (
                    <p
                      className="text-[11px] truncate"
                      style={{ color: 'var(--text-muted)' }}
                      title={result.lemmaPreview.translation}
                    >
                      {result.lemmaPreview.translation}
                    </p>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => onInspectWord(lemmaWord)}
                  className="inline-flex items-center gap-1 text-[11px] font-medium hover:underline cursor-pointer whitespace-nowrap shrink-0 pt-0.5"
                  style={{ color: 'var(--accent-primary)' }}
                >
                  查看原形
                  <ArrowRight className="w-3 h-3" />
                </button>
              </div>
            )}

            {/* Structured multi-POS authoritative senses */}
            {senses.length > 0 ? (
              <div className="space-y-2.5">
                {visibleSenses.map((sense, sIdx) => {
                  const zhDefs = sense.definitions.filter((d) => d.zh);
                  const enDefs = sense.definitions.filter((d) => d.en);
                  return (
                    <div
                      key={`${sense.pos}-${sIdx}`}
                      className="text-xs leading-relaxed space-y-1"
                    >
                      <div className="flex items-baseline gap-2">
                        {sense.pos && (
                          <span
                            className="font-serif-read italic font-semibold shrink-0 min-w-[2.4rem]"
                            style={{ color: 'var(--accent-primary)' }}
                          >
                            {sense.pos}
                          </span>
                        )}
                        <div className="min-w-0 flex-1 space-y-1">
                          {zhDefs.map((d, i) => (
                            <p
                              key={`zh-${i}`}
                              className="text-[13px] font-medium leading-relaxed"
                              style={{ color: 'var(--text-primary)' }}
                            >
                              {d.zh}
                            </p>
                          ))}
                          {enDefs.slice(0, showAllSenses ? 3 : 1).map((d, i) => (
                            <p
                              key={`en-${i}`}
                              className="text-[11px] leading-relaxed"
                              style={{ color: 'var(--text-secondary)' }}
                            >
                              {d.en}
                            </p>
                          ))}
                        </div>
                      </div>
                    </div>
                  );
                })}

                {hasMoreSenses && (
                  <button
                    type="button"
                    onClick={() => setShowAllSenses((prev) => !prev)}
                    className="inline-flex items-center gap-1 text-[11px] font-medium hover:underline cursor-pointer"
                    style={{ color: 'var(--accent-primary)' }}
                  >
                    {showAllSenses ? (
                      <>
                        <ChevronUp className="w-3.5 h-3.5" />
                        收起部分词性
                      </>
                    ) : (
                      <>
                        <ChevronDown className="w-3.5 h-3.5" />
                        展开全部 {senses.length} 个词性释义
                      </>
                    )}
                  </button>
                )}
              </div>
            ) : (
              <div className="space-y-2">
                <p className="text-sm font-semibold leading-relaxed">
                  {result.translation}
                </p>
                {canEnrichDictionary && (
                  <button
                    type="button"
                    disabled={state.contextLoading}
                    onClick={onEnrichDictionary}
                    className="inline-flex items-center gap-1 text-[11px] font-medium hover:underline cursor-pointer disabled:opacity-50"
                    style={{ color: 'var(--accent-ink)' }}
                  >
                    {state.contextLoading ? (
                      <>
                        <Loader2 className="w-3 h-3 animate-spin" />
                        正在查询权威词典…
                      </>
                    ) : (
                      <>
                        <BookOpen className="w-3 h-3" />
                        补充权威词典完整多词性释义
                      </>
                    )}
                  </button>
                )}
              </div>
            )}

            {/* Structured Word Forms section (supports base words, pure inflections, and dual-role derived forms) */}
            {primaryForms.length > 0 && (
              <div
                className="pt-2.5 border-t"
                style={{ borderColor: 'var(--border-hairline)' }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className="text-[11px] font-medium"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    {primaryFormsFromLemma && lemmaWord
                      ? isIndependentDerived
                        ? `原形 ${lemmaWord} 的词形变化`
                        : `词形变化 · 原形 ${lemmaWord}`
                      : '词形变化'}
                  </span>
                  {hasSecondaryLemmaForms && lemmaWord && (
                    <button
                      type="button"
                      onClick={() => setShowLemmaParadigm((prev) => !prev)}
                      className="inline-flex items-center gap-0.5 text-[11px] hover:underline cursor-pointer whitespace-nowrap shrink-0"
                      style={{ color: 'var(--accent-primary)' }}
                    >
                      {showLemmaParadigm ? (
                        <>
                          收起 {lemmaWord} 变形
                          <ChevronUp className="w-3 h-3" />
                        </>
                      ) : (
                        <>
                          原形 {lemmaWord} 变形
                          <ChevronDown className="w-3 h-3" />
                        </>
                      )}
                    </button>
                  )}
                </div>

                {renderWordFormsGrid(primaryForms)}

                {hasSecondaryLemmaForms && showLemmaParadigm && lemmaWord && (
                  <div
                    className="mt-2.5 pt-2 border-t"
                    style={{ borderColor: 'var(--border-hairline)' }}
                  >
                    <div
                      className="text-[11px]"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      原形 {lemmaWord} 完整词形变化
                    </div>
                    {renderWordFormsGrid(lemmaParadigmForms)}
                  </div>
                )}
              </div>
            )}

            {/* Authoritative dictionary example */}
            {result.exampleEn && (
              <div
                className="pt-2 border-t text-xs leading-relaxed space-y-0.5"
                style={{ borderColor: 'var(--border-hairline)' }}
              >
                <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  词典例句
                </div>
                <p
                  className="font-serif-read"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  {result.exampleEn}
                </p>
                {result.exampleZh && (
                  <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    {result.exampleZh}
                  </p>
                )}
              </div>
            )}

            {/* On-demand AI contextual meaning (or LLM fallback explanation) */}
            {result.contextMeaning && (
              <div
                className="rounded-lg p-2.5 border text-xs leading-relaxed space-y-1"
                style={{
                  backgroundColor: 'var(--accent-soft)',
                  borderColor: 'var(--border-strong)',
                }}
              >
                <div
                  className="flex items-center gap-1 text-[11px] font-medium"
                  style={{ color: 'var(--accent-primary)' }}
                >
                  <Sparkles className="w-3 h-3" />
                  本句语境解析
                </div>
                <p style={{ color: 'var(--text-primary)' }}>
                  {result.contextMeaning}
                </p>
              </div>
            )}

            {/* Original PDF context sentence + optional AI context trigger */}
            {state.contextSentence && (
              <div
                className="rounded-lg p-2.5 border text-xs leading-relaxed space-y-2"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--text-secondary)',
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className="text-[11px]"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    原文语境 · 第 {state.pageNumber} 页
                  </span>
                  {canAnalyzeContext && (
                    <button
                      type="button"
                      disabled={state.contextLoading}
                      onClick={onAnalyzeContext}
                      className="inline-flex items-center gap-1 text-[11px] font-medium hover:underline cursor-pointer disabled:opacity-50"
                      style={{ color: 'var(--accent-primary)' }}
                    >
                      {state.contextLoading ? (
                        <>
                          <Loader2 className="w-3 h-3 animate-spin" />
                          AI 解析中…
                        </>
                      ) : (
                        <>
                          <Sparkles className="w-3 h-3" />
                          结合本句 AI 精讲
                        </>
                      )}
                    </button>
                  )}
                </div>
                <p className="font-serif-read italic line-clamp-3">
                  “{state.contextSentence}”
                </p>
                {state.contextError && (
                  <p
                    className="text-[11px]"
                    style={{ color: 'var(--accent-danger)' }}
                  >
                    {state.contextError}
                  </p>
                )}
              </div>
            )}
          </>
        )}
      </div>

      {/* Sticky Footer: Tags + Smart Vocabulary Collection */}
      {!state.loading && result && (
        <div
          className="shrink-0 px-4 py-2.5 border-t space-y-2.5"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          <div className="flex items-center gap-2">
            <Tag
              className="w-3.5 h-3.5 shrink-0"
              style={{ color: 'var(--text-muted)' }}
            />
            <input
              type="text"
              value={tagInput}
              onChange={(e) => setTagInput(e.target.value)}
              placeholder="标签（可选，空格或逗号分隔）"
              className="w-full bg-transparent text-xs px-2 py-1.5 rounded-md border focus:outline-none"
              style={{
                borderColor: 'var(--border-hairline)',
                color: 'var(--text-primary)',
              }}
            />
          </div>

          {isPureInflection && lemmaWord ? (
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => handleSave(false)}
                className="text-[11px] hover:underline cursor-pointer whitespace-nowrap shrink-0"
                style={{
                  color:
                    savedTarget === 'word' || existingVocab
                      ? 'var(--accent-ink)'
                      : 'var(--text-muted)',
                }}
                title={`将当前变形词 ${displayWord} 直接存入生词本`}
              >
                {savedTarget === 'word'
                  ? `已存原词 ${displayWord}`
                  : existingVocab
                  ? `更新原词 ${displayWord}`
                  : `或存原词 ${displayWord}`}
              </button>

              <button
                type="button"
                onClick={() => handleSave(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0"
                style={{
                  backgroundColor:
                    savedTarget === 'lemma' || existingLemmaVocab
                      ? 'var(--accent-ink)'
                      : 'var(--accent-primary)',
                  color:
                    savedTarget === 'lemma' || existingLemmaVocab
                      ? 'var(--accent-on-ink)'
                      : 'var(--accent-on-primary)',
                }}
              >
                {savedTarget === 'lemma' || existingLemmaVocab ? (
                  <>
                    <BookmarkCheck className="w-3.5 h-3.5" />
                    {savedTarget === 'lemma'
                      ? `已收原形 ${lemmaWord}`
                      : `更新原形 ${lemmaWord}`}
                  </>
                ) : (
                  <>
                    <Bookmark className="w-3.5 h-3.5" />
                    收藏原形 {lemmaWord}
                  </>
                )}
              </button>
            </div>
          ) : (
            <div className="flex items-center justify-between gap-2">
              <span
                className="text-[11px] truncate"
                style={{ color: 'var(--text-muted)' }}
              >
                {existingVocab
                  ? '已在生词本中（将保留完整词典释义）'
                  : isIndependentDerived
                  ? '独立词条，默认收藏当前词'
                  : '收藏完整多词性释义与原句'}
              </span>
              <button
                type="button"
                onClick={() => handleSave(false)}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0"
                style={{
                  backgroundColor:
                    savedTarget === 'word' || existingVocab
                      ? 'var(--accent-ink)'
                      : 'var(--accent-primary)',
                  color:
                    savedTarget === 'word' || existingVocab
                      ? 'var(--accent-on-ink)'
                      : 'var(--accent-on-primary)',
                }}
              >
                {savedTarget === 'word' || existingVocab ? (
                  <>
                    <BookmarkCheck className="w-3.5 h-3.5" />
                    {savedTarget === 'word' ? '已收藏' : '更新生词'}
                  </>
                ) : (
                  <>
                    <Bookmark className="w-3.5 h-3.5" />
                    收藏至生词本
                  </>
                )}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

