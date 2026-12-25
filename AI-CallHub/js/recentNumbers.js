// ==============================================
// Recent phone numbers — one-click redial picker
// Works on Dashboard and Add Call Record. CSP-safe:
// all clicks are delegated via data-action (no inline handlers).
// ==============================================

(function () {
    const STORAGE_KEY = "aicallhub_last_number";

    const escapeHtml = (value) =>
        String(value == null ? "" : value)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#39;");

    const getToken = () => localStorage.getItem("token");

    const remember = (number) => {
        const clean = String(number || "").trim();
        if (!clean) return;
        try {
            localStorage.setItem(STORAGE_KEY, clean);
        } catch (_) {
            // Storage may be disabled; the API list still works.
        }
        document.querySelectorAll("[data-recent-numbers-input]").forEach((input) => {
            input.value = clean;
        });
        highlightSelected();
    };

    const highlightSelected = () => {
        const selected = String(
            (document.querySelector("[data-recent-numbers-input]") || {}).value || ""
        ).replace(/[\s()\-]/g, "");
        document.querySelectorAll('[data-action="pick-recent-number"]').forEach((btn) => {
            const num = String(btn.dataset.number || "").replace(/[\s()\-]/g, "");
            btn.classList.toggle("ring-2", Boolean(selected) && num === selected);
            btn.classList.toggle("ring-teal-400/70", Boolean(selected) && num === selected);
        });
    };

    const render = (listEl, numbers) => {
        if (!listEl) return;
        if (!Array.isArray(numbers) || !numbers.length) {
            listEl.innerHTML =
                '<span class="text-xs text-slate-500">Recent numbers will appear here after your first call.</span>';
            return;
        }

        const nameOf = (item) => {
            const name = String(item.customerName || "").trim();
            if (!name || /^(unknown customer|phone customer|unknown)$/i.test(name)) return "";
            return name;
        };

        listEl.innerHTML = numbers.map((item) => {
            const number = String(item.phoneNumber || "").trim();
            if (!number) return "";
            const label = escapeHtml(number);
            const name = nameOf(item);
            const count = Number(item.callCount || 1) > 1
                ? `<span class="text-[10px] rounded-full bg-teal-500/20 text-teal-200 px-1.5 py-0.5">${Number(item.callCount)}</span>`
                : "";
            const title = name ? `${name} — ${number}` : number;
            return `<button type="button" data-action="pick-recent-number" data-number="${label}" title="${escapeHtml(title)}"
                class="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/5 hover:bg-teal-500/15 hover:border-teal-400/40 px-3 py-1.5 text-xs text-slate-200 transition">
                <span class="text-teal-300 font-semibold">&#9742;</span>
                ${name ? `<span class="font-medium text-white">${escapeHtml(name)}</span>` : ""}
                <span class="${name ? "text-slate-400" : "text-white font-medium"}">${label}</span>
                ${count}
            </button>`;
        }).join("") +
        '<button type="button" data-action="clear-phone" class="text-xs text-slate-400 hover:text-white underline underline-offset-2 px-2 py-1">Clear</button>';

        highlightSelected();
    };

    let cached = [];

    const refresh = async () => {
        const token = getToken();
        if (!token) return [];
        try {
            const res = await fetch("/api/calls/recent-numbers", {
                headers: { Authorization: "Bearer " + token }
            });
            if (res.status === 401) {
                localStorage.removeItem("token");
                window.location.href = "/login";
                return [];
            }
            const data = await res.json().catch(() => ({}));
            if (res.ok && data && data.success && Array.isArray(data.data)) {
                cached = data.data;
                document.querySelectorAll("[data-recent-numbers-list]").forEach((el) => render(el, cached));
                const input = document.querySelector("[data-recent-numbers-input]");
                if (input && !input.value.trim()) {
                    let last = "";
                    try { last = localStorage.getItem(STORAGE_KEY) || ""; } catch (_) {}
                    if (last) input.value = last;
                    else if (cached[0] && cached[0].phoneNumber) input.value = cached[0].phoneNumber;
                }
                highlightSelected();
                return cached;
            }
        } catch (err) {
            console.warn("Recent numbers unavailable:", err);
        }
        return [];
    };

    document.addEventListener("click", (event) => {
        const btn = event.target.closest("[data-action]");
        if (!btn) return;
        const action = btn.dataset.action;
        if (action === "pick-recent-number") {
            remember(btn.dataset.number || "");
        } else if (action === "clear-phone") {
            document.querySelectorAll("[data-recent-numbers-input]").forEach((input) => {
                input.value = "";
            });
            try { localStorage.removeItem(STORAGE_KEY); } catch (_) {}
            highlightSelected();
        }
    });

    document.addEventListener("input", (event) => {
        if (event.target && event.target.matches("[data-recent-numbers-input]")) highlightSelected();
    });

    window.RecentNumbers = { refresh, remember, getNumbers: () => cached };

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", refresh);
    } else {
        refresh();
    }
})();
