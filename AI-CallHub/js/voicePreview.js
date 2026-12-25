// ==============================================
// Instant browser voice preview + live Telnyx voice library
// CSP-safe: delegated via data-action, no inline handlers.
// ==============================================

(function () {
    const statusEl = () => document.getElementById("previewStatus");
    const setStatus = (text, isError) => {
        const el = statusEl();
        if (!el) return;
        el.textContent = text || "";
        el.className = "text-xs mt-2 " + (isError ? "text-red-300" : "text-teal-200");
    };

    const escapeHtml = (value) =>
        String(value == null ? "" : value)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#39;");

    const normalizeNumber = (raw) => {
        let to = String(raw || "").replace(/[\s()\-]/g, "");
        if (to.startsWith("00")) to = "+" + to.slice(2);
        if (to && !to.startsWith("+")) {
            if (/^03\d{9}$/.test(to)) to = "+92" + to.slice(1);
            else if (/^3\d{9}$/.test(to)) to = "+92" + to;
            else if (/^1\d{10}$/.test(to)) to = "+1" + to;
            else to = "+" + to;
        }
        return /^\+[1-9]\d{6,14}$/.test(to) ? to : "";
    };

    // ---- Instant browser playback (real Telnyx hosted audio) ----
    let currentAudio = null;
    let currentUrl = null;
    let activeButton = null;
    let activeLabel = "";
    let playSeq = 0;
    let suppressAutoPlay = false;

    const resetButton = () => {
        if (activeButton) {
            activeButton.disabled = false;
            activeButton.textContent = activeLabel;
        }
        activeButton = null;
        activeLabel = "";
    };

    const stopAudio = () => {
        playSeq++;
        if (currentAudio) {
            try { currentAudio.pause(); } catch (_) {}
            currentAudio = null;
        }
        if (currentUrl) {
            try { URL.revokeObjectURL(currentUrl); } catch (_) {}
            currentUrl = null;
        }
        resetButton();
    };

    const playSample = async (voice, label, btn) => {
        const token = localStorage.getItem("token");
        if (!token) {
            window.location.href = "/login";
            return;
        }
        const seq = ++playSeq;
        if (currentAudio) {
            try { currentAudio.pause(); } catch (_) {}
        }
        if (currentUrl) {
            try { URL.revokeObjectURL(currentUrl); } catch (_) {}
            currentUrl = null;
        }
        resetButton();

        if (btn) {
            activeButton = btn;
            activeLabel = btn.textContent;
            btn.disabled = true;
            btn.textContent = "Loading...";
        }
        setStatus("Loading real Telnyx audio for " + label + "...", false);

        const textInput = document.getElementById("sampleText");
        const text = textInput && textInput.value.trim()
            ? textInput.value.trim()
            : "Hello! This is how your AI voice will sound.";

        try {
            const res = await fetch(
                "/api/telnyx/voice-sample?voice=" + encodeURIComponent(voice || "") +
                "&text=" + encodeURIComponent(text),
                { headers: { Authorization: "Bearer " + token } }
            );
            if (res.status === 401) {
                localStorage.removeItem("token");
                window.location.href = "/login";
                return;
            }
            if (!res.ok) {
                const data = await res.json().catch(() => ({}));
                throw new Error(data.message || "Could not load audio (" + res.status + ")");
            }
            const blob = await res.blob();
            if (seq !== playSeq) return;

            currentUrl = URL.createObjectURL(blob);
            const audio = new Audio(currentUrl);
            currentAudio = audio;
            audio.onended = () => {
                if (seq === playSeq) {
                    setStatus("Finished playing " + label + ".", false);
                    resetButton();
                }
            };
            audio.onerror = () => {
                if (seq === playSeq) {
                    setStatus("Audio could not play in this browser. Try clicking Play again.", true);
                    resetButton();
                }
            };
            if (activeButton) activeButton.textContent = "Playing...";
            setStatus("🔊 Playing " + label + " in your browser (no call, no credits)...", false);
            await audio.play();
        } catch (err) {
            if (seq !== playSeq) return;
            console.error("Voice sample error:", err);
            setStatus(err.message || "Voice preview failed. Please try again.", true);
            resetButton();
        }
    };

    // ---- Optional phone callback preview ----
    const prefillPhone = async () => {
        const input = document.getElementById("previewPhone");
        if (!input) return;
        const token = localStorage.getItem("token");
        if (!token) return;
        try {
            const res = await fetch("/api/profile", {
                headers: { Authorization: "Bearer " + token }
            });
            if (res.status === 401) {
                localStorage.removeItem("token");
                window.location.href = "/login";
                return;
            }
            const data = await res.json().catch(() => ({}));
            if (res.ok && data.success && data.data && data.data.phone && !input.value.trim()) {
                input.value = data.data.phone;
            }
        } catch (_) {}
    };

    const startPhonePreview = async (btn, voice, selectedLabel) => {
        const token = localStorage.getItem("token");
        if (!token) {
            window.location.href = "/login";
            return;
        }
        const input = document.getElementById("previewPhone");
        const raw = input && input.value.trim()
            ? input.value.trim()
            : localStorage.getItem("aicallhub_last_number") || "";
        const to = normalizeNumber(raw);

        if (!to) {
            setStatus("Enter your mobile number to hear the phone preview.", true);
            if (typeof toast === "function") toast("Enter your mobile number to hear the voice preview.", "error");
            if (input) input.focus();
            return;
        }

        btn.disabled = true;
        const original = btn.textContent;
        btn.textContent = "Calling...";
        setStatus("Dialing " + to + " — answer to hear the exact " + selectedLabel + " voice...", false);

        try {
            const res = await fetch("/telnyx/voice-preview", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    Authorization: "Bearer " + token
                },
                body: JSON.stringify({ voice, to })
            });

            if (res.status === 401) {
                localStorage.removeItem("token");
                window.location.href = "/login";
                return;
            }

            const data = await res.json().catch(() => ({}));
            if (res.ok && data.success) {
                if (input) input.value = data.to || to;
                if (window.RecentNumbers) {
                    window.RecentNumbers.remember(data.to || to);
                    window.RecentNumbers.refresh().catch(() => {});
                }
                setStatus("Calling " + (data.to || to) + " with " + selectedLabel +
                    ". The sample plays automatically and the call ends by itself.", false);
                if (typeof toast === "function") toast("Voice preview is calling your phone.", "success");
            } else {
                setStatus(data.message || "Could not start the voice preview.", true);
                if (typeof toast === "function") toast(data.message || "Voice preview failed.", "error");
            }
        } catch (err) {
            console.error("Voice preview error:", err);
            setStatus("Voice preview failed. Please try again.", true);
        } finally {
            btn.disabled = false;
            btn.textContent = original;
        }
    };

    // ---- Live Telnyx voice library ----
    let libraryVoices = [];
    let libraryLoaded = false;

    const renderLibrary = () => {
        const listEl = document.getElementById("voiceLibraryList");
        const countEl = document.getElementById("voiceLibraryCount");
        if (!listEl) return;
        const searchInput = document.getElementById("voiceLibrarySearch");
        const modeSelect = document.getElementById("voiceLibraryLanguage");
        const q = String(searchInput && searchInput.value || "").trim().toLowerCase();
        const mode = modeSelect ? modeSelect.value : "ultra-en";

        const filtered = libraryVoices.filter((v) => {
            if (mode === "ultra-en") {
                if (v.modelId !== "Ultra" || !/^en/i.test(String(v.language || ""))) return false;
            } else if (mode === "ultra") {
                if (v.modelId !== "Ultra") return false;
            } else if (mode === "kokoro") {
                if (v.modelId !== "KokoroTTS") return false;
            }
            if (q) {
                return [v.id, v.name, v.label, v.accent, v.gender, v.language, v.modelId]
                    .some((f) => String(f || "").toLowerCase().includes(q));
            }
            return true;
        });

        if (countEl) countEl.textContent = filtered.length
            ? filtered.length + " hosted voices" + (filtered.length > 120 ? " (showing 120 — refine search)" : "")
            : "No matching voices";

        if (!filtered.length) {
            listEl.innerHTML = '<p class="text-xs text-slate-500">No voices match this filter.</p>';
            return;
        }

        const titleOf = (v) => {
            if (v.modelId === "Ultra" && v.label) {
                return String(v.label).split(/[.!?]/)[0].trim().slice(0, 54);
            }
            return String(v.name || v.id);
        };

        listEl.innerHTML = filtered.slice(0, 120).map((v) => {
            const id = escapeHtml(v.id);
            const title = escapeHtml(titleOf(v));
            const meta = [v.gender, v.accent, v.language, v.modelId].filter(Boolean).map(escapeHtml).join(" · ");
            const desc = escapeHtml(String(v.label || v.id).slice(0, 160));
            return `<div class="flex items-center justify-between gap-2 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2" title="${desc}">
                <div class="min-w-0">
                    <p class="text-xs font-semibold text-white truncate">${title}</p>
                    <p class="text-[10px] text-slate-400 truncate">${meta}</p>
                </div>
                <div class="flex shrink-0 items-center gap-1.5">
                    <button type="button" data-action="library-play-voice" data-voice-id="${id}"
                        class="px-2.5 py-1 rounded-lg bg-teal-500/20 hover:bg-teal-500/30 border border-teal-400/30 text-[11px] font-semibold text-teal-100 transition">▶ Play</button>
                    <button type="button" data-action="library-select-voice" data-voice-id="${id}"
                        class="px-2.5 py-1 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-[11px] font-semibold text-slate-200 transition">Use</button>
                </div>
            </div>`;
        }).join("");
    };

    const loadLibrary = async () => {
        const listEl = document.getElementById("voiceLibraryList");
        const token = localStorage.getItem("token");
        if (!token) {
            window.location.href = "/login";
            return;
        }
        if (listEl) listEl.innerHTML = '<p class="text-xs text-slate-400">Loading voices from Telnyx...</p>';
        try {
            const res = await fetch("/api/telnyx/voices", {
                headers: { Authorization: "Bearer " + token }
            });
            if (res.status === 401) {
                localStorage.removeItem("token");
                window.location.href = "/login";
                return;
            }
            const data = await res.json().catch(() => ({}));
            if (res.ok && data.success && Array.isArray(data.data)) {
                libraryVoices = data.data;
                libraryLoaded = true;
                renderLibrary();
            } else {
                if (listEl) listEl.innerHTML = '<p class="text-xs text-red-300">' + escapeHtml(data.message || "Could not load voices.") + '</p>';
            }
        } catch (err) {
            console.error("Voice library error:", err);
            if (listEl) listEl.innerHTML = '<p class="text-xs text-red-300">Could not load Telnyx voices.</p>';
        }
    };

    document.addEventListener("click", async (event) => {
        const btn = event.target.closest("[data-action]");
        if (!btn) return;
        const action = btn.dataset.action;

        if (action === "play-voice-sample") {
            const select = document.getElementById(btn.dataset.voiceSelect || "voice");
            const voice = select ? select.value : "";
            const label = select && select.selectedIndex >= 0
                ? (select.options[select.selectedIndex].textContent || "").trim()
                : voice;
            await playSample(voice, label, btn);
            return;
        }

        if (action === "preview-voice") {
            const select = document.getElementById(btn.dataset.voiceSelect || "voice");
            const voice = select ? select.value : "";
            const label = select && select.selectedIndex >= 0
                ? (select.options[select.selectedIndex].textContent || "").trim()
                : voice;
            await startPhonePreview(btn, voice, label);
            return;
        }

        if (action === "toggle-voice-library") {
            const panel = document.getElementById("voiceLibrary");
            if (!panel) return;
            const opening = panel.classList.contains("hidden");
            panel.classList.toggle("hidden", !opening);
            btn.textContent = opening
                ? "Hide Telnyx voice library"
                : "Browse live voices on your Telnyx account";
            if (opening && !libraryLoaded) await loadLibrary();
            else if (opening) renderLibrary();
            return;
        }

        if (action === "library-play-voice") {
            const voice = btn.dataset.voiceId || "";
            await playSample(voice, voice, btn);
            return;
        }

        if (action === "library-select-voice") {
            const voice = btn.dataset.voiceId || "";
            const select = document.getElementById("voice");
            if (!select) return;
            let option = Array.from(select.options).find((o) => o.value === voice);
            if (!option) {
                option = document.createElement("option");
                option.value = voice;
                option.textContent = voice;
                const group = select.querySelector("optgroup") || select;
                group.appendChild(option);
            }
            select.value = voice;
            suppressAutoPlay = true;
            select.dispatchEvent(new Event("change", { bubbles: true }));
            suppressAutoPlay = false;
            if (typeof toast === "function") toast("Selected " + voice + ". Playing sample now.", "success");
            await playSample(voice, voice, document.querySelector('[data-action="play-voice-sample"]'));
        }
    });

    const onLibraryFilter = () => {
        if (libraryLoaded) renderLibrary();
    };

    const bind = () => {
        prefillPhone();
        const search = document.getElementById("voiceLibrarySearch");
        const lang = document.getElementById("voiceLibraryLanguage");
        if (search) search.addEventListener("input", onLibraryFilter);
        if (lang) lang.addEventListener("change", onLibraryFilter);
        const select = document.getElementById("voice");
        if (select) {
            select.addEventListener("change", () => {
                if (suppressAutoPlay) return;
                const label = select.selectedIndex >= 0
                    ? (select.options[select.selectedIndex].textContent || "").trim()
                    : select.value;
                playSample(select.value, label, document.querySelector('[data-action="play-voice-sample"]')).catch(() => {});
            });
        }
    };

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", bind);
    } else {
        bind();
    }
})();
