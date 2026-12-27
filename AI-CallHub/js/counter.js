// =======================
// Counter Animation
// =======================

document.addEventListener("DOMContentLoaded", () => {

    const animateCount = (el) => {
        const target = Number(el.getAttribute("data-count"));
        if (!Number.isFinite(target)) return;

        const prefix = el.getAttribute("data-prefix") || "";
        const suffix = el.getAttribute("data-suffix") || "";
        const duration = 1100;
        const startedAt = performance.now();

        const step = (now) => {
            const progress = Math.min(1, (now - startedAt) / duration);
            const eased = 1 - Math.pow(1 - progress, 3);
            const value = Math.round(target * eased);
            el.textContent = prefix + value.toLocaleString("en-US") + suffix;
            if (progress < 1) requestAnimationFrame(step);
        };

        requestAnimationFrame(step);
    };

    const statObserver = new IntersectionObserver((entries) => {

        entries.forEach(entry => {

            if (entry.isIntersecting) {

                const el = entry.target;

                // Pop Animation
                el.style.opacity = "0";
                el.style.transform = "translateY(8px)";
                el.style.transition = "all .6s ease";

                requestAnimationFrame(() => {
                    el.style.opacity = "1";
                    el.style.transform = "translateY(0)";
                });

                animateCount(el);
                statObserver.unobserve(el);

            }

        });

    }, {
        threshold: 0.2
    });

    document.querySelectorAll("[data-count]").forEach(el => {
        statObserver.observe(el);
    });

});
