# 🤖 AI CallHub

> An AI-powered voice & chat sales assistant platform — Final Year Project (FYP)

AI CallHub is a full-stack web application that lets businesses create **AI sales agents** that talk to customers over **live phone calls**, answer questions from their **own knowledge base** (PDF/DOCX), and chat in real time. Every call gets an **AI-generated summary**, a **dashboard with charts**, and an optional **audio recording** playable back in the browser.

---

## ✨ Features

### 🤖 AI Sales Agents
- Create multiple AI agents, each with a role, company name & greeting ("TechLite Computers Sales Agent")
- Active agent answers every incoming call/chat automatically

### 📚 Smart Knowledge Base
- Upload **PDF / DOCX** documents
- AI searches + answers strictly from your uploaded knowledge (grounded answers, no hallucinations of facts)

### 📞 Live Voice Calls (Telnyx)
- One-click call from the dashboard to your phone
- Two-way AI + customer conversation with real-time transcription
- Signed webhooks + real-time media-stream audio

### 🧠 AI Call Summary
- After every call, AI auto-generates a 5-section summary:
  Customer Need · Agent's Response · Objection · Outcome · Next Step

### 📊 Dashboard Analytics
- Weekly call volume line chart (last 7 days)
- Call status doughnut chart (completed / failed / pending / calling)

### 💬 Real-time Chat
- Asymmetric WebSocket chat between customer and AI agent

### 👤 Authentication & Security
- JWT-based login, account verification email, password reset
- Role-aware access, token expiry handling

### 💳 Subscriptions (optional)
- Stripe payment + mock mode for demos

---

## 🛠 Tech Stack

| Layer      | Technology |
|------------|------------|
| Backend    | Node.js + Express |
| Database   | MongoDB + Mongoose |
| AI         | Google Gemini (primary) + OpenAI (fallback) |
| Voice      | Telnyx Voice / Call Control |
| Chat       | WebSocket (`ws`) |
| Payments   | Stripe (mock/live) |
| Frontend   | EJS + Tailwind CSS + Chart.js |
| Auth       | JSON Web Tokens (JWT) + bcrypt |

---

## 📁 Project Structure

```
ai-call-agent/
├── .env.example          # Copy to .env and fill values
├── index.js              # Server entry point
├── config/               # DB connection
├── models/               # Mongoose schemas (User, Call, Agent, Knowledge...)
├── controllers/          # Business logic per resource
├── routes/               # Express routers
├── middlewares/          # auth, errorHandler
├── services/             # AI logic (aiService, promptService)
├── validators/           # Input validation
├── uploads/              # Uploaded knowledge files (git-ignored)
└── AI-CallHub/           # Frontend (EJS views, JS, CSS, assets)
```

---

## 🚀 Getting Started

### 1️⃣ Prerequisites
- **Node.js** v18+ (v22 recommended) — [nodejs.org](https://nodejs.org)
- **MongoDB** — [MongoDB Atlas](https://www.mongodb.com/cloud/atlas) (free tier)
- **Gemini API Key** — [aistudio.google.com/apikey](https://aistudio.google.com/apikey)
- **Telnyx account** + a Voice/Call Control number and API key — [portal.telnyx.com](https://portal.telnyx.com)
- (Local webhook testing only) **Ngrok** — [ngrok.com](https://ngrok.com)

### 2️⃣ Clone & Install
```bash
git clone <your-repo-url>
cd ai-call-agent
npm install
```

### 3️⃣ Configure Environment
```bash
# Windows (PowerShell)
Copy-Item .env.example .env

# Linux / macOS
cp .env.example .env
```
Then edit `.env` and fill in your keys (MongoDB URI, Gemini key, Telnyx keys...).

### 4️⃣ Start the Server
```bash
npm run dev     # development (auto-restart)
# or
npm start       # production
```
Server runs at **http://localhost:3000**

### 5️⃣ Configure Telnyx (for real phone calls)
In your Telnyx Voice API application, set the webhook to:

```
https://your-domain.com/telnyx/incoming   (POST, API v2)
```

Then set these in `.env` / Render:

```env
TELNYX_API_KEY=...
TELNYX_CONNECTION_ID=...
TELNYX_PHONE_NUMBER=+1xxxxxxxxxx   # the number you bought (caller ID)
MY_PHONE_NUMBER=+92xxxxxxxxxxxx    # destination number that should ring
TELNYX_WEBHOOK_URL=https://your-domain.com   # base URL only, no path
TELNYX_PUBLIC_KEY=...              # Ed25519 public key for signature checks
```

`TELNYX_WEBHOOK_URL` must be the **base URL** — the app appends `/telnyx/incoming` itself.
Incoming webhooks are rejected unless the Ed25519 signature verifies.

> For local testing you can tunnel with `ngrok http 3000` and use that URL as
> `TELNYX_WEBHOOK_URL`, but the Telnyx dashboard webhook must point to the same URL.

### 6️⃣ Create an Admin (user management)

New accounts are regular users. The `/users` management API requires
`isAdmin`, so promote your account once:

```bash
node scripts/make-admin.js you@example.com
```

Run it against the same `MONGO_URI` your server uses (locally or on the
server). Log out/in afterwards so the JWT picks up the new flag.

---

## 📞 How Voice Calls Work (Flow)

```
You click "Start AI Voice Call" in the dashboard
        │
        ▼
POST /telnyx/start-call  → Telnyx places a call to your phone
        │
        ▼
Telnyx POSTs signed events to /telnyx/incoming
        │
        ▼
call.answered → outbound: AI speaks company/services intro → media stream opens / inbound: media stream opens, customer speaks first
        │
        ▼
Your speech → Gemini transcription → AI reply spoken back
        │
        ▼
call.hangup → transcript + AI summary saved on the Call
```

Real phone calls are handled only by Telnyx. Recordings are disabled in the
Telnyx outbound profile, so call details show transcript and summary, not audio.

---

## 🔌 Key API Endpoints

| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/api/auth/register` | Create account |
| POST | `/api/auth/login` | Login (returns JWT) |
| POST | `/api/agents` | Create agent |
| GET  | `/api/agents` | List my agents |
| POST | `/api/calls` | Create a browser "AI call" |
| GET  | `/api/calls` | List my calls |
| GET  | `/api/calls/:id` | Single call (transcript + summary) |
| POST | `/telnyx/start-call` | Start a real phone call via Telnyx |
| POST | `/telnyx/incoming` | Signed Telnyx call-event webhook |
| GET  | `/api/dashboard/stats` | Chart data (weekly + status) |

---

## ✅ Available Demo Account

For quick testing of the dashboard & charts:
- **Email:** `fyp.test.demo@gmail.com`
- **Password:** `Test@12345`

This demo account has a sales agent, a laptop catalog knowledge base, and sample call history with a populated dashboard.

---

## ⚠️ Notes about AI Providers
- **Gemini** is the primary AI (free tier ~5 requests/min).
- **OpenAI** is used as an automatic fallback if Gemini fails or credits run out.
- If a call is made without either AI response, the raw transcript text is used as the summary fallback so the app never breaks.

---

## 📄 License
This is an academic Final Year Project and is not licensed for production commercial use without permission.

---

Made with ❤️ for the **Final Year Project**.
