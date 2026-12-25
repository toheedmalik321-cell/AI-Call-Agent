// ==============================
// Check Login
// ==============================

const token = localStorage.getItem("token");

if (!token) {
    toast("Please login first", "warning");
    window.location.href = "/login";
}

const form = document.getElementById("callForm");
const agentSelect = document.getElementById("agentId");
const agentHint = document.getElementById("agentHint");
const submitBtn = document.getElementById("submitBtn");

function setAgentHint() {
    if (!agentSelect || !agentHint) return;
    const opt = agentSelect.options[agentSelect.selectedIndex];
    if (!opt || !opt.value) {
        agentHint.textContent = "No agent selected yet. The active agent will be used.";
        return;
    }
    const role = opt.dataset.role || "agent";
    const voice = opt.dataset.voice || "default";
    agentHint.textContent = `Selected: ${opt.textContent}. AI will use this agent's ${role} role and its knowledge base.`;
}

async function loadAgents() {
    if (!agentSelect) return;
    try {
        const res = await fetch("/agent", {
            headers: { Authorization: "Bearer " + token }
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.success || !Array.isArray(data.data)) return;

        const agents = data.data;
        agentSelect.innerHTML = '<option value="">Use active agent (recommended)</option>';
        agents.forEach(agent => {
            const opt = document.createElement("option");
            opt.value = agent._id;
            opt.dataset.role = agent.role || "receptionist";
            opt.dataset.voice = agent.voice || "alice";
            const role = (agent.role || "receptionist");
            const active = agent.isActive ? " • active" : "";
            opt.textContent = `${agent.companyName || "AI Agent"} (${role}${active})`;
            if (agent.isActive) opt.selected = true;
            agentSelect.appendChild(opt);
        });
        setAgentHint();
    } catch (err) {
        console.error("Failed to load agents:", err);
    }
}

if (agentSelect) agentSelect.addEventListener("change", setAgentHint);
loadAgents();

if (form) {
    form.addEventListener("submit", async function (e) {
        e.preventDefault();

        const customerName = document.getElementById("customerName").value.trim();
        const phoneNumber = document.getElementById("phoneNumber").value.trim();
        const customerMessage = document.getElementById("customerMessage").value.trim();
        const agentId = agentSelect ? agentSelect.value : "";
        const outcome = (document.getElementById("outcome") || {}).value?.trim() || "";
        const status = (document.getElementById("status") || {}).value || "completed";

        if (!phoneNumber) {
            toast("Phone number is required.", "error");
            return;
        }
        if (!customerMessage) {
            toast("Please write what the customer asked / call scenario.", "error");
            return;
        }

        if (submitBtn) {
            submitBtn.disabled = true;
            submitBtn.textContent = "Saving...";
        }

        try {
            const response = await fetch("/api/calls", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "Authorization": "Bearer " + token
                },
                body: JSON.stringify({
                    customerName,
                    phoneNumber,
                    customerMessage,
                    agentId,
                    outcome,
                    status
                })
            });

            const data = await response.json().catch(() => ({}));

            if (response.status === 401) {
                localStorage.removeItem("token");
                window.location.href = "/login";
                return;
            }

            if (response.ok && data.success) {
                if (window.RecentNumbers) window.RecentNumbers.remember(phoneNumber);
                toast(data.message || "Call record saved", "success");
                window.location.href = "/calls";
            } else {
                toast(data.message || "Failed to save call record", "error");
            }
        } catch (err) {
            console.error("Add call error:", err);
            toast("Server error. Please try again.", "error");
        } finally {
            if (submitBtn) {
                submitBtn.disabled = false;
                submitBtn.textContent = "Generate AI Reply & Save Record";
            }
        }
    });
}