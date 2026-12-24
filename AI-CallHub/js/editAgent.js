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

    const savedVoice = String(data.data.voice || "alice").toLowerCase();
    const legacyVoice = {
        man: "nolan",
        male: "nolan",
        woman: "alice",
        female: "alice",
        "Telnyx.KokoroTTS.am": "nolan",
        "Telnyx.KokoroTTS.af": "alice"
    };
    const voiceSelect = document.getElementById("voice");
    const mappedVoice = legacyVoice[savedVoice] || savedVoice;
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