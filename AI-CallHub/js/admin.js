// =========================================================================
// AI CallHub - Admin Console (admin-only JWT required)
// =========================================================================

const token = localStorage.getItem("token");

if (!token) {
    toast("Please login first", "error");
    setTimeout(() => { window.location = "/login"; }, 900);
    throw new Error("Admin authentication required");
}

const $ = (id) => document.getElementById(id);
const esc = (value) => window.escapeHtml(value);
const num = (value) => Number(value || 0).toLocaleString();

const formatDate = (value) => {
    if (!value) return "—";
    const d = new Date(value);
    if (isNaN(d.getTime())) return "—";
    return d.toLocaleString(undefined, {
        year: "numeric", month: "short", day: "numeric",
        hour: "2-digit", minute: "2-digit"
    });
};

const formatSeconds = (seconds) => {
    const s = Math.max(0, Math.round(Number(seconds || 0)));
    if (s < 60) return s + "s";
    const m = Math.floor(s / 60);
    const rem = s % 60;
    if (m < 60) return m + "m " + rem + "s";
    return Math.floor(m / 60) + "h " + (m % 60) + "m";
};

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
    if (res.status === 403) {
        toast("Admin access required", "error");
        setTimeout(() => { window.location = "/dashboard"; }, 900);
        throw new Error("Forbidden");
    }

    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.success) {
        throw new Error(data.message || "Request failed");
    }
    return data.data;
}

// =========================================================================
// Overview
// =========================================================================

async function loadOverview() {
    const d = await api("/api/admin/overview");
    const u = d.users || {};
    const c = d.calls || {};
    const r = d.recordings || {};

    $("statUsers").textContent = num(u.total);
    $("statNewUsers").textContent = num(u.newLast30Days) + " new in last 30 days";
    $("statVerified").textContent = num(u.verified);
    $("statSuspended").textContent = num(u.suspended) + " suspended · " + num(u.admins) + " admins";
    $("statCalls").textContent = num(c.total);
    $("statCalls30d").textContent = num(c.last30Days) + " in last 30 days";
    $("statFailed").textContent = num(c.failed);
    $("statActiveCalls").textContent = num(c.active) + " in progress";
    $("statMinutes").textContent = num(c.billedMinutes) + " min";
    $("statPeriodMinutes").textContent = num(Math.round((c.periodBilledSeconds || 0) / 60)) +
        " min billed this period (" + esc(c.period || "") + ")";
    $("statOrders").textContent = num(c.confirmedOrders);
    $("statRecordings").textContent = num(r.total);

    const sources = (r.bySource || [])
        .filter((s) => s._id)
        .map((s) => esc(s._id) + ": " + num(s.count))
        .join(" · ");
    $("statRecordingSources").textContent = sources || "No stored recordings yet";

    const planCounts = { free: 0, pro: 0, enterprise: 0 };
    (u.byPlan || []).forEach((p) => { planCounts[p._id] = p.count; });
    $("statPlans").innerHTML =
        `<div class="flex justify-between"><span>Free</span><span>${num(planCounts.free)}</span></div>` +
        `<div class="flex justify-between"><span>Pro</span><span>${num(planCounts.pro)}</span></div>` +
        `<div class="flex justify-between"><span>Enterprise</span><span>${num(planCounts.enterprise)}</span></div>`;
}

// =========================================================================
// Users
// =========================================================================

async function loadUsers() {
    const params = new URLSearchParams();
    const q = ($("userSearch").value || "").trim();
    const plan = $("planFilter").value;
    const status = $("statusFilter").value;
    if (q) params.set("q", q);
    if (plan) params.set("plan", plan);
    if (status) params.set("status", status);

    const d = await api("/api/admin/users?" + params.toString());
    const rows = d.data || [];
    $("usersCountText").textContent =
        `Showing ${d.count} of ${d.total} account${d.total === 1 ? "" : "s"}`;

    if (!rows.length) {
        $("usersBody").innerHTML =
            '<tr><td colspan="8" class="text-center text-slate-500 py-8">No matching accounts.</td></tr>';
        return;
    }

    $("usersBody").innerHTML = rows.map((u) => {
        const s = u.stats || {};
        const statusChip = u.isSuspended
            ? '<span class="admin-chip admin-chip--bad">Suspended</span>'
            : u.isVerified
                ? '<span class="admin-chip admin-chip--ok">Verified</span>'
                : '<span class="admin-chip admin-chip--warn">Unverified</span>';
        const adminChip = u.isAdmin
            ? '<span class="admin-chip admin-chip--teal">Admin</span>'
            : "";
        const planValue = esc(u.plan || "free");

        return `
        <tr data-user-id="${esc(u._id)}">
            <td>
                <div class="font-semibold text-slate-100">${esc(u.name || "Unnamed")}</div>
                <div class="text-xs text-slate-500">${esc(u.email || "")}</div>
                ${adminChip}
            </td>
            <td>
                <select class="admin-select" data-action="plan" data-id="${esc(u._id)}" aria-label="Plan for ${esc(u.email || u.name)}">
                    <option value="free" ${planValue === "free" ? "selected" : ""}>Free</option>
                    <option value="pro" ${planValue === "pro" ? "selected" : ""}>Pro</option>
                    <option value="enterprise" ${planValue === "enterprise" ? "selected" : ""}>Enterprise</option>
                </select>
            </td>
            <td><div class="flex flex-wrap gap-1">${statusChip}</div></td>
            <td>
                <div class="text-slate-200 font-medium">${num(s.totalCalls)}</div>
                <div class="text-xs text-slate-500">${num(s.failedCalls)} failed</div>
            </td>
            <td>
                <div class="text-slate-200 font-medium">${num(s.periodMinutes)} min</div>
                <div class="text-xs text-slate-500">${num(s.totalBilledMinutes)} min all time</div>
            </td>
            <td>
                <div class="text-emerald-300 font-medium">${num(s.confirmedOrders)} orders</div>
                <div class="text-xs text-slate-500">${num(s.recordings)} recordings</div>
            </td>
            <td class="text-xs text-slate-400 whitespace-nowrap">${esc(formatDate(u.createdAt))}</td>
            <td>
                <div class="flex flex-wrap gap-1.5">
                    <button type="button" class="admin-btn" data-action="verify" data-id="${esc(u._id)}">
                        ${u.isVerified ? "Unverify" : "Verify"}
                    </button>
                    <button type="button" class="admin-btn ${u.isSuspended ? "admin-btn--teal" : "admin-btn--danger"}"
                            data-action="suspend" data-id="${esc(u._id)}">
                        ${u.isSuspended ? "Activate" : "Suspend"}
                    </button>
                    <button type="button" class="admin-btn" data-action="admin" data-id="${esc(u._id)}">
                        ${u.isAdmin ? "Revoke Admin" : "Make Admin"}
                    </button>
                    <button type="button" class="admin-btn admin-btn--danger" data-action="delete" data-id="${esc(u._id)}">
                        Delete
                    </button>
                </div>
            </td>
        </tr>`;
    }).join("");
}

async function updateUser(id, patch) {
    try {
        await api("/api/admin/users/" + encodeURIComponent(id), {
            method: "PATCH",
            body: JSON.stringify(patch)
        });
        toast("Account updated", "success");
        await Promise.all([loadUsers(), loadOverview()]);
    } catch (err) {
        toast(err.message || "Could not update account", "error");
        await loadUsers();
    }
}

$("usersBody").addEventListener("click", async (e) => {
    const btn = e.target.closest("button[data-action]");
    if (!btn) return;
    const { action, id } = btn.dataset;
    const row = btn.closest("tr");
    const email = row ? row.querySelector("td div.text-xs")?.textContent : "this account";

    btn.disabled = true;
    try {
        if (action === "verify") {
            const currentlyVerified = btn.textContent.trim() === "Unverify";
            await updateUser(id, { isVerified: !currentlyVerified });
        } else if (action === "suspend") {
            const currentlySuspended = btn.textContent.trim() === "Activate";
            if (!currentlySuspended && !window.confirm("Suspend " + email + "? Their sessions will stop working immediately.")) {
                return;
            }
            await updateUser(id, { isSuspended: !currentlySuspended });
        } else if (action === "admin") {
            const currentlyAdmin = btn.textContent.trim() === "Revoke Admin";
            await updateUser(id, { isAdmin: !currentlyAdmin });
        } else if (action === "delete") {
            if (!window.confirm("Permanently delete " + email + " and all of their calls, agents, chats and knowledge?")) {
                return;
            }
            await api("/api/admin/users/" + encodeURIComponent(id), { method: "DELETE" });
            toast("Account deleted", "success");
            await Promise.all([loadUsers(), loadOverview()]);
        }
    } catch (err) {
        toast(err.message || "Action failed", "error");
    } finally {
        btn.disabled = false;
    }
});

$("usersBody").addEventListener("change", async (e) => {
    const sel = e.target.closest("select[data-action='plan']");
    if (!sel) return;
    await updateUser(sel.dataset.id, { plan: sel.value });
});

let searchTimer = null;
$("userSearch").addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
        loadUsers().catch((err) => toast(err.message, "error"));
    }, 250);
});
$("planFilter").addEventListener("change", () => loadUsers().catch((err) => toast(err.message, "error")));
$("statusFilter").addEventListener("change", () => loadUsers().catch((err) => toast(err.message, "error")));

// =========================================================================
// Failures & Recordings
// =========================================================================

async function loadFailures() {
    const d = await api("/api/admin/failures");
    const rows = d.data || [];
    if (!rows.length) {
        $("failuresBody").innerHTML =
            '<tr><td colspan="6" class="text-center text-slate-500 py-8">No failed deliveries recorded.</td></tr>';
        return;
    }
    $("failuresBody").innerHTML = rows.map((c) => `
        <tr>
            <td class="text-xs text-slate-400 whitespace-nowrap">${esc(formatDate(c.createdAt))}</td>
            <td>
                <div class="text-slate-200">${esc(c.ownerName || "Deleted account")}</div>
                <div class="text-xs text-slate-500">${esc(c.ownerEmail || "")}</div>
            </td>
            <td class="font-mono text-slate-300">${esc(c.phoneNumber || "")}</td>
            <td class="text-rose-300 max-w-xs">${esc(c.failureReason || "Not specified")}</td>
            <td class="text-xs text-slate-400 font-mono">${esc(c.hangupCause || "—")}</td>
            <td class="text-xs text-slate-500 font-mono">${esc(c.lastEvent || "—")}</td>
        </tr>`).join("");
}

async function loadRecordings() {
    const d = await api("/api/admin/recordings");
    const rows = d.data || [];
    if (!rows.length) {
        $("recordingsBody").innerHTML =
            '<tr><td colspan="6" class="text-center text-slate-500 py-8">No stored recordings yet.</td></tr>';
        return;
    }
    $("recordingsBody").innerHTML = rows.map((c) => `
        <tr>
            <td class="text-xs text-slate-400 whitespace-nowrap">${esc(formatDate(c.createdAt))}</td>
            <td>
                <div class="text-slate-200">${esc(c.ownerName || "Deleted account")}</div>
                <div class="text-xs text-slate-500">${esc(c.ownerEmail || "")}</div>
            </td>
            <td class="font-mono text-slate-300">${esc(c.phoneNumber || "")}</td>
            <td><span class="admin-chip admin-chip--teal">${esc(c.recordingSource || "unknown")}</span></td>
            <td class="text-xs text-slate-400 font-mono">${esc(c.recordingFormat || "—")}</td>
            <td class="text-slate-300">${esc(formatSeconds(c.duration))}</td>
        </tr>`).join("");
}

// =========================================================================
// Tabs, refresh & logout
// =========================================================================

const tabLoaders = { users: loadUsers, failures: loadFailures, recordings: loadRecordings };
document.querySelectorAll(".admin-tab").forEach((tab) => {
    tab.addEventListener("click", async () => {
        const key = tab.dataset.tab;
        document.querySelectorAll(".admin-tab").forEach((t) => {
            t.classList.toggle("admin-tab--active", t === tab);
        });
        ["users", "failures", "recordings"].forEach((name) => {
            $("tab-" + name).classList.toggle("hidden", name !== key);
        });
        try {
            await tabLoaders[key]();
        } catch (err) {
            toast(err.message || "Unable to load data", "error");
        }
    });
});

async function refreshAll() {
    await Promise.all([loadOverview(), loadUsers(), loadFailures(), loadRecordings()]);
}

$("refreshBtn").addEventListener("click", async () => {
    $("refreshBtn").disabled = true;
    try {
        await refreshAll();
        toast("Admin data refreshed", "success");
    } catch (err) {
        toast(err.message || "Unable to refresh", "error");
    } finally {
        $("refreshBtn").disabled = false;
    }
});

$("logoutBtn")?.addEventListener("click", () => {
    localStorage.removeItem("token");
    localStorage.removeItem("user");
    fetch("/api/logout", { method: "POST" }).catch(() => {});
    window.location = "/login";
});

refreshAll().catch((err) => {
    toast(err.message || "Unable to load admin console", "error");
});
