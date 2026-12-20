# 🚀 WhatsApp-to-Ollama Production Bridge Bot

A robust, production-grade WhatsApp bot built in Node.js that connects your personal WhatsApp account directly to your local [Ollama](https://ollama.ai) instance (`http://localhost:11434`).

Designed specifically for **Windows laptops** (16GB RAM, CPU-only inference), this bridge turns WhatsApp's **"Message Yourself" (Self-Chat)** into your personal AI command console and conversation interface, while keeping third-party contacts strictly blocked unless temporary access is explicitly granted.

---

## 🏗️ Core Architecture & Design

```
                     ┌────────────────────────────────────────────────────────┐
                     │                   WhatsApp Cloud Web                   │
                     └──────────────────────────┬─────────────────────────────┘
                                                │ (WebSocket Protocol)
                                                ▼
┌──────────────────────────────────────────────────────────────────────────────────────────────┐
│  WhatsApp-to-Ollama Bridge (Node.js)                                                          │
│                                                                                              │
│   ┌──────────────────────────────────────────────────────────────────────────────────────┐   │
│   │ index.js (Lifecycle, Session Watchdog, Backlog Filter, Reconnection Engine)           │   │
│   └───────────────┬──────────────────────────────────────────────────────┬───────────────┘   │
│                   │                                                      │                   │
│         [Self-Chat from Admin]                                  [Third-Party Contacts]       │
│                   │                                                      │                   │
│        Starts with '/' command?                                Is in permissions.json        │
│          /                 \                                     and not expired?            │
│       YES                   NO                                           │                   │
│        │                     │                                           │                   │
│        ▼                     ▼                                           ▼                   │
│ ┌──────────────┐     ┌─────────────────────────────────────────────────────────┐             │
│ │commandRouter │     │ sessionManager.js (Sliding Context Window History)      │             │
│ └──────────────┘     └───────────────────────────┬─────────────────────────────┘             │
│                                                  │                                           │
│                                                  ▼                                           │
│                              ┌──────────────────────────────────────┐                        │
│                              │ ollamaClient.js                      │                        │
│                              │ - WhatsApp Markdown Formatter        │                        │
│                              │ - <think> Strip, 30m Keep-Alive      │                        │
│                              └───────────────────┬──────────────────┘                        │
└──────────────────────────────────────────────────┼───────────────────────────────────────────┘
                                                   │ HTTP POST /api/chat
                                                   ▼
                              ┌──────────────────────────────────────┐
                              │ Local Ollama (http://localhost:11434)│
                              │ Models: Qwen 3.5, SmolLM, Gemma, etc.│
                              └──────────────────────────────────────┘
```

---

## 🛡️ Critical Bug Fixes Implemented in This Build

### 1. Stale Session / Reconnection Failure After Long Downtime (12–48+ Hours)
- **Automatic Chromium Lock Cleaner (`cleanStaleSessionLocks`)**: On Windows, stopping Node with `Ctrl+C` or a hard reboot often leaves stale `SingletonLock`, `SingletonCookie`, or `SingletonSocket` files in `.wwebjs_auth/session`. The bridge automatically inspects and removes these orphaned locks prior to launching Puppeteer, preventing the dreaded `Target closed` and initialization hangs.
- **Offline Backlog Message Filtering**: The bot records its startup timestamp (`BOT_START_TIME`). Any messages received with `msg.timestamp < BOT_START_TIME - 5` are instantly discarded. This prevents the bot from spamming replies or crashing when processing hundreds of unread messages accumulated while your laptop was asleep or offline.
- **Session Health Watchdog & Keep-Alive**: An automated 60-second watchdog pings `client.getState()`. If the headless session freezes or fails for 3 consecutive checks (typical after Windows sleep/hibernation), it triggers a clean client destruction and re-initialization sequence without dropping saved credentials.
- **Automatic Reconnection**: Listens to the `disconnected` event and re-initializes with backoff.
- **Graceful Shutdown**: Intercepts `SIGINT` and `SIGTERM` to safely flush `permissions.json`, persist configuration, destroy the browser cleanly, and exit.

### 2. Unreliable Command Parsing & Context Recognition
- **Strict Prefix Interception**: All messages in Self-Chat are evaluated by `commandRouter.js`. If text starts with `/`, it is intercepted **before** touching the LLM.
- **Echo & Self-Loop Prevention**: When the bot replies in Self-Chat, WhatsApp echoes that message back to the client with `fromMe: true`. The bridge registers outgoing message IDs in `botSentMessageIds` to permanently prevent infinite reply loops.
- **Per-User Sliding Context Window**: Manages conversation history (`role: user | assistant`) capped at `maxHistoryLength: 20` (10 turns). Keeps CPU inference fast and prevents context token explosion.
- **Model Switch Memory Wipe**: Switching models via `/model <name>` **automatically purges all conversation histories across all users** to prevent prompt template mismatches and hallucination across different model architectures.

---

## 📋 Required Admin Commands (Self-Chat Only)

| Command | Description | Example |
| :--- | :--- | :--- |
| `/allow <phone> <duration>` | Grants temporary AI auto-reply access to a contact (1m to 8h). | `/allow 9490017449 30m`<br>`/allow 8977466602 2 hours` |
| `/deny <phone>` | Immediately revokes access, removes from `permissions.json`, and wipes their context. | `/deny 9490017449` |
| `/model` | Queries local Ollama `/api/tags` and lists all installed models, highlighting the active one. | `/model` |
| `/model <shortcut or name>` | Switches local model using instant shortcut keys (wiping memory context). | `/model qwen 3b`<br>`/model phi4`<br>`/model qwen 9b`<br>`/model smollm 360m` |
| `/api` | Lists verified, active OpenRouter cloud models and live API status. | `/api` |
| `/api <shortcut or name>` | Switches immediately to a verified OpenRouter cloud model. | `/api gpt`<br>`/api claude`<br>`/api gemini`<br>`/api codex` |
| `/clear` | Wipes all stored conversation history for Self-Chat and all allowed contacts. | `/clear` |
| `/status` | Shows Ollama connection, ping latency, uptime, memory stats, and allowed contacts with remaining time. | `/status` |
| `/help` | Displays command cheat sheet and usage instructions. | `/help` |
| `/shutdown` | Safely turns off the server process. | `/shutdown` |

---

## 🌐 Verified OpenRouter Cloud Models

The bridge integrates seamlessly with your OpenRouter API key stored securely in `.env`.
All models have been verified live against OpenRouter's API endpoint:

| Family | Model Name | OpenRouter Model ID | Switch Command | Direct Shortcut |
| :--- | :--- | :--- | :--- | :--- |
| **GPT** | GPT-4o Mini | `openai/gpt-4o-mini` | `/api gpt` | `/gpt` |
| **Claude** | Claude Haiku 4.5 | `anthropic/claude-haiku-4.5` | `/api claude` | `/claude` |
| **Gemini** | Gemini 2.5 Flash | `google/gemini-2.5-flash` | `/api gemini` | `/gemini` (or `/xamarin`) |
| **Codex** | Qwen 2.5 Coder 32B | `qwen/qwen-2.5-coder-32b-instruct` | `/api codex` | `/codex` (or `/coder`) |

> [!NOTE]
> **Why Gemini 2.0 Flash failed with HTTP 404**: OpenRouter retired `google/gemini-2.0-flash-001`. We replaced it with the active, top-performing `google/gemini-2.5-flash`.
> **Token Optimization**: Cloud requests include an explicit `max_tokens: 1500` ceiling to prevent OpenRouter from pre-authorizing the entire 65k context window against your free key balance (which causes HTTP 402).

---

## ⚙️ Configuration (`config.json`)

```json
{
  "ollama": {
    "baseUrl": "http://localhost:11434",
    "activeModel": "qwen2.5-coder:3b",
    "activeProvider": "ollama",
    "timeoutMs": 180000,
    "keepAlive": "30m"
  },
  "bot": {
    "systemPrompt": "You are a concise, helpful, and highly capable personal AI assistant on WhatsApp.\n- Format responses specifically for WhatsApp: use single *bold* for emphasis, _italic_ sparingly, and bullet points (-) for lists.\n- Do NOT use markdown headers (###), markdown tables, or LaTeX ($).\n- Provide clear, direct, and actionable answers without unnecessary conversational fluff.",
    "typingIndicator": true,
    "maxHistoryLength": 20,
    "adminJid": null,
    "adminPhoneNumber": null,
    "autoShutdownHours": 8
  }
}
```

- **`activeModel: "qwen2.5-coder:3b"`**: Set as default for the fastest CPU token generation (~25-35 tok/sec) and top coding intelligence on a 16GB RAM laptop.
- **`activeProvider: "ollama"`**: Can switch between `"ollama"` (offline local) and `"openrouter"` (cloud API).
- **`autoShutdownHours: 8`**: Automatically terminates the server process after 8 hours of active connection.
- **`keepAlive: "30m"`**: Tells Ollama to keep the model loaded in RAM for 30 minutes after each query. This eliminates CPU model reload delays between messages!
- **`timeoutMs: 180000`**: 3-minute safety timeout for CPU inference on larger models (e.g., 7B or 9B).
- **`typingIndicator: true`**: Shows WhatsApp "typing..." status while Ollama generates a response.

---

## 🚀 Setup & Execution Guide (Windows)

### Step 1: Ensure Ollama is Running
Make sure Ollama is running in the background:
```powershell
ollama list
```
*(Verify your desired model is installed, e.g. `qwen3.5:9b` or `smollm:360m`)*

### Step 2: Navigate to Project Directory
```powershell
cd C:\Users\ajays\.gemini\antigravity\scratch\whatsapp-ollama-bridge
```

### Step 3: Install Dependencies
*(Dependencies are already installed in this directory! If ever reinstalling:)*
```powershell
npm.cmd install
```

### Step 4: Start the Bridge
```powershell
npm.cmd start
```

### Step 5: Link WhatsApp
1. A QR code will render directly in your Windows terminal.
2. Open **WhatsApp** on your mobile phone.
3. Tap **Settings (or 3 dots)** > **Linked Devices** > **Link a Device**.
4. Scan the terminal QR code.
5. The terminal will log:
   ```
   [WhatsApp Bridge] Session authenticated successfully.
   [WhatsApp Bridge] Connected as: Your Name (91XXXXXXXXXX@c.us)
   [Active Model]: qwen3.5:9b
   [Admin Self-Chat]: Enabled
   ```
6. Check your WhatsApp: You will receive a greeting in your **"Message Yourself" (Self-Chat)** indicating the bot is live!

---

## 💡 Keeping the Bot Running Permanently in Background

To keep the bot running in the background without keeping an open terminal window:

### Option A: Using PM2 (Recommended)
```powershell
# Install PM2 globally
npm.cmd install -g pm2

# Start the bridge bot
pm2 start index.js --name "whatsapp-ollama"

# View logs anytime
pm2 logs whatsapp-ollama

# Enable auto-restart on Windows reboot
npm.cmd install -g pm2-windows-startup
pm2-startup install
pm2 save
```

### Option B: Using a VBScript Background Runner (`run-background.vbs`)
A launcher script `run-background.vbs` is provided in the repository. Double-clicking it launches the bot silently in the background with zero visible console windows.
