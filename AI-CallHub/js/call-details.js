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
            "Telnyx.KokoroTTS.af_heart": "Allie · Kokoro Female (Soft & Likable)",
            "Telnyx.KokoroTTS.af_bella": "Cindy · Kokoro Female (Warm)",
            "Telnyx.KokoroTTS.af_sarah": "Quinn · Kokoro Female (Polished)",
            "Telnyx.KokoroTTS.am_michael": "Nolan · Kokoro Male (Soft & Likable)",
            "Telnyx.KokoroTTS.am_adam": "Graham · Kokoro Male (Assured)",
            "Telnyx.KokoroTTS.am_liam": "Kurt · Kokoro Male (Warm Support)",
            "Telnyx.KokoroTTS.af": "Allie · Kokoro Female (Soft & Likable)",
            "Telnyx.KokoroTTS.am": "Nolan · Kokoro Male (Soft & Likable)",
            alice: "Allie · Soft & Likable Female",
            cindy: "Cindy · Soft & Likable Female",
            quinn: "Quinn · Soft & Likable Female",
            nolan: "Nolan · Soft & Likable Male",
            graham: "Graham · Soft & Likable Male",
            kurt: "Kurt · Soft & Likable Male",
            woman: "Allie · Soft & Likable Female",
            female: "Allie · Soft & Likable Female",
            man: "Nolan · Soft & Likable Male",
            male: "Nolan · Soft & Likable Male"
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