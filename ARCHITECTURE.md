# 🏗️ AI CallHub — System Architecture

This document explains how the system is organized and how a request flows through it.

---

## 1. High-Level Overview

```
                        ┌──────────────────────────────────────────────┐
                        │                 CLIENT (Browser)              │
                        │   EJS views + Tailwind + Chart.js + WebSocket │
                        └──────────────┬───────────────────────────────┘
                                       │  HTTPS / JSON
                                       ▼
                        ┌──────────────────────────────────────────────┐
                        │            EXPRESS SERVER (index.js)          │
                        │  routes ─▶ controllers ─▶ services ─▶ models  │
                        └───┬─────────┬───────────┬───────────┬─────────┘
                            │         │           │           │
               ┌────────────▼──┐  ┌───▼─────────┐ │  ┌────────▼────────┐
               │   MongoDB      │  │ Gemini/OpenAI│ │  │   Telnyx Voice   │
               │   (Mongoose)   │  │   (AI)       │ │  │  (Call Control) │
               └───────────────┘  └─────────────┘ │  └─────────────────┘
                                                   │    Stripe (payments)
                                                   ▼
                                            WebSocket (chat)
```

**Three "personalities":**
1. **Web/API** — browser ↔ Express ↔ MongoDB ↔ AI (auth, agents, calls, dashboard)
2. **Voice** — Telnyx ↔ signed webhooks ↔ Express ↔ AI ↔ media stream
3. **Chat (real-time)** — WebSocket ↔ Express ↔ AI

---

## 2. Folder Responsibilities

```
index.js
  └── Express app: static files, JSON parsing, EJS rendering, route mounting,
      error handler, server bootstrap

config/
  └── db.js                  # Mongoose connection

models/
  ├── user.js                # User, JWT auth, verification
  ├── agent.js               # AI Sales Agent (role, company, greeting, active flag)
  ├── call.js                # Call record (customer, transcript, summary,
  │                          #   status, duration, Telnyx call/session IDs)
  ├── knowledge.js           # Uploaded knowledge base entries
  ├── chat.js                # Chat messages
  └── chatSession.js         # Chat conversation sessions

controllers/                 # Business logic (thin layer between routes & services)
  ├── userController.js      # register / login / verify / profile
  ├── agentController.js     # CRUD agents
  ├── callController.js      # CRUD calls + stored transcripts/summaries
  ├── dashboardController.js # dashboard statistics
  ├── knowledgeController.js # knowledge CRUD + upload
  ├── chatController.js      # chat endpoints
  ├── realtimeController.js  # WebSocket handlers
  ├── subscriptionController.js # Stripe plans/subscriptions
  ├── telnyxController.js    # Telnyx call control + signed webhooks
  └── asteriskController.js  # Optional Asterisk/AMI calling

services/                    # Reusable business/AI logic
  ├── aiService.js           # generateAIResponse() + generateCallSummary()
  ├── promptService.js       # prompt templates (agent context + knowledge)
  ├── knowledgeService.js    # knowledge retrieval for grounding
  ├── pdfService.js          # PDF/DOCX text extraction (pdf-parse, mammoth)
  ├── emailService.js        # Nodemailer (verify/forgot password)
  └── telnyxService.js       # Telnyx REST client + media-stream auth

routes/                      # Thin Express routers -> controllers
middlewares/
  ├── auth.js                # JWT verification
  └── errorHandler.js        # central error handler

validators/                  # request body validation
uploads/                     # uploaded knowledge files (git-ignored)

AI-CallHub/                  # FRONTEND
  ├── views/                 # EJS templates (rendered server-side)
  ├── js/                    # browser JS (fetch + Chart.js + WebSocket)
  ├── css/                   # styles
  ├── assets/                # images/favicon
  └── libs/                  # client libraries
```

---

## 3. Request Lifecycle (Example: "Give me my calls")

```
1. Browser  ── GET /api/calls  +  Header: Authorization: Bearer <JWT>
2. routes/callRoutes.js   ── matches route
3. middlewares/auth.js    ── verifies JWT, attaches req.user.id
4. controllers/callController.js ── getCalls()
5. models/call.js         ── Call.find({ user: req.user.id }).populate("agent")
6. MongoDB returns docs   ── express .json() sends response
```

---

## 4. Voice Call Flow (Telnyx + AI)

```
User clicks "Start AI Voice Call" in dashboard
   │
   ▼
POST /telnyx/start-call  (auth: Bearer JWT)
   │
   ▼
telnyxController.startCall()
   • telnyxService.makeOutboundCall({ to: MY_PHONE_NUMBER,
                                      from: TELNYX_PHONE_NUMBER })
   • correlation (userId / callId) is sent as base64 `client_state`
   │
   ▼
Telnyx rings YOUR phone from the purchased Telnyx number
   │
   ▼
Signed webhooks -> POST /telnyx/incoming
   • Ed25519 signature verified (TELNYX_PUBLIC_KEY) before parsing
   • call.answered -> onAnswered()
       - loads the user's active agent
       - creates a Call record (status: "calling", Telnyx IDs saved)
       - if outbound (client_state.userId): speaks a short company/services opening via Telnyx <Speak>
       - opens a signed media-stream WebSocket for customer audio (inbound calls stay silent until the customer speaks)
   │
   ▼
Customer speaks ── media stream -> Gemini transcription
   • aiService.generateAIResponse(customerText, agentRole, userId)
       - injects agent context + knowledge base into the prompt
       - calls Gemini (fallback: OpenAI)
   • Telnyx Speak plays the AI reply out loud
   │
   ▼
Conversation continues until the user says goodbye / call ends
   │
   ▼
call.hangup -> onHangup()
   • transcript + 5-section summary saved on the Call
   • status -> "completed", duration recorded
```

Telnyx call recording is started on `call.answered` (before media streaming,
to avoid `record_start`/streaming conflict). When Telnyx sends
`call.recording.saved`, the recording URL (valid for 10 minutes) is downloaded
immediately and stored privately in MongoDB. Call Details plays it through the
authenticated `GET /api/calls/:id/recording` endpoint (JWT `Authorization`
header, never a query-string token). If Telnyx native recording is unavailable,
the media-stream WebSocket keeps an inbound-audio WAV fallback.

---

## 5. AI Summary Format

`generateCallSummary()` produces a structured summary with these sections:

```
Customer Need:
Agent's Response:
Objection:
Outcome:
Next Step:
```

**Robustness (fallback chain):**
1. Gemini → 2. OpenAI → 3. raw transcript substring
So a summary is **always** produced, even if an AI provider fails or has no credits.

---

## 6. AI Provider Strategy

```
generateAIResponse() / generateCallSummary()
      │
      ├── Primary:  Gemini  (gemini-2.5-flash)   ✓ fast, free tier
      │
      └── Fallback: OpenAI  (gpt-4.1-mini)       when Gemini fails / rate-limited
```

- Model names: Gemini `gemini-2.5-flash`, OpenAI `gpt-4.1-mini`
- Knowledge is injected into the prompt so answers stay grounded in your docs.
- `gpt-4.1-mini` is used (NOT the older `gpt-4-mini` which no longer resolves).

---

## 7. Database Schema (Core Models)

**Call**
```
user           ObjectId → User
agent          ObjectId → Agent
customerName   String
phoneNumber    String
customerMessage, aiReply, transcript, callSummary   String
status         String   (completed / failed / pending / calling)
duration       Number
startedAt / endedAt      Date
provider                String   (telnyx / asterisk)
telnyxCallControlId     String
telnyxCallSessionId     String
```

**Agent**
```
user           ObjectId → User
companyName, role, greeting   String
isActive       Boolean
knowledge      [ObjectId]  (linked knowledge entries)
```

---

## 8. Security Notes
- Passwords hashed with **bcrypt**.
- Routes protected with **JWT** (`middlewares/auth.js`).
- `.env` holds all secrets and is **git-ignored** — never commit it.
- The recording **stream** endpoint verifies the JWT (`?token=`) before returning audio, so recordings are private to their owner.
