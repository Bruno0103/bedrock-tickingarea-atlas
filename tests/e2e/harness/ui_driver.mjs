/**
 * Semantic Opaque-Box UI Driver & 13x13 Unicode Map Grid Validator.
 *
 * Resilient to benign UI variations (pt_BR <-> en_US, button ordering, § colors, emojis,
 * decorative headers/labels/dividers, ActionFormData <-> MessageFormData confirm dialogs,
 * 1-step vs 2-step preview/confirm screens) while strictly enforcing every Bedrock 26.70
 * behavioral & UX invariant.
 */
import assert from "node:assert/strict";
import { FormCancelationReason, renderRawMessage } from "./sim_controller.mjs";

// ============================================================================
// Text Normalization & RawMessage Flattening
// ============================================================================

export function stripFormatCodes(str) {
  return String(str ?? "")
    .replace(/§[0-9a-gk-oruv]/gi, "")
    .replace(/§./g, "");
}

export function stripAccents(str) {
  return String(str ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

export function normalizeText(str) {
  return stripAccents(stripFormatCodes(str))
    .replace(/\s+/g, " ")
    .toLowerCase()
    .trim();
}

export function flattenText(val, langMap = null) {
  return renderRawMessage(val, langMap);
}

// ============================================================================
// Bilingual (pt_BR + en_US) Semantic Button Matchers
// ============================================================================

export const SEMANTIC_BUTTONS = Object.freeze({
  // Primary Player Navigation
  create_area: [
    /\b(criar|nova|adicionar|create|new|add)\b.*\b(area|ticking|zona|chunk)\b/,
    /^[^\p{L}\p{N}]*(criar|nova area|create area|new area)\b/u,
  ],
  my_areas: [
    /\b(minhas|my|suas|your)\b.*\b(areas|zonas|ticking)\b/,
    /\b(gerenciar|manage)\b.*\b(minhas|my|areas)\b/,
  ],
  view_map: [
    /\b(ver|abrir|visualizar|view|open|show)\b.*\b(mapa|map|atlas)\b/,
    /^[^\p{L}\p{N}]*(mapa|map|atlas|mapa interativo|interactive map)\b/u,
  ],
  admin_panel: [
    /\b(painel|panel|controle|control|menu|opcoes|options)\b.*\b(admin|servidor|server|op)\b/,
    /\b(admin|administracao|admin panel)\b/,
  ],

  // Confirmation / Preview / Flow Actions
  confirm: [
    /\b(confirmar|confirm|criar agora|create now|aplicar|apply|executar|execute|prosseguir|proceed|aceitar|accept|sim|yes)\b/,
  ],
  cancel: [
    /\b(cancelar|cancel|abortar|abort|descartar|discard|recusar|deny|nao|no)\b/,
  ],
  back: [
    /\b(voltar|back|fechar|close|sair|exit|retornar|return|menu principal|main menu)\b/,
  ],
  preview: [
    /\b(pre-?visualizar|previa|preview|visualizar previa|ver previa|testar|simulate)\b/,
  ],
  adjust: [
    /\b(ajustar|editar|modificar|alterar|redimensionar|adjust|edit|modify|change|resize)\b/,
  ],
  remove: [
    /\b(remover|excluir|apagar|deletar|revogar|remove|delete|revoke)\b(?!.*\b(todas|all)\b)/,
  ],
  highlight: [
    /\b(destacar|demarcar|iluminar|mostrar bordas|ativar linhas|desativar linhas|linhas brancas|highlight|show bounds|outline|beacon|white lines)\b/,
  ],
  lines_toggle: [
    /\b(linhas das areas|area lines)\b/,
  ],
  hide_menu: [
    /\b(desativar menu|fechar menu|hide menu|inspect lines)\b/,
  ],
  shift_selection: [
    /\b(deslocar selecao|shift selection)\b/,
  ],
  rename: [
    /\b(renomear|alterar nome|editar nome|re-?tag|rename|preset)\b/,
  ],

  // Admin Panel Actions
  all_areas: [
    /\b(todas|all|global|jogadores|players|listar todas|list all)\b.*\b(areas|zonas|ticking)\b/,
    /\b(areas de jogadores|player areas|all areas|global areas)\b/,
  ],
  revoke_player: [
    /\b(revogar|remover|excluir|revoke|remove|clear)\b.*\b(jogador|player|todas do jogador|player'?s areas)\b/,
  ],
  quotas_policy: [
    /\b(cotas|politica|limites|configuracoes|quotas|policy|limits|settings|ram|budget)\b/,
  ],
  reconcile: [
    /\b(reconciliar|sincronizar|drift|verificar motor|reconcile|sync|verify engine)\b/,
  ],
  purge_all: [
    /\b(purga|purgar|expurgar|emergencia|panico|purge|emergency|panic|wipe|clear all)\b/,
    /\b(remover|excluir|delete|remove)\b.*\b(todas|all)\b/,
  ],
  diagnostics: [
    /\b(diagnostico|telemetria|metricas|logs|saude|diagnostics|telemetry|metrics|health|status)\b/,
  ],
  language: [
    /\b(idioma|linguagem|language|locale|pt_br|en_us|portugues|english)\b/,
  ],
  filter: [
    /\b(filtrar|filtro|filter)\b/,
  ],

  // Map Panning / Navigation Controls
  pan_north: [/\b(norte|north)\b|▲|↑/],
  pan_south: [/\b(sul|south)\b|▼|↓/],
  pan_east: [/\b(leste|east)\b|▶|→/],
  pan_west: [/\b(oeste|west)\b|◀|←/],
  pan_center: [/\b(centralizar|centro|center|recenter)\b|◎|⌖/],
});

export class UiAmbiguityError extends Error {
  constructor(message, matches) {
    super(message);
    this.name = "UiAmbiguityError";
    this.matches = matches;
  }
}

function getFormButtons(descriptor) {
  if (!descriptor) return [];
  if (descriptor.kind === "action") return descriptor.buttons ?? [];
  if (descriptor.kind === "message") return [descriptor.button1, descriptor.button2].filter(Boolean);
  return [];
}

/**
 * Resolves a button inside an ActionFormData or MessageFormData descriptor by semantic key,
 * RegExp, predicate function, or `{ textContains }`.
 */
export function findButton(descriptor, matcherOrKey, options = { strict: false }) {
  const buttons = getFormButtons(descriptor);
  if (buttons.length === 0) return null;

  let matches = [];
  if (typeof matcherOrKey === "string" && SEMANTIC_BUTTONS[matcherOrKey]) {
    const patterns = SEMANTIC_BUTTONS[matcherOrKey];
    for (const btn of buttons) {
      const norm = normalizeText(btn.plainText);
      const raw = stripFormatCodes(btn.text ?? btn.plainText);
      if (patterns.some((re) => re.test(norm) || re.test(raw))) {
        matches.push(btn);
      }
    }
  } else if (matcherOrKey instanceof RegExp) {
    matches = buttons.filter(
      (b) => matcherOrKey.test(normalizeText(b.plainText)) || matcherOrKey.test(b.plainText)
    );
  } else if (typeof matcherOrKey === "function") {
    matches = buttons.filter((b) => matcherOrKey(b));
  } else if (matcherOrKey && typeof matcherOrKey === "object" && matcherOrKey.textContains) {
    const needle = normalizeText(matcherOrKey.textContains);
    matches = buttons.filter((b) => normalizeText(b.plainText).includes(needle));
  } else if (typeof matcherOrKey === "string") {
    const needle = normalizeText(matcherOrKey);
    matches = buttons.filter((b) => normalizeText(b.plainText).includes(needle));
  }

  if (matches.length === 0) return null;
  if (matches.length === 1) return matches[0];
  if (options?.strict) {
    throw new UiAmbiguityError(
      `Ambiguous button matcher "${String(matcherOrKey)}" in "${descriptor.plainTitle}": ${JSON.stringify(matches.map((m) => m.plainText))}`,
      matches
    );
  }
  // Prefer shortest clean label match (usually the canonical action button rather than a verbose area entry)
  return [...matches].sort((a, b) => a.plainText.length - b.plainText.length)[0];
}

export function hasButton(descriptor, matcherOrKey) {
  return findButton(descriptor, matcherOrKey) !== null;
}

// ============================================================================
// Semantic ModalFormData Classifier & Filler (Bedrock 2.0.0 undefined slots!)
// ============================================================================

const MODAL_FIELD_RULES = [
  {
    key: "maxGlobalAreas",
    types: ["slider", "textField"],
    labelRe:
      /(max|limite).*(globai|global|servidor|server|total).*(area|zona)|(max|limite)?.*(area|zona)s?.*(globai|global|servidor|server|total)|(globai|global|server).*(areas)/,
  },
  {
    key: "maxGlobalChunks",
    types: ["slider", "textField"],
    labelRe:
      /(max|limite).*(globai|global|servidor|server|total).*(chunk)|(max|limite)?.*(chunk)s?.*(globai|global|servidor|server|total)|(globai|global|server).*(chunks)/,
  },
  {
    key: "maxAreasPerPlayer",
    types: ["slider", "textField"],
    labelRe: /(area|zona).*(jogador|player)|(jogador|player).*(area|zona)/,
  },
  {
    key: "maxChunksPerPlayer",
    types: ["slider", "textField"],
    labelRe: /(chunk).*(jogador|player)|(jogador|player).*(chunk)/,
  },
  {
    key: "maxCircleRadius",
    types: ["slider", "textField"],
    labelRe: /(max|limite).*(raio|radius)|(raio|radius).*(max|limit)/,
  },
  {
    key: "maxRectChunks",
    types: ["slider", "textField"],
    labelRe:
      /(max|limite).*(retang|rect|area).*(chunk)|(max|limite).*chunk.*(retang|rect|area)|rect.*chunk|chunk.*rect/,
  },
  {
    key: "allowPlayerPreload",
    types: ["toggle"],
    labelRe:
      /(permitir|allow|jogador|player).*(preload|pre-?carreg)|(preload|pre-?carreg).*(jogador|player|permit|allow)/,
  },
  {
    key: "giveStarterItem",
    types: ["toggle"],
    labelRe: /(item inicial|starter|entregar|give.*item|boas-?vindas|join)/,
  },
  {
    key: "allowPlayerCreation",
    types: ["toggle"],
    labelRe:
      /(permitir|allow)(?!.*(preload|pre-?carreg|starter|item inicial|give.*item|dar item|entregar item)).*(cria|creat|player|jogador)/,
  },
  {
    key: "estimatedMbPerChunk",
    types: ["slider", "textField"],
    labelRe: /(mb|ram).*(chunk)|estimat/,
  },
  {
    key: "preload",
    types: ["toggle"],
    labelRe: /preload|pre-?carreg|inicializa|boot/,
  },
  {
    key: "displayName",
    types: ["textField"],
    labelRe: /nome|name|titulo|title|rotulo|label|identific/,
  },
  {
    key: "shape",
    types: ["dropdown", "toggle"],
    labelRe: /forma|shape|tipo|type|modo|mode|geometria/,
    optionsRe: /retang|rect|circul|circle/,
  },
  {
    key: "preset",
    types: ["dropdown"],
    labelRe: /preset|uso|usage|perfil|profile|categoria|category|finalidade|purpose/,
    optionsRe: /afk|farm|redstone|trabalho|work|reset/,
  },
  {
    key: "radius",
    types: ["slider", "textField", "dropdown"],
    labelRe: /raio|radius/,
  },
  {
    key: "width",
    types: ["slider", "textField", "dropdown"],
    labelRe: /largura|width|\bx\b|colunas|cols/,
  },
  {
    key: "depth",
    types: ["slider", "textField", "dropdown"],
    labelRe: /profundidade|comprimento|depth|height|\bz\b|linhas|rows/,
  },
  {
    key: "size",
    types: ["slider", "dropdown", "textField"],
    labelRe: /tamanho|size|chunks|area/,
  },
  {
    key: "locale",
    types: ["dropdown"],
    labelRe: /idioma|language|locale/,
    optionsRe: /pt_br|en_us|portugues|english/,
  },
  {
    key: "filterDimension",
    types: ["dropdown"],
    labelRe: /dimensao|dimension|mundo|world/,
    optionsRe: /overworld|nether|the_end|superficie/,
  },
  {
    key: "filterOwner",
    types: ["dropdown", "textField"],
    labelRe: /jogador|player|dono|owner|filtro|filter/,
  },
];

export function classifyModalControl(ctrl) {
  if (!ctrl || ctrl.decorative) return null;
  const normLabel = normalizeText(ctrl.plainLabel ?? ctrl.label ?? "");
  const normOpts = (ctrl.plainOptions ?? []).map(normalizeText).join(" | ");

  for (const rule of MODAL_FIELD_RULES) {
    if (!rule.types.includes(ctrl.type)) continue;
    if (rule.labelRe && rule.labelRe.test(normLabel)) return rule.key;
    if (rule.optionsRe && normOpts && rule.optionsRe.test(normOpts)) return rule.key;
  }
  return null;
}

const SEMANTIC_OPTION_MATCHERS = {
  rect: /retang|rect|box|quadrad|caixa|w\s*[x×]\s*d/,
  circle: /circul|circle|raio|radius/,
  afk_farm: /afk|farm/,
  redstone: /redstone/,
  work: /trabalho|work|base/,
  reset: /reset|interac/,
  pt_BR: /pt_br|portugues|brasil/,
  en_US: /en_us|english|ingles/,
  overworld: /overworld|superficie/,
  "minecraft:overworld": /overworld|superficie/,
  nether: /nether/,
  "minecraft:nether": /nether/,
  the_end: /the_end|end|fim/,
  "minecraft:the_end": /the_end|end|fim/,
  all: /todos|todas|all/,
};

function defaultControlValue(ctrl) {
  if (ctrl.type === "dropdown") return ctrl.defaultValueIndex ?? 0;
  return ctrl.defaultValue;
}

function coerceControlValue(ctrl, val, rawMode = false) {
  if (rawMode && ctrl.type !== "dropdown") {
    if (ctrl.type === "textField") return String(val);
    return val;
  }
  if (ctrl.type === "textField") return String(val);
  if (ctrl.type === "toggle") {
    if (typeof val === "boolean") return val;
    const normLabel = normalizeText(ctrl.plainLabel ?? "");
    if (val === "circle") return /circul|circle/.test(normLabel);
    if (val === "rect") return !/circul|circle/.test(normLabel);
    return Boolean(val);
  }
  if (ctrl.type === "slider") {
    const num = Number(val);
    return Number.isFinite(num) ? num : ctrl.defaultValue;
  }
  if (ctrl.type === "dropdown") {
    if (typeof val === "number" && Number.isInteger(val)) return val;
    const opts = (ctrl.plainOptions ?? []).map(normalizeText);
    const keyRe = SEMANTIC_OPTION_MATCHERS[String(val)];
    if (keyRe) {
      const idx = opts.findIndex((o) => keyRe.test(o));
      if (idx !== -1) return idx;
    }
    const needle = normalizeText(String(val));
    const exactIdx = opts.findIndex((o) => o === needle);
    if (exactIdx !== -1) return exactIdx;
    const partialIdx = opts.findIndex((o) => o.includes(needle));
    if (partialIdx !== -1) return partialIdx;
    return ctrl.defaultValueIndex ?? 0;
  }
  return val;
}

/**
 * Fills a ModalFormData descriptor semantically while strictly honoring Bedrock 2.0.0
 * `undefined` slots for every `.header()`, `.label()`, and `.divider()` element.
 */
export function fillModalForm(descriptor, intent = {}, options = { strictMatchedKeys: false }) {
  if (!descriptor || descriptor.kind !== "modal") {
    throw new Error(`Expected ModalFormData, got ${descriptor?.kind} ("${descriptor?.plainTitle}")`);
  }
  const matchedIntentKeys = new Set();
  const rawMode = Boolean(intent.__rawMode);

  const formValues = descriptor.controls.map((ctrl) => {
    // Bedrock 2.0.0 invariant: decorative controls MUST map to undefined
    if (
      ctrl.decorative ||
      ctrl.type === "header" ||
      ctrl.type === "label" ||
      ctrl.type === "divider"
    ) {
      return undefined;
    }

    // Explicit __byLabel override support
    if (Array.isArray(intent.__byLabel)) {
      const normLabel = normalizeText(ctrl.plainLabel ?? "");
      for (const entry of intent.__byLabel) {
        if (entry.match.test(normLabel) || entry.match.test(ctrl.plainLabel ?? "")) {
          return coerceControlValue(ctrl, entry.value, rawMode);
        }
      }
    }

    const semanticKey = classifyModalControl(ctrl);
    if (
      semanticKey &&
      Object.prototype.hasOwnProperty.call(intent, semanticKey) &&
      intent[semanticKey] !== undefined
    ) {
      matchedIntentKeys.add(semanticKey);
      return coerceControlValue(ctrl, intent[semanticKey], rawMode);
    }

    // Support `targetPlayer` alias for `filterOwner`
    if (semanticKey === "filterOwner" && intent.targetPlayer !== undefined) {
      matchedIntentKeys.add("targetPlayer");
      return coerceControlValue(ctrl, intent.targetPlayer, rawMode);
    }

    return defaultControlValue(ctrl);
  });

  if (options?.strictMatchedKeys) {
    for (const k of Object.keys(intent)) {
      if (!k.startsWith("__") && intent[k] !== undefined && !matchedIntentKeys.has(k)) {
        throw new Error(
          `Modal "${descriptor.plainTitle}" had no control matching intent key "${k}". Controls: ${JSON.stringify(descriptor.controls.map((c) => ({ slot: c.slotIndex, type: c.type, label: c.plainLabel })))}`
        );
      }
    }
  }

  return { canceled: false, formValues, matchedIntentKeys: [...matchedIntentKeys] };
}

/**
 * Responds to either an ActionFormData or MessageFormData confirmation dialog seamlessly.
 */
export function respondConfirm(descriptor, accept = true) {
  const key = accept ? "confirm" : "cancel";
  if (descriptor.kind === "message") {
    const hit = findButton(descriptor, key);
    if (hit) return { canceled: false, selection: hit.index };
    const opposite = findButton(descriptor, accept ? "cancel" : "confirm");
    if (opposite) return { canceled: false, selection: opposite.index === 0 ? 1 : 0 };
    throw new Error(
      `Cannot resolve MessageFormData ${key} button in "${descriptor.plainTitle}": ${JSON.stringify([descriptor.button1?.plainText, descriptor.button2?.plainText])}`
    );
  }
  if (descriptor.kind === "action") {
    const hit = findButton(descriptor, key);
    if (hit) return { canceled: false, selection: hit.index };
    if (!accept) {
      const back = findButton(descriptor, "back");
      if (back) return { canceled: false, selection: back.index };
      return { canceled: true, cancelationReason: FormCancelationReason.UserClosed };
    }
    throw new Error(
      `Cannot resolve ActionFormData confirm button in "${descriptor.plainTitle}": ${JSON.stringify(descriptor.buttons.map((b) => b.plainText))}`
    );
  }
  throw new Error(`Expected confirm dialog (action or message), got ${descriptor?.kind}`);
}

// ============================================================================
// 13x13 Uniform-Width Unicode Map Grid Parser & Validator
// ============================================================================

const GRID_GLYPHS_ONLY_RE = /^[█▓▒░]+$/;
const HAS_GRID_GLYPH_RE = /[█▓▒░]/;
const CELL_TOKEN_RE = /((?:§[0-9a-gk-oruv])*)([█▓▒░])/gi;

/**
 * Extracts and validates the uniform-width Unicode Block Element grid from an ActionFormData descriptor.
 */
export function parseMapGrid(descriptor) {
  const lines = [];
  if (descriptor?.body) {
    lines.push(...String(descriptor.body).split(/\r?\n/));
  }
  if (Array.isArray(descriptor?.elements)) {
    for (const el of descriptor.elements) {
      if ((el.type === "label" || el.type === "header") && el.text) {
        lines.push(...String(el.text).split(/\r?\n/));
      }
    }
  }

  // Locate longest contiguous block of pure uniform-width block-element rows (length >= 5)
  let bestStart = -1;
  let bestLen = 0;
  let curStart = -1;
  let curLen = 0;
  let hasIllegalInlineSpaces = false;

  for (let i = 0; i < lines.length; i++) {
    const stripped = stripFormatCodes(lines[i]);
    if (stripped.length >= 5 && GRID_GLYPHS_ONLY_RE.test(stripped)) {
      if (curStart === -1) curStart = i;
      curLen++;
      if (curLen > bestLen) {
        bestStart = curStart;
        bestLen = curLen;
      }
    } else {
      // Detect corrupted grid rows (e.g. "§a██████X██████", "§a█████ ███████",
      // "§2█ █ █ █ █ █ █ █ █ █ █ █ █", "§a███X█Y███") without falsely rejecting valid
      // single-line 5–6 item legends (e.g. "§f█ Você  §a▓ Sua  §c▒ Outro  §b▓ Prévia  §8░ N/C")
      const blockCount = (stripped.match(/[█▓▒░]/g) ?? []).length;
      if (blockCount >= 5) {
        const compactLen = stripped.replace(/\s+/g, "").length;
        const hasSpacedGridRun = /(?:[█▓▒░]\s+){4,}[█▓▒░]/.test(stripped);
        const hasDenseBlockMix = /[█▓▒░]{2,}/.test(stripped) && blockCount * 2 >= compactLen;
        const hasAlternatingJunk = /(?:[█▓▒░][^\s█▓▒░]){4,}[█▓▒░]/.test(stripped);
        if (hasSpacedGridRun || hasDenseBlockMix || hasAlternatingJunk) {
          hasIllegalInlineSpaces = true;
        }
      }
      curStart = -1;
      curLen = 0;
    }
  }

  const rawGridLines = bestStart !== -1 ? lines.slice(bestStart, bestStart + bestLen) : [];
  const nonGridLines =
    bestStart !== -1
      ? [...lines.slice(0, bestStart), ...lines.slice(bestStart + bestLen)]
      : [...lines];

  const cells = [];
  const distinctColors = new Set();
  const distinctGlyphs = new Set();
  let hasFormatCodes = false;

  for (const rawLine of rawGridLines) {
    if (/§[0-9a-gk-oruv]/i.test(rawLine)) hasFormatCodes = true;
    const rowCells = [];
    let activeColor = null;
    let m;
    CELL_TOKEN_RE.lastIndex = 0;
    while ((m = CELL_TOKEN_RE.exec(rawLine)) !== null) {
      const codes = m[1];
      const glyph = m[2];
      if (codes) {
        const lastCodeMatch = codes.match(/§[0-9a-gk-oruv]/gi);
        if (lastCodeMatch && lastCodeMatch.length > 0) {
          activeColor = lastCodeMatch[lastCodeMatch.length - 1].toLowerCase();
        }
      }
      if (activeColor) distinctColors.add(activeColor);
      distinctGlyphs.add(glyph);
      rowCells.push({ glyph, color: activeColor, raw: m[0] });
    }
    cells.push(rowCells);
  }

  const rows = cells.length;
  const cols = rows > 0 ? cells[0].length : 0;
  const uniformWidth = rows > 0 && cells.every((r) => r.length === cols);

  const nonGridText = [descriptor?.title ?? "", ...nonGridLines].join("\n");
  const plainNonGridText = stripFormatCodes(nonGridText);
  const normNonGrid = normalizeText(nonGridText);

  let maxNonGridLineLength = 0;
  for (const l of nonGridLines) {
    const plain = stripFormatCodes(l);
    if (plain.length > maxNonGridLineLength) maxNonGridLineLength = plain.length;
  }

  // Bilingual legend token detection (require >= 2 distinct legend concepts)
  const legendMatches = [
    /\b(jogador|player|voce|you)\b/.test(normNonGrid),
    /\b(sua|own|minha|ativa|active|area)\b/.test(normNonGrid),
    /\b(outro|other|terceiro)\b|\bother player\b/.test(normNonGrid),
    /\b(previa|preview|selecao|candidate)\b/.test(normNonGrid),
    /\b(nao carregado|unloaded|vazio|void)\b/.test(normNonGrid),
    HAS_GRID_GLYPH_RE.test(plainNonGridText),
  ].filter(Boolean).length;

  const hasCoordsOrDimension =
    /(overworld|nether|the_end|fim|superficie|chunk|-?\d+\s*,\s*-?\d+|x[:=]?\s*-?\d+)/i.test(
      normNonGrid
    );

  return {
    found: rows > 0 && cols > 0,
    rows,
    cols,
    uniformWidth,
    hasFormatCodes,
    hasIllegalInlineSpaces,
    cells,
    rawGridLines,
    nonGridText,
    plainNonGridText,
    maxNonGridLineLength,
    hasLegend: legendMatches >= 2,
    hasCoordsOrDimension,
    distinctColors,
    distinctGlyphs,
  };
}

/**
 * Computes cell-by-cell differences between two ParsedMapGrid objects.
 */
export function diffMapGrids(before, after) {
  const changedCells = [];
  const rows = Math.min(before.rows, after.rows);
  const cols = Math.min(before.cols, after.cols);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const a = before.cells[r][c];
      const b = after.cells[r][c];
      if (a.glyph !== b.glyph || a.color !== b.color) {
        changedCells.push({ row: r, col: c, before: a, after: b });
      }
    }
  }
  return { changedCells };
}

/**
 * Strictly asserts all 13x13 uniform-width Unicode map grid invariants for Galaxy A03s 720p screens.
 */
export function assertValidMapGrid(descriptor, expectations = {}) {
  const parsed = parseMapGrid(descriptor);
  const expectedSize = expectations.size ?? 13;

  assert.strictEqual(
    parsed.hasIllegalInlineSpaces,
    false,
    `Non-uniform width glyph or inline space detected inside map grid of "${descriptor?.plainTitle}"`
  );
  assert.strictEqual(
    parsed.found,
    true,
    `Expected Unicode block map grid in "${descriptor?.plainTitle}", body:\n${descriptor?.plainBody}`
  );
  assert.strictEqual(
    parsed.rows,
    expectedSize,
    `Expected ${expectedSize} map rows, got ${parsed.rows}`
  );
  assert.strictEqual(
    parsed.cols,
    expectedSize,
    `Expected ${expectedSize} map columns, got ${parsed.cols}`
  );
  assert.strictEqual(parsed.uniformWidth, true, "Map grid rows do not have uniform column width");
  assert.strictEqual(
    parsed.hasFormatCodes,
    true,
    "Map grid must contain Bedrock § color formatting codes"
  );
  assert.ok(parsed.cols <= 15, `Map width ${parsed.cols} exceeds 720p mobile safety cap`);

  // Check for unbroken ultra-long tokens in non-grid text that would overflow 720p screens
  for (const token of parsed.plainNonGridText.split(/\s+/)) {
    if (!token) continue;
    assert.ok(
      token.length <= 48,
      `Unbroken non-grid token "${token.slice(0, 30)}..." (${token.length} chars) risks 720p overflow`
    );
  }

  if (expectations.requireLegend !== false) {
    assert.strictEqual(
      parsed.hasLegend,
      true,
      `Map screen "${descriptor?.plainTitle}" missing readable legend. Text:\n${parsed.plainNonGridText}`
    );
  }
  if (expectations.requireCoords !== false) {
    assert.strictEqual(
      parsed.hasCoordsOrDimension,
      true,
      `Map screen "${descriptor?.plainTitle}" missing chunk coordinates or dimension context`
    );
  }
  if (expectations.expectAtLeastDistinctColors) {
    assert.ok(
      parsed.distinctColors.size >= expectations.expectAtLeastDistinctColors,
      `Expected >= ${expectations.expectAtLeastDistinctColors} distinct § colors on map, got ${parsed.distinctColors.size} (${[...parsed.distinctColors].join(", ")})`
    );
  }
  if (expectations.expectCenterDistinct) {
    const mid = Math.floor(expectedSize / 2);
    const center = parsed.cells[mid][mid];
    let differsFromAnyNeighbor = false;
    for (let r = 0; r < expectedSize; r++) {
      for (let c = 0; c < expectedSize; c++) {
        if (r === mid && c === mid) continue;
        const cell = parsed.cells[r][c];
        if (cell.glyph !== center.glyph || cell.color !== center.color) {
          differsFromAnyNeighbor = true;
          break;
        }
      }
      if (differsFromAnyNeighbor) break;
    }
    assert.strictEqual(
      differsFromAnyNeighbor,
      true,
      "Expected player center cell [6][6] to be visually distinct on map"
    );
  }
  if (expectations.diffFrom) {
    const { changedCells } = diffMapGrids(expectations.diffFrom, parsed);
    const minChanged = expectations.minChangedCells ?? 1;
    assert.ok(
      changedCells.length >= minChanged,
      `Expected >= ${minChanged} changed map cells compared to baseline, got ${changedCells.length}`
    );
  }

  return parsed;
}

// ============================================================================
// Low-Level & High-Level Interactive Flow Drivers
// ============================================================================

/**
 * Collects all observable text feedback delivered to a player (chat + actionBar + recent form bodies).
 */
export function getPlayerFeedback(sim, player, sinceTick = 0) {
  const msgs = player.messages.filter((m) => m.tick >= sinceTick).map((m) => m.text);
  const bars = player.actionBarLog.filter((b) => b.tick >= sinceTick).map((b) => b.text);
  const forms = sim
    .getFormHistory()
    .filter((f) => f.playerId === player.id && f.tick >= sinceTick && f.descriptor)
    .map((f) => `${f.descriptor.plainTitle} ${f.descriptor.plainBody ?? ""}`);
  const combined = [...msgs, ...bars, ...forms].join("\n");
  return {
    messages: msgs,
    actionBars: bars,
    forms,
    combined,
    normalized: normalizeText(combined),
  };
}

/**
 * Enables deferred interactive stepping for `player` so tests can inspect every presented form
 * mid-flow before choosing the next action.
 */
function ensureDeferredMode(sim, player) {
  sim.setFormResponder(player.id, () => ({ defer: true }));
}

export async function waitForForm(sim, player, { maxTicks = 40 } = {}) {
  for (let i = 0; i <= maxTicks; i++) {
    const pending = sim.getPendingForm(player.id);
    if (pending) return pending;
    await sim.tick(1);
  }
  const feedback = getPlayerFeedback(sim, player);
  throw new Error(
    `Timed out waiting for UI form for player "${player.name}" after ${maxTicks} ticks.\nMessages: ${JSON.stringify(feedback.messages)}\nActionBars: ${JSON.stringify(feedback.actionBars)}\nCommands: ${JSON.stringify(sim.getCommandLog().slice(-5))}`
  );
}

export async function openAtlasWithItem(sim, player, itemTypeId = "ta:control_atlas") {
  ensureDeferredMode(sim, player);
  sim.useItem(player, itemTypeId);
  return waitForForm(sim, player);
}

export async function openAtlasWithCommand(sim, player, commandName = "ta:atlas", args = []) {
  ensureDeferredMode(sim, player);
  sim.invokeCustomCommand(player, commandName, args);
  return waitForForm(sim, player);
}

export async function openMainMenu(sim, player, { via = "item" } = {}) {
  return via === "command"
    ? openAtlasWithCommand(sim, player)
    : openAtlasWithItem(sim, player);
}

export async function submitAction(sim, player, descriptor, matcherOrKey, opts = {}) {
  const btn = findButton(descriptor, matcherOrKey, opts);
  if (!btn) {
    throw new Error(
      `Could not find button "${String(matcherOrKey)}" in "${descriptor.plainTitle}". Available buttons: ${JSON.stringify(getFormButtons(descriptor).map((b) => b.plainText))}`
    );
  }
  sim.resolvePendingForm(player.id, { selection: btn.index });
  await sim.tick(opts.ticksAfter ?? 2);
  return btn;
}

export async function submitModal(sim, player, descriptor, intent = {}, opts = {}) {
  const filled = fillModalForm(descriptor, intent, opts);
  sim.resolvePendingForm(player.id, { formValues: filled.formValues });
  await sim.tick(opts.ticksAfter ?? 3);
  return filled;
}

export async function submitConfirm(sim, player, descriptor, accept = true, opts = {}) {
  const resp = respondConfirm(descriptor, accept);
  sim.resolvePendingForm(player.id, resp);
  await sim.tick(opts.ticksAfter ?? 3);
  return resp;
}

export async function dismissForm(sim, player, reason = FormCancelationReason.UserClosed) {
  if (sim.getPendingForm(player.id)) {
    sim.resolvePendingForm(player.id, { canceled: true, cancelationReason: reason });
    await sim.tick(2);
  }
}

/**
 * High-level opaque-box Area Creation Flow supporting:
 * - Item or `/ta:atlas` entrypoint
 * - Modal parameter filling (shape, preset, width/depth/radius/size, displayName, preload, __rawMode)
 * - `onPreview(ctx)` mid-flow inspection hook BEFORE Confirm!
 * - `action: "confirm" | "cancel" | "adjust_then_confirm" | "timeout_preview" | "dismiss"`
 * - Transparently handles both 1-step (Preview+Confirm) and 2-step (Preview -> Confirm dialog) UX.
 */
export async function createAreaFlow(sim, player, opts = {}) {
  const via = opts.via ?? "item";
  const action = opts.action ?? "confirm";
  const forms = [];

  const mainMenu = await openMainMenu(sim, player, { via });
  forms.push(mainMenu);

  await submitAction(sim, player, mainMenu, "create_area");
  let nextForm = null;
  for (let i = 0; i < 20; i++) {
    nextForm = sim.getPendingForm(player.id);
    if (nextForm) break;
    await sim.tick(1);
  }
  if (!nextForm) {
    return { forms, previewForm: null, rejectedEarly: true };
  }
  forms.push(nextForm);

  // If addon shows an intermediate shape/preset menu before modal, step through it seamlessly
  if (nextForm.kind === "action") {
    const shapeHint = opts.shape === "circle" ? /circul|circle/i : /retang|rect/i;
    const shapeBtn = findButton(nextForm, shapeHint) ?? findButton(nextForm, "create_area");
    if (shapeBtn) {
      sim.resolvePendingForm(player.id, { selection: shapeBtn.index });
      await sim.tick(2);
      nextForm = await waitForForm(sim, player);
      forms.push(nextForm);
    }
  }

  if (nextForm.kind === "modal") {
    const intent = {
      displayName: opts.name ?? opts.displayName,
      shape: opts.shape,
      radius: opts.radius,
      width: opts.width,
      depth: opts.depth,
      size: opts.size,
      preset: opts.preset,
      preload: opts.preload,
      __rawMode: opts.__rawMode,
      __byLabel: opts.__byLabel,
    };
    await submitModal(sim, player, nextForm, intent);
  }

  // Wait for preview screen (or rejection message if validation rejected before preview)
  let previewForm = null;
  for (let i = 0; i < 35; i++) {
    previewForm = sim.getPendingForm(player.id);
    if (previewForm) break;
    await sim.tick(1);
  }

  if (!previewForm) {
    // Rejected before preview (e.g., quota or validation failure)
    return { forms, previewForm: null, rejectedEarly: true };
  }
  forms.push(previewForm);

  // Let preview particles fire at least one burst before calling onPreview
  await sim.tick(opts.previewInspectTicks ?? 12);

  if (typeof opts.onPreview === "function") {
    await opts.onPreview({
      sim,
      player,
      previewForm,
      parsedMap: parseMapGrid(previewForm),
    });
  }

  if (action === "timeout_preview") {
    // Dismiss preview screen (or keep open) and let TTL expire
    await dismissForm(sim, player);
    return { forms, previewForm, rejectedEarly: false };
  }

  if (action === "dismiss") {
    await dismissForm(sim, player);
    return { forms, previewForm, rejectedEarly: false };
  }

  if (action === "cancel") {
    await submitConfirm(sim, player, previewForm, false);
    return { forms, previewForm, rejectedEarly: false };
  }

  if (action === "adjust_then_confirm") {
    await submitAction(sim, player, previewForm, "adjust");
    const adjustModal = await waitForForm(sim, player);
    forms.push(adjustModal);
    await submitModal(sim, player, adjustModal, opts.adjustIntent ?? {});
    const updatedPreview = await waitForForm(sim, player);
    forms.push(updatedPreview);
    await sim.tick(12);
    if (typeof opts.onAdjustedPreview === "function") {
      await opts.onAdjustedPreview({
        sim,
        player,
        previewForm: updatedPreview,
        parsedMap: parseMapGrid(updatedPreview),
      });
    }
    await submitConfirm(sim, player, updatedPreview, true);
    // Handle optional 2nd confirmation step
    await sim.tick(2);
    const secondConfirm = sim.getPendingForm(player.id);
    if (secondConfirm && hasButton(secondConfirm, "confirm")) {
      forms.push(secondConfirm);
      await submitConfirm(sim, player, secondConfirm, true);
    }
    return { forms, previewForm: updatedPreview, rejectedEarly: false };
  }

  // Default action === "confirm"
  await submitConfirm(sim, player, previewForm, true);
  await sim.tick(2);
  // Handle optional 2nd confirmation dialog if addon separates Preview -> Confirm
  const maybeConfirm = sim.getPendingForm(player.id);
  if (maybeConfirm && (maybeConfirm.kind === "message" || hasButton(maybeConfirm, "confirm"))) {
    forms.push(maybeConfirm);
    await submitConfirm(sim, player, maybeConfirm, true);
  }
  await sim.tick(4);
  // Close any informational summary dialog cleanly
  if (sim.getPendingForm(player.id)) {
    await dismissForm(sim, player);
  }

  return { forms, previewForm, rejectedEarly: false };
}

export async function openMapFlow(sim, player, { via = "item", closeAfter = true } = {}) {
  const mainMenu = await openMainMenu(sim, player, { via });
  await submitAction(sim, player, mainMenu, "view_map");
  // Wait cooperatively for runJob map scan to complete and present ActionFormData
  const mapForm = await waitForForm(sim, player, { maxTicks: 60 });
  const parsed = parseMapGrid(mapForm);
  if (closeAfter) {
    await dismissForm(sim, player);
  }
  return { mainMenu, mapForm, parsed };
}

export async function listMyAreasFlow(sim, player, { via = "item", closeAfter = true } = {}) {
  const mainMenu = await openMainMenu(sim, player, { via });
  await submitAction(sim, player, mainMenu, "my_areas");
  const listForm = await waitForForm(sim, player);
  if (closeAfter) {
    await dismissForm(sim, player);
  }
  return { mainMenu, listForm };
}

export async function removeAreaFlow(sim, player, areaDisplayName, { confirm = true, via = "item" } = {}) {
  const { listForm } = await listMyAreasFlow(sim, player, { via, closeAfter: false });
  await submitAction(sim, player, listForm, { textContains: areaDisplayName });
  const detailForm = await waitForForm(sim, player);
  await submitAction(sim, player, detailForm, "remove");
  const confirmForm = await waitForForm(sim, player);
  await submitConfirm(sim, player, confirmForm, confirm);
  await sim.tick(4);
  if (sim.getPendingForm(player.id)) await dismissForm(sim, player);
  return { listForm, detailForm, confirmForm };
}

export async function renameAreaFlow(sim, player, areaDisplayName, { newName, newPreset, via = "item" } = {}) {
  const { listForm } = await listMyAreasFlow(sim, player, { via, closeAfter: false });
  await submitAction(sim, player, listForm, { textContains: areaDisplayName });
  const detailForm = await waitForForm(sim, player);
  await submitAction(sim, player, detailForm, "rename");
  const modal = await waitForForm(sim, player);
  await submitModal(sim, player, modal, { displayName: newName, preset: newPreset });
  await sim.tick(4);
  if (sim.getPendingForm(player.id)) await dismissForm(sim, player);
  return { listForm, detailForm, modal };
}

export async function highlightAreaFlow(sim, player, areaDisplayName, { via = "item" } = {}) {
  const { listForm } = await listMyAreasFlow(sim, player, { via, closeAfter: false });
  await submitAction(sim, player, listForm, { textContains: areaDisplayName });
  const detailForm = await waitForForm(sim, player);
  await submitAction(sim, player, detailForm, "highlight");
  await sim.tick(12);
  if (sim.getPendingForm(player.id)) await dismissForm(sim, player);
  return { listForm, detailForm };
}

export async function openAdminPanelFlow(sim, admin, { via = "item", closeAfter = false } = {}) {
  const mainMenu = await openMainMenu(sim, admin, { via });
  await submitAction(sim, admin, mainMenu, "admin_panel");
  const adminForm = await waitForForm(sim, admin);
  if (closeAfter) await dismissForm(sim, admin);
  return { mainMenu, adminForm };
}

export async function adminUpdatePolicyFlow(sim, admin, patch = {}, { beforeSubmit } = {}) {
  const { adminForm } = await openAdminPanelFlow(sim, admin);
  await submitAction(sim, admin, adminForm, "quotas_policy");
  const modal = await waitForForm(sim, admin);
  if (typeof beforeSubmit === "function") {
    await beforeSubmit({ sim, admin, modal });
  }
  await submitModal(sim, admin, modal, patch);
  await sim.tick(4);
  if (sim.getPendingForm(admin.id)) await dismissForm(sim, admin);
  return { adminForm, modal };
}

export async function adminRevokeAreaFlow(sim, admin, areaDisplayName, { confirm = true } = {}) {
  const { adminForm } = await openAdminPanelFlow(sim, admin);
  await submitAction(sim, admin, adminForm, "all_areas");
  const allAreasForm = await waitForForm(sim, admin);
  await submitAction(sim, admin, allAreasForm, { textContains: areaDisplayName });
  const detailForm = await waitForForm(sim, admin);
  await submitAction(sim, admin, detailForm, "remove");
  const confirmForm = await waitForForm(sim, admin);
  await submitConfirm(sim, admin, confirmForm, confirm);
  await sim.tick(4);
  if (sim.getPendingForm(admin.id)) await dismissForm(sim, admin);
  return { adminForm, allAreasForm, detailForm, confirmForm };
}

export async function adminReconcileFlow(sim, admin) {
  const { adminForm } = await openAdminPanelFlow(sim, admin);
  await submitAction(sim, admin, adminForm, "reconcile");
  await sim.tick(6);
  const resultForm = sim.getPendingForm(admin.id);
  if (resultForm) await dismissForm(sim, admin);
  return { adminForm, resultForm };
}

export async function adminPurgeAllFlow(sim, admin, { confirmFirst = true, confirmSecond = true } = {}) {
  const { adminForm } = await openAdminPanelFlow(sim, admin);
  await submitAction(sim, admin, adminForm, "purge_all");
  const confirm1 = await waitForForm(sim, admin);
  await submitConfirm(sim, admin, confirm1, confirmFirst);
  let confirm2 = null;
  if (confirmFirst) {
    await sim.tick(2);
    const maybeSecond = sim.getPendingForm(admin.id);
    if (maybeSecond && (maybeSecond.kind === "message" || hasButton(maybeSecond, "confirm"))) {
      confirm2 = maybeSecond;
      await submitConfirm(sim, admin, confirm2, confirmSecond);
    }
  }
  await sim.tick(6);
  if (sim.getPendingForm(admin.id)) await dismissForm(sim, admin);
  return { adminForm, confirm1, confirm2 };
}

export async function adminDiagnosticsFlow(sim, admin) {
  const { adminForm } = await openAdminPanelFlow(sim, admin);
  await submitAction(sim, admin, adminForm, "diagnostics");
  const diagForm = await waitForForm(sim, admin);
  await dismissForm(sim, admin);
  return { adminForm, diagForm };
}

export async function switchLocaleFlow(sim, player, targetLocale = "en_US") {
  const mainMenu = await openMainMenu(sim, player);
  const langBtn = findButton(mainMenu, "language");
  if (!langBtn) {
    await dismissForm(sim, player);
    return { switched: false, mainMenu };
  }
  sim.resolvePendingForm(player.id, { selection: langBtn.index });
  await sim.tick(2);
  const next = sim.getPendingForm(player.id);
  if (next?.kind === "modal") {
    await submitModal(sim, player, next, { locale: targetLocale });
  } else if (next?.kind === "action") {
    const pick = findButton(
      next,
      targetLocale === "en_US" ? /en_us|english|ingles/i : /pt_br|portugues|brasil/i
    );
    if (pick) {
      sim.resolvePendingForm(player.id, { selection: pick.index });
      await sim.tick(2);
    } else {
      await dismissForm(sim, player);
    }
  }
  await sim.tick(2);
  if (sim.getPendingForm(player.id)) await dismissForm(sim, player);
  return { switched: true, mainMenu };
}
