import type {
  DictionarySense,
  LlmProtocol,
  LlmProviderProfile,
  SyncBundle,
  WebDavConfig,
  WordLookupResult,
} from '../types';

export interface FetchedModelOption {
  id: string;
  label?: string;
  ownedBy?: string;
}

async function postJson<T>(endpoint: string, body: unknown): Promise<T> {
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message =
      typeof data?.error === 'string' && data.error
        ? data.error
        : `请求失败（HTTP ${res.status}）`;
    throw new Error(message);
  }
  return data as T;
}

export interface BuiltinLlmOptions {
  model?: string;
  requestConfig?: string;
}

export interface DictionaryLookupResponse {
  found: boolean;
  entry: WordLookupResult | null;
}

const FREE_DICTIONARY_POS_MAP: Record<string, string> = {
  noun: 'n.',
  verb: 'v.',
  adjective: 'adj.',
  adverb: 'adv.',
  preposition: 'prep.',
  conjunction: 'conj.',
  pronoun: 'pron.',
  determiner: 'det.',
  interjection: 'interj.',
  exclamation: 'interj.',
  article: 'art.',
};

function sanitizeHttpsUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  try {
    const normalized = raw.trim().startsWith('//') ? `https:${raw.trim()}` : raw.trim();
    const parsed = new URL(normalized);
    return parsed.protocol === 'https:' ? parsed.toString() : undefined;
  } catch {
    return undefined;
  }
}

function formatIpaText(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.trim().replace(/^\/+|\/+$/g, '').trim();
  return cleaned ? `/${cleaned}/` : '';
}

/**
 * Directly queries the public Free Dictionary API (https://api.dictionaryapi.dev)
 * for single English words without invoking any LLM.
 */
export async function lookupFreeDictionary(word: string): Promise<WordLookupResult | null> {
  const cleanWord = word
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u2010-\u2015]/g, '-')
    .trim()
    .replace(/^[^a-zA-Z]+|[^a-zA-Z]+$/g, '');

  if (!cleanWord || cleanWord.length > 48 || !/^[a-zA-Z][a-zA-Z'-]*$/.test(cleanWord)) {
    return null;
  }

  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), 4000);

  try {
    const res = await fetch(
      `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(cleanWord.toLowerCase())}`,
      {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      }
    );
    if (!res.ok) return null;

    const payload = (await res.json()) as Array<{
      word?: string;
      phonetic?: string;
      phonetics?: Array<{ text?: string; audio?: string }>;
      meanings?: Array<{
        partOfSpeech?: string;
        definitions?: Array<{
          definition?: string;
          example?: string;
          synonyms?: string[];
        }>;
        synonyms?: string[];
      }>;
    }>;

    const first = Array.isArray(payload)
      ? payload.find(
          (item) =>
            typeof item?.word === 'string' &&
            item.word.trim().toLowerCase() === cleanWord.toLowerCase()
        ) || null
      : null;
    if (!first || !Array.isArray(first.meanings) || first.meanings.length === 0) {
      return null;
    }

    const headword = (first.word || cleanWord).trim();
    let phoneticUk = '';
    let phoneticUs = '';
    let fallbackPhonetic = formatIpaText(first.phonetic);
    let audioUkUrl: string | undefined;
    let audioUsUrl: string | undefined;
    let audioUrl: string | undefined;

    for (const ph of first.phonetics || []) {
      const ipa = formatIpaText(ph?.text);
      const audio = sanitizeHttpsUrl(ph?.audio);
      if (ipa && !fallbackPhonetic) fallbackPhonetic = ipa;
      if (audio) {
        if (!audioUrl) audioUrl = audio;
        if (/-us\.mp3$/i.test(audio)) {
          audioUsUrl = audioUsUrl || audio;
          if (ipa) phoneticUs = phoneticUs || ipa;
        } else if (/-uk\.mp3$/i.test(audio)) {
          audioUkUrl = audioUkUrl || audio;
          if (ipa) phoneticUk = phoneticUk || ipa;
        }
      }
    }

    const primaryPhonetic = phoneticUs || phoneticUk || fallbackPhonetic;
    const senses: DictionarySense[] = [];
    const posList: string[] = [];
    const summaryParts: string[] = [];
    const synonyms = new Set<string>();
    let exampleEn = '';

    for (const meaning of first.meanings) {
      const rawPos = (meaning.partOfSpeech || '').trim().toLowerCase();
      const pos = FREE_DICTIONARY_POS_MAP[rawPos] || (rawPos ? `${rawPos}.` : '');
      if (pos && !posList.includes(pos)) posList.push(pos);

      for (const syn of meaning.synonyms || []) {
        const s = syn.trim();
        if (s && s.toLowerCase() !== headword.toLowerCase()) synonyms.add(s);
      }

      const defs: DictionarySense['definitions'] = [];
      for (const d of (meaning.definitions || []).slice(0, 4)) {
        const en = (d.definition || '').trim();
        const ex = (d.example || '').trim();
        if (en) {
          defs.push({ en, exampleEn: ex || undefined });
          if (!exampleEn && ex) exampleEn = ex;
        }
        for (const syn of d.synonyms || []) {
          const s = syn.trim();
          if (s && s.toLowerCase() !== headword.toLowerCase()) synonyms.add(s);
        }
      }

      if (defs.length > 0) {
        senses.push({ pos: pos || 'def.', definitions: defs });
        if (summaryParts.length < 2 && defs[0].en) {
          summaryParts.push(pos ? `${pos} ${defs[0].en}` : defs[0].en);
        }
      }
    }

    if (senses.length === 0) return null;

    return {
      word: headword,
      phonetic: primaryPhonetic,
      phoneticUk: phoneticUk || undefined,
      phoneticUs: phoneticUs || undefined,
      audioUrl: audioUsUrl || audioUrl || audioUkUrl,
      audioUkUrl,
      audioUsUrl,
      partOfSpeech: posList.slice(0, 4).join(' / '),
      translation: summaryParts.join(' ｜ '),
      contextMeaning: '',
      exampleEn,
      exampleZh: '',
      source: 'dictionary',
      sourceName: 'Free Dictionary API',
      senses,
      synonyms: Array.from(synonyms).slice(0, 6),
    };
  } catch {
    return null;
  } finally {
    window.clearTimeout(timeoutId);
  }
}

export async function lookupDictionary(word: string): Promise<DictionaryLookupResponse> {
  return postJson<DictionaryLookupResponse>('/api/dictionary/lookup', { word });
}

export async function lookupWord(
  word: string,
  contextSentence?: string,
  customProvider?: LlmProviderProfile | null,
  builtinOptions?: BuiltinLlmOptions
): Promise<WordLookupResult> {
  return postJson<WordLookupResult>('/api/translate/word', {
    word,
    contextSentence,
    customProvider: customProvider || undefined,
    builtinModel:
      !customProvider && builtinOptions?.model?.trim()
        ? builtinOptions.model.trim()
        : undefined,
    builtinRequestConfig:
      !customProvider && builtinOptions?.requestConfig?.trim()
        ? builtinOptions.requestConfig
        : undefined,
  });
}

export async function translateParagraphBatch(
  paragraphs: Array<{ id: string; text: string }>,
  documentTitle?: string,
  customProvider?: LlmProviderProfile | null,
  builtinOptions?: BuiltinLlmOptions
): Promise<Record<string, string>> {
  const res = await postJson<{
    translations: Array<{ id: string; translatedText: string }>;
  }>('/api/translate/paragraphs', {
    paragraphs,
    documentTitle,
    customProvider: customProvider || undefined,
    builtinModel:
      !customProvider && builtinOptions?.model?.trim()
        ? builtinOptions.model.trim()
        : undefined,
    builtinRequestConfig:
      !customProvider && builtinOptions?.requestConfig?.trim()
        ? builtinOptions.requestConfig
        : undefined,
  });

  const map: Record<string, string> = {};
  for (const entry of res.translations || []) {
    if (entry.id && typeof entry.translatedText === 'string') {
      map[entry.id] = entry.translatedText;
    }
  }
  return map;
}

export async function testLlmProvider(
  provider: LlmProviderProfile
): Promise<{ ok: boolean; latencyMs: number; sample: string }> {
  return postJson<{ ok: boolean; latencyMs: number; sample: string }>('/api/llm/test', {
    customProvider: provider,
  });
}

export async function testBuiltinModel(
  builtinModel?: string,
  builtinRequestConfig?: string
): Promise<{ ok: boolean; latencyMs: number; sample: string; model: string }> {
  return postJson<{ ok: boolean; latencyMs: number; sample: string; model: string }>(
    '/api/llm/test',
    {
      builtinModel: builtinModel?.trim() || undefined,
      builtinRequestConfig: builtinRequestConfig?.trim() || undefined,
    }
  );
}

export async function fetchBuiltinModels(): Promise<FetchedModelOption[]> {
  const res = await postJson<{ models: FetchedModelOption[] }>('/api/llm/models', {
    mode: 'builtin',
  });
  return Array.isArray(res.models) ? res.models : [];
}

export async function fetchProviderModels(params: {
  protocol: LlmProtocol;
  baseUrl: string;
  apiKey: string;
  customHeaders?: Record<string, string>;
  proxyUrl?: string;
}): Promise<FetchedModelOption[]> {
  const res = await postJson<{ models: FetchedModelOption[] }>('/api/llm/models', {
    customProvider: params,
  });
  return Array.isArray(res.models) ? res.models : [];
}

export async function testWebDavConnection(config: WebDavConfig): Promise<{ ok: boolean }> {
  return postJson<{ ok: boolean }>('/api/webdav/test', {
    url: config.url,
    username: config.username,
    password: config.password,
  });
}

export async function pushToWebDav(
  config: WebDavConfig,
  payload: SyncBundle
): Promise<{ ok: boolean; syncedAt: string }> {
  return postJson<{ ok: boolean; syncedAt: string }>('/api/webdav/push', {
    url: config.url,
    username: config.username,
    password: config.password,
    remotePath: config.remotePath,
    payload,
  });
}

export async function pullFromWebDav(
  config: WebDavConfig
): Promise<{ exists: boolean; payload: SyncBundle | null }> {
  return postJson<{ exists: boolean; payload: SyncBundle | null }>('/api/webdav/pull', {
    url: config.url,
    username: config.username,
    password: config.password,
    remotePath: config.remotePath,
  });
}
