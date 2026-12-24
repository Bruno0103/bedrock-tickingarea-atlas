/**
 * Tier 2 — UI Concurrency, UserBusy Retry, 2.0.0 Modal Slots & Lock Resilience (7 tests — F14, F15, F16)
 */
import test from "node:test";
import assert from "node:assert/strict";

import { FormCancelationReason, EngineError } from "../harness/sim_controller.mjs";
import { bootFreshAddon, addMember, addOperator, readPersistedState } from "../harness/e2e_helpers.mjs";
import {
  openAtlasWithItem,
  waitForForm,
  dismissForm,
  createAreaFlow,
  adminUpdatePolicyFlow,
  submitAction,
} from "../harness/ui_driver.mjs";

test("T2-05-01: FormCancelationReason.UserBusy triggers bounded retry and opens cleanly on 3rd attempt", async () => {
  const sim = await bootFreshAddon();
  try {
    const p = addMember(sim, "m1", "BusyRetry");
    sim.setPlayerBusyOnce(p.id, 2);

    const menu = await openAtlasWithItem(sim, p);
    assert.strictEqual(menu.kind, "action");

    const busyAttempts = sim
      .getFormHistory()
      .filter((h) => h.playerId === p.id && h.response?.cancelationReason === FormCancelationReason.UserBusy);
    assert.strictEqual(busyAttempts.length, 2, "Expected exactly 2 UserBusy retries before succeeding");
    await dismissForm(sim, p);
  } finally {
    sim.shutdown();
  }
});

test("T2-05-02: Persistent UserBusy exhausts bounded retry cap and releases uiLock cleanly", async () => {
  const sim = await bootFreshAddon();
  try {
    const p = addMember(sim, "m1", "AlwaysBusy");
    sim.setPlayerBusy(p.id, true);
    sim.setFormResponder(p.id, () => ({ defer: true }));

    sim.useItem(p, "ta:control_atlas");
    await sim.tick(60);

    const attempts = sim.getFormHistory().filter((h) => h.playerId === p.id).length;
    assert.ok(attempts >= 1 && attempts <= 20, `UserBusy retries must be bounded (got ${attempts})`);

    // Now clear busy flag and confirm player is NOT permanently UI-locked!
    sim.setPlayerBusy(p.id, false);
    const recovered = await openAtlasWithItem(sim, p);
    assert.strictEqual(recovered.kind, "action");
    await dismissForm(sim, p);
  } finally {
    sim.shutdown();
  }
});

test("T2-05-03: FormCancelationReason.UserClosed aborts immediately without retrying and releases uiLock", async () => {
  const sim = await bootFreshAddon();
  try {
    const p = addMember(sim, "m1", "EscCloser");
    const menu = await openAtlasWithItem(sim, p);
    const countAtOpen = sim.getFormHistory().filter((h) => h.playerId === p.id).length;

    await dismissForm(sim, p, FormCancelationReason.UserClosed);
    await sim.tick(20);

    const countAfterClose = sim.getFormHistory().filter((h) => h.playerId === p.id).length;
    assert.strictEqual(countAfterClose, countAtOpen, "UserClosed must NOT trigger retry loop");

    // Reopening immediately succeeds
    const reopened = await openAtlasWithItem(sim, p);
    assert.strictEqual(reopened.kind, "action");
    await dismissForm(sim, p);
  } finally {
    sim.shutdown();
  }
});

test("T2-05-04: ModalFormData 2.0.0 undefined slots for header/label/divider parsed without off-by-one shift", async () => {
  const sim = await bootFreshAddon();
  try {
    const admin = addOperator(sim, "op1", "Modal20Admin", { location: { x: 8, y: 66, z: 8 } });
    // Our mc_server_ui_sim STRICTLY enforces 2.0.0 options-object signatures (throws TypeError on 1.x args)
    // AND emits `undefined` at every header/label/divider slot!
    await createAreaFlow(sim, admin, {
      name: "Modal20Area",
      shape: "rect",
      width: 2,
      depth: 2,
      preset: "redstone",
      preload: true,
      action: "confirm",
    });

    const { areas } = readPersistedState(sim);
    assert.strictEqual(areas.length, 1);
    assert.strictEqual(areas[0].displayName, "Modal20Area");
    assert.strictEqual(areas[0].preset, "redstone");
    assert.strictEqual(sim.getAllTickingAreas()[0].chunkCount, 4);

    // Also verify Admin Policy ModalFormData parses cleanly with decorative slots
    await adminUpdatePolicyFlow(sim, admin, {
      maxGlobalAreas: 7,
      maxGlobalChunks: 36,
    });
    const { policy } = readPersistedState(sim);
    assert.strictEqual(policy.maxGlobalAreas, 7);
    assert.strictEqual(policy.maxGlobalChunks, 36);
  } finally {
    sim.shutdown();
  }
});

test("T2-05-05: ActionFormData button selection indexing ignores decorative header/label/divider elements", async () => {
  const sim = await bootFreshAddon();
  try {
    const p = addMember(sim, "m1", "ActionIdx", { location: { x: 8, y: 66, z: 8 } });
    const menu = await openAtlasWithItem(sim, p);
    // Click 'view_map' using button-only index resolved semantically
    await submitAction(sim, p, menu, "view_map");
    const mapForm = await waitForForm(sim, p, { maxTicks: 60 });
    assert.strictEqual(mapForm.kind, "action");
    await dismissForm(sim, p);
  } finally {
    sim.shutdown();
  }
});

test("T2-05-06: Double-open UI lock blocks rapid same-tick double-tap on ta:control_atlas", async () => {
  const sim = await bootFreshAddon();
  try {
    const p = addMember(sim, "m1", "DoubleTapper");
    sim.setFormResponder(p.id, () => ({ defer: true }));

    // Double tap in same tick
    sim.useItem(p, "ta:control_atlas");
    sim.useItem(p, "ta:control_atlas");
    await sim.tick(6);

    const opens = sim.getFormHistory().filter((h) => h.playerId === p.id);
    assert.strictEqual(opens.length, 1, `Expected UI lock to prevent 2nd concurrent form open, got ${opens.length}`);
    await dismissForm(sim, p);
  } finally {
    sim.shutdown();
  }
});

test("T2-05-07: Unexpected rejection from form.show() still releases uiLock (finally guarantee)", async () => {
  const sim = await bootFreshAddon();
  try {
    const p = addMember(sim, "m1", "ErrorLockRecovery");
    sim.injectFormErrorOnce(p.id, new EngineError("Unexpected form host crash"));
    sim.setFormResponder(p.id, () => ({ defer: true }));

    sim.useItem(p, "ta:control_atlas");
    await sim.tick(8);
    assert.strictEqual(sim.getPendingForm(p.id), null);

    // Subsequent open MUST work cleanly (uiLock was released in finally)
    const menu = await openAtlasWithItem(sim, p);
    assert.strictEqual(menu.kind, "action");
    await dismissForm(sim, p);
  } finally {
    sim.shutdown();
  }
});
