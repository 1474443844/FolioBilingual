import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Cpu,
  FileText,
  HardDrive,
  Languages,
  Loader2,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Pause,
  Server,
  Sun,
  Trash2,
  Upload,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type {
  AppSection,
  DocumentRecord,
  LlmSettings,
  MasteryLevel,
  ParagraphBlock,
  ReaderPreferences,
  ReaderViewMode,
  SelectionPopoverState,
  SyncBundle,
  ThemeMode,
  ToastMessage,
  VocabItem,
  WebDavConfig,
  WordLookupResult,
} from './types';
import {
  buildSampleDocuments,
  disposePdfDocument,
  extractPageParagraphs,
  extractPageRange,
  extractPdfOutline,
  loadPdfDocument,
  type PdfDocumentProxy,
} from './lib/pdfEngine';
import {
  DEFAULT_BUILTIN_MODEL,
  clearAllLocalReadingData,
  deletePdfBytes,
  loadActiveDocId,
  loadDocParagraphs,
  loadLlmSettings,
  loadLocalDocs,
  loadLocalTranslations,
  loadLocalVocab,
  loadPdfBytes,
  loadReaderPreferences,
  loadTheme,
  loadWebDavConfig,
  mergeTranslationMaps,
  mergeVocabLists,
  sanitizeId,
  saveActiveDocId,
  saveDocParagraphs,
  saveLlmSettings,
  saveLocalDocs,
  saveLocalTranslations,
  saveLocalVocab,
  savePdfBytes,
  saveReaderPreferences,
  saveTheme,
  saveWebDavConfig,
} from './lib/storage';
import {
  lookupDictionary,
  lookupFreeDictionary,
  lookupWord,
  pushToWebDav,
  translateParagraphBatch,
} from './lib/api';
import { VirtualizedPdfViewer, type PdfJumpRequest } from './components/VirtualizedPdfViewer';
import { BilingualColumn } from './components/BilingualColumn';
import { SelectionPopover } from './components/SelectionPopover';
import { VocabularyView } from './components/VocabularyView';
import { FlashcardView } from './components/FlashcardView';
import { SyncSettingsView, type SettingsTab } from './components/SyncSettingsView';

export default function App() {
  const [section, setSection] = useState<AppSection>('reader');
  const [theme, setTheme] = useState<ThemeMode>(() => loadTheme());
  const [viewMode, setViewMode] = useState<ReaderViewMode>('split');
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1200 : true
  );
  const [fitWidth, setFitWidth] = useState(true);
  const [scale, setScale] = useState(1.0);
  const [effectiveScale, setEffectiveScale] = useState(1.0);

  const [docs, setDocs] = useState<DocumentRecord[]>([]);
  const [activeDocId, setActiveDocId] = useState<string | null>(null);
  const [pdfDoc, setPdfDoc] = useState<PdfDocumentProxy | null>(null);
  const [pdfLoading, setPdfLoading] = useState(true);

  const [translations, setTranslations] = useState<Record<string, Record<string, string>>>(() =>
    loadLocalTranslations()
  );
  const [vocab, setVocab] = useState<VocabItem[]>(() => loadLocalVocab());
  const [webDavConfig, setWebDavConfig] = useState<WebDavConfig>(() => loadWebDavConfig());
  const [llmSettings, setLlmSettings] = useState<LlmSettings>(() => loadLlmSettings());
  const [readerPrefs, setReaderPrefs] = useState<ReaderPreferences>(() =>
    loadReaderPreferences()
  );
  const readerPrefsRef = useRef(readerPrefs);
  readerPrefsRef.current = readerPrefs;
  const [settingsInitialTab, setSettingsInitialTab] = useState<SettingsTab>('preferences');
  const wordLookupCacheRef = useRef<Map<string, WordLookupResult>>(new Map());
  const dictLookupCacheRef = useRef<Map<string, WordLookupResult | null>>(new Map());
  const [enrichingVocabIds, setEnrichingVocabIds] = useState<Set<string>>(() => new Set());

  const activeCustomProvider = useMemo(() => {
    if (llmSettings.mode !== 'custom') return null;
    return (
      llmSettings.profiles.find((p) => p.id === llmSettings.activeProfileId) ||
      llmSettings.profiles[0] ||
      null
    );
  }, [llmSettings]);
  const activeBuiltinModel = llmSettings.builtinModel?.trim() || DEFAULT_BUILTIN_MODEL;
  const activeCustomProviderRef = useRef(activeCustomProvider);
  activeCustomProviderRef.current = activeCustomProvider;
  const builtinModelRef = useRef(activeBuiltinModel);
  builtinModelRef.current = activeBuiltinModel;
  const builtinRequestConfigRef = useRef(llmSettings.builtinRequestConfig || '');
  builtinRequestConfigRef.current = llmSettings.builtinRequestConfig || '';

  const [activeParagraphId, setActiveParagraphId] = useState<string | null>(null);
  const [highlightedParagraphId, setHighlightedParagraphId] = useState<string | null>(null);
  const [translatingIds, setTranslatingIds] = useState<Set<string>>(new Set());
  const [fullTranslating, setFullTranslating] = useState(false);
  const [fullTranslateProgress, setFullTranslateProgress] = useState<{
    currentPage: number;
    totalPages: number;
  } | null>(null);
  const cancelFullTranslateRef = useRef(false);

  // Virtualized pagination & on-demand extraction state (keeps 500+ page PDFs responsive)
  const [currentPage, setCurrentPage] = useState(1);
  const [viewerInitialPage, setViewerInitialPage] = useState(1);
  const currentPageRef = useRef(1);
  currentPageRef.current = currentPage;
  const pendingJumpPageRef = useRef<{ docId: string; pageNumber: number } | null>(null);
  const [pageInput, setPageInput] = useState('1');
  const [jumpRequest, setJumpRequest] = useState<PdfJumpRequest | null>(null);
  const highlightTimerRef = useRef<number | null>(null);
  const [bilingualSyncTarget, setBilingualSyncTarget] = useState<{
    pageNumber: number;
    seq: number;
    instant?: boolean;
  } | null>(null);
  const [extractingPages, setExtractingPages] = useState<Set<number>>(() => new Set());
  const pdfDocRef = useRef<PdfDocumentProxy | null>(null);
  const bilingualScrollRef = useRef<HTMLDivElement>(null);
  const interleavedScrollRef = useRef<HTMLDivElement>(null);
  const justImportedRef = useRef<{ docId: string; pdfDoc: PdfDocumentProxy } | null>(null);
  const extractingInFlightRef = useRef<Set<string>>(new Set());
  const activeDocIdRef = useRef<string | null>(activeDocId);
  activeDocIdRef.current = activeDocId;

  const [selectionPopover, setSelectionPopover] = useState<SelectionPopoverState | null>(null);
  const selectionPopoverRef = useRef<SelectionPopoverState | null>(null);
  selectionPopoverRef.current = selectionPopover;
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  // WebDAV auto-sync state
  const [webDavAutoSyncing, setWebDavAutoSyncing] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const vocabRef = useRef(vocab);
  vocabRef.current = vocab;
  const translationsRef = useRef(translations);
  translationsRef.current = translations;
  const docsRef = useRef(docs);
  docsRef.current = docs;
  const libraryBootedRef = useRef(false);
  const webDavConfigRef = useRef(webDavConfig);
  webDavConfigRef.current = webDavConfig;
  const autoSyncTimerRef = useRef<number | null>(null);

  const pushToast = useCallback((type: ToastMessage['type'], text: string) => {
    const id = `t_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    setToasts((prev) => [...prev.slice(-3), { id, type, text }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3400);
  }, []);

  // Apply Light / Sepia / Dark theme classes to <html>
  useEffect(() => {
    const root = document.documentElement;
    root.classList.remove('dark', 'sepia');
    if (theme === 'dark') root.classList.add('dark');
    else if (theme === 'sepia') root.classList.add('sepia');
    saveTheme(theme);
  }, [theme]);

  // Persist local vocab & translations
  useEffect(() => {
    saveLocalVocab(vocab);
  }, [vocab]);

  useEffect(() => {
    saveLocalTranslations(translations);
  }, [translations]);

  useEffect(() => {
    if (libraryBootedRef.current) {
      saveLocalDocs(docs);
    }
  }, [docs]);

  // Close floating dictionary popover when navigating away from the reading workspace
  useEffect(() => {
    if (section !== 'reader') {
      setSelectionPopover(null);
    }
  }, [section]);

  // Persist reading page progress onto the active document (debounced so fast scrolling stays smooth)
  useEffect(() => {
    if (!activeDocId) return;
    const timer = window.setTimeout(() => {
      setDocs((prev) => {
        let changed = false;
        const next = prev.map((d) => {
          if (d.id !== activeDocId) return d;
          const clamped = Math.min(Math.max(1, d.pageCount || 1), Math.max(1, currentPage));
          if (d.currentPage === clamped) return d;
          changed = true;
          return { ...d, currentPage: clamped };
        });
        return changed ? next : prev;
      });
    }, 300);
    return () => window.clearTimeout(timer);
  }, [activeDocId, currentPage]);

  // Initialize library from local storage without auto-importing sample documents
  useEffect(() => {
    let cancelled = false;
    try {
      const savedDocs = loadLocalDocs();
      if (cancelled) return;
      libraryBootedRef.current = true;
      setDocs(savedDocs);
      const preferredId = loadActiveDocId();
      const target =
        savedDocs.find((d) => d.id === preferredId) || savedDocs[0] || null;
      if (target) {
        setActiveDocId(target.id);
      } else {
        saveActiveDocId(null);
        setPdfLoading(false);
      }
    } catch (err) {
      console.error('Failed to initialize library:', err);
      libraryBootedRef.current = true;
      setPdfLoading(false);
    }
    return () => {
      cancelled = true;
    };
  }, []);

  const activeDoc = useMemo(
    () => docs.find((d) => d.id === activeDocId) || null,
    [docs, activeDocId]
  );

  const activeDocTranslations = useMemo(
    () => (activeDoc ? translations[activeDoc.id] || {} : {}),
    [activeDoc, translations]
  );

  // Extract paragraphs on demand for a small window of pages (never blocks on 500-page PDFs)
  const ensurePagesExtracted = useCallback(
    async (
      docId: string,
      pdfInstance: PdfDocumentProxy,
      pageNumbers: number[],
      options?: { force?: boolean }
    ): Promise<ParagraphBlock[]> => {
      const validPages = Array.from(
        new Set(pageNumbers.filter((p) => p >= 1 && p <= pdfInstance.numPages))
      );
      if (validPages.length === 0) return [];

      const currentDoc = docsRef.current.find((d) => d.id === docId);
      const isLegacyFullyExtracted =
        currentDoc &&
        currentDoc.extractedPages === undefined &&
        currentDoc.paragraphs.length > 0;
      const alreadyExtracted = new Set<number>(
        options?.force
          ? []
          : isLegacyFullyExtracted
          ? Array.from({ length: pdfInstance.numPages }, (_, i) => i + 1)
          : currentDoc?.extractedPages || []
      );

      const missing = validPages.filter(
        (p) => !alreadyExtracted.has(p) && !extractingInFlightRef.current.has(`${docId}:${p}`)
      );

      if (missing.length === 0) {
        return (currentDoc?.paragraphs || []).filter((p) => validPages.includes(p.pageNumber));
      }

      missing.forEach((p) => extractingInFlightRef.current.add(`${docId}:${p}`));
      if (activeDocIdRef.current === docId) {
        setExtractingPages((prev) => {
          const next = new Set(prev);
          missing.forEach((p) => next.add(p));
          return next;
        });
      }

      const newlyExtracted: ParagraphBlock[] = [];
      const completedPages: number[] = [];

      try {
        for (const pageNum of missing) {
          if (pdfDocRef.current !== pdfInstance) break;
          try {
            const pageBlocks = await extractPageParagraphs(pdfInstance, pageNum);
            newlyExtracted.push(...pageBlocks);
            completedPages.push(pageNum);
          } catch (err) {
            console.warn(`Failed to extract page ${pageNum}:`, err);
          }
        }

        if (completedPages.length > 0) {
          const completedSet = new Set(completedPages);

          // Persist to IndexedDB using the latest doc snapshot (avoid relying on synchronous execution inside React 18/19 setDocs updater)
          const snapshotDoc = docsRef.current.find((d) => d.id === docId);
          if (snapshotDoc) {
            const snapExistingParas = snapshotDoc.paragraphs.filter(
              (p) => !completedSet.has(p.pageNumber)
            );
            const snapMergedParas = [...snapExistingParas, ...newlyExtracted].sort(
              (a, b) => a.pageNumber - b.pageNumber || a.indexOnPage - b.indexOnPage
            );
            const snapExistingExtracted =
              snapshotDoc.extractedPages !== undefined
                ? snapshotDoc.extractedPages
                : Array.from(new Set(snapshotDoc.paragraphs.map((p) => p.pageNumber)));
            const snapMergedExtracted = Array.from(
              new Set([...snapExistingExtracted, ...completedPages])
            ).sort((a, b) => a - b);
            void saveDocParagraphs(docId, snapMergedParas, snapMergedExtracted).catch(() => {});
          }

          setDocs((prev) =>
            prev.map((doc) => {
              if (doc.id !== docId) return doc;
              const existingParas = doc.paragraphs.filter(
                (p) => !completedSet.has(p.pageNumber)
              );
              const mergedParas = [...existingParas, ...newlyExtracted].sort(
                (a, b) => a.pageNumber - b.pageNumber || a.indexOnPage - b.indexOnPage
              );
              const existingExtracted =
                doc.extractedPages !== undefined
                  ? doc.extractedPages
                  : Array.from(new Set(doc.paragraphs.map((p) => p.pageNumber)));
              const mergedExtracted = Array.from(
                new Set([...existingExtracted, ...completedPages])
              ).sort((a, b) => a - b);

              return {
                ...doc,
                paragraphs: mergedParas,
                extractedPages: mergedExtracted,
              };
            })
          );
        }

        const latestDoc = docsRef.current.find((d) => d.id === docId);
        const existingValid = (latestDoc?.paragraphs || []).filter(
          (p) => validPages.includes(p.pageNumber) && !completedPages.includes(p.pageNumber)
        );
        return [...existingValid, ...newlyExtracted].sort(
          (a, b) => a.pageNumber - b.pageNumber || a.indexOnPage - b.indexOnPage
        );
      } finally {
        missing.forEach((p) => extractingInFlightRef.current.delete(`${docId}:${p}`));
        if (activeDocIdRef.current === docId) {
          setExtractingPages((prev) => {
            const next = new Set(prev);
            missing.forEach((p) => next.delete(p));
            return next;
          });
        }
      }
    },
    []
  );

  const handleReextractPage = useCallback(
    (pageNumber: number) => {
      if (!activeDocIdRef.current || !pdfDocRef.current) return;
      void ensurePagesExtracted(activeDocIdRef.current, pdfDocRef.current, [pageNumber], {
        force: true,
      });
    },
    [ensurePagesExtracted]
  );

  // Clean up active PDF.js worker instance on unmount
  useEffect(() => {
    return () => {
      const prev = pdfDocRef.current;
      pdfDocRef.current = null;
      if (prev) {
        void disposePdfDocument(prev);
      }
    };
  }, []);

  // Load PDF binary + cached paragraphs from IndexedDB whenever activeDocId changes
  useEffect(() => {
    if (!activeDocId) {
      const prev = pdfDocRef.current;
      pdfDocRef.current = null;
      if (prev) void disposePdfDocument(prev);
      setPdfDoc(null);
      setPdfLoading(false);
      if (libraryBootedRef.current) {
        saveActiveDocId(null);
      }
      return;
    }

    let cancelled = false;
    saveActiveDocId(activeDocId);

    // Restore either an explicit jump target (e.g. from vocab source link) or the document's last read page
    const docRecord = docsRef.current.find((d) => d.id === activeDocId);
    const pendingJump =
      pendingJumpPageRef.current && pendingJumpPageRef.current.docId === activeDocId
        ? pendingJumpPageRef.current.pageNumber
        : null;
    if (pendingJump !== null) {
      pendingJumpPageRef.current = null;
    }
    const maxPages = Math.max(1, docRecord?.pageCount || 1);
    const restoredPage = Math.min(
      maxPages,
      Math.max(1, pendingJump ?? docRecord?.currentPage ?? 1)
    );

    setCurrentPage(restoredPage);
    setViewerInitialPage(restoredPage);
    setPageInput(String(restoredPage));
    setJumpRequest(null);
    setBilingualSyncTarget(
      restoredPage > 1 ? { pageNumber: restoredPage, seq: Date.now(), instant: true } : null
    );
    setExtractingPages(new Set());
    if (restoredPage <= 1) {
      bilingualScrollRef.current?.scrollTo({ top: 0 });
      interleavedScrollRef.current?.scrollTo({ top: 0 });
    }

    // Fast path: document was just imported and its PdfDocumentProxy is already loaded in memory
    if (justImportedRef.current && justImportedRef.current.docId === activeDocId) {
      const preloaded = justImportedRef.current.pdfDoc;
      justImportedRef.current = null;
      pdfDocRef.current = preloaded;
      setPdfDoc(preloaded);
      setPdfLoading(false);
      return;
    }

    async function loadActivePdf() {
      setPdfLoading(true);
      const prevPdf = pdfDocRef.current;
      pdfDocRef.current = null;
      setPdfDoc(null);
      if (prevPdf) {
        void disposePdfDocument(prevPdf);
      }

      try {
        const [rawBytes, cachedParagraphs] = await Promise.all([
          loadPdfBytes(activeDocId!),
          loadDocParagraphs(activeDocId!).catch(() => null),
        ]);
        if (cancelled) return;

        // Hydrate cached paragraphs from IndexedDB (needed for large PDFs omitted from localStorage)
        if (cachedParagraphs && cachedParagraphs.paragraphs.length > 0) {
          // Only mark pages that actually have cached paragraphs as already extracted on reload,
          // so any previously failed/empty page self-heals automatically while non-empty pages load instantly.
          const derivedPages = Array.from(
            new Set(cachedParagraphs.paragraphs.map((p) => p.pageNumber))
          ).sort((a, b) => a - b);
          setDocs((prev) =>
            prev.map((d) =>
              d.id === activeDocId &&
              cachedParagraphs.paragraphs.length >= d.paragraphs.length
                ? {
                    ...d,
                    paragraphs: cachedParagraphs.paragraphs,
                    extractedPages: derivedPages,
                  }
                : d
            )
          );
        } else {
          // Ensure stale extractedPages metadata never suppresses extraction when no paragraphs are cached
          setDocs((prev) =>
            prev.map((d) =>
              d.id === activeDocId &&
              d.paragraphs.length === 0 &&
              d.extractedPages &&
              d.extractedPages.length > 0
                ? { ...d, extractedPages: [] }
                : d
            )
          );
        }

        let bytes = rawBytes;
        // If sample doc bytes were evicted, regenerate transparently
        if (!bytes) {
          const currentRecord = docsRef.current.find((d) => d.id === activeDocId);
          if (currentRecord?.isSample) {
            const samples = await buildSampleDocuments();
            const match = samples.find((s) => s.record.id === activeDocId);
            if (match) {
              bytes = match.bytes;
              await savePdfBytes(match.record.id, match.bytes);
            }
          }
        }
        if (cancelled) return;
        if (!bytes) {
          setPdfDoc(null);
          setPdfLoading(false);
          return;
        }

        const loaded = await loadPdfDocument(bytes, { transfer: true });
        if (cancelled) {
          void disposePdfDocument(loaded);
          return;
        }
        pdfDocRef.current = loaded;
        setPdfDoc(loaded);

        // Lazily populate PDF native bookmarks if missing
        const currentRecord = docsRef.current.find((d) => d.id === activeDocId);
        if (currentRecord && !currentRecord.isSample && currentRecord.outline === undefined) {
          void extractPdfOutline(loaded).then((outline) => {
            if (cancelled) return;
            setDocs((prev) =>
              prev.map((d) => (d.id === activeDocId ? { ...d, outline } : d))
            );
          });
        }
      } catch (err) {
        console.error('Failed to open PDF document:', err);
        pushToast('error', 'PDF 文档渲染失败，请重新导入该文件。');
        setPdfDoc(null);
      } finally {
        if (!cancelled) setPdfLoading(false);
      }
    }

    void loadActivePdf();
    return () => {
      cancelled = true;
    };
  }, [activeDocId, pushToast]);

  // Automatically extract paragraphs for the active reading window as user scrolls or turns pages
  useEffect(() => {
    if (!activeDocId || !pdfDoc) return;
    const windowPages =
      viewMode === 'interleaved'
        ? [currentPage, currentPage + 1, currentPage + 2]
        : [currentPage - 1, currentPage, currentPage + 1];
    void ensurePagesExtracted(activeDocId, pdfDoc, windowPages);
  }, [activeDocId, pdfDoc, currentPage, viewMode, ensurePagesExtracted]);

  // Sync bundle helper & debounced WebDAV auto-sync
  const buildSyncBundle = useCallback(
    (): SyncBundle => ({
      version: 1,
      exportedAt: new Date().toISOString(),
      vocab: vocabRef.current,
      translations: translationsRef.current,
      docMeta: docsRef.current.map((d) => ({
        id: d.id,
        title: d.title,
        fileName: d.fileName,
        pageCount: d.pageCount,
        currentPage: d.currentPage,
        isSample: d.isSample,
        updatedAt: d.updatedAt,
      })),
    }),
    []
  );

  const scheduleWebDavAutoSync = useCallback(() => {
    const cfg = webDavConfigRef.current;
    if (!cfg.autoSync || !cfg.url.trim() || !cfg.username.trim() || !cfg.password) {
      return;
    }
    if (autoSyncTimerRef.current !== null) {
      window.clearTimeout(autoSyncTimerRef.current);
    }
    autoSyncTimerRef.current = window.setTimeout(async () => {
      autoSyncTimerRef.current = null;
      const latestCfg = webDavConfigRef.current;
      if (
        !latestCfg.autoSync ||
        !latestCfg.url.trim() ||
        !latestCfg.username.trim() ||
        !latestCfg.password
      ) {
        return;
      }
      setWebDavAutoSyncing(true);
      try {
        const res = await pushToWebDav(latestCfg, buildSyncBundle());
        const updated: WebDavConfig = { ...latestCfg, lastSyncedAt: res.syncedAt };
        setWebDavConfig(updated);
        saveWebDavConfig(updated);
      } catch (err) {
        const msg = err instanceof Error ? err.message : '网络异常';
        pushToast('error', `WebDAV 自动同步失败：${msg}`);
      } finally {
        setWebDavAutoSyncing(false);
      }
    }, 2500);
  }, [buildSyncBundle, pushToast]);

  useEffect(() => {
    return () => {
      if (autoSyncTimerRef.current !== null) {
        window.clearTimeout(autoSyncTimerRef.current);
      }
    };
  }, []);

  // Import local PDF file (zero-copy Blob storage + lazy extraction for instant large-PDF opening)
  const handleImportPdfFile = async (file: File) => {
    if (!file.name.toLowerCase().endsWith('.pdf') && file.type !== 'application/pdf') {
      pushToast('error', '请选择标准 PDF 格式的文件。');
      return;
    }
    setPdfLoading(true);
    try {
      const docId = sanitizeId(
        `doc_${Date.now()}_${file.name.replace(/\.pdf$/i, '').slice(0, 32)}`
      );
      const title = file.name.replace(/\.pdf$/i, '');

      // Persist raw File Blob directly in IndexedDB in parallel with reading bytes for PDF.js
      const [buffer] = await Promise.all([
        file.arrayBuffer(),
        savePdfBytes(docId, file),
      ]);

      const loaded = await loadPdfDocument(new Uint8Array(buffer), { transfer: true });

      // Extract only the first 3 pages + native outline immediately; remaining pages extract on demand
      const initialPageCount = Math.min(3, loaded.numPages);
      const initialPages = Array.from({ length: initialPageCount }, (_, i) => i + 1);
      const [initialExtraction, outline] = await Promise.all([
        extractPageRange(loaded, initialPages),
        extractPdfOutline(loaded),
      ]);
      const paragraphs = initialExtraction.paragraphs;

      const now = Date.now();
      const record: DocumentRecord = {
        id: docId,
        title,
        fileName: file.name,
        pageCount: loaded.numPages,
        currentPage: 1,
        isSample: false,
        hasLocalPdf: true,
        paragraphs,
        extractedPages: initialExtraction.extractedPages,
        outline,
        createdAt: now,
        updatedAt: now,
      };

      void saveDocParagraphs(docId, paragraphs, initialExtraction.extractedPages).catch(() => {});

      const prevPdf = pdfDocRef.current;
      if (prevPdf) {
        void disposePdfDocument(prevPdf);
      }
      justImportedRef.current = { docId, pdfDoc: loaded };
      pdfDocRef.current = loaded;

      setDocs((prev) => [record, ...prev]);
      setActiveDocId(docId);
      setPdfDoc(loaded);
      setCurrentPage(1);
      setViewerInitialPage(1);
      setPageInput('1');
      setJumpRequest(null);
      setSection('reader');
      setPdfLoading(false);

      pushToast(
        'success',
        loaded.numPages > initialPageCount
          ? `已快速导入「${title}」（共 ${loaded.numPages} 页，已开启按需流式渲染）。`
          : `已导入「${title}」（共 ${loaded.numPages} 页，提取 ${paragraphs.length} 个段落）。`
      );
    } catch (err) {
      console.error('PDF import failed:', err);
      pushToast('error', '无法解析该 PDF 文件，请确认文件未损坏或加密。');
      setPdfLoading(false);
    }
  };

  const handleDeleteDoc = async (docId: string) => {
    const target = docs.find((d) => d.id === docId);
    if (!target) return;
    await deletePdfBytes(docId).catch(() => {});
    setDocs((prev) => {
      const next = prev.filter((d) => d.id !== docId);
      if (activeDocId === docId) {
        setActiveDocId(next[0]?.id || null);
      }
      return next;
    });
    pushToast('info', `已从本地书架移除「${target.title}」。`);
  };

  const handleLoadSampleDocs = async () => {
    try {
      setPdfLoading(true);
      const samples = await buildSampleDocuments();
      for (const sample of samples) {
        await savePdfBytes(sample.record.id, sample.bytes);
      }
      const records = samples.map((s) => s.record);
      setDocs((prev) => {
        const existingIds = new Set(prev.map((d) => d.id));
        const toAdd = records.filter((r) => !existingIds.has(r.id));
        return [...toAdd, ...prev];
      });
      if (records[0]) {
        setActiveDocId(records[0].id);
      } else {
        setPdfLoading(false);
      }
      pushToast('success', `已载入 ${records.length} 篇示例文档，可随时从书架移除。`);
    } catch (err) {
      console.error('Failed to load sample documents:', err);
      setPdfLoading(false);
      pushToast('error', '示例文档生成失败，请重试。');
    }
  };

  // Word selection / hover lookup: authoritative dictionary FIRST, LLM only for phrases/misses or opt-in context
  const handleTextSelection = useCallback(
    async (
      payload: {
        word: string;
        contextSentence: string;
        pageNumber: number;
        paragraphId: string;
        x: number;
        y: number;
      },
      options?: {
        bypassCache?: boolean;
        originWord?: string;
        originResult?: WordLookupResult | null;
      }
    ) => {
      const originMeta =
        options?.originWord &&
        options.originWord.trim().toLowerCase() !== payload.word.trim().toLowerCase()
          ? {
              originWord: options.originWord,
              originResult: options.originResult ?? null,
            }
          : { originWord: undefined, originResult: undefined };

      const cleanedForDict = payload.word
        .replace(/[\u2018\u2019]/g, "'")
        .replace(/[\u2010-\u2015]/g, '-')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/^[^a-zA-Z]+|[^a-zA-Z]+$/g, '');

      const isEnglishDictCandidate =
        cleanedForDict.length > 0 &&
        cleanedForDict.length <= 48 &&
        /^[a-zA-Z][a-zA-Z'-]*(?:\s+[a-zA-Z][a-zA-Z'-]*)?$/.test(cleanedForDict);

      const preferLlm = readerPrefsRef.current.lookupEngine === 'llm';
      const providerKey = activeCustomProviderRef.current
        ? `${activeCustomProviderRef.current.id}:${activeCustomProviderRef.current.customRequestBody || ''}:${JSON.stringify(activeCustomProviderRef.current.customHeaders || {})}`
        : `builtin:${builtinModelRef.current}:${builtinRequestConfigRef.current}`;
      const contextCacheKey = `${preferLlm ? 'llm' : 'dict'}::${providerKey}::${payload.word
        .trim()
        .toLowerCase()}::${payload.contextSentence.trim().slice(0, 80)}`;
      const dictCacheKey = cleanedForDict.toLowerCase();

      if (!options?.bypassCache) {
        // Check engine-scoped context cache (includes AI-enriched or LLM results for this exact word + sentence)
        const cachedFull = wordLookupCacheRef.current.get(contextCacheKey);
        if (cachedFull) {
          setSelectionPopover({
            ...payload,
            ...originMeta,
            loading: false,
            result: cachedFull,
            error: null,
            contextLoading: false,
            contextError: null,
          });
          return;
        }
        // In dictionary-first mode, check authoritative dictionary cache (instant across any sentence)
        if (!preferLlm && isEnglishDictCandidate && dictLookupCacheRef.current.has(dictCacheKey)) {
          const cachedDict = dictLookupCacheRef.current.get(dictCacheKey);
          if (cachedDict) {
            setSelectionPopover({
              ...payload,
              ...originMeta,
              loading: false,
              result: cachedDict,
              error: null,
              contextLoading: false,
              contextError: null,
            });
            return;
          }
        }
      }

      setSelectionPopover({
        ...payload,
        ...originMeta,
        loading: true,
        result: null,
        error: null,
        contextLoading: false,
        contextError: null,
      });

      const queryAuthoritativeDictionaries = async (): Promise<WordLookupResult | null> => {
        if (!isEnglishDictCandidate) return null;
        let resolvedFromDict = false;
        const cacheDictEntry = (entry: WordLookupResult) => {
          if (dictLookupCacheRef.current.size > 400) {
            const oldest = dictLookupCacheRef.current.keys().next().value;
            if (oldest) dictLookupCacheRef.current.delete(oldest);
          }
          dictLookupCacheRef.current.set(dictCacheKey, entry);
        };

        const freeDictPromise = lookupFreeDictionary(cleanedForDict)
          .then((freeEntry) => {
            if (freeEntry && !resolvedFromDict) {
              resolvedFromDict = true;
              cacheDictEntry(freeEntry);
              setSelectionPopover((curr) =>
                curr && curr.word === payload.word && curr.pageNumber === payload.pageNumber
                  ? { ...curr, loading: false, result: freeEntry, error: null }
                  : curr
              );
            }
            return freeEntry;
          })
          .catch(() => null);

        const bilingualDictPromise = lookupDictionary(cleanedForDict)
          .then((dictRes) => {
            if (dictRes.found && dictRes.entry) {
              resolvedFromDict = true;
              cacheDictEntry(dictRes.entry);
              setSelectionPopover((curr) => {
                if (!curr || curr.word !== payload.word || curr.pageNumber !== payload.pageNumber) {
                  return curr;
                }
                const preservedContext = curr.result?.contextMeaning || dictRes.entry!.contextMeaning;
                return {
                  ...curr,
                  loading: false,
                  result: {
                    ...dictRes.entry!,
                    contextMeaning: preservedContext,
                  },
                  error: null,
                };
              });
              return dictRes.entry;
            }
            return null;
          })
          .catch(() => null);

        const [freeEntry, bilingualEntry] = await Promise.all([
          freeDictPromise,
          bilingualDictPromise,
        ]);

        const best = bilingualEntry || freeEntry;
        if (!best) {
          dictLookupCacheRef.current.set(dictCacheKey, null);
        }
        return best;
      };

      const queryLlmContext = async (): Promise<WordLookupResult> => {
        const llmRaw = await lookupWord(
          payload.word,
          payload.contextSentence,
          activeCustomProviderRef.current,
          {
            model: builtinModelRef.current,
            requestConfig: builtinRequestConfigRef.current,
          }
        );
        const llmResult: WordLookupResult = {
          ...llmRaw,
          source: 'llm',
          sourceName: 'AI 语境解析',
        };
        if (wordLookupCacheRef.current.size > 200) {
          const oldestKey = wordLookupCacheRef.current.keys().next().value;
          if (oldestKey) wordLookupCacheRef.current.delete(oldestKey);
        }
        wordLookupCacheRef.current.set(contextCacheKey, llmResult);
        return llmResult;
      };

      try {
        if (preferLlm) {
          // LLM-first mode: call LLM with sentence context directly; fall back to dictionary if LLM errors
          try {
            const llmResult = await queryLlmContext();
            setSelectionPopover((curr) =>
              curr && curr.word === payload.word && curr.pageNumber === payload.pageNumber
                ? { ...curr, loading: false, result: llmResult, error: null }
                : curr
            );
            return;
          } catch (llmErr) {
            if (isEnglishDictCandidate) {
              const fallbackDict = await queryAuthoritativeDictionaries();
              if (fallbackDict) return;
            }
            throw llmErr;
          }
        } else {
          // Dictionary-first mode (default): query public Free Dictionary API + bilingual dictionary first (no LLM!)
          if (isEnglishDictCandidate) {
            const dictEntry = await queryAuthoritativeDictionaries();
            if (dictEntry) return;
          }

          // Fallback to LLM for multi-word phrases, Chinese text, or terms absent from dictionary
          const llmResult = await queryLlmContext();
          setSelectionPopover((curr) =>
            curr && curr.word === payload.word && curr.pageNumber === payload.pageNumber
              ? { ...curr, loading: false, result: llmResult, error: null }
              : curr
          );
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : '词语查询失败，请重试。';
        setSelectionPopover((curr) =>
          curr && curr.word === payload.word
            ? { ...curr, loading: false, error: msg }
            : curr
        );
      }
    },
    []
  );

  // Opt-in AI contextual nuance analysis: enriches authoritative dictionary entry without overwriting its senses
  const handleAnalyzeContextWithAi = useCallback(async () => {
    const current = selectionPopoverRef.current;
    if (!current || !current.result || !current.contextSentence) return;

    const targetWord = current.word;
    const targetSentence = current.contextSentence;

    setSelectionPopover((prev) =>
      prev && prev.word === targetWord
        ? { ...prev, contextLoading: true, contextError: null }
        : prev
    );

    try {
      const llmRes = await lookupWord(
        current.result.word || targetWord,
        targetSentence,
        activeCustomProviderRef.current,
        {
          model: builtinModelRef.current,
          requestConfig: builtinRequestConfigRef.current,
        }
      );

      const merged: WordLookupResult = {
        ...current.result,
        contextMeaning: llmRes.contextMeaning || llmRes.translation || '',
        exampleEn: current.result.exampleEn || llmRes.exampleEn || '',
        exampleZh: current.result.exampleZh || llmRes.exampleZh || '',
      };

      const preferLlm = readerPrefsRef.current.lookupEngine === 'llm';
      const providerKey = activeCustomProviderRef.current
        ? `${activeCustomProviderRef.current.id}:${activeCustomProviderRef.current.customRequestBody || ''}:${JSON.stringify(activeCustomProviderRef.current.customHeaders || {})}`
        : `builtin:${builtinModelRef.current}:${builtinRequestConfigRef.current}`;
      const contextCacheKey = `${preferLlm ? 'llm' : 'dict'}::${providerKey}::${targetWord
        .trim()
        .toLowerCase()}::${targetSentence.trim().slice(0, 80)}`;
      wordLookupCacheRef.current.set(contextCacheKey, merged);

      setSelectionPopover((prev) =>
        prev && prev.word === targetWord
          ? { ...prev, result: merged, contextLoading: false, contextError: null }
          : prev
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'AI 语境解析失败，请稍后重试。';
      setSelectionPopover((prev) =>
        prev && prev.word === targetWord
          ? { ...prev, contextLoading: false, contextError: msg }
          : prev
      );
    }
  }, []);

  // Opt-in authoritative dictionary enrichment when user is in LLM-first mode
  const handleEnrichPopoverWithDictionary = useCallback(async () => {
    const current = selectionPopoverRef.current;
    if (!current || !current.result) return;
    const targetWord = current.word;
    const lookupTerm = current.result.word || targetWord;

    setSelectionPopover((prev) =>
      prev && prev.word === targetWord
        ? { ...prev, contextLoading: true, contextError: null }
        : prev
    );

    try {
      const [bilingualRes, freeRes] = await Promise.all([
        lookupDictionary(lookupTerm).catch(() => ({ found: false, entry: null })),
        lookupFreeDictionary(lookupTerm).catch(() => null),
      ]);
      const dictEntry =
        (bilingualRes.found && bilingualRes.entry) || freeRes || null;

      if (!dictEntry) {
        setSelectionPopover((prev) =>
          prev && prev.word === targetWord
            ? {
                ...prev,
                contextLoading: false,
                contextError: '权威词典暂未收录该词条。',
              }
            : prev
        );
        return;
      }

      const merged: WordLookupResult = {
        ...dictEntry,
        contextMeaning: current.result.contextMeaning || current.result.translation || '',
        exampleEn: dictEntry.exampleEn || current.result.exampleEn || '',
        exampleZh: dictEntry.exampleZh || current.result.exampleZh || '',
        source: 'dictionary',
        sourceName: `${dictEntry.sourceName || '权威词典'} + AI`,
      };

      setSelectionPopover((prev) =>
        prev && prev.word === targetWord
          ? { ...prev, result: merged, contextLoading: false, contextError: null }
          : prev
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : '权威词典查询失败，请稍后重试。';
      setSelectionPopover((prev) =>
        prev && prev.word === targetWord
          ? { ...prev, contextLoading: false, contextError: msg }
          : prev
      );
    }
  }, []);

  // Inspect a lemma or related word form in-place inside the popover without losing PDF context
  const handleInspectWordInPopover = useCallback(
    (targetWord: string) => {
      const current = selectionPopoverRef.current;
      const cleaned = targetWord.trim();
      if (!current || !cleaned) return;
      if (cleaned.toLowerCase() === (current.result?.word || current.word).trim().toLowerCase()) {
        return;
      }
      const originWord = current.originWord || current.word;
      const originResult = current.originWord
        ? current.originResult ?? null
        : current.result;

      void handleTextSelection(
        {
          word: cleaned,
          contextSentence: current.contextSentence,
          pageNumber: current.pageNumber,
          paragraphId: current.paragraphId,
          x: current.x,
          y: current.y,
        },
        {
          originWord,
          originResult,
        }
      );
    },
    [handleTextSelection]
  );

  // Return instantaneously to the originally selected word in the PDF
  const handleReturnToOriginWord = useCallback(() => {
    const current = selectionPopoverRef.current;
    if (!current || !current.originWord) return;
    if (current.originResult) {
      setSelectionPopover({
        word: current.originWord,
        contextSentence: current.contextSentence,
        pageNumber: current.pageNumber,
        paragraphId: current.paragraphId,
        x: current.x,
        y: current.y,
        loading: false,
        result: current.originResult,
        error: null,
        contextLoading: false,
        contextError: null,
      });
      return;
    }
    void handleTextSelection({
      word: current.originWord,
      contextSentence: current.contextSentence,
      pageNumber: current.pageNumber,
      paragraphId: current.paragraphId,
      x: current.x,
      y: current.y,
    });
  }, [handleTextSelection]);

  // Translate a batch of paragraphs
  const translateParagraphs = useCallback(
    async (docRecord: DocumentRecord, targetParagraphs: ParagraphBlock[]) => {
      if (targetParagraphs.length === 0) return;
      const ids = targetParagraphs.map((p) => p.id);
      setTranslatingIds((prev) => {
        const next = new Set(prev);
        ids.forEach((id) => next.add(id));
        return next;
      });

      try {
        const batchResult = await translateParagraphBatch(
          targetParagraphs.map((p) => ({ id: p.id, text: p.text })),
          docRecord.title,
          activeCustomProviderRef.current,
          {
            model: builtinModelRef.current,
            requestConfig: builtinRequestConfigRef.current,
          }
        );

        setTranslations((prev) => ({
          ...prev,
          [docRecord.id]: {
            ...(prev[docRecord.id] || {}),
            ...batchResult,
          },
        }));

        scheduleWebDavAutoSync();
      } catch (err) {
        const msg = err instanceof Error ? err.message : '段落翻译失败，请稍后重试。';
        pushToast('error', msg);
        throw err;
      } finally {
        setTranslatingIds((prev) => {
          const next = new Set(prev);
          ids.forEach((id) => next.delete(id));
          return next;
        });
      }
    },
    [pushToast, scheduleWebDavAutoSync]
  );

  const handleTranslateSingleParagraph = useCallback(
    (paragraph: ParagraphBlock) => {
      if (!activeDoc) return;
      setActiveParagraphId(paragraph.id);
      if (viewMode === 'original') {
        setViewMode('split');
      }
      void translateParagraphs(activeDoc, [paragraph]).catch(() => {});
    },
    [activeDoc, viewMode, translateParagraphs]
  );

  const handleTranslatePage = useCallback(
    async (pageNumber: number) => {
      if (!activeDoc) return;
      if (viewMode === 'original') setViewMode('split');

      let pageParas = activeDoc.paragraphs.filter((p) => p.pageNumber === pageNumber);
      if (pageParas.length === 0 && pdfDocRef.current) {
        pageParas = await ensurePagesExtracted(activeDoc.id, pdfDocRef.current, [pageNumber]);
      }

      if (pageParas.length === 0) {
        pushToast('info', `第 ${pageNumber} 页未检测到可翻译的文本段落。`);
        return;
      }

      try {
        await translateParagraphs(activeDoc, pageParas);
        pushToast('success', `第 ${pageNumber} 页双语对照译文已生成。`);
      } catch {
        // error toast already surfaced
      }
    },
    [activeDoc, viewMode, ensurePagesExtracted, translateParagraphs, pushToast]
  );

  const handleTranslateWholePdf = useCallback(async () => {
    if (!activeDoc) return;
    if (fullTranslating) {
      cancelFullTranslateRef.current = true;
      setFullTranslating(false);
      setFullTranslateProgress(null);
      pushToast('info', '已暂停全文翻译，已译段落已自动保存。');
      return;
    }

    if (activeDoc.pageCount === 0) {
      pushToast('info', '当前文档没有可翻译的页面。');
      return;
    }

    if (viewMode === 'original') {
      setViewMode('split');
    }

    cancelFullTranslateRef.current = false;
    setFullTranslating(true);

    const totalPages = activeDoc.pageCount;
    const isSmallAndFullyTranslated =
      totalPages <= 30 &&
      activeDoc.paragraphs.length > 0 &&
      (activeDoc.extractedPages === undefined ||
        activeDoc.extractedPages.length >= totalPages) &&
      activeDoc.paragraphs.every((p) => Boolean(translationsRef.current[activeDoc.id]?.[p.id]));

    pushToast(
      'info',
      isSmallAndFullyTranslated
        ? `开始重新翻译全文（共 ${totalPages} 页）…`
        : `开始按页流式翻译全文（共 ${totalPages} 页，可随时暂停）…`
    );

    const batchSize = 5;
    let translatedAny = false;

    try {
      for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
        if (cancelFullTranslateRef.current) break;
        setFullTranslateProgress({ currentPage: pageNum, totalPages });

        const latestDoc = docsRef.current.find((d) => d.id === activeDoc.id) || activeDoc;
        let pageParas = latestDoc.paragraphs.filter((p) => p.pageNumber === pageNum);

        const pageAlreadyExtracted =
          latestDoc.extractedPages === undefined
            ? latestDoc.paragraphs.length > 0
            : latestDoc.extractedPages.includes(pageNum);

        if (!pageAlreadyExtracted && pdfDocRef.current) {
          pageParas = await ensurePagesExtracted(activeDoc.id, pdfDocRef.current, [pageNum]);
        }

        if (cancelFullTranslateRef.current) break;
        if (pageParas.length === 0) continue;

        const existingMap = translationsRef.current[activeDoc.id] || {};
        const queue = isSmallAndFullyTranslated
          ? pageParas
          : pageParas.filter((p) => !existingMap[p.id]);

        for (let i = 0; i < queue.length; i += batchSize) {
          if (cancelFullTranslateRef.current) break;
          const chunk = queue.slice(i, i + batchSize);
          await translateParagraphs(latestDoc, chunk);
          translatedAny = true;
        }
      }

      if (!cancelFullTranslateRef.current) {
        pushToast(
          'success',
          translatedAny
            ? `「${activeDoc.title}」中英文对照翻译已完成。`
            : `「${activeDoc.title}」全部文本段落均已存在译文。`
        );
      }
    } catch {
      // error toast already surfaced
    } finally {
      setFullTranslating(false);
      setFullTranslateProgress(null);
      cancelFullTranslateRef.current = false;
    }
  }, [activeDoc, fullTranslating, viewMode, ensurePagesExtracted, translateParagraphs, pushToast]);

  // Vocabulary CRUD + Cloud Sync
  const handleSaveVocabFromPopover = async (
    tags: string[],
    options?: { preferLemma?: boolean }
  ) => {
    const current = selectionPopoverRef.current || selectionPopover;
    if (!current || !current.result) return;

    let targetRes: WordLookupResult = current.result;
    let savedAsLemmaFrom: string | null = null;

    if (
      options?.preferLemma &&
      current.result.lemma &&
      current.result.lemma.trim().toLowerCase() !==
        (current.result.word || current.word).trim().toLowerCase()
    ) {
      const lemmaTerm = current.result.lemma.trim();
      const lemmaKey = lemmaTerm.toLowerCase();
      let lemmaEntry = dictLookupCacheRef.current.get(lemmaKey) || null;

      if (!lemmaEntry) {
        const bilingualRes = await lookupDictionary(lemmaTerm).catch(() => ({
          found: false,
          entry: null,
        }));
        if (bilingualRes.found && bilingualRes.entry) {
          lemmaEntry = bilingualRes.entry;
          dictLookupCacheRef.current.set(lemmaKey, lemmaEntry);
        } else {
          const freeEntry = await lookupFreeDictionary(lemmaTerm).catch(() => null);
          if (freeEntry) {
            lemmaEntry = freeEntry;
            dictLookupCacheRef.current.set(lemmaKey, lemmaEntry);
          }
        }
      }

      if (lemmaEntry) {
        targetRes = {
          ...lemmaEntry,
          contextMeaning: current.result.contextMeaning || lemmaEntry.contextMeaning || '',
        };
        savedAsLemmaFrom = current.result.word || current.word;
      } else if (current.result.lemmaPreview) {
        targetRes = {
          ...current.result,
          word: current.result.lemmaPreview.word,
          phonetic: current.result.lemmaPreview.phonetic || current.result.phonetic,
          partOfSpeech:
            current.result.lemmaPreview.partOfSpeech || current.result.partOfSpeech,
          translation:
            current.result.lemmaPreview.translation || current.result.translation,
          wordForms:
            current.result.lemmaPreview.wordForms.length > 0
              ? current.result.lemmaPreview.wordForms
              : current.result.wordForms,
        };
        savedAsLemmaFrom = current.result.word || current.word;
      }
    }

    const headword = (targetRes.word || current.word).trim();
    const resolvedWordForms =
      targetRes.wordForms && targetRes.wordForms.length > 0
        ? targetRes.wordForms
        : targetRes.morphologyType === 'inflection' &&
          targetRes.lemmaPreview &&
          targetRes.lemmaPreview.wordForms.length > 0
        ? [
            { label: '原形', value: targetRes.lemmaPreview.word },
            ...targetRes.lemmaPreview.wordForms.filter((wf) => wf.label !== '原形'),
          ]
        : undefined;

    const existing = vocabRef.current.find(
      (v) => v.word.toLowerCase() === headword.toLowerCase()
    );
    const now = Date.now();
    const item: VocabItem = existing
      ? {
          ...existing,
          phonetic: targetRes.phonetic || existing.phonetic,
          phoneticUk: targetRes.phoneticUk || existing.phoneticUk,
          phoneticUs: targetRes.phoneticUs || existing.phoneticUs,
          audioUrl: targetRes.audioUrl || existing.audioUrl,
          audioUkUrl: targetRes.audioUkUrl || existing.audioUkUrl,
          audioUsUrl: targetRes.audioUsUrl || existing.audioUsUrl,
          partOfSpeech: targetRes.partOfSpeech || existing.partOfSpeech,
          translation: targetRes.translation || existing.translation,
          contextMeaning: targetRes.contextMeaning || existing.contextMeaning,
          contextSentence: current.contextSentence || existing.contextSentence,
          senses:
            targetRes.senses && targetRes.senses.length > 0
              ? targetRes.senses
              : existing.senses,
          examTags:
            targetRes.examTags && targetRes.examTags.length > 0
              ? targetRes.examTags
              : existing.examTags,
          wordForms:
            resolvedWordForms && resolvedWordForms.length > 0
              ? resolvedWordForms
              : existing.wordForms,
          synonyms:
            targetRes.synonyms && targetRes.synonyms.length > 0
              ? targetRes.synonyms
              : existing.synonyms,
          exampleEn: targetRes.exampleEn || existing.exampleEn,
          exampleZh: targetRes.exampleZh || existing.exampleZh,
          source: targetRes.source || existing.source,
          sourceName: targetRes.sourceName || existing.sourceName,
          tags: tags.length > 0 ? tags : existing.tags,
          docId: activeDoc?.id || existing.docId,
          docTitle: activeDoc?.title || existing.docTitle,
          pageNumber: current.pageNumber || existing.pageNumber,
          paragraphId: current.paragraphId || existing.paragraphId,
          updatedAt: now,
        }
      : {
          id: sanitizeId(`v_${now}_${Math.random().toString(36).slice(2, 7)}`),
          word: headword,
          phonetic: targetRes.phonetic || '',
          phoneticUk: targetRes.phoneticUk,
          phoneticUs: targetRes.phoneticUs,
          audioUrl: targetRes.audioUrl,
          audioUkUrl: targetRes.audioUkUrl,
          audioUsUrl: targetRes.audioUsUrl,
          partOfSpeech: targetRes.partOfSpeech || '',
          translation: targetRes.translation || '',
          contextMeaning: targetRes.contextMeaning || '',
          contextSentence: current.contextSentence || '',
          senses: targetRes.senses,
          examTags: targetRes.examTags,
          wordForms: resolvedWordForms,
          synonyms: targetRes.synonyms,
          exampleEn: targetRes.exampleEn || '',
          exampleZh: targetRes.exampleZh || '',
          source: targetRes.source,
          sourceName: targetRes.sourceName,
          tags,
          mastery: 'new',
          docId: activeDoc?.id || '',
          docTitle: activeDoc?.title || '',
          pageNumber: current.pageNumber || 1,
          paragraphId: current.paragraphId || '',
          reviewCount: 0,
          createdAt: now,
          updatedAt: now,
        };

    setVocab((prev) => [item, ...prev.filter((v) => v.id !== item.id)]);
    pushToast(
      'success',
      existing
        ? savedAsLemmaFrom
          ? `已更新原形「${headword}」（源自 ${savedAsLemmaFrom}）。`
          : `已更新生词「${headword}」。`
        : savedAsLemmaFrom
        ? `已收藏原形「${headword}」至生词本（保留原句语境）。`
        : `已收藏「${headword}」至生词本。`
    );
    scheduleWebDavAutoSync();
  };

  // Enrich legacy vocab items saved before authoritative dictionary support
  const handleEnrichVocabWithDictionary = useCallback(
    async (item: VocabItem) => {
      setEnrichingVocabIds((prev) => new Set(prev).add(item.id));
      try {
        const res = await lookupDictionary(item.word).catch(() => ({ found: false, entry: null }));
        const entry = (res.found && res.entry) ? res.entry : await lookupFreeDictionary(item.word);
        if (!entry) {
          pushToast('info', `权威词典暂未收录「${item.word}」。`);
          return;
        }
        setVocab((prev) =>
          prev.map((v) =>
            v.id === item.id
              ? {
                  ...v,
                  phonetic: entry.phonetic || v.phonetic,
                  phoneticUk: entry.phoneticUk || v.phoneticUk,
                  phoneticUs: entry.phoneticUs || v.phoneticUs,
                  audioUrl: entry.audioUrl || v.audioUrl,
                  audioUkUrl: entry.audioUkUrl || v.audioUkUrl,
                  audioUsUrl: entry.audioUsUrl || v.audioUsUrl,
                  partOfSpeech: entry.partOfSpeech || v.partOfSpeech,
                  translation: entry.translation || v.translation,
                  senses: entry.senses || v.senses,
                  examTags: entry.examTags || v.examTags,
                  wordForms: entry.wordForms || v.wordForms,
                  synonyms: entry.synonyms || v.synonyms,
                  exampleEn: entry.exampleEn || v.exampleEn,
                  exampleZh: entry.exampleZh || v.exampleZh,
                  source: 'dictionary',
                  sourceName: entry.sourceName,
                  updatedAt: Date.now(),
                }
              : v
          )
        );
        pushToast('success', `已为「${item.word}」补全权威多词性释义。`);
        scheduleWebDavAutoSync();
      } catch (err) {
        const msg = err instanceof Error ? err.message : '权威词典查询失败，请稍后重试。';
        pushToast('error', msg);
      } finally {
        setEnrichingVocabIds((prev) => {
          const next = new Set(prev);
          next.delete(item.id);
          return next;
        });
      }
    },
    [pushToast, scheduleWebDavAutoSync]
  );

  const handleUpdateVocabMastery = (id: string, mastery: MasteryLevel, incrementReview = false) => {
    const target = vocab.find((v) => v.id === id);
    if (!target) return;
    const updated: VocabItem = {
      ...target,
      mastery,
      reviewCount: incrementReview ? target.reviewCount + 1 : target.reviewCount,
      updatedAt: Date.now(),
    };
    setVocab((prev) => prev.map((v) => (v.id === id ? updated : v)));
    scheduleWebDavAutoSync();
  };

  const handleUpdateVocabTags = (id: string, tags: string[]) => {
    const target = vocab.find((v) => v.id === id);
    if (!target) return;
    const updated: VocabItem = { ...target, tags, updatedAt: Date.now() };
    setVocab((prev) => prev.map((v) => (v.id === id ? updated : v)));
    scheduleWebDavAutoSync();
  };

  const handleDeleteVocab = (id: string) => {
    setVocab((prev) => prev.filter((v) => v.id !== id));
    pushToast('info', '已从生词本移除该词语。');
    scheduleWebDavAutoSync();
  };

  const closeDrawerOnCompactViewport = useCallback(() => {
    if (typeof window !== 'undefined' && window.innerWidth < 1024) {
      setSidebarOpen(false);
    }
  }, []);

  const scrollElementInsideContainer = useCallback(
    (container: HTMLDivElement | null, targetId: string, block: 'start' | 'center' = 'center') => {
      if (!container) return;
      const el = container.querySelector<HTMLElement>(`#${CSS.escape(targetId)}`);
      if (!el) return;
      const containerRect = container.getBoundingClientRect();
      const elRect = el.getBoundingClientRect();
      const offset =
        block === 'center'
          ? elRect.top - containerRect.top + container.scrollTop - container.clientHeight / 2 + elRect.height / 2
          : elRect.top - containerRect.top + container.scrollTop - 16;
      container.scrollTo({ top: Math.max(0, offset), behavior: 'smooth' });
    },
    []
  );

  // Smooth / instant page navigation synchronized between VirtualizedPdfViewer, BilingualColumn & toolbar
  const handleJumpToPage = useCallback(
    (pageNumber: number) => {
      if (!activeDoc) return;
      const clamped = Math.min(activeDoc.pageCount, Math.max(1, Math.floor(pageNumber)));
      const distance = Math.abs(clamped - currentPageRef.current);
      const seq = Date.now();
      setCurrentPage(clamped);
      setPageInput(String(clamped));
      setJumpRequest({ pageNumber: clamped, seq });
      setBilingualSyncTarget({ pageNumber: clamped, seq, instant: distance > 5 });
      if (pdfDocRef.current) {
        void ensurePagesExtracted(activeDoc.id, pdfDocRef.current, [
          clamped - 1,
          clamped,
          clamped + 1,
        ]);
      }
    },
    [activeDoc, ensurePagesExtracted]
  );

  const handleCurrentPageChangeFromViewer = useCallback((pageNum: number) => {
    const distance = Math.abs(pageNum - currentPageRef.current);
    setCurrentPage(pageNum);
    setPageInput(String(pageNum));
    setBilingualSyncTarget({
      pageNumber: pageNum,
      seq: Date.now(),
      instant: distance > 4,
    });
  }, []);

  const handlePdfZoomChange = useCallback((nextScale: number) => {
    setFitWidth(false);
    setScale(Math.min(2.5, Math.max(0.45, nextScale)));
  }, []);

  const handlePageInputSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = parseInt(pageInput.trim(), 10);
    if (!Number.isNaN(parsed)) {
      handleJumpToPage(parsed);
      closeDrawerOnCompactViewport();
    } else {
      setPageInput(String(currentPage));
    }
  };

  // Jump back to original PDF page & highlight paragraph
  const handleJumpToSource = (item: VocabItem) => {
    const targetDoc = docs.find((d) => d.id === item.docId);
    if (!targetDoc) {
      pushToast('info', `来源文档「${item.docTitle}」不在当前本地书架中，重新导入该 PDF 即可定位。`);
      return;
    }
    const targetPage = Math.min(targetDoc.pageCount, Math.max(1, item.pageNumber || 1));
    const switchingDoc = activeDocId !== targetDoc.id;
    if (switchingDoc) {
      pendingJumpPageRef.current = { docId: targetDoc.id, pageNumber: targetPage };
    }
    setActiveDocId(targetDoc.id);
    setSection('reader');
    setActiveParagraphId(item.paragraphId || null);
    setHighlightedParagraphId(item.paragraphId || null);
    closeDrawerOnCompactViewport();

    setTimeout(() => {
      const seq = Date.now();
      const targetPara = item.paragraphId
        ? targetDoc.paragraphs.find((para) => para.id === item.paragraphId)
        : undefined;
      setCurrentPage(targetPage);
      setPageInput(String(targetPage));
      setJumpRequest({
        pageNumber: targetPage,
        seq,
        paragraphId: item.paragraphId || undefined,
        bbox: targetPara?.bbox,
      });
      setBilingualSyncTarget({ pageNumber: targetPage, seq, instant: true });
      if (pdfDocRef.current && activeDocIdRef.current === targetDoc.id) {
        void ensurePagesExtracted(targetDoc.id, pdfDocRef.current, [
          targetPage - 1,
          targetPage,
          targetPage + 1,
        ]);
      }
      if (item.paragraphId) {
        setTimeout(() => {
          const activeContainer =
            viewMode === 'interleaved'
              ? interleavedScrollRef.current
              : bilingualScrollRef.current;
          scrollElementInsideContainer(activeContainer, `bilingual-para-${item.paragraphId}`, 'center');
        }, 200);
      }
    }, switchingDoc ? 360 : 40);

    if (highlightTimerRef.current !== null) {
      window.clearTimeout(highlightTimerRef.current);
    }
    highlightTimerRef.current = window.setTimeout(() => {
      highlightTimerRef.current = null;
      setHighlightedParagraphId((curr) => (curr === item.paragraphId ? null : curr));
    }, 2600);
  };

  const handleSelectParagraphSync = (p: ParagraphBlock) => {
    setActiveParagraphId(p.id);

    if (viewMode === 'split') {
      const seq = Date.now();
      if (p.pageNumber !== currentPageRef.current) {
        setCurrentPage(p.pageNumber);
        setPageInput(String(p.pageNumber));
      }
      // Scroll left PDF directly to this paragraph's exact position without jerking the right column
      setJumpRequest({
        pageNumber: p.pageNumber,
        seq,
        paragraphId: p.id,
        bbox: p.bbox,
      });
      setHighlightedParagraphId(p.id);
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current);
      }
      highlightTimerRef.current = window.setTimeout(() => {
        highlightTimerRef.current = null;
        setHighlightedParagraphId((curr) => (curr === p.id ? null : curr));
      }, 1600);
    }
  };

  const handleSelectParagraphFromCanvas = (paragraphId: string) => {
    setActiveParagraphId(paragraphId);
    scrollElementInsideContainer(bilingualScrollRef.current, `bilingual-para-${paragraphId}`, 'center');
  };

  // Apply imported JSON or WebDAV bundle
  const applyImportedBundle = async (bundle: SyncBundle, sourceLabel: string) => {
    if (!bundle || typeof bundle !== 'object') {
      throw new Error('同步包格式无效。');
    }
    const incomingVocab = Array.isArray(bundle.vocab) ? bundle.vocab : [];
    const incomingTrans =
      bundle.translations && typeof bundle.translations === 'object'
        ? bundle.translations
        : {};

    const mergedVocab = mergeVocabLists(vocabRef.current, incomingVocab);
    const mergedTrans = mergeTranslationMaps(translationsRef.current, incomingTrans);
    setVocab(mergedVocab);
    setTranslations(mergedTrans);

    pushToast(
      'success',
      `已从 ${sourceLabel} 合并 ${incomingVocab.length} 条生词与译文缓存。`
    );
  };

  // Clear all local PDF binaries, parsed paragraphs, vocabulary, and translation caches while preserving settings
  const handleClearAllLocalData = useCallback(async () => {
    cancelFullTranslateRef.current = true;
    setFullTranslating(false);
    setFullTranslateProgress(null);

    if (autoSyncTimerRef.current !== null) {
      window.clearTimeout(autoSyncTimerRef.current);
      autoSyncTimerRef.current = null;
    }

    const prevPdf = pdfDocRef.current;
    pdfDocRef.current = null;
    if (prevPdf) {
      void disposePdfDocument(prevPdf);
    }

    await clearAllLocalReadingData();

    wordLookupCacheRef.current.clear();
    dictLookupCacheRef.current.clear();
    extractingInFlightRef.current.clear();
    pendingJumpPageRef.current = null;
    justImportedRef.current = null;

    setVocab([]);
    setTranslations({});
    setDocs([]);
    setActiveDocId(null);
    setPdfDoc(null);
    setPdfLoading(false);
    setCurrentPage(1);
    setViewerInitialPage(1);
    setPageInput('1');
    setJumpRequest(null);
    setBilingualSyncTarget(null);
    setActiveParagraphId(null);
    setHighlightedParagraphId(null);
    setSelectionPopover(null);
    setExtractingPages(new Set());

    pushToast(
      'success',
      '已清空全部本地生词本、译文缓存与 PDF 数据，您的基础设置与模型配置已保留。'
    );
  }, [pushToast]);

  const totalTranslatedParagraphs = useMemo(() => {
    let total = 0;
    for (const docMap of Object.values(translations)) {
      total += Object.keys(docMap || {}).length;
    }
    return total;
  }, [translations]);

  const activeDocTranslatedCount = useMemo(() => {
    if (!activeDoc) return 0;
    return Object.keys(activeDocTranslations).length;
  }, [activeDoc, activeDocTranslations]);

  const activeDocIsFullyExtracted = useMemo(() => {
    if (!activeDoc) return false;
    if (activeDoc.extractedPages === undefined) return activeDoc.paragraphs.length > 0;
    return activeDoc.extractedPages.length >= activeDoc.pageCount;
  }, [activeDoc]);

  const activeExtractedPagesSet = useMemo(() => {
    if (!activeDoc) return undefined;
    if (activeDoc.extractedPages === undefined) {
      return activeDoc.paragraphs.length > 0
        ? new Set(Array.from({ length: activeDoc.pageCount }, (_, i) => i + 1))
        : new Set<number>();
    }
    return new Set(activeDoc.extractedPages);
  }, [activeDoc]);

  const existingVocabForPopover = useMemo(() => {
    if (!selectionPopover) return undefined;
    const key = (selectionPopover.result?.word || selectionPopover.word).trim().toLowerCase();
    return vocab.find((v) => v.word.toLowerCase() === key);
  }, [selectionPopover, vocab]);

  const existingLemmaVocabForPopover = useMemo(() => {
    const lemma = selectionPopover?.result?.lemma?.trim().toLowerCase();
    const currentKey = (selectionPopover?.result?.word || selectionPopover?.word || '')
      .trim()
      .toLowerCase();
    if (!lemma || lemma === currentKey) return undefined;
    return vocab.find((v) => v.word.toLowerCase() === lemma);
  }, [selectionPopover, vocab]);

  const docHeadings = useMemo(
    () => (activeDoc ? activeDoc.paragraphs.filter((p) => p.isHeading).slice(0, 60) : []),
    [activeDoc]
  );

  const docVocabList = useMemo(
    () => (activeDoc ? vocab.filter((v) => v.docId === activeDoc.id) : []),
    [activeDoc, vocab]
  );

  return (
    <div
      className="h-dvh overflow-hidden flex flex-col transition-colors duration-150"
      style={{
        backgroundColor: 'var(--bg-canvas)',
        color: 'var(--text-primary)',
      }}
      onDragOver={(e) => {
        e.preventDefault();
        setIsDraggingFile(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setIsDraggingFile(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setIsDraggingFile(false);
        const file = e.dataTransfer.files?.[0];
        if (file) void handleImportPdfFile(file);
      }}
    >
      {/* Hidden global file input */}
      <input
        ref={fileInputRef}
        type="file"
        accept="application/pdf,.pdf"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void handleImportPdfFile(file);
          e.target.value = '';
        }}
      />

      {/* Strict 3-zone Top Bar Contract */}
      <header
        className="shrink-0 z-30 h-13 sm:h-14 px-3 sm:px-6 flex items-center justify-between gap-3 sm:gap-6 md:gap-8 border-b"
        style={{
          backgroundColor: 'var(--bg-canvas)',
          borderColor: 'var(--border-hairline)',
        }}
      >
        {/* Zone 1: Single-line display wordmark */}
        <button
          type="button"
          onClick={() => setSection('reader')}
          className="font-display text-base sm:text-lg font-semibold tracking-tight whitespace-nowrap shrink-0 cursor-pointer"
          style={{ color: 'var(--text-primary)' }}
        >
          墨韵双译
        </button>

        {/* Zone 2: Clean single-line text navigation links */}
        <nav className="flex items-center gap-3.5 sm:gap-6 overflow-x-auto no-scrollbar min-w-0">
          {(
            [
              { id: 'reader', label: '阅读工作台', shortLabel: '阅读' },
              {
                id: 'vocab',
                label: vocab.length > 0 ? `生词本 (${vocab.length})` : '生词本',
                shortLabel: vocab.length > 0 ? `生词 (${vocab.length})` : '生词本',
              },
              { id: 'flashcards', label: '闪卡复习', shortLabel: '闪卡' },
              { id: 'sync', label: '偏好与设置', shortLabel: '设置' },
            ] as const
          ).map((nav) => {
            const active = section === nav.id;
            return (
              <button
                key={nav.id}
                type="button"
                onClick={() => {
                  if (nav.id === 'sync') setSettingsInitialTab('preferences');
                  setSection(nav.id);
                }}
                className="relative py-3.5 sm:py-4 text-xs sm:text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                style={{
                  color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                }}
              >
                <span className="sm:hidden">{nav.shortLabel}</span>
                <span className="hidden sm:inline">{nav.label}</span>
                {active && (
                  <span
                    className="absolute left-0 right-0 bottom-0 h-[2px]"
                    style={{ backgroundColor: 'var(--accent-primary)' }}
                  />
                )}
              </button>
            );
          })}
        </nav>

        {/* Zone 3: Single Primary Action */}
        <div className="shrink-0">
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3 sm:px-4 py-1.5 sm:py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0"
            style={{
              backgroundColor: 'var(--accent-primary)',
              color: 'var(--accent-on-primary)',
            }}
          >
            <Upload className="w-3.5 h-3.5" />
            <span className="sm:hidden">导入</span>
            <span className="hidden sm:inline">导入 PDF</span>
          </button>
        </div>
      </header>

      {/* Main Content Area: Keep reader workspace mounted so exact scroll & page progress persist across tabs */}
      <div
        className={
          section === 'reader'
            ? 'flex-1 flex flex-col min-h-0 overflow-hidden'
            : 'hidden'
        }
      >
          {/* Reader Workspace Toolbar (compact single-row scroll strip on narrow screens, full spread on desktop) */}
          <div
            className="shrink-0 px-3 sm:px-4 py-1.5 sm:py-2 border-b flex items-center justify-between gap-2 sm:gap-3 overflow-x-auto no-scrollbar"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-hairline)',
            }}
          >
            {/* Left: Sidebar toggle + document title */}
            <div className="flex items-center gap-2 min-w-0 shrink-0 lg:shrink">
              <button
                type="button"
                onClick={() => setSidebarOpen((s) => !s)}
                title={sidebarOpen ? '收起书架与目录' : '展开书架与目录'}
                className="p-1.5 rounded-md border transition-colors cursor-pointer shrink-0"
                style={{
                  borderColor: 'var(--border-hairline)',
                  backgroundColor: 'var(--bg-elevated)',
                  color: 'var(--text-secondary)',
                }}
              >
                {sidebarOpen ? (
                  <PanelLeftClose className="w-4 h-4" />
                ) : (
                  <PanelLeftOpen className="w-4 h-4" />
                )}
              </button>
              <div className="hidden md:block min-w-0">
                <div className="text-sm font-medium truncate max-w-[140px] lg:max-w-[210px] xl:max-w-[280px]">
                  {activeDoc?.title || '未打开文档'}
                </div>
              </div>
              {activeDoc && (
                <span
                  className="hidden 2xl:inline font-mono-num text-xs shrink-0 whitespace-nowrap"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {activeDocIsFullyExtracted
                    ? `· ${activeDoc.pageCount} 页 · 已译 ${activeDocTranslatedCount}/${activeDoc.paragraphs.length} 段`
                    : `· 共 ${activeDoc.pageCount} 页 · 已译 ${activeDocTranslatedCount} 段`}
                </span>
              )}
            </div>

            {/* Center: Bilingual view mode switcher + Full PDF translate */}
            <div className="flex items-center gap-2 shrink-0">
              <div
                className="inline-flex items-center p-0.5 rounded-lg border shrink-0"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-hairline)',
                }}
              >
                {(
                  [
                    { id: 'split', label: '左右对照', compactLabel: '双栏' },
                    { id: 'interleaved', label: '逐段对照', compactLabel: '逐段' },
                    { id: 'original', label: '原版 PDF', compactLabel: '原版' },
                  ] as const
                ).map((m) => {
                  const active = viewMode === m.id;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setViewMode(m.id)}
                      className="px-2 sm:px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0"
                      style={{
                        backgroundColor: active ? 'var(--bg-elevated)' : 'transparent',
                        color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                      }}
                    >
                      <span className="sm:hidden">{m.compactLabel}</span>
                      <span className="hidden sm:inline">{m.label}</span>
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                disabled={!activeDoc || activeDoc.pageCount === 0}
                onClick={() => void handleTranslateWholePdf()}
                className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-lg border text-xs font-medium transition-colors cursor-pointer disabled:opacity-40 whitespace-nowrap shrink-0"
                style={{
                  backgroundColor: fullTranslating
                    ? 'var(--accent-soft)'
                    : 'var(--bg-elevated)',
                  borderColor: fullTranslating
                    ? 'var(--accent-primary)'
                    : 'var(--border-strong)',
                  color: 'var(--accent-primary)',
                }}
              >
                {fullTranslating ? (
                  <>
                    <Pause className="w-3.5 h-3.5" />
                    <span>
                      暂停 (
                      {fullTranslateProgress
                        ? `P${fullTranslateProgress.currentPage}/${fullTranslateProgress.totalPages}`
                        : activeDocTranslatedCount}
                      )
                    </span>
                  </>
                ) : (
                  <>
                    <Languages className="w-3.5 h-3.5" />
                    <span className="sm:hidden">译全文</span>
                    <span className="hidden sm:inline">
                      {activeDoc &&
                      activeDocIsFullyExtracted &&
                      activeDoc.pageCount <= 30 &&
                      activeDocTranslatedCount >= activeDoc.paragraphs.length &&
                      activeDoc.paragraphs.length > 0
                        ? '重译全文'
                        : '一键翻译全文'}
                    </span>
                  </>
                )}
              </button>
            </div>

            {/* Right: Page Jump + Auto-Fit Zoom + 3-mode Theme switcher + Settings shortcuts */}
            <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
              {activeDoc && activeDoc.pageCount > 1 && (
                <form
                  onSubmit={handlePageInputSubmit}
                  className="inline-flex items-center rounded-lg border overflow-hidden shrink-0"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-hairline)',
                  }}
                >
                  <button
                    type="button"
                    aria-label="上一页"
                    disabled={currentPage <= 1}
                    onClick={() => handleJumpToPage(currentPage - 1)}
                    className="p-1.5 hover:opacity-75 disabled:opacity-30 cursor-pointer disabled:cursor-not-allowed"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                  </button>
                  <input
                    type="text"
                    inputMode="numeric"
                    aria-label="当前页码"
                    value={pageInput}
                    onChange={(e) => setPageInput(e.target.value.replace(/[^\d]/g, ''))}
                    onBlur={() => setPageInput(String(currentPage))}
                    className="w-9 text-center text-xs font-mono-num bg-transparent focus:outline-none"
                    style={{ color: 'var(--text-primary)' }}
                  />
                  <span
                    className="pr-1.5 text-xs font-mono-num select-none"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    / {activeDoc.pageCount}
                  </span>
                  <button
                    type="button"
                    aria-label="下一页"
                    disabled={currentPage >= activeDoc.pageCount}
                    onClick={() => handleJumpToPage(currentPage + 1)}
                    className="p-1.5 hover:opacity-75 disabled:opacity-30 cursor-pointer disabled:cursor-not-allowed"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </form>
              )}

              {viewMode !== 'interleaved' && (
                <div
                  className="hidden md:inline-flex items-center rounded-lg border overflow-hidden shrink-0"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-hairline)',
                  }}
                >
                  <button
                    type="button"
                    aria-label="缩小页面"
                    title="缩小 PDF 页面（也可按住 Ctrl + 滚轮缩放）"
                    onClick={() => {
                      const base = fitWidth ? effectiveScale : scale;
                      setFitWidth(false);
                      setScale(Math.max(0.45, Number((base - 0.1).toFixed(2))));
                    }}
                    className="p-1.5 hover:opacity-75 cursor-pointer"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    <ZoomOut className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    title={
                      fitWidth
                        ? '当前自动适应栏宽（可在 PDF 上按住 Ctrl + 滚轮缩放）'
                        : '点击恢复自动适应栏宽（可在 PDF 上按住 Ctrl + 滚轮缩放）'
                    }
                    onClick={() => setFitWidth(true)}
                    className="px-2 text-xs font-mono-num cursor-pointer whitespace-nowrap"
                    style={{
                      color: fitWidth ? 'var(--accent-primary)' : 'var(--text-secondary)',
                    }}
                  >
                    {fitWidth ? '适应' : `${Math.round(effectiveScale * 100)}%`}
                  </button>
                  <button
                    type="button"
                    aria-label="放大页面"
                    title="放大 PDF 页面（也可按住 Ctrl + 滚轮缩放）"
                    onClick={() => {
                      const base = fitWidth ? effectiveScale : scale;
                      setFitWidth(false);
                      setScale(Math.min(2.5, Number((base + 0.1).toFixed(2))));
                    }}
                    className="p-1.5 hover:opacity-75 cursor-pointer"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    <ZoomIn className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {/* Light / Sepia / Dark paper theme switcher */}
              <div
                className="inline-flex items-center p-0.5 rounded-lg border shrink-0"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-hairline)',
                }}
              >
                {(
                  [
                    { id: 'light', label: '宣纸', icon: Sun },
                    { id: 'sepia', label: '护眼', icon: BookOpen },
                    { id: 'dark', label: '墨韵', icon: Moon },
                  ] as const
                ).map((t) => {
                  const active = theme === t.id;
                  const Icon = t.icon;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      title={t.label}
                      onClick={() => setTheme(t.id)}
                      className="inline-flex items-center gap-1 px-1.5 sm:px-2 py-1 rounded-md text-xs font-medium cursor-pointer whitespace-nowrap"
                      style={{
                        backgroundColor: active ? 'var(--bg-elevated)' : 'transparent',
                        color: active ? 'var(--text-primary)' : 'var(--text-muted)',
                      }}
                    >
                      <Icon className="w-3 h-3" />
                      <span className="hidden xl:inline">{t.label}</span>
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                onClick={() => {
                  setSettingsInitialTab('llm');
                  setSection('sync');
                }}
                title={
                  activeCustomProvider
                    ? `自定义模型：${activeCustomProvider.name} (${activeCustomProvider.model})`
                    : `内置模型：${activeBuiltinModel}（点击切换）`
                }
                className="hidden sm:inline-flex items-center gap-1.5 px-2 sm:px-2.5 py-1.5 rounded-lg border text-xs font-medium cursor-pointer whitespace-nowrap shrink-0 max-w-[168px]"
                style={{
                  backgroundColor: activeCustomProvider
                    ? 'var(--accent-soft)'
                    : 'var(--bg-elevated)',
                  borderColor: activeCustomProvider
                    ? 'var(--accent-primary)'
                    : 'var(--border-hairline)',
                  color: activeCustomProvider
                    ? 'var(--accent-primary)'
                    : 'var(--text-secondary)',
                }}
              >
                <Cpu className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate hidden 2xl:inline">
                  {activeCustomProvider ? activeCustomProvider.name : activeBuiltinModel}
                </span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setSettingsInitialTab('sync');
                  setSection('sync');
                }}
                title="管理本地备份与 WebDAV 网盘同步"
                className="hidden sm:inline-flex items-center gap-1.5 px-2 sm:px-2.5 py-1.5 rounded-lg border text-xs font-medium cursor-pointer whitespace-nowrap shrink-0"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-hairline)',
                  color: 'var(--text-secondary)',
                }}
              >
                {webDavAutoSyncing ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" style={{ color: 'var(--accent-ink)' }} />
                    <span className="hidden 2xl:inline">WebDAV 同步中</span>
                  </>
                ) : webDavConfig.url ? (
                  <>
                    <Server className="w-3.5 h-3.5" style={{ color: 'var(--accent-ink)' }} />
                    <span className="hidden 2xl:inline">
                      {webDavConfig.autoSync ? 'WebDAV 自动同步' : 'WebDAV 已配置'}
                    </span>
                  </>
                ) : (
                  <>
                    <HardDrive className="w-3.5 h-3.5" />
                    <span className="hidden 2xl:inline">本地保存</span>
                  </>
                )}
              </button>
            </div>
          </div>

          {/* Workspace Body: Responsive Drawer/Docked Sidebar + Bounded Reading Viewport */}
          <div className="flex-1 flex min-h-0 overflow-hidden relative">
            {/* Backdrop for overlay drawer on small & medium screens (< lg) */}
            {sidebarOpen && (
              <div
                aria-hidden="true"
                onClick={() => setSidebarOpen(false)}
                className="lg:hidden absolute inset-0 z-30 bg-black/35 backdrop-blur-[1px]"
              />
            )}

            {/* Collapsible Left Sidebar (overlay drawer on < lg, docked on lg+) */}
            {sidebarOpen && (
              <aside
                className="absolute lg:relative inset-y-0 left-0 z-40 w-72 max-w-[85vw] lg:w-60 xl:w-64 shrink-0 h-full border-r flex flex-col overflow-y-auto shadow-xl lg:shadow-none"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-hairline)',
                }}
              >
                {/* Compact mobile/tablet drawer header */}
                <div
                  className="lg:hidden flex items-center justify-between px-4 py-2.5 border-b shrink-0"
                  style={{ borderColor: 'var(--border-hairline)' }}
                >
                  <span className="text-xs font-semibold truncate">
                    {activeDoc?.title || '书架与目录'}
                  </span>
                  <button
                    type="button"
                    aria-label="关闭侧边栏"
                    onClick={() => setSidebarOpen(false)}
                    className="p-1 rounded-md cursor-pointer"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                {/* Bookshelf */}
                <div className="p-4 border-b" style={{ borderColor: 'var(--border-hairline)' }}>
                  <div className="flex items-center justify-between mb-3">
                    <h2 className="text-xs font-semibold" style={{ color: 'var(--text-muted)' }}>
                      文档书架
                    </h2>
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="text-xs font-medium hover:underline cursor-pointer"
                      style={{ color: 'var(--accent-primary)' }}
                    >
                      + 添加
                    </button>
                  </div>

                  <div className="space-y-1.5">
                    {docs.length === 0 ? (
                      <p className="text-xs leading-relaxed py-1" style={{ color: 'var(--text-muted)' }}>
                        暂无本地文档，点击上方「+ 添加」或将 PDF 拖入页面开始阅读。
                      </p>
                    ) : (
                      docs.map((docItem) => {
                        const isCurrent = docItem.id === activeDocId;
                        const tCount = Object.keys(translations[docItem.id] || {}).length;
                        return (
                          <div
                            key={docItem.id}
                            className="group flex items-start justify-between gap-2 px-2.5 py-2 rounded-lg border transition-colors cursor-pointer"
                            style={{
                              backgroundColor: isCurrent
                                ? 'var(--bg-elevated)'
                                : 'transparent',
                              borderColor: isCurrent
                                ? 'var(--border-strong)'
                                : 'transparent',
                            }}
                            onClick={() => {
                              setActiveDocId(docItem.id);
                              closeDrawerOnCompactViewport();
                            }}
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5">
                                <FileText
                                  className="w-3.5 h-3.5 shrink-0"
                                  style={{
                                    color: isCurrent
                                      ? 'var(--accent-primary)'
                                      : 'var(--text-muted)',
                                  }}
                                />
                                <span className="text-xs font-medium truncate">
                                  {docItem.title}
                                </span>
                              </div>
                              <div
                                className="mt-1 pl-5 text-[11px] font-mono-num"
                                style={{ color: 'var(--text-muted)' }}
                              >
                                {docItem.paragraphs.length > 0 &&
                                (!docItem.extractedPages ||
                                  docItem.extractedPages.length >= docItem.pageCount)
                                  ? `${docItem.pageCount} 页 · 译 ${tCount}/${docItem.paragraphs.length}`
                                  : `${docItem.pageCount} 页 · 已译 ${tCount} 段`}
                              </div>
                            </div>
                            <button
                              type="button"
                              aria-label="移除文档"
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleDeleteDoc(docItem.id);
                              }}
                              className="opacity-0 group-hover:opacity-100 p-1 hover:text-red-600 transition-opacity cursor-pointer"
                              style={{ color: 'var(--text-muted)' }}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>

                {/* Page & Heading Outline (scales cleanly to 500+ page books) */}
                {activeDoc && (
                  <div className="p-4 border-b" style={{ borderColor: 'var(--border-hairline)' }}>
                    <div className="flex items-center justify-between mb-2.5">
                      <h2 className="text-xs font-semibold" style={{ color: 'var(--text-muted)' }}>
                        章节与页码跳转
                      </h2>
                      <span
                        className="text-[11px] font-mono-num"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        P{currentPage}/{activeDoc.pageCount}
                      </span>
                    </div>

                    {activeDoc.pageCount <= 24 ? (
                      <div className="flex flex-wrap gap-1.5 mb-3">
                        {Array.from({ length: activeDoc.pageCount }, (_, i) => i + 1).map(
                          (pg) => {
                            const isCurrentPg = pg === currentPage;
                            return (
                              <button
                                key={pg}
                                type="button"
                                onClick={() => {
                                  handleJumpToPage(pg);
                                  closeDrawerOnCompactViewport();
                                }}
                                className="px-2 py-1 rounded border text-xs font-mono-num cursor-pointer transition-colors"
                                style={{
                                  borderColor: isCurrentPg
                                    ? 'var(--accent-primary)'
                                    : 'var(--border-hairline)',
                                  backgroundColor: isCurrentPg
                                    ? 'var(--accent-soft)'
                                    : 'var(--bg-elevated)',
                                  color: isCurrentPg
                                    ? 'var(--accent-primary)'
                                    : 'var(--text-secondary)',
                                }}
                              >
                                P{pg}
                              </button>
                            );
                          }
                        )}
                      </div>
                    ) : (
                      <div className="space-y-2 mb-3">
                        <form onSubmit={handlePageInputSubmit} className="flex items-center gap-1.5">
                          <input
                            type="text"
                            inputMode="numeric"
                            value={pageInput}
                            onChange={(e) =>
                              setPageInput(e.target.value.replace(/[^\d]/g, ''))
                            }
                            placeholder={`1-${activeDoc.pageCount}`}
                            className="flex-1 min-w-0 px-2.5 py-1.5 rounded-md border text-xs font-mono-num focus:outline-none"
                            style={{
                              backgroundColor: 'var(--bg-elevated)',
                              borderColor: 'var(--border-hairline)',
                              color: 'var(--text-primary)',
                            }}
                          />
                          <button
                            type="submit"
                            className="px-2.5 py-1.5 rounded-md border text-xs font-medium cursor-pointer shrink-0"
                            style={{
                              backgroundColor: 'var(--bg-elevated)',
                              borderColor: 'var(--border-strong)',
                              color: 'var(--text-primary)',
                            }}
                          >
                            跳转
                          </button>
                        </form>
                        <div className="grid grid-cols-4 gap-1">
                          {[
                            { label: '首页', pg: 1 },
                            { label: '25%', pg: Math.max(1, Math.round(activeDoc.pageCount * 0.25)) },
                            { label: '50%', pg: Math.max(1, Math.round(activeDoc.pageCount * 0.5)) },
                            { label: '末页', pg: activeDoc.pageCount },
                          ].map((q) => (
                            <button
                              key={q.label}
                              type="button"
                              onClick={() => {
                                handleJumpToPage(q.pg);
                                closeDrawerOnCompactViewport();
                              }}
                              className="py-1 rounded border text-[11px] cursor-pointer transition-colors"
                              style={{
                                borderColor: 'var(--border-hairline)',
                                backgroundColor: 'var(--bg-elevated)',
                                color: 'var(--text-secondary)',
                              }}
                            >
                              {q.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {activeDoc.outline && activeDoc.outline.length > 0 ? (
                      <div className="space-y-0.5 max-h-56 overflow-y-auto pr-1">
                        {activeDoc.outline.map((item, idx) => (
                          <button
                            key={`${item.pageNumber}-${idx}`}
                            type="button"
                            onClick={() => {
                              handleJumpToPage(item.pageNumber);
                              closeDrawerOnCompactViewport();
                            }}
                            title={`${item.title} (第 ${item.pageNumber} 页)`}
                            className="w-full flex items-center justify-between gap-2 text-left text-xs py-1 px-1.5 rounded hover:underline cursor-pointer"
                            style={{
                              paddingLeft: `${6 + Math.min(item.level, 3) * 10}px`,
                              color:
                                item.pageNumber === currentPage
                                  ? 'var(--accent-primary)'
                                  : 'var(--text-secondary)',
                            }}
                          >
                            <span className="truncate">{item.title}</span>
                            <span
                              className="text-[10px] font-mono-num shrink-0"
                              style={{ color: 'var(--text-muted)' }}
                            >
                              {item.pageNumber}
                            </span>
                          </button>
                        ))}
                      </div>
                    ) : (
                      docHeadings.length > 0 && (
                        <div className="space-y-1 max-h-48 overflow-y-auto pr-1">
                          {docHeadings.map((h) => (
                            <button
                              key={h.id}
                              type="button"
                              onClick={() => {
                                setActiveParagraphId(h.id);
                                handleJumpToPage(h.pageNumber);
                                closeDrawerOnCompactViewport();
                                setTimeout(() => {
                                  const activeContainer =
                                    viewMode === 'interleaved'
                                      ? interleavedScrollRef.current
                                      : bilingualScrollRef.current;
                                  scrollElementInsideContainer(
                                    activeContainer,
                                    `bilingual-para-${h.id}`,
                                    'center'
                                  );
                                }, 140);
                              }}
                              className="w-full text-left text-xs py-1 px-1.5 rounded hover:underline truncate cursor-pointer"
                              style={{ color: 'var(--text-secondary)' }}
                            >
                              {h.text}
                            </button>
                          ))}
                        </div>
                      )
                    )}
                  </div>
                )}

                {/* Current document saved words quick jump */}
                <div className="p-4 flex-1">
                  <div className="flex items-center justify-between mb-2.5">
                    <h2 className="text-xs font-semibold" style={{ color: 'var(--text-muted)' }}>
                      本文生词（{docVocabList.length}）
                    </h2>
                    {vocab.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setSection('vocab')}
                        className="text-xs hover:underline cursor-pointer"
                        style={{ color: 'var(--accent-primary)' }}
                      >
                        全部
                      </button>
                    )}
                  </div>
                  {docVocabList.length === 0 ? (
                    <p className="text-xs leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                      {readerPrefs.lookupMode === 'hover'
                        ? '在右侧悬停或划选单词并点击收藏，生词会在此列示并支持一键回跳。'
                        : '在右侧划选单词并点击收藏，生词会在此列示并支持一键回跳。'}
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {docVocabList.slice(0, 12).map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => handleJumpToSource(item)}
                          className="w-full text-left p-2 rounded-lg border transition-colors cursor-pointer"
                          style={{
                            backgroundColor: 'var(--bg-elevated)',
                            borderColor: 'var(--border-hairline)',
                          }}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold truncate">{item.word}</span>
                            <span
                              className="text-[10px] font-mono-num shrink-0"
                              style={{ color: 'var(--text-muted)' }}
                            >
                              P{item.pageNumber}
                            </span>
                          </div>
                          <div
                            className="text-[11px] truncate mt-0.5"
                            style={{ color: 'var(--text-secondary)' }}
                          >
                            {item.translation}
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </aside>
            )}

            {/* Main Reading Canvas */}
            <main className="flex-1 min-w-0 min-h-0 flex overflow-hidden relative">
              {pdfLoading ? (
                <div className="flex-1 flex flex-col items-center justify-center gap-3">
                  <Loader2
                    className="w-6 h-6 animate-spin"
                    style={{ color: 'var(--accent-primary)' }}
                  />
                  <span className="text-sm" style={{ color: 'var(--text-secondary)' }}>
                    正在渲染 PDF 与解析段落结构…
                  </span>
                </div>
              ) : !activeDoc ? (
                <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
                  <Upload className="w-9 h-9 mb-3" style={{ color: 'var(--text-muted)' }} />
                  <h2 className="font-display text-xl font-semibold mb-2">
                    拖入或选择一篇 PDF 开始双语研读
                  </h2>
                  <p className="text-sm mb-5 max-w-md" style={{ color: 'var(--text-secondary)' }}>
                    支持划词词典翻译、一键翻译段落与全文中英文对照，以及本地存储与 WebDAV 网盘同步。
                  </p>
                  <div className="flex flex-wrap items-center justify-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="px-4 py-2 rounded-lg text-sm font-medium cursor-pointer"
                      style={{
                        backgroundColor: 'var(--accent-primary)',
                        color: 'var(--accent-on-primary)',
                      }}
                    >
                      选择本地 PDF 文件
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleLoadSampleDocs()}
                      className="px-4 py-2 rounded-lg border text-sm font-medium cursor-pointer transition-colors"
                      style={{
                        backgroundColor: 'var(--bg-elevated)',
                        borderColor: 'var(--border-strong)',
                        color: 'var(--text-secondary)',
                      }}
                    >
                      载入示例文档
                    </button>
                  </div>
                </div>
              ) : viewMode === 'interleaved' ? (
                <div ref={interleavedScrollRef} className="flex-1 h-full min-h-0 overflow-y-auto">
                  <BilingualColumn
                    mode="interleaved"
                    pageCount={activeDoc.pageCount}
                    currentPage={currentPage}
                    paragraphs={activeDoc.paragraphs}
                    extractedPages={activeExtractedPagesSet}
                    extractingPages={extractingPages}
                    translations={activeDocTranslations}
                    translatingIds={translatingIds}
                    activeParagraphId={activeParagraphId}
                    highlightedParagraphId={highlightedParagraphId}
                    lookupMode={readerPrefs.lookupMode}
                    hoverDelayMs={readerPrefs.hoverDelayMs}
                    allowSelectionInHover={Boolean(readerPrefs.allowSelectionInHover)}
                    activeLookupWord={selectionPopover?.word}
                    scrollContainerRef={interleavedScrollRef}
                    syncTarget={bilingualSyncTarget}
                    onNavigatePage={handleJumpToPage}
                    onReextractPage={handleReextractPage}
                    onSelectParagraph={handleSelectParagraphSync}
                    onTranslateParagraph={handleTranslateSingleParagraph}
                    onTranslatePage={(pg) => void handleTranslatePage(pg)}
                    onTextSelection={(payload) => void handleTextSelection(payload)}
                  />
                </div>
              ) : (
                <div className="flex-1 flex flex-col md:flex-row min-w-0 min-h-0 overflow-hidden">
                  {/* Left / Top Pane: Virtualized High-DPI PDF Pages (bounded independent scroll) */}
                  <div
                    className={`min-h-0 overflow-hidden ${
                      viewMode === 'split'
                        ? 'w-full h-[52%] md:h-full md:w-[53%] lg:w-[54%] border-b md:border-b-0 md:border-r'
                        : 'flex-1 h-full'
                    }`}
                    style={{ borderColor: 'var(--border-hairline)' }}
                  >
                    {pdfDoc ? (
                      <VirtualizedPdfViewer
                        docId={activeDoc.id}
                        pdfDoc={pdfDoc}
                        initialPage={viewerInitialPage}
                        scale={scale}
                        fitWidth={fitWidth}
                        paragraphs={activeDoc.paragraphs}
                        translations={activeDocTranslations}
                        translatingIds={translatingIds}
                        activeParagraphId={activeParagraphId}
                        highlightedParagraphId={highlightedParagraphId}
                        lookupMode={readerPrefs.lookupMode}
                        hoverDelayMs={readerPrefs.hoverDelayMs}
                        allowSelectionInHover={Boolean(readerPrefs.allowSelectionInHover)}
                        activeLookupWord={selectionPopover?.word}
                        jumpRequest={jumpRequest}
                        onEffectiveScaleChange={setEffectiveScale}
                        onZoomChange={handlePdfZoomChange}
                        onCurrentPageChange={handleCurrentPageChangeFromViewer}
                        onSelectParagraph={handleSelectParagraphFromCanvas}
                        onTranslateParagraph={handleTranslateSingleParagraph}
                        onTextSelection={(payload) => void handleTextSelection(payload)}
                      />
                    ) : (
                      <div className="py-16 text-center text-sm" style={{ color: 'var(--text-muted)' }}>
                        本地未找到该文档的原文件缓存，请切换至「逐段对照」或重新导入 PDF。
                      </div>
                    )}
                  </div>

                  {/* Right / Bottom Pane: Synchronized Bilingual Translation Column */}
                  {viewMode === 'split' && (
                    <div
                      ref={bilingualScrollRef}
                      className="w-full h-[48%] md:h-full md:w-[47%] lg:w-[46%] min-h-0 overflow-y-auto"
                      style={{ backgroundColor: 'var(--bg-canvas)' }}
                    >
                      <BilingualColumn
                        mode="split"
                        pageCount={activeDoc.pageCount}
                        currentPage={currentPage}
                        paragraphs={activeDoc.paragraphs}
                        extractedPages={activeExtractedPagesSet}
                        extractingPages={extractingPages}
                        translations={activeDocTranslations}
                        translatingIds={translatingIds}
                        activeParagraphId={activeParagraphId}
                        highlightedParagraphId={highlightedParagraphId}
                        lookupMode={readerPrefs.lookupMode}
                        hoverDelayMs={readerPrefs.hoverDelayMs}
                        allowSelectionInHover={Boolean(readerPrefs.allowSelectionInHover)}
                        activeLookupWord={selectionPopover?.word}
                        scrollContainerRef={bilingualScrollRef}
                        syncTarget={bilingualSyncTarget}
                        onNavigatePage={handleJumpToPage}
                        onReextractPage={handleReextractPage}
                        onSelectParagraph={handleSelectParagraphSync}
                        onTranslateParagraph={handleTranslateSingleParagraph}
                        onTranslatePage={(pg) => void handleTranslatePage(pg)}
                        onTextSelection={(payload) => void handleTextSelection(payload)}
                      />
                    </div>
                  )}
                </div>
              )}

              {/* Drag-and-drop overlay */}
              {isDraggingFile && (
                <div
                  className="absolute inset-4 z-40 rounded-2xl border-2 border-dashed flex flex-col items-center justify-center backdrop-blur-xs"
                  style={{
                    backgroundColor: 'var(--accent-soft)',
                    borderColor: 'var(--accent-primary)',
                    color: 'var(--accent-primary)',
                  }}
                >
                  <Upload className="w-10 h-10 mb-2" />
                  <p className="font-display text-lg font-semibold">
                    松开鼠标即可导入 PDF 文档
                  </p>
                </div>
              )}
            </main>
          </div>
      </div>

      {section === 'vocab' && (
        <main className="flex-1 min-h-0 overflow-y-auto">
          <VocabularyView
            vocab={vocab}
            enrichingIds={enrichingVocabIds}
            onUpdateMastery={(id, mastery) => handleUpdateVocabMastery(id, mastery, false)}
            onUpdateTags={handleUpdateVocabTags}
            onDeleteVocab={handleDeleteVocab}
            onEnrichVocab={(item) => void handleEnrichVocabWithDictionary(item)}
            onJumpToSource={handleJumpToSource}
            onStartFlashcards={() => setSection('flashcards')}
          />
        </main>
      )}

      {section === 'flashcards' && (
        <main className="flex-1 min-h-0 overflow-y-auto">
          <FlashcardView
            vocab={vocab}
            onReviewCard={(id, mastery) => handleUpdateVocabMastery(id, mastery, true)}
            onJumpToSource={handleJumpToSource}
            onBackToVocab={() => setSection('vocab')}
          />
        </main>
      )}

      {section === 'sync' && (
        <main className="flex-1 min-h-0 overflow-y-auto">
          <SyncSettingsView
            initialTab={settingsInitialTab}
            readerPrefs={readerPrefs}
            onSaveReaderPrefs={(next) => {
              setReaderPrefs(next);
              saveReaderPreferences(next);
            }}
            theme={theme}
            onChangeTheme={setTheme}
            llmSettings={llmSettings}
            onSaveLlmSettings={(next) => {
              setLlmSettings(next);
              saveLlmSettings(next);
            }}
            localStats={{
              docCount: docs.length,
              vocabCount: vocab.length,
              translatedParagraphs: totalTranslatedParagraphs,
            }}
            webDavConfig={webDavConfig}
            webDavAutoSyncing={webDavAutoSyncing}
            onSaveWebDavConfig={(cfg) => {
              setWebDavConfig(cfg);
              saveWebDavConfig(cfg);
            }}
            onBuildSyncBundle={buildSyncBundle}
            onApplyImportedBundle={applyImportedBundle}
            onClearAllLocalData={handleClearAllLocalData}
            onToast={pushToast}
          />
        </main>
      )}

      {/* Floating Contextual Word Selection Dictionary */}
      {selectionPopover && (
        <SelectionPopover
          state={selectionPopover}
          existingVocab={existingVocabForPopover}
          existingLemmaVocab={existingLemmaVocabForPopover}
          lookupEngine={readerPrefs.lookupEngine}
          onClose={() => setSelectionPopover(null)}
          onRetry={() => {
            void handleTextSelection(
              {
                word: selectionPopover.word,
                contextSentence: selectionPopover.contextSentence,
                pageNumber: selectionPopover.pageNumber,
                paragraphId: selectionPopover.paragraphId,
                x: selectionPopover.x,
                y: selectionPopover.y,
              },
              {
                bypassCache: true,
                originWord: selectionPopover.originWord,
                originResult: selectionPopover.originResult,
              }
            );
          }}
          onAnalyzeContext={() => void handleAnalyzeContextWithAi()}
          onEnrichDictionary={() => void handleEnrichPopoverWithDictionary()}
          onInspectWord={handleInspectWordInPopover}
          onReturnToOrigin={handleReturnToOriginWord}
          onSaveVocab={(tags, opts) => void handleSaveVocabFromPopover(tags, opts)}
        />
      )}

      {/* Subtle bottom-right toast notifications */}
      {toasts.length > 0 && (
        <div
          aria-live="polite"
          className="fixed bottom-5 right-5 z-50 flex flex-col gap-2 max-w-sm"
        >
          {toasts.map((t) => (
            <div
              key={t.id}
              className="px-4 py-2.5 rounded-lg border shadow-md text-xs font-medium leading-relaxed"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor:
                  t.type === 'error'
                    ? 'var(--accent-danger)'
                    : t.type === 'success'
                    ? 'var(--accent-ink)'
                    : 'var(--border-strong)',
                color:
                  t.type === 'error'
                    ? 'var(--accent-danger)'
                    : t.type === 'success'
                    ? 'var(--accent-ink)'
                    : 'var(--text-primary)',
              }}
            >
              {t.text}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
