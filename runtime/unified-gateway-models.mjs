// Model capability metadata written into OpenCode, Pi and OMP configs.
// These agents learn a model's context window and thinking levels from their
// own config files, not from the ACP model list, so the gateway sync must
// carry the provider's capabilities across.

import {normalizeInputTypes} from "./model-input-types.mjs";

const MODEL_TOKEN_RE = /^[a-z0-9][a-z0-9._-]{0,47}$/i;
const PI_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
const PI_LEVEL_SET = new Set(PI_LEVELS);
const OMP_LEVEL_SET = new Set(["minimal", "low", "medium", "high", "xhigh", "max"]);

function positiveInteger(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.round(number) : null;
}

function uniqueStrings(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map(item => String(item || "").trim()).filter(Boolean))];
}

function normalizeEfforts(value) {
  const efforts = uniqueStrings(value)
    .map(item => item.toLowerCase())
    .filter(item => MODEL_TOKEN_RE.test(item) && item !== "default");
  return [...new Set(efforts)];
}

function capabilityRecords(providerInfo) {
  const records = providerInfo?.modelCapabilities;
  return records && typeof records === "object" && !Array.isArray(records) ? records : {};
}

function effortRecords(providerInfo) {
  const records = providerInfo?.modelEfforts;
  return records && typeof records === "object" && !Array.isArray(records) ? records : {};
}

function mappedModel(providerInfo, model) {
  const map = providerInfo?.modelMap;
  return map && typeof map === "object" && typeof map[model] === "string" && map[model].trim()
    ? map[model].trim()
    : model;
}

/** Normalized model specs used by every unified-gateway agent config writer. */
export function unifiedGatewayModelSpecs(providerInfo) {
  const seen = new Set();
  const models = [];
  const candidates = [...(Array.isArray(providerInfo?.models) ? providerInfo.models : []), providerInfo?.model];
  for (const raw of candidates) {
    if (typeof raw !== "string") continue;
    const model = raw.trim();
    if (!model || model.length > 200 || /[\r\n\0]/.test(model) || seen.has(model)) continue;
    seen.add(model);
    models.push(model);
    if (models.length >= 200) break;
  }
  if (!models.length) {
    throw new Error(`服务商 ${providerInfo?.name || providerInfo?.id || ""} 没有可用模型，请先在服务商设置中添加模型`);
  }
  const capabilities = capabilityRecords(providerInfo);
  const effortsByModel = effortRecords(providerInfo);
  return models.map(model => {
    const target = mappedModel(providerInfo, model);
    const capability = capabilities[model] || capabilities[target] || {};
    const efforts = normalizeEfforts(effortsByModel[model] || effortsByModel[target] || []);
    const supportsReasoning = capability.supportsReasoning === true || efforts.length > 0;
    return {
      id: model,
      name: model,
      contextWindow: positiveInteger(capability.contextWindow),
      maxOutputTokens: positiveInteger(capability.maxOutputTokens),
      inputTypes: normalizeInputTypes(capability.inputTypes),
      supportsReasoning,
      efforts,
    };
  });
}

function openCodeInputs(spec) {
  const input = (spec.inputTypes || []).filter(kind => kind === "text" || kind === "image");
  return input.includes("image") ? ["text", "image"] : null;
}

function openCodeVariantObject(efforts) {
  return Object.fromEntries(efforts.map(level => [level, {reasoningEffort: level}]));
}

function openCodeVariantList(efforts) {
  return efforts.map(level => ({id: level, settings: {reasoningEffort: level}}));
}

/** OpenCode 1 model entry (provider.<id>.models.<model>). */
export function openCodeLegacyModelEntry(spec) {
  const entry = {name: spec.name};
  if (spec.contextWindow || spec.maxOutputTokens) {
    // OpenCode 1 requires both sizes; 0 is its own unknown-window default.
    entry.limit = {context: spec.contextWindow || 0, output: spec.maxOutputTokens || 0};
  }
  const inputs = openCodeInputs(spec);
  if (inputs) entry.modalities = {input: inputs, output: ["text"]};
  if (spec.supportsReasoning) entry.reasoning = true;
  entry.variants = openCodeVariantObject(spec.efforts);
  return entry;
}

/** OpenCode 2 model entry (providers.<id>.models.<model>). */
export function openCodeNativeModelEntry(spec) {
  const entry = {name: spec.name};
  const inputs = openCodeInputs(spec);
  if (inputs) entry.capabilities = {tools: true, input: inputs, output: ["text"]};
  if (spec.contextWindow || spec.maxOutputTokens) entry.limit = {context: spec.contextWindow || 0, output: spec.maxOutputTokens || 0};
  // An empty list is meaningful: OpenCode 2 otherwise invents low/medium/high.
  entry.variants = openCodeVariantList(spec.efforts);
  return entry;
}

/** Pi models.json model entry. */
export function piModelEntry(spec) {
  const entry = {id: spec.id, name: spec.name, reasoning: spec.supportsReasoning};
  if (spec.contextWindow) entry.contextWindow = spec.contextWindow;
  if (spec.maxOutputTokens) entry.maxTokens = spec.maxOutputTokens;
  if (openCodeInputs(spec)) entry.input = ["text", "image"];
  const levels = [];
  for (const level of spec.efforts) {
    const mapped = level === "none" ? "off" : level;
    if (PI_LEVEL_SET.has(mapped) && !levels.includes(mapped)) levels.push(mapped);
  }
  if (levels.length) {
    entry.thinkingLevelMap = Object.fromEntries(levels.map(level => [level, level]));
    // Levels the provider never enabled stay unavailable so Pi clamps its default to a configured tier.
    for (const level of PI_LEVELS) {
      if (level !== "off" && !levels.includes(level)) entry.thinkingLevelMap[level] = null;
    }
  }
  return entry;
}

function yamlScalar(value) {
  return "'" + String(value).replace(/'/g, "''") + "'";
}

// Only roots and direct provider keys are editable. Leave nested model YAML untouched.
function ompMappingKey(line) {
  const match = /^("(?:\\.|[^"\\])*"|'(?:''|[^'])*'|[^\s"'#:[\]{}&*!?|>@%-][^:]*?)\s*:(?=\s|$)(.*)$/.exec(line);
  if (!match) throw new Error("models.yml 包含不支持的映射键，已保留原文件");
  const raw = match[1];
  const key = raw.startsWith('"') ? JSON.parse(raw) : raw.startsWith("'") ? raw.slice(1, -1).replace(/''/g, "'") : raw;
  return {key, value: match[2].trim()};
}

function ompProviderRange(lines, providerKey) {
  const roots = new Set(), providers = new Set();
  let root = -1, limit = lines.length, indent = "", start = -1, end = -1, inTarget = false;
  for (let i = 0; i < lines.length; ++i) {
    const line = lines[i];
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    if (/^ *\t/.test(line)) throw new Error("models.yml 缩进无效");
    if (line.startsWith(" ")) continue;
    if (/^---\s*(?:#.*)?$/.test(line) && !roots.size && root < 0) continue;
    const {key, value} = ompMappingKey(line);
    if (roots.has(key)) throw new Error("models.yml 根键重复，已保留原文件");
    roots.add(key);
    if (root >= 0 && limit === lines.length) limit = i;
    if (key !== "providers") continue;
    if (value && !value.startsWith("#")) throw new Error("models.yml 的 providers 需要使用分行映射");
    root = i;
  }
  if (root < 0) return null;
  for (let i = root + 1; i < limit; ++i) {
    const line = lines[i], trimmed = line.trimStart();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const spaces = line.slice(0, line.length - trimmed.length);
    if (!indent) indent = spaces;
    if (spaces.length < indent.length) throw new Error("models.yml 的 providers 缩进无效");
    if (spaces === indent) {
      const {key, value} = ompMappingKey(trimmed);
      if (providers.has(key)) throw new Error("models.yml 服务商键重复，已保留原文件");
      providers.add(key);
      inTarget = key === providerKey;
      if (inTarget) {
        if (value && !value.startsWith("#")) throw new Error("models.yml 的网关需要使用分行映射");
        start = end = i;
      }
    }
    if (inTarget) end = i;
  }
  return {start, end, limit, indent: indent || "  "};
}

export function mergeOmpGatewayProvider(text, providerKey, renderLines) {
  const source = String(text || "").replace(/\r\n/g, "\n").replace(/\n+$/, "");
  const lines = source ? source.split("\n") : [];
  const range = ompProviderRange(lines, providerKey);
  const block = renderLines(range?.indent || "  ");
  if (!range) {
    if (lines.length) lines.push("");
    lines.push("providers:", ...block);
  } else if (range.start < 0) {
    lines.splice(range.limit, 0, ...block);
  } else {
    const comment = ompMappingKey(lines[range.start].trimStart()).value;
    if (comment) block[0] += " " + comment;
    lines.splice(range.start, range.end - range.start + 1, ...block);
  }
  if (!(ompProviderRange(lines, providerKey)?.start >= 0)) throw new Error("网关配置校验失败");
  return lines.join("\n") + "\n";
}

/** OMP models.yml model block lines. */
export function ompModelLines(spec, indent) {
  const child = indent + "  ";
  const nested = indent + "    ";
  const lines = [`${indent}- id: ${yamlScalar(spec.id)}`, `${child}name: ${yamlScalar(spec.name)}`];
  if (spec.contextWindow) lines.push(`${child}contextWindow: ${spec.contextWindow}`);
  if (spec.maxOutputTokens) lines.push(`${child}maxTokens: ${spec.maxOutputTokens}`);
  if (spec.supportsReasoning) lines.push(`${child}reasoning: true`);
  const efforts = [];
  for (const level of spec.efforts) {
    if (OMP_LEVEL_SET.has(level) && !efforts.includes(level)) efforts.push(level);
  }
  if (efforts.length) {
    lines.push(`${child}thinking:`);
    lines.push(`${nested}mode: 'effort'`);
    lines.push(`${nested}efforts: [${efforts.join(", ")}]`);
  }
  if (openCodeInputs(spec)) lines.push(`${child}input: [text, image]`);
  return lines;
}

const GATEWAY_PROVIDER_KEY_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const KIMI_GATEWAY_DEFAULT_MAX_CONTEXT = 131072;
const MINIMAX_GATEWAY_DEFAULT_CONTEXT = 128000;
const MINIMAX_GATEWAY_DEFAULT_OUTPUT = 16384;
export const KIMI_GATEWAY_API_KEY_ENV = "GALIAIS_GATEWAY_TOKEN";
export const MINIMAX_GATEWAY_API_KEY_PLACEHOLDER = "${GALIAIS_GATEWAY_TOKEN}";
export const MINIMAX_CUSTOM_PROVIDER_PREFIX = "custom_provider:";

function requireGatewayProviderKey(providerKey) {
  const key = String(providerKey || "").trim();
  if (!GATEWAY_PROVIDER_KEY_RE.test(key)) throw new Error(`网关服务商标识无效：${key || "(empty)"}`);
  return key;
}

function selectedGatewaySpec(providerInfo, providerKey, selectedModel) {
  const specs = unifiedGatewayModelSpecs(providerInfo);
  const selected = typeof selectedModel === "string" && selectedModel.trim()
    ? selectedModel.trim()
    : (typeof providerInfo?.model === "string" && providerInfo.model.trim() ? providerInfo.model.trim() : specs[0].id);
  if (!specs.some(spec => spec.id === selected)) {
    throw new Error(`服务商 ${providerInfo?.name || providerInfo?.id || ""} 未包含模型 ${selected}`);
  }
  return {specs, selected, providerKey: requireGatewayProviderKey(providerKey)};
}

/** Kimi Code config.toml object for a custom provider routed through the local gateway. */
export function buildKimiGatewayConfig(baseConfig, {providerInfo, providerKey, baseUrl, selectedModel}) {
  const base = baseConfig && typeof baseConfig === "object" && !Array.isArray(baseConfig) ? baseConfig : {};
  const resolved = selectedGatewaySpec(providerInfo, providerKey, selectedModel);
  const gatewayKey = resolved.providerKey;
  const aliasFor = model => `${gatewayKey}/${model}`;
  const priorModels = base.models && typeof base.models === "object" && !Array.isArray(base.models) ? base.models : {};
  const models = Object.fromEntries(Object.entries(priorModels).filter(([, entry]) => (
    !entry || typeof entry !== "object" || Array.isArray(entry) || entry.provider !== gatewayKey
  )));
  for (const spec of resolved.specs) {
    const capabilities = ["tool_use"];
    if (spec.inputTypes.includes("image")) capabilities.push("image_in");
    if (spec.supportsReasoning) capabilities.push("thinking");
    const efforts = spec.efforts.filter(level => level !== "off" && level !== "none");
    const entry = {
      provider: gatewayKey,
      model: spec.id,
      max_context_size: spec.contextWindow || KIMI_GATEWAY_DEFAULT_MAX_CONTEXT,
      capabilities,
      ...(spec.name ? {display_name: spec.name} : {}),
    };
    if (spec.maxOutputTokens) entry.max_output_size = spec.maxOutputTokens;
    if (spec.supportsReasoning && efforts.length) {
      entry.support_efforts = efforts;
      entry.default_effort = efforts.includes("high") ? "high" : efforts[0];
    }
    models[aliasFor(spec.id)] = entry;
  }
  const priorProviders = base.providers && typeof base.providers === "object" && !Array.isArray(base.providers)
    ? base.providers
    : {};
  return {
    ...base,
    providers: {
      ...priorProviders,
      [gatewayKey]: {
        ...(providerInfo?.name ? {display_name: String(providerInfo.name)} : {}),
        type: "openai",
        base_url: String(baseUrl),
        api_key_env: KIMI_GATEWAY_API_KEY_ENV,
      },
    },
    models,
    default_model: aliasFor(resolved.selected),
  };
}

function yamlQuoted(value) {
  return JSON.stringify(String(value ?? ""));
}

/** MiniMax Code config.yaml text for a custom provider routed through the local gateway. */
export function renderMiniMaxGatewayConfig({providerInfo, providerKey, baseUrl, selectedModel, providerName}) {
  const resolved = selectedGatewaySpec(providerInfo, providerKey, selectedModel);
  const gatewayKey = resolved.providerKey;
  const lines = [
    "logLevel: info",
    `defaultModel: ${yamlQuoted(`${MINIMAX_CUSTOM_PROVIDER_PREFIX}${gatewayKey}/${resolved.selected}`)}`,
    "custom_provider:",
    `  ${yamlQuoted(gatewayKey)}:`,
    `    name: ${yamlQuoted(providerName || providerInfo?.name || "Solbraid")}`,
    "    kind: custom",
    "    enabled: true",
    "    api: openai-completions",
    "    options:",
    `      apiKey: ${yamlQuoted(MINIMAX_GATEWAY_API_KEY_PLACEHOLDER)}`,
    `      baseURL: ${yamlQuoted(baseUrl)}`,
    "      authMode: api-key",
    "    models:",
  ];
  for (const spec of resolved.specs) {
    const inputs = spec.inputTypes.length > 0 ? spec.inputTypes : ["text"];
    const efforts = spec.efforts.filter(level => level !== "none");
    lines.push(
      `      ${yamlQuoted(spec.id)}:`,
      `        name: ${yamlQuoted(spec.name || spec.id)}`,
      `        reasoning: ${spec.supportsReasoning ? "true" : "false"}`,
      "        tool_call: true",
      `        attachment: ${inputs.includes("image") ? "true" : "false"}`,
      "        limit:",
      `          context: ${spec.contextWindow || MINIMAX_GATEWAY_DEFAULT_CONTEXT}`,
      `          output: ${spec.maxOutputTokens || MINIMAX_GATEWAY_DEFAULT_OUTPUT}`,
      "        modalities:",
      "          input:",
    );
    for (const kind of inputs) lines.push(`            - ${yamlQuoted(kind)}`);
    if (spec.supportsReasoning && efforts.length > 0) {
      lines.push(
        "        thinking:",
        "          effortOptions:",
      );
      for (const level of efforts) lines.push(`            - ${yamlQuoted(level)}`);
      lines.push(`          defaultEffort: ${yamlQuoted(efforts.includes("high") ? "high" : efforts[0])}`);
    } else if (spec.supportsReasoning) {
      lines.push(
        "        thinking_config:",
        "          mode: switchable",
        `          default_value: ${yamlQuoted("true")}`,
      );
    }
  }
  return lines.join("\n") + "\n";
}
