import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  CloudUpload,
  Download,
  Eye,
  EyeOff,
  HardDrive,
  Loader2,
  Moon,
  MousePointerClick,
  Pointer,
  Server,
  Sparkles,
  Sun,
  Trash2,
  Upload,
} from 'lucide-react';
import type {
  LlmSettings,
  ReaderPreferences,
  SyncBundle,
  ThemeMode,
  WebDavConfig,
  WordLookupEngine,
  WordLookupMode,
} from '../types';
import {
  pullFromWebDav,
  pushToWebDav,
  testWebDavConnection,
} from '../lib/api';
import { LlmSettingsSection } from './LlmSettingsSection';

export type SettingsTab = 'preferences' | 'llm' | 'sync';

interface SyncSettingsViewProps {
  initialTab?: SettingsTab;
  readerPrefs: ReaderPreferences;
  onSaveReaderPrefs: (next: ReaderPreferences) => void;
  theme: ThemeMode;
  onChangeTheme: (next: ThemeMode) => void;
  llmSettings: LlmSettings;
  onSaveLlmSettings: (next: LlmSettings) => void;
  localStats: {
    docCount: number;
    vocabCount: number;
    translatedParagraphs: number;
  };
  webDavConfig: WebDavConfig;
  webDavAutoSyncing: boolean;
  onSaveWebDavConfig: (cfg: WebDavConfig) => void;
  onBuildSyncBundle: () => SyncBundle;
  onApplyImportedBundle: (bundle: SyncBundle, sourceLabel: string) => Promise<void>;
  onClearAllLocalData: () => Promise<void>;
  onToast: (type: 'info' | 'success' | 'error', text: string) => void;
}

const HOVER_DELAY_OPTIONS = [
  { ms: 250, label: '极速 · 0.25 秒' },
  { ms: 450, label: '舒适 · 0.45 秒' },
  { ms: 750, label: '防误触 · 0.75 秒' },
] as const;

const THEME_OPTIONS: Array<{
  id: ThemeMode;
  label: string;
  desc: string;
  icon: typeof Sun;
  swatches: [string, string, string];
}> = [
  {
    id: 'light',
    label: '宣纸浅色',
    desc: '经典暖白宣纸与深青蓝点缀，日间清晰通透',
    icon: Sun,
    swatches: ['#FBF9F5', '#FFFFFF', '#1E3A8A'],
  },
  {
    id: 'sepia',
    label: '暖笺护眼',
    desc: '低蓝光温润羊皮纸与古铜松墨配色，久读不刺眼',
    icon: BookOpen,
    swatches: ['#F3EAD6', '#F8F2E4', '#8C4A1C'],
  },
  {
    id: 'dark',
    label: '墨韵深色',
    desc: '暖炭墨底色与柔光文字，夜间阅读温和护目',
    icon: Moon,
    swatches: ['#161513', '#282521', '#60A5FA'],
  },
];

export const SyncSettingsView: React.FC<SyncSettingsViewProps> = ({
  initialTab = 'preferences',
  readerPrefs,
  onSaveReaderPrefs,
  theme,
  onChangeTheme,
  llmSettings,
  onSaveLlmSettings,
  localStats,
  webDavConfig,
  webDavAutoSyncing,
  onSaveWebDavConfig,
  onBuildSyncBundle,
  onApplyImportedBundle,
  onClearAllLocalData,
  onToast,
}) => {
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);
  const [form, setForm] = useState<WebDavConfig>(webDavConfig);
  const [showPassword, setShowPassword] = useState(false);
  const [testing, setTesting] = useState(false);
  const [pushing, setPushing] = useState(false);
  const [pulling, setPulling] = useState(false);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [confirmClearAck, setConfirmClearAck] = useState(false);
  const [clearingData, setClearingData] = useState(false);
  const [davStatus, setDavStatus] = useState<{
    type: 'idle' | 'ok' | 'error';
    text: string;
  }>({ type: 'idle', text: '' });

  useEffect(() => {
    setActiveTab(initialTab);
    setConfirmClearOpen(false);
    setConfirmClearAck(false);
  }, [initialTab]);

  const handleConfirmClearAll = async () => {
    if (!confirmClearAck || clearingData) return;
    setClearingData(true);
    try {
      await onClearAllLocalData();
      setConfirmClearOpen(false);
      setConfirmClearAck(false);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '清空本地数据时出现异常，请重试。';
      onToast('error', msg);
    } finally {
      setClearingData(false);
    }
  };

  const handleLookupModeChange = (mode: WordLookupMode) => {
    if (readerPrefs.lookupMode === mode) return;
    onSaveReaderPrefs({ ...readerPrefs, lookupMode: mode });
    onToast(
      'info',
      mode === 'hover'
        ? readerPrefs.allowSelectionInHover
          ? '已切换为「悬停翻译」：鼠标停留在单词上自动查词，同时保留划选短语弹窗翻译。'
          : '已切换为「悬停翻译」：鼠标停留在单词上自动查词，拖拽划选仅用于选中复制。'
        : '已切换为「划词翻译」：拖拽选中单词或短语后弹出语境词卡。'
    );
  };

  const handleHoverDelayChange = (hoverDelayMs: number) => {
    onSaveReaderPrefs({ ...readerPrefs, hoverDelayMs });
  };

  const handleToggleAllowSelectionInHover = () => {
    const next = !readerPrefs.allowSelectionInHover;
    onSaveReaderPrefs({ ...readerPrefs, allowSelectionInHover: next });
    onToast(
      'info',
      next
        ? '已开启悬停模式划词联动：拖选短语或双击单词也会弹出翻译卡片。'
        : '已关闭悬停模式划词联动：拖拽划选仅用于选中复制，不弹出翻译卡片。'
    );
  };

  const handleLookupEngineChange = (lookupEngine: WordLookupEngine) => {
    if (readerPrefs.lookupEngine === lookupEngine) return;
    onSaveReaderPrefs({ ...readerPrefs, lookupEngine });
    onToast(
      'info',
      lookupEngine === 'dictionary'
        ? '已切换为「权威词典优先」：英文单词优先返回完整多词性词典释义，可按需点击 AI 精讲。'
        : '已切换为「LLM 语境优先」：查词将直接结合原文句子进行大模型语境解析。'
    );
  };

  useEffect(() => {
    setForm((prev) => ({
      ...prev,
      lastSyncedAt: webDavConfig.lastSyncedAt,
    }));
  }, [webDavConfig.lastSyncedAt]);

  const handleSaveForm = () => {
    onSaveWebDavConfig(form);
    onToast('success', 'WebDAV 配置已保存在本机浏览器。');
  };

  const handleToggleAutoSync = () => {
    const next = { ...form, autoSync: !form.autoSync };
    setForm(next);
    onSaveWebDavConfig(next);
    onToast(
      'info',
      next.autoSync
        ? '已开启 WebDAV 自动同步，生词与译文更新后将自动推送。'
        : '已关闭 WebDAV 自动同步，可随时手动推送或拉取。'
    );
  };

  const handleTest = async () => {
    setTesting(true);
    setDavStatus({ type: 'idle', text: '' });
    try {
      onSaveWebDavConfig(form);
      await testWebDavConnection(form);
      setDavStatus({ type: 'ok', text: '连接成功，WebDAV 服务可正常读写。' });
      onToast('success', 'WebDAV 连接测试通过。');
    } catch (err) {
      const msg = err instanceof Error ? err.message : '连接测试失败。';
      setDavStatus({ type: 'error', text: msg });
      onToast('error', msg);
    } finally {
      setTesting(false);
    }
  };

  const handlePush = async () => {
    setPushing(true);
    setDavStatus({ type: 'idle', text: '' });
    try {
      onSaveWebDavConfig(form);
      const bundle = onBuildSyncBundle();
      const res = await pushToWebDav(form, bundle);
      const updated: WebDavConfig = { ...form, lastSyncedAt: res.syncedAt };
      setForm(updated);
      onSaveWebDavConfig(updated);
      setDavStatus({
        type: 'ok',
        text: `已推送 ${bundle.vocab.length} 条生词与译文缓存至 ${form.remotePath}。`,
      });
      onToast('success', '已成功推送数据至 WebDAV。');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'WebDAV 推送失败。';
      setDavStatus({ type: 'error', text: msg });
      onToast('error', msg);
    } finally {
      setPushing(false);
    }
  };

  const handlePull = async () => {
    setPulling(true);
    setDavStatus({ type: 'idle', text: '' });
    try {
      onSaveWebDavConfig(form);
      const res = await pullFromWebDav(form);
      if (!res.exists || !res.payload) {
        setDavStatus({
          type: 'idle',
          text: '远端尚未找到同步文件，可先点击「推送到 WebDAV」初始化备份。',
        });
        onToast('info', '远端尚无同步文件。');
        return;
      }
      await onApplyImportedBundle(res.payload, 'WebDAV');
      const updated: WebDavConfig = {
        ...form,
        lastSyncedAt: new Date().toISOString(),
      };
      setForm(updated);
      onSaveWebDavConfig(updated);
      setDavStatus({
        type: 'ok',
        text: '已从 WebDAV 拉取并智能合并生词本与译文缓存。',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'WebDAV 拉取失败。';
      setDavStatus({ type: 'error', text: msg });
      onToast('error', msg);
    } finally {
      setPulling(false);
    }
  };

  const handleExportLocalBackup = () => {
    const bundle = onBuildSyncBundle();
    const blob = new Blob([JSON.stringify(bundle, null, 2)], {
      type: 'application/json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `folio-bilingual-backup-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    onToast('success', '已导出完整本地备份 JSON。');
  };

  const handleImportLocalBackup = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as SyncBundle;
      await onApplyImportedBundle(parsed, '本地备份文件');
    } catch {
      onToast('error', '备份文件格式无效，请选择由墨韵双译导出的 JSON 文件。');
    } finally {
      e.target.value = '';
    }
  };

  return (
    <div className="max-w-4xl mx-auto px-6 py-8 space-y-8">
      <div
        className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-6 border-b"
        style={{ borderColor: 'var(--border-hairline)' }}
      >
        <div>
          <h1 className="font-display text-3xl font-semibold tracking-tight">
            偏好与系统设置
          </h1>
          <p className="mt-1.5 text-sm leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
            按个人习惯配置划词或悬停查词方式、阅读纸感配色、自定义 LLM 引擎以及本地与 WebDAV 同步。
          </p>
        </div>

        <div
          className="inline-flex items-center p-1 rounded-lg border self-start shrink-0"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-hairline)',
          }}
        >
          {(
            [
              { id: 'preferences', label: '阅读偏好' },
              { id: 'llm', label: 'LLM 提供商' },
              { id: 'sync', label: '本地与 WebDAV' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className="px-3.5 py-1.5 rounded-md text-xs font-medium cursor-pointer whitespace-nowrap"
              style={{
                backgroundColor: activeTab === tab.id ? 'var(--bg-elevated)' : 'transparent',
                color: activeTab === tab.id ? 'var(--text-primary)' : 'var(--text-secondary)',
              }}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {activeTab === 'preferences' ? (
        <div className="space-y-6">
          {/* Word Lookup Trigger Mode */}
          <section
            className="rounded-xl border p-6 space-y-5"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-hairline)',
            }}
          >
            <div>
              <h2 className="font-display text-lg font-semibold">
                查词翻译触发方式
              </h2>
              <p className="text-xs mt-1 leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                选择阅读 PDF 原文与双语对照段落时的查词交互习惯，更改后立即生效。
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <button
                type="button"
                onClick={() => handleLookupModeChange('selection')}
                className="text-left p-4 rounded-xl border transition-colors cursor-pointer space-y-2"
                style={{
                  backgroundColor:
                    readerPrefs.lookupMode === 'selection'
                      ? 'var(--accent-soft)'
                      : 'var(--bg-canvas)',
                  borderColor:
                    readerPrefs.lookupMode === 'selection'
                      ? 'var(--accent-primary)'
                      : 'var(--border-hairline)',
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <MousePointerClick
                      className="w-4 h-4 shrink-0"
                      style={{
                        color:
                          readerPrefs.lookupMode === 'selection'
                            ? 'var(--accent-primary)'
                            : 'var(--text-secondary)',
                      }}
                    />
                    <span className="text-sm font-semibold">划词翻译</span>
                  </div>
                  {readerPrefs.lookupMode === 'selection' && (
                    <span
                      className="text-xs font-medium"
                      style={{ color: 'var(--accent-primary)' }}
                    >
                      当前使用
                    </span>
                  )}
                </div>
                <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                  按住鼠标拖选任意单词、词组或短句后弹出语境词典卡片，阅读过程中零误触干扰。
                </p>
              </button>

              <button
                type="button"
                onClick={() => handleLookupModeChange('hover')}
                className="text-left p-4 rounded-xl border transition-colors cursor-pointer space-y-2"
                style={{
                  backgroundColor:
                    readerPrefs.lookupMode === 'hover'
                      ? 'var(--accent-soft)'
                      : 'var(--bg-canvas)',
                  borderColor:
                    readerPrefs.lookupMode === 'hover'
                      ? 'var(--accent-primary)'
                      : 'var(--border-hairline)',
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Pointer
                      className="w-4 h-4 shrink-0"
                      style={{
                        color:
                          readerPrefs.lookupMode === 'hover'
                            ? 'var(--accent-primary)'
                            : 'var(--text-secondary)',
                      }}
                    />
                    <span className="text-sm font-semibold">悬停翻译</span>
                  </div>
                  {readerPrefs.lookupMode === 'hover' && (
                    <span
                      className="text-xs font-medium"
                      style={{ color: 'var(--accent-primary)' }}
                    >
                      当前使用
                    </span>
                  )}
                </div>
                <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                  将光标轻停在英文单词上方片刻即自动高亮并弹出译文，快速泛读更顺手；可在下方按需决定是否同时保留划词弹窗。
                </p>
              </button>
            </div>

            {readerPrefs.lookupMode === 'hover' && (
              <div className="space-y-3">
                <div
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-lg border"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-hairline)',
                  }}
                >
                  <div>
                    <div className="text-xs font-semibold">悬停触发延迟</div>
                    <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                      光标停留在同一单词达到设定时长后自动查词，已查过的词会走本地瞬时缓存。
                    </div>
                  </div>
                  <div
                    className="inline-flex items-center p-1 rounded-lg border self-start sm:self-auto shrink-0"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      borderColor: 'var(--border-hairline)',
                    }}
                  >
                    {HOVER_DELAY_OPTIONS.map((opt) => {
                      const active = readerPrefs.hoverDelayMs === opt.ms;
                      return (
                        <button
                          key={opt.ms}
                          type="button"
                          onClick={() => handleHoverDelayChange(opt.ms)}
                          className="px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer whitespace-nowrap"
                          style={{
                            backgroundColor: active ? 'var(--bg-elevated)' : 'transparent',
                            color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                          }}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div
                  className="flex items-center justify-between gap-4 p-4 rounded-lg border"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-hairline)',
                  }}
                >
                  <div>
                    <div className="text-xs font-semibold">悬停模式下同时允许划词翻译</div>
                    <div className="text-[11px] mt-0.5 leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                      关闭时，拖拽划选或双击仅用于选中与复制文本，避免误弹窗；开启后可在悬停查词的同时拖选短语弹窗翻译。
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={Boolean(readerPrefs.allowSelectionInHover)}
                    aria-label="悬停模式下同时允许划词翻译"
                    onClick={handleToggleAllowSelectionInHover}
                    className="relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer"
                    style={{
                      backgroundColor: readerPrefs.allowSelectionInHover
                        ? 'var(--accent-primary)'
                        : 'var(--border-strong)',
                    }}
                  >
                    <span
                      className="inline-block h-4 w-4 rounded-full bg-white transition-transform"
                      style={{
                        transform: readerPrefs.allowSelectionInHover
                          ? 'translateX(24px)'
                          : 'translateX(4px)',
                      }}
                    />
                  </button>
                </div>
              </div>
            )}
          </section>

          {/* Word Lookup Engine Priority: Dictionary First vs LLM First */}
          <section
            className="rounded-xl border p-6 space-y-5"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-hairline)',
            }}
          >
            <div>
              <h2 className="font-display text-lg font-semibold">
                查词优先引擎
              </h2>
              <p className="text-xs mt-1 leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                决定划词或悬停查询英文单词时优先使用权威词典还是大模型语境解析，更改后立即生效。
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <button
                type="button"
                onClick={() => handleLookupEngineChange('dictionary')}
                className="text-left p-4 rounded-xl border transition-colors cursor-pointer space-y-2"
                style={{
                  backgroundColor:
                    readerPrefs.lookupEngine === 'dictionary'
                      ? 'var(--accent-soft)'
                      : 'var(--bg-canvas)',
                  borderColor:
                    readerPrefs.lookupEngine === 'dictionary'
                      ? 'var(--accent-primary)'
                      : 'var(--border-hairline)',
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <BookOpen
                      className="w-4 h-4 shrink-0"
                      style={{
                        color:
                          readerPrefs.lookupEngine === 'dictionary'
                            ? 'var(--accent-primary)'
                            : 'var(--text-secondary)',
                      }}
                    />
                    <span className="text-sm font-semibold">权威词典优先</span>
                  </div>
                  {readerPrefs.lookupEngine === 'dictionary' && (
                    <span
                      className="text-xs font-medium"
                      style={{ color: 'var(--accent-primary)' }}
                    >
                      当前使用
                    </span>
                  )}
                </div>
                <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                  优先直连权威英汉词典与 Free Dictionary API，秒级返回完整多词性释义、英美音标、真人发音与考纲标签，适合背单词；需要语境精讲时可在词卡内按需点击 AI 解析。
                </p>
              </button>

              <button
                type="button"
                onClick={() => handleLookupEngineChange('llm')}
                className="text-left p-4 rounded-xl border transition-colors cursor-pointer space-y-2"
                style={{
                  backgroundColor:
                    readerPrefs.lookupEngine === 'llm'
                      ? 'var(--accent-soft)'
                      : 'var(--bg-canvas)',
                  borderColor:
                    readerPrefs.lookupEngine === 'llm'
                      ? 'var(--accent-primary)'
                      : 'var(--border-hairline)',
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Sparkles
                      className="w-4 h-4 shrink-0"
                      style={{
                        color:
                          readerPrefs.lookupEngine === 'llm'
                            ? 'var(--accent-primary)'
                            : 'var(--text-secondary)',
                      }}
                    />
                    <span className="text-sm font-semibold">LLM 语境优先</span>
                  </div>
                  {readerPrefs.lookupEngine === 'llm' && (
                    <span
                      className="text-xs font-medium"
                      style={{ color: 'var(--accent-primary)' }}
                    >
                      当前使用
                    </span>
                  )}
                </div>
                <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                  直接调用当前大模型结合原文整句解析词义，更擅长学术专业术语、熟词僻义与长短语；词卡内同样支持一键补充权威词典完整多词性释义。
                </p>
              </button>
            </div>
          </section>

          {/* Theme Palette Selector */}
          <section
            className="rounded-xl border p-6 space-y-4"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-hairline)',
            }}
          >
            <div>
              <h2 className="font-display text-lg font-semibold">
                阅读纸感配色主题
              </h2>
              <p className="text-xs mt-1 leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                护眼模式采用全暖色调羊皮纸与古铜点缀，同时柔和降低 PDF 页面白底刺眼感。
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
              {THEME_OPTIONS.map((opt) => {
                const active = theme === opt.id;
                const Icon = opt.icon;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => onChangeTheme(opt.id)}
                    className="text-left p-4 rounded-xl border transition-colors cursor-pointer space-y-2.5"
                    style={{
                      backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-canvas)',
                      borderColor: active ? 'var(--accent-primary)' : 'var(--border-hairline)',
                    }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Icon
                          className="w-4 h-4 shrink-0"
                          style={{
                            color: active ? 'var(--accent-primary)' : 'var(--text-secondary)',
                          }}
                        />
                        <span className="text-sm font-semibold">{opt.label}</span>
                      </div>
                      <div className="flex items-center gap-1" aria-hidden="true">
                        {opt.swatches.map((hex) => (
                          <span
                            key={hex}
                            className="w-3.5 h-3.5 rounded-full border"
                            style={{
                              backgroundColor: hex,
                              borderColor: 'var(--border-strong)',
                            }}
                          />
                        ))}
                      </div>
                    </div>
                    <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                      {opt.desc}
                    </p>
                  </button>
                );
              })}
            </div>
          </section>
        </div>
      ) : activeTab === 'llm' ? (
        <LlmSettingsSection
          settings={llmSettings}
          onChange={onSaveLlmSettings}
          onToast={onToast}
        />
      ) : (
        <div className="space-y-8">
          {/* Track 1: Local storage */}
          <section
            className="rounded-xl border p-6 space-y-4"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-hairline)',
            }}
          >
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-center gap-3">
                <HardDrive className="w-5 h-5 shrink-0" style={{ color: 'var(--accent-primary)' }} />
                <div>
                  <h2 className="font-display text-lg font-semibold">
                    本地浏览器持久化（默认开启）
                  </h2>
                  <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                    无需登录账号，原始 PDF 文件保存在浏览器 IndexedDB，生词本与段落译文缓存即时落盘。
                  </p>
                </div>
              </div>
            </div>

            <div
              className="grid grid-cols-3 gap-4 py-4 border-y"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              <div>
                <div className="text-xs" style={{ color: 'var(--text-muted)' }}>本地书架文档</div>
                <div className="font-mono-num text-2xl font-semibold mt-1">{localStats.docCount}</div>
              </div>
              <div>
                <div className="text-xs" style={{ color: 'var(--text-muted)' }}>收藏生词</div>
                <div className="font-mono-num text-2xl font-semibold mt-1">{localStats.vocabCount}</div>
              </div>
              <div>
                <div className="text-xs" style={{ color: 'var(--text-muted)' }}>已缓存段落译文</div>
                <div className="font-mono-num text-2xl font-semibold mt-1">
                  {localStats.translatedParagraphs}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={handleExportLocalBackup}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border text-xs font-medium cursor-pointer"
                style={{
                  borderColor: 'var(--border-strong)',
                  color: 'var(--text-primary)',
                }}
              >
                <Download className="w-3.5 h-3.5" />
                导出全量 JSON 备份
              </button>
              <label
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border text-xs font-medium cursor-pointer"
                style={{
                  borderColor: 'var(--border-strong)',
                  color: 'var(--text-primary)',
                }}
              >
                <Upload className="w-3.5 h-3.5" />
                导入并合并备份
                <input
                  type="file"
                  accept="application/json,.json"
                  onChange={handleImportLocalBackup}
                  className="hidden"
                />
              </label>
            </div>
          </section>

          {/* Track 2: WebDAV configuration */}
          <section
            className="rounded-xl border p-6 space-y-5"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--border-hairline)',
            }}
          >
            <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
              <div className="flex items-center gap-3">
                <Server className="w-5 h-5 shrink-0" style={{ color: 'var(--accent-primary)' }} />
                <div>
                  <h2 className="font-display text-lg font-semibold">
                    WebDAV 私有网盘同步
                  </h2>
                  <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
                    兼容坚果云、Nextcloud、群晖 NAS 等标准 WebDAV 服务。凭据仅存于当前浏览器本地，经由服务端安全转发以绕过跨域限制。
                  </p>
                </div>
              </div>
              <div className="text-xs shrink-0 flex items-center gap-2" style={{ color: 'var(--text-muted)' }}>
                {webDavAutoSyncing && (
                  <span className="inline-flex items-center gap-1" style={{ color: 'var(--accent-primary)' }}>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    自动同步中…
                  </span>
                )}
                {form.lastSyncedAt && (
                  <span className="font-mono-num">
                    上次同步 {new Date(form.lastSyncedAt).toLocaleString('zh-CN')}
                  </span>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>
                  服务器地址（WebDAV URL）
                </label>
                <input
                  type="url"
                  value={form.url}
                  onChange={(e) => setForm({ ...form, url: e.target.value })}
                  placeholder="例如：https://dav.jianguoyun.com/dav/"
                  className="w-full px-3 py-2 rounded-lg border text-sm bg-transparent focus:outline-none"
                  style={{ borderColor: 'var(--border-strong)' }}
                />
              </div>

              <div>
                <label className="block text-xs font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>
                  用户名 / 账号邮箱
                </label>
                <input
                  type="text"
                  value={form.username}
                  onChange={(e) => setForm({ ...form, username: e.target.value })}
                  placeholder="your-account@example.com"
                  className="w-full px-3 py-2 rounded-lg border text-sm bg-transparent focus:outline-none"
                  style={{ borderColor: 'var(--border-strong)' }}
                />
              </div>

              <div>
                <label className="block text-xs font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>
                  应用专用密码
                </label>
                <div className="relative">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    value={form.password}
                    onChange={(e) => setForm({ ...form, password: e.target.value })}
                    placeholder="请输入 WebDAV 应用密码"
                    className="w-full pl-3 pr-9 py-2 rounded-lg border text-sm bg-transparent focus:outline-none"
                    style={{ borderColor: 'var(--border-strong)' }}
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((s) => !s)}
                    aria-label={showPassword ? '隐藏密码' : '显示密码'}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 cursor-pointer"
                    style={{ color: 'var(--text-muted)' }}
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <div className="sm:col-span-2">
                <label className="block text-xs font-medium mb-1.5" style={{ color: 'var(--text-secondary)' }}>
                  远端同步文件路径
                </label>
                <input
                  type="text"
                  value={form.remotePath}
                  onChange={(e) => setForm({ ...form, remotePath: e.target.value })}
                  placeholder="FolioBilingual/sync.json"
                  className="w-full px-3 py-2 rounded-lg border text-sm font-mono-num bg-transparent focus:outline-none"
                  style={{ borderColor: 'var(--border-strong)' }}
                />
              </div>
            </div>

            {/* Auto-sync toggle row */}
            <div
              className="flex items-center justify-between gap-4 p-3.5 rounded-lg border"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-hairline)',
              }}
            >
              <div>
                <div className="text-xs font-semibold">变更后自动静默同步至 WebDAV</div>
                <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                  开启后，收藏生词、调整复习进度或生成新译文时，会在短暂防抖后自动备份到上方远端路径。
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={form.autoSync}
                disabled={!form.url || !form.username || !form.password}
                onClick={handleToggleAutoSync}
                className="relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer disabled:opacity-40"
                style={{
                  backgroundColor: form.autoSync
                    ? 'var(--accent-primary)'
                    : 'var(--border-strong)',
                }}
              >
                <span
                  className="inline-block h-4 w-4 rounded-full bg-white transition-transform"
                  style={{
                    transform: form.autoSync ? 'translateX(24px)' : 'translateX(4px)',
                  }}
                />
              </button>
            </div>

            {davStatus.text && (
              <div
                className="flex items-center gap-2 text-xs px-3.5 py-2.5 rounded-lg border"
                style={{
                  backgroundColor:
                    davStatus.type === 'ok'
                      ? 'var(--accent-ink-soft)'
                      : 'var(--bg-surface)',
                  borderColor:
                    davStatus.type === 'error'
                      ? 'var(--accent-danger)'
                      : davStatus.type === 'ok'
                      ? 'var(--accent-ink)'
                      : 'var(--border-hairline)',
                  color:
                    davStatus.type === 'error'
                      ? 'var(--accent-danger)'
                      : davStatus.type === 'ok'
                      ? 'var(--accent-ink)'
                      : 'var(--text-secondary)',
                }}
              >
                {davStatus.type === 'ok' && <CheckCircle2 className="w-4 h-4 shrink-0" />}
                <span>{davStatus.text}</span>
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2.5 pt-1">
              <button
                type="button"
                onClick={handleSaveForm}
                className="px-3.5 py-2 rounded-lg border text-xs font-medium cursor-pointer"
                style={{
                  borderColor: 'var(--border-strong)',
                  color: 'var(--text-primary)',
                }}
              >
                保存配置
              </button>
              <button
                type="button"
                disabled={testing || !form.url}
                onClick={() => void handleTest()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border text-xs font-medium cursor-pointer disabled:opacity-40"
                style={{
                  borderColor: 'var(--border-strong)',
                  color: 'var(--text-primary)',
                }}
              >
                {testing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                测试连接
              </button>
              <button
                type="button"
                disabled={pushing || !form.url}
                onClick={() => void handlePush()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-medium cursor-pointer disabled:opacity-40"
                style={{
                  backgroundColor: 'var(--accent-primary)',
                  color: 'var(--accent-on-primary)',
                }}
              >
                {pushing ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <CloudUpload className="w-3.5 h-3.5" />
                )}
                推送到 WebDAV
              </button>
              <button
                type="button"
                disabled={pulling || !form.url}
                onClick={() => void handlePull()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border text-xs font-medium cursor-pointer disabled:opacity-40"
                style={{
                  borderColor: 'var(--accent-primary)',
                  color: 'var(--accent-primary)',
                }}
              >
                {pulling ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Download className="w-3.5 h-3.5" />
                )}
                拉取并合并
              </button>
            </div>
          </section>

          {/* Track 3: Danger Zone */}
          <section
            className="rounded-xl border p-6 space-y-4"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor: 'var(--accent-danger)',
            }}
          >
            <div className="flex items-start gap-3">
              <AlertTriangle
                className="w-5 h-5 shrink-0 mt-0.5"
                style={{ color: 'var(--accent-danger)' }}
              />
              <div className="min-w-0 flex-1">
                <h2
                  className="font-display text-lg font-semibold"
                  style={{ color: 'var(--accent-danger)' }}
                >
                  危险操作区域
                </h2>
                <p
                  className="text-xs mt-1 leading-relaxed"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  一键清空当前浏览器中的所有本地阅读数据，释放存储空间。以下数据将被永久移除且无法恢复：
                  <strong className="font-mono-num" style={{ color: 'var(--text-primary)' }}>
                    {' '}{localStats.docCount} 篇 PDF 文档及解析缓存
                  </strong>
                  、
                  <strong className="font-mono-num" style={{ color: 'var(--text-primary)' }}>
                    {localStats.vocabCount} 条生词与闪卡记录
                  </strong>
                  、
                  <strong className="font-mono-num" style={{ color: 'var(--text-primary)' }}>
                    {localStats.translatedParagraphs} 条段落译文缓存
                  </strong>
                  。
                </p>
                <p
                  className="text-xs mt-1 leading-relaxed"
                  style={{ color: 'var(--text-muted)' }}
                >
                  您的基础配置（纸感配色主题、划词/悬停与查词引擎偏好、自定义 LLM 模型及 WebDAV 同步配置）将被完整保留。
                </p>
              </div>
            </div>

            {!confirmClearOpen ? (
              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <span className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  建议在清空前先点击上方「导出全量 JSON 备份」留存副本。
                </span>
                <button
                  type="button"
                  disabled={
                    localStats.docCount === 0 &&
                    localStats.vocabCount === 0 &&
                    localStats.translatedParagraphs === 0
                  }
                  onClick={() => {
                    setConfirmClearOpen(true);
                    setConfirmClearAck(false);
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border text-xs font-medium transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap shrink-0"
                  style={{
                    borderColor: 'var(--accent-danger)',
                    color: 'var(--accent-danger)',
                    backgroundColor: 'transparent',
                  }}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  清空所有本地数据
                </button>
              </div>
            ) : (
              <div
                className="rounded-lg border p-4 space-y-3.5"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--accent-danger)',
                }}
              >
                <div className="text-xs font-semibold" style={{ color: 'var(--accent-danger)' }}>
                  二次确认：确定要永久清空所有本地生词本、译文缓存与 PDF 数据吗？
                </div>

                <label className="flex items-start gap-2.5 text-xs cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={confirmClearAck}
                    onChange={(e) => setConfirmClearAck(e.target.checked)}
                    className="mt-0.5 rounded cursor-pointer accent-red-600"
                  />
                  <span className="leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                    我已确认不再需要当前未备份的本地 PDF 文档、生词本与段落译文缓存，知晓清空后无法撤销（基础设置与模型配置仍会保留）。
                  </span>
                </label>

                <div className="flex flex-wrap items-center justify-between gap-2.5 pt-1">
                  <button
                    type="button"
                    onClick={handleExportLocalBackup}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium cursor-pointer"
                    style={{
                      borderColor: 'var(--border-strong)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    <Download className="w-3.5 h-3.5" />
                    先导出 JSON 备份
                  </button>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={clearingData}
                      onClick={() => {
                        setConfirmClearOpen(false);
                        setConfirmClearAck(false);
                      }}
                      className="px-3.5 py-1.5 rounded-lg border text-xs font-medium cursor-pointer disabled:opacity-40"
                      style={{
                        borderColor: 'var(--border-strong)',
                        color: 'var(--text-secondary)',
                      }}
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      disabled={!confirmClearAck || clearingData}
                      onClick={() => void handleConfirmClearAll()}
                      className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg text-xs font-medium text-white transition-opacity cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap"
                      style={{
                        backgroundColor: 'var(--accent-danger)',
                      }}
                    >
                      {clearingData ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Trash2 className="w-3.5 h-3.5" />
                      )}
                      {clearingData ? '正在清空…' : '确认永久清空'}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
};
