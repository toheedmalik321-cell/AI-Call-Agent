const token = localStorage.getItem("token");

if (!token) {
    window.location = "/login";
}

function badge(status) {
    const map = {
        completed: "bg-green-500/15 text-green-300 border-green-500/20",
        calling: "bg-yellow-500/15 text-yellow-300 border-yellow-500/20",
        failed: "bg-red-500/15 text-red-300 border-red-500/20",
        pending: "bg-slate-500/15 text-slate-300 border-slate-500/20"
    };
    return `<span class="inline-flex px-3 py-1 rounded-full text-xs font-semibold border ${map[status] || map.pending}">${escapeHtml(status || "pending")}</span>`;
}

function providerLabel(call) {
    if (call.provider === "telnyx") return "Real Telnyx";
    if (call.provider === "asterisk") return "Asterisk";
    return "Manual/Test";
}

async function loadCalls() {
    try {
        const res = await fetch("/api/calls", {
            headers: { Authorization: "Bearer " + token }
        });
        const data = await res.json();
        const table = document.getElementById("callsTable");
        table.innerHTML = "";

        const calls = (data && data.success && Array.isArray(data.data)) ? data.data : [];
        const q = (document.getElementById("callSearch")?.value || "").toLowerCase().trim();
        const statusFilter = document.getElementById("statusFilter")?.value || "all";
        const filtered = calls.filter(c => {
            const hay = `${c.customerName || ""} ${c.phoneNumber || ""} ${c.customerMessage || ""} ${c.outcome || ""} ${c.failureReason || ""} ${c.customerInterest || ""} ${c.orderDetails || ""} ${c.callSummary || ""} ${c.agent?.companyName || ""} ${c.agentRole || c.agent?.role || ""}`.toLowerCase();
            const okQ = !q || hay.includes(q);
            const okS = statusFilter === "all" || c.status === statusFilter;
            return okQ && okS;
        });

        updateStats(calls);

        if (filtered.length === 0) {
            table.innerHTML = `
            <tr>
                <td colspan="9" class="px-6 py-14 text-center">
                    <div class="max-w-md mx-auto">
                        <div class="w-14 h-14 rounded-2xl bg-teal-500/10 border border-teal-500/20 flex items-center justify-center text-2xl mb-4 mx-auto">📞</div>
                        <p class="text-slate-200 font-semibold">No call records found</p>
                        <p class="text-slate-500 text-sm mt-2">Real Telnyx calls are started from the Dashboard. Use "Add Call Record" for manual entries or AI response testing.</p>
                    </div>
                </td>
            </tr>`;
            return;
        }

        filtered.forEach(call => {
            const role = call.agentRole || call.agent?.role || "-";
            const voice = call.agentVoice || call.agent?.voice || "-";
            const outcome = call.failureReason || call.outcome || (call.callSummary ? String(call.callSummary).slice(0, 90) : "-");
            const orders = Number(call.orderCount || 0);
            table.innerHTML += `
            <tr class="hover:bg-white/[0.02] transition">
                <td class="px-5 py-4">
                    <div class="font-medium text-white">${escapeHtml(call.customerName || "Unknown Customer")}</div>
                    <div class="text-xs text-slate-500 mt-1">${escapeHtml(providerLabel(call))}</div>
                </td>
                <td class="px-5 py-4 text-slate-300">${escapeHtml(call.phoneNumber || "-")}</td>
                <td class="px-5 py-4">
                    <div class="text-slate-200 capitalize">${escapeHtml(role)}</div>
                    <div class="text-xs text-slate-500 mt-1">${escapeHtml(voice)}</div>
                </td>
                <td class="px-5 py-4">${badge(call.status)}</td>
                <td class="px-5 py-4 text-teal-300 max-w-[220px]"><div class="truncate" title="${escapeHtml(call.customerInterest || "")}">${escapeHtml(call.customerInterest || "-")}</div></td>
                <td class="px-5 py-4">
                    ${orders > 0
                        ? `<span class="inline-flex px-3 py-1 rounded-full text-xs font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/20">${escapeHtml(orders)} confirmed</span>`
                        : `<span class="text-xs text-slate-500">None</span>`}
                </td>
                <td class="px-5 py-4 text-slate-300">${escapeHtml(call.duration ?? 0)} sec</td>
                <td class="px-5 py-4 text-slate-400 max-w-[260px]"><div class="truncate" title="${escapeHtml(outcome)}">${escapeHtml(outcome)}</div></td>
                <td class="px-5 py-4">
                    <div class="flex gap-2">
                        <a href="/call-details?id=${call._id}" class="bg-teal-600/90 hover:bg-teal-500 px-3 py-2 rounded-lg text-sm font-medium">View</a>
                        <button data-action="delete-call" data-id="${escapeHtml(call._id)}" class="bg-red-600/80 hover:bg-red-600 px-3 py-2 rounded-lg text-sm font-medium">Delete</button>
                    </div>
                </td>
            </tr>`;
        });
    } catch (err) {
        console.error(err);
    }
}

function updateStats(calls) {
    const total = document.getElementById("totalCallCount");
    const completed = document.getElementById("completedCount");
    const calling = document.getElementById("callingCount");
    const failed = document.getElementById("failedCount");
    const pending = document.getElementById("pendingCount");
    const totalOrders = document.getElementById("totalOrdersCount");
    if (!total) return;
    total.textContent = calls.length;
    if (totalOrders) totalOrders.textContent = calls.reduce((sum, c) => sum + Number(c.orderCount || 0), 0);
    completed.textContent = calls.filter(c => c.status === "completed").length;
    calling.textContent = calls.filter(c => c.status === "calling").length;
    failed.textContent = calls.filter(c => c.status === "failed").length;
    if (pending) pending.textContent = calls.filter(c => c.status === "pending").length;
}

async function deleteCall(id) {
    if (!(await confirmDialog("Delete this call? This cannot be undone."))) return;
    try {
        const res = await fetch("/api/calls/" + id, {
            method: "DELETE",
            headers: { Authorization: "Bearer " + token }
        });
        const data = await res.json();
        toast(data.message || "Deleted");
        loadCalls();
    } catch (err) {
        console.error(err);
        toast("Failed to delete call.", "error");
    }
}

document.getElementById("deleteAllCalls")?.addEventListener("click", async () => {
    if (!(await confirmDialog("Delete all call records? This cannot be undone."))) return;
    try {
        const res = await fetch("/api/calls", {
            method: "DELETE",
            headers: { Authorization: "Bearer " + token }
        });
        const data = await res.json().catch(() => ({}));
        toast(data.message || "All call records deleted.", data.success ? "success" : "error");
        if (data.success) loadCalls();
    } catch (err) {
        console.error(err);
        toast("Failed to delete call records.", "error");
    }
});

document.getElementById("callSearch")?.addEventListener("input", () => loadCalls());
document.getElementById("statusFilter")?.addEventListener("change", () => loadCalls());

// CSP-safe delegation (no inline onclick under nonce-based CSP).
document.getElementById("callsTable")?.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-action='delete-call']");
    if (button) deleteCall(button.dataset.id || "");
});
loadCalls();
setInterval(loadCalls, 15000);

