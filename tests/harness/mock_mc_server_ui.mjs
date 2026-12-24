/**
 * Lightweight `@minecraft/server-ui` 2.0.0 Unit Test Simulator.
 * Supports ActionFormData, ModalFormData (2.0.0 options-object signatures &
 * layout-item undefined slots), MessageFormData, FormCancelationReason, and uiManager.
 */

export const FormCancelationReason = Object.freeze({
  UserClosed: "UserClosed",
  UserBusy: "UserBusy",
});

/** @type {Array<{ playerId: string | null, response: object }>} */
const responseQueue = [];
/** @type {Array<{ type: string, playerId: string | null, form: object }>} */
const shownForms = [];
/** @type {Array<string>} */
const closedFormPlayers = [];

function dequeueResponse(playerId) {
  if (playerId) {
    const idx = responseQueue.findIndex((item) => item.playerId === playerId);
    if (idx >= 0) {
      return responseQueue.splice(idx, 1)[0].response;
    }
  }
  const anyIdx = responseQueue.findIndex((item) => item.playerId === null);
  if (anyIdx >= 0) {
    return responseQueue.splice(anyIdx, 1)[0].response;
  }
  return {
    canceled: true,
    cancelationReason: FormCancelationReason.UserClosed,
  };
}

export class ActionFormData {
  constructor() {
    this._title = "";
    this._body = "";
    this._buttons = [];
    this._layout = [];
  }

  title(text) {
    this._title = text;
    return this;
  }

  body(text) {
    this._body = text;
    return this;
  }

  button(text, iconPath) {
    this._buttons.push({ text, iconPath: iconPath ?? null });
    this._layout.push({ kind: "button", text, iconPath: iconPath ?? null });
    return this;
  }

  divider() {
    this._layout.push({ kind: "divider" });
    return this;
  }

  header(text) {
    this._layout.push({ kind: "header", text });
    return this;
  }

  label(text) {
    this._layout.push({ kind: "label", text });
    return this;
  }

  async show(player) {
    const playerId = player?.id ?? null;
    shownForms.push({
      type: "ActionFormData",
      playerId,
      form: {
        title: this._title,
        body: this._body,
        buttons: this._buttons.map((b) => ({ ...b })),
        layout: this._layout.map((l) => ({ ...l })),
      },
    });
    return dequeueResponse(playerId);
  }
}

export class ModalFormData {
  constructor() {
    this._title = "";
    this._submitButton = null;
    this._fields = [];
  }

  title(text) {
    this._title = text;
    return this;
  }

  textField(label, placeholderText, options = {}) {
    this._fields.push({
      kind: "textField",
      label,
      placeholderText,
      options: options && typeof options === "object" ? { ...options } : { defaultValue: options },
    });
    return this;
  }

  toggle(label, options = {}) {
    this._fields.push({
      kind: "toggle",
      label,
      options: options && typeof options === "object" ? { ...options } : { defaultValue: options },
    });
    return this;
  }

  dropdown(label, items, options = {}) {
    this._fields.push({
      kind: "dropdown",
      label,
      items: Array.isArray(items) ? [...items] : [],
      options:
        options && typeof options === "object" ? { ...options } : { defaultValueIndex: options },
    });
    return this;
  }

  slider(label, minimumValue, maximumValue, options = {}) {
    this._fields.push({
      kind: "slider",
      label,
      minimumValue,
      maximumValue,
      options: options && typeof options === "object" ? { ...options } : { valueStep: options },
    });
    return this;
  }

  divider() {
    this._fields.push({ kind: "divider", isLayoutOnly: true });
    return this;
  }

  header(text) {
    this._fields.push({ kind: "header", text, isLayoutOnly: true });
    return this;
  }

  label(text) {
    this._fields.push({ kind: "label", text, isLayoutOnly: true });
    return this;
  }

  submitButton(text) {
    this._submitButton = text;
    return this;
  }

  async show(player) {
    const playerId = player?.id ?? null;
    shownForms.push({
      type: "ModalFormData",
      playerId,
      form: {
        title: this._title,
        submitButton: this._submitButton,
        fields: this._fields.map((f) => ({ ...f })),
      },
    });
    return dequeueResponse(playerId);
  }
}

export class MessageFormData {
  constructor() {
    this._title = "";
    this._body = "";
    this._button1 = "";
    this._button2 = "";
  }

  title(text) {
    this._title = text;
    return this;
  }

  body(text) {
    this._body = text;
    return this;
  }

  button1(text) {
    this._button1 = text;
    return this;
  }

  button2(text) {
    this._button2 = text;
    return this;
  }

  async show(player) {
    const playerId = player?.id ?? null;
    shownForms.push({
      type: "MessageFormData",
      playerId,
      form: {
        title: this._title,
        body: this._body,
        button1: this._button1,
        button2: this._button2,
      },
    });
    return dequeueResponse(playerId);
  }
}

export const uiManager = Object.freeze({
  closeAllForms(player) {
    if (player && typeof player.id === "string") {
      closedFormPlayers.push(player.id);
    }
  },
});

// --- Test Helpers ---

export function enqueueFormResponse(response, playerId = null) {
  responseQueue.push({ playerId, response });
}

export function getShownForms() {
  return shownForms.map((entry) => ({ ...entry }));
}

export function getClosedFormPlayers() {
  return [...closedFormPlayers];
}

export function resetMockUi() {
  responseQueue.length = 0;
  shownForms.length = 0;
  closedFormPlayers.length = 0;
}
