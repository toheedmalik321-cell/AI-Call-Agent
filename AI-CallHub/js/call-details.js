// ==============================
// Check Login
// ==============================

const token = localStorage.getItem("token");

if (!token) {
    window.location = "/login";
}

// ==============================
// Get Call ID
// ==============================

const params = new URLSearchParams(window.location.search);

const callId = params.get("id");

// ==============================
// Load Call Details
// ==============================

async function loadCall() {

    try {

        const res = await fetch("/api/calls/" + callId,{

            headers: {

                Authorization: "Bearer " + token

            }

        });

        const data = await res.json();

        if (!data.success) {

            toast(data.message);

            return;

        }

        const call = data.data;

        document.getElementById("customerName").innerText =
            call.customerName || "Unknown";

        document.getElementById("phoneNumber").innerText =
            call.phoneNumber || "-";

        document.getElementById("agentName").innerText =
            call.agent?.companyName || "-";

        document.getElementById("agentRole").innerText =
            call.agentRole || call.agent?.role || "-";

        // Show the voice actually used on the call, not just the agent's
        // current setting. Labels keep the page readable.
        const voiceLabels = {
            "Telnyx.KokoroTTS.af_heart": "Allie (Heart) — Warm, Soft & Likable",
            "alice": "Allie (Heart) — Warm, Soft & Likable",
            "woman": "Allie (Heart) — Warm, Soft & Likable",
            "female": "Allie (Heart) — Warm, Soft & Likable",
            "telnyx.kokorotts.af": "Allie (Heart) — Warm, Soft & Likable",
            "Telnyx.KokoroTTS.af_nova": "Nova — Bright, Friendly & Smooth",
            "Telnyx.KokoroTTS.af_bella": "Bella — Smooth & Conversational",
            "cindy": "Bella — Smooth & Conversational",
            "Telnyx.KokoroTTS.af_sarah": "Sarah — Calm & Polished",
            "quinn": "Sarah — Calm & Polished",
            "Telnyx.KokoroTTS.af_sky": "Sky — Clear & Light",
            "Telnyx.KokoroTTS.af_alloy": "Alloy — Balanced & Professional",
            "Telnyx.KokoroTTS.af_aoede": "Aoede — Warm & Expressive",
            "Telnyx.KokoroTTS.af_jessica": "Jessica — Crisp & Confident",
            "Telnyx.KokoroTTS.af_kore": "Kore — Neutral & Steady",
            "Telnyx.KokoroTTS.af_river": "River — Gentle & Soothing",
            "Telnyx.KokoroTTS.am_michael": "Michael — Smooth, Soft & Likable",
            "nolan": "Michael — Smooth, Soft & Likable",
            "man": "Michael — Smooth, Soft & Likable",
            "male": "Michael — Smooth, Soft & Likable",
            "telnyx.kokorotts.am": "Michael — Smooth, Soft & Likable",
            "Telnyx.KokoroTTS.am_adam": "Adam — Warm & Reassuring",
            "graham": "Adam — Warm & Reassuring",
            "Telnyx.KokoroTTS.am_onyx": "Onyx — Deep, Calm & Assured",
            "Telnyx.KokoroTTS.am_echo": "Echo — Smooth & Balanced",
            "Telnyx.KokoroTTS.am_liam": "Liam — Friendly & Conversational",
            "kurt": "Liam — Friendly & Conversational",
            "Telnyx.KokoroTTS.am_eric": "Eric — Clear & Professional",
            "Telnyx.KokoroTTS.am_fenrir": "Fenrir — Deep & Confident",
            "Telnyx.KokoroTTS.am_puck": "Puck — Lively & Warm",
            "Telnyx.KokoroTTS.am_santa": "Santa — Deep & Jolly"
        };
        document.getElementById("agentVoice").innerText =
            voiceLabels[call.agentVoice] ||
            call.agentVoice ||
            call.agent?.voice ||
            "-";

        document.getElementById("status").innerText =
            call.status || "-";

        const failureEl = document.getElementById("failureReason");
        if (failureEl) {
            failureEl.innerText =
                call.failureReason ||
                (call.lastEvent ? "Last event: " + call.lastEvent : "No delivery issue reported");
        }

        document.getElementById("duration").innerText =
            (call.duration || 0) + " sec";

        const interestEl = document.getElementById("customerInterest");
        if (interestEl) interestEl.innerText = call.customerInterest || "None mentioned";
        const orderCountEl = document.getElementById("orderCount");
        if (orderCountEl) orderCountEl.innerText = Number(call.orderCount || 0) + " order(s)";
        const orderDetailsEl = document.getElementById("orderDetails");
        if (orderDetailsEl) orderDetailsEl.innerText = call.orderDetails || "No order placed";

        document.getElementById("customerMessage").innerText =
            call.customerMessage || "No message";

        document.getElementById("aiReply").innerText =
            call.aiReply || "No AI Reply";

        document.getElementById("summary").innerText =
            call.callSummary || "No Summary";

        const outcomeEl = document.getElementById("outcome");
        if (outcomeEl) outcomeEl.innerText = call.outcome || "No outcome saved";

        document.getElementById("transcript").innerText =
            call.transcript || "No Transcript";

        // Call recording (authenticated fetch -> blob URL; JWT is never put in query string)
        const recordingAudio = document.getElementById("recordingAudio");
        const recordingStatus = document.getElementById("recordingStatus");
        if (recordingAudio && recordingStatus) {
            if (call.hasRecording) {
                recordingStatus.textContent = "Loading recording...";
                try {
                    const recRes = await fetch("/api/calls/" + encodeURIComponent(call._id) + "/recording", {
                        headers: { Authorization: "Bearer " + token }
                    });
                    if (!recRes.ok) throw new Error("Recording fetch failed");
                    const blob = await recRes.blob();
                    const url = URL.createObjectURL(blob);
                    recordingAudio.src = url;
                    recordingAudio.classList.remove("hidden");
                    recordingStatus.textContent = "Full call recording (customer + AI).";
                } catch (recErr) {
                    console.error("Recording load error:", recErr);
                    recordingStatus.textContent = "Recording could not be loaded. Please try again.";
                }
            } else {
                recordingStatus.textContent = call.status === "completed"
                    ? "No recording is available for this call."
                    : "Recording will be available after the call completes.";
            }
        }

    }

    catch (err) {

        console.log(err);

        toast("Unable to load call details.");

    }

}

// ==============================
// Delete All Calls
// ==============================

document.getElementById("deleteAllCalls")?.addEventListener("click", async () => {
    if (!(await confirmDialog("Delete all call records? This cannot be undone."))) return;
    try {
        const res = await fetch("/api/calls", {
            method: "DELETE",
            headers: { Authorization: "Bearer " + token }
        });
        const data = await res.json().catch(() => ({}));
        toast(data.message || "All call records deleted.", data.success ? "success" : "error");
        if (data.success) window.location = "/calls";
    } catch (err) {
        console.error(err);
        toast("Failed to delete call records.", "error");
    }
});

// ==============================
// Start
// ==============================

loadCall();