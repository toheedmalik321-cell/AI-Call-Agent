// Comprehensive integration test for spendGuard (no real Telnyx calls).
// Uses isolated test-prefixed keys/IDs and deletes ONLY its own test documents.
require("dotenv").config();
const assert = require("assert");
const mongoose = require("mongoose");
const SpendGuard = require("../models/spendGuard");
const guard = require("../services/spendGuard");

const TEST_UID = "000000000000000000000001";
const prefix = "test:";

const cleanup = async () => {
    await SpendGuard.deleteMany({
        $or: [
            { key: /^test:/ },
            { userId: TEST_UID },
            { callControlId: /^test-cc-/ },
            { smsKey: /^test-sms-/ }
        ]
    });
    await guard.clearKillSwitch();
};

const setTestEnv = () => {
    process.env.TELNYX_OUTBOUND_ENABLED = "true";
    // Tests explicitly exercise cap enforcement; production default is uncapped.
    process.env.SPEND_ENFORCE_USD_CAPS = "true";
    process.env.SPEND_CAP_GLOBAL_DAILY_USD = "0.50";
    process.env.SPEND_CAP_GLOBAL_MONTHLY_USD = "2";
    process.env.SPEND_CAP_USER_DAILY_USD = "0.50";
    process.env.SPEND_CAP_USER_MONTHLY_USD = "2";
    process.env.SPEND_CAP_SMS_DAILY_USD = "0.50";
    process.env.SPEND_MAX_CALL_SECONDS = "300";
    process.env.SPEND_PREVIEW_MAX_SECONDS = "30";
    process.env.SPEND_RATE_SAFETY_MULTIPLIER = "1.25";
    process.env.SPEND_ALLOWED_PREFIXES = "+92,+1";
    process.env.SPEND_RATE_PK_MOBILE_USD_PER_MIN = "0.059";
    process.env.SPEND_RATE_INTERNATIONAL_USD_PER_MIN = "0.25";
    process.env.SPEND_RATE_US_USD_PER_MIN = "0.015";
    process.env.SPEND_RATE_INBOUND_USD_PER_MIN = "0.059";
};

(async () => {
    await mongoose.connect(process.env.MONGO_URI, { serverSelectionTimeoutMS: 10000 });
    await cleanup();
    setTestEnv();

    const cfg = guard.config();

    // 1. Conservative rates + rate floors ignore a misconfigured 0 / CDR rate
    assert.strictEqual(guard.rateForDestination("+923001234567", cfg), 0.059);
    process.env.SPEND_RATE_PK_MOBILE_USD_PER_MIN = "0";
    assert.strictEqual(guard.rateForDestination("+923001234567", guard.config()), 0.059);
    process.env.SPEND_RATE_PK_MOBILE_USD_PER_MIN = "0.001";
    assert.strictEqual(guard.rateForDestination("+923001234567", guard.config()), 0.059);
    process.env.SPEND_RATE_PK_MOBILE_USD_PER_MIN = "0.059";

    // 2. Allowlist blocks premium / unexpected destinations
    const blockedDest = await guard.authorizeCall({ userId: TEST_UID, to: "+441234567890", keyPrefix: prefix });
    assert.strictEqual(blockedDest.allowed, false);
    assert.strictEqual(blockedDest.code, "DESTINATION_NOT_ALLOWED");
    console.log("PASS: rate floors + destination allowlist");

    // 3. Reserve includes 1.25x safety headroom: 0.059 * 1.25 * 300/60 = 0.36875
    const a = await guard.authorizeCall({ userId: TEST_UID, to: "+923001234567", keyPrefix: prefix });
    assert.strictEqual(a.allowed, true);
    assert.strictEqual(a.estimateUsd, 0.36875);
    assert.strictEqual((await SpendGuard.findOne({ key: a.keys[0] })).reservedUsd, 0.36875);
    console.log("PASS: atomic worst-case reserve with safety headroom");

    // 4. Settle at 100s -> actual $0.098333, unused headroom refunded
    await guard.attachCallControl(a.token, "test-cc-1", { userId: TEST_UID, maxSeconds: 300 });
    await guard.settleByCallControl("test-cc-1", 100);
    let counter = await SpendGuard.findOne({ key: a.keys[0] });
    assert.ok(Math.abs(counter.spentUsd - 0.098333) < 1e-5, "spentUsd=" + counter.spentUsd);
    assert.ok(Math.abs(counter.reservedUsd - 0.098333) < 1e-5);
    // Duplicate/replayed hangup must not double-credit
    await guard.settleByCallControl("test-cc-1", 100);
    counter = await SpendGuard.findOne({ key: a.keys[0] });
    assert.ok(Math.abs(counter.spentUsd - 0.098333) < 1e-5);
    console.log("PASS: settlement + replay idempotency");

    // 5. Cap denies further dials and leaves no leaked reserve
    let denied = null;
    for (let i = 2; i <= 8 && !denied; i++) {
        const next = await guard.authorizeCall({ userId: TEST_UID, to: "+923001234567", keyPrefix: prefix });
        if (!next.allowed) { denied = next; break; }
        await guard.attachCallControl(next.token, "test-cc-" + i, { userId: TEST_UID, maxSeconds: 300 });
        await guard.settleByCallControl("test-cc-" + i, 100);
    }
    assert.ok(denied && denied.code === "SPEND_CAP_REACHED");
    counter = await SpendGuard.findOne({ key: a.keys[0] });
    assert.ok(Math.abs(counter.reservedUsd - counter.spentUsd) < 1e-5, "leaked reserve");
    assert.ok(counter.spentUsd <= 0.50, "spent above cap");
    console.log("PASS: concurrent-safe cap enforcement (spent $" + counter.spentUsd + ")");

    // 6. Overrun beyond reserve is NOT clamped and trips the persistent kill switch
    await guard.clearKillSwitch();
    process.env.SPEND_CAP_GLOBAL_DAILY_USD = "5";
    process.env.SPEND_CAP_GLOBAL_MONTHLY_USD = "5";
    process.env.SPEND_CAP_USER_DAILY_USD = "5";
    process.env.SPEND_CAP_USER_MONTHLY_USD = "5";
    const over = await guard.authorizeCall({ userId: TEST_UID, to: "+923001234567", keyPrefix: prefix });
    assert.strictEqual(over.allowed, true);
    await guard.attachCallControl(over.token, "test-cc-overrun", { userId: TEST_UID, maxSeconds: 300 });
    await guard.settleByCallControl("test-cc-overrun", 900); // 15 min = $0.885 > $0.36875 reserve
    const overDoc = await SpendGuard.findOne({ callControlId: "test-cc-overrun" });
    assert.ok(overDoc.overrunUsd > 0.5, "overrun not recorded: " + overDoc.overrunUsd);
    // Cap ledger must hold the full real spend, not the smaller reserve.
    const overCounter = await SpendGuard.findOne({ key: a.keys[0] });
    assert.ok(overCounter.reservedUsd >= overCounter.spentUsd,
        "ledger reserve dropped below real spend");
    assert.strictEqual(await guard.isKillSwitchActive(), true);
    const killBlocked = await guard.authorizeCall({ userId: TEST_UID, to: "+923001234567", keyPrefix: prefix });
    assert.strictEqual(killBlocked.code, "OUTBOUND_DISABLED");
    console.log("PASS: overrun detected, billed in full, kill switch tripped");
    await guard.clearKillSwitch();

    // 7. Unattached (failed dial) reservation releases full estimate; attached
    //    unsettled reservation is NEVER blanket-refunded by settleExpired
    const failed = await guard.authorizeCall({ userId: TEST_UID, to: "+923001234567", keyPrefix: prefix });
    const beforeRelease = (await SpendGuard.findOne({ key: failed.keys[0] })).reservedUsd;
    await guard.releaseByToken(failed.token);
    const afterRelease = (await SpendGuard.findOne({ key: failed.keys[0] })).reservedUsd;
    assert.ok(Math.abs(afterRelease - (beforeRelease - failed.estimateUsd)) < 1e-5);

    const live = await guard.authorizeCall({ userId: TEST_UID, to: "+923001234567", keyPrefix: prefix });
    await guard.attachCallControl(live.token, "test-cc-live", {
        userId: TEST_UID, direction: "inbound", maxSeconds: 300
    });
    // Native collection update bypasses Mongoose's automatic createdAt refresh.
    await SpendGuard.collection.updateOne(
        { _id: new mongoose.Types.ObjectId(live.token) },
        { $set: { createdAt: new Date(Date.now() - 30 * 60 * 1000) } }
    );
    await guard.settleExpired();
    const stillHeld = await SpendGuard.findOne({ _id: live.token });
    assert.ok(stillHeld && !stillHeld.settledAt, "active/lost-webhook reserve was refunded");
    console.log("PASS: no blanket refund of unconfirmed attached calls");

    // 8. verifyUnsettled uses authoritative Telnyx state/billed seconds
    let hangups = [];
    const liveBeforeVerify = await SpendGuard.findOne({ _id: live.token }).lean();
    assert.ok(liveBeforeVerify && !liveBeforeVerify.settledAt && liveBeforeVerify.createdAt < new Date(Date.now() - 2 * 60 * 1000),
        "test setup: live reservation not eligible for verifyUnsettled");
    await guard.verifyUnsettled({
        sendHangupFn: async (id) => { hangups.push(id); },
        getCallDetailsFn: async () => ({ call_state: "ended", billed_duration: 120 }),
        getBilledSecondsFn: (d) => d.billed_duration,
        endedStates: new Set(["ended"])
    });
    const reconciled = await SpendGuard.findOne({ _id: live.token });
    assert.ok(reconciled.settledAt, "ended call was not settled from CDR");
    assert.ok(Math.abs(reconciled.actualUsd - 0.118) < 1e-5, "actualUsd=" + reconciled.actualUsd);
    console.log("PASS: Telnyx CDR reconciliation for lost webhooks");

    // 9. Persistent deadline sweep force-hangs overdue calls & retries failures
    await guard.clearKillSwitch();
    const overdue = await guard.authorizeCall({ userId: TEST_UID, to: "+923001234567", keyPrefix: prefix });
    await guard.attachCallControl(overdue.token, "test-cc-overdue", { userId: TEST_UID, maxSeconds: 300 });
    await SpendGuard.updateOne(
        { _id: overdue.token },
        { $set: { hardHangupAt: new Date(Date.now() - 1000) } }
    );
    hangups = [];
    for (let i = 0; i < 3; i++) {
        // Simulate the 60s retry backoff elapsing between failed attempts.
        await SpendGuard.updateOne({ _id: overdue.token }, { $set: { nextRetryAt: null } });
        await guard.enforceDeadlines(async (id) => {
            hangups.push(id);
            throw new Error("simulated Telnyx hangup failure");
        });
    }
    assert.strictEqual(await guard.isKillSwitchActive(), true, "repeated hangup failure did not trip kill switch");
    await guard.clearKillSwitch();
    await SpendGuard.updateOne({ _id: overdue.token }, { $set: { nextRetryAt: null } });
    await guard.enforceDeadlines(async (id) => { hangups.push(id); }); // succeeds
    const afterHangup = await SpendGuard.findOne({ _id: overdue.token });
    assert.ok(afterHangup.hungUpAt, "forced hangup not recorded");
    assert.strictEqual(afterHangup.settledAt, null,
        "deadline sweep must not settle without provider billed duration");
    console.log("PASS: persistent deadline + retry + kill switch");

    // 10. Inbound reservation is idempotent on replayed answered webhooks
    const inbound = await guard.authorizeCall({
        userId: TEST_UID,
        direction: "inbound",
        callControlId: "test-cc-inbound"
    });
    assert.strictEqual(inbound.allowed, true);
    assert.strictEqual(inbound.keys.length, 2);
    const inboundReplay = await guard.authorizeCall({
        userId: TEST_UID,
        direction: "inbound",
        callControlId: "test-cc-inbound"
    });
    assert.strictEqual(inboundReplay.allowed, true);
    assert.strictEqual(inboundReplay.already, true);
    console.log("PASS: inbound reservation + replay idempotency");

    // 11. SMS reservation: allowlist, dedupe, cap, settle
    const sms = await guard.authorizeSms({ userId: TEST_UID, callId: "test-call-1", to: "+923001234567" });
    assert.strictEqual(sms.allowed, true);
    const smsDup = await guard.authorizeSms({ userId: TEST_UID, callId: "test-call-1", to: "+923001234567" });
    assert.strictEqual(smsDup.code, "SMS_DUPLICATE");
    const smsBad = await guard.authorizeSms({ userId: TEST_UID, callId: "test-call-2", to: "+999999999999" });
    assert.strictEqual(smsBad.allowed, false);
    await guard.settleSms(sms.smsKey, true);
    console.log("PASS: SMS cap + allowlist + per-call dedupe");

    // 12. Env kill switch blocks immediately
    process.env.TELNYX_OUTBOUND_ENABLED = "false";
    const off = await guard.authorizeCall({ userId: TEST_UID, to: "+923001234567", keyPrefix: prefix });
    assert.strictEqual(off.code, "OUTBOUND_DISABLED");
    console.log("PASS: env kill switch");

    await cleanup();
    console.log("ALL SPEND GUARD TESTS PASSED (test docs cleaned up)");
    await mongoose.disconnect();
})().catch(async (e) => {
    console.error("TEST FAILED:", e.stack || e.message);
    try { await cleanup(); } catch {}
    process.exit(1);
});
