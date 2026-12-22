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
            "Telnyx.NaturalHD.astra": "Natural Female (default)",
            "AWS.Polly.Joanna-Neural": "Natural Female",
            "AWS.Polly.Matthew-Neural": "Male Voice",
            alice: "Natural Female",
            woman: "Female Voice",
            female: "Female Voice",
            man: "Male Voice",
            male: "Male Voice"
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