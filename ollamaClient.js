/**
 * ollamaClient.js
 * Production-ready Ollama HTTP Client for local inference.
 */

/**
 * Curated local shortcuts mapping
 */
export const LOCAL_MODEL_SHORTCUTS = [
  {
    target: 'qwen2.5-coder:3b',
    displayName: 'Qwen 2.5 Coder 3B (Fastest CPU Default)',
    shortcut: 'Qwen 3B',
    aliases: ['qwen3b', '3b', 'coder3b', 'q253b', 'qwen25coder3b', 'fastest']
  },
  {
    target: 'phi4-mini:latest',
    displayName: 'Phi-4 Mini Latest (3.8B High Performance)',
    shortcut: 'Phi4',
    aliases: ['phi4', 'phi4mini', 'v4mini', 'phi', 'phi4latest']
  },
  {
    target: 'qwen3.5:9b',
    displayName: 'Qwen 3.5 9B (Deep Reasoning)',
    shortcut: 'Qwen 9B',
    aliases: ['qwen9b', '9b', 'qwen359b', 'qwen35']
  },
  {
    target: 'qwen2.5-coder:7b',
    displayName: 'Qwen 2.5 Coder 7B (Full Coding Model)',
    shortcut: 'Qwen 7B',
    aliases: ['qwen7b', '7b', 'coder7b', 'qwen25coder7b']
  },
  {
    target: 'smollm:360m',
    displayName: 'SmolLM 360M (Ultra Lightweight)',
    shortcut: 'SmolLM 360M',
    aliases: ['smollm360m', 'smalllm360m', '360m', 'smollm']
  },
  {
    target: 'smollm2:135m',
    displayName: 'SmolLM2 135M (Minimal Footprint)',
    shortcut: 'SmolLM 135M',
    aliases: ['smollm135m', 'smalllm135m', '135m', 'smollm2']
  },
  {
    target: 'all-minilm:33m',
    displayName: 'All-MiniLM 33M (Embedding Model)',
    shortcut: 'MiniLM',
    aliases: ['minilm', 'allminilm', '33m']
  },
  {
    target: 'glm-5.2:cloud',
    displayName: 'GLM 5.2 Cloud',
    shortcut: 'GLM',
    aliases: ['glm', 'glm52', 'glm52cloud']
  }
];

/**
 * Resolve user query or shortcut to an exact locally installed Ollama model
 */
export function resolveLocalModelShortcut(query, installedModels = []) {
  if (!query) return null;
  const raw = query.trim();
  const clean = raw.toLowerCase().replace(/[\s\-_:]+/g, '');

  // 1. Direct exact match in installed models
  const exact = installedModels.find(m => 
    m.name.toLowerCase() === raw.toLowerCase() || 
    m.model.toLowerCase() === raw.toLowerCase()
  );
  if (exact) return exact.name;

  // 2. Check predefined shortcuts
  for (const item of LOCAL_MODEL_SHORTCUTS) {
    if (clean === item.shortcut.toLowerCase().replace(/[\s\-_:]+/g, '')) {
      // Check if installed
      const match = installedModels.find(m => m.name.toLowerCase().startsWith(item.target.toLowerCase()));
      if (match) return match.name;
    }
    for (const alias of item.aliases) {
      if (clean === alias || clean.startsWith(alias)) {
        const match = installedModels.find(m => m.name.toLowerCase().startsWith(item.target.toLowerCase()));
        if (match) return match.name;
      }
    }
  }

  // 3. Fallback: fuzzy search in installed model names
  const fuzzy = installedModels.find(m => {
    const cleanInstalled = m.name.toLowerCase().replace(/[\s\-_:]+/g, '');
    return cleanInstalled.includes(clean);
  });
  if (fuzzy) return fuzzy.name;

  return null;
}

/**
 * Format markdown text to native WhatsApp formatting:
 * - Strips <think>...</think> chain-of-thought blocks
 * - Converts **bold** to *bold*
 * - Converts markdown headers (#, ##, ###) to *bold*
 * - Cleans up stray markdown syntax not supported on WhatsApp
 */
export function formatForWhatsApp(text) {
  if (!text) return '';

  let cleaned = text;

  // 1. Strip internal reasoning/thinking tags (e.g. Qwen 3.5 / DeepSeek R1)
  cleaned = cleaned.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();

  // 2. Convert markdown headers (### Header) to bold (*Header*)
  cleaned = cleaned.replace(/^(?:#{1,6})\s+(.+)$/gm, '*$1*');

  // 3. Convert double asterisks (**bold**) to single (*bold*)
  cleaned = cleaned.replace(/\*\*(.*?)\*\*/g, '*$1*');

  // 4. Convert markdown links [text](url) to "text (url)"
  cleaned = cleaned.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 ($2)');

  // 5. Compress multiple consecutive newlines to maximum 2
  cleaned = cleaned.replace(/\n{3,}/g, '\n\n').trim();

  return cleaned;
}

/**
 * Check if the local Ollama daemon is reachable and healthy
 */
export async function checkOllamaHealth(baseUrl = 'http://127.0.0.1:11434') {
  const startTime = Date.now();
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);

    const response = await fetch(`${baseUrl}/api/version`, {
      signal: controller.signal
    });
    clearTimeout(timer);

    if (!response.ok) {
      return { ok: false, error: `HTTP ${response.status} ${response.statusText}` };
    }

    const data = await response.json();
    return {
      ok: true,
      version: data.version || 'unknown',
      latencyMs: Date.now() - startTime
    };
  } catch (err) {
    return {
      ok: false,
      error: err.name === 'AbortError' ? 'Connection timed out (5s)' : (err.message || 'Connection refused')
    };
  }
}

/**
 * Query Ollama's local /api/tags endpoint to fetch all currently installed models
 */
export async function fetchInstalledModels(baseUrl = 'http://127.0.0.1:11434') {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);

    const response = await fetch(`${baseUrl}/api/tags`, {
      method: 'GET',
      headers: { 'Accept': 'application/json' },
      signal: controller.signal
    });
    clearTimeout(timer);

    if (!response.ok) {
      throw new Error(`Failed to fetch models: HTTP ${response.status} ${response.statusText}`);
    }

    const data = await response.json();
    const models = (data.models || []).map((m) => ({
      name: m.name,
      model: m.model,
      sizeBytes: m.size,
      sizeFormatted: formatBytes(m.size),
      family: m.details?.family || 'unknown',
      parameterSize: m.details?.parameter_size || 'unknown',
      quantization: m.details?.quantization_level || 'unknown'
    }));

    return models;
  } catch (err) {
    if (err.name === 'AbortError') {
      throw new Error('Timeout while querying Ollama /api/tags.');
    }
    throw new Error(`Ollama connection error: ${err.message}. Is Ollama running on ${baseUrl}?`);
  }
}

/**
 * Send chat messages array to Ollama's /api/chat endpoint
 */
export async function generateChatResponse(baseUrl, model, conversationHistory, options = {}) {
  const {
    systemPrompt = '',
    timeoutMs = 60000,
    keepAlive = '30m'
  } = options;

  // Ensure timeout is at least 60000ms (60s) to handle slow CPU inference without cold-start timeouts
  const effectiveTimeout = Math.max(60000, Number(timeoutMs) || 60000);

  const messages = [];

  if (systemPrompt && systemPrompt.trim().length > 0) {
    messages.push({
      role: 'system',
      content: systemPrompt.trim()
    });
  }

  for (const msg of conversationHistory) {
    if (msg.role && msg.content) {
      messages.push({
        role: msg.role,
        content: msg.content
      });
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), effectiveTimeout);

  try {
    const response = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: model,
        messages: messages,
        stream: false,
        keep_alive: keepAlive
      }),
      signal: controller.signal
    });
    clearTimeout(timer);

    if (!response.ok) {
      const errBody = await response.text().catch(() => '');
      if (response.status === 404) {
        throw new Error('Model missing. Use /model to switch to an installed model.');
      }
      throw new Error(`Ollama API error (HTTP ${response.status}): ${errBody || response.statusText}`);
    }

    const data = await response.json();
    const rawContent = data.message?.content || '';

    if (!rawContent || rawContent.trim().length === 0) {
      throw new Error('Ollama returned an empty response.');
    }

    return formatForWhatsApp(rawContent);
  } catch (err) {
    clearTimeout(timer);
    if (err.name === 'AbortError') {
      throw new Error(`Ollama request timed out after ${Math.round(effectiveTimeout / 1000)}s. CPU model inference may be overloaded.`);
    }
    throw err;
  }
}

function formatBytes(bytes) {
  if (!bytes || bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}
