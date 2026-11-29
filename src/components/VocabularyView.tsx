import React, { useMemo, useState } from 'react';
import {
  ArrowUpRight,
  BookOpen,
  Download,
  Layers,
  Loader2,
  Plus,
  Search,
  Sparkles,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import type { MasteryLevel, VocabItem } from '../types';
import { playPronunciation } from '../lib/pronunciation';

interface VocabularyViewProps {
  vocab: VocabItem[];
  enrichingIds?: Set<string>;
  onUpdateMastery: (id: string, mastery: MasteryLevel) => void;
  onUpdateTags: (id: string, tags: string[]) => void;
  onDeleteVocab: (id: string) => void;
  onEnrichVocab?: (item: VocabItem) => void;
  onJumpToSource: (item: VocabItem) => void;
  onStartFlashcards: () => void;
}

const MASTERY_LABELS: Record<MasteryLevel, string> = {
  new: '新词',
  learning: '学习中',
  mastered: '已掌握',
};

function canLookupInEnglishDict(word: string): boolean {
  const cleaned = word
    .trim()
    .replace(/^[^a-zA-Z]+|[^a-zA-Z]+$/g, '');
  return (
    cleaned.length > 0 &&
    cleaned.length <= 48 &&
    /^[a-zA-Z][a-zA-Z'-]*(?:\s+[a-zA-Z][a-zA-Z'-]*)?$/.test(cleaned)
  );
}

export const VocabularyView: React.FC<VocabularyViewProps> = ({
  vocab,
  enrichingIds,
  onUpdateMastery,
  onUpdateTags,
  onDeleteVocab,
  onEnrichVocab,
  onJumpToSource,
  onStartFlashcards,
}) => {
  const [search, setSearch] = useState('');
  const [masteryFilter, setMasteryFilter] = useState<'all' | MasteryLevel>('all');
  const [tagFilter, setTagFilter] = useState<string>('all');
  const [addingTagId, setAddingTagId] = useState<string | null>(null);
  const [newTagText, setNewTagText] = useState('');

  const allTags = useMemo(() => {
    const set = new Set<string>();
    for (const item of vocab) {
      for (const t of item.tags || []) set.add(t);
    }
    return Array.from(set).sort();
  }, [vocab]);

  const counts = useMemo(() => {
    let n = 0;
    let l = 0;
    let m = 0;
    for (const v of vocab) {
      if (v.mastery === 'new') n++;
      else if (v.mastery === 'learning') l++;
      else m++;
    }
    return { total: vocab.length, new: n, learning: l, mastered: m };
  }, [vocab]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return vocab.filter((item) => {
      if (masteryFilter !== 'all' && item.mastery !== masteryFilter) return false;
      if (tagFilter !== 'all' && !(item.tags || []).includes(tagFilter)) return false;
      if (!q) return true;
      const sensesMatch = (item.senses || []).some((s) =>
        s.definitions.some(
          (d) =>
            (d.zh && d.zh.toLowerCase().includes(q)) ||
            (d.en && d.en.toLowerCase().includes(q))
        )
      );
      return (
        item.word.toLowerCase().includes(q) ||
        item.translation.toLowerCase().includes(q) ||
        sensesMatch ||
        item.contextSentence.toLowerCase().includes(q) ||
        item.docTitle.toLowerCase().includes(q) ||
        (item.tags || []).some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [vocab, search, masteryFilter, tagFilter]);

  const downloadFile = (filename: string, content: string, mime: string) => {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleExportCsv = () => {
    const escapeCsv = (val: string) => `"${String(val || '').replace(/"/g, '""')}"`;
    const headers = [
      'Word',
      'Phonetic',
      'PartOfSpeech',
      'DictionaryDefinitions',
      'ContextMeaning',
      'ContextSentence',
      'ExamTags',
      'Tags',
      'Mastery',
      'Document',
      'Page',
    ];
    const rows = filtered.map((v) => {
      const fullDictText =
        v.senses && v.senses.length > 0
          ? v.senses
              .map((s) => {
                const meanings = s.definitions
                  .map((d) => d.zh || d.en || '')
                  .filter(Boolean)
                  .slice(0, 2)
                  .join(' / ');
                return s.pos ? `${s.pos} ${meanings}` : meanings;
              })
              .join(' | ')
          : v.translation;

      return [
        v.word,
        v.phoneticUs || v.phoneticUk || v.phonetic,
        v.partOfSpeech,
        fullDictText,
        v.contextMeaning,
        v.contextSentence,
        (v.examTags || []).join(';'),
        (v.tags || []).join(';'),
        MASTERY_LABELS[v.mastery],
        v.docTitle,
        String(v.pageNumber),
      ]
        .map(escapeCsv)
        .join(',');
    });
    const csv = '\uFEFF' + [headers.join(','), ...rows].join('\n');
    downloadFile(
      `folio-vocabulary-${new Date().toISOString().slice(0, 10)}.csv`,
      csv,
      'text/csv;charset=utf-8'
    );
  };

  const handleExportJson = () => {
    downloadFile(
      `folio-vocabulary-${new Date().toISOString().slice(0, 10)}.json`,
      JSON.stringify(filtered, null, 2),
      'application/json;charset=utf-8'
    );
  };

  const handleAddTagSubmit = (item: VocabItem) => {
    const clean = newTagText.trim().slice(0, 40);
    if (clean && !(item.tags || []).includes(clean)) {
      onUpdateTags(item.id, [...(item.tags || []), clean].slice(0, 10));
    }
    setNewTagText('');
    setAddingTagId(null);
  };

  const handleRemoveTag = (item: VocabItem, tagToRemove: string) => {
    onUpdateTags(
      item.id,
      (item.tags || []).filter((t) => t !== tagToRemove)
    );
  };

  return (
    <div className="max-w-5xl mx-auto px-6 py-8">
      {/* Editorial header & summary stats */}
      <div
        className="flex flex-col md:flex-row md:items-end justify-between gap-6 pb-6 border-b"
        style={{ borderColor: 'var(--border-hairline)' }}
      >
        <div>
          <h1 className="font-display text-3xl font-semibold tracking-tight">
            个人生词本
          </h1>
          <div
            className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm"
            style={{ color: 'var(--text-secondary)' }}
          >
            <span>
              共收录{' '}
              <strong className="font-mono-num" style={{ color: 'var(--text-primary)' }}>
                {counts.total}
              </strong>{' '}
              词
            </span>
            <span aria-hidden="true">·</span>
            <span>
              新词{' '}
              <strong className="font-mono-num" style={{ color: 'var(--text-primary)' }}>
                {counts.new}
              </strong>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              学习中{' '}
              <strong className="font-mono-num" style={{ color: 'var(--text-primary)' }}>
                {counts.learning}
              </strong>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              已掌握{' '}
              <strong className="font-mono-num" style={{ color: 'var(--accent-ink)' }}>
                {counts.mastered}
              </strong>
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={filtered.length === 0}
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border text-xs font-medium transition-colors cursor-pointer disabled:opacity-40 whitespace-nowrap shrink-0"
            style={{
              borderColor: 'var(--border-strong)',
              backgroundColor: 'var(--bg-elevated)',
              color: 'var(--text-primary)',
            }}
          >
            <Download className="w-3.5 h-3.5" />
            导出 CSV (Anki)
          </button>
          <button
            type="button"
            disabled={filtered.length === 0}
            onClick={handleExportJson}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border text-xs font-medium transition-colors cursor-pointer disabled:opacity-40 whitespace-nowrap shrink-0"
            style={{
              borderColor: 'var(--border-strong)',
              backgroundColor: 'var(--bg-elevated)',
              color: 'var(--text-primary)',
            }}
          >
            <Download className="w-3.5 h-3.5" />
            导出 JSON
          </button>
          <button
            type="button"
            disabled={vocab.length === 0}
            onClick={onStartFlashcards}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer disabled:opacity-40 whitespace-nowrap shrink-0"
            style={{
              backgroundColor: 'var(--accent-primary)',
              color: 'var(--accent-on-primary)',
            }}
          >
            <Layers className="w-3.5 h-3.5" />
            开始闪卡复习
          </button>
        </div>
      </div>

      {/* Filter bar */}
      <div className="py-5 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-md">
          <Search
            className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2"
            style={{ color: 'var(--text-muted)' }}
          />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="搜索单词、多词性释义、原句或来源文档…"
            className="w-full pl-9 pr-3 py-2 text-sm rounded-lg border focus:outline-none"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-hairline)',
              color: 'var(--text-primary)',
            }}
          />
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {/* Mastery segmented filter */}
          <div
            className="inline-flex items-center p-1 rounded-lg border"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-hairline)',
            }}
          >
            {(['all', 'new', 'learning', 'mastered'] as const).map((level) => {
              const active = masteryFilter === level;
              return (
                <button
                  key={level}
                  type="button"
                  onClick={() => setMasteryFilter(level)}
                  className="px-3 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0"
                  style={{
                    backgroundColor: active ? 'var(--bg-elevated)' : 'transparent',
                    color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                  }}
                >
                  {level === 'all' ? '全部' : MASTERY_LABELS[level]}
                </button>
              );
            })}
          </div>

          {allTags.length > 0 && (
            <select
              aria-label="按标签筛选"
              value={tagFilter}
              onChange={(e) => setTagFilter(e.target.value)}
              className="px-3 py-2 rounded-lg border text-xs font-medium focus:outline-none cursor-pointer"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-hairline)',
                color: 'var(--text-primary)',
              }}
            >
              <option value="all">全部标签</option>
              {allTags.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {/* Empty state */}
      {vocab.length === 0 ? (
        <div
          className="mt-6 rounded-xl border p-12 text-center"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-hairline)',
          }}
        >
          <BookOpen
            className="w-8 h-8 mx-auto mb-3"
            style={{ color: 'var(--text-muted)' }}
          />
          <h3 className="font-display text-lg font-semibold mb-1.5">
            生词本还是空的
          </h3>
          <p
            className="text-sm max-w-md mx-auto leading-relaxed"
            style={{ color: 'var(--text-secondary)' }}
          >
            在阅读工作台中划选或悬停任意英文单词，即可直连权威词典查看完整多词性释义并一键收藏，同时保留原句与页码锚点。
          </p>
        </div>
      ) : filtered.length === 0 ? (
        <div
          className="mt-6 rounded-xl border p-10 text-center text-sm"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-hairline)',
            color: 'var(--text-secondary)',
          }}
        >
          没有符合当前筛选条件的生词。
        </div>
      ) : (
        <div
          className="divide-y rounded-xl border overflow-hidden"
          style={{
            borderColor: 'var(--border-hairline)',
            backgroundColor: 'var(--bg-elevated)',
          }}
        >
          {filtered.map((item) => {
            const hasSenses = Boolean(item.senses && item.senses.length > 0);
            const isEnriching = Boolean(enrichingIds?.has(item.id));
            const canEnrich =
              !hasSenses && Boolean(onEnrichVocab) && canLookupInEnglishDict(item.word);
            const hasDistinctAccents = Boolean(
              item.phoneticUk && item.phoneticUs && item.phoneticUk !== item.phoneticUs
            );

            return (
              <article
                key={item.id}
                className="p-5 transition-colors"
                style={{ borderColor: 'var(--border-hairline)' }}
              >
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                  {/* Word header & full dictionary definitions */}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2.5 flex-wrap">
                      <h3 className="font-display text-xl font-semibold">
                        {item.word}
                      </h3>

                      {hasDistinctAccents ? (
                        <div
                          className="inline-flex items-center gap-2.5 text-xs"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          <button
                            type="button"
                            onClick={() =>
                              playPronunciation({
                                word: item.word,
                                audioUrl: item.audioUkUrl || item.audioUrl,
                                accent: 'uk',
                              })
                            }
                            className="inline-flex items-center gap-1 hover:opacity-75 cursor-pointer"
                            title="播放英式发音"
                          >
                            <span>英</span>
                            <span className="font-mono-num">{item.phoneticUk}</span>
                            <Volume2
                              className="w-3.5 h-3.5"
                              style={{ color: 'var(--accent-primary)' }}
                            />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              playPronunciation({
                                word: item.word,
                                audioUrl: item.audioUsUrl || item.audioUrl,
                                accent: 'us',
                              })
                            }
                            className="inline-flex items-center gap-1 hover:opacity-75 cursor-pointer"
                            title="播放美式发音"
                          >
                            <span>美</span>
                            <span className="font-mono-num">{item.phoneticUs}</span>
                            <Volume2
                              className="w-3.5 h-3.5"
                              style={{ color: 'var(--accent-primary)' }}
                            />
                          </button>
                        </div>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() =>
                              playPronunciation({
                                word: item.word,
                                audioUrl: item.audioUsUrl || item.audioUrl,
                                accent: 'us',
                              })
                            }
                            title="播放发音"
                            className="p-1 rounded hover:opacity-75 cursor-pointer"
                            style={{ color: 'var(--accent-primary)' }}
                          >
                            <Volume2 className="w-4 h-4" />
                          </button>
                          {(item.phoneticUs || item.phoneticUk || item.phonetic) && (
                            <span
                              className="font-mono-num text-xs"
                              style={{ color: 'var(--text-muted)' }}
                            >
                              {item.phoneticUs || item.phoneticUk || item.phonetic}
                            </span>
                          )}
                        </>
                      )}

                      {!hasSenses && item.partOfSpeech && (
                        <span
                          className="text-xs italic"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          {item.partOfSpeech}
                        </span>
                      )}

                      {item.examTags && item.examTags.length > 0 && (
                        <span
                          className="text-[11px] tracking-wide"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          · {item.examTags.join(' / ')}
                        </span>
                      )}
                    </div>

                    {/* Multi-POS authoritative senses */}
                    {hasSenses ? (
                      <div className="mt-2.5 space-y-1.5">
                        {item.senses!.map((sense, idx) => {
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
                                  <p
                                    className="text-sm font-medium leading-relaxed"
                                    style={{ color: 'var(--text-primary)' }}
                                  >
                                    {zhDef}
                                  </p>
                                )}
                                {enDef && (
                                  <p
                                    className="text-xs leading-relaxed mt-0.5"
                                    style={{ color: 'var(--text-secondary)' }}
                                  >
                                    {enDef}
                                  </p>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <p className="mt-1.5 text-sm font-medium leading-relaxed">
                        {item.translation}
                      </p>
                    )}

                    {/* Word forms */}
                    {item.wordForms && item.wordForms.length > 0 && (
                      <div
                        className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {item.wordForms.map((wf, idx) => (
                          <span key={`${wf.label}-${idx}`}>
                            {wf.label}{' '}
                            <span style={{ color: 'var(--text-secondary)' }}>
                              {wf.value}
                            </span>
                          </span>
                        ))}
                      </div>
                    )}

                    {/* Contextual nuance note if user requested AI analysis */}
                    {item.contextMeaning && (
                      <p
                        className="mt-2 text-xs leading-relaxed flex items-start gap-1.5"
                        style={{ color: 'var(--text-secondary)' }}
                      >
                        <Sparkles
                          className="w-3.5 h-3.5 shrink-0 mt-0.5"
                          style={{ color: 'var(--accent-primary)' }}
                        />
                        <span>
                          <strong style={{ color: 'var(--text-primary)' }}>文中语境：</strong>
                          {item.contextMeaning}
                        </span>
                      </p>
                    )}

                    {item.contextSentence && (
                      <p
                        className="mt-3 pt-2.5 border-t font-serif-read text-sm italic leading-relaxed"
                        style={{
                          borderColor: 'var(--border-hairline)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        “{item.contextSentence}”
                      </p>
                    )}

                    {/* Clean unboxed metadata + interactive tags */}
                    <div
                      className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      <span>{item.docTitle || '未关联文档'}</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono-num">第 {item.pageNumber || 1} 页</span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono-num">复习 {item.reviewCount} 次</span>

                      {canEnrich && (
                        <>
                          <span aria-hidden="true">·</span>
                          <button
                            type="button"
                            disabled={isEnriching}
                            onClick={() => onEnrichVocab?.(item)}
                            className="inline-flex items-center gap-1 hover:underline cursor-pointer disabled:opacity-50"
                            style={{ color: 'var(--accent-ink)' }}
                          >
                            {isEnriching ? (
                              <>
                                <Loader2 className="w-3 h-3 animate-spin" />
                                补全中…
                              </>
                            ) : (
                              <>
                                <BookOpen className="w-3 h-3" />
                                补全权威词典释义
                              </>
                            )}
                          </button>
                        </>
                      )}

                      {(item.tags || []).length > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <div className="inline-flex items-center flex-wrap gap-2">
                            {item.tags.map((tag) => (
                              <span
                                key={tag}
                                className="inline-flex items-center gap-1"
                                style={{ color: 'var(--accent-primary)' }}
                              >
                                #{tag}
                                <button
                                  type="button"
                                  aria-label={`移除标签 ${tag}`}
                                  onClick={() => handleRemoveTag(item, tag)}
                                  className="hover:opacity-70 cursor-pointer"
                                >
                                  <X className="w-3 h-3" />
                                </button>
                              </span>
                            ))}
                          </div>
                        </>
                      )}

                      {addingTagId === item.id ? (
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            handleAddTagSubmit(item);
                          }}
                          className="inline-flex items-center gap-1"
                        >
                          <input
                            type="text"
                            autoFocus
                            value={newTagText}
                            onChange={(e) => setNewTagText(e.target.value)}
                            onBlur={() => handleAddTagSubmit(item)}
                            placeholder="输入标签"
                            className="w-24 px-1.5 py-0.5 text-xs border rounded bg-transparent focus:outline-none"
                            style={{
                              borderColor: 'var(--border-strong)',
                              color: 'var(--text-primary)',
                            }}
                          />
                        </form>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setAddingTagId(item.id);
                            setNewTagText('');
                          }}
                          className="inline-flex items-center gap-0.5 hover:underline cursor-pointer"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          <Plus className="w-3 h-3" />
                          加标签
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Right actions */}
                  <div className="flex sm:flex-col items-center sm:items-end gap-2 shrink-0">
                    <div
                      className="inline-flex items-center p-0.5 rounded-lg border"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--border-hairline)',
                      }}
                    >
                      {(['new', 'learning', 'mastered'] as MasteryLevel[]).map((lvl) => {
                        const active = item.mastery === lvl;
                        return (
                          <button
                            key={lvl}
                            type="button"
                            onClick={() => onUpdateMastery(item.id, lvl)}
                            className="px-2 py-1 rounded text-[11px] font-medium transition-colors cursor-pointer whitespace-nowrap"
                            style={{
                              backgroundColor: active
                                ? lvl === 'mastered'
                                  ? 'var(--accent-ink-soft)'
                                  : 'var(--bg-elevated)'
                                : 'transparent',
                              color: active
                                ? lvl === 'mastered'
                                  ? 'var(--accent-ink)'
                                  : 'var(--text-primary)'
                                : 'var(--text-muted)',
                            }}
                          >
                            {MASTERY_LABELS[lvl]}
                          </button>
                        );
                      })}
                    </div>

                    <div className="flex items-center gap-2">
                      {item.docId && (
                        <button
                          type="button"
                          onClick={() => onJumpToSource(item)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border text-xs font-medium transition-colors cursor-pointer whitespace-nowrap"
                          style={{
                            borderColor: 'var(--border-strong)',
                            color: 'var(--accent-primary)',
                            backgroundColor: 'var(--bg-canvas)',
                          }}
                        >
                          定位原文
                          <ArrowUpRight className="w-3.5 h-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onDeleteVocab(item.id)}
                        title="删除生词"
                        className="p-1.5 rounded-md hover:text-red-600 transition-colors cursor-pointer"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
};
