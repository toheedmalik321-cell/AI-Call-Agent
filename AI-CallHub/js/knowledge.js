// Always read the current token from storage (auth.js may clear a stale one
// on DOMContentLoaded after this script has already started).
const getToken = () => localStorage.getItem("token");

if (!getToken()) {
    window.location = "/login";
}

let currentFiles = [];
let busy = false;

const authHeaders = () => ({
    Authorization: "Bearer " + (getToken() || "")
});

// Handle expired / invalid sessions clearly instead of silently failing.
const handleAuthFailure = (response, result) => {
    if (response.status === 401) {
        localStorage.removeItem("token");
        localStorage.removeItem("user");
        toast("Session expired. Please log in again.", "error");
        setTimeout(() => { window.location = "/login"; }, 900);
        return true;
    }
    return false;
};

// Knowledge list
const knowledgeList = document.getElementById("knowledgeList");

// ==============================
// Load Knowledge
// ==============================

async function loadKnowledge() {

    try {

        // Loading message
        knowledgeList.innerHTML = `
            <div class="col-span-full text-center py-12">
                <div class="text-4xl mb-3">📚</div>
                <p class="text-slate-400">
                    Loading knowledge...
                </p>
            </div>
        `;

        const response = await fetch("/api/knowledge", {

            method: "GET",

            headers: {
                Authorization: "Bearer " + (getToken() || "")
            }

        });

        const result = await response.json();
        if (handleAuthFailure(response, result)) return;

        // Agar API error de
        if (!result.success) {

            knowledgeList.innerHTML = `
                <div class="col-span-full text-center py-12">
                    <p class="text-red-400">
                        ${escapeHtml(result.message || "Unable to load knowledge")}
                    </p>
                </div>
            `;

            return;
        }

        const files = result.data;
        currentFiles = files;
        updateStatus();

        // Agar koi file nahi hai
        if (!files || files.length === 0) {

            knowledgeList.innerHTML = `
                <div class="col-span-full text-center py-16">

                    <div class="text-6xl mb-4">
                        📚
                    </div>

                    <h2 class="text-xl font-semibold text-white">
                        No Knowledge Uploaded
                    </h2>

                    <p class="text-slate-400 mt-2 mb-6">
                        Upload your first PDF to give your AI agent knowledge.
                    </p>

                    <a
                        href="/add-knowledge"
                        class="inline-flex
                               items-center
                               gap-2
                               bg-teal-600
                               hover:bg-teal-500
                               px-5
                               py-3
                               rounded-xl
                               font-semibold
                               transition">

                        📤 Upload Knowledge

                    </a>

                </div>
            `;

            return;
        }

        // Clear list
        knowledgeList.innerHTML = "";

        // Create cards
        files.forEach(file => {

            const card = document.createElement("div");

            card.className = `
                knowledge-wrapper
                glass
                rounded-2xl
                p-6
                border
                border-white/10
            `;

            card.innerHTML = `

                <div class="flex items-start justify-between gap-4">

                    <div class="flex items-center gap-4">

                        <div class="
                            w-12
                            h-12
                            rounded-xl
                            bg-red-500/10
                            border
                            border-red-500/20
                            flex
                            items-center
                            justify-center
                            text-2xl
                        ">
                            📄
                        </div>

                        <div>

                            <h3 class="font-bold text-lg text-white">
                                ${escapeHtml(file.title)}
                            </h3>

                            <p class="text-xs text-slate-500 mt-1">
                                ${escapeHtml(file.fileName)}
                            </p>

                        </div>

                    </div>

                    ${
                        file.isActive
                        ? `
                            <span class="
                                px-3
                                py-1
                                rounded-full
                                text-xs
                                font-semibold
                                bg-green-500/10
                                text-green-400
                                border
                                border-green-500/20
                            ">
                                Active
                            </span>
                        `
                        : `
                            <span class="
                                px-3
                                py-1
                                rounded-full
                                text-xs
                                font-semibold
                                bg-slate-500/10
                                text-slate-400
                                border
                                border-white/10
                            ">
                                Inactive
                            </span>
                        `
                    }

                </div>


                <div class="mt-5 text-sm text-slate-400">

                    <p>
                        📅 Uploaded:
                        ${new Date(file.createdAt).toLocaleDateString()}
                    </p>

                </div>


                <div class="
                    flex
                    flex-wrap
                    gap-3
                    mt-6
                ">

                    <a
                        href="/view-knowledge?id=${file._id}"
                        class="
                            flex-1
                            text-center
                            bg-teal-500/10
                            hover:bg-teal-600/20
                            text-teal-300
                            border
                            border-teal-500/20
                            px-4
                            py-2.5
                            rounded-xl
                            font-medium
                            transition
                        ">
                        👁 View
                    </a>


                    ${
                        !file.isActive
                        ? `
                            <button
                                type="button"
                                data-action="activate"
                                data-id="${escapeHtml(file._id)}"
                                class="
                                    flex-1
                                    bg-green-600/10
                                    hover:bg-green-600/20
                                    text-green-400
                                    border
                                    border-green-500/20
                                    px-4
                                    py-2.5
                                    rounded-xl
                                    font-medium
                                    transition
                                ">
                                ✓ Activate
                            </button>
                        `
                        : `
                            <button
                                type="button"
                                data-action="deactivate"
                                data-id="${escapeHtml(file._id)}"
                                class="
                                    flex-1
                                    bg-amber-600/10
                                    hover:bg-amber-600/20
                                    text-amber-300
                                    border
                                    border-amber-500/20
                                    px-4
                                    py-2.5
                                    rounded-xl
                                    font-medium
                                    transition
                                ">
                                Deactivate
                            </button>
                        `
                    }


                    <button
                        type="button"
                        data-action="delete"
                        data-id="${escapeHtml(file._id)}"
                        class="
                            px-4
                            py-2.5
                            rounded-xl
                            bg-red-600/10
                            hover:bg-red-600/20
                            text-red-400
                            border
                            border-red-500/20
                            font-medium
                            transition
                        ">
                        🗑
                    </button>

                </div>

            `;

            knowledgeList.appendChild(card);

        });

    } catch (error) {

        console.error("Knowledge Error:", error);

        knowledgeList.innerHTML = `
            <div class="col-span-full text-center py-12">

                <div class="text-4xl mb-3">
                    ⚠️
                </div>

                <p class="text-red-400">
                    Error loading knowledge.
                </p>

                <p class="text-slate-500 text-sm mt-2">
                    Please try again.
                </p>

            </div>
        `;

    }

}


// ==============================
// Activate Knowledge
// ==============================

const updateStatus = () => {
    const el = document.getElementById("knowledgeStatus");
    if (!el) return;
    const total = currentFiles.length;
    const active = currentFiles.filter((f) => f.isActive).length;
    el.textContent = active + " of " + total + " document" + (total === 1 ? "" : "s") + " active — AI uses all active documents.";
};

// Shared single-document state toggle. Returns true on success.
const setKnowledgeState = async (id, active, button) => {
    if (busy) return false;
    busy = true;
    if (button) button.disabled = true;
    try {
        const response = await fetch(
            `/api/knowledge/${id}/${active ? "active" : "inactive"}`,
            { method: "PUT", headers: authHeaders() }
        );
        const result = await response.json().catch(() => ({}));
        if (handleAuthFailure(response, result)) return false;
        toast(result.message || (active ? "Knowledge activated." : "Knowledge deactivated."), result.success ? "success" : "error");
        if (result.success) {
            currentFiles = currentFiles.map((f) =>
                String(f._id) === String(id) ? { ...f, isActive: active } : f
            );
            updateStatus();
            await loadKnowledge();
        }
        return Boolean(result.success);
    } catch (error) {
        console.error(error);
        toast("Unable to update knowledge. Check your connection.", "error");
        return false;
    } finally {
        busy = false;
        if (button) button.disabled = false;
    }
};

async function activateKnowledge(id, button) {
    return setKnowledgeState(id, true, button);
}

async function deactivateKnowledge(id, button) {
    return setKnowledgeState(id, false, button);
}

// Switch every document on or off in one click so the user can quickly go
// from "all off" to "only the 1 PDF I want" (or activate all of them again).
async function setAllKnowledge(active) {
    if (busy || !currentFiles.length) return;
    const targets = active
        ? currentFiles.filter((f) => !f.isActive)
        : currentFiles.filter((f) => f.isActive);
    if (!targets.length) {
        toast(active ? "All documents are already active." : "All documents are already inactive.", "info");
        return;
    }
    busy = true;
    const activateAllBtn = document.getElementById("activateAllBtn");
    const deactivateAllBtn = document.getElementById("deactivateAllBtn");
    if (activateAllBtn) activateAllBtn.disabled = true;
    if (deactivateAllBtn) deactivateAllBtn.disabled = true;
    let done = 0;
    try {
        for (const file of targets) {
            const response = await fetch(
                `/api/knowledge/${file._id}/${active ? "active" : "inactive"}`,
                { method: "PUT", headers: authHeaders() }
            );
            const result = await response.json().catch(() => ({}));
            if (handleAuthFailure(response, result)) return;
            if (result.success) done++;
        }
        toast(done + " document" + (done === 1 ? "" : "s") + (active ? " activated." : " deactivated."));
        await loadKnowledge();
    } catch (error) {
        console.error(error);
        toast("Unable to update all documents.", "error");
    } finally {
        busy = false;
        if (activateAllBtn) activateAllBtn.disabled = false;
        if (deactivateAllBtn) deactivateAllBtn.disabled = false;
    }
}


async function deleteKnowledge(id) {

    const confirmDelete = await confirmDialog(
        "Delete this knowledge? This cannot be undone."
    );

    if (!confirmDelete) {
        return;
    }

    try {

        const response = await fetch(
            `/api/knowledge/${id}`,
            {
                method: "DELETE",

                headers: authHeaders()
            }
        );

        const result = await response.json().catch(() => ({}));
        if (handleAuthFailure(response, result)) return;
        toast(result.message || "Unable to delete knowledge.", result.success ? "success" : "error");

        if (result.success) {
            loadKnowledge();
        }

    } catch (error) {

        console.error(error);

        toast("Unable to delete knowledge.", "error");

    }

}


// ==============================
// Security Helper
// ==============================

function escapeHtml(text) {

    if (!text) {
        return "";
    }

    return text
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");

}


// ==============================
// CSP-safe event wiring (no inline onclick: the live CSP has no
// 'unsafe-inline', so inline handlers are silently blocked by the browser).
// ==============================

knowledgeList.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-action]");
    if (!button || !knowledgeList.contains(button)) return;
    const id = button.dataset.id || "";
    const action = button.dataset.action;
    if (action === "activate") activateKnowledge(id, button);
    else if (action === "deactivate") deactivateKnowledge(id, button);
    else if (action === "delete") deleteKnowledge(id);
});

document.getElementById("activateAllBtn")?.addEventListener("click", () => setAllKnowledge(true));
document.getElementById("deactivateAllBtn")?.addEventListener("click", () => setAllKnowledge(false));


// ==============================
// Start
// ==============================

loadKnowledge();