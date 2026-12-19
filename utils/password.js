// =============================================================================
// password.js - Single source of truth for password rules
//
// Used by registration, reset-password and change-password so every entry
// point enforces exactly the same strength policy.
// =============================================================================

const PASSWORD_MIN = 8;
const PASSWORD_MAX = 128;

/**
 * Returns a human readable error string, or null when the password is valid.
 */
function getPasswordError(password) {
    if (typeof password !== "string" || password.length === 0) {
        return "Password is required";
    }

    if (password.length < PASSWORD_MIN) {
        return `Password must be at least ${PASSWORD_MIN} characters`;
    }

    if (password.length > PASSWORD_MAX) {
        return `Password must be at most ${PASSWORD_MAX} characters`;
    }

    if (!/[a-zA-Z]/.test(password) || !/[0-9]/.test(password)) {
        return "Password must contain at least one letter and one number";
    }

    return null;
}

module.exports = {
    PASSWORD_MIN,
    PASSWORD_MAX,
    getPasswordError,
};
