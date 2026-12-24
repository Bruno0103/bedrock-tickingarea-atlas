/**
 * @module ui/admin_ui
 * Admin-only server oversight & Galaxy A03s RAM control panel.
 * Re-verifies `quotaGuard.validateAdminAction(player, action)` on EVERY action
 * server-side — even if invoked directly or triggered after permission demotion.
 */

import {
  ActionFormData,
  ModalFormData,
  MessageFormData,
} from "@minecraft/server-ui";
import { TOPICS, DEFAULT_TOPIC_CONFIGS } from "../core/pubsub.js";
import { createI18n } from "./i18n.js";

const DIM_FILTER_OPTIONS = Object.freeze([
  "all",
  "minecraft:overworld",
  "minecraft:nether",
  "minecraft:the_end",
]);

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

function safeSendMessage(player, text) {
  try {
    player?.sendMessage?.(text);
  } catch {
    // ignore
  }
}

/**
 * Create the Admin Oversight Panel controller.
 * @param {{
 *   system: any,
 *   stateStore: any,
 *   quotaGuard: any,
 *   mapRenderer: any,
 *   demarcation: any,
 *   pubsub: any,
 *   logger?: any,
 *   i18n?: ReturnType<typeof createI18n>,
 *   playerUi?: any,
 * }} deps
 */
export function createAdminUi(deps = {}) {
  const system = deps.system;
  const stateStore = deps.stateStore;
  const quotaGuard = deps.quotaGuard;
  const mapRenderer = deps.mapRenderer;
  const demarcation = deps.demarcation;
  const pubsub = deps.pubsub;
  const logger = deps.logger ?? null;
  const i18n = deps.i18n ?? createI18n(stateStore);
  let playerUi = deps.playerUi ?? null;

  /** @type {Map<string, (val: any) => void>} */
  const waiters = new Map();
  /** @type {Array<() => void>} */
  const unsubscribers = [];
  let seq = 0;

  function setPlayerUi(nextPlayerUi) {
    playerUi = nextPlayerUi;
  }

  function nextCid(prefix) {
    return `${prefix}_${++seq}`;
  }

  function awaitReply(cid, timeoutTicks = 60) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (v) => {
        if (done) return;
        done = true;
        waiters.delete(cid);
        resolve(v);
      };
      const timer =
        system && typeof system.runTimeout === "function"
          ? system.runTimeout(() => finish({ timeout: true }), timeoutTicks)
          : null;
      waiters.set(cid, (v) => {
        if (timer !== null && system && typeof system.clearRun === "function") {
          try {
            system.clearRun(timer);
          } catch {
            // ignore
          }
        }
        finish(v);
      });
    });
  }

  function onReply(env) {
    const cid = env?.meta?.correlationId || env?.payload?.requestId;
    if (!cid) return;
    const w = waiters.get(cid);
    if (w) w(env.payload);
  }

  function checkAdmin(player, action, lang) {
    const chk = quotaGuard.validateAdminAction(player, action);
    if (!chk.ok) {
      safeSendMessage(
        player,
        i18n.t("msg.error_prefix", { detail: i18n.formatError(chk.code ?? "FORBIDDEN_ADMIN_ONLY", null, lang) }, lang)
      );
      return false;
    }
    return true;
  }

  async function runAdminMenu(player, { lang, showFormWithRetry }) {
    const activeLang = i18n.getLang(lang);
    if (!checkAdmin(player, "view_panel", activeLang)) return;

    while (true) {
      if (!checkAdmin(player, "view_panel", activeLang)) return;
      const policy = stateStore.getPolicy();
      const stats = stateStore.getServerStats();
      const byDim = stats.byDimension ?? {};
      const ow = byDim["minecraft:overworld"]?.areas ?? 0;
      const ne = byDim["minecraft:nether"]?.areas ?? 0;
      const en = byDim["minecraft:the_end"]?.areas ?? 0;

      const form = new ActionFormData()
        .title(i18n.t("admin.title", {}, activeLang))
        .body(
          i18n.t(
            "admin.dashboard",
            {
              areas: stats.totalAreas,
              maxAreas: policy.maxGlobalAreas,
              chunks: stats.totalChunks,
              maxChunks: policy.maxGlobalChunks,
              ram: stats.estimatedRamMb.toFixed(1),
              mbPerChunk: policy.mbPerChunk.toFixed(1),
              dpBytes: stats.dynamicPropertyBytes,
              visuals: demarcation.getActiveSessionCount(),
              ow,
              ne,
              en,
            },
            activeLang
          )
        )
        .button(i18n.t("admin.btn.all_areas", { count: stats.totalAreas }, activeLang))
        .button(i18n.t("admin.btn.revoke_player", {}, activeLang))
        .button(i18n.t("admin.btn.policy", {}, activeLang))
        .button(i18n.t("admin.btn.reconcile", {}, activeLang))
        .button(i18n.t("admin.btn.purge", {}, activeLang))
        .button(i18n.t("admin.btn.diagnostics", {}, activeLang))
        .button(i18n.t("common.back", {}, activeLang));

      const res = await showFormWithRetry(form, player);
      if (res.canceled) return true;
      if (res.selection === 6) return false;

      let closed = false;
      if (res.selection === 0) {
        closed = await runAllAreasFlow(player, activeLang, showFormWithRetry);
      } else if (res.selection === 1) {
        closed = await runRevokePlayerFlow(player, activeLang, showFormWithRetry);
      } else if (res.selection === 2) {
        closed = await runPolicyFlow(player, activeLang, showFormWithRetry);
      } else if (res.selection === 3) {
        await runReconcileAction(player, activeLang);
      } else if (res.selection === 4) {
        closed = await runEmergencyPurgeFlow(player, activeLang, showFormWithRetry);
      } else if (res.selection === 5) {
        closed = await runDiagnosticsFlow(player, activeLang, showFormWithRetry);
      }
      if (closed) return true;
    }
  }

  async function runAllAreasFlow(player, lang, showFormWithRetry) {
    if (!checkAdmin(player, "list_all_areas", lang)) return;
    let dimFilter = "all";
    let ownerFilter = "";

    while (true) {
      if (!checkAdmin(player, "list_all_areas", lang)) return;
      const rawAreas = stateStore.listAreas(dimFilter !== "all" ? { dimensionId: dimFilter } : undefined);
      const areas = ownerFilter
        ? rawAreas.filter(
            (a) =>
              (a.ownerName ?? "").toLowerCase().includes(ownerFilter.toLowerCase()) ||
              (a.ownerId ?? "").toLowerCase().includes(ownerFilter.toLowerCase())
          )
        : rawAreas;

      const form = new ActionFormData().title(i18n.t("admin.all_areas.title", { count: areas.length }, lang));
      if (areas.length === 0) {
        form.body(i18n.t("admin.all_areas.empty", {}, lang));
      } else {
        for (const area of areas) {
          form.button(
            i18n.t(
              "admin.all_areas.item",
              {
                name: area.displayName,
                owner: area.ownerName || area.ownerId,
                dim: i18n.formatDimension(area.dimensionId, lang),
                chunks: area.bounds.chunkCount,
                preset: i18n.formatPreset(area.preset, lang),
              },
              lang
            )
          );
        }
      }
      form.button(i18n.t("admin.all_areas.filter", {}, lang));
      form.button(i18n.t("common.back", {}, lang));

      const res = await showFormWithRetry(form, player);
      if (res.canceled) return true;
      const filterIdx = areas.length;
      const backIdx = areas.length + 1;
      if (res.selection === backIdx) return false;

      if (res.selection === filterIdx) {
        const fForm = new ModalFormData()
          .title(i18n.t("admin.filter.title", {}, lang))
          .dropdown(
            i18n.t("admin.filter.dimension", {}, lang),
            [
              i18n.t("admin.filter.all", {}, lang),
              i18n.t("common.overworld", {}, lang),
              i18n.t("common.nether", {}, lang),
              i18n.t("common.the_end", {}, lang),
            ],
            { defaultValueIndex: Math.max(0, DIM_FILTER_OPTIONS.indexOf(dimFilter)) }
          )
          .textField(i18n.t("admin.filter.owner", {}, lang), "", { defaultValue: ownerFilter });
        const fRes = await showFormWithRetry(fForm, player);
        if (fRes.canceled) return true;
        if (Array.isArray(fRes.formValues)) {
          dimFilter = DIM_FILTER_OPTIONS[Number(fRes.formValues[0] ?? 0)] ?? "all";
          ownerFilter = String(fRes.formValues[1] ?? "").trim();
        }
        continue;
      }

      const selected = areas[res.selection];
      if (selected && playerUi) {
        const closed = await playerUi.runAreaDetailFlow(player, selected.id, true);
        if (closed) return true;
      }
    }
  }

  async function runRevokePlayerFlow(player, lang, showFormWithRetry) {
    if (!checkAdmin(player, "revoke_player_areas", lang)) return;
    const stats = stateStore.getServerStats();
    const owners = Object.entries(stats.byOwner ?? {});

    const form = new ActionFormData().title(i18n.t("admin.revoke.title", {}, lang));
    if (owners.length === 0) {
      form.body(i18n.t("admin.revoke.empty", {}, lang));
      form.button(i18n.t("common.back", {}, lang));
      await showFormWithRetry(form, player);
      return;
    }

    for (const [, info] of owners) {
      form.button(
        i18n.t(
          "admin.revoke.item",
          { owner: info.ownerName, areas: info.areas, chunks: info.chunks },
          lang
        )
      );
    }
    form.button(i18n.t("common.back", {}, lang));

    const res = await showFormWithRetry(form, player);
    if (res.canceled) return true;
    if (res.selection === owners.length) return false;
    const [ownerId, info] = owners[res.selection];

    const confirm = new MessageFormData()
      .title(i18n.t("admin.revoke.confirm_title", { owner: info.ownerName }, lang))
      .body(
        i18n.t(
          "admin.revoke.confirm_body",
          { owner: info.ownerName, areas: info.areas, chunks: info.chunks },
          lang
        )
      )
      .button1(i18n.t("common.confirm", {}, lang))
      .button2(i18n.t("common.cancel", {}, lang));

    const cRes = await showFormWithRetry(confirm, player);
    if (cRes.canceled) return true;
    if (cRes.selection !== 0) return false;
    if (!checkAdmin(player, "revoke_player_areas", lang)) return true;

    const targetAreas = stateStore.listAreas({ ownerId });
    let removed = 0;
    for (const area of targetAreas) {
      const cid = nextCid("revoke");
      const p = awaitReply(cid, 40);
      pubsub.publish(
        TOPICS.AREA_REMOVE_REQUESTED,
        { player, areaId: area.id },
        { source: "ui/admin_ui", correlationId: cid }
      );
      const reply = await p;
      if (reply?.areaId && !reply.code) removed++;
    }
    safeSendMessage(player, i18n.t("admin.revoke.done", { count: removed, owner: info.ownerName }, lang));
    return false;
  }

  async function runPolicyFlow(player, lang, showFormWithRetry) {
    if (!checkAdmin(player, "update_policy", lang)) return true;
    const policy = stateStore.getPolicy();

    const form = new ModalFormData()
      .title(i18n.t("admin.policy.title", {}, lang))
      .slider(i18n.t("admin.policy.maxGlobalAreas", {}, lang), 1, 10, {
        defaultValue: policy.maxGlobalAreas,
        valueStep: 1,
      })
      .slider(i18n.t("admin.policy.maxGlobalChunks", {}, lang), 1, 1000, {
        defaultValue: policy.maxGlobalChunks,
        valueStep: 1,
      })
      .slider(i18n.t("admin.policy.maxAreasPerPlayer", {}, lang), 1, 10, {
        defaultValue: policy.maxAreasPerPlayer,
        valueStep: 1,
      })
      .slider(i18n.t("admin.policy.maxChunksPerPlayer", {}, lang), 1, 100, {
        defaultValue: policy.maxChunksPerPlayer,
        valueStep: 1,
      })
      .slider(i18n.t("admin.policy.maxCircleRadius", {}, lang), 0, 4, {
        defaultValue: policy.maxCircleRadius,
        valueStep: 1,
      })
      .slider(i18n.t("admin.policy.maxRectChunks", {}, lang), 1, 100, {
        defaultValue: policy.maxRectChunks,
        valueStep: 1,
      })
      .toggle(i18n.t("admin.policy.allowPlayerCreation", {}, lang), {
        defaultValue: policy.allowPlayerCreation,
      })
      .toggle(i18n.t("admin.policy.allowPlayerPreload", {}, lang), {
        defaultValue: policy.allowPlayerPreload,
      })
      .toggle(i18n.t("admin.policy.grantStarterItem", {}, lang), {
        defaultValue: policy.grantStarterItem,
      })
      .textField(i18n.t("admin.policy.mbPerChunk", {}, lang), "5.0", {
        defaultValue: String(policy.mbPerChunk),
      })
      .dropdown(
        i18n.t("admin.policy.defaultLanguage", {}, lang),
        ["pt_BR", "en_US"],
        { defaultValueIndex: policy.defaultLanguage === "en_US" ? 1 : 0 }
      );

    const res = await showFormWithRetry(form, player);
    if (res.canceled) return true;
    if (!Array.isArray(res.formValues)) return false;
    if (!checkAdmin(player, "update_policy", lang)) return true;

    const v = res.formValues;
    const parsedMb = Number.parseFloat(String(v[9] ?? policy.mbPerChunk));
    const patch = {
      maxGlobalAreas: Math.round(Number(v[0] ?? policy.maxGlobalAreas)),
      maxGlobalChunks: Math.round(Number(v[1] ?? policy.maxGlobalChunks)),
      maxAreasPerPlayer: Math.round(Number(v[2] ?? policy.maxAreasPerPlayer)),
      maxChunksPerPlayer: Math.round(Number(v[3] ?? policy.maxChunksPerPlayer)),
      maxCircleRadius: Math.round(Number(v[4] ?? policy.maxCircleRadius)),
      maxRectChunks: Math.round(Number(v[5] ?? policy.maxRectChunks)),
      allowPlayerCreation: Boolean(v[6]),
      allowPlayerPreload: Boolean(v[7]),
      grantStarterItem: Boolean(v[8]),
      mbPerChunk: Number.isFinite(parsedMb) ? Math.max(1.0, Math.min(32.0, parsedMb)) : policy.mbPerChunk,
      defaultLanguage: Number(v[10] ?? 0) === 1 ? "en_US" : "pt_BR",
    };

    const cid = nextCid("policy");
    const replyP = awaitReply(cid, 40);
    pubsub.publish(
      TOPICS.ADMIN_POLICY_UPDATE_REQUESTED,
      { player, patch },
      { source: "ui/admin_ui", correlationId: cid }
    );
    const reply = await replyP;
    if (reply?.policy) {
      safeSendMessage(player, i18n.t("admin.policy.updated", {}, lang));
    } else if (reply?.code) {
      safeSendMessage(
        player,
        i18n.t("msg.error_prefix", { detail: i18n.formatError(reply.code, reply.details, lang) }, lang)
      );
    }
    return false;
  }

  async function runReconcileAction(player, lang) {
    if (!checkAdmin(player, "reconcile", lang)) return;
    const cid = nextCid("recon");
    const replyP = awaitReply(cid, 60);
    pubsub.publish(
      TOPICS.ADMIN_RECONCILE_REQUESTED,
      { player, systemInternal: false },
      { source: "ui/admin_ui", correlationId: cid }
    );
    const reply = await replyP;
    if (reply?.ok) {
      safeSendMessage(
        player,
        i18n.t(
          "admin.reconcile.done",
          {
            verified: reply.verified ?? 0,
            pruned: Array.isArray(reply.prunedOrphans) ? reply.prunedOrphans.length : 0,
            unmanaged: reply.unmanagedEngineAreas ?? 0,
            total: reply.engineTotalCount ?? 0,
          },
          lang
        )
      );
    } else if (reply?.code) {
      safeSendMessage(
        player,
        i18n.t("msg.error_prefix", { detail: i18n.formatError(reply.code, null, lang) }, lang)
      );
    }
  }

  async function runEmergencyPurgeFlow(player, lang, showFormWithRetry) {
    if (!checkAdmin(player, "purge_all", lang)) return true;
    const stats = stateStore.getServerStats();

    // Double confirmation step 1
    const step1 = new MessageFormData()
      .title(i18n.t("admin.purge.step1_title", {}, lang))
      .body(i18n.t("admin.purge.step1_body", { areas: stats.totalAreas, chunks: stats.totalChunks }, lang))
      .button1(i18n.t("common.confirm", {}, lang))
      .button2(i18n.t("common.cancel", {}, lang));
    const r1 = await showFormWithRetry(step1, player);
    if (r1.canceled) return true;
    if (r1.selection !== 0) return false;

    // Double confirmation step 2
    const step2 = new MessageFormData()
      .title(i18n.t("admin.purge.step2_title", {}, lang))
      .body(i18n.t("admin.purge.step2_body", {}, lang))
      .button1(i18n.t("common.confirm", {}, lang))
      .button2(i18n.t("common.cancel", {}, lang));
    const r2 = await showFormWithRetry(step2, player);
    if (r2.canceled) return true;
    if (r2.selection !== 0) return false;

    if (!checkAdmin(player, "purge_all", lang)) return true;
    const cid = nextCid("purge");
    const replyP = awaitReply(cid, 60);
    pubsub.publish(
      TOPICS.ADMIN_PURGE_ALL_REQUESTED,
      { player, confirmed: true },
      { source: "ui/admin_ui", correlationId: cid }
    );
    const reply = await replyP;
    if (reply?.ok) {
      safeSendMessage(
        player,
        i18n.t(
          "admin.purge.done",
          { store: reply.removedStoreCount ?? 0, engine: reply.removedEngineCount ?? 0 },
          lang
        )
      );
    } else if (reply?.code) {
      safeSendMessage(
        player,
        i18n.t("msg.error_prefix", { detail: i18n.formatError(reply.code, null, lang) }, lang)
      );
    }
    return false;
  }

  async function runDiagnosticsFlow(player, lang, showFormWithRetry) {
    if (!checkAdmin(player, "view_diagnostics", lang)) return true;
    const ps = pubsub.getMetrics();
    const mc = mapRenderer.getCacheStats();
    const logStats = logger?.getStats?.() ?? { size: 0, capacity: 0, countsByLevel: { error: 0 } };
    const recentEntries = logger?.getEntries?.({ limit: 5 }) ?? [];
    const recent =
      recentEntries.length > 0
        ? recentEntries.map((e) => `§8[${e.level}] ${e.module}: ${e.message}`).join("\n")
        : `§8${i18n.t("common.none", {}, lang)}`;

    const form = new ActionFormData()
      .title(i18n.t("admin.diag.title", {}, lang))
      .body(
        i18n.t(
          "admin.diag.body",
          {
            queued: ps.queued,
            proc: ps.processedTotal,
            drop: ps.droppedTotal,
            coal: ps.coalescedTotal ?? 0,
            err: ps.errorsTotal,
            cacheEntries: mc.entries,
            cacheMax: mc.maxEntries,
            hits: mc.hits,
            misses: mc.misses,
            demarc: demarcation.getActiveSessionCount(),
            logSize: logStats.size,
            logCap: logStats.capacity,
            logErr: logStats.countsByLevel?.error ?? 0,
            recent,
          },
          lang
        )
      )
      .button(i18n.t("common.back", {}, lang));
    const res = await showFormWithRetry(form, player);
    return Boolean(res?.canceled);
  }

  function dispose() {
    waiters.clear();
    for (const unsub of unsubscribers) {
      try {
        unsub();
      } catch {
        // ignore
      }
    }
    unsubscribers.length = 0;
  }

  if (pubsub) {
    ensureTopic(pubsub, TOPICS.ADMIN_POLICY_UPDATED);
    ensureTopic(pubsub, TOPICS.ADMIN_POLICY_REJECTED);
    ensureTopic(pubsub, TOPICS.ADMIN_RECONCILE_COMPLETED);
    ensureTopic(pubsub, TOPICS.ADMIN_PURGE_ALL_COMPLETED);
    ensureTopic(pubsub, TOPICS.AREA_REMOVED);
    ensureTopic(pubsub, TOPICS.AREA_REMOVE_REJECTED);
    ensureTopic(pubsub, TOPICS.SYSTEM_LIFECYCLE_SHUTDOWN);

    unsubscribers.push(
      pubsub.subscribe(TOPICS.ADMIN_POLICY_UPDATED, onReply, { ownerModule: "ui/admin_ui" }),
      pubsub.subscribe(TOPICS.ADMIN_POLICY_REJECTED, onReply, { ownerModule: "ui/admin_ui" }),
      pubsub.subscribe(TOPICS.ADMIN_RECONCILE_COMPLETED, onReply, { ownerModule: "ui/admin_ui" }),
      pubsub.subscribe(TOPICS.ADMIN_PURGE_ALL_COMPLETED, onReply, { ownerModule: "ui/admin_ui" }),
      pubsub.subscribe(TOPICS.AREA_REMOVED, onReply, { ownerModule: "ui/admin_ui" }),
      pubsub.subscribe(TOPICS.AREA_REMOVE_REJECTED, onReply, { ownerModule: "ui/admin_ui" }),
      pubsub.subscribe(TOPICS.SYSTEM_LIFECYCLE_SHUTDOWN, dispose, { ownerModule: "ui/admin_ui" })
    );
  }

  return Object.freeze({
    runAdminMenu,
    setPlayerUi,
    dispose,
  });
}
