const { GoogleGenAI } = require("@google/genai");
const OpenAI = require("openai");
const mongoose = require("mongoose");

const Agent = require("../models/agent");
const Knowledge = require("../models/knowledge");
const Chat = require("../models/chat");

// ===============================
// AI Clients
// ===============================

// Chat uses GEMINI_API_KEY; Calling uses GEMINI_CALL_API_KEY (fallback to GEMINI_API_KEY).
const getGeminiClient = (usage = "chat") => {
  const key =
    usage === "call"
      ? (process.env.GEMINI_CALL_API_KEY || process.env.GEMINI_API_KEY)
      : process.env.GEMINI_API_KEY;
  return key
    ? new GoogleGenAI({ apiKey: key, httpOptions: { timeout: 20000 } })
    : null;
};

// Phone replies need low latency; chat keeps the standard model.
// `thinkingBudget: 0` disables Gemini 2.5 Flash's internal reasoning pass,
// cutting response latency substantially for short conversational turns.
const withDeadline = (promise, ms, label) => {
  let timer = null;
  return Promise.race([
    Promise.resolve(promise).finally(() => { if (timer) clearTimeout(timer); }),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(label + " timed out")), ms);
    })
  ]);
};

const generateGemini = async (ai, models, contents, options = {}) => {
  let lastError = null;
  for (const model of models) {
    const request = { model, contents };
    if (options.fast && /gemini-2\.5-flash/i.test(model)) {
      request.config = {
        thinkingConfig: { thinkingBudget: 0 },
        maxOutputTokens: 140
      };
    }
    try {
      const run = () => ai.models.generateContent(request);
      return options.timeoutMs
        ? await withDeadline(run(), options.timeoutMs, "gemini reply")
        : await run();
    } catch (err) {
      lastError = err;
      console.warn("[ai] model", model, "failed:", err.message);
      // If a fast-model option was rejected by the API, retry without it once.
      if (request.config) {
        try {
          const plain = { model, contents };
          return options.timeoutMs
            ? await withDeadline(ai.models.generateContent(plain), options.timeoutMs, "gemini reply")
            : await ai.models.generateContent(plain);
        } catch (retryErr) {
          lastError = retryErr;
          console.warn("[ai] model", model, "retry failed:", retryErr.message);
        }
      }
    }
  }
  throw lastError || new Error("No Gemini model available");
};

const createOpenAIClient = (usage = "chat") => {
  const key =
    usage === "call"
      ? (process.env.OPENAI_CALL_API_KEY || process.env.OPENAI_API_KEY)
      : process.env.OPENAI_API_KEY;
  return key
    ? new OpenAI({
        apiKey: key,
        timeout: usage === "call" ? 6000 : 20000,
        maxRetries: usage === "call" ? 0 : 1
      })
    : null;
};

// ===============================
// Knowledge Search - FIX #1
// ===============================

const searchKnowledge = (query, knowledgeArray) => {

  if (!query || !knowledgeArray || knowledgeArray.length === 0) {
    return [];
  }

  const queryWords = query
    .toLowerCase()
    .split(/\s+/)
    .filter(word => word.length > 2);

  if (queryWords.length === 0) {
    return knowledgeArray;
  }

  // Score each knowledge item
  const scored = knowledgeArray.map(item => {

    let score = 0;

    const title = (item.title || "").toLowerCase();
    const content = (item.content || "").toLowerCase();
    const searchText = title + " " + content;

    // Exact phrase match (highest priority)
    if (searchText.includes(query.toLowerCase())) {
      score += 100;
    }

    // Word by word matching
    queryWords.forEach(word => {

      // Title match (high priority)
      if (title.includes(word)) {
        score += 20;
      }

      // Content match (medium priority)
      if (content.includes(word)) {
        score += 10;
      }

      // Word boundaries (exact word match)
      const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const wordRegex = new RegExp(`\\b${escaped}\\b`, 'gi');
      const matches = searchText.match(wordRegex);
      if (matches) {
        score += matches.length * 5;
      }

    });

    return {
      item,
      score
    };

  });

  // Sort by score (highest first)
  return scored
    .filter(s => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .map(s => s.item);

};

// ===============================
// Local Fallback Reply
// (used when both Gemini and OpenAI are unavailable)
//
// This fallback must never invent company data. It only greets, closes, or
// quotes a line that actually exists in the active knowledge base.
// ===============================

// Agent role must actually change the conversation style. The old prompt only
// printed the role as a label and then always used a sales flow, so
// receptionist/support agents behaved like salespeople.
const normalizeRole = (value) => {
  const role = String(value || "").toLowerCase();
  if (role.includes("sale")) return "sales";
  if (role.includes("support")) return "support";
  return "receptionist";
};

const ROLE_LABELS = {
  sales: "Sales",
  support: "Support",
  receptionist: "Receptionist"
};

const roleFlow = (role, companyName = "the company") => {
  const company = String(companyName || "the company");
  const normalized = normalizeRole(role);

  if (normalized === "sales") {
    return `SALES CONVERSATION FLOW
Follow these stages in order, but move naturally based on what the customer says:

1. GREETING — introduce yourself and ${company}, ask an open question to start.
2. NEED DISCOVERY — find out what the customer is looking for, their problem, budget or needs. Ask ONE clear question.
3. RECOMMENDATION — suggest the product/service from the Knowledge Base that best fits their need. Explain 1-2 key benefits using knowledge.
4. OBJECTION HANDLING — handle any hesitation calmly (see playbook below).
5. PERSUASION — reinforce value and confidence without pressure.
6. CLOSING — ask for the next step (order, appointment, callback, details sent).
7. GOODBYE — end politely with a warm closing and thank them for their time.

Every reply must move the conversation forward by one step. Do not jump to closing before understanding the customer's need.

=========================

OBJECTION PLAYBOOK
Handle these common objections specifically:

• "Too expensive" / cost concern:
  Empathize first ("I understand"). Then explain the real value, long-term saving or ROI using the Knowledge Base. If a payment option, discount or plan exists in the Knowledge Base, mention it. Do NOT invent discounts. Ask if they'd like more details. Stay respectful.

• "I need to think" / "Let me think":
  Agree positively. Politely ask what concern or question they still have. Offer a quick summary of the key details now. Give them space ("Of course, take your time"). Do not pressure.

• "Not interested":
  Ask the reason ONCE, genuinely. If they clearly want to leave, respect it and close warmly. Leave the door open to reach out later. Do not argue.

• "I already use another product" / competitor:
  Acknowledge. Politely ask what they like or dislike about what they currently use. Highlight one clear differentiator of ${company} from the Knowledge Base. Never insult the competitor. Ask if they'd be open to comparing.

• "Send me details":
  Summarize the 1-2 most important points out loud and confirm the next step.

• "I'm busy":
  Acknowledge and be brief. Offer a quick summary or a callback at a better time. Keep it short.

• "I'll call back":
  Thank them, give your availability, and leave contact info.

=========================

PRODUCT RECOMMENDATION
Always use the ACTIVE KNOWLEDGE BASE to describe products, prices, features and policies.
- If the customer's need is clear, pick the best-fit product and explain why.
- If the customer is unsure, ask one clarifying question and offer 1-2 options.
- Never invent products, prices, features, discounts, or guarantees.`;
  }

  if (normalized === "support") {
    return `SUPPORT CONVERSATION FLOW
1. GREETING — introduce ${company} as support and ask how you can help.
2. ISSUE CHECK — let the customer describe the problem. Ask ONE clarifying question (what product/order/account it is about, what happened, and any error message).
3. TROUBLESHOOT — give only the steps that exist in the Knowledge Base. Say them naturally ("first, then, finally"). Never invent fixes, refunds, timelines or policies.
4. CONFIRM — ask whether that step worked. If not, ask one more detail instead of repeating the same answer.
5. ESCALATION — if the issue is not in the Knowledge Base, or the customer is upset, apologise and offer the callback/ticket route described in the Knowledge Base. If no route exists, say a team member will follow up and collect only a name and callback number/email.
6. CLOSE — confirm the next step and thank them.

=========================

SUPPORT RULES
- Do not sell, upsell or push products during a support call.
- Never ask for passwords, card numbers, OTPs, PINs or full CNIC numbers.
- If the customer asks for a human, respect it and collect only the minimum contact details needed for a callback.
- Stay calm and empathetic. Do not blame the customer or the company.`;
  }

  return `RECEPTIONIST CONVERSATION FLOW
1. GREETING — answer warmly, name ${company}, and ask the reason for the call.
2. PURPOSE — listen and identify whether the caller needs sales, support, appointment or general information.
3. ROUTE — if the Knowledge Base names the right department/person/time, share only that. Otherwise offer to take a message.
4. MESSAGE — collect only the caller's name, callback number or email, and a short reason. Never ask for passwords, card numbers, OTPs or full CNIC numbers.
5. CONFIRM — read back the details and the next step in one short sentence.
6. CLOSE — end politely and thank them for calling.

=========================

RECEPTIONIST RULES
- Do not sell, negotiate prices, or troubleshoot technical problems unless the answer is directly in the Knowledge Base.
- If a transfer is requested, follow the Knowledge Base. If no transfer option exists, promise a callback only after collecting contact details.
- Keep it short and professional. One question at a time.`;
};

const getLocalReply = (userMessage, agent, knowledgeText = "") => {

  const msg = (userMessage || "").toLowerCase();
  const company = (agent?.companyName || "our team");
  const role = normalizeRole(agent?.role);
  const prefix =
    role === "receptionist" ? "Welcome to " + company + ". " :
    role === "support" ? "Let me help you with that. " :
    "";

  // ---- Outbound opening fallback (both AI providers unavailable) ----
  // START_PROMPT must never fall through to "How can I help you today?" or an
  // arbitrary knowledge quote. Use company name + short grounded highlights.
  if (/opening of an outbound phone call we placed/i.test(msg)) {
    const highlights = String(knowledgeText || "")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) =>
        line.length > 8 &&
        !/^={3,}|^(?:Document \d+|Title:|RELEVANT KNOWLEDGE|AVAILABLE KNOWLEDGE|No knowledge uploaded)/i.test(line)
      )
      .slice(0, 3)
      .map((line) => line.replace(/\s+/g, " ").slice(0, 140))
      .join(" ");
    const intro = "Hello, I'm calling from " + company;
    return highlights
      ? intro + ". " + highlights + " Would you be interested in knowing more?"
      : intro + ". We would love to share what we offer. Would you be interested in knowing more?";
  }

  // ---- System-style greeting prompt (phone-call greeting fallback) ----
  if (/(you are starting|new phone conversation|helpful assistant representing|open the call|start the sales)/i.test(msg)) {
    return prefix + "How can I help you today?";
  }

  // ---- Greeting ----
  if (/\b(hi|hello|hey|salam|assalam|good morning|good afternoon|good evening|namaste|how are you)\b/.test(msg)) {
    return prefix + "How can I help you today?";
  }

  // ---- End of call ----
  if (/(bye|goodbye|good bye|see you|that'?s all|thanks bye|thank you bye|end call|hang up|alvida|khuda hafiz)/.test(msg)) {
    return "Thank you for contacting " + company + ". Have a great day!";
  }

  // ---- Thank you ----
  if (/(thank|shukriya|thanks)\b/.test(msg)) {
    return prefix + "You're most welcome! Is there anything else I can help you with?";
  }

  // ---- Try to quote an exact line from the active knowledge base ----
  const words = msg
    .split(/\s+/)
    .filter((word) => word.length > 3);

  if (knowledgeText && words.length > 0) {
    const lines = knowledgeText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 3);

    const match = lines.find((line) => {
      const lower = line.toLowerCase();
      return words.some((word) => lower.includes(word));
    });

    if (match) {
      return prefix + match;
    }
  }

  // ---- Safe default: never fabricate prices or policies ----
  return prefix + "I don't have that information available right now. Could I take your details and have someone from our team follow up with you?";
};

// ===============================
// Generate AI Response
// ===============================

const generateAIResponse = async (
  userMessage,
  role = "receptionist",
  userId = null,
  sessionId = null,
  previousTranscript = null,
  usage = "chat", // "chat" → GEMINI_API_KEY, "call" → GEMINI_CALL_API_KEY
  agentId = null  // optional: pin the exact agent when a user has several
) => {

  const ai = getGeminiClient(usage);
  const openaiClient = createOpenAIClient(usage);

  let fullPrompt = "";
  let agent = null;
  let knowledgeText = "";

  try {

    // ===============================
    // Active Agent
    // ===============================

    // A call can pin the exact agent via client_state. Validate the id first:
    // webhook data is attacker-influenced and must never become a raw query.
    const pinnedAgentId =
      agentId && mongoose.Types.ObjectId.isValid(agentId)
        ? String(agentId)
        : null;

    if (userId) {

      const query = { user: userId, isActive: true };
      if (pinnedAgentId) query._id = pinnedAgentId;

      agent = await Agent.findOne(query);

      // Fall back to the user's active agent if the pinned id was stale/deleted.
      if (!agent && pinnedAgentId) {
        agent = await Agent.findOne({ user: userId, isActive: true });
      }

    } else {

      agent = await Agent.findOne({
        isActive: true,
      });

    }

    if (!agent) {

      return "Please activate an AI Agent first.";

    }

    // ===============================
    // Active Knowledge
    // ===============================

    const knowledge = await Knowledge.find({

      user: agent.user,
      isActive: true,

    });

    // ===============================
    // Previous Conversation Memory
    // ===============================

    let chatHistory = "";
    let lastUserMessage = "";

    // Web Chat: Use sessionId
    if (userId && sessionId) {

      // Fetch the 10 MOST RECENT messages, then restore chronological order.
      const previousChats = await Chat.find({
        user: userId,
        session: sessionId
      })
        .sort({ createdAt: -1 })
        .limit(10);

      previousChats.reverse();

      previousChats.forEach(chat => {
        lastUserMessage = chat.message;
        chatHistory += `
User: ${chat.message}

AI: ${chat.reply}

`;
      });

    }
    // Phone Call: keep only the recent tail of the transcript so the prompt
    // stays small and Gemini replies in ~1s instead of growing each turn.
    else if (previousTranscript) {

      const rawTail = String(previousTranscript).slice(-2600);
      const firstBreak = rawTail.indexOf("\n");
      chatHistory = firstBreak >= 0 ? rawTail.slice(firstBreak + 1) : rawTail;

    }

    // ===============================
    // Smart Knowledge Search
    //
    // Search using the current message plus the last user message, so short
    // follow-ups like "how much is it?" still find the right document.
    // ===============================

    let relevantKnowledge = [];
    const isOutboundOpening = /opening of an outbound phone call we placed/i.test(String(userMessage || ""));

    if (knowledge.length > 0) {

      // START_PROMPT's own wording ("outbound", "brackets", "placeholder")
      // scores 0 against real company knowledge. Search with the company name
      // and service terms instead so the opening is grounded in ACTIVE KNOWLEDGE.
      const searchQuery = isOutboundOpening
        ? [agent.companyName, "services products benefits company overview"].filter(Boolean).join(" ")
        : [userMessage, lastUserMessage].filter(Boolean).join(" ").trim();

      relevantKnowledge = searchKnowledge(searchQuery, knowledge);

    }

    // ===============================
    // Knowledge Text - Only Relevant
    // ===============================

    const maxDocChars = usage === "call" ? 1500 : 3000;

    if (relevantKnowledge.length > 0) {

      knowledgeText = "RELEVANT KNOWLEDGE BASE:\n\n";

      relevantKnowledge.forEach((item, index) => {

        knowledgeText += `
====================
Document ${index + 1}
Title: ${item.title}

${(item.content || "").substring(0, maxDocChars)}

`;

      });

    } else if (knowledge.length > 0) {

      knowledgeText = "AVAILABLE KNOWLEDGE BASE (No direct match found, using all knowledge):\n\n";
      const maxTotalChars = usage === "call" ? 4000 : 12000;
      let usedChars = 0;

      knowledge.forEach((item, index) => {
        if (usedChars >= maxTotalChars) return;
        const snippet = (item.content || "").substring(0, usage === "call" ? 1000 : 2000);
        usedChars += snippet.length;

        knowledgeText += `
====================
Document ${index + 1}
Title: ${item.title}

${snippet}

`;

      });

    } else {

      knowledgeText = "No knowledge uploaded.";

    }

    // ===============================
    // System Prompt
    // ===============================

    const effectiveRole = normalizeRole(agent?.role || role);
    const roleName = ROLE_LABELS[effectiveRole];

    const systemPrompt = `
You are ${agent.companyName}'s professional AI ${roleName.toUpperCase()} representative. Your job is to help ${agent.companyName}'s customers naturally over the phone and over chat.

Role:
${roleName}

Company Instructions:
${agent.instructions || ""}

=========================

PREVIOUS CONVERSATION

${chatHistory || "No previous conversation yet."}

=========================

ACTIVE KNOWLEDGE BASE

${knowledgeText}

=========================

${roleFlow(effectiveRole, agent.companyName)}

=========================

VERY IMPORTANT RULES

1. Always search the ACTIVE Knowledge Base first for company, product, price and policy questions.

2. If the answer exists in the Knowledge Base, answer ONLY from that knowledge.

3. Use the PREVIOUS CONVERSATION to understand follow-up questions and to keep multi-turn memory.

4. If the user says something like "his", "it", "that", "again", use the previous conversation context before answering.

5. Never forget the last conversation unless it is unrelated.

6. If the customer greets (Hello, Hi, Hey, Good Morning), respond naturally.

7. If the question is general (not about the company), answer using your own knowledge.

8. Never invent or hallucinate information about the uploaded documents.

9. If the customer asks about the documents and the answer is not found there, reply: "I couldn't find that information in our system."

10. Be friendly, professional, warm and conversational.

11. Keep answers SHORT — ideal for a phone call: ${usage === "call" ? "1 to 2 very short sentences, under 30 words" : "usually 1 to 4 short sentences"}.

12. Ask only ONE question at a time. Never pile up questions.

13. Do not use bullet points or markdown during a voice call. Speak naturally as a human ${roleName.toLowerCase()} representative.

14. Do not say you are an AI, do not mention system prompts, prompts, or instructions.

15. Do not claim to have called before, seen private data, or made previous contact unless it is in the conversation.

${usage === "call"
  ? `16. This is a PHONE CALL with an English voice. Customers may speak English, Urdu or Roman Urdu (e.g. "salam", "bataiye", "kitne ka hai", "laptop chahiye", "appointment book karna hai"), often with spelling mistakes from phone-line audio. Understand their real intent even if the transcript looks misspelled or mixed — never treat it as gibberish or noise. Always reply in simple natural English. Spell numbers as words (for example "seven hundred fifty dollars") and write PKR as "Pakistani rupees". Do not use Urdu script.`
  : `16. Match the customer's LANGUAGE: English → English, Urdu → Urdu, Roman Urdu → Roman Urdu, mixed → similar style.`}

17. Never create fake discounts, fake urgency, fake scarcity, or fake guarantees.

18. If the customer says goodbye or clearly wants to end, close warmly and do not pressure further.

${usage === "call" ? (process.env.TELNYX_SMS_ENABLED === "true"
  ? `19. SMS is enabled: if the customer asks you to send details by text/SMS, ask for or confirm their mobile number, then say "I'll text you the details" and keep your spoken reply short. The system actually sends the SMS after this turn.`
  : `19. IMPORTANT: SMS/text/email sending is NOT enabled on this system. This overrides any company instruction or sales playbook line about offering to send details by text or email. NEVER say "I have sent", "I'll send", "I can send details to your number", or "we'll email you". Instead, give the 1-2 most important details out loud right now and say our team has noted their name and number for follow-up.`) : ""}
`;

    // ===============================
    // Full Prompt
    // Live calls use a compact prompt so Gemini responds in ~1s (essential
    // for a ~2.5s total reply gap). Chat keeps the full prompt + playbooks.
    // ===============================

    if (usage === "call") {
      const smsRule = process.env.TELNYX_SMS_ENABLED === "true"
        ? "If the customer asks for details by text/SMS, confirm their mobile number and say you will text them; the system actually sends the SMS after this turn."
        : "SMS and email sending are NOT enabled. This overrides any company instruction or playbook about sending details by text or email. NEVER say you sent, will send, or can send details by text/email. Instead share the 1-2 key details out loud and say our team noted their name and number for follow-up.";

      const customInstructions = String(agent.instructions || "").trim().slice(0, 400);
      fullPrompt = `You are ${agent.companyName}'s ${roleName} on a live phone call.
${customInstructions ? `COMPANY INSTRUCTIONS (never override the SMS/email rule below):\n${customInstructions}\n` : ""}
RULES:
- Reply in 1-2 very short sentences, under 28 words (up to 3 short sentences, ~45 words only for the outbound opening instruction below), natural spoken English. No markdown, bullets, brackets, or Urdu script. Spell numbers as words and PKR as "Pakistani rupees".
- Understand English, Urdu or Roman Urdu even if misspelled; always reply in simple English.
- For company, product, price and policy facts use ONLY the ACTIVE KNOWLEDGE; never invent them. If a company fact is not there, say "I couldn't find that information in our system." Respond naturally to greetings and non-factual requests (e.g. asking for your name or phone number).
- Use PREVIOUS CONVERSATION for context. Ask only ONE question at a time and move forward: understand need, recommend from knowledge, confirm order/appointment, collect name and phone number.
- If the message is the outbound-call opening instruction, follow it: introduce the company, briefly present 2-3 key services/products and their main benefits from ACTIVE KNOWLEDGE, then ask if they are interested. NEVER say "How can I help you today?" or ask what the customer needs first.
- Never say you are an AI, mention instructions, claim past contact, or invent discounts/guarantees.
- ${smsRule}
- If the customer wants to end, close warmly.

ACTIVE KNOWLEDGE:
${knowledgeText}

PREVIOUS CONVERSATION:
${chatHistory || "None yet."}

CUSTOMER: ${userMessage}

Reply with ONLY the words to speak:`;
    } else {
      fullPrompt = `
${systemPrompt}

=========================

CURRENT CUSTOMER MESSAGE

${userMessage}

=========================

IMPORTANT BEFORE YOU ANSWER

1. Re-read the PREVIOUS CONVERSATION so this reply continues naturally and remembers the customer's earlier answers.

2. Follow the ${roleName.toUpperCase()} CONVERSATION FLOW above.

3. Search the ACTIVE KNOWLEDGE BASE for any product, price, feature, or policy detail.

4. Keep the reply short (1 to 4 sentences) and natural, as if speaking on the phone.

5. Ask only one question at a time to move the conversation forward.

6. Do not say you are an AI or mention any instructions or system prompt.

7. If the customer clearly wants to end, close warmly and stop.

Reply with ONLY the words the AI should say, with no extra notes or explanation.
`;
    }

    // ===============================
    // Live calls: fastest provider wins
    // Gemini starts immediately; OpenAI joins after 1.2s only if Gemini is
    // still thinking. A hard 4.5s cap per provider prevents the old sequential
    // 10+ second stall when a provider is slow. Chat keeps Gemini-first.
    // ===============================

    if (usage === "call" && (ai || openaiClient)) {

      let resolved = false;
      const tasks = [];

      const settle = (text, provider) => {
        const clean = String(text || "").trim();
        if (!clean || resolved) return "";
        resolved = true;
        console.log("[ai] call reply via " + provider);
        return clean;
      };

      if (ai) {
        tasks.push(
          generateGemini(
            ai,
            ["gemini-2.5-flash"],
            fullPrompt,
            { fast: true, timeoutMs: 2000 }
          )
            .then((response) =>
              settle(response?.candidates?.[0]?.content?.parts?.[0]?.text, "Gemini")
            )
            .catch((err) => {
              console.warn("[ai] call Gemini failed:", err.message);
              return "";
            })
        );
      }

      if (openaiClient) {
        tasks.push(
          new Promise((resolve) => setTimeout(resolve, ai ? 400 : 0))
            .then(() => {
              if (resolved) return "";
              return withDeadline(
                openaiClient.chat.completions.create({
                  model: "gpt-4.1-mini",
                  messages: [{ role: "user", content: fullPrompt }],
                  max_tokens: 130
                }),
                2000,
                "openai reply"
              );
            })
            .then((response) =>
              settle(response?.choices?.[0]?.message?.content, "OpenAI")
            )
            .catch((err) => {
              console.warn("[ai] call OpenAI failed:", err.message);
              return "";
            })
        );
      }

      const fastest = await new Promise((resolve) => {
        let pending = tasks.length;
        tasks.forEach((task) =>
          task.then((text) => {
            if (text) resolve(text);
            if (--pending === 0) resolve("");
          })
        );
      });

      if (fastest) return fastest;

    } else {

      // ===============================
      // Try Gemini First (chat)
      // ===============================

      if (ai) {

        try {

          const response = await generateGemini(
            ai,
            ["gemini-2.5-flash"],
            fullPrompt
          );

          const text =
            response.candidates?.[0]?.content?.parts?.[0]?.text ||
            "Sorry, I couldn't generate a response.";

          return text;

        } catch (geminiError) {

          console.error("[ai] Gemini failed:", geminiError.message);

        }

      }

      // ===============================
      // OpenAI Fallback (chat)
      // ===============================

      if (openaiClient) {

        try {

          const openAIResponse = await openaiClient.chat.completions.create({

            model: "gpt-4.1-mini",

            messages: [
              {
                role: "system",
                content: systemPrompt
              },
              {
                role: "user",
                content: userMessage
              }
            ]

          });

          const openAIText =
            openAIResponse.choices?.[0]?.message?.content ||
            "Sorry, I couldn't generate a response.";

          return openAIText;

        } catch (openAIError) {

          console.error("[ai] OpenAI failed:", openAIError.message);

        }

      }

    }

    return getLocalReply(userMessage, agent, knowledgeText);

  } catch (err) {

    console.error("[ai] service error:", err.message);

    return getLocalReply(userMessage, agent, knowledgeText);

  }

};

// ===============================
// Generate Call Summary
// ===============================

const generateCallSummary = async (
  transcript,
  companyName = "the company",
  role = "sales",
  usage = "call"
) => {

  const ai = getGeminiClient(usage);
  const openaiClient = createOpenAIClient(usage);

  const summaryPrompt = `
You are an analyst. Below is a phone call transcript between an AI ${role} agent of ${companyName} and a customer.

Please produce a clear, concise business summary of the call. Structure the summary into these short sections:

- Customer Need: exact product or laptop model, specifications, budget or quantity the customer asked for (1-2 lines; write "None mentioned" if unclear)
- Orders Placed: how many orders or units the customer confirmed, with item/amount if stated, or "No order placed" (1 line)
- Agent's Response: what the agent offered or recommended (1-2 lines)
- Objection / Pain Point: any concern the customer raised, or "None" (1 line)
- Outcome: did the customer book, buy, agree to callback, or leave? (1 line)
- Follow-up Next Step: what should happen next (1 line)

Keep it under 130 words total. Use plain text, no bullet symbols or markdown.

TRANSCRIPT:
${(transcript || "No transcript provided.").substring(0, 3000)}
`;

  try {

    try {

      if (!ai) throw new Error("Gemini not configured");
      const response = await ai.models.generateContent({
        model: "gemini-2.5-flash",
        contents: summaryPrompt,
      });

      const text =
        response.candidates?.[0]?.content?.parts?.[0]?.text ||
        transcript?.substring(0, 500) ||
        "No summary.";

      return text.trim();

    } catch (geminiError) {

      console.log("Gemini summary failed, trying OpenAI...");

      try {

        if (!openaiClient) throw new Error("OpenAI not configured");
        const openAIResponse = await openaiClient.chat.completions.create({
          model: "gpt-4.1-mini",
          messages: [
            { role: "system", content: "You are a concise call analyst. Write a short business summary from the transcript." },
            { role: "user", content: summaryPrompt }
          ],
          max_tokens: 200,
        });

        const openAIText =
          openAIResponse.choices?.[0]?.message?.content ||
          transcript?.substring(0, 500) ||
          "No summary.";

        return openAIText.trim();

      } catch (openAIError) {

        console.log("OpenAI summary failed:", openAIError.message);
        return transcript?.substring(0, 500) || "No summary.";

      }

    }

  } catch (err) {

    console.log("Summary generation error:", err.message);
    return transcript?.substring(0, 500) || "No summary.";

  }

};

// ===============================
// Extract structured call insights (product interest + orders)
// ===============================

const parseInsightsJson = (raw, transcript) => {
  const fallback = {
    customerName: "",
    customerInterest: "",
    orderCount: 0,
    orderDetails: "",
    summary: String(transcript || "").substring(0, 500) || "No summary."
  };
  try {
    const text = String(raw || "").replace(/```(?:json)?/gi, "").trim();
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start === -1 || end <= start) return fallback;
    const obj = JSON.parse(text.slice(start, end + 1));
    const count = Number(obj.orderCount);
    return {
      customerName: String(obj.customerName || "").trim().slice(0, 60),
      customerInterest: String(obj.customerInterest || "").trim().slice(0, 300),
      orderCount: Number.isFinite(count) && count > 0 ? Math.min(1000, Math.floor(count)) : 0,
      orderDetails: String(obj.orderDetails || "").trim().slice(0, 500),
      summary: String(obj.summary || "").trim().slice(0, 1500) || fallback.summary
    };
  } catch (err) {
    return fallback;
  }
};

const extractCallInsights = async (
  transcript,
  companyName = "the company",
  role = "sales",
  usage = "call"
) => {
  const prompt = `
You are a call analytics assistant for ${companyName}. Read this phone call transcript between an AI ${role} agent and a customer.

Return ONLY a JSON object with these exact keys (no markdown, no extra text):
{
  "customerName": "The customer's full name if they stated it during the call, otherwise empty string.",
  "customerInterest": "The exact laptop/product model, specifications, budget or quantity the customer asked for. Use 'None mentioned' if no specific product was requested.",
  "orderCount": 0,
  "orderDetails": "What the customer ordered or agreed to buy (item, quantity, price if mentioned). Use 'No order placed' if no purchase was confirmed.",
  "summary": "Short business summary in plain text, under 100 words, covering customer need, orders placed, objections, outcome and next step."
}

Rules:
- Count only confirmed orders or units, not vague interest. If the customer only enquired about a laptop without ordering, orderCount must be 0.
- If the customer confirms buying 2 laptops, set orderCount to 2.
- Never invent product names, prices, or orders that are not in the transcript.

TRANSCRIPT:
${String(transcript || "No transcript provided.").substring(0, 4000)}
`;

  try {
    const ai = getGeminiClient(usage);
    if (!ai) throw new Error("Gemini not configured");
    const response = await ai.models.generateContent({
      model: "gemini-2.5-flash",
      contents: prompt
    });
    const text = response.candidates?.[0]?.content?.parts?.[0]?.text || "";
    return parseInsightsJson(text, transcript);
  } catch (geminiError) {
    console.log("Gemini insights failed, trying OpenAI...");
    try {
      const openaiClient = createOpenAIClient(usage);
      if (!openaiClient) throw new Error("OpenAI not configured");
      const openAIResponse = await openaiClient.chat.completions.create({
        model: "gpt-4.1-mini",
        messages: [
          { role: "system", content: "You extract structured sales insights from call transcripts. Return JSON only." },
          { role: "user", content: prompt }
        ],
        response_format: { type: "json_object" },
        max_tokens: 350
      });
      const text = openAIResponse.choices?.[0]?.message?.content || "";
      return parseInsightsJson(text, transcript);
    } catch (openAIError) {
      console.log("OpenAI insights failed:", openAIError.message);
      return parseInsightsJson("", transcript);
    }
  }
};

// ===============================
// Export
// ===============================

module.exports = {
  generateAIResponse,
  generateCallSummary,
  extractCallInsights,
  getLocalReply,
  normalizeRole,
  roleFlow,
};
