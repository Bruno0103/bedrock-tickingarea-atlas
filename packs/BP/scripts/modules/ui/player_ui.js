/**
 * @module ui/player_ui
 * Native Bedrock `@minecraft/server-ui` 2.0.0 player workflows:
 * - Main menu (hides Admin Panel button strictly from non-admins)
 * - Guided area creation with **preview-before-confirm** (13x13 map + particle demarcation)
 * - On-demand interactive map with pan/recenter controls
 * - Player area CRUD (view, highlight, view on map, rename/re-tag, confirm removal)
 * - UserBusy retry loop & single-flight per-player UI lock
 */

import {
  ActionFormData,
  ModalFormData,
  MessageFormData,
  FormCancelationReason,
} from "@minecraft/server-ui";
import {
  blockToChunk,
  normalizeRectBounds,
  circleToChunkBounds,
  estimateRamMb,
  boundsOverlap,
} from "../core/geometry.js";
import { TOPICS, DEFAULT_TOPIC_CONFIGS } from "../core/pubsub.js";
import { createI18n } from "./i18n.js";

const MAX_BUSY_RETRIES = 6;
const BUSY_RETRY_DELAY_TICKS = 4;
const PAN_STEP_CHUNKS = 3;
const SHIFT_STEPS = Object.freeze([1, 2, 4]);
const INSPECT_PREVIEW_TTL_TICKS = 1200;

const PRESET_OPTIONS = Object.freeze(["afk_farm", "redstone", "work", "reset"]);
const SHAPE_OPTIONS = Object.freeze(["rect", "circle"]);

function ensureTopic(pubsub, topic) {
  if (!pubsub) return;
  if (typeof pubsub.hasTopic === "function") {
    if (!pubsub.hasTopic(topic) && typeof pubsub.registerTopic === "function") {
      pubsub.registerTopic(topic, DEFAULT_TOPIC_CONFIGS[topic]);
    }
  } else if (typeof pubsub.registerTopic === "function") {
    pubsub.registerTopic(topic, DEFAULT_TOPIC_CONFIGS[topic]);
  }
}

function isPlayerValid(player) {
  if (!player || typeof player !== "object") return false;
  try {
    if (typeof player.isValid === "boolean" && !player.isValid) return false;
    if (typeof player.isValid === "function" && !player.isValid()) return false;
    return typeof player.id === "string" && player.id.length > 0;
  } catch {
    return false;
  }
}

function safeSendMessage(player, text) {
  try {
    player?.sendMessage?.(text);
  } catch {
    // ignore disconnected player
  }
}

function waitTicks(system, ticks) {
  return new Promise((resolve) => {
    if (!system || typeof system.runTimeout !== "function") {
      resolve();
      return;
    }
    try {
      system.runTimeout(() => resolve(), Math.max(1, ticks));
    } catch {
      resolve();
    }
  });
}

/**
 * Show any Bedrock UI form with bounded `UserBusy` retry handling.
 * Never loops indefinitely and always guards player validity.
 */
export async function showFormWithRetry(form, player, system, maxRetries = MAX_BUSY_RETRIES) {
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (!isPlayerValid(player)) {
      return { canceled: true, cancelationReason: FormCancelationReason.UserClosed };
    }
    let res;
    try {
      res = await form.show(player);
    } catch {
      return { canceled: true, cancelationReason: FormCancelationReason.UserClosed };
    }
    if (!res?.canceled || res.cancelationReason !== FormCancelationReason.UserBusy) {
      return res;
    }
    if (attempt < maxRetries) {
      await waitTicks(system, BUSY_RETRY_DELAY_TICKS);
    }
  }
  return { canceled: true, cancelationReason: FormCancelationReason.UserBusy };
}

/**
 * Create the Player UI controller.
 * @param {{
 *   world: any,
 *   system: any,
 *   stateStore: any,
 *   quotaGuard: any,
 *   tickingAdapter?: any,
 *   mapRenderer: any,
 *   demarcation: any,
 *   pubsub: any,
 *   adminUi?: any,
 *   i18n?: ReturnType<typeof createI18n>,
 *   logger?: any,
 * }} deps
 */
export function createPlayerUi(deps = {}) {
  const system = deps.system;
  const stateStore = deps.stateStore;
  const quotaGuard = deps.quotaGuard;
  const mapRenderer = deps.mapRenderer;
  const demarcation = deps.demarcation;
  const pubsub = deps.pubsub;
  const i18n = deps.i18n ?? createI18n(stateStore);
  const logger = deps.logger ?? null;
  let adminUi = deps.adminUi ?? null;

  /** @type {Map<string, "pt_BR" | "en_US">} Per-player language preference (RAM-only) */
  const playerLangs = new Map();
  /** @type {Map<string, object>} Active creation drafts preserved while menu is hidden for inspection */
  const pendingDrafts = new Map();
  /** @type {Map<string, { resolve: (val: any) => void, timer: any }>} Correlation waiters for Pub/Sub replies */
  const pendingReplies = new Map();
  /** @type {Array<() => void>} */
  const unsubscribers = [];
  let corrSeq = 0;

  function setAdminUi(nextAdminUi) {
    adminUi = nextAdminUi;
  }

  function getLang(playerId) {
    return i18n.getLang(playerLangs.get(playerId));
  }

  function nextCorrelationId(prefix) {
    return `${prefix}_${++corrSeq}`;
  }

  function awaitReply(correlationId, timeoutTicks = 40) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (val) => {
        if (done) return;
        done = true;
        pendingReplies.delete(correlationId);
        resolve(val);
      };
      const timer =
        system && typeof system.runTimeout === "function"
          ? system.runTimeout(() => finish({ timeout: true }), timeoutTicks)
          : null;
      pendingReplies.set(correlationId, { resolve: finish, timer });
    });
  }

  function resolveReply(env) {
    const cid = env?.meta?.correlationId || env?.payload?.requestId;
    if (!cid) return;
    const waiter = pendingReplies.get(cid);
    if (!waiter) return;
    if (waiter.timer !== null && system && typeof system.clearRun === "function") {
      try {
        system.clearRun(waiter.timer);
      } catch {
        // ignore
      }
    }
    waiter.resolve(env.payload);
  }

  function computeCandidateBounds(player, draft) {
    const px = typeof player.location?.x === "number" && Number.isFinite(player.location.x) ? Math.floor(player.location.x) : 0;
    const pz = typeof player.location?.z === "number" && Number.isFinite(player.location.z) ? Math.floor(player.location.z) : 0;
    const anchorCx = Number.isInteger(draft.anchorCx) ? draft.anchorCx : blockToChunk(px);
    const anchorCz = Number.isInteger(draft.anchorCz) ? draft.anchorCz : blockToChunk(pz);
    const offsetX = Number.isInteger(draft.offsetX) ? draft.offsetX : 0;
    const offsetZ = Number.isInteger(draft.offsetZ) ? draft.offsetZ : 0;
    const centerCx = anchorCx + offsetX;
    const centerCz = anchorCz + offsetZ;

    if (draft.shape === "circle") {
      const r = Number(draft.radius);
      if (!Number.isInteger(r) || !Number.isFinite(r)) {
        return { bounds: null, center: { x: centerCx * 16 + 8, z: centerCz * 16 + 8 }, radius: r, invalid: "INVALID_CIRCLE_RADIUS" };
      }
      const center = { x: centerCx * 16 + 8, z: centerCz * 16 + 8 };
      const bounds = r >= 0 && r <= 4 ? circleToChunkBounds(center, r) : null;
      return { bounds, center, radius: r };
    }

    const w = Number(draft.width);
    const d = Number(draft.depth);
    if (!Number.isInteger(w) || !Number.isInteger(d) || w < 1 || d < 1) {
      return { bounds: null, from: null, to: null, invalid: "INVALID_COORDINATES" };
    }
    const halfW = Math.floor(w / 2);
    const halfD = Math.floor(d / 2);
    const minCx = centerCx - halfW;
    const maxCx = minCx + w - 1;
    const minCz = centerCz - halfD;
    const maxCz = minCz + d - 1;
    const from = { x: minCx * 16, z: minCz * 16 };
    const to = { x: maxCx * 16 + 15, z: maxCz * 16 + 15 };
    return { bounds: normalizeRectBounds(from, to), from, to };
  }

  /**
   * Open the primary control menu (acquires per-player single-flight UI lock).
   */
  async function openMainMenu(player) {
    if (!isPlayerValid(player)) return;
    if (!stateStore.acquireUiLock(player.id)) {
      return;
    }
    try {
      // Resume directly at Preview screen if player hid the menu to inspect active lines
      const savedDraft = pendingDrafts.get(player.id);
      if (savedDraft && stateStore.getPreview?.(player.id)) {
        const closed = await runCreateAreaFlow(player, savedDraft, { startAtPreview: true });
        if (closed) return;
      } else if (savedDraft) {
        pendingDrafts.delete(player.id);
      }
      await runMainMenuLoop(player);
    } catch (err) {
      logger?.error?.("ui/player_ui", "Unhandled UI error", {
        playerId: player.id,
        error: String(err?.message ?? err),
      });
    } finally {
      stateStore.releaseUiLock(player.id);
    }
  }

  async function runMainMenuLoop(player) {
    while (isPlayerValid(player)) {
      const lang = getLang(player.id);
      const policy = stateStore.getPolicy();
      const stats = stateStore.getServerStats();
      const ownAreas = stateStore.listAreas({ ownerId: player.id });
      const ownChunks = ownAreas.reduce((acc, a) => acc + (a.bounds?.chunkCount ?? 0), 0);
      const isAdmin = quotaGuard.isAdmin(player);
      const visibleCount = demarcation.getVisibleAreaCount?.() ?? 0;

      const form = new ActionFormData()
        .title(i18n.t("menu.title", {}, lang))
        .body(
          i18n.t(
            "menu.body",
            {
              areas: stats.totalAreas,
              maxAreas: policy.maxGlobalAreas,
              chunks: stats.totalChunks,
              maxChunks: policy.maxGlobalChunks,
              ram: stats.estimatedRamMb.toFixed(1),
              ownAreas: ownAreas.length,
              maxOwnAreas: policy.maxAreasPerPlayer,
              ownChunks,
              maxOwnChunks: policy.maxChunksPerPlayer,
            },
            lang
          )
        )
        .button(i18n.t("menu.btn.create", {}, lang))
        .button(i18n.t("menu.btn.map", {}, lang))
        .button(i18n.t("menu.btn.my_areas", { count: ownAreas.length }, lang))
        .button(
          visibleCount > 0
            ? i18n.t("menu.btn.lines_on", { count: visibleCount }, lang)
            : i18n.t("menu.btn.lines_off", {}, lang)
        )
        .button(i18n.t("menu.btn.language", { lang }, lang));

      // Admin Panel button is STRICTLY omitted for non-admins!
      if (isAdmin && adminUi) {
        form.button(i18n.t("menu.btn.admin", {}, lang));
      }

      const res = await showFormWithRetry(form, player, system);
      if (res.canceled) {
        if (res.cancelationReason === FormCancelationReason.UserBusy) {
          safeSendMessage(player, i18n.t("msg.busy", {}, lang));
        }
        return;
      }

      let closed = false;
      if (res.selection === 0) {
        closed = await runCreateAreaFlow(player);
      } else if (res.selection === 1) {
        closed = await runMapFlow(player);
      } else if (res.selection === 2) {
        closed = await runMyAreasFlow(player);
      } else if (res.selection === 3) {
        if (visibleCount > 0) {
          demarcation.setAllAreasVisible?.(false);
          safeSendMessage(player, i18n.t("msg.lines_all_off", {}, lang));
        } else {
          const allAreas = stateStore.listAreas();
          if (allAreas.length === 0) {
            safeSendMessage(player, i18n.t("msg.lines_empty", {}, lang));
          } else {
            const count = demarcation.setAllAreasVisible?.(true, allAreas, {
              y: Math.floor(player.location?.y ?? 64),
            }) ?? 0;
            safeSendMessage(player, i18n.t("msg.lines_all_on", { count }, lang));
          }
        }
      } else if (res.selection === 4) {
        const nextLang = lang === "pt_BR" ? "en_US" : "pt_BR";
        playerLangs.set(player.id, nextLang);
        safeSendMessage(player, i18n.t("msg.lang_updated", {}, nextLang));
      } else if (res.selection === 5 && isAdmin && adminUi) {
        closed = await adminUi.runAdminMenu(player, { lang, showFormWithRetry: (f, p) => showFormWithRetry(f, p, system) });
      }
      if (closed) return;
    }
  }

  function startDraftPreview(player, draft, dimensionId, geom, policy, ttlOverride = null) {
    const hasOverlap = (stateStore.listAreas({ dimensionId }) ?? []).some((a) =>
      boundsOverlap(geom.bounds, a.bounds)
    );
    const previewY = Number.isFinite(draft.y) ? draft.y : Math.floor(player.location?.y ?? 64);
    draft.y = previewY;
    draft.dimensionId = dimensionId;

    const ttlTicks =
      typeof ttlOverride === "number" && ttlOverride > 0
        ? ttlOverride
        : policy.previewTtlTicks;

    demarcation.startPreview(player, {
      dimensionId,
      shape: draft.shape,
      bounds: geom.bounds,
      y: previewY,
      ttlTicks,
      hasOverlap,
    });
    pendingDrafts.set(player.id, { ...draft });
    return hasOverlap;
  }

  async function runShiftSelectionFlow(player, draft, dimensionId) {
    while (isPlayerValid(player)) {
      const lang = getLang(player.id);
      const policy = stateStore.getPolicy();
      const step = SHIFT_STEPS.includes(draft.step) ? draft.step : 1;
      draft.step = step;

      const geom = computeCandidateBounds(player, draft);
      if (geom.invalid || !geom.bounds) {
        return "back";
      }

      startDraftPreview(player, draft, dimensionId, geom, policy);

      const form = new ActionFormData()
        .title(i18n.t("shift.title", {}, lang))
        .body(
          i18n.t(
            "shift.body",
            {
              name: draft.displayName || "Area",
              step,
              offX: draft.offsetX ?? 0,
              offZ: draft.offsetZ ?? 0,
              minCx: geom.bounds.minCx,
              maxCx: geom.bounds.maxCx,
              minCz: geom.bounds.minCz,
              maxCz: geom.bounds.maxCz,
              minX: geom.bounds.minBlockX,
              maxX: geom.bounds.maxBlockX,
              minZ: geom.bounds.minBlockZ,
              maxZ: geom.bounds.maxBlockZ,
            },
            lang
          )
        )
        .button(i18n.t("shift.btn.north", { step }, lang))
        .button(i18n.t("shift.btn.south", { step }, lang))
        .button(i18n.t("shift.btn.east", { step }, lang))
        .button(i18n.t("shift.btn.west", { step }, lang))
        .button(i18n.t("shift.btn.step", { step }, lang))
        .button(i18n.t("shift.btn.recenter", {}, lang))
        .button(i18n.t("shift.btn.reset", {}, lang))
        .button(i18n.t("shift.btn.hide_menu", {}, lang))
        .button(i18n.t("shift.btn.back", {}, lang));

      const res = await showFormWithRetry(form, player, system);
      if (res.canceled || res.selection === 8) return "back";

      if (res.selection === 7) {
        const inspectTtl = Math.max(policy.previewTtlTicks, INSPECT_PREVIEW_TTL_TICKS);
        startDraftPreview(player, draft, dimensionId, geom, policy, inspectTtl);
        safeSendMessage(player, i18n.t("preview.menu_hidden", {}, lang));
        return "hide";
      }

      if (res.selection === 4) {
        const nextIdx = (SHIFT_STEPS.indexOf(step) + 1) % SHIFT_STEPS.length;
        draft.step = SHIFT_STEPS[nextIdx];
        continue;
      }

      if (res.selection === 5) {
        const px = typeof player.location?.x === "number" && Number.isFinite(player.location.x) ? Math.floor(player.location.x) : 0;
        const pz = typeof player.location?.z === "number" && Number.isFinite(player.location.z) ? Math.floor(player.location.z) : 0;
        draft.anchorCx = blockToChunk(px);
        draft.anchorCz = blockToChunk(pz);
        draft.offsetX = 0;
        draft.offsetZ = 0;
        draft.y = Math.floor(player.location?.y ?? 64);
        continue;
      }

      if (res.selection === 6) {
        draft.offsetX = 0;
        draft.offsetZ = 0;
        continue;
      }

      const prevOffX = draft.offsetX ?? 0;
      const prevOffZ = draft.offsetZ ?? 0;
      if (res.selection === 0) draft.offsetZ = prevOffZ - step;
      else if (res.selection === 1) draft.offsetZ = prevOffZ + step;
      else if (res.selection === 2) draft.offsetX = prevOffX + step;
      else if (res.selection === 3) draft.offsetX = prevOffX - step;

      const nextGeom = computeCandidateBounds(player, draft);
      if (nextGeom.invalid || !nextGeom.bounds) {
        draft.offsetX = prevOffX;
        draft.offsetZ = prevOffZ;
        continue;
      }
      const boundsCheck = quotaGuard.validateCoordinates?.(nextGeom.bounds.minBlockX, nextGeom.bounds.minBlockZ);
      const maxCheck = quotaGuard.validateCoordinates?.(nextGeom.bounds.maxBlockX, nextGeom.bounds.maxBlockZ);
      if ((boundsCheck && !boundsCheck.ok) || (maxCheck && !maxCheck.ok)) {
        draft.offsetX = prevOffX;
        draft.offsetZ = prevOffZ;
        safeSendMessage(
          player,
          i18n.t("msg.error_prefix", { detail: i18n.formatError("COORDINATES_OUT_OF_BOUNDS", null, lang) }, lang)
        );
        continue;
      }
    }
    return "back";
  }

  async function runCreateAreaFlow(player, initialDraft = null, options = {}) {
    const px0 = typeof player.location?.x === "number" && Number.isFinite(player.location.x) ? Math.floor(player.location.x) : 0;
    const pz0 = typeof player.location?.z === "number" && Number.isFinite(player.location.z) ? Math.floor(player.location.z) : 0;

    let draft = initialDraft
      ? { ...initialDraft }
      : {
          displayName: "",
          shape: "rect",
          preset: "afk_farm",
          width: 3,
          depth: 3,
          radius: 1,
          preload: false,
          anchorCx: blockToChunk(px0),
          anchorCz: blockToChunk(pz0),
          offsetX: 0,
          offsetZ: 0,
          step: 1,
          dimensionId: player.dimension?.id ?? "minecraft:overworld",
          y: Math.floor(player.location?.y ?? 64),
        };

    let skipModal = Boolean(options.startAtPreview);

    while (isPlayerValid(player)) {
      const lang = getLang(player.id);
      const policy = stateStore.getPolicy();
      const isAdmin = quotaGuard.isAdmin(player);
      const showPreload = isAdmin || policy.allowPlayerPreload;

      if (!policy.allowPlayerCreation && !isAdmin) {
        pendingDrafts.delete(player.id);
        demarcation.stopPreview(player.id, "user_cancelled");
        safeSendMessage(player, i18n.t("msg.error_prefix", { detail: i18n.formatError("CREATION_DISABLED", null, lang) }, lang));
        return true;
      }

      if (!skipModal) {
        const form = new ModalFormData()
          .title(i18n.t("create.title", {}, lang))
          .textField(
            i18n.t("create.name.label", {}, lang),
            i18n.t("create.name.placeholder", {}, lang),
            { defaultValue: draft.displayName }
          )
          .dropdown(
            i18n.t("create.shape.label", {}, lang),
            [i18n.t("create.shape.rect", {}, lang), i18n.t("create.shape.circle", {}, lang)],
            { defaultValueIndex: draft.shape === "circle" ? 1 : 0 }
          )
          .dropdown(
            i18n.t("create.preset.label", {}, lang),
            PRESET_OPTIONS.map((p) => i18n.formatPreset(p, lang)),
            { defaultValueIndex: Math.max(0, PRESET_OPTIONS.indexOf(draft.preset)) }
          )
          .slider(i18n.t("create.width.label", {}, lang), 1, 10, {
            defaultValue: draft.width,
            valueStep: 1,
          })
          .slider(i18n.t("create.depth.label", {}, lang), 1, 10, {
            defaultValue: draft.depth,
            valueStep: 1,
          })
          .slider(i18n.t("create.radius.label", {}, lang), 0, 4, {
            defaultValue: draft.radius,
            valueStep: 1,
          });

        if (showPreload) {
          form.toggle(i18n.t("create.preload.label", {}, lang), {
            defaultValue: Boolean(draft.preload),
          });
        }

        const res = await showFormWithRetry(form, player, system);
        if (res.canceled) {
          pendingDrafts.delete(player.id);
          return true;
        }
        if (!Array.isArray(res.formValues)) return false;

        const vals = res.formValues;
        const rawName = String(vals[0] ?? "");
        const shapeIdx = Number(vals[1]);
        const presetIdx = Number(vals[2]);
        if (!Number.isInteger(shapeIdx) || shapeIdx < 0 || shapeIdx >= SHAPE_OPTIONS.length) {
          safeSendMessage(player, i18n.t("msg.error_prefix", { detail: i18n.formatError("INVALID_SHAPE", null, lang) }, lang));
          return true;
        }
        if (!Number.isInteger(presetIdx) || presetIdx < 0 || presetIdx >= PRESET_OPTIONS.length) {
          safeSendMessage(player, i18n.t("msg.error_prefix", { detail: i18n.formatError("INVALID_PRESET", null, lang) }, lang));
          return true;
        }
        const width = Number(vals[3] ?? 3);
        const depth = Number(vals[4] ?? 3);
        const radius = Number(vals[5] ?? 1);
        const preload = showPreload ? Boolean(vals[6]) : false;

        draft = {
          ...draft,
          displayName: quotaGuard.sanitizeDisplayName(rawName),
          shape: SHAPE_OPTIONS[shapeIdx],
          preset: PRESET_OPTIONS[presetIdx],
          width,
          depth,
          radius,
          preload,
        };
      }
      skipModal = false;

      const dimensionId = draft.dimensionId ?? player.dimension?.id ?? "minecraft:overworld";

      // Inner Preview loop so Shift Selection returns straight to updated Preview without reopening modal
      let actionOutcome = "preview";
      while (isPlayerValid(player) && actionOutcome === "preview") {
        const geom = computeCandidateBounds(player, draft);
        if (geom.invalid || !geom.bounds) {
          const errCode = geom.invalid ?? (draft.shape === "circle" ? "INVALID_CIRCLE_RADIUS" : "INVALID_COORDINATES");
          const errText = i18n.formatError(errCode, { radius: geom.radius }, lang);
          pendingDrafts.delete(player.id);
          safeSendMessage(player, i18n.t("msg.error_prefix", { detail: errText }, lang));
          return true;
        }

        const apiDraft = {
          dimensionId,
          shape: draft.shape,
          displayName: draft.displayName,
          preset: draft.preset,
          preload: draft.preload,
          ...(draft.shape === "circle"
            ? { center: geom.center, radius: geom.radius }
            : { from: geom.from, to: geom.to }),
        };

        // Pre-validate quotas/hard-caps before entering preview
        const check = quotaGuard.validateCreateRequest(player, apiDraft);
        if (!check.ok) {
          pendingDrafts.delete(player.id);
          demarcation.stopPreview(player.id, "user_cancelled");
          const errText = i18n.formatError(check.code, check.details, lang);
          safeSendMessage(player, i18n.t("msg.error_prefix", { detail: errText }, lang));
          return true;
        }

        // Start white overlay wireframe lines visible to ALL players BEFORE confirmation!
        const hasOverlap = startDraftPreview(player, draft, dimensionId, geom, policy);

        // Render interactive 13x13 map centered on shifted candidate preview
        const centerCx = Math.floor((geom.bounds.minCx + geom.bounds.maxCx) / 2);
        const centerCz = Math.floor((geom.bounds.minCz + geom.bounds.maxCz) / 2);
        const rendered = await mapRenderer.requestMapRender(player, {
          centerCx,
          centerCz,
          dimensionId,
          gridSize: 13,
          previewBounds: geom.bounds,
          language: lang,
        });

        const ramEst = estimateRamMb(geom.bounds.chunkCount, policy.mbPerChunk).toFixed(1);
        const shapeLabel =
          draft.shape === "circle"
            ? `${i18n.t("create.shape.circle", {}, lang)} r=${geom.radius}`
            : `${i18n.t("create.shape.rect", {}, lang)} ${geom.bounds.width}×${geom.bounds.depth}`;
        const offX = draft.offsetX ?? 0;
        const offZ = draft.offsetZ ?? 0;

        const infoBlock = i18n.t(
          "preview.info",
          {
            shape: shapeLabel,
            preset: i18n.formatPreset(draft.preset, lang),
            chunks: geom.bounds.chunkCount,
            ram: ramEst,
            dim: i18n.formatDimension(dimensionId, lang),
            minX: geom.bounds.minBlockX,
            maxX: geom.bounds.maxBlockX,
            minZ: geom.bounds.minBlockZ,
            maxZ: geom.bounds.maxBlockZ,
            offX,
            offZ,
          },
          lang
        );

        const confirmForm = new ActionFormData()
          .title(i18n.t("preview.title", { name: draft.displayName || "Area" }, lang))
          .body(`${rendered.bodyText}\n${infoBlock}${hasOverlap ? i18n.t("preview.overlap_warn", {}, lang) : ""}`)
          .button(i18n.t("preview.btn.confirm", {}, lang))
          .button(i18n.t("preview.btn.hide_menu", {}, lang))
          .button(i18n.t("preview.btn.shift", { offX, offZ }, lang))
          .button(i18n.t("preview.btn.adjust", {}, lang))
          .button(i18n.t("preview.btn.cancel", {}, lang));

        const confRes = await showFormWithRetry(confirmForm, player, system);
        if (confRes.canceled || confRes.selection === 4) {
          pendingDrafts.delete(player.id);
          demarcation.stopPreview(player.id, "user_cancelled");
          safeSendMessage(player, i18n.t("preview.cancelled", {}, lang));
          return true;
        }

        // Hide menu to inspect white overlay lines before confirming!
        if (confRes.selection === 1) {
          const inspectTtl = Math.max(policy.previewTtlTicks, INSPECT_PREVIEW_TTL_TICKS);
          startDraftPreview(player, draft, dimensionId, geom, policy, inspectTtl);
          safeSendMessage(player, i18n.t("preview.menu_hidden", {}, lang));
          return true;
        }

        // Open interactive selection shift sub-menu
        if (confRes.selection === 2) {
          const shiftRes = await runShiftSelectionFlow(player, draft, dimensionId);
          if (shiftRes === "hide") return true;
          continue;
        }

        // Reopen create modal preserving current draft & offset
        if (confRes.selection === 3) {
          demarcation.stopPreview(player.id, "replaced");
          actionOutcome = "adjust";
          break;
        }

        // Selection === 0 -> Confirm & dispatch asynchronously via Pub/Sub!
        pendingDrafts.delete(player.id);
        const cid = nextCorrelationId("create");
        const replyPromise = awaitReply(cid, 60);
        pubsub.publish(
          TOPICS.AREA_CREATE_REQUESTED,
          { player, draft: apiDraft },
          { source: "ui/player_ui", correlationId: cid }
        );
        const reply = await replyPromise;
        demarcation.stopPreview(player.id, "confirmed");

        if (reply?.area) {
          safeSendMessage(
            player,
            i18n.t(
              "msg.created",
              {
                name: reply.area.displayName,
                chunks: reply.area.bounds.chunkCount,
                ram: estimateRamMb(reply.area.bounds.chunkCount, policy.mbPerChunk).toFixed(1),
              },
              lang
            )
          );
        } else if (reply?.code) {
          safeSendMessage(
            player,
            i18n.t("msg.error_prefix", { detail: i18n.formatError(reply.code, reply.details, lang) }, lang)
          );
        }
        return true;
      }
    }
    return true;
  }

  async function runMapFlow(player, initialCenter = null, dimensionOverride = null, previewBounds = null) {
    const dimensionId = dimensionOverride ?? player.dimension?.id ?? "minecraft:overworld";
    const startCx = initialCenter?.cx ?? blockToChunk(player.location?.x ?? 0);
    const startCz = initialCenter?.cz ?? blockToChunk(player.location?.z ?? 0);
    let centerCx = startCx;
    let centerCz = startCz;

    while (isPlayerValid(player)) {
      const lang = getLang(player.id);
      const rendered = await mapRenderer.requestMapRender(player, {
        centerCx,
        centerCz,
        dimensionId,
        gridSize: 13,
        previewBounds,
        language: lang,
      });

      const form = new ActionFormData()
        .title(i18n.t("map.title", {}, lang))
        .body(rendered.bodyText)
        .button(i18n.t("map.btn.north", {}, lang))
        .button(i18n.t("map.btn.south", {}, lang))
        .button(i18n.t("map.btn.east", {}, lang))
        .button(i18n.t("map.btn.west", {}, lang))
        .button(i18n.t("map.btn.center", {}, lang))
        .button(i18n.t("map.btn.back", {}, lang));

      const res = await showFormWithRetry(form, player, system);
      if (res.canceled) return true;
      if (res.selection === 5) return false;
      if (res.selection === 0) centerCz -= PAN_STEP_CHUNKS;
      else if (res.selection === 1) centerCz += PAN_STEP_CHUNKS;
      else if (res.selection === 2) centerCx += PAN_STEP_CHUNKS;
      else if (res.selection === 3) centerCx -= PAN_STEP_CHUNKS;
      else if (res.selection === 4) {
        centerCx = blockToChunk(player.location?.x ?? 0);
        centerCz = blockToChunk(player.location?.z ?? 0);
      }
    }
    return false;
  }

  async function runMyAreasFlow(player) {
    while (isPlayerValid(player)) {
      const lang = getLang(player.id);
      const own = stateStore.listAreas({ ownerId: player.id });
      const form = new ActionFormData().title(i18n.t("my_areas.title", { count: own.length }, lang));

      if (own.length === 0) {
        form.body(i18n.t("my_areas.empty", {}, lang));
        form.button(i18n.t("common.back", {}, lang));
        const emptyRes = await showFormWithRetry(form, player, system);
        return Boolean(emptyRes?.canceled);
      }

      for (const area of own) {
        form.button(
          i18n.t(
            "my_areas.item",
            {
              name: area.displayName,
              dim: i18n.formatDimension(area.dimensionId, lang),
              chunks: area.bounds.chunkCount,
              preset: i18n.formatPreset(area.preset, lang),
            },
            lang
          )
        );
      }
      form.button(i18n.t("common.back", {}, lang));

      const res = await showFormWithRetry(form, player, system);
      if (res.canceled) return true;
      if (res.selection === own.length) return false;
      const selected = own[res.selection];
      if (selected) {
        const closed = await runAreaDetailFlow(player, selected.id, false);
        if (closed) return true;
      }
    }
    return false;
  }

  async function runAreaDetailFlow(player, areaId, fromAdmin = false) {
    while (isPlayerValid(player)) {
      const lang = getLang(player.id);
      const area = stateStore.getArea(areaId);
      if (!area) return false;
      const policy = stateStore.getPolicy();
      const linesOn = Boolean(demarcation.isAreaVisible?.(area.id));

      const form = new ActionFormData()
        .title(i18n.t("area_detail.title", { name: area.displayName }, lang))
        .body(
          i18n.t(
            "area_detail.body",
            {
              cmdName: area.cmdName,
              owner: area.ownerName || area.ownerId,
              dim: i18n.formatDimension(area.dimensionId, lang),
              shape: area.shape,
              preset: i18n.formatPreset(area.preset, lang),
              chunks: area.bounds.chunkCount,
              ram: estimateRamMb(area.bounds.chunkCount, policy.mbPerChunk).toFixed(1),
              minX: area.bounds.minBlockX,
              maxX: area.bounds.maxBlockX,
              minZ: area.bounds.minBlockZ,
              maxZ: area.bounds.maxBlockZ,
              preload: area.preload ? i18n.t("common.yes", {}, lang) : i18n.t("common.no", {}, lang),
              lines: linesOn ? "§aON" : "§cOFF",
            },
            lang
          )
        )
        .button(
          linesOn
            ? i18n.t("area_detail.btn.highlight_on", {}, lang)
            : i18n.t("area_detail.btn.highlight", {}, lang)
        )
        .button(i18n.t("area_detail.btn.map", {}, lang))
        .button(i18n.t("area_detail.btn.rename", {}, lang))
        .button(i18n.t("area_detail.btn.remove", {}, lang))
        .button(i18n.t("common.back", {}, lang));

      const res = await showFormWithRetry(form, player, system);
      if (res.canceled) return true;
      if (res.selection === 4) return false;

      if (res.selection === 0) {
        const nextState = demarcation.toggleAreaVisible?.(area, {
          y: Math.floor(player.location?.y ?? 64),
        });
        safeSendMessage(
          player,
          i18n.t(nextState ? "area_detail.highlighted" : "area_detail.highlight_off", { name: area.displayName }, lang)
        );
        continue;
      }

      if (res.selection === 1) {
        const cx = Math.floor((area.bounds.minCx + area.bounds.maxCx) / 2);
        const cz = Math.floor((area.bounds.minCz + area.bounds.maxCz) / 2);
        const mapClosed = await runMapFlow(player, { cx, cz }, area.dimensionId, area.bounds);
        if (mapClosed) return true;
        continue;
      }

      if (res.selection === 2) {
        // Only owner or admin may rename
        if (area.ownerId !== player.id && !quotaGuard.isAdmin(player)) {
          safeSendMessage(
            player,
            i18n.t("msg.error_prefix", { detail: i18n.formatError("FORBIDDEN_NOT_OWNER", null, lang) }, lang)
          );
          continue;
        }
        const renameForm = new ModalFormData()
          .title(i18n.t("area_detail.rename.title", {}, lang))
          .textField(
            i18n.t("create.name.label", {}, lang),
            i18n.t("create.name.placeholder", {}, lang),
            { defaultValue: area.displayName }
          )
          .dropdown(
            i18n.t("create.preset.label", {}, lang),
            PRESET_OPTIONS.map((p) => i18n.formatPreset(p, lang)),
            { defaultValueIndex: Math.max(0, PRESET_OPTIONS.indexOf(area.preset)) }
          );
        const rRes = await showFormWithRetry(renameForm, player, system);
        if (rRes.canceled) return true;
        if (Array.isArray(rRes.formValues)) {
          const nextName = quotaGuard.sanitizeDisplayName(String(rRes.formValues[0] ?? area.displayName));
          const nextPreset = PRESET_OPTIONS[Number(rRes.formValues[1] ?? 0)] ?? area.preset;
          stateStore.upsertArea({
            ...area,
            displayName: nextName,
            preset: nextPreset,
          });
          safeSendMessage(player, i18n.t("area_detail.renamed", { name: nextName }, lang));
        }
        continue;
      }

      if (res.selection === 3) {
        const confirm = new MessageFormData()
          .title(i18n.t("area_detail.remove.title", {}, lang))
          .body(i18n.t("area_detail.remove.body", { name: area.displayName, chunks: area.bounds.chunkCount }, lang))
          .button1(i18n.t("common.confirm", {}, lang))
          .button2(i18n.t("common.cancel", {}, lang));
        const cRes = await showFormWithRetry(confirm, player, system);
        if (cRes.canceled) return true;
        if (cRes.selection === 0) {
          const cid = nextCorrelationId(fromAdmin ? "admin_rm" : "rm");
          const replyPromise = awaitReply(cid, 60);
          pubsub.publish(
            TOPICS.AREA_REMOVE_REQUESTED,
            { player, areaId: area.id },
            { source: fromAdmin ? "ui/admin_ui" : "ui/player_ui", correlationId: cid }
          );
          const reply = await replyPromise;
          if (reply?.areaId && !reply.code) {
            safeSendMessage(player, i18n.t("area_detail.removed", { name: area.displayName }, lang));
            return false;
          }
          if (reply?.code) {
            safeSendMessage(
              player,
              i18n.t("msg.error_prefix", { detail: i18n.formatError(reply.code, reply.details, lang) }, lang)
            );
          }
        }
      }
    }
    return false;
  }

  function dispose() {
    for (const waiter of pendingReplies.values()) {
      if (waiter.timer !== null && system && typeof system.clearRun === "function") {
        try {
          system.clearRun(waiter.timer);
        } catch {
          // ignore
        }
      }
    }
    pendingReplies.clear();
    pendingDrafts.clear();
    playerLangs.clear();
    for (const unsub of unsubscribers) {
      try {
        unsub();
      } catch {
        // ignore
      }
    }
    unsubscribers.length = 0;
  }

  // Subscribe to async Pub/Sub reply topics
  if (pubsub) {
    ensureTopic(pubsub, TOPICS.UI_MENU_OPEN_REQUESTED);
    ensureTopic(pubsub, TOPICS.PREVIEW_CANCELLED);
    ensureTopic(pubsub, TOPICS.AREA_CREATED);
    ensureTopic(pubsub, TOPICS.AREA_CREATE_REJECTED);
    ensureTopic(pubsub, TOPICS.AREA_REMOVED);
    ensureTopic(pubsub, TOPICS.AREA_REMOVE_REJECTED);
    ensureTopic(pubsub, TOPICS.SYSTEM_PLAYER_LEFT);
    ensureTopic(pubsub, TOPICS.SYSTEM_LIFECYCLE_SHUTDOWN);

    unsubscribers.push(
      pubsub.subscribe(
        TOPICS.UI_MENU_OPEN_REQUESTED,
        (env) => {
          const p = env.payload?.player;
          if (p) {
            openMainMenu(p);
          }
        },
        { ownerModule: "ui/player_ui" }
      ),
      pubsub.subscribe(
        TOPICS.PREVIEW_CANCELLED,
        (env) => {
          const pid = env.payload?.playerId;
          if (pid) pendingDrafts.delete(pid);
        },
        { ownerModule: "ui/player_ui" }
      ),
      pubsub.subscribe(TOPICS.AREA_CREATED, resolveReply, { ownerModule: "ui/player_ui" }),
      pubsub.subscribe(TOPICS.AREA_CREATE_REJECTED, resolveReply, { ownerModule: "ui/player_ui" }),
      pubsub.subscribe(TOPICS.AREA_REMOVED, resolveReply, { ownerModule: "ui/player_ui" }),
      pubsub.subscribe(TOPICS.AREA_REMOVE_REJECTED, resolveReply, { ownerModule: "ui/player_ui" }),
      pubsub.subscribe(
        TOPICS.SYSTEM_PLAYER_LEFT,
        (env) => {
          const pid = env.payload?.playerId;
          if (pid) {
            playerLangs.delete(pid);
            pendingDrafts.delete(pid);
          }
        },
        { ownerModule: "ui/player_ui" }
      ),
      pubsub.subscribe(TOPICS.SYSTEM_LIFECYCLE_SHUTDOWN, dispose, { ownerModule: "ui/player_ui" })
    );
  }

  return Object.freeze({
    openMainMenu,
    runAreaDetailFlow,
    runMapFlow,
    setAdminUi,
    getPlayerLanguage: getLang,
    setPlayerLanguage: (playerId, lang) => {
      if (lang === "pt_BR" || lang === "en_US") playerLangs.set(playerId, lang);
    },
    dispose,
  });
}
