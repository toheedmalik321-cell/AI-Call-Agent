const token = localStorage.getItem("token");

if (!token) {
    window.location = "/login";
}

const params = new URLSearchParams(window.location.search);

const id = params.get("id");

loadAgent();

async function loadAgent() {

    const res = await fetch("/agent/" + id, {

        headers: {
            Authorization: "Bearer " + token
        }

    });

    const data = await res.json();

    if (!data.success) {

        toast(data.message);
        setTimeout(() => { window.location = "/agents"; }, 1200);
        return;

    }

    document.getElementById("companyName").value = data.data.companyName;

    document.getElementById("role").value = data.data.role;

    const savedVoice = String(data.data.voice || "Telnyx.KokoroTTS.af_heart").trim();
    const legacyVoice = {
        "Telnyx.KokoroTTS.af_heart": "Telnyx.KokoroTTS.af_heart",
        "alice": "Telnyx.KokoroTTS.af_heart",
        "woman": "Telnyx.KokoroTTS.af_heart",
        "female": "Telnyx.KokoroTTS.af_heart",
        "telnyx.kokorotts.af": "Telnyx.KokoroTTS.af_heart",
        "Telnyx.KokoroTTS.af_nova": "Telnyx.KokoroTTS.af_nova",
        "Telnyx.KokoroTTS.af_bella": "Telnyx.KokoroTTS.af_bella",
        "cindy": "Telnyx.KokoroTTS.af_bella",
        "Telnyx.KokoroTTS.af_sarah": "Telnyx.KokoroTTS.af_sarah",
        "quinn": "Telnyx.KokoroTTS.af_sarah",
        "Telnyx.KokoroTTS.af_sky": "Telnyx.KokoroTTS.af_sky",
        "Telnyx.KokoroTTS.af_alloy": "Telnyx.KokoroTTS.af_alloy",
        "Telnyx.KokoroTTS.af_aoede": "Telnyx.KokoroTTS.af_aoede",
        "Telnyx.KokoroTTS.af_jessica": "Telnyx.KokoroTTS.af_jessica",
        "Telnyx.KokoroTTS.af_kore": "Telnyx.KokoroTTS.af_kore",
        "Telnyx.KokoroTTS.af_river": "Telnyx.KokoroTTS.af_river",
        "Telnyx.KokoroTTS.am_michael": "Telnyx.KokoroTTS.am_michael",
        "nolan": "Telnyx.KokoroTTS.am_michael",
        "man": "Telnyx.KokoroTTS.am_michael",
        "male": "Telnyx.KokoroTTS.am_michael",
        "telnyx.kokorotts.am": "Telnyx.KokoroTTS.am_michael",
        "Telnyx.KokoroTTS.am_adam": "Telnyx.KokoroTTS.am_adam",
        "graham": "Telnyx.KokoroTTS.am_adam",
        "Telnyx.KokoroTTS.am_onyx": "Telnyx.KokoroTTS.am_onyx",
        "Telnyx.KokoroTTS.am_echo": "Telnyx.KokoroTTS.am_echo",
        "Telnyx.KokoroTTS.am_liam": "Telnyx.KokoroTTS.am_liam",
        "kurt": "Telnyx.KokoroTTS.am_liam",
        "Telnyx.KokoroTTS.am_eric": "Telnyx.KokoroTTS.am_eric",
        "Telnyx.KokoroTTS.am_fenrir": "Telnyx.KokoroTTS.am_fenrir",
        "Telnyx.KokoroTTS.am_puck": "Telnyx.KokoroTTS.am_puck",
        "Telnyx.KokoroTTS.am_santa": "Telnyx.KokoroTTS.am_santa"
    };
    const voiceSelect = document.getElementById("voice");
    const mappedVoice = legacyVoice[savedVoice] || legacyVoice[savedVoice.toLowerCase()] || "Telnyx.KokoroTTS.af_heart";
    voiceSelect.value = [...voiceSelect.options].some((o) => o.value === mappedVoice)
        ? mappedVoice
        : "Telnyx.KokoroTTS.af_heart";

    document.getElementById("instructions").value = data.data.instructions;

}

document.getElementById("agentForm").addEventListener("submit", async (e) => {

    e.preventDefault();

    const res = await fetch("/agent/" + id, {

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

    const data = await res.json();

    toast(data.message);

    if (data.success) {

        window.location = "/agents";

    }

});