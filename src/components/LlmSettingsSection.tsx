import React, { useEffect, useMemo, useState } from 'react';
import {
  Braces,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cpu,
  Eye,
  EyeOff,
  Loader2,
  Network,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import type { LlmProtocol, LlmProviderProfile, LlmSettings } from '../types';
import {
  fetchBuiltinModels,
  fetchProviderModels,
  testBuiltinModel,
  testLlmProvider,
  type FetchedModelOption,
} from '../lib/api';
import { DEFAULT_BUILTIN_MODEL } from '../lib/storage';

interface LlmSettingsSectionProps {
  settings: LlmSettings;
  onChange: (next: LlmSettings) => void;
  onToast: (type: 'info' | 'success' | 'error', text: string) => void;
}

const PROTOCOL_META: Record<
  LlmProtocol,
  {
    label: string;
    shortLabel: string;
    defaultName: string;
    defaultBaseUrl: string;
    defaultModel: string;
    endpointHint: string;
    bodyPlaceholder: string;
  }
> = {
  'openai-chat': {
    label: 'OpenAI · Chat Completions',
    shortLabel: 'OpenAI Chat',
    defaultName: 'OpenAI Chat',
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    endpointHint: 'POST {Base URL}/chat/completions',
    bodyPlaceholder: '{\n  "temperature": 0.2,\n  "response_format": null\n}',
  },
  'openai-responses': {
    label: 'OpenAI · Responses API',
    shortLabel: 'OpenAI Responses',
    defaultName: 'OpenAI Responses',
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4.1-mini',
    endpointHint: 'POST {Base URL}/responses',
    bodyPlaceholder: '{\n  "temperature": 0.2,\n  "reasoning": { "effort": "low" }\n}',
  },
  'anthropic-messages': {
    label: 'Anthropic · Messages API',
    shortLabel: 'Anthropic Messages',
    defaultName: 'Anthropic Claude',
    defaultBaseUrl: 'https://api.anthropic.com/v1',
    defaultModel: 'claude-3-5-sonnet-latest',
    endpointHint: 'POST {Base URL}/messages',
    bodyPlaceholder: '{\n  "temperature": 0.2,\n  "max_tokens": 8192\n}',
  },
  'google-gemini': {
    label: 'Google · Gemini API',
    shortLabel: 'Google Gemini',
    defaultName: 'Google Gemini',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    defaultModel: 'gemini-2.5-flash',
    endpointHint: 'POST {Base URL}/models/{model}:generateContent',
    bodyPlaceholder:
      '{\n  "generationConfig": {\n    "temperature": 0.2,\n    "thinkingConfig": { "thinkingBudget": 0 }\n  }\n}',
  },
};

const ALL_PROTOCOLS: LlmProtocol[] = [
  'openai-chat',
  'openai-responses',
  'anthropic-messages',
  'google-gemini',
];

const PROTOCOL_PRESETS: Record<
  LlmProtocol,
  Array<{ label: string; patch: Record<string, unknown> }>
> = {
  'openai-chat': [
    { label: '低温翻译', patch: { temperature: 0.2 } },
    { label: '关闭思考', patch: { enable_thinking: false } },
    { label: '低推理开销', patch: { reasoning_effort: 'low' } },
    { label: '移除 JSON 模式', patch: { response_format: null } },
  ],
  'openai-responses': [
    { label: '低推理开销', patch: { reasoning: { effort: 'low' } } },
    { label: '低温翻译', patch: { temperature: 0.2 } },
    { label: '移除 JSON 模式', patch: { text: null } },
  ],
  'anthropic-messages': [
    { label: '低温翻译', patch: { temperature: 0.2 } },
    { label: '扩大输出', patch: { max_tokens: 8192 } },
    { label: '开启思考', patch: { thinking: { type: 'enabled', budget_tokens: 2048 } } },
  ],
  'google-gemini': [
    {
      label: '关闭思考',
      patch: { generationConfig: { thinkingConfig: { thinkingBudget: 0 } } },
    },
    { label: '低温翻译', patch: { generationConfig: { temperature: 0.2 } } },
    { label: '移除 JSON 模式', patch: { generationConfig: { responseMimeType: null } } },
  ],
};

const BUILTIN_MODEL_PRESETS: Array<{ id: string; label: string; desc: string }> = [
  { id: 'gemma-4-31b-it', label: 'Gemma 4 31B', desc: '轻量开源 · 当前默认' },
  { id: 'gemini-4-hydrogen', label: 'Gemini 4 Flash', desc: '高速通用 · 日常推荐' },
  { id: 'gemini-3.1-flash-lite', label: 'Gemini 3.1 Flash Lite', desc: '极速低延迟' },
  { id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', desc: '均衡稳定' },
  { id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', desc: '高质量学术精翻' },
  { id: 'gemini-4-neon', label: 'Gemini 4 Pro', desc: '深度语境理解' },
];

const BUILTIN_PRESETS: Array<{ label: string; patch: Record<string, unknown> }> = [
  { label: '低温翻译', patch: { temperature: 0.2 } },
  { label: '移除思考参数', patch: { thinkingConfig: null } },
  { label: '关闭 JSON 模式', patch: { responseMimeType: null, responseSchema: null } },
  { label: '限制最大输出', patch: { maxOutputTokens: 4096 } },
];

interface HeaderRow {
  id: string;
  key: string;
  value: string;
}

const BLOCKED_HEADER_NAMES = new Set([
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
  'keep-alive',
  'upgrade',
  'te',
  'trailer',
  'proxy-connection',
  'proxy-authenticate',
  'proxy-authorization',
]);
const VALID_HEADER_NAME_RE = /^[A-Za-z0-9!#$%&'*+\-.^_`|~]{1,128}$/;

const HEADER_PRESETS: Array<{
  label: string;
  entries: Array<{ key: string; value: string }>;
}> = [
  {
    label: 'OpenRouter 来源',
    entries: [
      { key: 'HTTP-Referer', value: 'https://foliobilingual.app' },
      { key: 'X-Title', value: 'FolioBilingual' },
    ],
  },
  {
    label: 'OpenAI 组织',
    entries: [{ key: 'OpenAI-Organization', value: '' }],
  },
  {
    label: 'Anthropic Beta',
    entries: [{ key: 'anthropic-beta', value: 'prompt-caching-2024-07-31' }],
  },
  {
    label: '自定义 User-Agent',
    entries: [{ key: 'User-Agent', value: 'FolioBilingual/1.0' }],
  },
];

function createHeaderRow(key = '', value = ''): HeaderRow {
  return {
    id: `hdr_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    key,
    value,
  };
}

function recordToHeaderRows(map?: Record<string, string>): HeaderRow[] {
  if (!map || typeof map !== 'object') return [];
  return Object.entries(map).map(([k, v]) => createHeaderRow(k, String(v ?? '')));
}

function validateHeaderRows(rows: HeaderRow[]): {
  valid: boolean;
  headers: Record<string, string> | undefined;
  count: number;
  error: string | null;
} {
  const nonEmpty = rows.filter((r) => r.key.trim() !== '' || r.value.trim() !== '');
  if (nonEmpty.length === 0) {
    return { valid: true, headers: undefined, count: 0, error: null };
  }
  if (nonEmpty.length > 30) {
    return {
      valid: false,
      headers: undefined,
      count: nonEmpty.length,
      error: '自定义请求头数量过多（最多支持 30 项）。',
    };
  }
  const out: Record<string, string> = {};
  const seenLower = new Set<string>();
  for (const row of nonEmpty) {
    const k = row.key.trim();
    if (!k) {
      return {
        valid: false,
        headers: undefined,
        count: nonEmpty.length,
        error: '存在已填写 Value 但未填写 Header 名称的空行。',
      };
    }
    if (!VALID_HEADER_NAME_RE.test(k)) {
      return {
        valid: false,
        headers: undefined,
        count: nonEmpty.length,
        error: `请求头名称「${k}」包含非法字符（仅支持 ASCII 字母、数字和 - _ 等符号）。`,
      };
    }
    const lower = k.toLowerCase();
    if (BLOCKED_HEADER_NAMES.has(lower)) {
      return {
        valid: false,
        headers: undefined,
        count: nonEmpty.length,
        error: `不允许自定义受限的传输层请求头「${k}」。`,
      };
    }
    if (seenLower.has(lower)) {
      return {
        valid: false,
        headers: undefined,
        count: nonEmpty.length,
        error: `存在重复的请求头名称「${k}」（HTTP 请求头不区分大小写）。`,
      };
    }
    if (/[\r\n\0]/.test(row.value)) {
      return {
        valid: false,
        headers: undefined,
        count: nonEmpty.length,
        error: `请求头「${k}」的值不能包含换行符。`,
      };
    }
    if (row.value.length > 2048) {
      return {
        valid: false,
        headers: undefined,
        count: nonEmpty.length,
        error: `请求头「${k}」的值过长（最多 2048 字符）。`,
      };
    }
    seenLower.add(lower);
    out[k] = row.value;
  }
  return {
    valid: true,
    headers: out,
    count: Object.keys(out).length,
    error: null,
  };
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

/**
 * Merges a preset patch into the user's editable JSON object while preserving
 * explicit `null` values (which signify deleting default fields on send).
 */
function mergeEditorPatch(
  base: Record<string, unknown>,
  patch: Record<string, unknown>
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...base };
  for (const [key, val] of Object.entries(patch)) {
    if (isPlainRecord(val) && isPlainRecord(result[key])) {
      result[key] = mergeEditorPatch(result[key] as Record<string, unknown>, val);
    } else {
      result[key] = val;
    }
  }
  return result;
}

/**
 * Mirrors server.ts deepMergeRequestBody: recursively merges overrides and
 * removes any key explicitly set to `null`.
 */
function deepMergePreview(
  base: Record<string, unknown>,
  overrides: Record<string, unknown> | null
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...base };
  if (!overrides) return result;
  for (const [key, val] of Object.entries(overrides)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    if (val === null) {
      delete result[key];
    } else if (isPlainRecord(val) && isPlainRecord(result[key])) {
      result[key] = deepMergePreview(result[key] as Record<string, unknown>, val);
    } else {
      result[key] = val;
    }
  }
  return result;
}

function validateJsonObjectString(raw: string): {
  valid: boolean;
  parsed: Record<string, unknown> | null;
  error: string | null;
} {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { valid: true, parsed: null, error: null };
  }
  if (trimmed.length > 16000) {
    return { valid: false, parsed: null, error: 'JSON 内容过长（最多 16KB）。' };
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (!isPlainRecord(parsed)) {
      return {
        valid: false,
        parsed: null,
        error: '必须是 JSON 对象格式（以 { 开头、} 结尾）。',
      };
    }
    return { valid: true, parsed, error: null };
  } catch (err) {
    const detail = err instanceof Error ? err.message : '语法错误';
    return {
      valid: false,
      parsed: null,
      error: `JSON 语法无效：${detail}`,
    };
  }
}

function buildProtocolBasePreview(
  protocol: LlmProtocol,
  model: string
): Record<string, unknown> {
  const modelName = model.trim() || PROTOCOL_META[protocol].defaultModel;
  if (protocol === 'openai-chat') {
    return {
      model: modelName,
      messages: [
        { role: 'system', content: '{{systemInstruction}}' },
        { role: 'user', content: '{{userPrompt}}' },
      ],
      response_format: { type: 'json_object' },
    };
  }
  if (protocol === 'openai-responses') {
    return {
      model: modelName,
      instructions: '{{systemInstruction}}',
      input: '{{userPrompt}}',
      text: { format: { type: 'json_object' } },
    };
  }
  if (protocol === 'anthropic-messages') {
    return {
      model: modelName,
      max_tokens: 4096,
      system: '{{systemInstruction}}',
      messages: [{ role: 'user', content: '{{userPrompt}}' }],
    };
  }
  return {
    systemInstruction: { parts: [{ text: '{{systemInstruction}}' }] },
    contents: [{ role: 'user', parts: [{ text: '{{userPrompt}}' }] }],
    generationConfig: { responseMimeType: 'application/json' },
  };
}

function buildBuiltinBasePreview(modelId: string): Record<string, unknown> {
  const normalized = modelId.trim().replace(/^models\//i, '').toLowerCase();
  const includesThinking = /^gemini-(3|4)/.test(normalized);
  return {
    ...(includesThinking ? { thinkingConfig: { thinkingLevel: 'LOW' } } : {}),
    systemInstruction: '{{systemInstruction}}',
    responseMimeType: 'application/json',
    responseSchema: '{{schema}}',
  };
}

const ALLOWED_PROXY_PROTOCOLS = new Set([
  'http:',
  'https:',
  'socks:',
  'socks4:',
  'socks4a:',
  'socks5:',
  'socks5h:',
]);

function validateProxyUrlInput(raw: string): {
  valid: boolean;
  normalized?: string;
  error?: string;
} {
  const trimmed = raw.trim();
  if (!trimmed) return { valid: true, normalized: undefined };
  if (/[\r\n\0\s]/.test(trimmed)) {
    return { valid: false, error: '代理地址不能包含空格或换行符。' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      valid: false,
      error: '代理地址格式无效，请以 http://、https://、socks4:// 或 socks5h:// 开头。',
    };
  }
  const proto = parsed.protocol.toLowerCase();
  if (!ALLOWED_PROXY_PROTOCOLS.has(proto)) {
    return {
      valid: false,
      error: '代理协议仅支持 HTTP、HTTPS、SOCKS4、SOCKS4a、SOCKS5 或 SOCKS5h。',
    };
  }
  if (!parsed.hostname) {
    return { valid: false, error: '代理地址缺少主机名或 IP。' };
  }
  if (parsed.port) {
    const portNum = Number(parsed.port);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      return { valid: false, error: '代理端口须为 1–65535 之间的整数。' };
    }
  }
  return { valid: true, normalized: trimmed };
}

function getProxyBadgeLabel(proxyUrl?: string): string | null {
  const trimmed = proxyUrl?.trim();
  if (!trimmed) return null;
  try {
    const proto = new URL(trimmed).protocol.replace(':', '').toUpperCase();
    return `${proto} 代理`;
  } catch {
    return '代理';
  }
}

function createDraft(protocol: LlmProtocol = 'openai-chat'): LlmProviderProfile {
  const meta = PROTOCOL_META[protocol];
  return {
    id: `llm_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    name: meta.defaultName,
    protocol,
    baseUrl: meta.defaultBaseUrl,
    apiKey: '',
    model: meta.defaultModel,
    customRequestBody: '',
    proxyUrl: '',
  };
}

export const LlmSettingsSection: React.FC<LlmSettingsSectionProps> = ({
  settings,
  onChange,
  onToast,
}) => {
  const initialDraft = useMemo(() => {
    const active = settings.profiles.find((p) => p.id === settings.activeProfileId);
    return active || settings.profiles[0] || createDraft('openai-chat');
  }, [settings.activeProfileId, settings.profiles]);

  const [draft, setDraft] = useState<LlmProviderProfile>(initialDraft);
  const [showKey, setShowKey] = useState(false);
  const [showProxyUrl, setShowProxyUrl] = useState(true);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    type: 'idle' | 'ok' | 'error';
    text: string;
  }>({ type: 'idle', text: '' });

  // Custom provider model fetching state
  const [customFetchedModels, setCustomFetchedModels] = useState<FetchedModelOption[]>([]);
  const [fetchingCustomModels, setFetchingCustomModels] = useState(false);
  const [customFetchError, setCustomFetchError] = useState<string>('');
  const [showCustomModelList, setShowCustomModelList] = useState(false);
  const [customModelSearch, setCustomModelSearch] = useState('');

  // Custom provider headers state
  const [headerRows, setHeaderRows] = useState<HeaderRow[]>(() =>
    recordToHeaderRows(initialDraft.customHeaders)
  );
  const [showCustomHeaders, setShowCustomHeaders] = useState<boolean>(() =>
    Boolean(initialDraft.customHeaders && Object.keys(initialDraft.customHeaders).length > 0)
  );

  // Custom provider request body JSON state
  const [showCustomBody, setShowCustomBody] = useState<boolean>(() =>
    Boolean(initialDraft.customRequestBody?.trim())
  );
  const [showCustomPreview, setShowCustomPreview] = useState(false);

  // Built-in engine model + fetching + request config JSON state
  const activeBuiltinModel = settings.builtinModel?.trim() || DEFAULT_BUILTIN_MODEL;
  const [builtinModelDraft, setBuiltinModelDraft] = useState<string>(activeBuiltinModel);
  const [builtinFetchedModels, setBuiltinFetchedModels] = useState<FetchedModelOption[]>([]);
  const [fetchingBuiltinModels, setFetchingBuiltinModels] = useState(false);
  const [builtinFetchError, setBuiltinFetchError] = useState<string>('');
  const [showBuiltinModelList, setShowBuiltinModelList] = useState(false);
  const [builtinModelSearch, setBuiltinModelSearch] = useState('');
  const [testingBuiltin, setTestingBuiltin] = useState(false);
  const [builtinTestResult, setBuiltinTestResult] = useState<{
    type: 'idle' | 'ok' | 'error';
    text: string;
  }>({ type: 'idle', text: '' });
  const [builtinConfigDraft, setBuiltinConfigDraft] = useState<string>(
    () => settings.builtinRequestConfig || ''
  );
  const [showBuiltinConfig, setShowBuiltinConfig] = useState<boolean>(() =>
    Boolean(settings.builtinRequestConfig?.trim())
  );
  const [showBuiltinPreview, setShowBuiltinPreview] = useState(false);

  useEffect(() => {
    setBuiltinModelDraft(settings.builtinModel?.trim() || DEFAULT_BUILTIN_MODEL);
  }, [settings.builtinModel]);

  useEffect(() => {
    setBuiltinConfigDraft(settings.builtinRequestConfig || '');
  }, [settings.builtinRequestConfig]);

  const filteredBuiltinModels = useMemo(() => {
    const q = builtinModelSearch.trim().toLowerCase();
    if (!q) return builtinFetchedModels;
    return builtinFetchedModels.filter(
      (m) =>
        m.id.toLowerCase().includes(q) ||
        (m.label && m.label.toLowerCase().includes(q))
    );
  }, [builtinFetchedModels, builtinModelSearch]);

  const filteredCustomModels = useMemo(() => {
    const q = customModelSearch.trim().toLowerCase();
    if (!q) return customFetchedModels;
    return customFetchedModels.filter(
      (m) =>
        m.id.toLowerCase().includes(q) ||
        (m.label && m.label.toLowerCase().includes(q)) ||
        (m.ownedBy && m.ownedBy.toLowerCase().includes(q))
    );
  }, [customFetchedModels, customModelSearch]);

  const isExisting = settings.profiles.some((p) => p.id === draft.id);

  const customHeadersValidation = useMemo(
    () => validateHeaderRows(headerRows),
    [headerRows]
  );

  const customBodyValidation = useMemo(
    () => validateJsonObjectString(draft.customRequestBody || ''),
    [draft.customRequestBody]
  );

  const proxyUrlValidation = useMemo(
    () => validateProxyUrlInput(draft.proxyUrl || ''),
    [draft.proxyUrl]
  );

  const builtinConfigValidation = useMemo(
    () => validateJsonObjectString(builtinConfigDraft),
    [builtinConfigDraft]
  );

  const customPreviewJson = useMemo(() => {
    const base = buildProtocolBasePreview(draft.protocol, draft.model);
    const merged = customBodyValidation.valid
      ? deepMergePreview(base, customBodyValidation.parsed)
      : base;
    return JSON.stringify(merged, null, 2);
  }, [draft.protocol, draft.model, customBodyValidation]);

  const builtinPreviewJson = useMemo(() => {
    const base = buildBuiltinBasePreview(builtinModelDraft || activeBuiltinModel);
    const merged = builtinConfigValidation.valid
      ? deepMergePreview(base, builtinConfigValidation.parsed)
      : base;
    return JSON.stringify(merged, null, 2);
  }, [builtinModelDraft, activeBuiltinModel, builtinConfigValidation]);

  const builtinModelDirty =
    builtinModelDraft.trim() !== activeBuiltinModel && builtinModelDraft.trim().length > 0;

  const builtinDirty =
    builtinConfigDraft.trim() !== (settings.builtinRequestConfig || '').trim();

  const handleModeSwitch = (mode: 'builtin' | 'custom') => {
    if (mode === 'custom' && settings.profiles.length === 0) {
      onChange({ ...settings, mode: 'custom' });
      return;
    }
    const nextActiveId =
      mode === 'custom'
        ? settings.activeProfileId || settings.profiles[0]?.id || null
        : settings.activeProfileId;
    onChange({
      ...settings,
      mode,
      activeProfileId: nextActiveId,
    });
    onToast(
      'info',
      mode === 'builtin'
        ? '已切换为内置默认翻译服务。'
        : '已切换为自定义 LLM 提供商。'
    );
  };

  const handleSelectProfile = (profile: LlmProviderProfile) => {
    setDraft(profile);
    const nextRows = recordToHeaderRows(profile.customHeaders);
    setHeaderRows(nextRows);
    setShowCustomHeaders(nextRows.length > 0);
    setShowCustomBody(Boolean(profile.customRequestBody?.trim()));
    setShowCustomPreview(false);
    setCustomFetchedModels([]);
    setCustomFetchError('');
    setShowCustomModelList(false);
    setCustomModelSearch('');
    setTestResult({ type: 'idle', text: '' });
    onChange({
      ...settings,
      mode: 'custom',
      activeProfileId: profile.id,
    });
  };

  const handleProtocolChange = (nextProto: LlmProtocol) => {
    const prevMeta = PROTOCOL_META[draft.protocol];
    const nextMeta = PROTOCOL_META[nextProto];
    const shouldReplaceBase =
      !draft.baseUrl.trim() || draft.baseUrl.trim() === prevMeta.defaultBaseUrl;
    const shouldReplaceModel =
      !draft.model.trim() || draft.model.trim() === prevMeta.defaultModel;
    const shouldReplaceName =
      !draft.name.trim() || draft.name.trim() === prevMeta.defaultName;

    setDraft({
      ...draft,
      protocol: nextProto,
      baseUrl: shouldReplaceBase ? nextMeta.defaultBaseUrl : draft.baseUrl,
      model: shouldReplaceModel ? nextMeta.defaultModel : draft.model,
      name: shouldReplaceName ? nextMeta.defaultName : draft.name,
    });
    setCustomFetchedModels([]);
    setCustomFetchError('');
    setShowCustomModelList(false);
    setCustomModelSearch('');
    setTestResult({ type: 'idle', text: '' });
  };

  const handleFetchBuiltinModels = async () => {
    setFetchingBuiltinModels(true);
    setBuiltinFetchError('');
    try {
      const models = await fetchBuiltinModels();
      setBuiltinFetchedModels(models);
      setShowBuiltinModelList(true);
      setBuiltinModelSearch('');
      onToast('success', `已拉取 ${models.length} 个可用内置模型。`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '拉取内置模型列表失败。';
      setBuiltinFetchError(msg);
      onToast('error', msg);
    } finally {
      setFetchingBuiltinModels(false);
    }
  };

  const handleAddHeaderRow = () => {
    setHeaderRows((prev) => [...prev, createHeaderRow()]);
  };

  const handleUpdateHeaderRow = (id: string, field: 'key' | 'value', val: string) => {
    setHeaderRows((prev) =>
      prev.map((row) => (row.id === id ? { ...row, [field]: val } : row))
    );
  };

  const handleRemoveHeaderRow = (id: string) => {
    setHeaderRows((prev) => prev.filter((row) => row.id !== id));
  };

  const handleApplyHeaderPreset = (entries: Array<{ key: string; value: string }>) => {
    setHeaderRows((prev) => {
      const next = [...prev];
      for (const entry of entries) {
        const idx = next.findIndex(
          (r) => r.key.trim().toLowerCase() === entry.key.toLowerCase()
        );
        if (idx >= 0) {
          next[idx] = {
            ...next[idx],
            key: entry.key,
            value: entry.value || next[idx].value,
          };
        } else {
          next.push(createHeaderRow(entry.key, entry.value));
        }
      }
      return next;
    });
  };

  const handleFetchCustomModels = async () => {
    const baseUrl = draft.baseUrl.trim();
    const apiKey = draft.apiKey.trim();
    if (!baseUrl || !apiKey) {
      const msg = '请先填写接口地址（Base URL）和提供商密钥（API Key）后再拉取模型。';
      setCustomFetchError(msg);
      onToast('error', msg);
      return;
    }
    if (!customHeadersValidation.valid) {
      const msg = customHeadersValidation.error || '自定义请求头格式有误。';
      setCustomFetchError(msg);
      onToast('error', msg);
      return;
    }
    if (!proxyUrlValidation.valid) {
      const msg = proxyUrlValidation.error || '代理地址格式有误。';
      setCustomFetchError(msg);
      onToast('error', msg);
      return;
    }
    setFetchingCustomModels(true);
    setCustomFetchError('');
    try {
      const models = await fetchProviderModels({
        protocol: draft.protocol,
        baseUrl,
        apiKey,
        customHeaders: customHeadersValidation.headers,
        proxyUrl: proxyUrlValidation.normalized,
      });
      setCustomFetchedModels(models);
      setShowCustomModelList(true);
      setCustomModelSearch('');
      onToast('success', `已拉取 ${models.length} 个模型，点击即可填入。`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '拉取模型列表失败，可直接在上方手动填写。';
      setCustomFetchError(msg);
      onToast('error', msg);
    } finally {
      setFetchingCustomModels(false);
    }
  };

  const handleApplyCustomPreset = (patch: Record<string, unknown>) => {
    const current = validateJsonObjectString(draft.customRequestBody || '');
    const baseObj = current.valid && current.parsed ? current.parsed : {};
    const merged = mergeEditorPatch(baseObj, patch);
    setDraft({
      ...draft,
      customRequestBody: JSON.stringify(merged, null, 2),
    });
  };

  const handleFormatCustomBody = () => {
    const raw = (draft.customRequestBody || '').trim();
    if (!raw) return;
    const check = validateJsonObjectString(raw);
    if (!check.valid || !check.parsed) {
      onToast('error', check.error || 'JSON 格式有误，无法格式化。');
      return;
    }
    setDraft({
      ...draft,
      customRequestBody: JSON.stringify(check.parsed, null, 2),
    });
  };

  const handleApplyBuiltinPreset = (patch: Record<string, unknown>) => {
    const current = validateJsonObjectString(builtinConfigDraft);
    const baseObj = current.valid && current.parsed ? current.parsed : {};
    const merged = mergeEditorPatch(baseObj, patch);
    setBuiltinConfigDraft(JSON.stringify(merged, null, 2));
  };

  const handleFormatBuiltinConfig = () => {
    const raw = builtinConfigDraft.trim();
    if (!raw) return;
    const check = validateJsonObjectString(raw);
    if (!check.valid || !check.parsed) {
      onToast('error', check.error || 'JSON 格式有误，无法格式化。');
      return;
    }
    setBuiltinConfigDraft(JSON.stringify(check.parsed, null, 2));
  };

  const handleSaveBuiltinConfig = () => {
    if (!builtinConfigValidation.valid) {
      onToast('error', builtinConfigValidation.error || '内置请求参数 JSON 格式无效。');
      return;
    }
    const formatted = builtinConfigValidation.parsed
      ? JSON.stringify(builtinConfigValidation.parsed, null, 2)
      : '';
    setBuiltinConfigDraft(formatted);
    onChange({
      ...settings,
      builtinRequestConfig: formatted || undefined,
    });
    onToast(
      'success',
      formatted ? '已保存内置模型自定义请求参数。' : '已恢复内置模型默认请求参数。'
    );
  };

  const handleSelectBuiltinModel = (modelId: string) => {
    const cleaned = modelId.trim();
    if (!cleaned) {
      onToast('error', '请输入有效的模型名称（Model ID）。');
      return;
    }
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,119}$/.test(cleaned)) {
      onToast('error', '模型名称格式无效，请检查是否包含空格或非法字符。');
      return;
    }
    setBuiltinModelDraft(cleaned);
    setBuiltinTestResult({ type: 'idle', text: '' });
    onChange({
      ...settings,
      builtinModel: cleaned,
    });
    onToast('success', `内置引擎已切换为「${cleaned}」。`);
  };

  const handleTestBuiltin = async () => {
    const targetModel = builtinModelDraft.trim() || activeBuiltinModel;
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,119}$/.test(targetModel)) {
      setBuiltinTestResult({
        type: 'error',
        text: '模型名称格式无效，请输入标准 Model ID。',
      });
      return;
    }
    if (!builtinConfigValidation.valid) {
      setBuiltinTestResult({
        type: 'error',
        text: builtinConfigValidation.error || '内置请求参数 JSON 格式无效。',
      });
      return;
    }
    setTestingBuiltin(true);
    setBuiltinTestResult({ type: 'idle', text: '' });
    try {
      const res = await testBuiltinModel(targetModel, builtinConfigDraft.trim() || undefined);
      setBuiltinTestResult({
        type: 'ok',
        text: `${res.model} 连接成功（${res.latencyMs}ms）· 测试译文：「${res.sample}」`,
      });
      onToast('success', `内置模型 ${res.model} 测试通过（${res.latencyMs}ms）。`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '内置模型连接测试失败。';
      setBuiltinTestResult({ type: 'error', text: msg });
      onToast('error', msg);
    } finally {
      setTestingBuiltin(false);
    }
  };

  const handleResetBuiltinConfig = () => {
    setBuiltinConfigDraft('');
    onChange({
      ...settings,
      builtinRequestConfig: undefined,
    });
    onToast('info', '已恢复内置模型默认请求参数。');
  };

  const handleSaveProfile = () => {
    if (!customHeadersValidation.valid) {
      onToast('error', customHeadersValidation.error || '自定义请求头格式无效。');
      return;
    }
    if (!customBodyValidation.valid) {
      onToast('error', customBodyValidation.error || '自定义请求体 JSON 格式无效。');
      return;
    }
    if (!proxyUrlValidation.valid) {
      onToast('error', proxyUrlValidation.error || '代理地址格式无效。');
      return;
    }

    const formattedCustomBody = customBodyValidation.parsed
      ? JSON.stringify(customBodyValidation.parsed, null, 2)
      : undefined;

    const cleaned: LlmProviderProfile = {
      ...draft,
      name: draft.name.trim() || PROTOCOL_META[draft.protocol].defaultName,
      baseUrl: draft.baseUrl.trim(),
      apiKey: draft.apiKey.trim(),
      model: draft.model.trim(),
      customHeaders: customHeadersValidation.headers,
      customRequestBody: formattedCustomBody,
      proxyUrl: proxyUrlValidation.normalized,
    };

    if (!cleaned.baseUrl) {
      onToast('error', '请填写接口地址（Base URL）。');
      return;
    }
    if (!cleaned.apiKey) {
      onToast('error', '请填写该提供商的 API 密钥。');
      return;
    }
    if (!cleaned.model) {
      onToast('error', '请填写模型名称（Model ID）。');
      return;
    }

    const exists = settings.profiles.some((p) => p.id === cleaned.id);
    const nextProfiles = exists
      ? settings.profiles.map((p) => (p.id === cleaned.id ? cleaned : p))
      : [...settings.profiles, cleaned];

    setDraft(cleaned);
    setHeaderRows(recordToHeaderRows(cleaned.customHeaders));
    onChange({
      ...settings,
      mode: 'custom',
      activeProfileId: cleaned.id,
      profiles: nextProfiles,
    });
    onToast('success', `已保存并启用「${cleaned.name}」（${cleaned.model}）。`);
  };

  const handleDeleteProfile = (id: string) => {
    const nextProfiles = settings.profiles.filter((p) => p.id !== id);
    const nextActiveId =
      settings.activeProfileId === id
        ? nextProfiles[0]?.id || null
        : settings.activeProfileId;

    onChange({
      ...settings,
      mode: nextProfiles.length === 0 ? 'builtin' : settings.mode,
      activeProfileId: nextActiveId,
      profiles: nextProfiles,
    });

    if (draft.id === id) {
      const fallback = nextProfiles[0] || createDraft('openai-chat');
      const fallbackHeaders = recordToHeaderRows(fallback.customHeaders);
      setDraft(fallback);
      setHeaderRows(fallbackHeaders);
      setShowCustomHeaders(fallbackHeaders.length > 0);
      setShowCustomBody(Boolean(fallback.customRequestBody?.trim()));
      setShowCustomPreview(false);
      setCustomFetchedModels([]);
      setCustomFetchError('');
      setShowCustomModelList(false);
      setCustomModelSearch('');
      setTestResult({ type: 'idle', text: '' });
    }
    onToast('info', '已删除该自定义模型配置。');
  };

  const handleNewProfile = () => {
    const fresh = createDraft('openai-chat');
    setDraft(fresh);
    setHeaderRows([]);
    setShowCustomHeaders(false);
    setShowCustomBody(false);
    setShowCustomPreview(false);
    setCustomFetchedModels([]);
    setCustomFetchError('');
    setShowCustomModelList(false);
    setCustomModelSearch('');
    setTestResult({ type: 'idle', text: '' });
  };

  const handleTest = async () => {
    if (!draft.baseUrl.trim() || !draft.apiKey.trim() || !draft.model.trim()) {
      setTestResult({ type: 'error', text: '请先完整填写接口地址、密钥和模型名称。' });
      return;
    }
    if (!customHeadersValidation.valid) {
      setTestResult({
        type: 'error',
        text: customHeadersValidation.error || '自定义请求头格式无效。',
      });
      return;
    }
    if (!customBodyValidation.valid) {
      setTestResult({
        type: 'error',
        text: customBodyValidation.error || '自定义请求体 JSON 格式无效。',
      });
      return;
    }
    if (!proxyUrlValidation.valid) {
      setTestResult({
        type: 'error',
        text: proxyUrlValidation.error || '代理地址格式无效。',
      });
      return;
    }
    setTesting(true);
    setTestResult({ type: 'idle', text: '' });
    try {
      const res = await testLlmProvider({
        ...draft,
        baseUrl: draft.baseUrl.trim(),
        apiKey: draft.apiKey.trim(),
        model: draft.model.trim(),
        customHeaders: customHeadersValidation.headers,
        customRequestBody: draft.customRequestBody?.trim() || undefined,
        proxyUrl: proxyUrlValidation.normalized,
      });
      setTestResult({
        type: 'ok',
        text: `连接成功（${res.latencyMs}ms）· 测试译文：「${res.sample}」`,
      });
      onToast('success', `模型连接测试通过（${res.latencyMs}ms）。`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '连接测试失败。';
      setTestResult({ type: 'error', text: msg });
      onToast('error', msg);
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Mode selector card */}
      <section
        className="rounded-xl border p-6 space-y-4"
        style={{
          backgroundColor: 'var(--bg-elevated)',
          borderColor: 'var(--border-hairline)',
        }}
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <Cpu className="w-5 h-5 shrink-0" style={{ color: 'var(--accent-primary)' }} />
            <div>
              <h2 className="font-display text-lg font-semibold">
                翻译引擎来源
              </h2>
              <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                默认使用开箱即用的内置翻译引擎；亦可配置任意兼容 OpenAI、Anthropic 或 Gemini 协议的自有接口。
              </p>
            </div>
          </div>

          <div
            className="inline-flex items-center p-1 rounded-lg border self-start shrink-0"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-hairline)',
            }}
          >
            <button
              type="button"
              onClick={() => handleModeSwitch('builtin')}
              className="px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer whitespace-nowrap"
              style={{
                backgroundColor:
                  settings.mode === 'builtin' ? 'var(--bg-elevated)' : 'transparent',
                color:
                  settings.mode === 'builtin'
                    ? 'var(--text-primary)'
                    : 'var(--text-secondary)',
              }}
            >
              内置默认服务
            </button>
            <button
              type="button"
              onClick={() => handleModeSwitch('custom')}
              className="px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer whitespace-nowrap"
              style={{
                backgroundColor:
                  settings.mode === 'custom' ? 'var(--bg-elevated)' : 'transparent',
                color:
                  settings.mode === 'custom'
                    ? 'var(--text-primary)'
                    : 'var(--text-secondary)',
              }}
            >
              自定义提供商
            </button>
          </div>
        </div>

        {settings.mode === 'builtin' && (
          <div className="space-y-4">
            {/* Built-in model preset selector + remote fetch + custom Model ID input */}
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <label
                    className="block text-xs font-medium"
                    style={{ color: 'var(--text-secondary)' }}
                  >
                    内置模型选择
                  </label>
                  <span
                    className="text-[11px] font-mono-num truncate"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    · 当前：{activeBuiltinModel}
                  </span>
                </div>
                <button
                  type="button"
                  disabled={fetchingBuiltinModels}
                  onClick={() => void handleFetchBuiltinModels()}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-medium cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    borderColor: 'var(--border-strong)',
                    color: 'var(--text-primary)',
                  }}
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 ${fetchingBuiltinModels ? 'animate-spin' : ''}`}
                  />
                  {fetchingBuiltinModels
                    ? '拉取中…'
                    : builtinFetchedModels.length > 0
                    ? `刷新模型列表 (${builtinFetchedModels.length})`
                    : '拉取可用模型'}
                </button>
              </div>

              {builtinFetchError && (
                <div
                  className="text-xs px-3 py-2 rounded-lg border"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--accent-danger)',
                    color: 'var(--accent-danger)',
                  }}
                >
                  {builtinFetchError}
                </div>
              )}

              {/* Searchable list of remotely fetched built-in models */}
              {builtinFetchedModels.length > 0 && showBuiltinModelList && (
                <div
                  className="rounded-lg border overflow-hidden"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    borderColor: 'var(--border-strong)',
                  }}
                >
                  <div
                    className="px-3 py-2 border-b flex items-center gap-2"
                    style={{ borderColor: 'var(--border-hairline)' }}
                  >
                    <Search className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
                    <input
                      type="text"
                      value={builtinModelSearch}
                      onChange={(e) => setBuiltinModelSearch(e.target.value)}
                      placeholder={`搜索已拉取的 ${builtinFetchedModels.length} 个模型（点击即切换）…`}
                      className="flex-1 min-w-0 text-xs bg-transparent focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowBuiltinModelList(false)}
                      aria-label="收起模型列表"
                      className="p-0.5 cursor-pointer"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <div className="max-h-52 overflow-y-auto divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                    {filteredBuiltinModels.length > 0 ? (
                      filteredBuiltinModels.map((m) => {
                        const isSelected = activeBuiltinModel === m.id;
                        return (
                          <button
                            key={m.id}
                            type="button"
                            onClick={() => handleSelectBuiltinModel(m.id)}
                            className="w-full px-3 py-2 flex items-center justify-between gap-3 text-left transition-colors cursor-pointer"
                            style={{
                              backgroundColor: isSelected ? 'var(--accent-soft)' : 'transparent',
                              borderColor: 'var(--border-hairline)',
                            }}
                          >
                            <div className="min-w-0">
                              <div
                                className="text-xs font-mono-num font-medium truncate"
                                style={{
                                  color: isSelected
                                    ? 'var(--accent-primary)'
                                    : 'var(--text-primary)',
                                }}
                              >
                                {m.id}
                              </div>
                              {m.label && (
                                <div
                                  className="text-[11px] truncate mt-0.5"
                                  style={{ color: 'var(--text-muted)' }}
                                >
                                  {m.label}
                                </div>
                              )}
                            </div>
                            {isSelected && (
                              <span
                                className="text-[11px] font-medium shrink-0"
                                style={{ color: 'var(--accent-ink)' }}
                              >
                                使用中
                              </span>
                            )}
                          </button>
                        );
                      })
                    ) : (
                      <div className="px-3 py-3 text-xs space-y-2" style={{ color: 'var(--text-muted)' }}>
                        <div>未在拉取列表中找到匹配的模型。</div>
                        {builtinModelSearch.trim() && (
                          <button
                            type="button"
                            onClick={() => handleSelectBuiltinModel(builtinModelSearch.trim())}
                            className="text-xs font-medium cursor-pointer underline"
                            style={{ color: 'var(--accent-primary)' }}
                          >
                            直接使用手动输入：「{builtinModelSearch.trim()}」
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {builtinFetchedModels.length > 0 && !showBuiltinModelList && (
                <button
                  type="button"
                  onClick={() => setShowBuiltinModelList(true)}
                  className="text-[11px] font-medium cursor-pointer"
                  style={{ color: 'var(--accent-primary)' }}
                >
                  展开已拉取的 {builtinFetchedModels.length} 个模型列表
                </button>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                {BUILTIN_MODEL_PRESETS.map((preset) => {
                  const isSelected = activeBuiltinModel === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => handleSelectBuiltinModel(preset.id)}
                      className="px-3 py-2.5 rounded-lg border text-left transition-colors cursor-pointer"
                      style={{
                        backgroundColor: isSelected ? 'var(--accent-soft)' : 'var(--bg-canvas)',
                        borderColor: isSelected
                          ? 'var(--accent-primary)'
                          : 'var(--border-hairline)',
                        color: isSelected ? 'var(--accent-primary)' : 'var(--text-primary)',
                      }}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold truncate">{preset.label}</span>
                        {isSelected && (
                          <span
                            className="text-[11px] font-medium shrink-0"
                            style={{ color: 'var(--accent-ink)' }}
                          >
                            使用中
                          </span>
                        )}
                      </div>
                      <div
                        className="text-[11px] mt-0.5 truncate font-mono-num"
                        style={{
                          color: isSelected ? 'var(--accent-primary)' : 'var(--text-muted)',
                        }}
                      >
                        {preset.id}
                      </div>
                      <div
                        className="text-[11px] mt-0.5 truncate"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {preset.desc}
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* Manual Model ID input + Apply + Test */}
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 pt-0.5">
                <input
                  type="text"
                  value={builtinModelDraft}
                  onChange={(e) => setBuiltinModelDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleSelectBuiltinModel(builtinModelDraft);
                    }
                  }}
                  placeholder={`或直接输入任意 Model ID（默认：${DEFAULT_BUILTIN_MODEL}）`}
                  className="flex-1 min-w-0 px-3 py-2 rounded-lg border text-xs font-mono-num bg-transparent focus:outline-none"
                  style={{ borderColor: 'var(--border-strong)' }}
                />
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={!builtinModelDirty}
                    onClick={() => handleSelectBuiltinModel(builtinModelDraft)}
                    className="px-3.5 py-2 rounded-lg text-xs font-medium cursor-pointer disabled:opacity-40 whitespace-nowrap"
                    style={{
                      backgroundColor: 'var(--accent-primary)',
                      color: 'var(--accent-on-primary)',
                    }}
                  >
                    应用模型
                  </button>
                  <button
                    type="button"
                    disabled={testingBuiltin}
                    onClick={() => void handleTestBuiltin()}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border text-xs font-medium cursor-pointer disabled:opacity-50 whitespace-nowrap"
                    style={{
                      borderColor: 'var(--border-strong)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    {testingBuiltin ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Zap className="w-3.5 h-3.5" />
                    )}
                    测试模型
                  </button>
                </div>
              </div>

              {builtinTestResult.text && (
                <div
                  className="flex items-center gap-2 text-xs px-3.5 py-2.5 rounded-lg border"
                  style={{
                    backgroundColor:
                      builtinTestResult.type === 'ok'
                        ? 'var(--accent-ink-soft)'
                        : 'var(--bg-surface)',
                    borderColor:
                      builtinTestResult.type === 'error'
                        ? 'var(--accent-danger)'
                        : builtinTestResult.type === 'ok'
                        ? 'var(--accent-ink)'
                        : 'var(--border-hairline)',
                    color:
                      builtinTestResult.type === 'error'
                        ? 'var(--accent-danger)'
                        : builtinTestResult.type === 'ok'
                        ? 'var(--accent-ink)'
                        : 'var(--text-secondary)',
                  }}
                >
                  {builtinTestResult.type === 'ok' && (
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                  )}
                  <span>{builtinTestResult.text}</span>
                </div>
              )}
            </div>

            {/* Built-in engine collapsible JSON config editor */}
            <div
              className="rounded-lg border overflow-hidden"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-hairline)',
              }}
            >
              <button
                type="button"
                onClick={() => setShowBuiltinConfig((v) => !v)}
                className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left cursor-pointer"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <Braces
                    className="w-3.5 h-3.5 shrink-0"
                    style={{ color: 'var(--accent-primary)' }}
                  />
                  <span className="text-xs font-medium">
                    高级：自定义内置模型请求参数（JSON）
                  </span>
                  {settings.builtinRequestConfig?.trim() && (
                    <span
                      className="text-[11px] font-medium shrink-0"
                      style={{ color: 'var(--accent-ink)' }}
                    >
                      · 已启用
                    </span>
                  )}
                </div>
                {showBuiltinConfig ? (
                  <ChevronUp className="w-4 h-4 shrink-0" style={{ color: 'var(--text-muted)' }} />
                ) : (
                  <ChevronDown
                    className="w-4 h-4 shrink-0"
                    style={{ color: 'var(--text-muted)' }}
                  />
                )}
              </button>

              {showBuiltinConfig && (
                <div
                  className="px-3.5 pb-3.5 pt-2.5 border-t space-y-3"
                  style={{ borderColor: 'var(--border-hairline)' }}
                >
                  <p className="text-[11px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                    输入的 JSON 对象将深度合并至内置模型的 <code className="font-mono-num">config</code> 字段；将任意字段设为 <code className="font-mono-num">null</code> 可移除该默认参数。
                  </p>

                  {/* Quick presets */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {BUILTIN_PRESETS.map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() => handleApplyBuiltinPreset(preset.patch)}
                        className="px-2.5 py-1 rounded-md border text-[11px] font-medium cursor-pointer transition-colors whitespace-nowrap"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: 'var(--border-hairline)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        + {preset.label}
                      </button>
                    ))}
                  </div>

                  <textarea
                    rows={5}
                    value={builtinConfigDraft}
                    onChange={(e) => setBuiltinConfigDraft(e.target.value)}
                    spellCheck={false}
                    placeholder={'{\n  "temperature": 0.2,\n  "thinkingConfig": null\n}'}
                    className="w-full px-3 py-2 rounded-lg border text-xs font-mono-num leading-relaxed bg-transparent focus:outline-none resize-y"
                    style={{
                      borderColor: builtinConfigValidation.valid
                        ? 'var(--border-strong)'
                        : 'var(--accent-danger)',
                    }}
                  />

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-[11px]">
                      {!builtinConfigValidation.valid ? (
                        <span style={{ color: 'var(--accent-danger)' }}>
                          {builtinConfigValidation.error}
                        </span>
                      ) : builtinConfigDraft.trim() ? (
                        <span style={{ color: 'var(--accent-ink)' }}>
                          JSON 校验通过{builtinDirty ? '（有未保存更改）' : ''}
                        </span>
                      ) : (
                        <span style={{ color: 'var(--text-muted)' }}>留空则使用默认参数</span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={handleFormatBuiltinConfig}
                        disabled={!builtinConfigDraft.trim()}
                        className="px-2.5 py-1 rounded-md border text-[11px] font-medium cursor-pointer disabled:opacity-40 whitespace-nowrap"
                        style={{
                          borderColor: 'var(--border-hairline)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        格式化
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowBuiltinPreview((v) => !v)}
                        className="px-2.5 py-1 rounded-md border text-[11px] font-medium cursor-pointer whitespace-nowrap"
                        style={{
                          borderColor: showBuiltinPreview
                            ? 'var(--accent-primary)'
                            : 'var(--border-hairline)',
                          color: showBuiltinPreview
                            ? 'var(--accent-primary)'
                            : 'var(--text-secondary)',
                        }}
                      >
                        {showBuiltinPreview ? '隐藏预览' : '预览最终参数'}
                      </button>
                      {(builtinConfigDraft.trim() || settings.builtinRequestConfig?.trim()) && (
                        <button
                          type="button"
                          onClick={handleResetBuiltinConfig}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border text-[11px] font-medium cursor-pointer whitespace-nowrap"
                          style={{
                            borderColor: 'var(--border-hairline)',
                            color: 'var(--text-secondary)',
                          }}
                        >
                          <RotateCcw className="w-3 h-3" />
                          恢复默认
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={handleSaveBuiltinConfig}
                        disabled={!builtinConfigValidation.valid || !builtinDirty}
                        className="px-3 py-1 rounded-md text-[11px] font-medium cursor-pointer disabled:opacity-40 whitespace-nowrap"
                        style={{
                          backgroundColor: 'var(--accent-primary)',
                          color: 'var(--accent-on-primary)',
                        }}
                      >
                        保存参数
                      </button>
                    </div>
                  </div>

                  {showBuiltinPreview && (
                    <div
                      className="rounded-lg border p-3 space-y-1.5"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--border-hairline)',
                      }}
                    >
                      <div className="text-[11px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                        合并后的内置模型（{builtinModelDraft.trim() || activeBuiltinModel}）config 预览
                      </div>
                      <pre
                        className="text-[11px] font-mono-num leading-relaxed overflow-x-auto max-h-48"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        {builtinPreviewJson}
                      </pre>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </section>

      {/* Custom Provider Profiles + Editor */}
      <section
        className="rounded-xl border p-6 space-y-5"
        style={{
          backgroundColor: 'var(--bg-elevated)',
          borderColor: 'var(--border-hairline)',
        }}
      >
        <div className="flex items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-lg font-semibold">
              自定义 LLM 提供商配置
            </h2>
            <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
              支持保存多套配置并随时切换。密钥仅存于当前浏览器本地，不会包含在 WebDAV 或 JSON 备份中。
            </p>
          </div>
          <button
            type="button"
            onClick={handleNewProfile}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer whitespace-nowrap shrink-0"
            style={{
              borderColor: 'var(--border-strong)',
              color: 'var(--accent-primary)',
            }}
          >
            <Plus className="w-3.5 h-3.5" />
            新增配置
          </button>
        </div>

        {/* Saved profiles strip */}
        {settings.profiles.length > 0 && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {settings.profiles.map((profile) => {
              const isActive =
                settings.mode === 'custom' && settings.activeProfileId === profile.id;
              const isEditing = draft.id === profile.id;
              return (
                <div
                  key={profile.id}
                  onClick={() => handleSelectProfile(profile)}
                  className="group p-3.5 rounded-lg border flex items-start justify-between gap-3 cursor-pointer transition-colors"
                  style={{
                    backgroundColor: isEditing
                      ? 'var(--bg-surface)'
                      : 'var(--bg-canvas)',
                    borderColor: isActive
                      ? 'var(--accent-primary)'
                      : 'var(--border-hairline)',
                  }}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold truncate">
                        {profile.name}
                      </span>
                      {isActive && (
                        <span
                          className="text-[11px] font-medium shrink-0"
                          style={{ color: 'var(--accent-ink)' }}
                        >
                          · 使用中
                        </span>
                      )}
                    </div>
                    <div
                      className="mt-1 text-xs truncate"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      {PROTOCOL_META[profile.protocol].shortLabel} ·{' '}
                      <span className="font-mono-num">{profile.model}</span>
                      {profile.customHeaders && Object.keys(profile.customHeaders).length > 0 && (
                        <span style={{ color: 'var(--accent-primary)' }}>
                          {' '}
                          · {Object.keys(profile.customHeaders).length} 项请求头
                        </span>
                      )}
                      {profile.customRequestBody?.trim() && (
                        <span style={{ color: 'var(--accent-primary)' }}> · 自定义请求体</span>
                      )}
                      {getProxyBadgeLabel(profile.proxyUrl) && (
                        <span style={{ color: 'var(--accent-ink)' }}>
                          {' '}
                          · {getProxyBadgeLabel(profile.proxyUrl)}
                        </span>
                      )}
                    </div>
                  </div>
                  <button
                    type="button"
                    aria-label={`删除 ${profile.name}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      handleDeleteProfile(profile.id);
                    }}
                    className="p-1 opacity-0 group-hover:opacity-100 hover:text-red-600 transition-opacity cursor-pointer"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {/* Protocol selector (4 exact formats) */}
        <div className="space-y-2">
          <label
            className="block text-xs font-medium"
            style={{ color: 'var(--text-secondary)' }}
          >
            请求协议格式
          </label>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
            {ALL_PROTOCOLS.map((proto) => {
              const active = draft.protocol === proto;
              const meta = PROTOCOL_META[proto];
              return (
                <button
                  key={proto}
                  type="button"
                  onClick={() => handleProtocolChange(proto)}
                  className="px-3 py-2.5 rounded-lg border text-left transition-colors cursor-pointer"
                  style={{
                    backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-canvas)',
                    borderColor: active
                      ? 'var(--accent-primary)'
                      : 'var(--border-hairline)',
                    color: active ? 'var(--accent-primary)' : 'var(--text-primary)',
                  }}
                >
                  <div className="text-xs font-semibold">{meta.shortLabel}</div>
                  <div
                    className="text-[11px] mt-0.5 truncate font-mono-num"
                    style={{
                      color: active ? 'var(--accent-primary)' : 'var(--text-muted)',
                    }}
                  >
                    {meta.defaultModel}
                  </div>
                </button>
              );
            })}
          </div>
          <div
            className="text-[11px] font-mono-num"
            style={{ color: 'var(--text-muted)' }}
          >
            请求路径规范：{PROTOCOL_META[draft.protocol].endpointHint}
          </div>
        </div>

        {/* Form fields (ordered: Name -> Base URL -> API Key -> Model ID with fetch) */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="sm:col-span-2">
            <label
              className="block text-xs font-medium mb-1.5"
              style={{ color: 'var(--text-secondary)' }}
            >
              配置名称
            </label>
            <input
              type="text"
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              placeholder="例如：OpenAI 主力 / Claude 精翻"
              className="w-full px-3 py-2 rounded-lg border text-sm bg-transparent focus:outline-none"
              style={{ borderColor: 'var(--border-strong)' }}
            />
          </div>

          <div className="sm:col-span-2">
            <label
              className="block text-xs font-medium mb-1.5"
              style={{ color: 'var(--text-secondary)' }}
            >
              接口地址（Base URL，支持官方地址或第三方兼容网关）
            </label>
            <input
              type="url"
              value={draft.baseUrl}
              onChange={(e) => setDraft({ ...draft, baseUrl: e.target.value })}
              placeholder={PROTOCOL_META[draft.protocol].defaultBaseUrl}
              className="w-full px-3 py-2 rounded-lg border text-sm font-mono-num bg-transparent focus:outline-none"
              style={{ borderColor: 'var(--border-strong)' }}
            />
          </div>

          <div className="sm:col-span-2">
            <label
              className="block text-xs font-medium mb-1.5"
              style={{ color: 'var(--text-secondary)' }}
            >
              提供商密钥（API Key）
            </label>
            <div className="relative">
              <input
                type={showKey ? 'text' : 'password'}
                value={draft.apiKey}
                onChange={(e) => setDraft({ ...draft, apiKey: e.target.value })}
                placeholder="输入对应服务商的 API Key（仅保存在本地浏览器）"
                className="w-full pl-3 pr-9 py-2 rounded-lg border text-sm font-mono-num bg-transparent focus:outline-none"
                style={{ borderColor: 'var(--border-strong)' }}
              />
              <button
                type="button"
                onClick={() => setShowKey((s) => !s)}
                aria-label={showKey ? '隐藏密钥' : '显示密钥'}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 cursor-pointer"
                style={{ color: 'var(--text-muted)' }}
              >
                {showKey ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <div className="sm:col-span-2 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label
                className="block text-xs font-medium"
                style={{ color: 'var(--text-secondary)' }}
              >
                模型名称（Model ID，可拉取列表选择或手动输入）
              </label>
              {customFetchedModels.length > 0 && !showCustomModelList && (
                <button
                  type="button"
                  onClick={() => setShowCustomModelList(true)}
                  className="text-[11px] font-medium cursor-pointer"
                  style={{ color: 'var(--accent-primary)' }}
                >
                  展开已拉取的 {customFetchedModels.length} 个模型
                </button>
              )}
            </div>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
              <input
                type="text"
                value={draft.model}
                onChange={(e) => setDraft({ ...draft, model: e.target.value })}
                placeholder={PROTOCOL_META[draft.protocol].defaultModel}
                className="flex-1 min-w-0 px-3 py-2 rounded-lg border text-sm font-mono-num bg-transparent focus:outline-none"
                style={{ borderColor: 'var(--border-strong)' }}
              />
              <button
                type="button"
                disabled={fetchingCustomModels}
                onClick={() => void handleFetchCustomModels()}
                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-lg border text-xs font-medium cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-strong)',
                  color: 'var(--text-primary)',
                }}
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${fetchingCustomModels ? 'animate-spin' : ''}`}
                />
                {fetchingCustomModels
                  ? '拉取中…'
                  : customFetchedModels.length > 0
                  ? `重新拉取 (${customFetchedModels.length})`
                  : '拉取模型'}
              </button>
            </div>

            {customFetchError && (
              <div
                className="text-xs px-3 py-2 rounded-lg border"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--accent-danger)',
                  color: 'var(--accent-danger)',
                }}
              >
                {customFetchError}
              </div>
            )}

            {customFetchedModels.length > 0 && showCustomModelList && (
              <div
                className="rounded-lg border overflow-hidden"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-strong)',
                }}
              >
                <div
                  className="px-3 py-2 border-b flex items-center gap-2"
                  style={{ borderColor: 'var(--border-hairline)' }}
                >
                  <Search className="w-3.5 h-3.5 shrink-0" style={{ color: 'var(--text-muted)' }} />
                  <input
                    type="text"
                    value={customModelSearch}
                    onChange={(e) => setCustomModelSearch(e.target.value)}
                    placeholder={`搜索已拉取的 ${customFetchedModels.length} 个模型（列表中没有可直接在上方手动填写）…`}
                    className="flex-1 min-w-0 text-xs bg-transparent focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowCustomModelList(false)}
                    aria-label="收起模型列表"
                    className="p-0.5 cursor-pointer"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div
                  className="max-h-52 overflow-y-auto divide-y"
                  style={{ borderColor: 'var(--border-hairline)' }}
                >
                  {filteredCustomModels.length > 0 ? (
                    filteredCustomModels.map((m) => {
                      const isSelected = draft.model.trim() === m.id;
                      return (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => {
                            setDraft({ ...draft, model: m.id });
                            setTestResult({ type: 'idle', text: '' });
                          }}
                          className="w-full px-3 py-2 flex items-center justify-between gap-3 text-left transition-colors cursor-pointer"
                          style={{
                            backgroundColor: isSelected ? 'var(--accent-soft)' : 'transparent',
                            borderColor: 'var(--border-hairline)',
                          }}
                        >
                          <div className="min-w-0">
                            <div
                              className="text-xs font-mono-num font-medium truncate"
                              style={{
                                color: isSelected
                                  ? 'var(--accent-primary)'
                                  : 'var(--text-primary)',
                              }}
                            >
                              {m.id}
                            </div>
                            {(m.label || m.ownedBy) && (
                              <div
                                className="text-[11px] truncate mt-0.5"
                                style={{ color: 'var(--text-muted)' }}
                              >
                                {[m.label, m.ownedBy].filter(Boolean).join(' · ')}
                              </div>
                            )}
                          </div>
                          {isSelected && (
                            <span
                              className="text-[11px] font-medium shrink-0"
                              style={{ color: 'var(--accent-ink)' }}
                            >
                              已选
                            </span>
                          )}
                        </button>
                      );
                    })
                  ) : (
                    <div className="px-3 py-3 text-xs space-y-2" style={{ color: 'var(--text-muted)' }}>
                      <div>未在拉取列表中找到匹配的模型。</div>
                      {customModelSearch.trim() && (
                        <button
                          type="button"
                          onClick={() => {
                            setDraft({ ...draft, model: customModelSearch.trim() });
                            setShowCustomModelList(false);
                          }}
                          className="text-xs font-medium cursor-pointer underline"
                          style={{ color: 'var(--accent-primary)' }}
                        >
                          直接填入手动输入：「{customModelSearch.trim()}」
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Per-provider network proxy (HTTP / HTTPS / SOCKS4 / SOCKS5) */}
          <div className="sm:col-span-2 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label
                className="inline-flex items-center gap-1.5 text-xs font-medium"
                style={{ color: 'var(--text-secondary)' }}
              >
                <Network className="w-3.5 h-3.5" style={{ color: 'var(--accent-primary)' }} />
                独立网络代理（可选，支持 HTTP / HTTPS / SOCKS4 / SOCKS5）
              </label>
              {draft.proxyUrl?.trim() && (
                <button
                  type="button"
                  onClick={() => setDraft({ ...draft, proxyUrl: '' })}
                  className="text-[11px] hover:underline cursor-pointer"
                  style={{ color: 'var(--text-muted)' }}
                >
                  清除代理
                </button>
              )}
            </div>
            <div className="relative">
              <input
                type={showProxyUrl ? 'text' : 'password'}
                value={draft.proxyUrl || ''}
                onChange={(e) => {
                  setDraft({ ...draft, proxyUrl: e.target.value });
                  setTestResult({ type: 'idle', text: '' });
                }}
                placeholder="留空则直连，例如：http://127.0.0.1:7890 或 socks5h://127.0.0.1:1080"
                className="w-full pl-3 pr-9 py-2 rounded-lg border text-sm font-mono-num bg-transparent focus:outline-none"
                style={{
                  borderColor: proxyUrlValidation.valid
                    ? 'var(--border-strong)'
                    : 'var(--accent-danger)',
                }}
              />
              {draft.proxyUrl?.includes('@') && (
                <button
                  type="button"
                  onClick={() => setShowProxyUrl((v) => !v)}
                  aria-label={showProxyUrl ? '隐藏代理凭据' : '显示代理凭据'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 cursor-pointer"
                  style={{ color: 'var(--text-muted)' }}
                >
                  {showProxyUrl ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              )}
            </div>
            {!proxyUrlValidation.valid ? (
              <p className="text-[11px]" style={{ color: 'var(--accent-danger)' }}>
                {proxyUrlValidation.error}
              </p>
            ) : (
              <p className="text-[11px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                仅对当前提供商生效（含拉取模型、连通测试与划词/全文翻译）。支持{' '}
                <code className="font-mono-num">http://</code>、
                <code className="font-mono-num">https://</code>、
                <code className="font-mono-num">socks4://</code>、
                <code className="font-mono-num">socks5://</code>、
                <code className="font-mono-num">socks5h://</code>
                （支持带认证 <code className="font-mono-num">user:pass@host:port</code>
                ）。自部署环境如需连接本机或局域网代理，请在服务端 <code className="font-mono-num">.env</code> 中启用{' '}
                <code className="font-mono-num">ALLOW_LOCAL_PROXY=true</code>。
              </p>
            )}
          </div>

          {/* Advanced Custom HTTP Headers Editor */}
          <div className="sm:col-span-2">
            <div
              className="rounded-lg border overflow-hidden"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: customHeadersValidation.valid
                  ? 'var(--border-hairline)'
                  : 'var(--accent-danger)',
              }}
            >
              <button
                type="button"
                onClick={() => setShowCustomHeaders((v) => !v)}
                className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left cursor-pointer"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <SlidersHorizontal
                    className="w-3.5 h-3.5 shrink-0"
                    style={{ color: 'var(--accent-primary)' }}
                  />
                  <span className="text-xs font-medium">
                    高级：自定义请求头（Headers）
                  </span>
                  {customHeadersValidation.count > 0 && (
                    <span
                      className="text-[11px] font-medium shrink-0"
                      style={{
                        color: customHeadersValidation.valid
                          ? 'var(--accent-ink)'
                          : 'var(--accent-danger)',
                      }}
                    >
                      ·{' '}
                      {customHeadersValidation.valid
                        ? `已配置 ${customHeadersValidation.count} 项`
                        : '格式有误'}
                    </span>
                  )}
                </div>
                {showCustomHeaders ? (
                  <ChevronUp className="w-4 h-4 shrink-0" style={{ color: 'var(--text-muted)' }} />
                ) : (
                  <ChevronDown
                    className="w-4 h-4 shrink-0"
                    style={{ color: 'var(--text-muted)' }}
                  />
                )}
              </button>

              {showCustomHeaders && (
                <div
                  className="px-3.5 pb-3.5 pt-2.5 border-t space-y-3"
                  style={{ borderColor: 'var(--border-hairline)' }}
                >
                  <p className="text-[11px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                    附加或覆盖发往提供商的 HTTP 请求头，在拉取模型、测试连通性与翻译请求中均会生效；同名请求头将不区分大小写覆盖默认值。
                  </p>

                  {/* Quick header presets */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {HEADER_PRESETS.map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() => handleApplyHeaderPreset(preset.entries)}
                        className="px-2.5 py-1 rounded-md border text-[11px] font-medium cursor-pointer transition-colors whitespace-nowrap"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: 'var(--border-hairline)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        + {preset.label}
                      </button>
                    ))}
                  </div>

                  {/* Header rows */}
                  {headerRows.length > 0 && (
                    <div className="space-y-2">
                      {headerRows.map((row) => (
                        <div
                          key={row.id}
                          className="grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_auto] gap-2 items-center"
                        >
                          <input
                            type="text"
                            value={row.key}
                            onChange={(e) =>
                              handleUpdateHeaderRow(row.id, 'key', e.target.value)
                            }
                            placeholder="Header 名称，如 HTTP-Referer"
                            spellCheck={false}
                            className="w-full px-2.5 py-1.5 rounded-lg border text-xs font-mono-num bg-transparent focus:outline-none"
                            style={{ borderColor: 'var(--border-strong)' }}
                          />
                          <input
                            type="text"
                            value={row.value}
                            onChange={(e) =>
                              handleUpdateHeaderRow(row.id, 'value', e.target.value)
                            }
                            placeholder="Header 值"
                            spellCheck={false}
                            className="w-full px-2.5 py-1.5 rounded-lg border text-xs font-mono-num bg-transparent focus:outline-none"
                            style={{ borderColor: 'var(--border-strong)' }}
                          />
                          <button
                            type="button"
                            onClick={() => handleRemoveHeaderRow(row.id)}
                            aria-label="删除此请求头"
                            className="p-1.5 rounded-md border hover:text-red-600 cursor-pointer justify-self-end sm:justify-self-auto"
                            style={{
                              borderColor: 'var(--border-hairline)',
                              color: 'var(--text-muted)',
                            }}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-[11px]">
                      {!customHeadersValidation.valid ? (
                        <span style={{ color: 'var(--accent-danger)' }}>
                          {customHeadersValidation.error}
                        </span>
                      ) : customHeadersValidation.count > 0 ? (
                        <span style={{ color: 'var(--accent-ink)' }}>
                          已配置 {customHeadersValidation.count} 项请求头，保存或测试时立即生效
                        </span>
                      ) : (
                        <span style={{ color: 'var(--text-muted)' }}>
                          暂未添加自定义请求头
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={handleAddHeaderRow}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border text-[11px] font-medium cursor-pointer whitespace-nowrap"
                        style={{
                          borderColor: 'var(--border-strong)',
                          color: 'var(--accent-primary)',
                        }}
                      >
                        <Plus className="w-3 h-3" />
                        添加请求头
                      </button>
                      {headerRows.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setHeaderRows([])}
                          className="px-2.5 py-1 rounded-md border text-[11px] font-medium cursor-pointer whitespace-nowrap"
                          style={{
                            borderColor: 'var(--border-hairline)',
                            color: 'var(--text-secondary)',
                          }}
                        >
                          清空
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Advanced Custom Request Body JSON Editor */}
          <div className="sm:col-span-2">
            <div
              className="rounded-lg border overflow-hidden"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: customBodyValidation.valid
                  ? 'var(--border-hairline)'
                  : 'var(--accent-danger)',
              }}
            >
              <button
                type="button"
                onClick={() => setShowCustomBody((v) => !v)}
                className="w-full px-3.5 py-2.5 flex items-center justify-between gap-2 text-left cursor-pointer"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <Braces
                    className="w-3.5 h-3.5 shrink-0"
                    style={{ color: 'var(--accent-primary)' }}
                  />
                  <span className="text-xs font-medium">
                    高级：自定义请求体（JSON）
                  </span>
                  {draft.customRequestBody?.trim() && (
                    <span
                      className="text-[11px] font-medium shrink-0"
                      style={{
                        color: customBodyValidation.valid
                          ? 'var(--accent-ink)'
                          : 'var(--accent-danger)',
                      }}
                    >
                      · {customBodyValidation.valid ? '已配置' : '格式有误'}
                    </span>
                  )}
                </div>
                {showCustomBody ? (
                  <ChevronUp className="w-4 h-4 shrink-0" style={{ color: 'var(--text-muted)' }} />
                ) : (
                  <ChevronDown
                    className="w-4 h-4 shrink-0"
                    style={{ color: 'var(--text-muted)' }}
                  />
                )}
              </button>

              {showCustomBody && (
                <div
                  className="px-3.5 pb-3.5 pt-2.5 border-t space-y-3"
                  style={{ borderColor: 'var(--border-hairline)' }}
                >
                  <p className="text-[11px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                    输入的 JSON 对象将深度合并至发往提供商的请求体中；将任意字段设为{' '}
                    <code className="font-mono-num">null</code> 可移除默认字段（例如{' '}
                    <code className="font-mono-num">{'{"response_format": null}'}</code>）。
                  </p>

                  {/* Protocol-aware quick presets */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {PROTOCOL_PRESETS[draft.protocol].map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() => handleApplyCustomPreset(preset.patch)}
                        className="px-2.5 py-1 rounded-md border text-[11px] font-medium cursor-pointer transition-colors whitespace-nowrap"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: 'var(--border-hairline)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        + {preset.label}
                      </button>
                    ))}
                  </div>

                  <textarea
                    rows={6}
                    value={draft.customRequestBody || ''}
                    onChange={(e) =>
                      setDraft({ ...draft, customRequestBody: e.target.value })
                    }
                    spellCheck={false}
                    placeholder={PROTOCOL_META[draft.protocol].bodyPlaceholder}
                    className="w-full px-3 py-2 rounded-lg border text-xs font-mono-num leading-relaxed bg-transparent focus:outline-none resize-y"
                    style={{
                      borderColor: customBodyValidation.valid
                        ? 'var(--border-strong)'
                        : 'var(--accent-danger)',
                    }}
                  />

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-[11px]">
                      {!customBodyValidation.valid ? (
                        <span style={{ color: 'var(--accent-danger)' }}>
                          {customBodyValidation.error}
                        </span>
                      ) : draft.customRequestBody?.trim() ? (
                        <span style={{ color: 'var(--accent-ink)' }}>
                          JSON 校验通过，将在保存或测试时生效
                        </span>
                      ) : (
                        <span style={{ color: 'var(--text-muted)' }}>
                          留空则发送协议默认请求体
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={handleFormatCustomBody}
                        disabled={!draft.customRequestBody?.trim()}
                        className="px-2.5 py-1 rounded-md border text-[11px] font-medium cursor-pointer disabled:opacity-40 whitespace-nowrap"
                        style={{
                          borderColor: 'var(--border-hairline)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        格式化 JSON
                      </button>
                      <button
                        type="button"
                        onClick={() => setDraft({ ...draft, customRequestBody: '' })}
                        disabled={!draft.customRequestBody?.trim()}
                        className="px-2.5 py-1 rounded-md border text-[11px] font-medium cursor-pointer disabled:opacity-40 whitespace-nowrap"
                        style={{
                          borderColor: 'var(--border-hairline)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        清空
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowCustomPreview((v) => !v)}
                        className="px-2.5 py-1 rounded-md border text-[11px] font-medium cursor-pointer whitespace-nowrap"
                        style={{
                          borderColor: showCustomPreview
                            ? 'var(--accent-primary)'
                            : 'var(--border-hairline)',
                          color: showCustomPreview
                            ? 'var(--accent-primary)'
                            : 'var(--text-secondary)',
                        }}
                      >
                        {showCustomPreview ? '隐藏预览' : '预览最终请求体'}
                      </button>
                    </div>
                  </div>

                  {showCustomPreview && (
                    <div
                      className="rounded-lg border p-3 space-y-1.5"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--border-hairline)',
                      }}
                    >
                      <div
                        className="text-[11px] font-medium"
                        style={{ color: 'var(--text-secondary)' }}
                      >
                        {PROTOCOL_META[draft.protocol].shortLabel} 合并后请求体预览
                      </div>
                      <pre
                        className="text-[11px] font-mono-num leading-relaxed overflow-x-auto max-h-56"
                        style={{ color: 'var(--text-primary)' }}
                      >
                        {customPreviewJson}
                      </pre>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Test result banner */}
        {testResult.text && (
          <div
            className="flex items-center gap-2 text-xs px-3.5 py-2.5 rounded-lg border"
            style={{
              backgroundColor:
                testResult.type === 'ok'
                  ? 'var(--accent-ink-soft)'
                  : 'var(--bg-surface)',
              borderColor:
                testResult.type === 'error'
                  ? 'var(--accent-danger)'
                  : testResult.type === 'ok'
                  ? 'var(--accent-ink)'
                  : 'var(--border-hairline)',
              color:
                testResult.type === 'error'
                  ? 'var(--accent-danger)'
                  : testResult.type === 'ok'
                  ? 'var(--accent-ink)'
                  : 'var(--text-secondary)',
            }}
          >
            {testResult.type === 'ok' && <CheckCircle2 className="w-4 h-4 shrink-0" />}
            <span>{testResult.text}</span>
          </div>
        )}

        {/* Actions */}
        <div className="flex flex-wrap items-center gap-2.5 pt-1">
          <button
            type="button"
            onClick={handleSaveProfile}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-medium cursor-pointer whitespace-nowrap"
            style={{
              backgroundColor: 'var(--accent-primary)',
              color: 'var(--accent-on-primary)',
            }}
          >
            {isExisting ? '保存并启用此配置' : '添加并启用此配置'}
          </button>
          <button
            type="button"
            disabled={testing}
            onClick={() => void handleTest()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border text-xs font-medium cursor-pointer disabled:opacity-50 whitespace-nowrap"
            style={{
              borderColor: 'var(--border-strong)',
              color: 'var(--text-primary)',
            }}
          >
            {testing ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Zap className="w-3.5 h-3.5" />
            )}
            测试连通性
          </button>
        </div>
      </section>
    </div>
  );
};
