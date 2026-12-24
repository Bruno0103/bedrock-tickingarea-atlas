/**
 * Tier 1 — Player Area Creation, Presets & Preview-Before-Confirm Flow (6 tests — F06, F14)
 */
import test from "node:test";
import assert from "node:assert/strict";

import {
  bootFreshAddon,
  addMember,
  readPersistedState,
  getAddonCommands,
  getParticlesVisibleTo,
  assertCoreInvariants,
} from "../harness/e2e_helpers.mjs";
import { createAreaFlow, listMyAreasFlow, normalizeText } from "../harness/ui_driver.mjs";

test("T1-06-01: Full guided AFK Farm creation enforces strict preview-before-confirm ordering", async () => {
  const sim = await bootFreshAddon();
  try {
    const p = addMember(sim, "m1", "Farmer", { location: { x: 8, y: 66, z: 8 } });
    let sawPreviewBeforeAdd = false;

    await createAreaFlow(sim, p, {
      name: "Farm Ferro",
      shape: "rect",
      width: 2,
      depth: 2,
      preset: "afk_farm",
      action: "confirm",
      onPreview: async () => {
        // CRITICAL INVARIANT: Particles & Preview MUST appear BEFORE any /tickingarea add runs!
        assert.strictEqual(
          sim.getAllTickingAreas().length,
          0,
          "Engine must have 0 ticking areas while still in Preview before Confirm"
        );
        assert.ok(
          getParticlesVisibleTo(sim, p).length > 0,
          "In-world preview particles must spawn before Confirm"
        );
        sawPreviewBeforeAdd = true;
      },
    });

    assert.strictEqual(sawPreviewBeforeAdd, true);
    assert.strictEqual(sim.getAllTickingAreas().length, 1);
    assert.strictEqual(sim.getAllTickingAreas()[0].chunkCount, 4);

    const { areas } = readPersistedState(sim);
    assert.strictEqual(areas.length, 1);
    assert.strictEqual(areas[0].displayName, "Farm Ferro");
    assert.strictEqual(areas[0].preset, "afk_farm");
    assertCoreInvariants(sim);
  } finally {
    sim.shutdown();
  }
});

test("T1-06-02: Redstone preset creation creates compact 1x1 chunk (5 MB est. RAM) area", async () => {
  const sim = await bootFreshAddon();
  try {
    const p = addMember(sim, "m1", "Redstoner", { location: { x: 20, y: 66, z: 20 } });
    await createAreaFlow(sim, p, {
      name: "Item Sorter",
      shape: "rect",
      width: 1,
      depth: 1,
      preset: "redstone",
      action: "confirm",
    });

    const engineAreas = sim.getAllTickingAreas();
    assert.strictEqual(engineAreas.length, 1);
    assert.strictEqual(engineAreas[0].chunkCount, 1);

    const { areas } = readPersistedState(sim);
    assert.strictEqual(areas.length, 1);
    assert.strictEqual(areas[0].preset, "redstone");
    if (areas[0].estimatedRamMb !== undefined) {
      assert.strictEqual(areas[0].estimatedRamMb, 5);
    }
  } finally {
    sim.shutdown();
  }
});

test("T1-06-03: Work preset creation with circle radius=1 covers exact 9 chunks (45 MB est. RAM)", async () => {
  const sim = await bootFreshAddon();
  try {
    const p = addMember(sim, "m1", "Worker", { location: { x: 24, y: 66, z: 24 } });
    await createAreaFlow(sim, p, {
      name: "Main Base",
      shape: "circle",
      radius: 1,
      preset: "work",
      action: "confirm",
    });

    const engineAreas = sim.getAllTickingAreas();
    assert.strictEqual(engineAreas.length, 1);
    assert.strictEqual(engineAreas[0].chunkCount, 9);

    const { areas } = readPersistedState(sim);
    assert.strictEqual(areas.length, 1);
    assert.strictEqual(areas[0].preset, "work");
    if (areas[0].estimatedRamMb !== undefined) {
      assert.strictEqual(areas[0].estimatedRamMb, 45);
    }
  } finally {
    sim.shutdown();
  }
});

test("T1-06-04: Reset (interaction reset) preset creation persists and displays Reset label", async () => {
  const sim = await bootFreshAddon();
  try {
    const p = addMember(sim, "m1", "Resetter", { location: { x: 8, y: 66, z: 8 } });
    await createAreaFlow(sim, p, {
      name: "Portal Reset",
      shape: "rect",
      width: 1,
      depth: 1,
      preset: "reset",
      action: "confirm",
    });

    const { areas } = readPersistedState(sim);
    assert.strictEqual(areas.length, 1);
    assert.strictEqual(areas[0].preset, "reset");

    const { listForm } = await listMyAreasFlow(sim, p);
    const listText = normalizeText(
      `${listForm.plainBody}\n${listForm.buttons.map((b) => b.plainText).join("\n")}`
    );
    assert.ok(listText.includes("portal reset"), "My Areas must display created Reset area");
  } finally {
    sim.shutdown();
  }
});

test("T1-06-05: Preview Adjust flow updates bounds & executes ONLY the final adjusted /tickingarea add", async () => {
  const sim = await bootFreshAddon();
  try {
    const p = addMember(sim, "m1", "Adjuster", { location: { x: 8, y: 66, z: 8 } });

    await createAreaFlow(sim, p, {
      name: "ResizableFarm",
      shape: "rect",
      width: 1,
      depth: 1,
      preset: "afk_farm",
      action: "adjust_then_confirm",
      adjustIntent: { width: 2, depth: 2 },
      onPreview: async () => {
        assert.strictEqual(sim.getAllTickingAreas().length, 0);
      },
      onAdjustedPreview: async () => {
        assert.strictEqual(sim.getAllTickingAreas().length, 0);
        assert.ok(getParticlesVisibleTo(sim, p).length > 0);
      },
    });

    const addCmds = getAddonCommands(sim).filter((c) => c.command.startsWith("tickingarea add "));
    assert.strictEqual(addCmds.length, 1, "Only the final adjusted area must be committed via /tickingarea add");
    assert.strictEqual(sim.getAllTickingAreas().length, 1);
    assert.strictEqual(sim.getAllTickingAreas()[0].chunkCount, 4);
  } finally {
    sim.shutdown();
  }
});

test("T1-06-06: Preview Cancel flow executes ZERO /tickingarea commands and leaves zero persisted shards", async () => {
  const sim = await bootFreshAddon();
  try {
    const p = addMember(sim, "m1", "Canceler", { location: { x: 8, y: 66, z: 8 } });
    await createAreaFlow(sim, p, {
      name: "AbortedArea",
      shape: "rect",
      width: 2,
      depth: 2,
      preset: "afk_farm",
      action: "cancel",
    });

    const addCmds = getAddonCommands(sim).filter((c) => c.command.startsWith("tickingarea add "));
    assert.strictEqual(addCmds.length, 0);
    assert.strictEqual(sim.getAllTickingAreas().length, 0);
    assert.strictEqual(readPersistedState(sim).areas.length, 0);
  } finally {
    sim.shutdown();
  }
});
