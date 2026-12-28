// Isolated integration test for spendGuard. Uses test-prefixed keys and a dummy
// user id, then deletes ONLY its own test documents. Never places a real call.
require("dotenv").config();
const assert = require("assert");
const mongoose = require("mongoose");
const SpendGuard = require("../models/spendGuard");
const guard = require("../services/spendGuard");

const TEST_UID = "000000000000000000000001";
const prefix = "test:";

const cleanup = async () => {
    await SpendGuard.deleteMany({ $or: [{ key: /^test:/ }, { userId: TEST_UID }] });
};

(async () => {
    await mongoose.connect(process.env.MONGO_URI, { serverSelectionTimeoutMS: 10000 });
    await cleanup();

    process.env.SPEND_CAP_GLOBAL_DAILY_USD = "0.50";
    process.env.SPEND_CAP_GLOBAL_MONTHLY_USD = "2";
    process.env.SPEND_CAP_USER_DAILY_USD = "0.50";
    process.env.SPEND_CAP_USER_MONTHLY_USD = "2";
    process.env.SPEND_MAX_CALL_SECONDS = "300";
    process.env.TELNYX_OUTBOUND_ENABLED = "true";

    // 1. Rate is conservative for Pakistan
    const cfg = guard.config();
    assert.strictEqual(guard.rateForDestination("+923001234567", cfg), 0.059);

    // 2. First call reserves 5 min * 0.059 = $0.295
    const a = await guard.authorizeCall({ userId: TEST_UID, to: "+923001234567", keyPrefix: prefix });
    assert.strictEqual(a.allowed, true);
    assert.strictEqual(a.estimateUsd, 0.295);
    const c1 = await SpendGuard.findOne({ key: a.keys[0] });
    assert.strictEqual(c1.reservedUsd, 0.295);
    console.log("PASS: authorize + reserve $0.295 for +92 call");

    // 3. Settle at 100 seconds -> actual $0.098333, refund ~$0.196667
    await guard.attachCallControl(a.token, "test-cc-1");
    await guard.settleByCallControl("test-cc-1", 100);
    const c2 = await SpendGuard.findOne({ key: a.keys[0] });
    assert.ok(Math.abs(c2.spentUsd - 0.098333) < 1e-5, "spentUsd=" + c2.spentUsd);
    assert.ok(Math.abs(c2.reservedUsd - 0.098333) < 1e-5, "reservedUsd=" + c2.reservedUsd);
    console.log("PASS: settle 100s -> actual $0.098333, unused reserve refunded");

    // 4. Each settled 100s call adds ~$0.098333 spent. Keep dialing until the
    //    $0.50 daily cap denies the next worst-case $0.295 reservation.
    let denied = null;
    for (let i = 2; i <= 6 && !denied; i++) {
        const next = await guard.authorizeCall({ userId: TEST_UID, to: "+923001234567", keyPrefix: prefix });
        if (!next.allowed) { denied = next; break; }
        await guard.attachCallControl(next.token, "test-cc-" + i);
        await guard.settleByCallControl("test-cc-" + i, 100);
    }
    assert.ok(denied, "expected cap to deny within 6 calls");
    assert.strictEqual(denied.code, "SPEND_CAP_REACHED");
    // Denied call must not leave any reserved balance behind
    const c3 = await SpendGuard.findOne({ key: a.keys[0] });
    assert.ok(Math.abs(c3.reservedUsd - c3.spentUsd) < 1e-5, "leaked reserve: " + c3.reservedUsd);
    assert.ok(c3.spentUsd <= 0.50, "spend exceeded cap: " + c3.spentUsd);
    console.log("PASS: daily cap blocks further dials and rolls back reservation (spent $" + c3.spentUsd + ")");

    // 5. Kill switch
    process.env.TELNYX_OUTBOUND_ENABLED = "false";
    const off = await guard.authorizeCall({ userId: TEST_UID, to: "+923001234567", keyPrefix: prefix });
    assert.strictEqual(off.allowed, false);
    assert.strictEqual(off.code, "OUTBOUND_DISABLED");
    console.log("PASS: kill switch blocks outbound immediately");

    // 6. releaseByToken (failed dial) refunds full estimate
    process.env.TELNYX_OUTBOUND_ENABLED = "true";
    process.env.SPEND_CAP_GLOBAL_DAILY_USD = "2";
    process.env.SPEND_CAP_USER_DAILY_USD = "2";
    const d = await guard.authorizeCall({ userId: TEST_UID, to: "+923001234567", keyPrefix: prefix });
    assert.strictEqual(d.allowed, true);
    const before = (await SpendGuard.findOne({ key: d.keys[0] })).reservedUsd;
    await guard.releaseByToken(d.token);
    const after = (await SpendGuard.findOne({ key: d.keys[0] })).reservedUsd;
    assert.ok(Math.abs(after - (before - d.estimateUsd)) < 1e-5);
    console.log("PASS: failed dial releases full reserve");

    await cleanup();
    console.log("ALL SPEND GUARD TESTS PASSED (test docs cleaned up)");
    await mongoose.disconnect();
})().catch(async (e) => {
    console.error("TEST FAILED:", e.message);
    try { await cleanup(); } catch {}
    process.exit(1);
});

