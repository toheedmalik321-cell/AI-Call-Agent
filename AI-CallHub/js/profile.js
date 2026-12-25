const token = localStorage.getItem("token");

fetch("/api/profile", {
    method: "GET",
    headers: {
        Authorization: "Bearer " + token
    }
})
.then(res => res.json())
.then(data => {

    if (!data.success) {
        toast(data.message);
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

})
.catch(err => {
    console.log("ERROR:", err);
});
document.getElementById("saveBtn").addEventListener("click", async () => {

    const name = document.getElementById("name").value;

    const phone = document.getElementById("phone").value;

    const company = document.getElementById("company").value;

    const res = await fetch("/api/profile", {

        method: "PUT",

        headers: {

            "Content-Type": "application/json",

            Authorization: "Bearer " + token

        },

        body: JSON.stringify({

            name,

            phone,

            company

        })

    });

    const data = await res.json();

    document.getElementById("msg").innerText = data.message;

});
document.getElementById("changePasswordBtn").addEventListener("click", async () => {

    const currentPassword = document.getElementById("currentPassword").value;

    const newPassword = document.getElementById("newPassword").value;

    const confirmPassword = document.getElementById("confirmPassword").value;

    if (newPassword !== confirmPassword) {

        document.getElementById("passwordMsg").innerText =
            "Passwords do not match";

        return;

    }

    const res = await fetch("/api/change-password", {

        method: "PUT",

        headers: {

            "Content-Type": "application/json",

            Authorization: "Bearer " + token

        },

        body: JSON.stringify({

            currentPassword,

            newPassword

        })

    });

    const data = await res.json();

    document.getElementById("passwordMsg").innerText = data.message;

    // Changing the password revokes old tokens server-side, so keep the
    // current browser logged in with the fresh token it returned.
    if (data.success && data.token) {
        localStorage.setItem("token", data.token);
    }

});