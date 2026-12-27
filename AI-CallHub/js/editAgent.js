const token = localStorage.getItem("token");

if (!token) {
    window.location = "/login";
    throw new Error("Authentication required");
}

const params = new URLSearchParams(window.location.search);
const id = params.get("id");

const handleAuth = (res) => {
    if (res.status === 401) {
        localStorage.removeItem("token");
        localStorage.removeItem("user");
        toast("Session expired. Please log in again.", "error");
        setTimeout(() => { window.location = "/login"; }, 900);
        return true;
    }
    return false;
};

loadAgent();

async function loadAgent() {
    try {
        const res = await fetch("/agent/" + encodeURIComponent(id || ""), {
            headers: { Authorization: "Bearer " + token }
        });
        if (handleAuth(res)) return;
        const data = await res.json().catch(() => ({}));

        if (!data.success) {
            toast(data.message || "Unable to load agent", "error");
            setTimeout(() => { window.location = "/agents"; }, 1200);
            return;
        }

        document.getElementById("companyName").value = data.data.companyName;
        document.getElementById("role").value = data.data.role;

        const MODERN_FEMALE = "Telnyx.Ultra.1ac31ebd-9113-405b-9d80-4a4bbbeea91c";
        const MODERN_MALE = "Telnyx.Ultra.17488b72-f815-44d8-bdd9-869971c3ec06";
        const savedVoice = String(data.data.voice || MODERN_FEMALE).trim();
        const legacyVoice = {
            "alice": MODERN_FEMALE,
            "woman": MODERN_FEMALE,
            "female": MODERN_FEMALE,
            "telnyx.kokorotts.af": MODERN_FEMALE,
            "cindy": "Telnyx.Ultra.0a9a5903-0a30-4d2e-b6b6-891f73d4b4e0",
            "quinn": "Telnyx.Ultra.64b2a604-f0de-449f-9d90-255602357c05",
            "man": MODERN_MALE,
            "male": MODERN_MALE,
            "nolan": MODERN_MALE,
            "telnyx.kokorotts.am": MODERN_MALE,
            "graham": "Telnyx.Ultra.01fd7d67-d2a0-4e4e-8c48-42611c71a926",
            "kurt": "Telnyx.Ultra.373e661a-f0ef-4e34-a09e-183184a443e6"
        };
        const voiceSelect = document.getElementById("voice");
        const hostedRe = /^Telnyx\.(?:Ultra|KokoroTTS|Bayan|Sukhan|LibriTTS|Qwen3TTS)\.[A-Za-z0-9_-]{2,}$/;
        let mappedVoice = legacyVoice[savedVoice] || legacyVoice[savedVoice.toLowerCase()] || "";
        if (!mappedVoice) {
            mappedVoice = hostedRe.test(savedVoice) ? savedVoice : MODERN_FEMALE;
        }
        if (![...voiceSelect.options].some((o) => o.value === mappedVoice)) {
            const option = document.createElement("option");
            option.value = mappedVoice;
            option.textContent = mappedVoice;
            (voiceSelect.querySelector("optgroup") || voiceSelect).appendChild(option);
        }
        voiceSelect.value = mappedVoice;
        document.getElementById("instructions").value = data.data.instructions || "";
    } catch (err) {
        console.error(err);
        toast("Unable to load agent. Please try again.", "error");
    }
}

document.getElementById("agentForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
        const res = await fetch("/agent/" + encodeURIComponent(id || ""), {
            method: "PUT",
            headers: {
                "Content-Type": "application/json",
                Authorization: "Bearer " + token
            },
            body: JSON.stringify({
                companyName: document.getElementById("companyName").value.trim(),
                role: document.getElementById("role").value,
                voice: document.getElementById("voice").value,
                instructions: document.getElementById("instructions").value.trim()
            })
        });
        if (handleAuth(res)) return;
        const data = await res.json().catch(() => ({}));
        toast(data.message || (res.ok ? "Agent updated" : "Could not update agent"), data.success ? "success" : "error");
        if (data.success) {
            window.location = "/agents";
        }
    } catch (err) {
        console.error(err);
        toast("Unable to connect to server", "error");
    }
});
