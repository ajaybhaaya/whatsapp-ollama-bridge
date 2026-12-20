/**
 * index.js
 * Production-grade WhatsApp-to-Ollama Bridge Bot
 * 
 * Features:
 * - Direct local Ollama LLM integration (http://localhost:11434) with Qwen 2.5 Coder 7B
 * - Rock-solid Self-Chat ("Message Yourself") detection with multi-device bare JID normalization
 * - Dual event listener (message + message_create) with LRU deduplication
 * - 8-Hour automatic server shutdown with status tracking
 * - Persistent LocalAuth with stale lock cleaner for Windows
 * - Offline backlog message filtering to prevent restart storms
 * - Sliding context window & strict admin command router (/allow, /deny, /model, /clear, /status, /shutdown)
 * - Temporary contact auto-reply permissions with countdown expiration
 * - Keep-alive session health watchdog & graceful shutdown handlers
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { execSync } from 'child_process';
import pkg from 'whatsapp-web.js';
const { Client, LocalAuth } = pkg;
import qrcode from 'qrcode-terminal';

import { sessionManager } from './sessionManager.js';
import { handleAdminCommand } from './commandRouter.js';
import { generateChatResponse, checkOllamaHealth } from './ollamaClient.js';
import { generateCloudChatResponse } from './apiClient.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Record exact bot startup timestamp (seconds)
// Discard messages older than 2 minutes prior to launch to bypass offline backlog
const BOT_START_TIME = Math.floor(Date.now() / 1000);

// In-memory sets for deduplication and echo prevention
const botSentMessageIds = new Set();
const processedMessageIds = new Set();
const recentBotOutgoingTexts = new Map(); // text -> expireTimestamp

export function recordBotOutgoing(text) {
  if (!text) return;
  const normalized = text.trim();
  recentBotOutgoingTexts.set(normalized, Date.now() + 5000);
}

export function isBotOutgoingEcho(text) {
  if (!text) return false;
  const normalized = text.trim();
  const expire = recentBotOutgoingTexts.get(normalized);
  if (expire) {
    if (Date.now() < expire) {
      recentBotOutgoingTexts.delete(normalized);
      return true;
    }
    recentBotOutgoingTexts.delete(normalized);
  }
  return false;
}

// Periodically clean message ID caches
setInterval(() => {
  if (botSentMessageIds.size > 1000) {
    const arr = Array.from(botSentMessageIds);
    arr.slice(0, 500).forEach((id) => botSentMessageIds.delete(id));
  }
  if (processedMessageIds.size > 2000) {
    const arr = Array.from(processedMessageIds);
    arr.slice(0, 1000).forEach((id) => processedMessageIds.delete(id));
  }
  const now = Date.now();
  for (const [k, exp] of recentBotOutgoingTexts.entries()) {
    if (exp <= now) recentBotOutgoingTexts.delete(k);
  }
}, 60000).unref();

/**
 * Strip device IDs (:1, :0, etc.) from WhatsApp JID to get clean user digits:
 * e.g. "919876543210:4@c.us" -> "919876543210@c.us"
 */
export function getBareJid(jid) {
  if (!jid) return '';
  const str = typeof jid === 'object' ? (jid._serialized || jid.$1 || jid.user || '') : jid.toString();
  const atSplit = str.split('@');
  const userDigits = atSplit[0].split(':')[0].replace(/[^0-9]/g, '');
  const server = atSplit[1] || 'c.us';
  return userDigits ? `${userDigits}@${server}` : '';
}

export function getDigits(jid) {
  if (!jid) return '';
  const str = typeof jid === 'object' ? (jid._serialized || jid.$1 || jid.user || '') : jid.toString();
  return str.split('@')[0].split(':')[0].replace(/[^0-9]/g, '');
}

/**
 * Detect system-installed Chrome or Edge on Windows
 */
function getBrowserExecutablePath() {
  const candidatePaths = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    (process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Google\\Chrome\\Application\\chrome.exe') : null),
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
  ];

  for (const p of candidatePaths) {
    if (p && fs.existsSync(p)) {
      return p;
    }
  }
  return undefined;
}

/**
 * Clean Chromium lockfiles on Windows before launch
 * Prevents "Target closed" or "Session locked" errors when restarting after downtime.
 */
function cleanStaleSessionLocks(dataPath = './.wwebjs_auth') {
  try {
    // 1. Terminate any orphaned chrome processes associated with this bridge session
    if (process.platform === 'win32') {
      try {
        execSync(
          'powershell -NoProfile -NonInteractive -Command "Get-CimInstance Win32_Process -Filter \\"Name = \'chrome.exe\'\\" | Where-Object { $_.CommandLine -like \'*whatsapp-ollama-bridge*\' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"',
          { stdio: 'ignore', timeout: 5000 }
        );
      } catch (e) {}
    }

    // 2. Clean stale Chromium lock files
    const sessionDir = path.resolve(dataPath, 'session');
    if (!fs.existsSync(sessionDir)) return;

    const lockFiles = ['SingletonLock', 'SingletonCookie', 'SingletonSocket'];
    for (const file of lockFiles) {
      const filePath = path.join(sessionDir, file);
      if (fs.existsSync(filePath)) {
        try {
          fs.unlinkSync(filePath);
          console.log(`[SessionRecovery] Cleaned stale Chromium lock: ${file}`);
        } catch (err) {}
      }
    }

    const defaultLock = path.join(sessionDir, 'Default', 'LOCK');
    if (fs.existsSync(defaultLock)) {
      try {
        fs.unlinkSync(defaultLock);
        console.log(`[SessionRecovery] Cleaned stale Chromium lock: Default/LOCK`);
      } catch (err) {}
    }
  } catch (err) {
    console.warn('[SessionRecovery] Lock check warning:', err.message);
  }
}

let client = null;
let watchdogInterval = null;
let autoShutdownTimer = null;
let autoShutdownTimestamp = null;
let isShuttingDown = false;
let consecutiveHealthFailures = 0;

/**
 * Build and initialize WhatsApp Client
 */
function createWhatsAppClient() {
  cleanStaleSessionLocks('./.wwebjs_auth');

  const execPath = getBrowserExecutablePath();
  const puppeteerConfig = {
    headless: true,
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-accelerated-2d-canvas',
      '--no-first-run',
      '--no-zygote',
      '--disable-gpu',
      '--disable-extensions',
      '--disable-background-networking',
      '--disable-default-apps',
      '--mute-audio'
    ],
    timeout: 90000
  };

  if (execPath) {
    console.log(`[BrowserEngine] Using system browser: ${execPath}`);
    puppeteerConfig.executablePath = execPath;
  }

  const newClient = new Client({
    authStrategy: new LocalAuth({
      dataPath: './.wwebjs_auth'
    }),
    puppeteer: puppeteerConfig
  });

  return newClient;
}

/**
 * Setup Event Handlers for WhatsApp Client
 */
function setupClientEvents(cli) {
  // 1. QR Code Event
  cli.on('qr', (qr) => {
    console.log('\n======================================================');
    console.log(' [WhatsApp Bridge] Scan QR Code with your WhatsApp Mobile:');
    console.log('======================================================\n');
    qrcode.generate(qr, { small: true });
    console.log('\nOpen WhatsApp > Settings > Linked Devices > Link a Device\n');
  });

  // 2. Authentication Successful
  cli.on('authenticated', () => {
    console.log('[WhatsApp Bridge] Session authenticated successfully.');
  });

  // 3. Auth Failure
  cli.on('auth_failure', (msg) => {
    console.error('[WhatsApp Bridge] Authentication failure:', msg);
  });

  // 3b. Client Error Handler (Prevents unhandled EventEmitter crash)
  cli.on('error', (err) => {
    console.error('[WhatsApp Bridge] Client internal error:', err?.message || err);
  });

  // 4. Client Ready
  cli.on('ready', async () => {
    consecutiveHealthFailures = 0;

    // Resolve bare Admin JID (e.g. 919876543210@c.us)
    let myBareJid = getBareJid(cli.info?.wid || cli.info?.me);
    if (!myBareJid) {
      myBareJid = sessionManager.getAdminJid();
    }
    if (myBareJid) {
      sessionManager.setAdminJid(myBareJid);
      sessionManager.addSelfJid(myBareJid);
    }

    // Discover user's Linked Identity (LID)
    let myLidBare = sessionManager.getUserLid();
    try {
      if (cli.pupPage && typeof cli.pupPage.evaluate === 'function') {
        const detectedLid = await cli.pupPage.evaluate(() => {
          try {
            const userPrefs = window.require('WAWebUserPrefsMeUser');
            const lidObj = userPrefs?.getMaybeMeLidUser();
            return lidObj?._serialized || (lidObj?.user ? `${lidObj.user}@lid` : null);
          } catch (e) {
            return null;
          }
        });
        if (detectedLid) {
          myLidBare = getBareJid(detectedLid);
          sessionManager.setUserLid(myLidBare);
          console.log(` [WhatsApp LID]: ${myLidBare}`);
        }
      }
    } catch (e) {}

    if (myLidBare) {
      sessionManager.addSelfJid(myLidBare);
    }

    console.log('\n======================================================');
    console.log(` [WhatsApp Bridge] Connected as: ${cli.info?.pushname || 'User'} (${myBareJid || 'pending'})`);
    console.log(` [Active Model]: ${sessionManager.getActiveModel()}`);
    console.log(` [Admin Self-Chat]: Enabled`);

    // Setup 8-Hour Automatic Shutdown Timer
    const autoShutdownHours = sessionManager.config.bot?.autoShutdownHours || 8;
    const autoShutdownMs = autoShutdownHours * 3600 * 1000;
    autoShutdownTimestamp = Date.now() + autoShutdownMs;
    const shutdownDateStr = new Date(autoShutdownTimestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

    console.log(` [Auto-Shutdown]: Active for ${autoShutdownHours} hours (will shut down at ${shutdownDateStr})`);
    console.log('======================================================\n');

    // Arm 8-Hour Auto-Shutdown Timer
    if (autoShutdownTimer) clearTimeout(autoShutdownTimer);
    autoShutdownTimer = setTimeout(async () => {
      console.log('\n======================================================');
      console.log(` [Auto-Shutdown] ${autoShutdownHours} hours session duration reached. Shutting down...`);
      console.log('======================================================\n');

      if (myBareJid) {
        try {
          const exitMsg = `🛑 *Server Auto-Shutdown*\n\nThe ${autoShutdownHours}-hour session duration limit has elapsed. The bridge server is shutting down cleanly.`;
          recordBotOutgoing(exitMsg);
          const sent = await cli.sendMessage(myBareJid, exitMsg);
          if (sent?.id?.id) botSentMessageIds.add(sent.id.id);
          if (sent?.id?._serialized) botSentMessageIds.add(sent.id._serialized);
        } catch (e) {}
      }

      await handleShutdown('AUTO_SHUTDOWN_8_HOURS');
    }, autoShutdownMs);

    // Check Ollama health on startup
    const options = sessionManager.getOllamaOptions();
    checkOllamaHealth(options.baseUrl).then((h) => {
      if (h.ok) {
        console.log(`[Ollama Daemon] 🟢 Connected (v${h.version}, ping: ${h.latencyMs}ms)`);
      } else {
        console.warn(`[Ollama Daemon] ⚠️ Warning: Ollama is unreachable at ${options.baseUrl}: ${h.error}`);
      }
    });

    // Send startup welcome message to Self-Chat (non-blocking)
    if (myBareJid) {
      (async () => {
        try {
          const activeModel = sessionManager.getActiveModel();
          const helloMsg = `🚀 *WhatsApp-to-Ollama Bridge Online*\n\n` +
                           `• *Active Model*: \`${activeModel}\`\n` +
                           `• *Auto-Shutdown*: ⏱️ Active for ${autoShutdownHours}h (until ${shutdownDateStr})\n` +
                           `• *Status*: Ready for chat & admin commands.\n` +
                           `• Send \`/help\` to inspect available commands.`;
          recordBotOutgoing(helloMsg);
          await deliverReply(cli, null, myBareJid, helloMsg);
        } catch (err) {
          console.warn('[Startup] Note: Could not deliver startup greeting to Self-Chat:', err.message);
        }
      })();
    }

    // Start Session Keep-Alive & Health Watchdog
    startWatchdog(cli);
  });

  // 5. Dual Message Listeners with Deduplication
  const onIncoming = async (msg) => {
    try {
      await handleMessage(cli, msg);
    } catch (err) {
      console.error('[MessageHandler] Unhandled error processing message:', err);
    }
  };

  cli.on('message_create', onIncoming);
  cli.on('message', onIncoming);

  // 6. Disconnected Event (Auto-reconnect)
  cli.on('disconnected', async (reason) => {
    console.warn(`[WhatsApp Bridge] Client disconnected. Reason: ${reason}`);
    stopWatchdog();

    if (!isShuttingDown) {
      console.log('[WhatsApp Bridge] Scheduling reconnection in 5 seconds...');
      setTimeout(() => {
        reconnectClient();
      }, 5000);
    }
  });
}

/**
 * Core Message Processing Pipeline
 */
export async function handleMessage(cli, msg) {
  if (!msg || !msg.id) return;

  const msgId = msg.id._serialized || msg.id.id;

  // Deduplicate events (message vs message_create)
  if (processedMessageIds.has(msgId)) {
    return;
  }
  processedMessageIds.add(msgId);

  // Echo prevention: Ignore messages sent by this bot instance
  if (botSentMessageIds.has(msg.id.id) || botSentMessageIds.has(msgId)) {
    return;
  }

  const text = (msg.body || '').trim();
  if (!text) return;

  const fromMe = Boolean(msg.fromMe);

  // Echo prevention by recently sent bot text signatures for outgoing messages
  if (fromMe && isBotOutgoingEcho(text)) {
    return;
  }

  // Backlog filter: only during the first 15 seconds of startup, discard historical messages older than 10 minutes
  const isInitialSync = (Date.now() / 1000) < (BOT_START_TIME + 15);
  if (isInitialSync && msg.timestamp && msg.timestamp < (BOT_START_TIME - 600)) {
    return;
  }

  // Ignore status updates, protocol stanzas, broadcasts
  if (msg.isStatus || msg.type === 'protocol' || msg.broadcast) {
    return;
  }

  // Ignore group chats, channels, newsletters, and broadcasts completely
  const isGroup = msg.from?.endsWith('@g.us') || msg.to?.endsWith('@g.us');
  const isChannel = msg.from?.endsWith('@newsletter') || msg.to?.endsWith('@newsletter') ||
                    msg.from?.endsWith('@broadcast') || msg.to?.endsWith('@broadcast');
  if (isGroup || isChannel) {
    return;
  }

  // Resolve Bare JIDs (digits@c.us or digits@lid)
  let myBareJid = getBareJid(cli.info?.wid || cli.info?.me || sessionManager.getAdminJid());
  let myDigits = getDigits(myBareJid);
  let myLidBare = getBareJid(cli.info?.lid || cli.info?.me?.lid || sessionManager.getUserLid());
  let myLidDigits = getDigits(myLidBare);

  const fromBare = getBareJid(msg.from);
  const fromDigits = getDigits(fromBare);

  const toBare = getBareJid(msg.to);
  const toDigits = getDigits(toBare);

  const remoteBare = getBareJid(msg.id?.remote);
  const remoteDigits = getDigits(remoteBare);

  // -----------------------------------------------------------------
  // DETERMINING SENDER ROLE & CHAT TYPE
  // -----------------------------------------------------------------
  
  // A. Self-Chat ("Message Yourself")
  // In modern WhatsApp Multi-Device, personal outgoing messages to @lid or to own numbers are Self-Chat
  const isLidTarget = (toBare && toBare.endsWith('@lid')) || (remoteBare && remoteBare.endsWith('@lid'));
  const isKnownSelfTarget = (toBare && sessionManager.isSelf(toBare)) || (remoteBare && sessionManager.isSelf(remoteBare));

  const isSelfChat = fromMe && (
    !toDigits ||
    !toBare ||
    toDigits === fromDigits ||
    toBare === fromBare ||
    isLidTarget ||
    isKnownSelfTarget ||
    (myDigits && toDigits === myDigits) ||
    (myBareJid && toBare === myBareJid) ||
    (myLidBare && (toBare === myLidBare || remoteBare === myLidBare)) ||
    (myLidDigits && (toDigits === myLidDigits || remoteDigits === myLidDigits)) ||
    (remoteBare && (remoteBare === myBareJid || (myDigits && remoteDigits === myDigits)))
  );

  // Dynamically record and synchronize any discovered self identifiers
  if (isSelfChat) {
    if (toBare) sessionManager.addSelfJid(toBare);
    if (remoteBare) sessionManager.addSelfJid(remoteBare);
    if (fromBare) sessionManager.addSelfJid(fromBare);
    if (fromBare && fromBare.endsWith('@c.us') && sessionManager.getAdminJid() !== fromBare) {
      sessionManager.setAdminJid(fromBare);
      console.log(`[AdminSync] Dynamically synchronized Admin JID to logged-in user: ${fromBare}`);
    }
  }

  // B. Admin check (Self-Chat OR message from configured adminPhoneNumber OR user command starting with '/')
  const configuredAdminDigits = sessionManager.config.bot?.adminPhoneNumber 
    ? getDigits(sessionManager.config.bot.adminPhoneNumber)
    : null;
  const isExternalAdmin = configuredAdminDigits && fromDigits === configuredAdminDigits;
  const isCommandFromMe = fromMe && text.startsWith('/');

  const isAdmin = isSelfChat || isExternalAdmin || isCommandFromMe;

  // Verbose trace log in console
  console.log(`[MSG] ID:${(msg.id.id || '').slice(0, 10)}.. | fromMe:${fromMe} | From:${fromBare} | To:${toBare || 'self'} | Text:"${text.length > 50 ? text.slice(0, 50) + '...' : text}"`);

  // -----------------------------------------------------------------
  // SCENARIO 1: Admin Message (Self-Chat, Authorized Admin, or Slash Command)
  // -----------------------------------------------------------------
  if (isAdmin) {
    // 1. Intercept Admin Commands starting with '/'
    if (text.startsWith('/')) {
      const replyTarget = isSelfChat 
        ? (toBare || remoteBare || fromBare || myBareJid) 
        : (fromMe ? (toBare || fromBare) : fromBare);

      const cmdContext = {
        sessionManager,
        currentChatJid: isSelfChat ? (toBare || remoteBare || fromBare || myBareJid) : (fromMe ? toBare : fromBare),
        botStartTime: BOT_START_TIME * 1000,
        baseUrl: sessionManager.getOllamaOptions().baseUrl,
        autoShutdownTimestamp,
        requestShutdown: (reason) => handleShutdown(reason)
      };

      console.log(`[AdminCommand] Executing '${text}' for ${replyTarget}...`);
      const cmdResult = await handleAdminCommand(text, cmdContext);

      if (cmdResult.handled) {
        recordBotOutgoing(cmdResult.reply);
        try {
          await deliverReply(cli, msg, replyTarget, cmdResult.reply);
          console.log(`[AdminCommandReply] ✅ Command reply delivered to ${replyTarget}`);
        } catch (sendErr) {
          console.error(`[AdminCommandReplyError] Failed to deliver reply to ${replyTarget}:`, sendErr.message);
        }
        return;
      }
    }

    // 2. Normal text in Self-Chat / Admin -> Send to AI
    if (isSelfChat || isExternalAdmin) {
      const targetChatJid = isSelfChat 
        ? (toBare || remoteBare || fromBare || myBareJid) 
        : fromBare;
      await processAIChat(cli, targetChatJid, msg, text, true);
      return;
    }
  }

  // -----------------------------------------------------------------
  // SCENARIO 2: Outgoing message sent by User to someone else
  // -----------------------------------------------------------------
  if (fromMe) {
    // User sent a normal message from their phone to another contact.
    // Bot must NEVER interfere with the user's manual personal conversations!
    return;
  }

  // -----------------------------------------------------------------
  // SCENARIO 3: Incoming message from Third-Party Contact
  // -----------------------------------------------------------------
  // The bot operates strictly as a personal AI assistant in Self-Chat.
  // All incoming messages from third parties are safely ignored.
  console.log(`[AccessControl] 🛡️ Ignored incoming message from third-party contact ${fromBare || msg.from}: "${text.slice(0, 30)}..."`);
  return;
}

/**
 * Execute AI Inference (Local Ollama or Cloud API) with Non-Blocking Typing State & Error Handling
 */
export async function processAIChat(cli, targetJid, msg, promptText, isAdmin) {
  // Safe typing indicator: Send non-blocking, never wait or hang on getChat
  if (sessionManager.config.bot?.typingIndicator !== false) {
    (async () => {
      try {
        const chat = await Promise.race([
          msg.getChat(),
          new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 500))
        ]).catch(() => null);
        if (chat && typeof chat.sendStateTyping === 'function') {
          await chat.sendStateTyping();
        }
      } catch (e) {}
    })();
  }

  const options = sessionManager.getOllamaOptions();
  const activeModel = sessionManager.getActiveModel();
  const activeProvider = sessionManager.getActiveProvider();

  // Retrieve existing history & build updated context
  const history = sessionManager.getHistory(targetJid);
  const updatedHistory = [...history, { role: 'user', content: promptText }];

  const startTime = Date.now();
  console.log(`[AI] Querying '${activeModel}' via ${activeProvider.toUpperCase()} for ${targetJid}...`);

  try {
    let replyText = '';
    if (activeProvider === 'openrouter') {
      replyText = await generateCloudChatResponse(activeModel, updatedHistory, options);
    } else {
      replyText = await generateChatResponse(
        options.baseUrl,
        activeModel,
        updatedHistory,
        options
      );
    }

    const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
    console.log(`[AI] ✅ Response generated in ${elapsed}s (${replyText.length} chars). First 80: "${replyText.slice(0, 80)}..."`);

    // Save turn to history
    sessionManager.addMessage(targetJid, 'user', promptText);
    sessionManager.addMessage(targetJid, 'assistant', replyText);

    // Stop typing indicator (non-blocking)
    (async () => {
      try {
        const chat = await Promise.race([
          msg.getChat(),
          new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 500))
        ]).catch(() => null);
        if (chat && typeof chat.clearState === 'function') {
          await chat.clearState();
        }
      } catch (e) {}
    })();

    // Register text to echo prevention
    recordBotOutgoing(replyText);

    // Deliver the reply to WhatsApp with multi-fallback strategy
    await deliverReply(cli, msg, targetJid, replyText);

  } catch (err) {
    // Clear typing state
    (async () => {
      try {
        const chat = await Promise.race([
          msg.getChat(),
          new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 500))
        ]).catch(() => null);
        if (chat && typeof chat.clearState === 'function') {
          await chat.clearState();
        }
      } catch (e) {}
    })();

    console.error(`[AIError] ❌ Error with model ${activeModel} (${activeProvider}):`, err.message);
    console.error(`[AIError] Stack:`, err.stack || '(no stack)');

    let errorMessage;
    if (err.message && err.message.includes('Model missing')) {
      errorMessage = `⚠️ *Model missing. Use /model to switch to an installed model.*`;
    } else if (isAdmin) {
      errorMessage = `⚠️ *AI Error*\n\n• *Model*: \`${activeModel}\` (${activeProvider})\n• *Reason*: ${err.message}\n\n_Check /help for available local and cloud models._`;
    } else {
      errorMessage = `_Sorry, the AI service is currently busy or experiencing a delay. Please try again shortly._`;
    }

    recordBotOutgoing(errorMessage);

    try {
      await deliverReply(cli, msg, targetJid, errorMessage);
    } catch (e) {
      console.error(`[AIError] Failed to deliver error message:`, e.message);
    }
  }
}

/**
 * Robust multi-fallback message delivery.
 * Tries, in order:
 *   1. cli.sendMessage(targetJid, text) with 30s timeout
 *   2. msg.reply(text) with 15s timeout
 *   3. cli.sendMessage(msg.from, text) — raw from JID
 * Logs detailed diagnostics on every failure path.
 */
async function deliverReply(cli, msg, targetJid, text) {
  // Strategy 1: Direct cli.sendMessage to bare JID
  try {
    console.log(`[Deliver] Attempt 1: cli.sendMessage("${targetJid}", ${text.length} chars)...`);
    const sent = await Promise.race([
      cli.sendMessage(targetJid, text),
      new Promise((_, reject) => setTimeout(() => reject(new Error('sendMessage timeout (30s)')), 30000))
    ]);
    if (sent?.id?.id) botSentMessageIds.add(sent.id.id);
    if (sent?.id?._serialized) botSentMessageIds.add(sent.id._serialized);
    console.log(`[Deliver] ✅ Strategy 1 succeeded: message delivered to ${targetJid}`);
    return;
  } catch (err1) {
    console.warn(`[Deliver] ⚠️ Strategy 1 failed (cli.sendMessage): ${err1.message}`);
  }

  // Strategy 2: msg.reply()
  try {
    if (typeof msg.reply === 'function') {
      console.log(`[Deliver] Attempt 2: msg.reply(${text.length} chars)...`);
      const sent = await Promise.race([
        msg.reply(text),
        new Promise((_, reject) => setTimeout(() => reject(new Error('msg.reply timeout (15s)')), 15000))
      ]);
      if (sent?.id?.id) botSentMessageIds.add(sent.id.id);
      if (sent?.id?._serialized) botSentMessageIds.add(sent.id._serialized);
      console.log(`[Deliver] ✅ Strategy 2 succeeded: msg.reply delivered`);
      return;
    }
  } catch (err2) {
    console.warn(`[Deliver] ⚠️ Strategy 2 failed (msg.reply): ${err2.message}`);
  }

  // Strategy 3: Try raw msg.from JID (may include device suffix)
  const rawFrom = typeof msg.from === 'object' ? (msg.from._serialized || msg.from) : msg.from;
  if (rawFrom && rawFrom !== targetJid) {
    try {
      console.log(`[Deliver] Attempt 3: cli.sendMessage("${rawFrom}", ${text.length} chars)...`);
      const sent = await Promise.race([
        cli.sendMessage(rawFrom, text),
        new Promise((_, reject) => setTimeout(() => reject(new Error('sendMessage-raw timeout (15s)')), 15000))
      ]);
      if (sent?.id?.id) botSentMessageIds.add(sent.id.id);
      if (sent?.id?._serialized) botSentMessageIds.add(sent.id._serialized);
      console.log(`[Deliver] ✅ Strategy 3 succeeded: delivered via raw from JID ${rawFrom}`);
      return;
    } catch (err3) {
      console.warn(`[Deliver] ⚠️ Strategy 3 failed: ${err3.message}`);
    }
  }

  console.error(`[Deliver] ❌ ALL delivery strategies failed for ${targetJid}. Message NOT delivered.`);
}

/**
 * Session Watchdog: Keep-Alive Pings & Health Checks
 * Detects frozen headless Chromium pages after long sleep/downtime.
 */
function startWatchdog(cli) {
  stopWatchdog();

  watchdogInterval = setInterval(async () => {
    if (isShuttingDown || !cli) return;

    try {
      const state = await Promise.race([
        cli.getState(),
        new Promise((_, reject) => setTimeout(() => reject(new Error('State check timeout')), 10000))
      ]);

      if (state === 'CONNECTED') {
        consecutiveHealthFailures = 0;
      } else {
        consecutiveHealthFailures++;
        console.warn(`[Watchdog] Session state is '${state}' (fail count: ${consecutiveHealthFailures})`);
      }
    } catch (err) {
      consecutiveHealthFailures++;
      console.warn(`[Watchdog] Session ping failed (${consecutiveHealthFailures}/3): ${err.message}`);
    }

    // Auto-recover if session has frozen for 3 consecutive checks
    if (consecutiveHealthFailures >= 3) {
      console.error('[Watchdog] Consecutive health check failures exceeded threshold. Triggering session recovery...');
      consecutiveHealthFailures = 0;
      reconnectClient();
    }
  }, 60000); // Check every 60 seconds
}

function stopWatchdog() {
  if (watchdogInterval) {
    clearInterval(watchdogInterval);
    watchdogInterval = null;
  }
}

/**
 * Destroy existing client and re-initialize cleanly
 */
async function reconnectClient() {
  if (isShuttingDown) return;

  console.log('[Reconnection] Destroying stale WhatsApp client...');
  stopWatchdog();

  try {
    if (client) {
      await client.destroy();
    }
  } catch (err) {
    console.warn('[Reconnection] Warning during client destroy:', err.message);
  }

  console.log('[Reconnection] Initializing fresh WhatsApp client...');
  client = createWhatsAppClient();
  setupClientEvents(client);
  client.initialize().catch((err) => {
    console.error('[Reconnection] Failed to re-initialize client:', err.message);
  });
}

/**
 * Graceful Process Shutdown
 */
async function handleShutdown(signal) {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log(`\n[Shutdown] Reason: ${signal}. Closing WhatsApp session cleanly...`);

  stopWatchdog();
  if (autoShutdownTimer) clearTimeout(autoShutdownTimer);

  try {
    if (client) {
      await client.destroy();
      console.log('[Shutdown] WhatsApp client destroyed.');
    }
  } catch (err) {
    console.warn('[Shutdown] Error destroying client:', err.message);
  }

  // Save state
  sessionManager.saveConfig();
  console.log('[Shutdown] State saved. Server shutdown complete.');
  process.exit(0);
}

// Register termination signals
process.on('SIGINT', () => handleShutdown('SIGINT'));
process.on('SIGTERM', () => handleShutdown('SIGTERM'));

// Catch unhandled errors without crashing ungracefully
process.on('uncaughtException', (err) => {
  console.error('[UncaughtException]', err);
});
process.on('unhandledRejection', (reason) => {
  console.error('[UnhandledRejection]', reason);
});

// ==========================================
// BOOTSTRAP BOT (When executed directly)
// ==========================================
const isTestRun = process.env.TEST_MODE === 'true' || 
  (process.argv[1] && path.basename(process.argv[1]).toLowerCase().includes('test-bridge'));
const isDirectRun = !isTestRun;

if (isDirectRun) {
  console.log('----------------------------------------------------');
  console.log(' Starting WhatsApp-to-Ollama Production Bridge Bot');
  console.log(' Default Model: qwen2.5-coder:3b (Fastest CPU)');
  console.log(' Cloud API: Enabled (OpenRouter GPT, Claude, Gemini, Codex)');
  console.log('----------------------------------------------------');

  client = createWhatsAppClient();
  setupClientEvents(client);
  client.initialize().catch((err) => {
    console.error('[InitializationError] Failed to initialize client:', err);
  });
}
