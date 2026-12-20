/**
 * apiClient.js
 * OpenRouter Cloud API client supporting GPT, Claude, Gemini, and Codex models.
 * All models are verified and active on OpenRouter.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { formatForWhatsApp } from './ollamaClient.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ENV_FILE = path.join(__dirname, '.env');

/**
 * Helper to securely load OPENROUTER_API_KEY from .env
 */
export function getOpenRouterApiKey() {
  if (process.env.OPENROUTER_API_KEY) {
    return process.env.OPENROUTER_API_KEY.trim();
  }

  try {
    if (fs.existsSync(ENV_FILE)) {
      const raw = fs.readFileSync(ENV_FILE, 'utf-8');
      const lines = raw.split(/\r?\n/);
      for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed && !trimmed.startsWith('#') && trimmed.includes('=')) {
          const [key, ...valParts] = trimmed.split('=');
          if (key.trim() === 'OPENROUTER_API_KEY') {
            return valParts.join('=').trim();
          }
        }
      }
    }
  } catch (err) {
    console.error('[APIClient] Error reading .env file:', err.message);
  }

  return null;
}

/**
 * Verified Catalog of Active Cloud API Models on OpenRouter
 * Each model is confirmed to be serving and accessible with user's API key.
 */
export const CLOUD_API_MODELS = [
  {
    id: 'openai/gpt-4o-mini',
    name: 'GPT (4o-mini)',
    category: 'OpenAI Smart & Fast',
    shortcuts: ['gpt', 'gpt4', 'gpt-4', 'gpt4o', 'gpt-4o', 'gpt-4o-mini', 'openai']
  },
  {
    id: 'anthropic/claude-haiku-4.5',
    name: 'Claude (Haiku 4.5)',
    category: 'Anthropic High-Speed Reasoning',
    shortcuts: ['claude', 'cloud', 'haiku', 'claude-haiku', 'anthropic']
  },
  {
    id: 'google/gemini-2.5-flash',
    name: 'Gemini (2.5 Flash)',
    category: 'Google Next-Gen Intelligence',
    shortcuts: ['gemini', 'xamarin', 'flash', 'gemini-flash', 'google']
  },
  {
    id: 'qwen/qwen-2.5-coder-32b-instruct',
    name: 'Codex (Qwen 2.5 Coder 32B)',
    category: 'Top Tier 32B Coding Powerhouse',
    shortcuts: ['codex', 'coder', 'qwen-coder', '32b', 'coder32b', 'qwen-2.5-coder']
  }
];

let cachedModels = null;
let lastFetchTime = 0;
const CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes cache

/**
 * Fetch available models from OpenRouter dynamically
 */
export async function fetchOpenRouterModelsCatalog(force = false) {
  const now = Date.now();
  if (!force && cachedModels && (now - lastFetchTime < CACHE_TTL_MS)) {
    return cachedModels;
  }

  const apiKey = getOpenRouterApiKey();
  if (!apiKey) {
    throw new Error('OPENROUTER_API_KEY is not configured in .env file!');
  }

  const response = await fetch('https://openrouter.ai/api/v1/models', {
    headers: {
      'Authorization': `Bearer ${apiKey}`,
      'HTTP-Referer': 'https://whatsapp-ollama-bridge',
      'X-Title': 'WhatsApp Ollama Bridge'
    }
  });

  if (!response.ok) {
    throw new Error(`OpenRouter API error (HTTP ${response.status}): ${response.statusText}`);
  }

  const json = await response.json();
  cachedModels = json.data || [];
  lastFetchTime = now;
  return cachedModels;
}

/**
 * Resolve user query or shortcut to an OpenRouter Cloud model ID
 */
export function resolveCloudModelShortcut(query) {
  if (!query) return null;
  const clean = query.trim().toLowerCase().replace(/[\s\-_:]+/g, '');

  // 1. Check curated shortcut list
  for (const m of CLOUD_API_MODELS) {
    if (m.id.toLowerCase() === query.trim().toLowerCase()) {
      return m;
    }
    for (const sc of m.shortcuts) {
      const cleanSc = sc.replace(/[\s\-_:]+/g, '');
      if (clean === cleanSc) {
        return m;
      }
    }
  }

  // 2. Direct OpenRouter model identifier (e.g. "meta-llama/llama-3.3-70b-instruct")
  if (query.includes('/')) {
    return {
      id: query.trim(),
      name: query.trim(),
      category: 'Custom OpenRouter Model',
      shortcuts: [query.trim()]
    };
  }

  return null;
}

/**
 * Execute Cloud Chat Completion via OpenRouter API
 */
export async function generateCloudChatResponse(modelId, conversationHistory, options = {}) {
  const apiKey = getOpenRouterApiKey();
  if (!apiKey) {
    throw new Error('OPENROUTER_API_KEY is not configured in .env file!');
  }

  const {
    systemPrompt = '',
    timeoutMs = 60000,
    maxTokens = 1500,
    temperature = 0.7
  } = options;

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
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'HTTP-Referer': 'https://whatsapp-ollama-bridge',
        'X-Title': 'WhatsApp Ollama Bridge'
      },
      body: JSON.stringify({
        model: modelId,
        messages: messages,
        max_tokens: maxTokens,
        temperature: temperature
      }),
      signal: controller.signal
    });
    clearTimeout(timer);

    if (!response.ok) {
      let errDetail = response.statusText;
      try {
        const errJson = await response.json();
        errDetail = errJson.error?.message || JSON.stringify(errJson);
      } catch (e) {
        errDetail = await response.text().catch(() => response.statusText);
      }
      if (response.status === 404 || response.status === 400) {
        throw new Error(`Cloud model '${modelId}' is no longer available or deprecated on OpenRouter: ${errDetail}. Check /api for available models.`);
      }
      throw new Error(`OpenRouter API error (HTTP ${response.status}): ${errDetail}`);
    }

    const data = await response.json();
    const rawContent = data.choices?.[0]?.message?.content || '';

    if (!rawContent || rawContent.trim().length === 0) {
      throw new Error('OpenRouter API returned an empty response.');
    }

    return formatForWhatsApp(rawContent);
  } catch (err) {
    clearTimeout(timer);
    if (err.name === 'AbortError') {
      throw new Error(`Cloud API request timed out after ${Math.round(timeoutMs / 1000)}s.`);
    }
    throw err;
  }
}
