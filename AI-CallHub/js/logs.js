// =========================================================================
// AI CallHub - Activity / Audit Log UI
// =========================================================================

const token = localStorage.getItem("token");

if (!token) {
    toast("Please login first", "error");
    setTimeout(() => { window.location = "/login"; }, 900);
    throw new Error("Authentication required");
}

const $ = (id) => document.getElementById(id);
const esc = (value) => window.escapeHtml(value);
const num = (value) => Number(value || 0).toLocaleString();

// Admin controls must follow the server's current DB role, not a stale JWT
// claim that can remain after an admin is revoked. The admin middleware
// returns 403 for non-admins, so use that authoritative check once on load.
let isAdmin = false;

const verifyAdmin = async () => {
    try {
        const res = await fetch("/api/admin/overview", {
            headers: { Authorization: "Bearer " + token }
        });
        isAdmin = res.ok;
    } catch (_) {
        isAdmin = false;
    }
    if (isAdmin) {
        $("scopeFilter").classList.remove("hidden");
        $("accountHeader").classList.remove("hidden");
        $("pruneBtn").classList.remove("hidden");
        const initialScope = new URLSearchParams(window.location.search).get("scope");
        if (initialScope === "mine") $("scopeFilter").value = "mine";
    }
};

const formatDate = (value) => {
    if (!value) return "—";
    const d = new Date(value);
    if (isNaN(d.getTime())) return "—";
    return d.toLocaleString(undefined, {
        year: "numeric", month: "short", day: "numeric",
        hour: "2-digit", minute: "2-digit", second: "2-digit"
    });
};

const showAccountColumn = () => isAdmin && $("scopeFilter").value !== "mine";

async function api(path, options = {}) {
    const res = await fetch(path, {
        ...options,
        headers: {
            "Content-Type": "application/json",
            Authorization: "Bearer " + token,
            ...(options.headers || {})
        }
    });
    if (res.status === 401) {
        localStorage.removeItem("token");
        localStorage.removeItem("user");
        toast("Session expired. Please login again.", "error");
        setTimeout(() => { window.location = "/login"; }, 900);
        throw new Error("Unauthorized");
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.success) throw new Error(data.message || "Request failed");
    return data;
}

function renderRows(rows, append = false) {
    const tbody = $("logsBody");
    const showAccount = showAccountColumn();
    const html = rows.map((row) => {
        const details = row.details && Object.keys(row.details).length
            ? `<details class="logs-details"><summary>View details</summary><pre>${esc(JSON.stringify(row.details, null, 2))}</pre></details>`
            : '<span class="text-slate-600 text-xs">—</span>';
        const accountCell = showAccount
            ? `<td><div class="text-slate-200">${esc(row.ownerName || row.ownerEmail || "System")}</div>` +
              (row.ownerEmail ? `<div class="text-xs text-slate-500">${esc(row.ownerEmail)}</div>` : "") +
              (row.targetEmail ? `<div class="text-xs text-amber-300/80">→ ${esc(row.targetEmail)}</div>` : "") +
              `</td>`
            : "";
        return `
        <tr>
            <td class="text-xs text-slate-400 whitespace-nowrap">${esc(formatDate(row.createdAt))}</td>
            <td><span class="log-chip log-chip--${esc(row.level || "info")}">${esc(row.level || "info")}</span></td>
            <td class="text-xs text-slate-400 capitalize">${esc(row.category || "")}</td>
            <td class="font-mono text-xs text-teal-300">${esc(row.action || "")}</td>
            <td class="text-slate-200 max-w-md">${esc(row.message || "")}</td>
            ${accountCell}
            <td>${details}</td>
        </tr>`;
    }).join("");

    if (append) {
        tbody.insertAdjacentHTML("beforeend", html);
    } else {
        tbody.innerHTML = html || `<tr><td colspan="7" class="text-center text-slate-500 py-10">No matching activity yet.</td></tr>`;
    }
    $("accountHeader").classList.toggle("hidden", !showAccount);
}

let currentSkip = 0;

async function loadLogs(append = false) {
    currentSkip = append ? currentSkip : 0;
    const params = new URLSearchParams({ limit: "50", skip: String(currentSkip) });
    const q = ($("logSearch").value || "").trim();
    const level = $("levelFilter").value;
    const category = $("categoryFilter").value;
    const scope = isAdmin ? $("scopeFilter").value : "";
    if (q) params.set("q", q);
    if (level) params.set("level", level);
    if (category) params.set("category", category);
    if (scope) params.set("scope", scope);

    const data = await api("/api/logs?" + params.toString());
    const byLevel = { info: 0, warn: 0, error: 0 };
    (data.byLevel || []).forEach((x) => { byLevel[x._id] = x.count; });

    $("summaryTotal").textContent = num(data.total);
    $("summaryInfo").textContent = num(byLevel.info);
    $("summaryWarn").textContent = num(byLevel.warn);
    $("summaryError").textContent = num(byLevel.error);
    $("logsCount").textContent = `Showing ${num(data.data.length)} of ${num(data.total)} events`;

    renderRows(data.data || [], append);
    currentSkip += (data.data || []).length;
    $("loadMoreBtn").classList.toggle("hidden", currentSkip >= data.total);
}

let searchTimer = null;
$("logSearch").addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => loadLogs().catch((e) => toast(e.message, "error")), 250);
});
$("levelFilter").addEventListener("change", () => loadLogs().catch((e) => toast(e.message, "error")));
$("categoryFilter").addEventListener("change", () => loadLogs().catch((e) => toast(e.message, "error")));
$("scopeFilter").addEventListener("change", () => loadLogs().catch((e) => toast(e.message, "error")));

$("loadMoreBtn").addEventListener("click", () => {
    $("loadMoreBtn").disabled = true;
    loadLogs(true)
        .catch((e) => toast(e.message, "error"))
        .finally(() => { $("loadMoreBtn").disabled = false; });
});

$("refreshBtn").addEventListener("click", () => {
    $("refreshBtn").disabled = true;
    loadLogs()
        .then(() => toast("Activity log refreshed", "success"))
        .catch((e) => toast(e.message, "error"))
        .finally(() => { $("refreshBtn").disabled = false; });
});

$("pruneBtn").addEventListener("click", async () => {
    if (!(await confirmDialog("Delete activity log entries older than 90 days? Recent entries stay intact."))) return;
    $("pruneBtn").disabled = true;
    try {
        const data = await api("/api/logs", {
            method: "DELETE",
            body: JSON.stringify({ olderThanDays: 90 })
        });
        toast(`Pruned ${data.deleted} old log entries`, "success");
        await loadLogs();
    } catch (e) {
        toast(e.message || "Could not prune logs", "error");
    } finally {
        $("pruneBtn").disabled = false;
    }
});

setInterval(() => {
    if ($("autoRefresh").checked && document.visibilityState === "visible") {
        loadLogs().catch(() => {});
    }
}, 20000);

// logoutBtn is handled centrally by auth.js on every page that includes it.

verifyAdmin().then(() => loadLogs()).catch((e) => toast(e.message || "Unable to load activity logs", "error"));
