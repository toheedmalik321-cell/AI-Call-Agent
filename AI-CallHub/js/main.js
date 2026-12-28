document.addEventListener("DOMContentLoaded", () => {

    // ===============================
    // AOS Animation
    // ===============================
    if (window.AOS) {
        AOS.init({
            duration: 700,
            once: true,
            offset: 60,
            easing: "ease-out-cubic"
        });
    } else {
        // Never leave [data-aos] elements hidden if AOS failed to load.
        document.querySelectorAll("[data-aos]").forEach((el) => el.removeAttribute("data-aos"));
    }

});