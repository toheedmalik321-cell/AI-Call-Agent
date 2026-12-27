    // ===============================
// Check Login
// ===============================

const token = localStorage.getItem("token");

if (!token) {
    showToast("Please Login First", "warning");

    setTimeout(() => {
        window.location = "/login";
    }, 1000);
        throw new Error("User not logged in");
}

// ===============================
// Load User Profile
// ===============================

fetch("/api/profile", {
    headers: {
        Authorization: "Bearer " + token
    }
})
.then(res => res.json())
.then(data => {

    if (data.success) {
        document.getElementById("welcome").innerHTML = `
Welcome Back
<span class="text-teal-300">${escapeHtml(data.data.name)}</span>
`;
    }

})
.catch(err => {
    console.log(err);
});

// ===============================
// Fetch Dashboard Data
// ===============================

fetch("/api/dashboard", {

    method: "GET",

    headers: {
        Authorization: "Bearer " + token
    }

})

.then(res => res.json())

.then(data => {

   if (!data.success) {

    showToast(data.message, "error");
    return;

}

    
   // ===========================
// Dashboard Counts
// ===========================

document.getElementById("activeAgents").innerText = data.data.activeAgents;
document.getElementById("calls").innerText = data.data.totalCalls;
document.getElementById("chats").innerText = data.data.totalChats;
document.getElementById("agents").innerText = data.data.totalAgents;
document.getElementById("knowledge").innerText = data.data.totalKnowledge;

document.getElementById("todayCalls").innerText = data.data.todayCalls;
document.getElementById("todayChats").innerText = data.data.todayChats;

const avg = Number(data.data.averageDuration || 0);

document.getElementById("averageDuration").innerText =
    avg < 60 ? avg + " sec" : Math.floor(avg / 60) + " min";

const ordersEl = document.getElementById("ordersFromCalls");
if (ordersEl) ordersEl.innerText = data.data.ordersFromCalls || 0;
const requestsEl = document.getElementById("productRequests");
if (requestsEl) requestsEl.innerText = data.data.productRequests || 0;

// Monthly call-minute allowance
const usage = data.data.usage;
if (usage) {
    const usageText = document.getElementById("usageText");
    const usageBar = document.getElementById("usageBar");
    const usageProgress = document.getElementById("usageProgress");
    const usageHint = document.getElementById("usageHint");
    const usageUpgrade = document.getElementById("usageUpgradeLink");
    const planName = String(usage.plan || "free").replace(/^./, c => c.toUpperCase());

    if (usage.unlimited) {
        if (usageText) usageText.innerText = planName + " plan \u00b7 Unlimited call minutes";
        if (usageBar) usageBar.style.width = "100%";
        if (usageProgress) usageProgress.setAttribute("aria-valuenow", "100");
        if (usageHint) usageHint.innerText = usage.usedMinutes + " minutes used this period \u00b7 No minute limit on your plan.";
        if (usageUpgrade) usageUpgrade.classList.add("hidden");
    } else {
        const pct = Number(usage.percent || 0);
        if (usageText) {
            usageText.innerText = usage.usedMinutes + " of " + usage.limitMinutes +
                " minutes used (" + planName + " plan)";
        }
        if (usageBar) {
            usageBar.style.width = pct + "%";
            usageBar.className = "h-full rounded-full transition-all duration-500 " +
                (pct >= 90 ? "bg-gradient-to-r from-rose-500 to-amber-400"
                    : pct >= 70 ? "bg-gradient-to-r from-amber-400 to-orange-400"
                        : "bg-gradient-to-r from-teal-400 to-emerald-400");
        }
        if (usageProgress) usageProgress.setAttribute("aria-valuenow", String(pct));
        if (usageHint) {
            usageHint.innerText = usage.remainingMinutes + " minutes remaining \u00b7 Only answered conversation time counts.";
        }
        if (usageUpgrade) {
            usageUpgrade.classList.toggle("hidden", pct < 70);
        }
    }
}

// ===========================
// Weekly Calls Chart
// ===========================

const weekData = data.data.weekData || [];

if (window.Chart && weekData.length > 0) {

    const weeklyCtx = document.getElementById("weeklyChart");

    if (weeklyCtx) {

        new Chart(weeklyCtx, {
            type: "line",
            data: {
                labels: weekData.map(d => d.label),
                datasets: [{
                    label: "Calls",
                    data: weekData.map(d => d.count),
                    borderColor: "#2dd4bf",
                    backgroundColor: "rgba(45,212,191,.18)",
                    fill: true,
                    tension: 0.4,
                    pointBackgroundColor: "#2dd4bf",
                    pointBorderColor: "#0b1220",
                    pointBorderWidth: 2,
                    pointRadius: 4,
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: { display: false },
                    tooltip: {
                        backgroundColor: "#0b1220",
                        borderColor: "rgba(255,255,255,.12)",
                        borderWidth: 1,
                        titleColor: "#94a3b8",
                        bodyColor: "#fff"
                    }
                },
                scales: {
                    x: {
                        ticks: { color: "#64748b" },
                        grid: { color: "rgba(148,163,184,.08)" }
                    },
                    y: {
                        beginAtZero: true,
                        ticks: {
                            color: "#64748b",
                            precision: 0,
                            stepSize: 1
                        },
                        grid: { color: "rgba(148,163,184,.08)" }
                    }
                }
            }
        });

    }

}

// ===========================
// Call Status Donut Chart
// ===========================

const statusData = data.data.statusData || [];

if (window.Chart) {

    const statusCtx = document.getElementById("statusChart");

    if (statusCtx) {

        const colorMap = {
            completed: "#22c55e",
            calling: "#f59e0b",
            pending: "#14b8a6",
            failed: "#ef4444"
        };

        const labels = statusData.map(s => s.status) || ["No Calls"];
        const counts = statusData.length
            ? statusData.map(s => s.count)
            : [1];

        const colors = statusData.length
            ? labels.map(l => colorMap[l] || "#64748b")
            : ["#334155"];

        new Chart(statusCtx, {
            type: "doughnut",
            data: {
                labels,
                datasets: [{
                    data: counts,
                    backgroundColor: colors,
                    borderColor: "#0b1220",
                    borderWidth: 3,
                    hoverOffset: 6
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: true,
                plugins: {
                    legend: { display: false },
                    tooltip: {
                        backgroundColor: "#0b1220",
                        borderColor: "rgba(255,255,255,.12)",
                        borderWidth: 1,
                        titleColor: "#94a3b8",
                        bodyColor: "#fff"
                    }
                }
            }
        });

        const legend = document.getElementById("statusLegend");

        if (legend) {

            legend.innerText = statusData.length
                ? statusData.map(s => `${s.status} (${s.count})`).join("  |  ")
                : "No call data yet - make your first call!";

        }

    }

}


// ===========================
// Recent Calls
// ===========================

const calls = document.getElementById("recentCalls");

calls.innerHTML = "";

if (data.data.recentCalls.length === 0) {

    calls.innerHTML = `
        <p class="text-slate-500 text-sm">
            No Calls Yet
        </p>
    `;

} else {

    data.data.recentCalls.forEach(call => {

        calls.innerHTML += `

<div class="glass rounded-xl p-4 hover:border-teal-500/30 transition">

    <div class="flex justify-between items-start">

        <div>

            <h3 class="font-semibold text-white">
                ${escapeHtml(call.customerName)}
            </h3>

            <p class="text-xs text-slate-400 mt-1">
                ${escapeHtml(call.phoneNumber || "")}
            </p>

        </div>

        <span class="text-xs px-2 py-1 rounded-full
        ${
            call.status === "completed"
                ? "bg-green-500/20 text-green-400"
                : call.status === "calling"
                ? "bg-yellow-500/20 text-yellow-400"
                : "bg-red-500/20 text-red-400"
        }">
            ${escapeHtml(call.status)}
        </span>

    </div>

    ${
        call.customerInterest
            ? `<p class="text-xs text-teal-300 mt-2">${escapeHtml(call.customerInterest)}</p>`
            : ""
    }

    ${
        Number(call.orderCount) > 0
            ? `<p class="text-xs text-emerald-300 mt-1">${escapeHtml(call.orderCount)} order${Number(call.orderCount) === 1 ? "" : "s"} confirmed</p>`
            : ""
    }

    ${
        !call.customerInterest && call.failureReason
            ? `<p class="text-xs text-red-300 mt-2">${escapeHtml(call.failureReason)}</p>`
            : ""
    }

    <div class="flex justify-between mt-3 text-xs text-slate-400">

        <span>${escapeHtml(call.duration || 0)}s</span>

        <span>${new Date(call.createdAt).toLocaleDateString()}</span>

    </div>

</div>

`;

    });

}


// ===========================
// Recent Chats
// ===========================

const chats = document.getElementById("recentChats");

chats.innerHTML = "";

if (data.data.recentChats.length === 0) {

    chats.innerHTML = `
        <p class="text-slate-500 text-sm">
            No Chats
        </p>
    `;

} else {

    data.data.recentChats.forEach(chat => {

        chats.innerHTML += `

<div class="glass rounded-xl p-4 hover:border-teal-500/30 transition">

    <div class="font-semibold line-clamp-2">
        ${escapeHtml(chat.message)}
    </div>

    <div class="text-xs text-slate-400 mt-3 flex justify-between">

        <span>
            ${new Date(chat.createdAt).toLocaleDateString()}
        </span>

        <span class="text-teal-300">
            AI Chat
        </span>

    </div>

</div>

`;

    });

}
    // ===========================
// Recent Agents
// ===========================

const agents = document.getElementById("recentAgents");

agents.innerHTML = "";

if (data.data.recentAgents.length === 0) {

    agents.innerHTML = `
        <p class="text-slate-500 text-sm">
            No Agents
        </p>
    `;

} else {

    data.data.recentAgents.forEach(agent => {

        agents.innerHTML += `

<div class="glass rounded-xl p-4 hover:border-teal-500/30 transition">

    <div class="flex justify-between items-center">

        <div>

            <h3 class="font-semibold text-white">
                ${escapeHtml(agent.companyName)}
            </h3>

            <p class="text-xs text-slate-400 mt-1">
                ${escapeHtml(agent.role)}
            </p>

        </div>

        <span class="text-lg">
            ${agent.isActive ? "Active" : "Inactive"}
        </span>

    </div>

</div>

`;

    });

}

// ===========================
// Recent Knowledge
// ===========================

const knowledge = document.getElementById("recentKnowledge");

knowledge.innerHTML = "";

if (data.data.recentKnowledge.length === 0) {

    knowledge.innerHTML = `
        <p class="text-slate-500 text-sm">
            No Knowledge
        </p>
    `;

} else {

    data.data.recentKnowledge.forEach(file => {

        knowledge.innerHTML += `

<div class="glass rounded-xl p-4 hover:border-teal-500/30 transition">

    <h3 class="font-semibold text-white">
        ${escapeHtml(file.title)}
    </h3>

    <p class="text-xs text-slate-400 mt-2">
        ${new Date(file.createdAt).toLocaleDateString()}
    </p>

</div>

`;

    });

}

})

.catch(err => {

    console.log(err);

});

// ===============================
// Agents available for a real call
// ===============================

async function loadCallAgents() {

    const select = document.getElementById("callAgent");
    if (!select) return;

    try {

        const res = await fetch("/agent", {
            headers: { Authorization: "Bearer " + token }
        });
        const data = await res.json().catch(() => ({}));

        if (!data.success || !Array.isArray(data.data)) return;

        // Only active agents can answer a real call. Label each option with
        // its role + voice so the category being tested is visible.
        data.data.filter(agent => agent.isActive).forEach(agent => {

            const option = document.createElement("option");
            option.value = agent._id;
            const role = agent.role || "receptionist";
            const savedVoice = String(agent.voice || "").toLowerCase();
            const maleUltraIds = [
                "17488b72-f815-44d8-bdd9-869971c3ec06",
                "01fd7d67-d2a0-4e4e-8c48-42611c71a926",
                "356f4a89-d056-4e2e-8c73-865fa4d3af0a",
                "373e661a-f0ef-4e34-a09e-183184a443e6",
                "565510e8-6b45-45de-8758-13588fbaec73",
                "17ab4eb9-ef77-4a31-85c5-0603e9fce546",
                "1259b7e3-cb8a-43df-9446-30971a46b8b0",
                "17044048-bfab-44b2-9532-9c1b65e9c217"
            ];
            const maleVoices = ["nolan", "graham", "kurt", "man", "male"];
            const isMale = maleVoices.includes(savedVoice) ||
                /\.am_/.test(savedVoice) ||
                maleUltraIds.some((id) => savedVoice.includes(id));
            const voice = isMale
                ? "Male - Modern Ultra"
                : "Female - Modern Ultra";
            option.textContent = `${agent.companyName || "AI Agent"} - ${role} - ${voice}`;
            select.appendChild(option);

        });

    } catch (err) {

        console.error("Unable to load call agents:", err);

    }

}

loadCallAgents();

// ===============================
// Live Call Status & Delivery Reason
// ===============================

const CALL_STATUS_META = {
    idle:       { label: "Idle",          dot: "bg-slate-500",                badge: "bg-slate-500/15 text-slate-300 border-slate-500/20" },
    initiating: { label: "Dialing",       dot: "bg-teal-400 animate-pulse",   badge: "bg-teal-500/15 text-teal-300 border-teal-500/20" },
    ringing:    { label: "Ringing",       dot: "bg-amber-400 animate-pulse",  badge: "bg-amber-500/15 text-amber-300 border-amber-500/20" },
    connected:  { label: "Connected",     dot: "bg-green-400 animate-pulse",  badge: "bg-green-500/15 text-green-300 border-green-500/20" },
    completed:  { label: "Completed",     dot: "bg-green-400",                badge: "bg-green-500/15 text-green-300 border-green-500/20" },
    failed:     { label: "Not Delivered", dot: "bg-red-400",                  badge: "bg-red-500/15 text-red-300 border-red-500/20" }
};

function setStatus(message, type = "initiating") {
    const meta = CALL_STATUS_META[type] || CALL_STATUS_META.idle;
    const textEl = document.getElementById("callStatusText");
    const dotEl = document.getElementById("callStatusDot");
    const badgeEl = document.getElementById("callStatusBadge");
    const reasonEl = document.getElementById("callStatusReason");

    if (textEl) textEl.textContent = message;
    if (dotEl) dotEl.className = "w-2.5 h-2.5 rounded-full shrink-0 " + meta.dot;
    if (badgeEl) {
        badgeEl.textContent = meta.label;
        badgeEl.className = "self-start sm:self-center px-3 py-1 rounded-full text-xs font-semibold border " + meta.badge;
    }
    if (reasonEl && type !== "failed") {
        reasonEl.classList.add("hidden");
        reasonEl.textContent = "";
    }
}
window.setStatus = setStatus;

function statusFromCall(call) {
    if (call.status === "failed") return "failed";
    if (call.status === "completed") return "completed";
    if (call.lastEvent === "call.answered" || call.answeredAt) return "connected";
    if (call.lastEvent === "call.ringing") return "ringing";
    return "initiating";
}

function statusMessage(call) {
    const number = call.phoneNumber ? " to " + call.phoneNumber : "";
    switch (statusFromCall(call)) {
        case "failed":
            return "Call did not reach the customer" + number + ".";
        case "completed":
            return "Call completed" + number + " (" + (call.duration || 0) + " sec).";
        case "connected":
            return "Connected" + number + " - AI agent is speaking.";
        case "ringing":
            return "Ringing customer" + number + "...";
        default:
            return "Initiating outbound call" + number + "...";
    }
}

function renderCallStatus(calls) {
    if (!Array.isArray(calls) || !calls.length) return;
    const latest = calls[0];
    setStatus(statusMessage(latest), statusFromCall(latest));

    const reasonEl = document.getElementById("callStatusReason");
    if (reasonEl) {
        if (latest.failureReason) {
            reasonEl.textContent = "Reason: " + latest.failureReason;
            reasonEl.classList.remove("hidden");
        } else {
            reasonEl.classList.add("hidden");
            reasonEl.textContent = "";
        }
    }

    const historyEl = document.getElementById("callStatusHistory");
    if (historyEl) {
        const previous = calls.slice(1, 5);
        if (!previous.length) {
            historyEl.classList.add("hidden");
            historyEl.innerHTML = "";
            return;
        }
        historyEl.innerHTML = previous.map(c => {
            const meta = CALL_STATUS_META[statusFromCall(c)] || CALL_STATUS_META.idle;
            const tone = meta.badge.split(" ")[1] || "text-slate-300";
            return `<div class="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span class="text-slate-300">${escapeHtml(c.phoneNumber || "Unknown number")}</span>
                <span class="font-semibold ${tone}">${escapeHtml(meta.label)}</span>
                <span class="text-slate-500 w-full">${escapeHtml(c.failureReason || ("Last event: " + (c.lastEvent || "recorded")))}</span>
            </div>`;
        }).join("");
        historyEl.classList.remove("hidden");
    }
}

let callStatusPollTimer = null;

async function loadCallStatus() {
    try {
        const res = await fetch("/telnyx/call-status", {
            headers: { Authorization: "Bearer " + token }
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data && data.success) {
            const calls = data.data || [];
            renderCallStatus(calls);
            return calls;
        }
    } catch (_) {
        // Status polling is advisory; never interrupt dialing.
    }
    return [];
}

function startCallStatusPolling() {
    if (callStatusPollTimer) clearInterval(callStatusPollTimer);
    let attempts = 0;
    callStatusPollTimer = setInterval(async () => {
        attempts++;
        const calls = await loadCallStatus();
        const latest = calls[0];
        if ((latest && ["completed", "failed"].includes(statusFromCall(latest))) || attempts >= 40) {
            clearInterval(callStatusPollTimer);
            callStatusPollTimer = null;
        }
    }, 2500);
}

loadCallStatus();

// ===============================
// Start AI Call
// ===============================

const startCallBtn = document.getElementById("startCall");

if (startCallBtn) {

    startCallBtn.addEventListener("click", async () => {

        // Real phone calls go through Telnyx only. There is no fallback
        // provider: failures are shown instead of silently rerouting.
        const callToInput = document.getElementById("callTo");
        const rawTo = callToInput ? callToInput.value.trim() : "";

        // Accept local Pakistani formats too: 03001234567 / 3001234567 / 0092...
        let to = rawTo.replace(/[\s()\-]/g, "");
        if (to.startsWith("00")) to = "+" + to.slice(2);
        if (!to.startsWith("+")) {
            if (/^03\d{9}$/.test(to)) to = "+92" + to.slice(1);
            else if (/^3\d{9}$/.test(to)) to = "+92" + to;
            else if (/^1\d{10}$/.test(to)) to = "+1" + to;
            else if (to) to = "+" + to;
        }

        if (rawTo && !/^\+[1-9]\d{6,14}$/.test(to)) {

            showToast("Enter a valid number with country code, e.g. +923001234567", "error");
            startCallBtn.disabled = false;
            return;

        }

        startCallBtn.disabled = true;

        try {

            const token = localStorage.getItem("token");

            const res = await fetch("/telnyx/start-call", {

                method: "POST",

                headers: {
                    "Content-Type": "application/json",
                    Authorization: "Bearer " + token
                },

                body: JSON.stringify({
                    ...(to ? { to } : {}),
                    agentId: (document.getElementById("callAgent") || {}).value || ""
                })

            });

            const data = await res.json().catch(() => ({}));

            if (res.ok && data && data.success) {

                const destination = to || "your saved number";
                if (to && window.RecentNumbers) {
                    window.RecentNumbers.remember(to);
                    window.RecentNumbers.refresh().catch(() => {});
                }
                showToast("Calling " + destination + " via Telnyx...", "success");
                setStatus("Initiating outbound call to " + destination + "...", "initiating");
                startCallStatusPolling();

                return;

            }

            // Quota reached: show the upgrade path clearly instead of a generic error.
            if (res.status === 402 && data && data.code === "MINUTE_LIMIT_REACHED") {
                const usageEl = document.getElementById("usageText");
                if (usageEl && data.usage) {
                    usageEl.innerText = data.usage.usedMinutes + " of " +
                        data.usage.limitMinutes + " minutes used (limit reached)";
                }
                const upgradeEl = document.getElementById("usageUpgradeLink");
                if (upgradeEl) upgradeEl.classList.remove("hidden");
                const barEl = document.getElementById("usageBar");
                if (barEl) barEl.style.width = "100%";
            }

            const message =
                (data && data.message) ||
                "Telnyx could not start the call. Please check your Telnyx settings and try again.";

            showToast(message, "error");
            setStatus("Call could not be placed.", "failed");

            const reasonEl = document.getElementById("callStatusReason");
            if (reasonEl) {
                reasonEl.textContent = "Reason: " + message;
                reasonEl.classList.remove("hidden");
            }
            loadCallStatus();

        } catch (err) {

            console.error("Telnyx start-call failed:", err);

            showToast("Unable to start the call. Please try again.", "error");
            setStatus("Call could not be placed.", "failed");

        } finally {

            startCallBtn.disabled = false;

        }

    });

}
// ===============================
// Toast Notification
// ===============================
function showToast(message, type = "success") {

    let toast = document.getElementById("toast");

    if (!toast) {

        toast = document.createElement("div");

        toast.id = "toast";

        document.body.appendChild(toast);

    }

    toast.innerText = message;

    toast.className =
        "fixed top-6 right-6 px-5 py-3 rounded-xl text-white font-medium shadow-xl z-50 transition-all duration-300";

    if (type === "success") {
        toast.classList.add("bg-green-600");
    }

    if (type === "error") {
        toast.classList.add("bg-red-600");
    }

    if (type === "warning") {
        toast.classList.add("bg-yellow-500");
    }

    toast.classList.remove("hidden");

    setTimeout(() => {

        toast.classList.add("hidden");

    }, 3000);

}
// ===============================
// Logout
// ===============================

document.getElementById("logoutBtn").addEventListener("click", () => {

    localStorage.removeItem("token");
    localStorage.removeItem("user");
    fetch("/api/logout", { method: "POST" }).catch(() => {});
    window.location = "/login";

});