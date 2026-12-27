const token = localStorage.getItem("token");

if (!token) {
    window.location = "/login";
}

const handleAuth = (res) => {
    if (res.status === 401) {
        localStorage.removeItem("token");
        localStorage.removeItem("user");
        toast("Session expired. Please log in again.", "error");
        setTimeout(() => { window.location = "/login"; }, 900);
        return true;
    }
    return false;
};

const parseResponse = async (res) => {
    const data = await res.json().catch(() => ({}));
    if (handleAuth(res)) return null;
    return { ok: res.ok, data };
};

(async () => {
    try {
        const res = await fetch("/api/profile", {
            method: "GET",
            headers: { Authorization: "Bearer " + token }
        });
        const result = await parseResponse(res);
        if (!result) return;
        const data = result.data;

        if (!data.success) {
            toast(data.message || "Unable to load profile", "error");
            return;
        }

        document.getElementById("name").value = data.data.name;
        document.getElementById("email").value = data.data.email;
        document.getElementById("phone").value = data.data.phone || "";
        document.getElementById("company").value = data.data.company || "";

        // Account summary strip
        const planEl = document.getElementById("planValue");
        if (planEl && data.data.plan) planEl.innerText = data.data.plan;
        const statusEl = document.getElementById("statusValue");
        if (statusEl && data.data.subscriptionStatus) statusEl.innerText = data.data.subscriptionStatus;
        const sinceEl = document.getElementById("memberSinceValue");
        if (sinceEl && data.data.createdAt) {
            const d = new Date(data.data.createdAt);
            if (!isNaN(d.getTime())) sinceEl.innerText = d.toLocaleDateString();
        }

        // Avatar: show profile image if set, else the first letter of the name.
        const avatar = document.getElementById("profileAvatar");
        if (avatar) {
            if (data.data.profileImage) {
                const img = document.createElement("img");
                img.src = data.data.profileImage;
                img.alt = "Profile";
                img.className = "w-full h-full object-cover";
                avatar.innerHTML = "";
                avatar.appendChild(img);
            } else {
                const initials = String(data.data.name || "?").trim().charAt(0).toUpperCase();
                const initialsEl = document.getElementById("profileAvatarInitials");
                if (initialsEl) initialsEl.textContent = initials;
            }
        }
    } catch (err) {
        console.log("ERROR:", err);
        toast("Unable to load profile. Please try again.", "error");
    }
})();

document.getElementById("saveBtn").addEventListener("click", async () => {
    try {
        const res = await fetch("/api/profile", {
            method: "PUT",
            headers: {
                "Content-Type": "application/json",
                Authorization: "Bearer " + token
            },
            body: JSON.stringify({
                name: document.getElementById("name").value,
                phone: document.getElementById("phone").value,
                company: document.getElementById("company").value
            })
        });
        const result = await parseResponse(res);
        if (!result) return;
        document.getElementById("msg").innerText =
            result.data.message || (result.ok ? "Profile saved" : "Could not save profile");
    } catch (err) {
        console.log("ERROR:", err);
        document.getElementById("msg").innerText = "Unable to connect to server";
    }
});

document.getElementById("changePasswordBtn").addEventListener("click", async () => {
    const currentPassword = document.getElementById("currentPassword").value;
    const newPassword = document.getElementById("newPassword").value;
    const confirmPassword = document.getElementById("confirmPassword").value;

    if (newPassword !== confirmPassword) {
        document.getElementById("passwordMsg").innerText = "Passwords do not match";
        return;
    }

    try {
        const res = await fetch("/api/change-password", {
            method: "PUT",
            headers: {
                "Content-Type": "application/json",
                Authorization: "Bearer " + token
            },
            body: JSON.stringify({ currentPassword, newPassword })
        });
        const result = await parseResponse(res);
        if (!result) return;
        document.getElementById("passwordMsg").innerText =
            result.data.message || (result.ok ? "Password updated" : "Could not update password");

        // Changing the password revokes old tokens server-side, so keep the
        // current browser logged in with the fresh token it returned.
        if (result.data.success && result.data.token) {
            localStorage.setItem("token", result.data.token);
        }
    } catch (err) {
        console.log("ERROR:", err);
        document.getElementById("passwordMsg").innerText = "Unable to connect to server";
    }
});
