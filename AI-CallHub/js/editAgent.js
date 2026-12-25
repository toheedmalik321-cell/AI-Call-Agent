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

    const savedVoice = String(data.data.voice || "alice").trim();
    const legacyVoice = {
        alice: "alice", woman: "alice", female: "alice",
        cindy: "cindy", quinn: "quinn",
        man: "nolan", male: "nolan",
        nolan: "nolan", graham: "graham", kurt: "kurt",
        "Telnyx.KokoroTTS.af_heart": "alice",
        "Telnyx.KokoroTTS.af_bella": "cindy",
        "Telnyx.KokoroTTS.af_sarah": "quinn",
        "Telnyx.KokoroTTS.am_michael": "nolan",
        "Telnyx.KokoroTTS.am_adam": "graham",
        "Telnyx.KokoroTTS.am_liam": "kurt",
        "Telnyx.KokoroTTS.af": "alice",
        "Telnyx.KokoroTTS.am": "nolan"
    };
    const voiceSelect = document.getElementById("voice");
    const mappedVoice = legacyVoice[savedVoice] || legacyVoice[savedVoice.toLowerCase()] || "alice";
    voiceSelect.value = [...voiceSelect.options].some((o) => o.value === mappedVoice)
        ? mappedVoice
        : "alice";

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