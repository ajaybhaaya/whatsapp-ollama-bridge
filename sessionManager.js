/**
 * sessionManager.js
 * Manages per-user conversation contexts, sliding context windows,
 * and system configuration for the personal WhatsApp AI assistant.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const CONFIG_FILE = path.join(__dirname, 'config.json');

class SessionManager {
  constructor() {
    /** @type {Map<string, Array<{role: 'user'|'assistant', content: string}>>} */
    this.histories = new Map();

    /** @type {Set<string>} */
    this.knownSelfJids = new Set();
    /** @type {Set<string>} */
    this.knownSelfDigits = new Set();

    /** @type {object} */
    this.config = this.loadConfig();

    if (this.config.bot?.adminJid) this.addSelfJid(this.config.bot.adminJid);
    if (this.config.bot?.adminLid) this.addSelfJid(this.config.bot.adminLid);
    if (this.config.bot?.adminPhoneNumber) this.addSelfJid(this.config.bot.adminPhoneNumber);
  }

  // ==========================================
  // CONFIG MANAGEMENT
  // ==========================================

  loadConfig() {
    try {
      if (fs.existsSync(CONFIG_FILE)) {
        const raw = fs.readFileSync(CONFIG_FILE, 'utf-8');
        return JSON.parse(raw);
      }
    } catch (err) {
      console.error('[SessionManager] Failed to read config.json:', err.message);
    }

    return {
      ollama: {
        baseUrl: 'http://127.0.0.1:11434',
        activeModel: 'qwen2.5-coder:3b',
        activeProvider: 'ollama',
        timeoutMs: 60000,
        keepAlive: '30m'
      },
      bot: {
        systemPrompt: 'You are a concise, helpful personal AI assistant on WhatsApp.',
        typingIndicator: true,
        maxHistoryLength: 20,
        adminJid: null,
        adminPhoneNumber: null,
        autoShutdownHours: 8
      }
    };
  }

  saveConfig() {
    try {
      fs.writeFileSync(CONFIG_FILE, JSON.stringify(this.config, null, 2), 'utf-8');
      return true;
    } catch (err) {
      console.error('[SessionManager] Failed to save config.json:', err.message);
      return false;
    }
  }

  getActiveModel() {
    return this.config.ollama?.activeModel || 'qwen2.5-coder:3b';
  }

  getActiveProvider() {
    return this.config.ollama?.activeProvider || 'ollama';
  }

  setActiveModel(modelName, provider = 'ollama') {
    if (!this.config.ollama) this.config.ollama = {};
    this.config.ollama.activeModel = modelName;
    this.config.ollama.activeProvider = provider;
    this.saveConfig();
  }

  getAdminJid() {
    return this.config.bot?.adminJid || null;
  }

  setAdminJid(jid) {
    if (!this.config.bot) this.config.bot = {};
    this.config.bot.adminJid = jid;
    if (jid) this.addSelfJid(jid);
    this.saveConfig();
  }

  getUserLid() {
    return this.config.bot?.adminLid || null;
  }

  setUserLid(lid) {
    if (!this.config.bot) this.config.bot = {};
    this.config.bot.adminLid = lid;
    if (lid) this.addSelfJid(lid);
    this.saveConfig();
  }

  addSelfJid(jid) {
    if (!jid) return;
    const str = typeof jid === 'object' ? (jid._serialized || jid.$1 || jid.user || '') : jid.toString();
    const clean = str.trim();
    if (clean) this.knownSelfJids.add(clean);
    const digits = this.extractBareDigits(clean);
    if (digits) this.knownSelfDigits.add(digits);
  }

  isSelf(jid) {
    if (!jid) return false;
    const str = typeof jid === 'object' ? (jid._serialized || jid.$1 || jid.user || '') : jid.toString();
    const clean = str.trim();
    if (this.knownSelfJids.has(clean)) return true;
    const digits = this.extractBareDigits(clean);
    if (digits && this.knownSelfDigits.has(digits)) return true;
    return false;
  }

  getSystemPrompt() {
    return this.config.bot?.systemPrompt || '';
  }

  getMaxHistoryLength() {
    return this.config.bot?.maxHistoryLength || 20;
  }

  getOllamaOptions() {
    return {
      baseUrl: this.config.ollama?.baseUrl || 'http://127.0.0.1:11434',
      timeoutMs: this.config.ollama?.timeoutMs || 60000,
      keepAlive: this.config.ollama?.keepAlive || '30m',
      systemPrompt: this.getSystemPrompt()
    };
  }

  // ==========================================
  // CONVERSATION HISTORY (Context Memory)
  // ==========================================

  extractBareDigits(str) {
    if (!str) return '';
    const raw = typeof str === 'object' ? (str._serialized || str.$1 || str.user || '') : str.toString();
    return raw.split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
  }

  addMessage(jid, role, content) {
    if (!jid || !role || !content) return;
    const cleanKey = this.extractBareDigits(jid) || jid;

    if (!this.histories.has(cleanKey)) {
      this.histories.set(cleanKey, []);
    }

    const history = this.histories.get(cleanKey);
    history.push({ role, content });

    const maxLen = this.getMaxHistoryLength();
    if (history.length > maxLen) {
      this.histories.set(cleanKey, history.slice(history.length - maxLen));
    }
  }

  getHistory(jid) {
    const cleanKey = this.extractBareDigits(jid) || jid;
    return this.histories.get(cleanKey) || [];
  }

  clearHistory(jid) {
    const cleanKey = this.extractBareDigits(jid) || jid;
    const existed = this.histories.has(cleanKey);
    this.histories.delete(cleanKey);
    return existed;
  }

  clearAllHistories() {
    const count = this.histories.size;
    this.histories.clear();
    return count;
  }

  getStats() {
    let totalMessages = 0;
    for (const msgs of this.histories.values()) {
      totalMessages += msgs.length;
    }

    return {
      activeConversations: this.histories.size,
      totalBufferedMessages: totalMessages
    };
  }
}

export const sessionManager = new SessionManager();
export default sessionManager;
