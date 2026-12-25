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
            "Telnyx.Ultra.1ac31ebd-9113-405b-9d80-4a4bbbeea91c": "Ava — Modern Natural Female (Ultra)",
            "Telnyx.Ultra.2a17e905-8f14-4db7-9b9d-9223a8e3f278": "Zara — Modern Virtual Assistant (Ultra)",
            "Telnyx.Ultra.0a9a5903-0a30-4d2e-b6b6-891f73d4b4e0": "Maya — Relaxed & Genuine (Ultra)",
            "Telnyx.Ultra.64b2a604-f0de-449f-9d90-255602357c05": "Ella — Smooth & Effortless (Ultra)",
            "Telnyx.Ultra.21b81c14-f85b-436d-aff5-43f2e788ecf8": "Chloe — Young & Authentic (Ultra)",
            "Telnyx.Ultra.3af40927-948e-429b-b92d-e2158f79fb9f": "Nora — Easy Conversational (Ultra)",
            "Telnyx.Ultra.5c9e800f-2a92-4720-969b-99c4ab8fbc87": "Sofia — Warm & Clear (Ultra)",
            "Telnyx.Ultra.3cbf8fed-74d5-4690-b715-711fcf8d825f": "Priya — Bright Indian-English (Ultra)",
            "Telnyx.Ultra.1e9b9b3d-d2ce-4cac-9d05-bc36a63fa28e": "Hannah — Warm British (Ultra)",
            "Telnyx.Ultra.17488b72-f815-44d8-bdd9-869971c3ec06": "Leo — Modern Natural Male (Ultra)",
            "Telnyx.Ultra.01fd7d67-d2a0-4e4e-8c48-42611c71a926": "Ethan — Easygoing & Approachable (Ultra)",
            "Telnyx.Ultra.356f4a89-d056-4e2e-8c73-865fa4d3af0a": "Noah — Warm & Relatable (Ultra)",
            "Telnyx.Ultra.373e661a-f0ef-4e34-a09e-183184a443e6": "Liam — Laidback & Smooth (Ultra)",
            "Telnyx.Ultra.565510e8-6b45-45de-8758-13588fbaec73": "Owen — Laidback Everyday (Ultra)",
            "Telnyx.Ultra.17ab4eb9-ef77-4a31-85c5-0603e9fce546": "Adam — Casual Conversational (Ultra)",
            "Telnyx.Ultra.1259b7e3-cb8a-43df-9446-30971a46b8b0": "Arjun — Warm Indian-English (Ultra)",
            "Telnyx.Ultra.17044048-bfab-44b2-9532-9c1b65e9c217": "Oliver — Lively British (Ultra)",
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
        const rawVoice = call.agentVoice || call.agent?.voice || "";
        document.getElementById("agentVoice").innerText =
            voiceLabels[rawVoice] ||
            (String(rawVoice).startsWith("Telnyx.Ultra.")
                ? "Modern Telnyx Ultra voice"
                : rawVoice) ||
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
        const smsRow = document.getElementById("smsStatusRow");
        const smsEl = document.getElementById("smsSentTo");
        if (smsRow && smsEl) {
            if (call.smsSentTo) {
                smsRow.classList.remove("hidden");
                smsEl.innerText = call.smsSentTo;
            } else {
                smsRow.classList.add("hidden");
            }
        }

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