import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import dotenv from 'dotenv';
import express, { type Request, type Response } from 'express';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { HttpProxyAgent } from 'http-proxy-agent';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { SocksProxyAgent } from 'socks-proxy-agent';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const BUILTIN_MODEL = 'gemma-4-31b-it';

type CustomLlmProtocol =
  | 'openai-chat'
  | 'openai-responses'
  | 'anthropic-messages'
  | 'google-gemini';

interface CustomLlmProvider {
  protocol: CustomLlmProtocol;
  baseUrl: string;
  apiKey: string;
  model: string;
  customHeaders?: Record<string, string> | null;
  customRequestBody?: Record<string, unknown> | null;
  proxyUrl?: string | null;
}

const FORBIDDEN_MERGE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const BLOCKED_CUSTOM_HEADERS = new Set([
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

function parseCustomHeaders(raw: unknown): Record<string, string> | null {
  if (raw === undefined || raw === null) return null;

  const entries: Array<[string, unknown]> = [];
  if (Array.isArray(raw)) {
    for (const row of raw) {
      if (row && typeof row === 'object') {
        const key = (row as Record<string, unknown>).key;
        const val = (row as Record<string, unknown>).value;
        if (typeof key === 'string' && key.trim()) {
          entries.push([key, val]);
        }
      }
    }
  } else if (typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (FORBIDDEN_MERGE_KEYS.has(k)) continue;
      entries.push([k, v]);
    }
  } else {
    throw new Error('自定义请求头格式无效。');
  }

  if (entries.length === 0) return null;
  if (entries.length > 30) {
    throw new Error('自定义请求头数量过多（最多支持 30 项）。');
  }

  const out: Record<string, string> = {};
  for (const [rawKey, rawVal] of entries) {
    const key = rawKey.trim();
    if (!key) continue;
    if (!VALID_HEADER_NAME_RE.test(key)) {
      throw new Error(`自定义请求头名称「${key.slice(0, 40)}」包含非法字符（仅支持 ASCII 字母、数字与常见符号如 - _）。`);
    }
    if (BLOCKED_CUSTOM_HEADERS.has(key.toLowerCase())) {
      throw new Error(`不允许自定义受限的传输层请求头「${key}」。`);
    }
    if (typeof rawVal !== 'string') {
      throw new Error(`自定义请求头「${key}」的值必须是字符串。`);
    }
    if (/[\r\n\0]/.test(rawVal)) {
      throw new Error(`自定义请求头「${key}」的值不能包含换行符或控制字符。`);
    }
    if (rawVal.length > 2048) {
      throw new Error(`自定义请求头「${key}」的值过长（最多 2048 个字符）。`);
    }
    out[key] = rawVal;
  }

  return Object.keys(out).length > 0 ? out : null;
}

function mergeHeaders(
  base: Record<string, string>,
  overrides?: Record<string, string> | null
): Record<string, string> {
  const result: Record<string, string> = { ...base };
  if (!overrides) return result;

  const lowerToActual = new Map<string, string>();
  for (const k of Object.keys(result)) {
    lowerToActual.set(k.toLowerCase(), k);
  }

  for (const [key, val] of Object.entries(overrides)) {
    const existing = lowerToActual.get(key.toLowerCase());
    if (existing && existing !== key) {
      delete result[existing];
    }
    result[key] = val;
    lowerToActual.set(key.toLowerCase(), key);
  }

  return result;
}

function sanitizeJsonValue(value: unknown, depth = 0): unknown {
  if (depth > 6) {
    throw new Error('自定义请求体 JSON 嵌套层级过深（最多支持 6 层）。');
  }
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeJsonValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (FORBIDDEN_MERGE_KEYS.has(k)) continue;
      out[k] = sanitizeJsonValue(v, depth + 1);
    }
    return out;
  }
  return undefined;
}

function parseCustomJsonObject(raw: unknown, label = '自定义请求体'): Record<string, unknown> | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (trimmed.length > 16000) {
      throw new Error(`${label}内容过长（最多 16KB）。`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new Error(`${label}不是合法的 JSON 格式，请检查括号与引号。`);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`${label}必须是 JSON 对象（以 { 开头、} 结尾）。`);
    }
    return sanitizeJsonValue(parsed) as Record<string, unknown>;
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    return sanitizeJsonValue(raw) as Record<string, unknown>;
  }
  throw new Error(`${label}必须是有效的 JSON 对象。`);
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

/**
 * Deeply merges user-defined JSON overrides into an outbound request body.
 * Setting any key to `null` removes that default key from the final payload.
 */
function deepMergeRequestBody(
  base: Record<string, unknown>,
  overrides?: Record<string, unknown> | null
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...base };
  if (!overrides) return result;
  for (const [key, val] of Object.entries(overrides)) {
    if (FORBIDDEN_MERGE_KEYS.has(key)) continue;
    if (val === null) {
      delete result[key];
    } else if (isPlainRecord(val) && isPlainRecord(result[key])) {
      result[key] = deepMergeRequestBody(result[key] as Record<string, unknown>, val);
    } else {
      result[key] = val;
    }
  }
  return result;
}

function parseBuiltinModel(raw: unknown): string {
  if (raw === undefined || raw === null) return BUILTIN_MODEL;
  if (typeof raw !== 'string') {
    throw new Error('内置模型名称必须是字符串。');
  }
  const trimmed = raw.trim();
  if (!trimmed) return BUILTIN_MODEL;
  if (trimmed.length > 120 || !/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,119}$/.test(trimmed)) {
    throw new Error('内置模型名称格式无效，请输入标准的 Model ID（例如 gemini-4-hydrogen 或 gemma-4-31b-it）。');
  }
  return trimmed;
}

function supportsThinkingLevel(model: string): boolean {
  const normalized = model.trim().replace(/^models\//i, '').toLowerCase();
  return /^gemini-(3|4)/.test(normalized);
}

async function callBuiltinGeminiJson<T>(params: {
  model: string;
  systemInstruction: string;
  prompt: string;
  responseSchema: Record<string, unknown>;
  configOverrides?: Record<string, unknown> | null;
}): Promise<T> {
  const ai = getGeminiClient();

  const invoke = async (opts: {
    useThinking: boolean;
    useStructuredJson: boolean;
    useSystemInstruction: boolean;
  }) => {
    const baseConfig: Record<string, unknown> = {};
    if (opts.useThinking) {
      baseConfig.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
    }
    if (opts.useSystemInstruction) {
      baseConfig.systemInstruction = params.systemInstruction;
    }
    if (opts.useStructuredJson) {
      baseConfig.responseMimeType = 'application/json';
      baseConfig.responseSchema = params.responseSchema;
    }
    const mergedConfig = deepMergeRequestBody(baseConfig, params.configOverrides);
    const hasSystemInst = Boolean(mergedConfig.systemInstruction);
    const contents = hasSystemInst
      ? params.prompt
      : `${params.systemInstruction}\n\n${params.prompt}\n\nRespond strictly with valid JSON only, no markdown fences or extra text.`;

    return ai.models.generateContent({
      model: params.model,
      contents,
      config: mergedConfig,
    });
  };

  let opts = {
    useThinking: supportsThinkingLevel(params.model),
    useStructuredJson: true,
    useSystemInstruction: true,
  };

  let response;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      response = await invoke(opts);
      break;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      let changed = false;
      if (opts.useThinking && /thinking/i.test(msg)) {
        opts = { ...opts, useThinking: false };
        changed = true;
      }
      if (opts.useStructuredJson && /json mode|response_mime_type|responseMimeType|responseSchema|structured output/i.test(msg)) {
        opts = { ...opts, useStructuredJson: false };
        changed = true;
      }
      if (opts.useSystemInstruction && /developer instruction|system.?instruction/i.test(msg)) {
        opts = { ...opts, useSystemInstruction: false };
        changed = true;
      }
      if (!changed || attempt === 2) {
        throw err;
      }
    }
  }

  const rawText = (response?.text ?? '').trim();
  if (!rawText) {
    throw new Error('模型返回内容为空，请稍后重试。');
  }
  return parseModelJson<T>(rawText);
}

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY 未配置，请在 Settings > Secrets 面板中设置，或在「偏好与设置」中配置自定义 LLM 提供商。');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function isPrivateOrReservedIPv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true;
  if (a === 10) return true;
  if (a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a >= 224) return true;
  return false;
}

function isPrivateOrReservedIPv6(ip: string): boolean {
  const normalized = ip.toLowerCase();
  if (normalized === '::1' || normalized === '::') return true;
  if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true;
  if (
    normalized.startsWith('fe8') ||
    normalized.startsWith('fe9') ||
    normalized.startsWith('fea') ||
    normalized.startsWith('feb')
  ) {
    return true;
  }
  if (normalized.startsWith('::ffff:')) {
    const v4Part = normalized.slice(7);
    if (net.isIPv4(v4Part)) return isPrivateOrReservedIPv4(v4Part);
  }
  return false;
}

function isBlockedIp(address: string): boolean {
  const family = net.isIP(address);
  if (family === 4) return isPrivateOrReservedIPv4(address);
  if (family === 6) return isPrivateOrReservedIPv6(address);
  return true;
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

function isCloudMetadataIp(address: string): boolean {
  const normalized = address.toLowerCase();
  if (net.isIPv4(normalized)) {
    const parts = normalized.split('.').map(Number);
    return parts.length === 4 && parts[0] === 169 && parts[1] === 254;
  }
  if (net.isIPv6(normalized)) {
    if (
      normalized.startsWith('fe8') ||
      normalized.startsWith('fe9') ||
      normalized.startsWith('fea') ||
      normalized.startsWith('feb')
    ) {
      return true;
    }
    if (normalized.startsWith('::ffff:')) {
      const v4Part = normalized.slice(7);
      if (net.isIPv4(v4Part)) return isCloudMetadataIp(v4Part);
    }
  }
  return false;
}

function isCloudMetadataHost(host: string): boolean {
  const lower = host.toLowerCase().replace(/^\[|\]$/g, '');
  return (
    lower === 'metadata.google.internal' ||
    lower === 'metadata.goog' ||
    lower === 'metadata' ||
    lower === 'instance-data' ||
    isCloudMetadataIp(lower)
  );
}

function maskProxyUrl(proxyUrl: URL): string {
  return `${proxyUrl.protocol}//${proxyUrl.host}`;
}

async function validateProxyUrl(rawProxy: unknown): Promise<URL | null> {
  if (rawProxy === undefined || rawProxy === null) return null;
  if (typeof rawProxy !== 'string') {
    throw new Error('代理地址格式无效。');
  }
  const trimmed = rawProxy.trim();
  if (!trimmed) return null;
  if (trimmed.length > 500 || /[\r\n\0\s]/.test(trimmed)) {
    throw new Error('代理地址不能包含空格或换行符，且长度不能超过 500 字符。');
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(
      '代理地址格式无效，请使用如 http://host:port 或 socks5h://host:port 的完整地址。'
    );
  }

  const protocol = parsed.protocol.toLowerCase();
  if (!ALLOWED_PROXY_PROTOCOLS.has(protocol)) {
    throw new Error(
      '代理协议仅支持 http://、https://、socks://、socks4://、socks4a://、socks5:// 或 socks5h://。'
    );
  }

  const rawHost = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!rawHost) {
    throw new Error('代理地址缺少有效的主机名或 IP。');
  }

  if (parsed.port) {
    const portNum = Number(parsed.port);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      throw new Error('代理端口号无效（需为 1–65535 之间的整数）。');
    }
  }

  // Always block cloud instance metadata endpoints even when local proxies are enabled
  if (isCloudMetadataHost(rawHost)) {
    throw new Error('不允许将云平台元数据地址配置为代理。');
  }

  const allowLocalProxy = process.env.ALLOW_LOCAL_PROXY === 'true';

  if (net.isIP(rawHost)) {
    if (isCloudMetadataIp(rawHost)) {
      throw new Error('不允许将链路本地或元数据 IP 配置为代理。');
    }
    if (!allowLocalProxy && isBlockedIp(rawHost)) {
      throw new Error(
        '默认禁止连接本机或内网代理地址；如为自部署环境需使用本地代理（如 127.0.0.1:7890），请在服务端 .env 中设置 ALLOW_LOCAL_PROXY=true 后重启服务。'
      );
    }
    return parsed;
  }

  const isLocalHostname =
    rawHost === 'localhost' ||
    rawHost.endsWith('.localhost') ||
    rawHost.endsWith('.local') ||
    rawHost.endsWith('.internal');

  if (!allowLocalProxy && isLocalHostname) {
    throw new Error(
      '默认禁止连接本机或内网代理地址；如为自部署环境需使用本地代理（如 127.0.0.1:7890），请在服务端 .env 中设置 ALLOW_LOCAL_PROXY=true 后重启服务。'
    );
  }

  try {
    const records = await dns.lookup(rawHost, { all: true });
    if (!records.length) {
      throw new Error(`无法解析代理域名（${rawHost}），请检查代理地址是否正确。`);
    }
    if (records.some((r) => isCloudMetadataIp(r.address))) {
      throw new Error('代理域名解析到受限的元数据地址，已拒绝连接。');
    }
    if (!allowLocalProxy && records.some((r) => isBlockedIp(r.address))) {
      throw new Error(
        '代理域名解析到本机或内网地址；如为自部署环境需使用内网代理，请在服务端 .env 中设置 ALLOW_LOCAL_PROXY=true 后重启服务。'
      );
    }
  } catch (err) {
    if (
      err instanceof Error &&
      (err.message.includes('ALLOW_LOCAL_PROXY') ||
        err.message.includes('元数据') ||
        err.message.includes('无法解析代理域名'))
    ) {
      throw err;
    }
    throw new Error(`无法解析代理域名（${rawHost}），请检查代理地址是否正确。`);
  }

  return parsed;
}

function formatProxyNetworkError(error: unknown, proxyUrl: URL): Error {
  const errObj = error as {
    code?: string;
    message?: string;
    cause?: { code?: string; message?: string };
  };
  const code = String(errObj?.cause?.code || errObj?.code || '').trim();
  const rawMsg = String(errObj?.cause?.message || errObj?.message || '').trim();
  const masked = maskProxyUrl(proxyUrl);

  if (code === 'ECONNREFUSED') {
    return new Error(`代理服务器拒绝连接（${masked}），请检查代理客户端是否已启动及端口号是否正确。`);
  }
  if (code === 'ETIMEDOUT' || /timed?\s*out/i.test(rawMsg)) {
    return new Error(`通过代理连接超时（${masked}），请检查代理链路或节点连通性。`);
  }
  if (/407|authentication|auth failed|not allowed/i.test(rawMsg)) {
    return new Error(`代理认证失败（${masked}），请检查代理用户名与密码。`);
  }
  if (/ECONNRESET|socket hang up|EPIPE/i.test(code || rawMsg)) {
    return new Error(`与代理服务器的连接被中断（${masked}），请确认代理协议（HTTP / SOCKS5）与端口匹配。`);
  }
  if (/wrong version number|ssl routines/i.test(rawMsg)) {
    return new Error(`代理 TLS 握手失败（${masked}），若代理端口为明文 HTTP 请改用 http:// 协议。`);
  }

  // Strip any accidental credential substring before returning error detail
  const safeMsg = rawMsg
    .replace(/(https?|socks[45]?[ah]?):\/\/[^@\s/]+@/gi, '$1://***@')
    .slice(0, 140);
  return new Error(`通过代理请求失败（${masked}）：${safeMsg || code || '未知网络错误'}`);
}

const MAX_PROXIED_RESPONSE_BYTES = 10 * 1024 * 1024;

async function fetchLlmUpstream(
  endpoint: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body?: string;
    timeoutMs?: number;
  },
  proxyUrl?: URL | null
): Promise<globalThis.Response> {
  const timeoutMs = init.timeoutMs ?? 60000;

  if (!proxyUrl) {
    return fetch(endpoint, {
      method: init.method,
      headers: init.headers,
      body: init.body,
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
  }

  const targetUrl = new URL(endpoint);
  const isHttpsTarget = targetUrl.protocol === 'https:';
  const proxyHref = proxyUrl.toString();
  const agent = proxyUrl.protocol.startsWith('socks')
    ? new SocksProxyAgent(proxyHref)
    : isHttpsTarget
    ? new HttpsProxyAgent(proxyHref)
    : new HttpProxyAgent(proxyHref);

  const reqHeaders: Record<string, string> = {
    'Accept-Encoding': 'gzip, deflate, br',
    ...init.headers,
  };
  const bodyBuf = init.body !== undefined ? Buffer.from(init.body, 'utf8') : undefined;
  if (bodyBuf !== undefined) {
    const hasLengthKey = Object.keys(reqHeaders).some(
      (k) => k.toLowerCase() === 'content-length'
    );
    if (!hasLengthKey) {
      reqHeaders['Content-Length'] = String(bodyBuf.byteLength);
    }
  }

  return new Promise<globalThis.Response>((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      try {
        agent.destroy();
      } catch {
        // ignore
      }
    };
    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(formatProxyNetworkError(err, proxyUrl));
    };

    const transport = isHttpsTarget ? https : http;
    const req = transport.request(
      {
        protocol: targetUrl.protocol,
        hostname: targetUrl.hostname,
        port: targetUrl.port ? Number(targetUrl.port) : isHttpsTarget ? 443 : 80,
        path: `${targetUrl.pathname}${targetUrl.search}`,
        method: init.method,
        headers: reqHeaders,
        agent,
        timeout: timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let totalBytes = 0;

        res.on('data', (chunk: Buffer | string) => {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          totalBytes += buf.byteLength;
          if (totalBytes > MAX_PROXIED_RESPONSE_BYTES) {
            req.destroy(new Error('上游响应体超过大小限制'));
            return;
          }
          chunks.push(buf);
        });

        res.on('error', (err) => fail(err));

        res.on('end', () => {
          if (settled) return;
          settled = true;
          cleanup();

          let rawBuf = Buffer.concat(chunks);
          const encoding = String(res.headers['content-encoding'] || '')
            .trim()
            .toLowerCase();
          if (rawBuf.byteLength > 0 && encoding) {
            try {
              if (encoding === 'gzip' || encoding === 'x-gzip') {
                rawBuf = zlib.gunzipSync(rawBuf);
              } else if (encoding === 'deflate') {
                rawBuf = zlib.inflateSync(rawBuf);
              } else if (encoding === 'br') {
                rawBuf = zlib.brotliDecompressSync(rawBuf);
              }
            } catch {
              // Keep raw buffer if upstream misreported content-encoding
            }
          }

          const outHeaders = new Headers();
          for (const [key, val] of Object.entries(res.headers)) {
            const lower = key.toLowerCase();
            if (
              val === undefined ||
              lower === 'content-encoding' ||
              lower === 'content-length' ||
              lower === 'transfer-encoding'
            ) {
              continue;
            }
            if (Array.isArray(val)) {
              for (const item of val) outHeaders.append(key, item);
            } else {
              outHeaders.set(key, val);
            }
          }

          const status = res.statusCode || 502;
          const isNullBodyStatus = status === 101 || status === 204 || status === 205 || status === 304;
          resolve(
            new Response(isNullBodyStatus ? null : new Uint8Array(rawBuf), {
              status,
              statusText: res.statusMessage || '',
              headers: outHeaders,
            })
          );
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(Object.assign(new Error('Request timed out'), { code: 'ETIMEDOUT' }));
    });
    req.on('error', (err) => fail(err));

    if (bodyBuf !== undefined) {
      req.write(bodyBuf);
    }
    req.end();
  });
}

async function validatePublicHttpUrl(
  rawUrl: string,
  label: string,
  options?: { allowRemoteDnsViaProxy?: boolean }
): Promise<URL> {
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0 || rawUrl.length > 500) {
    throw new Error(`请输入有效的${label}。`);
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error(`${label}格式无效，请以 https:// 开头。`);
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`${label}仅支持 https:// 或 http:// 协议。`);
  }

  if (parsed.username || parsed.password) {
    throw new Error(`请勿在${label}中直接嵌入账号或密码，请使用专用输入框填写。`);
  }

  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    isCloudMetadataHost(host)
  ) {
    throw new Error('不允许连接本机或内网保留地址。');
  }

  if (net.isIP(host)) {
    if (isBlockedIp(host)) {
      throw new Error('不允许连接私有网络或保留 IP 地址。');
    }
  } else {
    try {
      const records = await dns.lookup(host, { all: true });
      if (!records.length || records.some((r) => isBlockedIp(r.address))) {
        throw new Error('该域名解析到受限内网地址，已拒绝连接。');
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('受限内网地址')) {
        throw err;
      }
      // When routing through an explicit proxy (e.g. socks5h://), allow the proxy to resolve overseas domains remotely
      if (!options?.allowRemoteDnsViaProxy) {
        throw new Error(`无法解析${label}对应的域名，请检查地址是否正确。`);
      }
    }
  }

  return parsed;
}

function parseCustomProvider(raw: unknown): CustomLlmProvider | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const protocol = obj.protocol;
  if (
    protocol !== 'openai-chat' &&
    protocol !== 'openai-responses' &&
    protocol !== 'anthropic-messages' &&
    protocol !== 'google-gemini'
  ) {
    throw new Error('不支持的 LLM 请求协议格式。');
  }
  const baseUrl = typeof obj.baseUrl === 'string' ? obj.baseUrl.trim() : '';
  const apiKey = typeof obj.apiKey === 'string' ? obj.apiKey.trim() : '';
  const model = typeof obj.model === 'string' ? obj.model.trim() : '';

  if (!baseUrl) throw new Error('请配置 LLM 接口地址（Base URL）。');
  if (!apiKey || apiKey.length > 500) throw new Error('请配置有效的 LLM API 密钥。');
  if (!model || model.length > 160 || /[\s\\?#]/.test(model) || model.includes('..')) {
    throw new Error('请配置有效的模型名称（Model ID）。');
  }

  const customHeaders = parseCustomHeaders(obj.customHeaders);
  const customRequestBody = parseCustomJsonObject(obj.customRequestBody, '自定义请求体');
  const proxyUrl =
    typeof obj.proxyUrl === 'string' && obj.proxyUrl.trim()
      ? obj.proxyUrl.trim()
      : null;

  return { protocol, baseUrl, apiKey, model, customHeaders, customRequestBody, proxyUrl };
}

function parseModelJson<T>(rawText: string): T {
  const trimmed = rawText.trim();
  const fencedMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fencedMatch ? fencedMatch[1].trim() : trimmed;

  try {
    return JSON.parse(candidate) as T;
  } catch {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start !== -1 && end > start) {
      try {
        return JSON.parse(candidate.slice(start, end + 1)) as T;
      } catch {
        // fall through
      }
    }
    throw new Error('模型返回内容不是有效的 JSON 结构，请尝试更换模型或检查接口协议是否匹配。');
  }
}

async function readUpstreamError(res: globalThis.Response): Promise<string> {
  const text = await res.text().catch(() => '');
  let detail = '';
  try {
    const parsed = JSON.parse(text);
    detail =
      parsed?.error?.message ||
      parsed?.message ||
      (typeof parsed?.error === 'string' ? parsed.error : '');
  } catch {
    detail = text.slice(0, 240);
  }
  const cleanDetail = String(detail || '').trim().slice(0, 240);
  if (res.status === 401 || res.status === 403) {
    return `提供商鉴权失败（HTTP ${res.status}），请检查 API Key 权限。${cleanDetail ? ` (${cleanDetail})` : ''}`;
  }
  if (res.status === 404) {
    return `接口路径或模型不存在（HTTP 404），请核对 Base URL、协议格式与模型名。${cleanDetail ? ` (${cleanDetail})` : ''}`;
  }
  if (res.status === 429) {
    return `提供商触发限流或配额不足（HTTP 429）。${cleanDetail ? ` (${cleanDetail})` : ''}`;
  }
  return `提供商返回错误（HTTP ${res.status}）${cleanDetail ? `：${cleanDetail}` : ''}`;
}

async function callCustomLlmForText(
  provider: CustomLlmProvider,
  systemInstruction: string,
  userPrompt: string
): Promise<string> {
  const validProxy = await validateProxyUrl(provider.proxyUrl);
  const validUrl = await validatePublicHttpUrl(provider.baseUrl, 'LLM 接口地址', {
    allowRemoteDnsViaProxy: Boolean(validProxy),
  });
  const cleanBase = validUrl.toString().replace(/\/+$/, '');

  // 1. OpenAI Chat Completions format
  if (provider.protocol === 'openai-chat') {
    const endpoint = cleanBase.endsWith('/chat/completions')
      ? cleanBase
      : `${cleanBase}/chat/completions`;

    const doFetch = (withJsonFormat: boolean) => {
      const baseBody: Record<string, unknown> = {
        model: provider.model,
        messages: [
          { role: 'system', content: systemInstruction },
          { role: 'user', content: userPrompt },
        ],
        ...(withJsonFormat ? { response_format: { type: 'json_object' } } : {}),
      };
      const mergedBody = deepMergeRequestBody(baseBody, provider.customRequestBody);
      return fetchLlmUpstream(
        endpoint,
        {
          method: 'POST',
          headers: mergeHeaders(
            {
              Authorization: `Bearer ${provider.apiKey}`,
              'Content-Type': 'application/json',
            },
            provider.customHeaders
          ),
          body: JSON.stringify(mergedBody),
        },
        validProxy
      );
    };

    let res = await doFetch(true);
    if (res.status === 400) {
      const errPreview = await res.clone().text().catch(() => '');
      if (/response_format|json_object/i.test(errPreview)) {
        res = await doFetch(false);
      }
    }

    if (res.status >= 300 && res.status < 400) {
      throw new Error('LLM 接口返回重定向，请填写最终 API 地址。');
    }
    if (!res.ok) {
      throw new Error(await readUpstreamError(res));
    }

    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string | Array<{ text?: string }> } }>;
    };
    const content = data?.choices?.[0]?.message?.content;
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
      return content.map((part) => part?.text || '').join('');
    }
    throw new Error('OpenAI Chat 响应中未包含文本内容。');
  }

  // 2. OpenAI Responses API format
  if (provider.protocol === 'openai-responses') {
    const endpoint = cleanBase.endsWith('/responses')
      ? cleanBase
      : `${cleanBase}/responses`;

    const doFetch = (withJsonFormat: boolean) => {
      const baseBody: Record<string, unknown> = {
        model: provider.model,
        instructions: systemInstruction,
        input: userPrompt,
        ...(withJsonFormat ? { text: { format: { type: 'json_object' } } } : {}),
      };
      const mergedBody = deepMergeRequestBody(baseBody, provider.customRequestBody);
      return fetchLlmUpstream(
        endpoint,
        {
          method: 'POST',
          headers: mergeHeaders(
            {
              Authorization: `Bearer ${provider.apiKey}`,
              'Content-Type': 'application/json',
            },
            provider.customHeaders
          ),
          body: JSON.stringify(mergedBody),
        },
        validProxy
      );
    };

    let res = await doFetch(true);
    if (res.status === 400) {
      const errPreview = await res.clone().text().catch(() => '');
      if (/format|json_object|text/i.test(errPreview)) {
        res = await doFetch(false);
      }
    }

    if (res.status >= 300 && res.status < 400) {
      throw new Error('LLM 接口返回重定向，请填写最终 API 地址。');
    }
    if (!res.ok) {
      throw new Error(await readUpstreamError(res));
    }

    const data = (await res.json()) as {
      output_text?: string;
      output?: Array<{
        type?: string;
        content?: Array<{ type?: string; text?: string }>;
      }>;
    };

    if (typeof data?.output_text === 'string' && data.output_text.trim()) {
      return data.output_text;
    }
    if (Array.isArray(data?.output)) {
      const chunks: string[] = [];
      for (const item of data.output) {
        if (Array.isArray(item?.content)) {
          for (const part of item.content) {
            if (typeof part?.text === 'string') chunks.push(part.text);
          }
        }
      }
      if (chunks.length > 0) return chunks.join('');
    }
    throw new Error('OpenAI Responses 响应中未包含输出文本。');
  }

  // 3. Anthropic Messages API format
  if (provider.protocol === 'anthropic-messages') {
    const endpoint = cleanBase.endsWith('/messages')
      ? cleanBase
      : `${cleanBase}/messages`;

    const baseBody: Record<string, unknown> = {
      model: provider.model,
      max_tokens: 4096,
      system: systemInstruction,
      messages: [{ role: 'user', content: userPrompt }],
    };
    const mergedBody = deepMergeRequestBody(baseBody, provider.customRequestBody);

    const res = await fetchLlmUpstream(
      endpoint,
      {
        method: 'POST',
        headers: mergeHeaders(
          {
            'x-api-key': provider.apiKey,
            'anthropic-version': '2023-06-01',
            'Content-Type': 'application/json',
          },
          provider.customHeaders
        ),
        body: JSON.stringify(mergedBody),
      },
      validProxy
    );

    if (res.status >= 300 && res.status < 400) {
      throw new Error('LLM 接口返回重定向，请填写最终 API 地址。');
    }
    if (!res.ok) {
      throw new Error(await readUpstreamError(res));
    }

    const data = (await res.json()) as {
      content?: Array<{ type?: string; text?: string }>;
    };
    const text = (data?.content || [])
      .filter((b) => b?.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text)
      .join('');
    if (!text.trim()) {
      throw new Error('Anthropic Messages 响应中未包含文本内容。');
    }
    return text;
  }

  // 4. Google Gemini REST API format (with automatic fallback for Gemma / models without JSON mode or systemInstruction)
  const modelSegment = provider.model.startsWith('models/')
    ? provider.model
    : `models/${encodeURIComponent(provider.model)}`;
  const endpoint = cleanBase.includes(':generateContent')
    ? cleanBase
    : `${cleanBase}/${modelSegment}:generateContent`;

  const doGeminiFetch = (withJsonMime: boolean, withSystemInst: boolean) => {
    const baseBody: Record<string, unknown> = {
      ...(withSystemInst
        ? { systemInstruction: { parts: [{ text: systemInstruction }] } }
        : {}),
      contents: [
        {
          role: 'user',
          parts: [
            {
              text: withSystemInst
                ? userPrompt
                : `${systemInstruction}\n\n${userPrompt}\n\nRespond strictly with valid JSON only.`,
            },
          ],
        },
      ],
      ...(withJsonMime
        ? { generationConfig: { responseMimeType: 'application/json' } }
        : {}),
    };
    const mergedBody = deepMergeRequestBody(baseBody, provider.customRequestBody);
    return fetchLlmUpstream(
      endpoint,
      {
        method: 'POST',
        headers: mergeHeaders(
          {
            'x-goog-api-key': provider.apiKey,
            'Content-Type': 'application/json',
          },
          provider.customHeaders
        ),
        body: JSON.stringify(mergedBody),
      },
      validProxy
    );
  };

  let withJsonMime = true;
  let withSystemInst = true;
  let res = await doGeminiFetch(withJsonMime, withSystemInst);
  if (res.status === 400) {
    const errPreview = await res.clone().text().catch(() => '');
    const retryNoJson = withJsonMime && /json mode|response_mime_type|responseMimeType/i.test(errPreview);
    const retryNoSys = withSystemInst && /developer instruction|system.?instruction/i.test(errPreview);
    if (retryNoJson || retryNoSys) {
      if (retryNoJson) withJsonMime = false;
      if (retryNoSys) withSystemInst = false;
      res = await doGeminiFetch(withJsonMime, withSystemInst);
    }
  }

  if (res.status >= 300 && res.status < 400) {
    throw new Error('Gemini 接口返回重定向，请填写最终 API 地址。');
  }
  if (!res.ok) {
    throw new Error(await readUpstreamError(res));
  }

  const data = (await res.json()) as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string }> };
    }>;
  };
  const text = (data?.candidates?.[0]?.content?.parts || [])
    .map((p) => p?.text || '')
    .join('');
  if (!text.trim()) {
    throw new Error('Google Gemini 响应中未包含文本内容。');
  }
  return text;
}

interface FetchedModelOption {
  id: string;
  label?: string;
  ownedBy?: string;
}

function normalizeAndSortModels(
  items: FetchedModelOption[],
  prioritizeGoogleGenAi = false
): FetchedModelOption[] {
  const dedup = new Map<string, FetchedModelOption>();
  for (const item of items) {
    const id = String(item.id || '').trim();
    if (!id) continue;
    if (!dedup.has(id)) {
      dedup.set(id, {
        id,
        ...(item.label && item.label.trim() && item.label.trim() !== id
          ? { label: item.label.trim() }
          : {}),
        ...(item.ownedBy && item.ownedBy.trim() ? { ownedBy: item.ownedBy.trim() } : {}),
      });
    }
  }
  const list = Array.from(dedup.values());
  if (prioritizeGoogleGenAi) {
    const rank = (id: string): number => {
      const lower = id.toLowerCase();
      if (lower.startsWith('gemma-4')) return 0;
      if (lower.startsWith('gemini-4')) return 1;
      if (lower.startsWith('gemini-3')) return 2;
      if (lower.startsWith('gemini-2.5')) return 3;
      if (lower.startsWith('gemma-3')) return 4;
      if (lower.startsWith('gemini-')) return 5;
      if (lower.startsWith('gemma-')) return 6;
      return 7;
    };
    list.sort((a, b) => {
      const diff = rank(a.id) - rank(b.id);
      return diff !== 0 ? diff : a.id.localeCompare(b.id);
    });
  } else {
    list.sort((a, b) => a.id.localeCompare(b.id));
  }
  return list.slice(0, 500);
}

async function fetchGeminiModelList(
  baseUrl: string,
  apiKey: string,
  extraHeaders?: Record<string, string>,
  proxyUrl?: URL | null
): Promise<FetchedModelOption[]> {
  const cleanBase = baseUrl
    .replace(/\/+$/, '')
    .replace(/\/models\/[^/]+:generateContent$/i, '');
  const modelsEndpoint = cleanBase.endsWith('/models') ? cleanBase : `${cleanBase}/models`;

  const collected: FetchedModelOption[] = [];
  let pageToken = '';

  for (let page = 0; page < 3; page++) {
    const reqUrl = new URL(modelsEndpoint);
    reqUrl.searchParams.set('pageSize', '200');
    if (pageToken) {
      reqUrl.searchParams.set('pageToken', pageToken);
    }

    const res = await fetchLlmUpstream(
      reqUrl.toString(),
      {
        method: 'GET',
        headers: mergeHeaders(
          {
            'x-goog-api-key': apiKey,
            Accept: 'application/json',
          },
          extraHeaders
        ),
      },
      proxyUrl
    );

    if (res.status >= 300 && res.status < 400) {
      throw new Error('模型列表接口返回重定向，请填写最终 API 地址。');
    }
    if (!res.ok) {
      throw new Error(await readUpstreamError(res));
    }

    const data = (await res.json()) as {
      models?: Array<{
        name?: string;
        displayName?: string;
        supportedGenerationMethods?: string[];
      }>;
      data?: Array<{ id?: string; display_name?: string; owned_by?: string }>;
      nextPageToken?: string;
    };

    if (Array.isArray(data?.models)) {
      for (const m of data.models) {
        const methods = m?.supportedGenerationMethods;
        if (
          Array.isArray(methods) &&
          methods.length > 0 &&
          !methods.includes('generateContent')
        ) {
          continue;
        }
        const rawName = String(m?.name || '').trim();
        if (!rawName) continue;
        const cleanId = rawName.replace(/^models\//i, '');
        collected.push({
          id: cleanId,
          label: typeof m?.displayName === 'string' ? m.displayName : undefined,
        });
      }
      if (data.nextPageToken && typeof data.nextPageToken === 'string') {
        pageToken = data.nextPageToken;
        continue;
      }
      break;
    }

    // Fallback for proxies returning OpenAI-style { data: [...] }
    if (Array.isArray(data?.data)) {
      for (const item of data.data) {
        if (item?.id) {
          collected.push({
            id: String(item.id),
            label: typeof item.display_name === 'string' ? item.display_name : undefined,
            ownedBy: typeof item.owned_by === 'string' ? item.owned_by : undefined,
          });
        }
      }
    }
    break;
  }

  return normalizeAndSortModels(collected, true);
}

async function fetchModelsForCustomProvider(raw: unknown): Promise<FetchedModelOption[]> {
  if (!raw || typeof raw !== 'object') {
    throw new Error('缺少提供商配置参数。');
  }
  const obj = raw as Record<string, unknown>;
  const protocol = obj.protocol;
  if (
    protocol !== 'openai-chat' &&
    protocol !== 'openai-responses' &&
    protocol !== 'anthropic-messages' &&
    protocol !== 'google-gemini'
  ) {
    throw new Error('不支持的 LLM 请求协议格式。');
  }

  const baseUrl = typeof obj.baseUrl === 'string' ? obj.baseUrl.trim() : '';
  const apiKey = typeof obj.apiKey === 'string' ? obj.apiKey.trim() : '';
  if (!baseUrl) {
    throw new Error('请先填写接口地址（Base URL）。');
  }
  if (!apiKey) {
    throw new Error('请先填写提供商密钥（API Key）。');
  }

  const customHeaders = parseCustomHeaders(obj.customHeaders);
  const validProxy = await validateProxyUrl(obj.proxyUrl);
  const validUrl = await validatePublicHttpUrl(baseUrl, 'LLM 接口地址', {
    allowRemoteDnsViaProxy: Boolean(validProxy),
  });
  const cleanBase = validUrl.toString().replace(/\/+$/, '');

  if (protocol === 'google-gemini') {
    return fetchGeminiModelList(cleanBase, apiKey, customHeaders || undefined, validProxy);
  }

  const fetchJsonList = async (url: string, headers: Record<string, string>) => {
    const res = await fetchLlmUpstream(
      url,
      {
        method: 'GET',
        headers: mergeHeaders(
          {
            Accept: 'application/json',
            ...headers,
          },
          customHeaders
        ),
      },
      validProxy
    );
    return res;
  };

  if (protocol === 'anthropic-messages') {
    const root = cleanBase.replace(/\/messages$/i, '');
    const primaryUrl = root.endsWith('/models')
      ? `${root}?limit=100`
      : `${root}/models?limit=100`;
    const headers = {
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    };
    let res = await fetchJsonList(primaryUrl, headers);
    if (res.status === 404 && !/\/v\d/i.test(root)) {
      res = await fetchJsonList(`${root}/v1/models?limit=100`, headers);
    }
    if (res.status >= 300 && res.status < 400) {
      throw new Error('模型列表接口返回重定向，请填写最终 API 地址。');
    }
    if (!res.ok) {
      throw new Error(await readUpstreamError(res));
    }
    const payload = (await res.json()) as {
      data?: Array<{ id?: string; display_name?: string }>;
      models?: Array<{ id?: string; name?: string; displayName?: string }>;
    };
    const items: FetchedModelOption[] = [];
    if (Array.isArray(payload?.data)) {
      for (const m of payload.data) {
        if (m?.id) {
          items.push({
            id: String(m.id),
            label: typeof m.display_name === 'string' ? m.display_name : undefined,
          });
        }
      }
    } else if (Array.isArray(payload?.models)) {
      for (const m of payload.models) {
        const id = String(m?.id || m?.name || '').replace(/^models\//i, '');
        if (id) {
          items.push({
            id,
            label: typeof m?.displayName === 'string' ? m.displayName : undefined,
          });
        }
      }
    }
    return normalizeAndSortModels(items, false);
  }

  // OpenAI Chat & OpenAI Responses compatible /models endpoint
  const root = cleanBase
    .replace(/\/chat\/completions$/i, '')
    .replace(/\/responses$/i, '');
  const primaryUrl = root.endsWith('/models') ? root : `${root}/models`;
  const headers = {
    Authorization: `Bearer ${apiKey}`,
  };
  let res = await fetchJsonList(primaryUrl, headers);
  if (res.status === 404 && !/\/v\d/i.test(root)) {
    res = await fetchJsonList(`${root}/v1/models`, headers);
  }
  if (res.status >= 300 && res.status < 400) {
    throw new Error('模型列表接口返回重定向，请填写最终 API 地址。');
  }
  if (!res.ok) {
    throw new Error(await readUpstreamError(res));
  }
  const payload = (await res.json()) as {
    data?: Array<{ id?: string; name?: string; owned_by?: string }>;
    models?: Array<{ id?: string; name?: string; displayName?: string }>;
  };
  const items: FetchedModelOption[] = [];
  if (Array.isArray(payload?.data)) {
    for (const m of payload.data) {
      const id = String(m?.id || m?.name || '').trim();
      if (id) {
        items.push({
          id,
          ownedBy: typeof m?.owned_by === 'string' ? m.owned_by : undefined,
        });
      }
    }
  } else if (Array.isArray(payload?.models)) {
    for (const m of payload.models) {
      const id = String(m?.id || m?.name || '').replace(/^models\//i, '').trim();
      if (id) {
        items.push({
          id,
          label: typeof m?.displayName === 'string' ? m.displayName : undefined,
        });
      }
    }
  }
  return normalizeAndSortModels(items, false);
}

function sanitizeRemotePath(rawPath: string): string {
  const trimmed = (rawPath || 'folio-bilingual-sync.json').trim();
  const segments = trimmed
    .split('/')
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s !== '.' && s !== '..');

  if (segments.length === 0) {
    return 'folio-bilingual-sync.json';
  }
  for (const seg of segments) {
    if (!/^[a-zA-Z0-9._\-\u4e00-\u9fff]+$/.test(seg) || seg.length > 120) {
      throw new Error('远端文件路径包含不支持的字符。');
    }
  }
  return segments.join('/');
}

function ensureDirectoryTrailingSlash(url: URL): URL {
  const next = new URL(url.toString());
  if (!next.pathname.endsWith('/')) {
    next.pathname = `${next.pathname}/`;
  }
  return next;
}

function buildTargetWebDavUrl(baseUrl: URL, remotePath: string): URL {
  const dirBase = ensureDirectoryTrailingSlash(baseUrl);
  const encodedPath = remotePath
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  return new URL(encodedPath, dirBase);
}

function buildBasicAuthHeader(username: string, password: string): string {
  const token = Buffer.from(`${username}:${password}`, 'utf8').toString('base64');
  return `Basic ${token}`;
}

const WEBDAV_REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308]);

function canForwardAuthOnRedirect(initialUrl: URL, nextUrl: URL): boolean {
  if (nextUrl.origin === initialUrl.origin) return true;
  // Allow HTTP -> HTTPS upgrade on the exact same host with standard ports
  if (
    initialUrl.protocol === 'http:' &&
    nextUrl.protocol === 'https:' &&
    initialUrl.hostname.toLowerCase() === nextUrl.hostname.toLowerCase() &&
    (!initialUrl.port || initialUrl.port === '80') &&
    (!nextUrl.port || nextUrl.port === '443')
  ) {
    return true;
  }
  return false;
}

function formatWebDavNetworkError(error: unknown, targetUrl: URL, hop: number): Error {
  const errObj = error as {
    name?: string;
    message?: string;
    code?: string;
    cause?: {
      code?: string;
      message?: string;
      name?: string;
      errors?: Array<{ code?: string; message?: string }>;
    };
  };

  const cause = errObj?.cause;
  const nestedError = Array.isArray(cause?.errors) ? cause.errors[0] : undefined;
  const code = String(cause?.code || nestedError?.code || errObj?.code || '').trim();
  const rawDetail = String(
    cause?.message || nestedError?.message || errObj?.message || ''
  ).trim();
  const hostLabel = `${targetUrl.protocol}//${targetUrl.host}`;
  const hopPrefix = hop > 0 ? `重定向目标 ${hostLabel}` : hostLabel;

  if (
    errObj?.name === 'TimeoutError' ||
    code === 'UND_ERR_CONNECT_TIMEOUT' ||
    code === 'ETIMEDOUT'
  ) {
    return new Error(`连接 WebDAV 服务器超时（${hopPrefix}），请检查地址、端口或网络连通性。`);
  }
  if (code === 'ECONNREFUSED') {
    return new Error(
      `WebDAV 服务器拒绝连接（${hopPrefix}），可能是服务未启动、端口有误，或目标站点限制了当前后端所在地区/云端 IP 访问。`
    );
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    return new Error(`无法解析 WebDAV 域名（${targetUrl.hostname}），请检查服务器地址是否正确。`);
  }
  if (
    code === 'DEPTH_ZERO_SELF_SIGNED_CERT' ||
    code === 'SELF_SIGNED_CERT_IN_CHAIN' ||
    code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' ||
    code === 'CERT_HAS_EXPIRED' ||
    code === 'ERR_TLS_CERT_ALTNAME_INVALID' ||
    /certificate|self.?signed/i.test(rawDetail)
  ) {
    return new Error(
      `WebDAV 服务器 HTTPS 证书校验失败（${hopPrefix}，${code || 'SSL_CERT_ERROR'}），请检查 SSL 证书是否有效且与域名匹配。`
    );
  }
  if (
    code === 'ERR_SSL_WRONG_VERSION_NUMBER' ||
    code === 'ERR_SSL_PACKET_LENGTH_TOO_LONG' ||
    /wrong version number|ssl routines/i.test(rawDetail)
  ) {
    return new Error(
      `HTTPS/TLS 握手失败（${hopPrefix}），该端口可能为 HTTP 服务或未正确配置 SSL。`
    );
  }
  if (code === 'ECONNRESET' || code === 'UND_ERR_SOCKET' || code === 'EPIPE') {
    return new Error(
      `与 WebDAV 服务器的连接被中断（${hopPrefix}，${code}），可能是服务端或代理拦截了 WebDAV 请求方法。`
    );
  }
  if (code === 'ENETUNREACH' || code === 'EHOSTUNREACH') {
    return new Error(`无法路由至 WebDAV 服务器（${hopPrefix}，${code}），请检查网络或防火墙配置。`);
  }

  const safeDetail = (code || rawDetail || '未知网络错误').slice(0, 120);
  return new Error(`连接 WebDAV 服务器失败（${hopPrefix}：${safeDetail}）。`);
}

async function fetchWebDavWithSafeRedirects(
  initialUrl: URL,
  options: {
    method: string;
    headers: Record<string, string>;
    body?: string;
    maxRedirects?: number;
  }
): Promise<{ response: globalThis.Response; finalUrl: URL }> {
  const maxRedirects = options.maxRedirects ?? 5;
  let currentUrl = new URL(initialUrl.toString());
  let currentMethod = options.method;
  let currentBody = options.body;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const headers: Record<string, string> = {
      'User-Agent': 'FolioBilingual-WebDAV/1.0',
      ...options.headers,
    };
    if (!canForwardAuthOnRedirect(initialUrl, currentUrl)) {
      delete headers.Authorization;
      delete headers.authorization;
    }

    const doSingleFetch = (extraHeaders?: Record<string, string>) =>
      fetch(currentUrl.toString(), {
        method: currentMethod,
        headers: extraHeaders ? { ...headers, ...extraHeaders } : headers,
        body: currentMethod === 'GET' || currentMethod === 'HEAD' ? undefined : currentBody,
        redirect: 'manual',
        signal: AbortSignal.timeout(20000),
      });

    let response: globalThis.Response;
    try {
      response = await doSingleFetch();
    } catch (firstErr) {
      const causeCode = String(
        (firstErr as { cause?: { code?: string } })?.cause?.code || ''
      );
      // Retry once with Connection: close when upstream closes a keep-alive socket after redirect
      if (causeCode === 'UND_ERR_SOCKET' || causeCode === 'ECONNRESET') {
        try {
          response = await doSingleFetch({ Connection: 'close' });
        } catch (retryErr) {
          throw formatWebDavNetworkError(retryErr, currentUrl, hop);
        }
      } else {
        throw formatWebDavNetworkError(firstErr, currentUrl, hop);
      }
    }

    if (!WEBDAV_REDIRECT_STATUS_CODES.has(response.status)) {
      return { response, finalUrl: currentUrl };
    }

    const location = (response.headers.get('location') || '').trim();
    // Always cancel/drain redirect response body before following next hop to prevent socket resets
    await response.body?.cancel().catch(() => {});

    if (!location) {
      return { response, finalUrl: currentUrl };
    }

    if (hop === maxRedirects) {
      throw new Error('WebDAV 服务器重定向次数过多，请检查填写的目录地址是否正确。');
    }

    let resolvedNext: URL;
    try {
      resolvedNext = new URL(location, currentUrl);
    } catch {
      throw new Error('WebDAV 服务器返回了无效的重定向地址。');
    }

    // Block HTTPS -> HTTP protocol downgrade to protect credentials and sync payloads
    if (currentUrl.protocol === 'https:' && resolvedNext.protocol === 'http:') {
      throw new Error('WebDAV 服务器尝试从 HTTPS 降级重定向至 HTTP，已拒绝连接。');
    }

    // Re-validate every redirect hop against private, loopback, and metadata addresses
    const validatedNext = await validatePublicHttpUrl(
      resolvedNext.toString(),
      'WebDAV 重定向地址'
    );

    if (response.status === 303 && currentMethod !== 'GET' && currentMethod !== 'HEAD') {
      currentMethod = 'GET';
      currentBody = undefined;
    }

    currentUrl = validatedNext;
  }

  throw new Error('WebDAV 服务器重定向次数过多，请检查填写的目录地址是否正确。');
}

async function createServer() {
  const app = express();
  app.use(express.json({ limit: '6mb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true });
  });

  // 0a. Fetch available models (supports both built-in Gemini key and custom LLM providers)
  app.post('/api/llm/models', async (req: Request, res: Response) => {
    try {
      if (req.body?.customProvider) {
        const models = await fetchModelsForCustomProvider(req.body.customProvider);
        if (models.length === 0) {
          res.status(400).json({ error: '接口返回了空的模型列表，你可以直接在输入框中手动填写模型名称。' });
          return;
        }
        res.json({ models });
        return;
      }

      const apiKey = process.env.GEMINI_API_KEY;
      if (!apiKey) {
        res.status(400).json({
          error: 'GEMINI_API_KEY 未配置，无法拉取内置模型列表；请检查环境变量或切换至自定义提供商。',
        });
        return;
      }
      const models = await fetchGeminiModelList(
        'https://generativelanguage.googleapis.com/v1beta',
        apiKey,
        { 'User-Agent': 'aistudio-build' }
      );
      if (models.length === 0) {
        res.status(400).json({ error: '未拉取到可用内置模型，你也可以直接在输入框中手动填写模型名称。' });
        return;
      }
      res.json({ models });
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : '拉取模型列表失败，你也可以直接在输入框中手动填写模型名称。';
      res.status(400).json({ error: message });
    }
  });

  // 0b. LLM connectivity test (supports both custom provider and built-in engine)
  app.post('/api/llm/test', async (req: Request, res: Response) => {
    try {
      const started = Date.now();
      if (req.body?.customProvider) {
        const provider = parseCustomProvider(req.body.customProvider);
        if (!provider) {
          res.status(400).json({ error: '缺少自定义 LLM 配置参数。' });
          return;
        }
        const raw = await callCustomLlmForText(
          provider,
          'You are a bilingual dictionary test endpoint. Respond strictly with a JSON object containing only {"translation": "<Chinese translation>"} and nothing else.',
          'Translate the English word "serendipity" into Simplified Chinese and return valid JSON: {"translation": "..."}'
        );
        const parsed = parseModelJson<{ translation?: string }>(raw);
        const sample = String(parsed?.translation || '').trim() || '连接正常';
        res.json({
          ok: true,
          latencyMs: Date.now() - started,
          sample: sample.slice(0, 80),
        });
        return;
      }

      const targetModel = parseBuiltinModel(req.body?.builtinModel);
      const builtinOverrides = parseCustomJsonObject(
        req.body?.builtinRequestConfig,
        '内置模型请求参数'
      );
      const parsed = await callBuiltinGeminiJson<{ translation?: string }>({
        model: targetModel,
        systemInstruction:
          'You are a bilingual dictionary test endpoint. Respond strictly with a JSON object containing only {"translation": "<Chinese translation>"} and nothing else.',
        prompt:
          'Translate the English word "serendipity" into Simplified Chinese and return valid JSON: {"translation": "..."}',
        configOverrides: builtinOverrides,
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            translation: { type: Type.STRING },
          },
          required: ['translation'],
        },
      });
      const sample = String(parsed?.translation || '').trim() || '连接正常';
      res.json({
        ok: true,
        model: targetModel,
        latencyMs: Date.now() - started,
        sample: sample.slice(0, 80),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'LLM 连接测试失败。';
      res.status(400).json({ error: message });
    }
  });

  // 0. Authoritative Bilingual Dictionary Lookup (no LLM invocation)
  interface ServerDictionarySense {
    pos: string;
    definitions: Array<{
      zh?: string;
      en?: string;
      exampleEn?: string;
      exampleZh?: string;
    }>;
  }

  type ServerWordMorphologyType = 'base' | 'inflection' | 'independent_derived';

  interface ServerLemmaPreview {
    word: string;
    phonetic?: string;
    partOfSpeech?: string;
    translation?: string;
    wordForms: Array<{ label: string; value: string }>;
  }

  interface ServerDictionaryEntry {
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
    source: 'dictionary';
    sourceName: string;
    senses: ServerDictionarySense[];
    examTags: string[];
    wordForms: Array<{ label: string; value: string }>;
    synonyms: string[];
    lemma?: string;
    morphologyType?: ServerWordMorphologyType;
    inflectionRelation?: string;
    lemmaPreview?: ServerLemmaPreview;
  }

  const DICTIONARY_CACHE_MAX = 800;
  const DICTIONARY_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
  const dictionaryCache = new Map<
    string,
    { expiresAt: number; found: boolean; entry: ServerDictionaryEntry | null }
  >();

  const ALLOWED_AUDIO_HOSTS = new Set([
    'api.dictionaryapi.dev',
    'dict.youdao.com',
    'ssl.gstatic.com',
  ]);

  function sanitizeDictionaryText(raw: unknown): string {
    if (typeof raw !== 'string') return '';
    return raw
      .replace(/<[^>]*>/g, '')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/gi, "'")
      .replace(/\s+/g, ' ')
      .trim();
  }

  function formatIpa(raw: unknown): string {
    const cleaned = sanitizeDictionaryText(raw).replace(/^\/+|\/+$/g, '').trim();
    return cleaned ? `/${cleaned}/` : '';
  }

  function validateAllowedAudioUrl(raw: unknown): string | undefined {
    if (typeof raw !== 'string' || !raw.trim()) return undefined;
    try {
      const normalized = raw.trim().startsWith('//') ? `https:${raw.trim()}` : raw.trim();
      const parsed = new URL(normalized);
      if (parsed.protocol !== 'https:') return undefined;
      if (!ALLOWED_AUDIO_HOSTS.has(parsed.hostname.toLowerCase())) return undefined;
      return parsed.toString();
    } catch {
      return undefined;
    }
  }

  function normalizePosLabel(raw: string): string {
    const lower = raw.trim().toLowerCase().replace(/\.$/, '');
    const map: Record<string, string> = {
      n: 'n.',
      noun: 'n.',
      v: 'v.',
      vi: 'vi.',
      vt: 'vt.',
      verb: 'v.',
      adj: 'adj.',
      adjective: 'adj.',
      adv: 'adv.',
      adverb: 'adv.',
      prep: 'prep.',
      preposition: 'prep.',
      conj: 'conj.',
      conjunction: 'conj.',
      pron: 'pron.',
      pronoun: 'pron.',
      det: 'det.',
      determiner: 'det.',
      art: 'art.',
      article: 'art.',
      interj: 'interj.',
      interjection: 'interj.',
      aux: 'aux.',
      num: 'num.',
      abbr: 'abbr.',
    };
    return map[lower] || (raw.trim() || '');
  }

  function normalizePosBucket(pos: string): string {
    const norm = normalizePosLabel(pos);
    if (norm === 'vi.' || norm === 'vt.') return 'v.';
    return norm;
  }

  function normalizeEnglishHeadwordInput(raw: string): string {
    const normalized = raw
      .replace(/[\u2018\u2019]/g, "'")
      .replace(/[\u2010-\u2015]/g, '-')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^[^a-zA-Z]+|[^a-zA-Z]+$/g, '');
    return normalized;
  }

  function isQueryableEnglishDictionaryTerm(term: string): boolean {
    if (!term || term.length > 64) return false;
    // Allow 1-2 word English headwords (including hyphens / apostrophes), block URL/control characters
    if (!/^[a-zA-Z][a-zA-Z'-]*(?:\s+[a-zA-Z][a-zA-Z'-]*)?$/.test(term)) {
      return false;
    }
    return true;
  }

  function extractReturnPhrase(raw: unknown): string {
    if (typeof raw === 'string') return sanitizeDictionaryText(raw);
    if (raw && typeof raw === 'object') {
      const obj = raw as Record<string, any>;
      if (typeof obj?.l?.i === 'string') return sanitizeDictionaryText(obj.l.i);
      if (Array.isArray(obj?.l?.i) && typeof obj.l.i[0] === 'string') {
        return sanitizeDictionaryText(obj.l.i[0]);
      }
    }
    return '';
  }

  function isSameDictionaryWord(candidate: string, expected: string): boolean {
    const a = candidate.trim().toLowerCase();
    const b = expected.trim().toLowerCase();
    return Boolean(a) && a === b;
  }

  function parseLeadingPosAndTran(line: string): { pos: string; tran: string } {
    const cleaned = sanitizeDictionaryText(line);
    const match = cleaned.match(
      /^(n|v|vi|vt|adj|adv|prep|conj|pron|det|art|interj|aux|num|abbr|pl)\.\s*(.+)$/i
    );
    if (match) {
      return {
        pos: normalizePosLabel(match[1]),
        tran: match[2].trim(),
      };
    }
    return { pos: '', tran: cleaned };
  }

  function extractYoudaoEcWord(youdao: Record<string, any> | null): Record<string, any> | null {
    const raw = youdao?.ec?.word;
    if (!raw) return null;
    if (Array.isArray(raw)) return raw[0] && typeof raw[0] === 'object' ? raw[0] : null;
    return typeof raw === 'object' ? raw : null;
  }

  function extractYoudaoEcTrs(ecWord: Record<string, any> | null): Array<{ pos: string; tran: string }> {
    const results: Array<{ pos: string; tran: string }> = [];
    if (!ecWord || !Array.isArray(ecWord.trs)) return results;

    for (const item of ecWord.trs) {
      // v4 shape: { pos: "n.", tran: "..." }
      if (typeof item?.tran === 'string' && item.tran.trim()) {
        results.push({
          pos: normalizePosLabel(sanitizeDictionaryText(item.pos)),
          tran: sanitizeDictionaryText(item.tran),
        });
        continue;
      }
      // v1 shape: { tr: [{ l: { i: ["n. 询问，打听..."] } }] }
      if (Array.isArray(item?.tr)) {
        for (const sub of item.tr) {
          const texts: unknown[] = Array.isArray(sub?.l?.i)
            ? sub.l.i
            : typeof sub?.l?.i === 'string'
            ? [sub.l.i]
            : [];
          for (const rawLine of texts) {
            if (typeof rawLine !== 'string' || !rawLine.trim()) continue;
            const parsed = parseLeadingPosAndTran(rawLine);
            if (parsed.tran) results.push(parsed);
          }
        }
      }
    }
    return results;
  }

  function validateYoudaoPayloadMatchesTerm(
    data: Record<string, any> | null,
    expectedTerm: string
  ): Record<string, any> | null {
    if (!data || typeof data !== 'object') return null;
    const ecWord = extractYoudaoEcWord(data);
    const simpleWord = Array.isArray(data?.simple?.word) ? data.simple.word[0] : null;

    const candidates = [
      sanitizeDictionaryText(data?.simple?.query),
      sanitizeDictionaryText(data?.input),
      extractReturnPhrase(simpleWord?.['return-phrase']),
      extractReturnPhrase(ecWord?.['return-phrase']),
    ].filter(Boolean);

    // Reject the entire payload if Youdao returned an unrelated / poisoned headword (e.g. dartitis / CSIRO)
    if (candidates.length === 0) return null;
    const allMatchOrEmpty = candidates.every((c) => isSameDictionaryWord(c, expectedTerm));
    if (!allMatchOrEmpty) {
      return null;
    }
    return data;
  }

  async function fetchYoudaoAuthoritative(term: string): Promise<Record<string, any> | null> {
    const lower = term.toLowerCase();
    const url = `https://dict.youdao.com/jsonapi?q=${encodeURIComponent(lower)}`;
    const res = await fetch(url, {
      signal: AbortSignal.timeout(4500),
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; FolioBilingual/1.0)',
        Accept: 'application/json',
      },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as Record<string, any>;
    return validateYoudaoPayloadMatchesTerm(data, lower);
  }

  async function fetchYoudaoSuggestFallback(
    term: string
  ): Promise<Array<{ pos: string; tran: string }> | null> {
    const lower = term.toLowerCase();
    const url = `https://dict.youdao.com/suggest?num=5&doctype=json&q=${encodeURIComponent(lower)}`;
    const res = await fetch(url, {
      signal: AbortSignal.timeout(3500),
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; FolioBilingual/1.0)',
        Accept: 'application/json',
      },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      data?: { entries?: Array<{ entry?: string; explain?: string }> };
    };
    const match = (data?.data?.entries || []).find(
      (e) => typeof e?.entry === 'string' && isSameDictionaryWord(e.entry, lower)
    );
    if (!match?.explain) return null;

    // Split multi-POS explain strings like "v. 跑，奔跑；n. 跑步，赛跑"
    const segments = sanitizeDictionaryText(match.explain)
      .split(/(?=(?:^|[；;]\s*)(?:n|v|vi|vt|adj|adv|prep|conj|pron|det|art|interj|aux|num|abbr)\.\s)/i)
      .map((s) => s.replace(/^[；;\s]+/, '').trim())
      .filter(Boolean);

    const parsed = segments
      .map((seg) => parseLeadingPosAndTran(seg))
      .filter((item) => Boolean(item.tran));
    return parsed.length > 0 ? parsed : null;
  }

  async function fetchFreeDictionaryAuthoritative(term: string): Promise<any[] | null> {
    // Free Dictionary API works best on single headwords
    if (term.includes(' ')) return null;
    const lower = term.toLowerCase();
    const url = `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(lower)}`;
    const res = await fetch(url, {
      signal: AbortSignal.timeout(4500),
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; FolioBilingual/1.0)',
        Accept: 'application/json',
      },
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (!Array.isArray(data) || data.length === 0) return null;
    const exactMatches = data.filter(
      (entry) => typeof entry?.word === 'string' && isSameDictionaryWord(entry.word, lower)
    );
    return exactMatches.length > 0 ? exactMatches : null;
  }

  function buildAuthoritativeEntry(
    queryTerm: string,
    youdao: Record<string, any> | null,
    freeDict: any[] | null,
    suggestTrs?: Array<{ pos: string; tran: string }> | null
  ): ServerDictionaryEntry | null {
    const verifiedYoudao = validateYoudaoPayloadMatchesTerm(youdao, queryTerm);
    const ecWord = extractYoudaoEcWord(verifiedYoudao);
    const simpleWord = Array.isArray(verifiedYoudao?.simple?.word)
      ? verifiedYoudao.simple.word[0]
      : null;

    const extractedTrs = extractYoudaoEcTrs(ecWord);
    const ecTrs = extractedTrs.length > 0 ? extractedTrs : suggestTrs || [];

    const freeEntry =
      (freeDict || []).find(
        (item) => typeof item?.word === 'string' && isSameDictionaryWord(item.word, queryTerm)
      ) || null;

    const hasYoudaoEc = ecTrs.length > 0;
    const hasFreeMeanings = Array.isArray(freeEntry?.meanings) && freeEntry.meanings.length > 0;

    if (!hasYoudaoEc && !hasFreeMeanings) {
      return null;
    }

    // Strict headword guard: NEVER return an unrelated word
    const candidateHeadwords = [
      extractReturnPhrase(ecWord?.['return-phrase']),
      extractReturnPhrase(simpleWord?.['return-phrase']),
      sanitizeDictionaryText(freeEntry?.word),
    ];
    const matchedHeadword = candidateHeadwords.find((c) => isSameDictionaryWord(c, queryTerm));
    const headword = matchedHeadword || queryTerm.toLowerCase();

    const isProperNameOnlyTr = (rawPos: string, rawTran: string): boolean => {
      if (ecTrs.length <= 1) return false;
      if (!rawPos && /^【名】/.test(rawTran)) return true;
      if (/^[（(][A-Za-z][A-Za-z\s'-]*[）)][^；;]*人名/.test(rawTran)) return true;
      return false;
    };

    // Morphology & lemma analysis:
    // Distinguish base words ("run"), pure inflections ("inquiries", "went"),
    // and lexicalized independent entries that are ALSO inflections ("embarrassed", "licensed", "running").
    const INFLECTION_REF_RE =
      /([a-zA-Z][a-zA-Z'-]{1,30})\s*的?\s*(过去式和过去分词|过去分词和过去式|过去式|过去分词|现在分词|第三人称单数|复数|比较级|最高级)(?:形式)?/g;

    let explicitLemma = '';
    const inflectionRelations: string[] = [];
    let independentSenseCount = 0;
    let inflectionSenseCount = 0;

    for (const tr of ecTrs) {
      const rawPos = sanitizeDictionaryText(tr?.pos);
      const rawTran = sanitizeDictionaryText(tr?.tran);
      if (!rawTran || isProperNameOnlyTr(rawPos, rawTran)) continue;

      let matchedInflection = false;
      for (const m of rawTran.matchAll(INFLECTION_REF_RE)) {
        const refWord = (m[1] || '').trim();
        const rawRel = (m[2] || '').trim();
        if (!refWord || refWord.toLowerCase() === headword.toLowerCase()) continue;
        matchedInflection = true;
        if (!explicitLemma) explicitLemma = refWord;
        if (refWord.toLowerCase() === explicitLemma.toLowerCase()) {
          const normalizedRel =
            rawRel === '过去分词和过去式' ? '过去式和过去分词' : rawRel;
          if (!inflectionRelations.includes(normalizedRel)) {
            inflectionRelations.push(normalizedRel);
          }
        }
      }

      if (matchedInflection) {
        inflectionSenseCount += 1;
      } else {
        independentSenseCount += 1;
      }
    }

    const rawPrototype = sanitizeDictionaryText(ecWord?.prototype);
    const validPrototype =
      rawPrototype &&
      isQueryableEnglishDictionaryTerm(rawPrototype) &&
      rawPrototype.toLowerCase() !== headword.toLowerCase()
        ? rawPrototype
        : '';

    // Prefer explicit lemma parsed from definitions (fixes upstream prototype quirks like went -> wend)
    const lemma = explicitLemma || validPrototype || undefined;
    const inflectionRelation =
      inflectionRelations.length > 0 ? inflectionRelations.join(' / ') : undefined;

    let morphologyType: ServerWordMorphologyType = 'base';
    if (lemma && lemma.toLowerCase() !== headword.toLowerCase()) {
      if (independentSenseCount > 0) {
        morphologyType = 'independent_derived';
      } else if (inflectionSenseCount > 0 || validPrototype) {
        morphologyType = 'inflection';
      }
    }

    // Phonetics (UK / US)
    let phoneticUk = formatIpa(ecWord?.ukphone || simpleWord?.ukphone);
    let phoneticUs = formatIpa(ecWord?.usphone || simpleWord?.usphone);
    let freeAudioUs: string | undefined;
    let freeAudioUk: string | undefined;
    let freeAudioAny: string | undefined;

    if (Array.isArray(freeEntry?.phonetics)) {
      for (const ph of freeEntry.phonetics) {
        const text = formatIpa(ph?.text);
        const audio = validateAllowedAudioUrl(ph?.audio);
        if (text && !phoneticUs) phoneticUs = text;
        if (audio) {
          if (!freeAudioAny) freeAudioAny = audio;
          if (/-us\.mp3$/i.test(audio) && !freeAudioUs) freeAudioUs = audio;
          if (/-uk\.mp3$/i.test(audio) && !freeAudioUk) freeAudioUk = audio;
        }
      }
    }
    if (!phoneticUs && freeEntry?.phonetic) {
      phoneticUs = formatIpa(freeEntry.phonetic);
    }

    const primaryPhonetic = phoneticUs || phoneticUk || '';

    // Verified HTTPS audio URLs (prefer Wikimedia/FreeDict MP3, fallback to Youdao dictvoice)
    const encodedAudioWord = encodeURIComponent(headword);
    const fallbackUsAudio = validateAllowedAudioUrl(
      `https://dict.youdao.com/dictvoice?audio=${encodedAudioWord}&type=2`
    );
    const fallbackUkAudio = validateAllowedAudioUrl(
      `https://dict.youdao.com/dictvoice?audio=${encodedAudioWord}&type=1`
    );
    const audioUsUrl = freeAudioUs || fallbackUsAudio;
    const audioUkUrl = freeAudioUk || fallbackUkAudio;
    const audioUrl = freeAudioUs || freeAudioAny || audioUsUrl || audioUkUrl;

    // Exam frequency tags (CET4, CET6, IELTS, TOEFL, GRE, 考研, etc.)
    const examTags: string[] = Array.isArray(verifiedYoudao?.ec?.exam_type)
      ? Array.from(
          new Set<string>(
            (verifiedYoudao.ec.exam_type as unknown[])
              .map((tag: unknown) => sanitizeDictionaryText(tag))
              .filter((tag: string): tag is string => Boolean(tag))
          )
        ).slice(0, 8)
      : [];

    // Word forms (复数, 过去式, 过去分词, 现在分词, etc.)
    const wordForms: Array<{ label: string; value: string }> = [];
    if (Array.isArray(ecWord?.wfs)) {
      for (const item of ecWord.wfs) {
        const label = sanitizeDictionaryText(item?.wf?.name);
        const value = sanitizeDictionaryText(item?.wf?.value);
        if (label && value) {
          wordForms.push({ label, value });
        }
      }
    }

    // Extract Collins COBUILD English definitions & bilingual examples indexed by POS bucket
    const collinsByPos = new Map<
      string,
      Array<{ en: string; exampleEn?: string; exampleZh?: string }>
    >();
    let hasCollins = false;

    if (
      Array.isArray(verifiedYoudao?.collins_primary?.gramcat) &&
      verifiedYoudao.collins_primary.gramcat.length > 0
    ) {
      hasCollins = true;
      for (const gram of verifiedYoudao.collins_primary.gramcat) {
        const bucket = normalizePosBucket(String(gram?.partofspeech || ''));
        const list = collinsByPos.get(bucket) || [];
        if (Array.isArray(gram?.senses)) {
          for (const s of gram.senses) {
            const en = sanitizeDictionaryText(s?.definition);
            const firstEx = Array.isArray(s?.examples) ? s.examples[0] : null;
            const exampleEn = sanitizeDictionaryText(firstEx?.example);
            const exampleZh = sanitizeDictionaryText(firstEx?.sense?.word);
            if (en) {
              list.push({
                en,
                exampleEn: exampleEn || undefined,
                exampleZh: exampleZh || undefined,
              });
            }
          }
        }
        if (list.length > 0) collinsByPos.set(bucket, list);
      }
    } else if (Array.isArray(verifiedYoudao?.collins?.collins_entries)) {
      // Parse v1 collins entries (e.g. for plural/inflected forms like "inquiries")
      const entries = verifiedYoudao.collins.collins_entries[0]?.entries?.entry;
      if (Array.isArray(entries) && entries.length > 0) {
        hasCollins = true;
        for (const item of entries.slice(0, 6)) {
          const te = Array.isArray(item?.tran_entry) ? item.tran_entry[0] : null;
          if (!te) continue;
          const rawCollinsPos = String(te?.pos_entry?.pos || '').toUpperCase();
          const bucket = rawCollinsPos.startsWith('V')
            ? 'v.'
            : rawCollinsPos.startsWith('N')
            ? 'n.'
            : rawCollinsPos.startsWith('ADJ')
            ? 'adj.'
            : rawCollinsPos.startsWith('ADV')
            ? 'adv.'
            : '';
          const tran = sanitizeDictionaryText(te?.tran);
          const sent = Array.isArray(te?.exam_sents?.sent) ? te.exam_sents.sent[0] : null;
          const exampleEn = sanitizeDictionaryText(sent?.eng_sent);
          const exampleZh = sanitizeDictionaryText(sent?.chn_sent);
          if (tran) {
            const list = collinsByPos.get(bucket) || [];
            list.push({
              en: tran,
              exampleEn: exampleEn || undefined,
              exampleZh: exampleZh || undefined,
            });
            collinsByPos.set(bucket, list);
          }
        }
      }
    }

    // Extract Free Dictionary English definitions & synonyms indexed by POS bucket
    const freeByPos = new Map<
      string,
      Array<{ en: string; exampleEn?: string }>
    >();
    const synonymSet = new Set<string>();
    if (hasFreeMeanings) {
      for (const meaning of freeEntry.meanings) {
        const bucket = normalizePosBucket(String(meaning?.partOfSpeech || ''));
        const list = freeByPos.get(bucket) || [];
        if (Array.isArray(meaning?.synonyms)) {
          for (const syn of meaning.synonyms) {
            const clean = sanitizeDictionaryText(syn);
            if (clean && clean.toLowerCase() !== headword.toLowerCase()) synonymSet.add(clean);
          }
        }
        if (Array.isArray(meaning?.definitions)) {
          for (const d of meaning.definitions.slice(0, 4)) {
            const en = sanitizeDictionaryText(d?.definition);
            const exampleEn = sanitizeDictionaryText(d?.example);
            if (en) {
              list.push({ en, exampleEn: exampleEn || undefined });
            }
            if (Array.isArray(d?.synonyms)) {
              for (const syn of d.synonyms) {
                const clean = sanitizeDictionaryText(syn);
                if (clean && clean.toLowerCase() !== headword.toLowerCase()) synonymSet.add(clean);
              }
            }
          }
        }
        if (list.length > 0) freeByPos.set(bucket, list);
      }
    }

    // Build structured multi-POS senses
    const senses: ServerDictionarySense[] = [];
    const primaryTranslations: string[] = [];
    const posList: string[] = [];

    if (hasYoudaoEc) {
      for (const tr of ecTrs) {
        const rawPos = sanitizeDictionaryText(tr?.pos);
        const rawTran = sanitizeDictionaryText(tr?.tran);
        if (!rawTran) continue;

        // De-prioritize proper-name-only entries like "【名】 （Run）鲁恩（人名）" or "（Went）人名" when real lexical senses exist
        if (isProperNameOnlyTr(rawPos, rawTran)) continue;

        const pos = normalizePosLabel(rawPos);
        const bucket = normalizePosBucket(pos);
        if (pos && !posList.includes(pos)) posList.push(pos);

        // Concise summary piece (first 3 semicolon-separated meanings per POS)
        const shortPieces = rawTran
          .split(/[；;]/)
          .map((s) => s.trim())
          .filter(Boolean)
          .slice(0, 3)
          .join('；');
        if (shortPieces && primaryTranslations.length < 3) {
          primaryTranslations.push(pos ? `${pos} ${shortPieces}` : shortPieces);
        }

        const defs: ServerDictionarySense['definitions'] = [{ zh: rawTran }];

        // Attach up to 2 concise English definitions from Collins or FreeDict for this POS
        const collinsDefs = collinsByPos.get(bucket) || [];
        const freeDefs = freeByPos.get(bucket) || [];
        const enSource: Array<{ en: string; exampleEn?: string; exampleZh?: string }> =
          collinsDefs.length > 0 ? collinsDefs : freeDefs;
        for (const enDef of enSource.slice(0, 2)) {
          defs.push({
            en: enDef.en,
            exampleEn: enDef.exampleEn,
            exampleZh: enDef.exampleZh,
          });
        }

        senses.push({ pos: pos || '释义', definitions: defs });
      }
    }

    // Fallback: if no Youdao EC senses were built, populate from Free Dictionary API
    if (senses.length === 0 && hasFreeMeanings) {
      for (const meaning of freeEntry.meanings) {
        const pos = normalizePosLabel(String(meaning?.partOfSpeech || ''));
        if (pos && !posList.includes(pos)) posList.push(pos);
        const defs: ServerDictionarySense['definitions'] = [];
        for (const d of (meaning.definitions || []).slice(0, 4)) {
          const en = sanitizeDictionaryText(d?.definition);
          const exampleEn = sanitizeDictionaryText(d?.example);
          if (en) defs.push({ en, exampleEn: exampleEn || undefined });
        }
        if (defs.length > 0) {
          senses.push({ pos: pos || 'def.', definitions: defs });
          if (primaryTranslations.length < 2 && defs[0].en) {
            primaryTranslations.push(pos ? `${pos} ${defs[0].en}` : defs[0].en);
          }
        }
      }
    }

    if (senses.length === 0) return null;

    // Pick best authoritative bilingual example sentence
    let exampleEn = '';
    let exampleZh = '';
    for (const s of senses) {
      for (const d of s.definitions) {
        if (d.exampleEn && d.exampleZh) {
          exampleEn = d.exampleEn;
          exampleZh = d.exampleZh;
          break;
        }
      }
      if (exampleEn) break;
    }
    if (!exampleEn && Array.isArray(verifiedYoudao?.blng_sents_part?.['sentence-pair'])) {
      const pair = verifiedYoudao.blng_sents_part['sentence-pair'][0];
      exampleEn = sanitizeDictionaryText(pair?.sentence || pair?.['sentence-eng']);
      exampleZh = sanitizeDictionaryText(pair?.['sentence-translation']);
    }
    if (!exampleEn) {
      for (const s of senses) {
        for (const d of s.definitions) {
          if (d.exampleEn) {
            exampleEn = d.exampleEn;
            break;
          }
        }
        if (exampleEn) break;
      }
    }

    const sourceName =
      hasYoudaoEc && hasCollins
        ? '柯林斯 · 权威英汉词典'
        : hasYoudaoEc
        ? '权威英汉词典'
        : 'Free Dictionary API';

    return {
      word: headword,
      phonetic: primaryPhonetic,
      phoneticUk: phoneticUk || undefined,
      phoneticUs: phoneticUs || undefined,
      audioUrl,
      audioUkUrl,
      audioUsUrl,
      partOfSpeech: posList.slice(0, 4).join(' / '),
      translation:
        primaryTranslations.join(' ｜ ') ||
        senses[0].definitions[0]?.zh ||
        senses[0].definitions[0]?.en ||
        '',
      contextMeaning: '',
      exampleEn,
      exampleZh,
      source: 'dictionary',
      sourceName,
      senses,
      examTags,
      wordForms: wordForms.slice(0, 8),
      synonyms: Array.from(synonymSet).slice(0, 6),
      lemma,
      morphologyType,
      inflectionRelation,
    };
  }

  function inferRelationFromLemmaWordForms(
    word: string,
    lemmaWordForms: Array<{ label: string; value: string }>
  ): string | undefined {
    const target = word.trim().toLowerCase();
    if (!target || lemmaWordForms.length === 0) return undefined;
    const labels: string[] = [];
    for (const wf of lemmaWordForms) {
      const variants = wf.value
        .split(/[/,，或\s]+/)
        .map((v) => v.trim().toLowerCase())
        .filter(Boolean);
      if (variants.includes(target) && wf.label && !labels.includes(wf.label)) {
        labels.push(wf.label);
      }
    }
    return labels.length > 0 ? labels.join(' / ') : undefined;
  }

  async function lookupAuthoritativeTerm(
    normalizedTerm: string,
    resolveLemma: boolean
  ): Promise<ServerDictionaryEntry | null> {
    const cacheKey = normalizedTerm.toLowerCase();
    const now = Date.now();
    const cached = dictionaryCache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      if (
        !resolveLemma ||
        !cached.entry ||
        !cached.entry.lemma ||
        cached.entry.lemma.toLowerCase() === cached.entry.word.toLowerCase() ||
        cached.entry.lemmaPreview
      ) {
        return cached.entry;
      }
    }

    const [youdaoSettled, freeSettled] = await Promise.allSettled([
      fetchYoudaoAuthoritative(normalizedTerm),
      fetchFreeDictionaryAuthoritative(normalizedTerm),
    ]);

    const youdaoData = youdaoSettled.status === 'fulfilled' ? youdaoSettled.value : null;
    const freeData = freeSettled.status === 'fulfilled' ? freeSettled.value : null;

    // If primary bilingual API missed or failed headword verification, fetch exact-match suggest fallback
    let suggestTrs: Array<{ pos: string; tran: string }> | null = null;
    if (!youdaoData) {
      suggestTrs = await fetchYoudaoSuggestFallback(normalizedTerm).catch(() => null);
    }

    const entry = buildAuthoritativeEntry(normalizedTerm, youdaoData, freeData, suggestTrs);

    // If this is an inflected or derived form with a distinct lemma, enrich with the lemma's full wordForms & summary
    if (
      resolveLemma &&
      entry &&
      entry.lemma &&
      entry.lemma.toLowerCase() !== entry.word.toLowerCase() &&
      isQueryableEnglishDictionaryTerm(entry.lemma)
    ) {
      const lemmaEntry = await lookupAuthoritativeTerm(entry.lemma, false).catch(() => null);
      if (lemmaEntry) {
        const inferredRelation =
          entry.inflectionRelation ||
          inferRelationFromLemmaWordForms(entry.word, lemmaEntry.wordForms);

        if (inferredRelation) {
          entry.inflectionRelation = inferredRelation;
        }

        // Guard against noisy prototype links when neither definitions nor lemma wordForms confirm a morphological link
        if (!entry.inflectionRelation && entry.morphologyType === 'independent_derived') {
          entry.lemma = undefined;
          entry.morphologyType = 'base';
        } else {
          entry.lemmaPreview = {
            word: lemmaEntry.word,
            phonetic:
              lemmaEntry.phonetic || lemmaEntry.phoneticUs || lemmaEntry.phoneticUk || undefined,
            partOfSpeech: lemmaEntry.partOfSpeech || undefined,
            translation: lemmaEntry.translation || undefined,
            wordForms: lemmaEntry.wordForms || [],
          };
        }
      }
    }

    if (dictionaryCache.size >= DICTIONARY_CACHE_MAX) {
      const oldestKey = dictionaryCache.keys().next().value;
      if (oldestKey) dictionaryCache.delete(oldestKey);
    }
    dictionaryCache.set(cacheKey, {
      expiresAt: now + DICTIONARY_CACHE_TTL_MS,
      found: Boolean(entry),
      entry,
    });

    return entry;
  }

  app.post('/api/dictionary/lookup', async (req: Request, res: Response) => {
    try {
      const rawWord = req.body?.word;
      if (typeof rawWord !== 'string' || rawWord.trim().length === 0) {
        res.status(400).json({ error: '请提供需要查询的英文单词。' });
        return;
      }

      const normalizedTerm = normalizeEnglishHeadwordInput(rawWord);
      if (!isQueryableEnglishDictionaryTerm(normalizedTerm)) {
        res.json({ found: false, entry: null });
        return;
      }

      const entry = await lookupAuthoritativeTerm(normalizedTerm, true);
      res.json({ found: Boolean(entry), entry });
    } catch (error) {
      const message = error instanceof Error ? error.message : '权威词典查询暂时不可用。';
      res.status(502).json({ error: message });
    }
  });

  // 1. Word / Phrase contextual dictionary translation (LLM fallback & on-demand context nuance)
  app.post('/api/translate/word', async (req: Request, res: Response) => {
    try {
      const { word, contextSentence, customProvider, builtinModel, builtinRequestConfig } = req.body ?? {};
      if (typeof word !== 'string' || word.trim().length === 0) {
        res.status(400).json({ error: '请选择需要翻译的词语或短语。' });
        return;
      }
      const cleanWord = word.trim().slice(0, 300);
      const cleanContext =
        typeof contextSentence === 'string' ? contextSentence.trim().slice(0, 2000) : '';

      const provider = customProvider ? parseCustomProvider(customProvider) : null;
      const targetBuiltinModel = !provider ? parseBuiltinModel(builtinModel) : BUILTIN_MODEL;
      const builtinOverrides = !provider
        ? parseCustomJsonObject(builtinRequestConfig, '内置模型请求参数')
        : null;

      const systemInstruction =
        'You are a scholarly bilingual dictionary for an academic PDF reader. Keep definitions accurate, concise, and natural in Simplified Chinese. Always return strictly valid JSON with keys: word, phonetic, partOfSpeech, translation, contextMeaning, exampleEn, exampleZh, lemma, morphologyType, inflectionRelation, wordForms.';

      const morphologyNote =
        'For single English words, also include: "lemma" (base dictionary form if inflected/derived, else ""), "morphologyType" ("base" | "inflection" | "independent_derived" — use "independent_derived" when a participle/derived form like "embarrassed" or "licensed" is an independent dictionary adjective/noun in addition to a verb form, and "inflection" for pure inflections like "inquiries" or "went"), "inflectionRelation" (concise Chinese relation like "复数" / "过去式和过去分词" / "现在分词", else ""), and "wordForms" (array of {label, value} with Chinese labels like 复数/第三人称单数/过去式/过去分词/现在分词/比较级/最高级 for the word or its lemma; empty array for phrases or Chinese text).';

      const prompt = cleanContext
        ? `Target expression: "${cleanWord}"\nContext sentence from PDF: "${cleanContext}"\n\nAnalyze the target expression as an expert bilingual English-Chinese lexicographer. Return valid JSON with keys {"word", "phonetic", "partOfSpeech", "translation", "contextMeaning", "exampleEn", "exampleZh", "lemma", "morphologyType", "inflectionRelation", "wordForms"}. Give concise Simplified Chinese definitions and explain its exact nuance in the provided context sentence. ${morphologyNote} If the input is Chinese, translate it to English instead.`
        : `Target expression: "${cleanWord}"\n\nAnalyze the target expression as an expert bilingual English-Chinese lexicographer. Return valid JSON with keys {"word", "phonetic", "partOfSpeech", "translation", "contextMeaning", "exampleEn", "exampleZh", "lemma", "morphologyType", "inflectionRelation", "wordForms"}. ${morphologyNote}`;

      const normalizeLlmWordResponse = (parsed: Record<string, unknown>) => {
        const rawForms = Array.isArray(parsed.wordForms) ? parsed.wordForms : [];
        const wordForms = rawForms
          .filter(
            (item): item is Record<string, unknown> =>
              Boolean(item) && typeof item === 'object'
          )
          .map((item) => ({
            label: sanitizeDictionaryText(item.label),
            value: sanitizeDictionaryText(item.value),
          }))
          .filter((item) => Boolean(item.label) && Boolean(item.value))
          .slice(0, 8);

        const rawLemma = sanitizeDictionaryText(parsed.lemma);
        const finalWord = String(parsed.word || cleanWord).trim() || cleanWord;
        const lemma =
          rawLemma && rawLemma.toLowerCase() !== finalWord.toLowerCase()
            ? rawLemma
            : undefined;
        const rawMorph = String(parsed.morphologyType || '').trim();
        const morphologyType: ServerWordMorphologyType | undefined =
          rawMorph === 'base' ||
          rawMorph === 'inflection' ||
          rawMorph === 'independent_derived'
            ? lemma
              ? rawMorph
              : 'base'
            : lemma
            ? 'inflection'
            : undefined;
        const inflectionRelation = lemma
          ? sanitizeDictionaryText(parsed.inflectionRelation) || undefined
          : undefined;

        return {
          word: finalWord,
          phonetic: String(parsed.phonetic || ''),
          partOfSpeech: String(parsed.partOfSpeech || ''),
          translation: String(parsed.translation || ''),
          contextMeaning: String(parsed.contextMeaning || ''),
          exampleEn: String(parsed.exampleEn || ''),
          exampleZh: String(parsed.exampleZh || ''),
          ...(wordForms.length > 0 ? { wordForms } : {}),
          ...(lemma ? { lemma } : {}),
          ...(morphologyType ? { morphologyType } : {}),
          ...(inflectionRelation ? { inflectionRelation } : {}),
        };
      };

      if (provider) {
        const rawText = await callCustomLlmForText(provider, systemInstruction, prompt);
        const parsed = parseModelJson<Record<string, unknown>>(rawText);
        res.json(normalizeLlmWordResponse(parsed));
        return;
      }

      const parsed = await callBuiltinGeminiJson<Record<string, unknown>>({
        model: targetBuiltinModel,
        systemInstruction,
        prompt,
        configOverrides: builtinOverrides,
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            word: { type: Type.STRING, description: 'Cleaned expression or headword.' },
            phonetic: { type: Type.STRING, description: 'IPA phonetic transcription, e.g. /ˈskɒl.ə.li/, or empty if a long phrase.' },
            partOfSpeech: { type: Type.STRING, description: 'Concise part of speech, e.g. n. / v. / adj. / phrase.' },
            translation: { type: Type.STRING, description: 'Primary concise Chinese translation (1-3 core meanings separated by semicolons).' },
            contextMeaning: { type: Type.STRING, description: 'Nuanced explanation of what this word/phrase means specifically in the context sentence.' },
            exampleEn: { type: Type.STRING, description: 'Short natural English example sentence.' },
            exampleZh: { type: Type.STRING, description: 'Chinese translation of the example sentence.' },
            lemma: { type: Type.STRING, description: 'Base dictionary headword if inflected or derived, otherwise empty string.' },
            morphologyType: { type: Type.STRING, description: 'One of: base, inflection, independent_derived.' },
            inflectionRelation: { type: Type.STRING, description: 'Chinese grammatical inflection label such as 复数, 过去式和过去分词, 现在分词, or empty string.' },
            wordForms: {
              type: Type.ARRAY,
              description: 'Key English word forms with Chinese labels (复数, 第三人称单数, 过去式, 过去分词, 现在分词, 比较级, 最高级). Empty for phrases or Chinese.',
              items: {
                type: Type.OBJECT,
                properties: {
                  label: { type: Type.STRING },
                  value: { type: Type.STRING },
                },
                required: ['label', 'value'],
              },
            },
          },
          required: ['word', 'phonetic', 'partOfSpeech', 'translation', 'contextMeaning', 'exampleEn', 'exampleZh'],
        },
      });
      res.json(normalizeLlmWordResponse(parsed));
    } catch (error) {
      const message = error instanceof Error ? error.message : '词语翻译失败，请稍后重试。';
      res.status(500).json({ error: message });
    }
  });

  // 2. Paragraph & Full-PDF batch translation
  app.post('/api/translate/paragraphs', async (req: Request, res: Response) => {
    try {
      const { paragraphs, documentTitle, customProvider, builtinModel, builtinRequestConfig } = req.body ?? {};
      if (!Array.isArray(paragraphs) || paragraphs.length === 0 || paragraphs.length > 20) {
        res.status(400).json({ error: '每次请求需包含 1 至 20 个有效段落。' });
        return;
      }

      const sanitized = paragraphs
        .filter((p) => p && typeof p.id === 'string' && typeof p.text === 'string' && p.text.trim().length > 0)
        .map((p) => ({
          id: p.id.slice(0, 128),
          text: p.text.trim().slice(0, 6000),
        }));

      if (sanitized.length === 0) {
        res.status(400).json({ error: '未检测到可翻译的段落文本。' });
        return;
      }

      const provider = customProvider ? parseCustomProvider(customProvider) : null;
      const targetBuiltinModel = !provider ? parseBuiltinModel(builtinModel) : BUILTIN_MODEL;
      const builtinOverrides = !provider
        ? parseCustomJsonObject(builtinRequestConfig, '内置模型请求参数')
        : null;

      const titleContext =
        typeof documentTitle === 'string' && documentTitle.trim()
          ? `Document Title: ${documentTitle.trim().slice(0, 200)}\n\n`
          : '';

      const systemInstruction =
        'You are a senior academic and editorial translator producing side-by-side bilingual editions. Translate every provided paragraph faithfully without omitting sentences or adding commentary. Preserve exact paragraph IDs. Always output strictly valid JSON of the form {"translations": [{"id": "...", "translatedText": "..."}]}.';

      const prompt = `${titleContext}Translate each paragraph below into fluent, accurate, publication-grade Simplified Chinese (if a paragraph is already Chinese, translate it to natural English). Preserve technical terminology, numbers, citations, and mathematical symbols accurately. Return valid JSON matching {"translations": [{"id": string, "translatedText": string}]} with every paragraph's exact original id.\n\nInput paragraphs JSON:\n${JSON.stringify(sanitized)}`;

      if (provider) {
        const rawText = await callCustomLlmForText(provider, systemInstruction, prompt);
        const parsed = parseModelJson<{
          translations?: Array<{ id?: string; translatedText?: string }>;
        }>(rawText);
        if (!Array.isArray(parsed?.translations)) {
          throw new Error('模型返回的 JSON 缺少 translations 数组字段。');
        }
        res.json({
          translations: parsed.translations
            .filter((item) => item && typeof item.id === 'string' && typeof item.translatedText === 'string')
            .map((item) => ({
              id: String(item.id),
              translatedText: String(item.translatedText),
            })),
        });
        return;
      }

      const parsed = await callBuiltinGeminiJson<{
        translations?: Array<{ id?: string; translatedText?: string }>;
      }>({
        model: targetBuiltinModel,
        systemInstruction,
        prompt,
        configOverrides: builtinOverrides,
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            translations: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  id: { type: Type.STRING },
                  translatedText: { type: Type.STRING },
                },
                required: ['id', 'translatedText'],
              },
            },
          },
          required: ['translations'],
        },
      });
      if (!Array.isArray(parsed?.translations)) {
        res.status(502).json({ error: '段落翻译返回的 JSON 缺少 translations 字段，请重试。' });
        return;
      }
      res.json({
        translations: parsed.translations
          .filter((item) => item && typeof item.id === 'string' && typeof item.translatedText === 'string')
          .map((item) => ({
            id: String(item.id),
            translatedText: String(item.translatedText),
          })),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : '段落翻译失败，请稍后重试。';
      res.status(500).json({ error: message });
    }
  });

  // 3. WebDAV proxy — test connection
  app.post('/api/webdav/test', async (req: Request, res: Response) => {
    try {
      const { url, username, password } = req.body ?? {};
      const baseUrl = await validatePublicHttpUrl(url, 'WebDAV 服务器地址');
      if (typeof username !== 'string' || typeof password !== 'string') {
        res.status(400).json({ error: '请填写 WebDAV 用户名与应用密码。' });
        return;
      }

      const dirUrl = ensureDirectoryTrailingSlash(baseUrl);
      const authHeader = buildBasicAuthHeader(username, password);
      const headers: Record<string, string> = {
        Authorization: authHeader,
        Depth: '0',
        'Content-Type': 'application/xml; charset=utf-8',
      };
      const propfindBody =
        '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>';

      let { response } = await fetchWebDavWithSafeRedirects(dirUrl, {
        method: 'PROPFIND',
        headers,
        body: propfindBody,
      });

      let usedPropfind = true;
      if (response.status === 405) {
        usedPropfind = false;
        ({ response } = await fetchWebDavWithSafeRedirects(dirUrl, {
          method: 'OPTIONS',
          headers: { Authorization: authHeader },
        }));
      }

      if (response.status === 401 || response.status === 403) {
        res.status(401).json({ error: '身份认证失败，请检查用户名或应用专用密码。' });
        return;
      }

      if (
        usedPropfind &&
        response.status === 200 &&
        (response.headers.get('content-type') || '').toLowerCase().includes('text/html')
      ) {
        res.status(400).json({
          error: '目标地址返回了普通网页而非 WebDAV 服务，请确认填写的是 WebDAV 目录地址（例如 /dav/）。',
        });
        return;
      }

      if (response.ok || response.status === 207) {
        res.json({ ok: true, status: response.status });
        return;
      }

      res.status(502).json({ error: `WebDAV 服务器响应异常（状态码 ${response.status}）。` });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'WebDAV 连接测试失败。';
      res.status(400).json({ error: message });
    }
  });

  // 4. WebDAV proxy — push sync bundle
  app.post('/api/webdav/push', async (req: Request, res: Response) => {
    try {
      const { url, username, password, remotePath, payload } = req.body ?? {};
      const baseUrl = await validatePublicHttpUrl(url, 'WebDAV 服务器地址');
      if (typeof username !== 'string' || typeof password !== 'string') {
        res.status(400).json({ error: '请填写 WebDAV 用户名与应用密码。' });
        return;
      }
      if (!payload || typeof payload !== 'object') {
        res.status(400).json({ error: '同步数据格式无效。' });
        return;
      }

      const cleanPath = sanitizeRemotePath(remotePath);
      const authHeader = buildBasicAuthHeader(username, password);

      const segments = cleanPath.split('/');
      if (segments.length > 1) {
        let current = '';
        for (let i = 0; i < segments.length - 1; i++) {
          current = current ? `${current}/${segments[i]}` : segments[i];
          const dirUrl = ensureDirectoryTrailingSlash(buildTargetWebDavUrl(baseUrl, current));
          await fetchWebDavWithSafeRedirects(dirUrl, {
            method: 'MKCOL',
            headers: { Authorization: authHeader },
          }).catch(() => {});
        }
      }

      const targetUrl = buildTargetWebDavUrl(baseUrl, cleanPath);
      const { response } = await fetchWebDavWithSafeRedirects(targetUrl, {
        method: 'PUT',
        headers: {
          Authorization: authHeader,
          'Content-Type': 'application/json; charset=utf-8',
        },
        body: JSON.stringify(payload, null, 2),
      });

      if (response.status === 401 || response.status === 403) {
        res.status(401).json({ error: 'WebDAV 写入权限不足或密码错误。' });
        return;
      }

      if (!response.ok && response.status !== 201 && response.status !== 204) {
        res.status(502).json({ error: `推送至 WebDAV 失败（状态码 ${response.status}）。` });
        return;
      }

      res.json({ ok: true, remotePath: cleanPath, syncedAt: new Date().toISOString() });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'WebDAV 推送失败。';
      res.status(400).json({ error: message });
    }
  });

  // 5. WebDAV proxy — pull sync bundle
  app.post('/api/webdav/pull', async (req: Request, res: Response) => {
    try {
      const { url, username, password, remotePath } = req.body ?? {};
      const baseUrl = await validatePublicHttpUrl(url, 'WebDAV 服务器地址');
      if (typeof username !== 'string' || typeof password !== 'string') {
        res.status(400).json({ error: '请填写 WebDAV 用户名与应用密码。' });
        return;
      }

      const cleanPath = sanitizeRemotePath(remotePath);
      const targetUrl = buildTargetWebDavUrl(baseUrl, cleanPath);
      const { response } = await fetchWebDavWithSafeRedirects(targetUrl, {
        method: 'GET',
        headers: {
          Authorization: buildBasicAuthHeader(username, password),
          Accept: 'application/json',
        },
      });

      if (response.status === 404) {
        res.json({ exists: false, payload: null });
        return;
      }

      if (response.status === 401 || response.status === 403) {
        res.status(401).json({ error: 'WebDAV 读取认证失败，请检查账号密码。' });
        return;
      }

      if (!response.ok) {
        res.status(502).json({ error: `从 WebDAV 拉取失败（状态码 ${response.status}）。` });
        return;
      }

      const text = await response.text();
      let payload: unknown;
      try {
        payload = JSON.parse(text);
      } catch {
        res.status(422).json({ error: '远端同步文件不是有效的 JSON 格式。' });
        return;
      }

      res.json({ exists: true, payload });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'WebDAV 拉取失败。';
      res.status(400).json({ error: message });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`FolioBilingual server running on http://localhost:${PORT}`);
  });
}

createServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
