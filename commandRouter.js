/**
 * commandRouter.js
 * Strict regex/prefix-based command router for Personal WhatsApp AI Assistant.
 * Supports:
 * - Local Ollama model switching with shortcut keys (Qwen 9B, SmolLM 360M, Phi4, Qwen 3B, etc.)
 * - Direct slash shortcuts (/phi4, /3b, /9b, /gpt, /claude, /gemini, /codex)
 * - Cloud OpenRouter API model switching (/api gpt, /api claude, /api gemini, /api codex)
 * - Full /help command console with complete model listings and shortcuts
 * - Status, Clear, and Safe Shutdown
 */

import { fetchInstalledModels, checkOllamaHealth, resolveLocalModelShortcut, LOCAL_MODEL_SHORTCUTS } from './ollamaClient.js';
import { CLOUD_API_MODELS, resolveCloudModelShortcut, getOpenRouterApiKey, fetchOpenRouterModelsCatalog } from './apiClient.js';

function formatUptime(startTime) {
  const diffSecs = Math.max(0, Math.floor((Date.now() - startTime) / 1000));
  const days = Math.floor(diffSecs / 86400);
  const hours = Math.floor((diffSecs % 86400) / 3600);
  const minutes = Math.floor((diffSecs % 3600) / 60);
  const seconds = diffSecs % 60;

  const parts = [];
  if (days > 0) parts.push(`${days}d`);
  if (hours > 0) parts.push(`${hours}h`);
  if (minutes > 0) parts.push(`${minutes}m`);
  parts.push(`${seconds}s`);
  return parts.join(' ');
}

function formatRemaining(targetTime) {
  const ms = targetTime - Date.now();
  if (ms <= 0) return 'Shutting down momentarily';

  const diffSecs = Math.floor(ms / 1000);
  const hours = Math.floor(diffSecs / 3600);
  const minutes = Math.floor((diffSecs % 3600) / 60);
  const seconds = diffSecs % 60;

  const parts = [];
  if (hours > 0) parts.push(`${hours}h`);
  if (minutes > 0) parts.push(`${minutes}m`);
  if (parts.length === 0 || hours === 0) parts.push(`${seconds}s`);
  return parts.join(' ');
}

function maskApiKey(key) {
  if (!key) return 'Not set';
  if (key.length <= 14) return '***';
  return `${key.slice(0, 10)}...${key.slice(-6)}`;
}

/**
 * Handle admin commands received in Self-Chat
 */
export async function handleAdminCommand(text, context) {
  if (!text || typeof text !== 'string') {
    return { handled: false };
  }

  const trimmed = text.trim();

  // Strict check: Must start with '/'
  if (!trimmed.startsWith('/')) {
    return { handled: false };
  }

  const { sessionManager, botStartTime, baseUrl, autoShutdownTimestamp, requestShutdown } = context;

  // Split into command and arguments
  const parts = trimmed.slice(1).split(/\s+/);
  const command = parts[0].toLowerCase();
  const args = parts.slice(1);
  const fullArgs = args.join(' ').trim();

  // ----------------------------------------------------
  // DIRECT SHORTCUT SWITCHING (e.g. /phi4, /9b, /3b, /360m, /gpt, /claude)
  // ----------------------------------------------------
  const directShortcutCheck = trimmed.slice(1).trim();

  // 1. Direct Cloud Shortcut check
  const directCloudMatch = resolveCloudModelShortcut(directShortcutCheck);
  if (directCloudMatch && (command === 'gpt' || command === 'claude' || command === 'cloud' || command === 'gemini' || command === 'xamarin' || command === 'codex' || command === 'coder')) {
    return switchCloudModel(directCloudMatch, sessionManager);
  }

  // 2. Direct Local Shortcut check (e.g. /phi4, /3b, /qwen9b, /9b, /smollm360m, /360m)
  try {
    const installed = await fetchInstalledModels(baseUrl);
    const directLocalMatch = resolveLocalModelShortcut(directShortcutCheck, installed);
    if (directLocalMatch) {
      const oldModel = sessionManager.getActiveModel();
      sessionManager.setActiveModel(directLocalMatch, 'ollama');
      const clearedCount = sessionManager.clearAllHistories();
      return {
        handled: true,
        reply: `🔄 *Active Model Switched (Local Ollama)*\n\n` +
               `• *Previous Model*: \`${oldModel}\`\n` +
               `• *Active Model*: *${directLocalMatch}*\n` +
               `• *Provider*: Local Ollama (Offline CPU)\n` +
               `• *Context Reset*: Cleared ${clearedCount} active conversation contexts.`
      };
    }
  } catch (e) {}

  switch (command) {
    // ----------------------------------------------------
    // /model and /model <shortcut or name>
    // ----------------------------------------------------
    case 'model': {
      if (args.length >= 1) {
        const query = fullArgs;

        try {
          // 1. Check local models (with shortcuts like "Qwen 9B", "SmolLM 360M", "Phi4", "3b")
          const installed = await fetchInstalledModels(baseUrl);
          const localResolved = resolveLocalModelShortcut(query, installed);

          if (localResolved) {
            const oldModel = sessionManager.getActiveModel();
            sessionManager.setActiveModel(localResolved, 'ollama');
            const clearedCount = sessionManager.clearAllHistories();

            return {
              handled: true,
              reply: `🔄 *Active Model Switched (Local Ollama)*\n\n` +
                     `• *Previous Model*: \`${oldModel}\`\n` +
                     `• *Active Model*: *${localResolved}*\n` +
                     `• *Provider*: Local Ollama (Offline CPU)\n` +
                     `• *Context Reset*: Cleared ${clearedCount} active conversation contexts.`
            };
          }

          // 2. Check if user typed a Cloud API model shortcut in /model
          const cloudResolved = resolveCloudModelShortcut(query);
          if (cloudResolved) {
            return switchCloudModel(cloudResolved, sessionManager);
          }

          // If not resolved, show error and available shortcuts
          const localShortcutsList = LOCAL_MODEL_SHORTCUTS
            .filter(s => installed.some(m => m.name.toLowerCase().startsWith(s.target.toLowerCase())))
            .map(s => `• \`/model ${s.shortcut.toLowerCase()}\` -> *${s.displayName}*`)
            .join('\n');

          return {
            handled: true,
            reply: `❌ *Model Not Found*: Could not resolve \`${query}\`.\n\n` +
                   `*Available Local Model Shortcuts*:\n${localShortcutsList}\n\n` +
                   `_To switch to cloud models, use:_ \`/api <model>\``
          };
        } catch (err) {
          return {
            handled: true,
            reply: `❌ *Error Switching Model*: ${err.message}`
          };
        }
      }

      // /model with no args: List all local models with shortcuts
      try {
        const installed = await fetchInstalledModels(baseUrl);
        const activeModel = sessionManager.getActiveModel().toLowerCase();
        const activeProvider = sessionManager.getActiveProvider();

        let reply = `🤖 *Local Ollama Models* (${installed.length})\n\n`;

        installed.forEach((m, idx) => {
          const isActive = (activeProvider === 'ollama') && (m.name.toLowerCase() === activeModel || m.model.toLowerCase() === activeModel);
          const marker = isActive ? '👉 *[ACTIVE]*' : '';
          
          // Find matching shortcut (matches base name regardless of :latest tag)
          const scInfo = LOCAL_MODEL_SHORTCUTS.find(s => 
            m.name.toLowerCase().startsWith(s.target.toLowerCase()) ||
            s.target.toLowerCase().startsWith(m.name.toLowerCase().split(':')[0])
          );

          reply += `${idx + 1}. *${m.name}* (${m.sizeFormatted}) ${marker}\n`;
          if (scInfo) {
            reply += `   _Shortcut: \`/model ${scInfo.shortcut.toLowerCase()}\`_\n`;
          }
        });

        reply += `\n_To switch models with shortcut keys:_\n` +
                 `• \`/model qwen 3b\` (Fastest CPU Default)\n` +
                 `• \`/model phi4\` or \`/phi4\` (Phi-4 Mini)\n` +
                 `• \`/model qwen 9b\` or \`/9b\` (Qwen 9B)\n` +
                 `• \`/model smollm 360m\` or \`/360m\` (SmolLM 360M)\n\n` +
                 `_For cloud API models, send:_ \`/api\``;

        return { handled: true, reply };
      } catch (err) {
        return {
          handled: true,
          reply: `❌ *Error Querying Ollama Models*: ${err.message}`
        };
      }
    }

    // ----------------------------------------------------
    // /api and /api <model_name or shortcut>
    // ----------------------------------------------------
    case 'api': {
      if (args.length >= 1) {
        const query = fullArgs;
        const cloudMatch = resolveCloudModelShortcut(query);

        if (!cloudMatch) {
          const apiList = CLOUD_API_MODELS.map(m => `• \`/api ${m.shortcuts[0]}\` -> *${m.name}* (\`${m.id}\`)`).join('\n');
          return {
            handled: true,
            reply: `❌ *Unknown API Model*: Could not find cloud model for \`${query}\`.\n\n` +
                   `*Verified Available OpenRouter Models*:\n${apiList}`
          };
        }

        // If user passed a custom model path with slash, check that OpenRouter actually serves it
        if (query.includes('/')) {
          try {
            const catalog = await fetchOpenRouterModelsCatalog();
            const exists = catalog.some(m => m.id.toLowerCase() === cloudMatch.id.toLowerCase());
            if (!exists) {
              return {
                handled: true,
                reply: `❌ *Model Not Found on OpenRouter*: \`${cloudMatch.id}\` is not currently served by OpenRouter.\n\nSend \`/api\` to see all verified, active models.`
              };
            }
          } catch (e) {
            // If catalog fetch fails, continue with requested model
          }
        }

        return switchCloudModel(cloudMatch, sessionManager);
      }

      // /api with no args: List verified active cloud models
      const activeModel = sessionManager.getActiveModel();
      const activeProvider = sessionManager.getActiveProvider();
      const apiKey = getOpenRouterApiKey();

      let liveCount = null;
      let isLiveConnected = false;
      try {
        const catalog = await fetchOpenRouterModelsCatalog();
        liveCount = catalog.length;
        isLiveConnected = true;
      } catch (e) {
        isLiveConnected = false;
      }

      let reply = `🌐 *Available OpenRouter Cloud Models*\n`;
      reply += `• *Status*: ${apiKey ? (isLiveConnected ? `🟢 Connected & Verified (${liveCount} models live)` : '🟢 API Key Configured') : '🔴 API Key Missing in .env'}\n\n`;

      CLOUD_API_MODELS.forEach((m, idx) => {
        const isActive = (activeProvider === 'openrouter') && (activeModel.toLowerCase() === m.id.toLowerCase());
        const marker = isActive ? '👉 *[ACTIVE]*' : '';
        reply += `${idx + 1}. *${m.name}* ${marker}\n`;
        reply += `   • *Model ID*: \`${m.id}\`\n`;
        reply += `   • *Category*: ${m.category}\n`;
        reply += `   • *Switch Command*: \`/api ${m.shortcuts[0]}\` or \`/${m.shortcuts[0]}\`\n\n`;
      });

      reply += `_To switch to any model, send:_\n` +
               `• \`/api gpt\` or \`/gpt\` -> OpenAI GPT-4o Mini\n` +
               `• \`/api claude\` or \`/claude\` -> Anthropic Claude Haiku 4.5\n` +
               `• \`/api gemini\` or \`/gemini\` -> Google Gemini 2.5 Flash\n` +
               `• \`/api codex\` or \`/codex\` -> Qwen 2.5 Coder 32B\n\n` +
               `_To switch back to local offline model: \`/model qwen 3b\` or \`/phi4\`_`;

      return { handled: true, reply };
    }

    // ----------------------------------------------------
    // /clear
    // ----------------------------------------------------
    case 'clear': {
      const count = sessionManager.clearAllHistories();
      return {
        handled: true,
        reply: `🧹 *Context Reset Complete*\n\nSuccessfully wiped all stored conversation memory (${count} active sessions reset to zero).`
      };
    }

    // ----------------------------------------------------
    // /status
    // ----------------------------------------------------
    case 'status': {
      try {
        const activeModel = sessionManager.getActiveModel();
        const activeProvider = sessionManager.getActiveProvider();
        const health = await checkOllamaHealth(baseUrl);
        const apiKey = getOpenRouterApiKey();
        const stats = sessionManager.getStats();
        const uptime = formatUptime(botStartTime);
        const autoShutdownStr = autoShutdownTimestamp 
          ? `${formatRemaining(autoShutdownTimestamp)} (at ${new Date(autoShutdownTimestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})`
          : 'Disabled';

        let statusText = `📊 *WhatsApp AI Bridge Status*\n\n`;
        statusText += `• *Active Model*: *${activeModel}*\n`;
        statusText += `• *Active Provider*: ${activeProvider === 'openrouter' ? '🌐 Cloud API (OpenRouter)' : '⚡ Local Ollama (Offline CPU)'}\n`;
        statusText += `• *Local Ollama*: ${health.ok ? `🟢 Online (v${health.version}, ${health.latencyMs}ms)` : `🔴 Offline (${health.error})`}\n`;
        statusText += `• *Cloud API Key*: ${apiKey ? `🟢 Secured (${maskApiKey(apiKey)})` : '🔴 Missing in .env'}\n`;
        statusText += `• *Bridge Uptime*: ${uptime}\n`;
        statusText += `• *8-Hour Auto-Shutdown*: ⏱️ ${autoShutdownStr}\n`;
        statusText += `• *Context Memory*: ${stats.activeConversations} active chat(s) (${stats.totalBufferedMessages} messages)\n\n`;
        statusText += `_Send \`/help\` to inspect all commands and model shortcuts._`;

        return { handled: true, reply: statusText };
      } catch (err) {
        return {
          handled: true,
          reply: `❌ *Error Generating Status*: ${err.message}`
        };
      }
    }

    // ----------------------------------------------------
    // /shutdown (Manual Exit)
    // ----------------------------------------------------
    case 'shutdown':
    case 'exit': {
      if (typeof requestShutdown === 'function') {
        setTimeout(() => requestShutdown('MANUAL_ADMIN_COMMAND'), 1000);
      }
      return {
        handled: true,
        reply: '🛑 *Shutting Down*\nWhatsApp-to-Ollama Bridge is shutting down now. Good bye!'
      };
    }

    // ----------------------------------------------------
    // /help
    // ----------------------------------------------------
    case 'help': {
      const activeModel = sessionManager.getActiveModel();
      const activeProvider = sessionManager.getActiveProvider();

      const helpText = `🛠️ *WhatsApp AI Assistant Console*\n` +
        `• *Active Model*: *${activeModel}* (${activeProvider === 'openrouter' ? 'Cloud API' : 'Local Ollama'})\n\n` +
        `⚡ *Local Ollama Shortcuts (Fastest CPU)*:\n` +
        `• \`/model qwen 3b\` -> Qwen 2.5 Coder 3B (*Fastest Default*)\n` +
        `• \`/model phi4\` or \`/phi4\` -> Phi-4 Mini Latest (3.8B)\n` +
        `• \`/model qwen 9b\` or \`/9b\` -> Qwen 3.5 9B (Deep Reasoning)\n` +
        `• \`/model qwen 7b\` -> Qwen 2.5 Coder 7B\n` +
        `• \`/model smollm 360m\` or \`/360m\` -> SmolLM 360M (Lightweight)\n` +
        `• \`/model\` -> View all local models\n\n` +
        `🌐 *Cloud API Models (OpenRouter)*:\n` +
        `• \`/api gpt\` or \`/gpt\` -> OpenAI GPT-4o Mini (Smart & Fast)\n` +
        `• \`/api claude\` or \`/claude\` -> Anthropic Claude Haiku 4.5 (High-Speed Reasoning)\n` +
        `• \`/api gemini\` or \`/gemini\` -> Google Gemini 2.5 Flash (Ultra-Fast Response)\n` +
        `• \`/api codex\` or \`/codex\` -> Qwen 2.5 Coder 32B (Top Coding Powerhouse)\n` +
        `• \`/api\` -> View verified OpenRouter models & live API status\n\n` +
        `⚙️ *System Controls*:\n` +
        `• \`/status\` -> Uptime, active model, and 8h auto-shutdown\n` +
        `• \`/clear\` -> Wipe memory context\n` +
        `• \`/shutdown\` -> Safely turn off server process\n\n` +
        `_Tip: Send any normal message in this Self-Chat to get an instant answer!_`;

      return { handled: true, reply: helpText };
    }

    default: {
      return {
        handled: true,
        reply: `❓ *Unknown Command*: \`/${command}\`\nSend \`/help\` for a list of available commands and model shortcuts.`
      };
    }
  }
}

function switchCloudModel(cloudMatch, sessionManager) {
  const apiKey = getOpenRouterApiKey();
  if (!apiKey) {
    return {
      handled: true,
      reply: '❌ *API Key Missing*: `OPENROUTER_API_KEY` is not found in `.env` file.'
    };
  }

  const oldModel = sessionManager.getActiveModel();
  sessionManager.setActiveModel(cloudMatch.id, 'openrouter');
  const clearedCount = sessionManager.clearAllHistories();

  return {
    handled: true,
    reply: `🌐 *Active Model Switched (Cloud API)*\n\n` +
           `• *Previous Model*: \`${oldModel}\`\n` +
           `• *Active Model*: *${cloudMatch.name}* (\`${cloudMatch.id}\`)\n` +
           `• *Provider*: OpenRouter Cloud API\n` +
           `• *Category*: ${cloudMatch.category}\n` +
           `• *Context Reset*: Cleared ${clearedCount} active conversation contexts.`
  };
}
