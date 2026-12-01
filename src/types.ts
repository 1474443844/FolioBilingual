export type ThemeMode = 'light' | 'sepia' | 'dark';

export type WordLookupMode = 'selection' | 'hover';

export type WordLookupEngine = 'dictionary' | 'llm';

export interface ReaderPreferences {
  lookupMode: WordLookupMode;
  hoverDelayMs: number;
  lookupEngine: WordLookupEngine;
  allowSelectionInHover?: boolean;
}

export type ReaderViewMode = 'split' | 'interleaved' | 'original';

export type AppSection = 'reader' | 'vocab' | 'flashcards' | 'sync';

export type MasteryLevel = 'new' | 'learning' | 'mastered';

export interface ParagraphBlock {
  id: string;
  pageNumber: number;
  indexOnPage: number;
  text: string;
  isHeading: boolean;
  /** Normalized PDF bounding box (0..1 relative to page width/height, top-down) */
  bbox: {
    x: number;
    y: number;
    width: number;
    height: number;
  };
}

export interface PdfOutlineItem {
  title: string;
  pageNumber: number;
  level: number;
}

export interface DocumentRecord {
  id: string;
  title: string;
  fileName: string;
  pageCount: number;
  currentPage: number;
  isSample: boolean;
  hasLocalPdf: boolean;
  paragraphs: ParagraphBlock[];
  /** Sorted page numbers whose text paragraphs have been extracted (undefined for legacy fully-extracted docs) */
  extractedPages?: number[];
  /** Native PDF bookmarks / table of contents if available */
  outline?: PdfOutlineItem[];
  createdAt: number;
  updatedAt: number;
}

export interface DictionarySenseDefinition {
  zh?: string;
  en?: string;
  exampleEn?: string;
  exampleZh?: string;
}

export interface DictionarySense {
  pos: string;
  definitions: DictionarySenseDefinition[];
}

export interface WordFormItem {
  label: string;
  value: string;
}

export type WordMorphologyType = 'base' | 'inflection' | 'independent_derived';

export interface LemmaPreview {
  word: string;
  phonetic?: string;
  partOfSpeech?: string;
  translation?: string;
  wordForms: WordFormItem[];
}

export interface WordLookupResult {
  word: string;
  phonetic: string;
  phoneticUk?: string;
  phoneticUs?: string;
  audioUrl?: string;
  audioUkUrl?: string;
  audioUsUrl?: string;
  partOfSpeech: string;
  translation: string;
  contextMeaning: string;
  exampleEn: string;
  exampleZh: string;
  source?: 'dictionary' | 'llm';
  sourceName?: string;
  senses?: DictionarySense[];
  examTags?: string[];
  wordForms?: WordFormItem[];
  synonyms?: string[];
  lemma?: string;
  morphologyType?: WordMorphologyType;
  inflectionRelation?: string;
  lemmaPreview?: LemmaPreview;
}

export interface VocabItem {
  id: string;
  word: string;
  phonetic: string;
  phoneticUk?: string;
  phoneticUs?: string;
  audioUrl?: string;
  audioUkUrl?: string;
  audioUsUrl?: string;
  partOfSpeech: string;
  translation: string;
  contextMeaning: string;
  contextSentence: string;
  senses?: DictionarySense[];
  examTags?: string[];
  wordForms?: WordFormItem[];
  synonyms?: string[];
  exampleEn?: string;
  exampleZh?: string;
  source?: 'dictionary' | 'llm';
  sourceName?: string;
  tags: string[];
  mastery: MasteryLevel;
  docId: string;
  docTitle: string;
  pageNumber: number;
  paragraphId: string;
  reviewCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface WebDavConfig {
  url: string;
  username: string;
  password: string;
  remotePath: string;
  autoSync: boolean;
  lastSyncedAt: string | null;
}

export interface SyncBundle {
  version: number;
  exportedAt: string;
  vocab: VocabItem[];
  translations: Record<string, Record<string, string>>;
  docMeta: Array<{
    id: string;
    title: string;
    fileName: string;
    pageCount: number;
    currentPage: number;
    isSample: boolean;
    updatedAt: number;
  }>;
}

export interface SelectionPopoverState {
  word: string;
  contextSentence: string;
  pageNumber: number;
  paragraphId: string;
  x: number;
  y: number;
  loading: boolean;
  result: WordLookupResult | null;
  error: string | null;
  contextLoading?: boolean;
  contextError?: string | null;
  /** Original word selected in the PDF before switching to its lemma or another word form */
  originWord?: string;
  /** Cached result for originWord so returning back is instant */
  originResult?: WordLookupResult | null;
}

export interface ToastMessage {
  id: string;
  type: 'info' | 'success' | 'error';
  text: string;
}

export type LlmProtocol =
  | 'openai-chat'
  | 'openai-responses'
  | 'anthropic-messages'
  | 'google-gemini';

export interface LlmProviderProfile {
  id: string;
  name: string;
  protocol: LlmProtocol;
  baseUrl: string;
  apiKey: string;
  model: string;
  /** Optional user-defined HTTP headers merged into outbound provider requests */
  customHeaders?: Record<string, string>;
  /** Optional user-defined JSON object deep-merged into outbound request body (null values remove default keys) */
  customRequestBody?: string;
  /** Optional per-provider outbound proxy URL (http://, https://, socks4://, socks4a://, socks5://, socks5h://) */
  proxyUrl?: string;
}

export interface LlmSettings {
  mode: 'builtin' | 'custom';
  activeProfileId: string | null;
  profiles: LlmProviderProfile[];
  /** Selected model ID for the built-in Gemini/Gemma engine (defaults to gemma-4-31b-it) */
  builtinModel?: string;
  /** Optional user-defined JSON object merged into built-in model config */
  builtinRequestConfig?: string;
}

