// ===============================
// Landing "Schedule Demo" form -> /api/landing-chat
// External (non-inline) script so the strict CSP nonce policy allows it.
// ===============================

document.addEventListener("DOMContentLoaded", () => {
    const form = document.getElementById("demoRequestForm");
    const feedback = document.getElementById("demoRequestFeedback");
    if (!form) return;

    const submitBtn = form.querySelector('button[type="submit"]');
    const originalLabel = submitBtn ? submitBtn.textContent : "";

    form.addEventListener("submit", async (event) => {
        event.preventDefault();

        const data = new FormData(form);
        const name = String(data.get("name") || "").trim();
        const email = String(data.get("email") || "").trim();
        const company = String(data.get("company") || "").trim();
        const phone = String(data.get("phone") || "").trim();
        const message = String(data.get("message") || "").trim();

        if (!name || !email || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
            if (feedback) feedback.textContent = "Please enter your name and a valid work email.";
            return;
        }

        const details = [
            message || "I would like to schedule a live demo of AI CallHub.",
            company ? "Company: " + company : "",
            phone ? "Phone: " + phone : ""
        ].filter(Boolean).join("\n");

        if (submitBtn) {
            submitBtn.disabled = true;
            submitBtn.textContent = "Sending...";
        }
        if (feedback) feedback.textContent = "Sending your request...";

        try {
            const res = await fetch("/api/landing-chat", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ name, email, message: details })
            });
            const body = await res.json().catch(() => ({}));

            if (!res.ok || !body.success) {
                throw new Error(body.message || "Could not send your request.");
            }

            if (feedback) feedback.textContent = "✓ Message sent — we'll be in touch";
            if (submitBtn) submitBtn.textContent = "✓ Message sent";
            form.reset();
        } catch (err) {
            if (feedback) {
                feedback.textContent = (err && err.message) || "Could not send your message. Please try again.";
            }
            if (submitBtn) {
                submitBtn.disabled = false;
                submitBtn.textContent = originalLabel;
            }
        }
    });
});
