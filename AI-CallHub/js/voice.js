// ===============================
// Authentication
// ===============================

const token = localStorage.getItem("token");

if (!token) {
    toast("Please Login First");
    window.location = "/login";
}

// ===============================
// Elements
// ===============================

const startBtn = document.getElementById("startBtn");
const status = document.getElementById("status");

// ===============================
// Speech Recognition
// ===============================

const SpeechRecognition =
    window.SpeechRecognition ||
    window.webkitSpeechRecognition;

if (!SpeechRecognition) {
    toast("Speech Recognition is not supported in this browser. Try Chrome or Edge.");
    if (startBtn) startBtn.disabled = true;
    if (status) status.innerText = "Speech Recognition unavailable in this browser";
}

const recognition = SpeechRecognition ? new SpeechRecognition() : null;

if (recognition) {
    recognition.lang = "en-US";
    recognition.interimResults = false;
    recognition.continuous = false;
}

let listening = false;
let aiSpeaking = false;
let manuallyStopped = false;
let chatSessionId = "";

// ===============================
// Load Voices
// ===============================

let voices = [];

if (window.speechSynthesis) {
    speechSynthesis.onvoiceschanged = () => {
        voices = speechSynthesis.getVoices();
    };
    voices = speechSynthesis.getVoices();
}

// ===============================
// Chat session for /ai/chat
// /ai/chat requires a valid sessionId owned by the current user.
// ===============================

const ensureSession = async () => {
    if (chatSessionId) return chatSessionId;
    const res = await fetch("/api/chat/session", {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            Authorization: "Bearer " + token
        }
    });
    if (res.status === 401) {
        localStorage.removeItem("token");
        localStorage.removeItem("user");
        window.location = "/login";
        throw new Error("Session expired");
    }
    const data = await res.json();
    if (!res.ok || !data.success || !data.data || !data.data._id) {
        throw new Error(data.message || "Could not start an AI chat session");
    }
    chatSessionId = data.data._id;
    return chatSessionId;
};

const setStatus = (text) => {
    if (status) status.innerText = text;
};

const stopSession = () => {
    manuallyStopped = true;
    listening = false;
    aiSpeaking = false;
    if (recognition) {
        try { recognition.abort(); } catch (_) {}
    }
    if (window.speechSynthesis) {
        try { speechSynthesis.cancel(); } catch (_) {}
    }
    if (startBtn) startBtn.innerText = "🎤 Start Talking";
    setStatus("Ready");
};

// ===============================
// Start / Stop Listening
// ===============================

if (startBtn && recognition) {
    startBtn.onclick = () => {
        if (listening || aiSpeaking) {
            stopSession();
            return;
        }
        manuallyStopped = false;
        listening = true;
        startBtn.innerText = "⏹ Stop Talking";
        setStatus("🎤 Listening...");
        try {
            recognition.start();
        } catch (err) {
            listening = false;
            startBtn.innerText = "🎤 Start Talking";
            setStatus("Could not start microphone. Try again.");
        }
    };
}

// ===============================
// Recognition Started
// ===============================

if (recognition) {
    recognition.onstart = () => {
        setStatus("🎤 Listening...");
    };
}

// ===============================
// User Spoke
// ===============================

if (recognition) {
    recognition.onresult = async (event) => {

        const text =
            event.results[event.results.length - 1][0].transcript;

        console.log("User:", text);

        setStatus("🤖 AI Thinking...");

        try {

            const sessionId = await ensureSession();

            const res = await fetch("/ai/chat", {

                method: "POST",

                headers: {
                    "Content-Type": "application/json",
                    Authorization: "Bearer " + token
                },

                body: JSON.stringify({
                    message: text,
                    role: "receptionist",
                    sessionId
                })

            });

            if (res.status === 401) {
                localStorage.removeItem("token");
                localStorage.removeItem("user");
                window.location = "/login";
                return;
            }

            const data = await res.json();
            const aiReply = String(data.reply || "").trim();

            if (!res.ok || !data.success || !aiReply) {
                throw new Error(data.message || "No AI reply received");
            }

            listening = false;
            aiSpeaking = true;
            setStatus("🗣 AI Speaking...");

            const speech = new SpeechSynthesisUtterance(aiReply);

            speech.lang = "en-US";
            speech.rate = 1;
            speech.pitch = 1;

            const femaleVoice =
                voices.find(v => v.name.toLowerCase().includes("female")) ||
                voices.find(v => v.lang.startsWith("en"));

            if (femaleVoice) {
                speech.voice = femaleVoice;
            }

            speech.onend = () => {

                aiSpeaking = false;

                if (manuallyStopped) return;

                if (startBtn) startBtn.innerText = "⏹ Stop Talking";
                listening = true;
                setStatus("🎤 Listening...");
                try {
                    recognition.start();
                } catch (err) {
                    listening = false;
                    if (startBtn) startBtn.innerText = "🎤 Start Talking";
                    setStatus("Ready");
                }

            };

            speech.onerror = () => {
                aiSpeaking = false;
                if (!manuallyStopped) setStatus("Could not play AI speech.");
            };

            speechSynthesis.speak(speech);

        }

        catch (err) {

            console.log(err);
            listening = false;
            aiSpeaking = false;
            if (startBtn) startBtn.innerText = "🎤 Start Talking";
            setStatus("❌ AI Error: " + (err && err.message ? err.message : "Please try again"));

        }

    };

    // ===============================
    // Recognition Ends / Errors
    // ===============================

    recognition.onend = () => {

        listening = false;

        // Only auto-restart when the user explicitly left voice mode running
        // and the interruption was benign. Never loop after an error/stop.
        if (!manuallyStopped && !aiSpeaking) {
            setTimeout(() => {
                if (manuallyStopped || aiSpeaking || listening) return;
                listening = true;
                if (startBtn) startBtn.innerText = "⏹ Stop Talking";
                try {
                    recognition.start();
                } catch (err) {
                    listening = false;
                    if (startBtn) startBtn.innerText = "🎤 Start Talking";
                    setStatus("Ready");
                }
            }, 600);
        }

    };

    recognition.onerror = (event) => {

        console.log(event.error);

        if (event.error === "not-allowed" || event.error === "service-not-allowed") {
            manuallyStopped = true;
            listening = false;
            if (startBtn) startBtn.innerText = "🎤 Start Talking";
            setStatus("❌ Microphone Permission Denied");
            return;
        }

        if (event.error === "aborted") {
            return;
        }

        if (event.error === "no-speech") {
            setStatus("🎤 Waiting...");
            return;
        }

        manuallyStopped = true;
        listening = false;
        if (startBtn) startBtn.innerText = "🎤 Start Talking";
        setStatus("Recognition Error: " + event.error);

    };
}
