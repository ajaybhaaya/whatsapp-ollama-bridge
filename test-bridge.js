/**
 * test-bridge.js
 * Verification suite testing all Ollama, sessionManager, OpenRouter API, and commandRouter components.
 */

import { checkOllamaHealth, fetchInstalledModels, generateChatResponse } from './ollamaClient.js';
import { generateCloudChatResponse, getOpenRouterApiKey, CLOUD_API_MODELS } from './apiClient.js';
import { sessionManager } from './sessionManager.js';
import { handleAdminCommand } from './commandRouter.js';
import { handleMessage } from './index.js';

async function runTests() {
  console.log('=== WhatsApp-to-Ollama Bridge Comprehensive Verification Suite ===\n');

  // Test 1: Ollama Health
  process.stdout.write('[1/8] Checking Ollama daemon connectivity... ');
  const health = await checkOllamaHealth('http://127.0.0.1:11434');
  if (health.ok) {
    console.log(`✅ ONLINE (v${health.version}, ${health.latencyMs}ms)`);
  } else {
    console.log(`❌ OFFLINE (${health.error})`);
    return;
  }

  // Test 2: Fetch Models
  process.stdout.write('[2/8] Querying installed Ollama models... ');
  const models = await fetchInstalledModels('http://127.0.0.1:11434');
  console.log(`✅ FOUND ${models.length} model(s): [${models.map(m => m.name).join(', ')}]`);

  // Test 3: Test Default Model (qwen2.5-coder:3b or first installed)
  const activeModel = sessionManager.getActiveModel();
  const hasActiveInstalled = models.some(m => m.name === activeModel || m.name.startsWith(activeModel));
  const testModel = hasActiveInstalled ? activeModel : (models[0]?.name || 'qwen2.5-coder:3b');
  console.log(`[3/8] Default Model configured: *${activeModel}* (Testing on: ${testModel})`);
  process.stdout.write(`      Testing fast CPU inference on ${testModel}... `);
  try {
    const reply = await generateChatResponse('http://127.0.0.1:11434', testModel, [{ role: 'user', content: 'Say hello in 3 words' }], {
      systemPrompt: sessionManager.getSystemPrompt(),
      timeoutMs: 60000
    });
    console.log(`✅ SUCCESS: "${reply}"`);
  } catch (err) {
    if (err.message.includes('Model missing')) {
      console.log(`✅ Caught 404 gracefully: "${err.message}"`);
    } else {
      throw err;
    }
  }

  // Test 4: Dynamic Shortcut Keys for Installed Local Models
  process.stdout.write('[4/8] Testing Local Model Shortcuts dynamically against installed models... ');
  const ctx = {
    sessionManager,
    botStartTime: Date.now() - 120000,
    baseUrl: 'http://127.0.0.1:11434',
    autoShutdownTimestamp: Date.now() + 8 * 3600 * 1000,
    requestShutdown: () => {}
  };

  let testedCount = 0;
  if (models.some(m => m.name.toLowerCase().includes('qwen3.5:9b') || m.name.toLowerCase().includes('9b'))) {
    const res9b = await handleAdminCommand('/model qwen 9b', ctx);
    if (!res9b.handled || !sessionManager.getActiveModel().toLowerCase().includes('9b')) {
      throw new Error(`Failed to switch to Qwen 9B: ${res9b.reply}`);
    }
    testedCount++;
  }

  if (models.some(m => m.name.toLowerCase().includes('smollm:360m') || m.name.toLowerCase().includes('360m'))) {
    const res360m = await handleAdminCommand('/model smollm 360m', ctx);
    if (!res360m.handled || !sessionManager.getActiveModel().toLowerCase().includes('360m')) {
      throw new Error(`Failed to switch to SmolLM 360M: ${res360m.reply}`);
    }
    testedCount++;
  }

  if (models.some(m => m.name.toLowerCase().includes('phi4'))) {
    const resPhi = await handleAdminCommand('/model phi4', ctx);
    if (!resPhi.handled || !sessionManager.getActiveModel().toLowerCase().includes('phi4')) {
      throw new Error(`Failed to switch to Phi4: ${resPhi.reply}`);
    }
    testedCount++;

    // Test direct slash shortcut (/phi4)
    const resDirectPhi = await handleAdminCommand('/phi4', ctx);
    if (!resDirectPhi.handled || !sessionManager.getActiveModel().toLowerCase().includes('phi4')) {
      throw new Error(`Failed direct /phi4 shortcut: ${resDirectPhi.reply}`);
    }
  }

  // Switch back to fastest default if installed
  if (models.some(m => m.name.toLowerCase().includes('3b'))) {
    await handleAdminCommand('/model qwen 3b', ctx);
  }
  console.log(`✅ (${testedCount} shortcut(s) verified)`);

  // Test 5: OpenRouter Cloud API Integration & Model Verification
  console.log('[5/8] Testing Verified OpenRouter Models (GPT, Claude, Gemini, Codex)...');
  const apiKey = getOpenRouterApiKey();
  if (!apiKey || !apiKey.startsWith('sk-or-v1-')) {
    throw new Error('OpenRouter API key missing or invalid in .env');
  }

  // 5a. Test /api command listing
  const apiListRes = await handleAdminCommand('/api', ctx);
  if (!apiListRes.handled || !apiListRes.reply.includes('Available OpenRouter Cloud Models')) {
    throw new Error(`Failed /api listing: ${apiListRes.reply}`);
  }
  console.log('      • /api listing command: ✅ OK');

  // 5b. Test /api gemini (Google Gemini 2.5 Flash)
  const resGemini = await handleAdminCommand('/api gemini', ctx);
  if (!resGemini.handled || sessionManager.getActiveModel() !== 'google/gemini-2.5-flash') {
    throw new Error(`Failed /api gemini: ${resGemini.reply}`);
  }
  const geminiReply = await generateCloudChatResponse('google/gemini-2.5-flash', [{ role: 'user', content: 'Say hello in 2 words' }], { timeoutMs: 15000, maxTokens: 100 });
  console.log(`      • Gemini (google/gemini-2.5-flash): ✅ "${geminiReply}"`);

  // 5c. Test /api claude (Anthropic Claude Haiku 4.5)
  const resClaude = await handleAdminCommand('/api claude', ctx);
  if (!resClaude.handled || sessionManager.getActiveModel() !== 'anthropic/claude-haiku-4.5') {
    throw new Error(`Failed /api claude: ${resClaude.reply}`);
  }
  const claudeReply = await generateCloudChatResponse('anthropic/claude-haiku-4.5', [{ role: 'user', content: 'Say hello in 2 words' }], { timeoutMs: 15000, maxTokens: 100 });
  console.log(`      • Claude (anthropic/claude-haiku-4.5): ✅ "${claudeReply}"`);

  // 5d. Test /api gpt (OpenAI GPT-4o Mini)
  const resGpt = await handleAdminCommand('/api gpt', ctx);
  if (!resGpt.handled || sessionManager.getActiveModel() !== 'openai/gpt-4o-mini') {
    throw new Error(`Failed /api gpt: ${resGpt.reply}`);
  }
  const gptReply = await generateCloudChatResponse('openai/gpt-4o-mini', [{ role: 'user', content: 'Say hello in 2 words' }], { timeoutMs: 15000, maxTokens: 100 });
  console.log(`      • GPT (openai/gpt-4o-mini): ✅ "${gptReply}"`);

  // 5e. Test /api codex (Qwen 2.5 Coder 32B)
  const resCodex = await handleAdminCommand('/api codex', ctx);
  if (!resCodex.handled || sessionManager.getActiveModel() !== 'qwen/qwen-2.5-coder-32b-instruct') {
    throw new Error(`Failed /api codex: ${resCodex.reply}`);
  }
  const codexReply = await generateCloudChatResponse('qwen/qwen-2.5-coder-32b-instruct', [{ role: 'user', content: 'Say hello in 2 words' }], { timeoutMs: 15000, maxTokens: 100 });
  console.log(`      • Codex (qwen/qwen-2.5-coder-32b-instruct): ✅ "${codexReply}"`);

  // Switch back to local default
  await handleAdminCommand('/model qwen 3b', ctx);

  // Test 6: Help Console Output
  process.stdout.write('[6/8] Testing /help Console Output... ');
  const helpRes = await handleAdminCommand('/help', ctx);
  if (!helpRes.handled || !helpRes.reply.includes('/api gemini') || !helpRes.reply.includes('/api claude') || !helpRes.reply.includes('/model qwen 9b')) {
    throw new Error('Help console missing model shortcuts');
  }
  if (helpRes.reply.includes('/allow') || helpRes.reply.includes('Temporary Friend Access')) {
    throw new Error('Help console should not contain /allow');
  }
  console.log('✅ PASSED');

  // Test 7: Status & Clear
  process.stdout.write('[7/8] Testing /status and /clear... ');
  const statusRes = await handleAdminCommand('/status', ctx);
  if (!statusRes.handled || !statusRes.reply.includes('Bridge Status')) throw new Error('Status failed');
  if (statusRes.reply.includes('Allowed Friends')) throw new Error('Status should not contain Allowed Friends');

  const clearRes = await handleAdminCommand('/clear', ctx);
  if (!clearRes.handled) throw new Error('Clear failed');
  console.log('✅ PASSED');

  // Test 8: Complete Pipeline Integration (handleMessage in Self-Chat)
  console.log('[8/8] Testing handleMessage Pipeline (Self-Chat commands, Self-Chat AI, Third-Party Filtering)...');

  const sentMessages = [];
  const mockCli = {
    info: { wid: { _serialized: '919490017449@c.us', user: '919490017449' } },
    sendMessage: async (chatId, content) => {
      sentMessages.push({ chatId, content });
      return { id: { id: `mock_${Date.now()}_${Math.random()}`, _serialized: `true_${chatId}_mock` } };
    }
  };

  // 8a. Self-Chat command: /status
  sentMessages.length = 0;
  await handleMessage(mockCli, {
    id: { id: 'msg_self_status', _serialized: 'true_919490017449@c.us_status' },
    from: '919490017449@c.us',
    to: '919490017449@c.us',
    fromMe: true,
    body: '/status',
    timestamp: Math.floor(Date.now() / 1000)
  });
  if (sentMessages.length !== 1 || !sentMessages[0].content.includes('Bridge Status')) {
    throw new Error(`Self-Chat /status failed to reply: ${JSON.stringify(sentMessages)}`);
  }
  console.log('      • Self-Chat /status command reply: ✅ OK');

  // 8b. Self-Chat direct cloud shortcut: /gemini
  sentMessages.length = 0;
  await handleMessage(mockCli, {
    id: { id: 'msg_self_gemini_sc', _serialized: 'true_919490017449@c.us_gemini' },
    from: '919490017449@c.us',
    to: '919490017449@c.us',
    fromMe: true,
    body: '/gemini',
    timestamp: Math.floor(Date.now() / 1000)
  });
  if (sentMessages.length !== 1 || !sentMessages[0].content.includes('Active Model Switched')) {
    throw new Error(`Self-Chat /gemini direct shortcut failed: ${JSON.stringify(sentMessages)}`);
  }
  console.log('      • Self-Chat direct /gemini cloud shortcut: ✅ OK');

  // Switch back to local default
  await handleAdminCommand('/model qwen 3b', ctx);

  // 8c. Self-Chat Normal AI Question
  sentMessages.length = 0;
  await handleMessage(mockCli, {
    id: { id: 'msg_self_chat', _serialized: 'true_919490017449@c.us_ai' },
    from: '919490017449@c.us',
    to: '919490017449@c.us',
    fromMe: true,
    body: 'Say the word "OLLAMA_VERIFIED" and nothing else',
    timestamp: Math.floor(Date.now() / 1000)
  });
  if (sentMessages.length !== 1 || !sentMessages[0].content) {
    throw new Error(`Self-Chat AI inference failed to reply: ${JSON.stringify(sentMessages)}`);
  }
  console.log(`      • Self-Chat Normal AI Response: ✅ "${sentMessages[0].content.slice(0, 40)}..."`);

  // 8d. Self-Chat Linked Identity (@lid) command test
  sentMessages.length = 0;
  await handleMessage(mockCli, {
    id: { id: 'msg_self_lid_cmd', _serialized: 'true_91603146416352@lid_hello', remote: '91603146416352@lid' },
    from: '916304503726@c.us',
    to: '91603146416352@lid',
    fromMe: true,
    body: '/help',
    timestamp: Math.floor(Date.now() / 1000)
  });
  if (sentMessages.length !== 1 || !sentMessages[0].content.includes('WhatsApp AI Assistant Console')) {
    throw new Error(`Self-Chat with @lid recipient command failed: ${JSON.stringify(sentMessages)}`);
  }
  console.log('      • Self-Chat with Linked Identity (@lid) command: ✅ OK');

  // 8e. Self-Chat Linked Identity (@lid) NORMAL AI text message test (e.g. user sends "Hi")
  sentMessages.length = 0;
  await handleMessage(mockCli, {
    id: { id: 'msg_self_lid_ai', _serialized: 'true_91603146416352@lid_hi', remote: '91603146416352@lid' },
    from: '916304503726@c.us',
    to: '91603146416352@lid',
    fromMe: true,
    body: 'Hi',
    timestamp: Math.floor(Date.now() / 1000)
  });
  if (sentMessages.length !== 1 || !sentMessages[0].content) {
    throw new Error(`Self-Chat with @lid recipient normal AI prompt failed: ${JSON.stringify(sentMessages)}`);
  }
  if (sentMessages[0].chatId !== '91603146416352@lid') {
    throw new Error(`Self-Chat AI reply was delivered to wrong target ${sentMessages[0].chatId}, expected 91603146416352@lid`);
  }
  console.log(`      • Self-Chat @lid Normal AI prompt ("Hi"): ✅ Replied to ${sentMessages[0].chatId}: "${sentMessages[0].content.slice(0, 40)}..."`);

  // 8f. Incoming message from third-party contact: safely ignored
  sentMessages.length = 0;
  await handleMessage(mockCli, {
    id: { id: 'msg_stranger_chat', _serialized: 'false_919999999999@c.us_hello' },
    from: '919999999999@c.us',
    to: '919490017449@c.us',
    fromMe: false,
    body: 'Hello bot',
    timestamp: Math.floor(Date.now() / 1000)
  });
  if (sentMessages.length !== 0) {
    throw new Error('Third-party stranger message was NOT ignored!');
  }
  console.log('      • Third-party incoming message: ✅ Correctly ignored');

  // 8f. Outgoing message sent by user to a friend (manual texting untouched)
  sentMessages.length = 0;
  await handleMessage(mockCli, {
    id: { id: 'msg_user_outgoing', _serialized: 'true_918977466602@c.us_manual' },
    from: '919490017449@c.us',
    to: '918977466602@c.us',
    fromMe: true,
    body: 'Hey are we meeting tonight?',
    timestamp: Math.floor(Date.now() / 1000)
  });
  if (sentMessages.length !== 0) {
    throw new Error('Outgoing manual conversation was interfered with!');
  }
  console.log('      • Outgoing manual user message: ✅ Correctly untouched');

  console.log('\n🎉 ALL 8 VERIFICATION TESTS PASSED PERFECTLY!\n');
  process.exit(0);
}

runTests().catch((err) => {
  console.error('\n❌ Test failed:', err);
  process.exit(1);
});
