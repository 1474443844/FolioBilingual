import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowUpRight,
  CheckCircle2,
  Eye,
  RotateCcw,
  Sparkles,
  Volume2,
} from 'lucide-react';
import type { MasteryLevel, VocabItem } from '../types';
import { playPronunciation } from '../lib/pronunciation';

interface FlashcardViewProps {
  vocab: VocabItem[];
  onReviewCard: (id: string, nextMastery: MasteryLevel) => void;
  onJumpToSource: (item: VocabItem) => void;
  onBackToVocab: () => void;
}

export const FlashcardView: React.FC<FlashcardViewProps> = ({
  vocab,
  onReviewCard,
  onJumpToSource,
  onBackToVocab,
}) => {
  const [deckMode, setDeckMode] = useState<'due' | 'all'>('due');
  const [sessionIds, setSessionIds] = useState<string[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [completedCount, setCompletedCount] = useState(0);

  const dueCount = useMemo(
    () => vocab.filter((v) => v.mastery !== 'mastered').length,
    [vocab]
  );

  // Build stable deck when mode or vocab size changes
  useEffect(() => {
    const pool =
      deckMode === 'due'
        ? vocab.filter((v) => v.mastery !== 'mastered')
        : vocab;
    const sorted = [...pool].sort((a, b) => a.reviewCount - b.reviewCount);
    setSessionIds(sorted.map((v) => v.id));
    setCurrentIndex(0);
    setFlipped(false);
    setCompletedCount(0);
  }, [deckMode, vocab.length]);

  const currentItem = useMemo(() => {
    const id = sessionIds[currentIndex];
    return vocab.find((v) => v.id === id);
  }, [sessionIds, currentIndex, vocab]);

  const isFinished = sessionIds.length > 0 && currentIndex >= sessionIds.length;

  const speakItem = (item: VocabItem, accent: 'uk' | 'us' = 'us') => {
    playPronunciation({
      word: item.word,
      audioUrl:
        accent === 'uk'
          ? item.audioUkUrl || item.audioUrl
          : item.audioUsUrl || item.audioUrl,
      accent,
    });
  };

  const handleRate = (nextMastery: MasteryLevel) => {
    if (!currentItem) return;
    onReviewCard(currentItem.id, nextMastery);
    setCompletedCount((c) => c + 1);
    setFlipped(false);
    setCurrentIndex((i) => i + 1);
  };

  const handleRestart = () => {
    const pool =
      deckMode === 'due'
        ? vocab.filter((v) => v.mastery !== 'mastered')
        : vocab;
    setSessionIds(pool.map((v) => v.id));
    setCurrentIndex(0);
    setFlipped(false);
    setCompletedCount(0);
  };

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!currentItem || isFinished) return;
      if (e.code === 'Space') {
        e.preventDefault();
        setFlipped((f) => !f);
      } else if (e.key.toLowerCase() === 'r') {
        speakItem(currentItem, 'us');
      } else if (flipped) {
        if (e.key === '1') handleRate('new');
        else if (e.key === '2') handleRate('learning');
        else if (e.key === '3') handleRate('mastered');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [currentItem, flipped, isFinished]);

  return (
    <div className="max-w-3xl mx-auto px-6 py-8">
      {/* Header */}
      <div
        className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-6 border-b"
        style={{ borderColor: 'var(--border-hairline)' }}
      >
        <div>
          <h1 className="font-display text-3xl font-semibold tracking-tight">
            闪卡复习
          </h1>
          <p className="mt-1 text-sm" style={{ color: 'var(--text-secondary)' }}>
            结合权威多词性释义与原句语境进行间隔回忆，点击卡片或按空格键翻面。
          </p>
        </div>

        <div
          className="inline-flex items-center p-1 rounded-lg border self-start"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-hairline)',
          }}
        >
          <button
            type="button"
            onClick={() => setDeckMode('due')}
            className="px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer whitespace-nowrap"
            style={{
              backgroundColor: deckMode === 'due' ? 'var(--bg-elevated)' : 'transparent',
              color: deckMode === 'due' ? 'var(--text-primary)' : 'var(--text-secondary)',
            }}
          >
            待巩固（{dueCount}）
          </button>
          <button
            type="button"
            onClick={() => setDeckMode('all')}
            className="px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer whitespace-nowrap"
            style={{
              backgroundColor: deckMode === 'all' ? 'var(--bg-elevated)' : 'transparent',
              color: deckMode === 'all' ? 'var(--text-primary)' : 'var(--text-secondary)',
            }}
          >
            全部生词（{vocab.length}）
          </button>
        </div>
      </div>

      {/* Empty or finished states */}
      {vocab.length === 0 ? (
        <div
          className="mt-8 rounded-xl border p-12 text-center"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-hairline)',
          }}
        >
          <h3 className="font-display text-lg font-semibold mb-2">暂无可复习生词</h3>
          <p className="text-sm mb-5" style={{ color: 'var(--text-secondary)' }}>
            请先在 PDF 阅读工作台中划词并收藏至少一个词语。
          </p>
          <button
            type="button"
            onClick={onBackToVocab}
            className="px-4 py-2 rounded-lg border text-xs font-medium cursor-pointer"
            style={{
              borderColor: 'var(--border-strong)',
              color: 'var(--text-primary)',
            }}
          >
            返回生词本
          </button>
        </div>
      ) : sessionIds.length === 0 ? (
        <div
          className="mt-8 rounded-xl border p-12 text-center"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-hairline)',
          }}
        >
          <CheckCircle2
            className="w-9 h-9 mx-auto mb-3"
            style={{ color: 'var(--accent-ink)' }}
          />
          <h3 className="font-display text-xl font-semibold mb-1.5">
            全部生词均已掌握
          </h3>
          <p className="text-sm mb-5" style={{ color: 'var(--text-secondary)' }}>
            可以切换至「全部生词」进行整体回顾，或继续阅读收集新词。
          </p>
          <button
            type="button"
            onClick={() => setDeckMode('all')}
            className="px-4 py-2 rounded-lg text-xs font-medium cursor-pointer"
            style={{
              backgroundColor: 'var(--accent-primary)',
              color: 'var(--accent-on-primary)',
            }}
          >
            回顾全部生词
          </button>
        </div>
      ) : isFinished ? (
        <div
          className="mt-8 rounded-xl border p-12 text-center"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-hairline)',
          }}
        >
          <CheckCircle2
            className="w-10 h-10 mx-auto mb-3"
            style={{ color: 'var(--accent-ink)' }}
          />
          <h3 className="font-display text-2xl font-semibold mb-2">
            本轮复习完成
          </h3>
          <p className="text-sm mb-6" style={{ color: 'var(--text-secondary)' }}>
            本次共复习了 <span className="font-mono-num font-semibold">{completedCount}</span> 个词语，掌握度已自动同步更新。
          </p>
          <div className="flex items-center justify-center gap-3">
            <button
              type="button"
              onClick={handleRestart}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-medium cursor-pointer"
              style={{
                backgroundColor: 'var(--accent-primary)',
                color: 'var(--accent-on-primary)',
              }}
            >
              <RotateCcw className="w-3.5 h-3.5" />
              再来一轮
            </button>
            <button
              type="button"
              onClick={onBackToVocab}
              className="px-4 py-2 rounded-lg border text-xs font-medium cursor-pointer"
              style={{
                borderColor: 'var(--border-strong)',
                color: 'var(--text-primary)',
              }}
            >
              返回生词本
            </button>
          </div>
        </div>
      ) : currentItem ? (
        <div className="mt-8 space-y-6">
          {/* Progress bar */}
          <div className="space-y-1.5">
            <div
              className="flex items-center justify-between text-xs font-mono-num"
              style={{ color: 'var(--text-muted)' }}
            >
              <span>
                卡片 {currentIndex + 1} / {sessionIds.length}
              </span>
              <span>
                {Math.round((currentIndex / sessionIds.length) * 100)}%
              </span>
            </div>
            <div
              className="h-1.5 rounded-full overflow-hidden"
              style={{ backgroundColor: 'var(--bg-subtle)' }}
            >
              <div
                className="h-full transition-all duration-200"
                style={{
                  width: `${(currentIndex / sessionIds.length) * 100}%`,
                  backgroundColor: 'var(--accent-primary)',
                }}
              />
            </div>
          </div>

          {/* Paper Flashcard */}
          <div
            onClick={() => !flipped && setFlipped(true)}
            className="min-h-[360px] rounded-xl border p-8 sm:p-10 flex flex-col justify-between transition-colors cursor-pointer"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-strong)',
            }}
          >
            {/* Card top metadata */}
            <div
              className="flex items-center justify-between text-xs"
              style={{ color: 'var(--text-muted)' }}
            >
              <span className="truncate max-w-[70%]">
                {currentItem.docTitle || 'PDF 阅读摘录'} · 第 {currentItem.pageNumber || 1} 页
              </span>
              <span className="font-mono-num shrink-0">
                已复习 {currentItem.reviewCount} 次
              </span>
            </div>

            {/* Center word & revealed content */}
            <div className="my-6 text-center space-y-3.5">
              <div className="flex items-center justify-center gap-3">
                <h2 className="font-display text-4xl font-semibold tracking-tight">
                  {currentItem.word}
                </h2>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    speakItem(currentItem, 'us');
                  }}
                  title="朗读发音 (R)"
                  className="p-2 rounded-full border hover:opacity-80 cursor-pointer"
                  style={{
                    borderColor: 'var(--border-hairline)',
                    color: 'var(--accent-primary)',
                  }}
                >
                  <Volume2 className="w-4 h-4" />
                </button>
              </div>

              {(currentItem.phoneticUs ||
                currentItem.phoneticUk ||
                currentItem.phonetic ||
                currentItem.partOfSpeech) && (
                <div
                  className="flex items-center justify-center flex-wrap gap-2 text-sm"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {currentItem.phoneticUk &&
                  currentItem.phoneticUs &&
                  currentItem.phoneticUk !== currentItem.phoneticUs ? (
                    <>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          speakItem(currentItem, 'uk');
                        }}
                        className="inline-flex items-center gap-1 hover:opacity-80 cursor-pointer"
                      >
                        <span className="text-xs">英</span>
                        <span className="font-mono-num">{currentItem.phoneticUk}</span>
                      </button>
                      <span aria-hidden="true">·</span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          speakItem(currentItem, 'us');
                        }}
                        className="inline-flex items-center gap-1 hover:opacity-80 cursor-pointer"
                      >
                        <span className="text-xs">美</span>
                        <span className="font-mono-num">{currentItem.phoneticUs}</span>
                      </button>
                    </>
                  ) : (
                    <>
                      {(currentItem.phoneticUs ||
                        currentItem.phoneticUk ||
                        currentItem.phonetic) && (
                        <span className="font-mono-num">
                          {currentItem.phoneticUs ||
                            currentItem.phoneticUk ||
                            currentItem.phonetic}
                        </span>
                      )}
                      {currentItem.partOfSpeech && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="italic">{currentItem.partOfSpeech}</span>
                        </>
                      )}
                    </>
                  )}
                </div>
              )}

              {currentItem.examTags && currentItem.examTags.length > 0 && (
                <div
                  className="text-xs tracking-wide"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {currentItem.examTags.join(' · ')}
                </div>
              )}

              {flipped ? (
                <div
                  className="pt-6 mt-5 border-t text-left space-y-4"
                  style={{ borderColor: 'var(--border-hairline)' }}
                >
                  {/* Full authoritative multi-POS definitions */}
                  {currentItem.senses && currentItem.senses.length > 0 ? (
                    <div className="space-y-2">
                      {currentItem.senses.map((sense, idx) => {
                        const zhDef = sense.definitions.find((d) => d.zh)?.zh;
                        const enDef = sense.definitions.find((d) => d.en)?.en;
                        return (
                          <div
                            key={`${sense.pos}-${idx}`}
                            className="flex items-baseline gap-2.5 text-sm leading-relaxed"
                          >
                            {sense.pos && (
                              <span
                                className="font-serif-read italic font-semibold text-xs shrink-0 min-w-[2.5rem]"
                                style={{ color: 'var(--accent-primary)' }}
                              >
                                {sense.pos}
                              </span>
                            )}
                            <div className="min-w-0 flex-1">
                              {zhDef && (
                                <p className="font-medium" style={{ color: 'var(--text-primary)' }}>
                                  {zhDef}
                                </p>
                              )}
                              {enDef && (
                                <p className="text-xs mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                                  {enDef}
                                </p>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <p className="text-lg font-semibold text-center">
                      {currentItem.translation}
                    </p>
                  )}

                  {/* Word forms */}
                  {currentItem.wordForms && currentItem.wordForms.length > 0 && (
                    <div
                      className="flex flex-wrap gap-x-3 gap-y-1 text-xs pt-2 border-t"
                      style={{
                        borderColor: 'var(--border-hairline)',
                        color: 'var(--text-muted)',
                      }}
                    >
                      {currentItem.wordForms.map((wf, idx) => (
                        <span key={`${wf.label}-${idx}`}>
                          {wf.label}{' '}
                          <span style={{ color: 'var(--text-secondary)' }}>
                            {wf.value}
                          </span>
                        </span>
                      ))}
                    </div>
                  )}

                  {/* Contextual meaning & original PDF sentence */}
                  {(currentItem.contextMeaning || currentItem.contextSentence) && (
                    <div
                      className="rounded-lg p-4 border space-y-2"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--border-hairline)',
                      }}
                    >
                      {currentItem.contextMeaning && (
                        <p
                          className="text-xs leading-relaxed flex items-start gap-1.5"
                          style={{ color: 'var(--text-primary)' }}
                        >
                          <Sparkles
                            className="w-3.5 h-3.5 shrink-0 mt-0.5"
                            style={{ color: 'var(--accent-primary)' }}
                          />
                          <span>{currentItem.contextMeaning}</span>
                        </p>
                      )}
                      {currentItem.contextSentence && (
                        <p
                          className="font-serif-read text-sm italic leading-relaxed"
                          style={{ color: 'var(--text-secondary)' }}
                        >
                          “{currentItem.contextSentence}”
                        </p>
                      )}
                    </div>
                  )}

                  {/* Dictionary example when no PDF context sentence */}
                  {!currentItem.contextSentence && currentItem.exampleEn && (
                    <div
                      className="rounded-lg p-3.5 border text-xs space-y-1"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--border-hairline)',
                      }}
                    >
                      <p className="font-serif-read" style={{ color: 'var(--text-secondary)' }}>
                        {currentItem.exampleEn}
                      </p>
                      {currentItem.exampleZh && (
                        <p style={{ color: 'var(--text-muted)' }}>{currentItem.exampleZh}</p>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <div className="pt-6">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setFlipped(true);
                    }}
                    className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg border text-sm font-medium transition-colors cursor-pointer"
                    style={{
                      borderColor: 'var(--border-strong)',
                      backgroundColor: 'var(--bg-surface)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    <Eye className="w-4 h-4" />
                    显示完整释义与原句
                  </button>
                </div>
              )}
            </div>

            {/* Bottom bar */}
            <div className="flex items-center justify-between text-xs" style={{ color: 'var(--text-muted)' }}>
              <span>快捷键：空格翻面 · R 朗读 · 1/2/3 标记掌握度</span>
              {currentItem.docId && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onJumpToSource(currentItem);
                  }}
                  className="inline-flex items-center gap-1 hover:underline cursor-pointer"
                  style={{ color: 'var(--accent-primary)' }}
                >
                  回跳原文
                  <ArrowUpRight className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>

          {/* Mastery rating buttons */}
          {flipped && (
            <div className="grid grid-cols-3 gap-3">
              <button
                type="button"
                onClick={() => handleRate('new')}
                className="py-3 px-4 rounded-xl border text-sm font-medium transition-colors cursor-pointer"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-strong)',
                  color: 'var(--text-primary)',
                }}
              >
                1 · 仍陌生
              </button>
              <button
                type="button"
                onClick={() => handleRate('learning')}
                className="py-3 px-4 rounded-xl border text-sm font-medium transition-colors cursor-pointer"
                style={{
                  backgroundColor: 'var(--accent-soft)',
                  borderColor: 'var(--accent-primary)',
                  color: 'var(--accent-primary)',
                }}
              >
                2 · 有印象
              </button>
              <button
                type="button"
                onClick={() => handleRate('mastered')}
                className="py-3 px-4 rounded-xl border text-sm font-medium transition-colors cursor-pointer"
                style={{
                  backgroundColor: 'var(--accent-ink-soft)',
                  borderColor: 'var(--accent-ink)',
                  color: 'var(--accent-ink)',
                }}
              >
                3 · 已掌握
              </button>
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
};
