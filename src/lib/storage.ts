import type {
  DocumentRecord,
  LlmSettings,
  ParagraphBlock,
  ReaderPreferences,
  ThemeMode,
  VocabItem,
  WebDavConfig,
} from '../types';

const KEYS = {
  THEME: 'folio_theme_v1',
  VOCAB: 'folio_vocab_v1',
  DOCS_META: 'folio_docs_meta_v1',
  TRANSLATIONS: 'folio_translations_v1',
  WEBDAV: 'folio_webdav_config_v1',
  ACTIVE_DOC: 'folio_active_doc_v1',
  LLM: 'folio_llm_settings_v1',
  READER_PREFS: 'folio_reader_prefs_v1',
};

const IDB_NAME = 'folio_bilingual_pdfs_db';
const IDB_STORE = 'pdf_blobs';
const IDB_PARAGRAPHS_STORE = 'doc_paragraphs';
const IDB_VERSION = 2;

let cachedDbPromise: Promise<IDBDatabase> | null = null;

function openPdfDb(): Promise<IDBDatabase> {
  if (cachedDbPromise) return cachedDbPromise;
  cachedDbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
      if (!db.objectStoreNames.contains(IDB_PARAGRAPHS_STORE)) {
        db.createObjectStore(IDB_PARAGRAPHS_STORE);
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onclose = () => {
        cachedDbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      cachedDbPromise = null;
      reject(req.error);
    };
  });
  return cachedDbPromise;
}

export async function savePdfBytes(
  docId: string,
  data: Blob | Uint8Array | ArrayBuffer
): Promise<void> {
  const db = await openPdfDb();
  const payload =
    data instanceof Blob
      ? data
      : data instanceof Uint8Array
      ? new Blob([data.slice()], { type: 'application/pdf' })
      : new Blob([data], { type: 'application/pdf' });

  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).put(payload, docId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function loadPdfBytes(docId: string): Promise<Uint8Array | null> {
  const db = await openPdfDb();
  const raw: unknown = await new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readonly');
    const req = tx.objectStore(IDB_STORE).get(docId);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

  if (raw instanceof Blob) {
    const buf = await raw.arrayBuffer();
    return new Uint8Array(buf);
  }
  if (raw instanceof ArrayBuffer) {
    return new Uint8Array(raw);
  }
  if (raw instanceof Uint8Array) {
    return raw;
  }
  return null;
}

export async function deletePdfBytes(docId: string): Promise<void> {
  const db = await openPdfDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([IDB_STORE, IDB_PARAGRAPHS_STORE], 'readwrite');
    tx.objectStore(IDB_STORE).delete(docId);
    tx.objectStore(IDB_PARAGRAPHS_STORE).delete(docId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Permanently clears all local reading data (PDF binaries, extracted paragraphs,
 * document metadata, vocabulary records, and translation caches) while preserving
 * core user settings (theme, reader preferences, LLM provider settings, and WebDAV config).
 */
export async function clearAllLocalReadingData(): Promise<void> {
  try {
    localStorage.removeItem(KEYS.VOCAB);
    localStorage.removeItem(KEYS.DOCS_META);
    localStorage.removeItem(KEYS.TRANSLATIONS);
    localStorage.removeItem(KEYS.ACTIVE_DOC);
  } catch {
    // ignore storage access errors
  }

  const db = await openPdfDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([IDB_STORE, IDB_PARAGRAPHS_STORE], 'readwrite');
    tx.objectStore(IDB_STORE).clear();
    tx.objectStore(IDB_PARAGRAPHS_STORE).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function saveDocParagraphs(
  docId: string,
  paragraphs: ParagraphBlock[],
  extractedPages?: number[]
): Promise<void> {
  try {
    const db = await openPdfDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_PARAGRAPHS_STORE, 'readwrite');
      tx.objectStore(IDB_PARAGRAPHS_STORE).put(
        { paragraphs, extractedPages: extractedPages || [] },
        docId
      );
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // ignore IndexedDB errors
  }
}

export async function loadDocParagraphs(
  docId: string
): Promise<{ paragraphs: ParagraphBlock[]; extractedPages?: number[] } | null> {
  try {
    const db = await openPdfDb();
    const raw: unknown = await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_PARAGRAPHS_STORE, 'readonly');
      const req = tx.objectStore(IDB_PARAGRAPHS_STORE).get(docId);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    if (
      raw &&
      typeof raw === 'object' &&
      Array.isArray((raw as { paragraphs?: unknown }).paragraphs)
    ) {
      const typed = raw as { paragraphs: ParagraphBlock[]; extractedPages?: number[] };
      const extractedPages = Array.isArray(typed.extractedPages) ? typed.extractedPages : undefined;
      // Guard against stale cache entries where extractedPages is non-empty while paragraphs is empty
      if (typed.paragraphs.length === 0 && extractedPages && extractedPages.length > 0) {
        return { paragraphs: [], extractedPages: [] };
      }
      return {
        paragraphs: typed.paragraphs,
        extractedPages,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function loadTheme(): ThemeMode {
  try {
    const v = localStorage.getItem(KEYS.THEME);
    if (v === 'sepia' || v === 'dark' || v === 'light') return v;
  } catch {
    // ignore storage quota errors
  }
  return 'light';
}

export function saveTheme(theme: ThemeMode): void {
  try {
    localStorage.setItem(KEYS.THEME, theme);
  } catch {
    // ignore
  }
}

export function loadLocalVocab(): VocabItem[] {
  try {
    const raw = localStorage.getItem(KEYS.VOCAB);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveLocalVocab(items: VocabItem[]): void {
  try {
    localStorage.setItem(KEYS.VOCAB, JSON.stringify(items));
  } catch {
    // ignore
  }
}

export function loadLocalDocs(): DocumentRecord[] {
  try {
    const raw = localStorage.getItem(KEYS.DOCS_META);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((d: DocumentRecord) => {
      const paras = Array.isArray(d?.paragraphs) ? d.paragraphs : [];
      const extracted = Array.isArray(d?.extractedPages) ? d.extractedPages : undefined;
      // Self-heal legacy records where paragraphs were stripped for localStorage but extractedPages stayed set
      if (paras.length === 0 && extracted && extracted.length > 0) {
        return { ...d, paragraphs: [], extractedPages: [] };
      }
      return { ...d, paragraphs: paras };
    });
  } catch {
    return [];
  }
}

export function saveLocalDocs(docs: DocumentRecord[]): void {
  try {
    // Keep localStorage tiny so 500+ page PDFs never hit the 5MB localStorage quota;
    // full paragraph arrays and extractedPages for larger docs are stored in IndexedDB (`doc_paragraphs`).
    const lightweight = docs.map((d) => {
      const keepInline = d.pageCount <= 12 && d.paragraphs.length <= 120;
      return {
        ...d,
        paragraphs: keepInline ? d.paragraphs : [],
        extractedPages: keepInline ? d.extractedPages : [],
        outline: d.outline ? d.outline.slice(0, 300) : undefined,
      };
    });
    localStorage.setItem(KEYS.DOCS_META, JSON.stringify(lightweight));
  } catch {
    // ignore storage quota errors
  }
}

export function loadLocalTranslations(): Record<string, Record<string, string>> {
  try {
    const raw = localStorage.getItem(KEYS.TRANSLATIONS);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function saveLocalTranslations(map: Record<string, Record<string, string>>): void {
  try {
    localStorage.setItem(KEYS.TRANSLATIONS, JSON.stringify(map));
  } catch {
    // ignore
  }
}

export function loadWebDavConfig(): WebDavConfig {
  try {
    const raw = localStorage.getItem(KEYS.WEBDAV);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        url: typeof parsed.url === 'string' ? parsed.url : '',
        username: typeof parsed.username === 'string' ? parsed.username : '',
        password: typeof parsed.password === 'string' ? parsed.password : '',
        remotePath:
          typeof parsed.remotePath === 'string' && parsed.remotePath
            ? parsed.remotePath
            : 'FolioBilingual/sync.json',
        autoSync: Boolean(parsed.autoSync),
        lastSyncedAt: typeof parsed.lastSyncedAt === 'string' ? parsed.lastSyncedAt : null,
      };
    }
  } catch {
    // ignore
  }
  return {
    url: '',
    username: '',
    password: '',
    remotePath: 'FolioBilingual/sync.json',
    autoSync: false,
    lastSyncedAt: null,
  };
}

export function sanitizeId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 120);
  return cleaned || `id_${Date.now()}`;
}

export function saveWebDavConfig(cfg: WebDavConfig): void {
  try {
    localStorage.setItem(KEYS.WEBDAV, JSON.stringify(cfg));
  } catch {
    // ignore
  }
}

export function loadActiveDocId(): string | null {
  try {
    return localStorage.getItem(KEYS.ACTIVE_DOC);
  } catch {
    return null;
  }
}

export function saveActiveDocId(id: string | null): void {
  try {
    if (id) {
      localStorage.setItem(KEYS.ACTIVE_DOC, id);
    } else {
      localStorage.removeItem(KEYS.ACTIVE_DOC);
    }
  } catch {
    // ignore
  }
}

export function mergeVocabLists(localList: VocabItem[], remoteList: VocabItem[]): VocabItem[] {
  const byId = new Map<string, VocabItem>();
  for (const item of localList) {
    byId.set(item.id, item);
  }
  for (const remote of remoteList) {
    const existing = byId.get(remote.id);
    if (!existing || remote.updatedAt >= existing.updatedAt) {
      byId.set(remote.id, remote);
    }
  }
  return Array.from(byId.values()).sort((a, b) => b.createdAt - a.createdAt);
}

export function mergeTranslationMaps(
  localMap: Record<string, Record<string, string>>,
  remoteMap: Record<string, Record<string, string>>
): Record<string, Record<string, string>> {
  const merged: Record<string, Record<string, string>> = {};
  const allDocIds = new Set([...Object.keys(localMap), ...Object.keys(remoteMap)]);
  for (const docId of allDocIds) {
    merged[docId] = {
      ...(localMap[docId] || {}),
      ...(remoteMap[docId] || {}),
    };
  }
  return merged;
}

export const DEFAULT_BUILTIN_MODEL = 'gemma-4-31b-it';

const DEFAULT_LLM_SETTINGS: LlmSettings = {
  mode: 'builtin',
  activeProfileId: null,
  profiles: [],
  builtinModel: DEFAULT_BUILTIN_MODEL,
  builtinRequestConfig: '',
};

export function loadLlmSettings(): LlmSettings {
  try {
    const raw = localStorage.getItem(KEYS.LLM);
    if (!raw) return DEFAULT_LLM_SETTINGS;
    const parsed = JSON.parse(raw);
    const profiles = Array.isArray(parsed?.profiles)
      ? parsed.profiles.filter(
          (p: unknown): p is LlmSettings['profiles'][number] =>
            Boolean(p) &&
            typeof p === 'object' &&
            typeof (p as Record<string, unknown>).id === 'string' &&
            typeof (p as Record<string, unknown>).protocol === 'string' &&
            typeof (p as Record<string, unknown>).baseUrl === 'string' &&
            typeof (p as Record<string, unknown>).model === 'string'
        )
      : [];
    const savedBuiltinModel =
      typeof parsed?.builtinModel === 'string' && parsed.builtinModel.trim()
        ? parsed.builtinModel.trim()
        : DEFAULT_BUILTIN_MODEL;
    return {
      mode: parsed?.mode === 'custom' && profiles.length > 0 ? 'custom' : 'builtin',
      activeProfileId:
        typeof parsed?.activeProfileId === 'string' ? parsed.activeProfileId : profiles[0]?.id || null,
      profiles,
      builtinModel: savedBuiltinModel,
      builtinRequestConfig:
        typeof parsed?.builtinRequestConfig === 'string' ? parsed.builtinRequestConfig : '',
    };
  } catch {
    return DEFAULT_LLM_SETTINGS;
  }
}

export function saveLlmSettings(settings: LlmSettings): void {
  try {
    localStorage.setItem(KEYS.LLM, JSON.stringify(settings));
  } catch {
    // ignore storage errors
  }
}

const DEFAULT_READER_PREFS: ReaderPreferences = {
  lookupMode: 'selection',
  hoverDelayMs: 450,
  lookupEngine: 'dictionary',
  allowSelectionInHover: false,
};

export function loadReaderPreferences(): ReaderPreferences {
  try {
    const raw = localStorage.getItem(KEYS.READER_PREFS);
    if (!raw) return DEFAULT_READER_PREFS;
    const parsed = JSON.parse(raw);
    const lookupMode = parsed?.lookupMode === 'hover' ? 'hover' : 'selection';
    const lookupEngine = parsed?.lookupEngine === 'llm' ? 'llm' : 'dictionary';
    const rawDelay = Number(parsed?.hoverDelayMs);
    const hoverDelayMs =
      Number.isFinite(rawDelay) && rawDelay >= 150 && rawDelay <= 1500
        ? Math.round(rawDelay)
        : DEFAULT_READER_PREFS.hoverDelayMs;
    const allowSelectionInHover = Boolean(parsed?.allowSelectionInHover);
    return { lookupMode, hoverDelayMs, lookupEngine, allowSelectionInHover };
  } catch {
    return DEFAULT_READER_PREFS;
  }
}

export function saveReaderPreferences(prefs: ReaderPreferences): void {
  try {
    localStorage.setItem(KEYS.READER_PREFS, JSON.stringify(prefs));
  } catch {
    // ignore storage errors
  }
}

