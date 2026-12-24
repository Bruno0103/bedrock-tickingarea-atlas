/**
 * Faithful `@minecraft/server-ui` 2.0.0 Simulator Facade.
 *
 * Enforces real Bedrock 2.0.0 semantics:
 * - ActionFormData: 256-button hard cap; selection indexes ONLY `.button()` calls ignoring `.header()`/`.label()`/`.divider()`
 * - ModalFormData: STRICT 2.0.0 options-object signatures (throws TypeError on 1.x positional args!);
 *   emits `undefined` in `formValues` at every `.header()`/`.label()`/`.divider()` slot!
 * - MessageFormData: button1 -> selection 0, button2 -> selection 1
 * - FormCancelationReason: UserBusy, UserClosed
 * - uiManager.closeAllForms(player)
 */
import {
  getActiveSimulation,
  FormCancelationReason,
  ArgumentOutOfBoundsError,
  renderRawMessage,
} from "./sim_controller.mjs";

const MAX_ACTION_FORM_BUTTONS = 256;

function stripFormatCodes(str) {
  return String(str ?? "")
    .replace(/§[0-9a-gk-oruv]/gi, "")
    .replace(/§./g, "");
}

function isPlainObject(v) {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export class FormResponse {
  constructor({ canceled = false, cancelationReason = undefined } = {}) {
    this.canceled = Boolean(canceled);
    this.cancelationReason = this.canceled ? cancelationReason : undefined;
  }
}

export class ActionFormResponse extends FormResponse {
  constructor({ canceled = false, cancelationReason = undefined, selection = undefined } = {}) {
    super({ canceled, cancelationReason });
    this.selection = this.canceled ? undefined : selection;
  }
}

export class ModalFormResponse extends FormResponse {
  constructor({ canceled = false, cancelationReason = undefined, formValues = undefined } = {}) {
    super({ canceled, cancelationReason });
    this.formValues = this.canceled ? undefined : formValues;
  }
}

export class MessageFormResponse extends FormResponse {
  constructor({ canceled = false, cancelationReason = undefined, selection = undefined } = {}) {
    super({ canceled, cancelationReason });
    this.selection = this.canceled ? undefined : selection;
  }
}

export class ActionFormData {
  constructor() {
    this._title = "";
    this._body = "";
    this._elements = [];
    this._buttons = [];
  }

  title(titleText) {
    this._title = titleText;
    return this;
  }

  body(bodyText) {
    this._body = bodyText;
    return this;
  }

  header(text) {
    const raw = renderRawMessage(text);
    this._elements.push({
      type: "header",
      text: raw,
      plainText: stripFormatCodes(raw).trim(),
    });
    return this;
  }

  label(text) {
    const raw = renderRawMessage(text);
    this._elements.push({
      type: "label",
      text: raw,
      plainText: stripFormatCodes(raw).trim(),
    });
    return this;
  }

  divider() {
    this._elements.push({ type: "divider" });
    return this;
  }

  button(text, iconPath = undefined) {
    if (this._buttons.length >= MAX_ACTION_FORM_BUTTONS) {
      throw new ArgumentOutOfBoundsError(
        `ActionFormData supports at most ${MAX_ACTION_FORM_BUTTONS} buttons`
      );
    }
    const index = this._buttons.length;
    const raw = renderRawMessage(text);
    const plain = stripFormatCodes(raw).trim();
    const btn = {
      index,
      text: raw,
      rawText: text,
      plainText: plain,
      iconPath: iconPath !== undefined ? String(iconPath) : undefined,
    };
    this._buttons.push(btn);
    this._elements.push({
      type: "button",
      buttonIndex: index,
      text: raw,
      plainText: plain,
      iconPath: btn.iconPath,
    });
    return this;
  }

  async show(player) {
    const sim = getActiveSimulation();
    const title = renderRawMessage(this._title);
    const body = renderRawMessage(this._body);
    const descriptor = {
      kind: "action",
      formType: "ActionFormData",
      playerId: player?.id,
      playerName: player?.name,
      title,
      titleText: title,
      plainTitle: stripFormatCodes(title).trim(),
      body,
      bodyText: body,
      plainBody: stripFormatCodes(body),
      elements: this._elements.map((e) => ({ ...e })),
      buttons: this._buttons.map((b) => ({ ...b })),
    };
    const res = await sim._showForm(player, descriptor);
    return new ActionFormResponse(res);
  }
}

export class ModalFormData {
  constructor() {
    this._title = "";
    this._submitButton = undefined;
    this._controls = [];
  }

  title(titleText) {
    this._title = titleText;
    return this;
  }

  submitButton(submitButtonText) {
    this._submitButton = renderRawMessage(submitButtonText);
    return this;
  }

  header(text) {
    const raw = renderRawMessage(text);
    this._controls.push({
      slotIndex: this._controls.length,
      type: "header",
      kind: "header",
      decorative: true,
      label: raw,
      plainLabel: stripFormatCodes(raw).trim(),
      text: raw,
    });
    return this;
  }

  label(text) {
    const raw = renderRawMessage(text);
    this._controls.push({
      slotIndex: this._controls.length,
      type: "label",
      kind: "label",
      decorative: true,
      label: raw,
      plainLabel: stripFormatCodes(raw).trim(),
      text: raw,
    });
    return this;
  }

  divider() {
    this._controls.push({
      slotIndex: this._controls.length,
      type: "divider",
      kind: "divider",
      decorative: true,
    });
    return this;
  }

  textField(label, placeholderText, options = undefined) {
    if (arguments.length > 3 || (options !== undefined && !isPlainObject(options))) {
      throw new TypeError(
        "ModalFormData.textField(@minecraft/server-ui 2.0.0) expects (label, placeholder, options?: { defaultValue?, tooltip? }) — legacy 1.x positional arguments are not allowed"
      );
    }
    const rawLabel = renderRawMessage(label);
    const rawPlaceholder = renderRawMessage(placeholderText);
    this._controls.push({
      slotIndex: this._controls.length,
      type: "textField",
      kind: "textField",
      decorative: false,
      label: rawLabel,
      labelText: rawLabel,
      plainLabel: stripFormatCodes(rawLabel).trim(),
      placeholder: rawPlaceholder,
      defaultValue: options?.defaultValue !== undefined ? String(options.defaultValue) : "",
      tooltip: options?.tooltip !== undefined ? renderRawMessage(options.tooltip) : undefined,
    });
    return this;
  }

  dropdown(label, items, options = undefined) {
    if (arguments.length > 3 || (options !== undefined && !isPlainObject(options))) {
      throw new TypeError(
        "ModalFormData.dropdown(@minecraft/server-ui 2.0.0) expects (label, items, options?: { defaultValueIndex?, tooltip? }) — legacy 1.x positional arguments are not allowed"
      );
    }
    if (!Array.isArray(items) || items.length === 0) {
      throw new TypeError("ModalFormData.dropdown requires a non-empty items array");
    }
    const defaultValueIndex =
      options?.defaultValueIndex !== undefined ? options.defaultValueIndex : 0;
    if (
      !Number.isInteger(defaultValueIndex) ||
      defaultValueIndex < 0 ||
      defaultValueIndex >= items.length
    ) {
      throw new RangeError(
        `ModalFormData.dropdown defaultValueIndex ${defaultValueIndex} out of bounds [0..${items.length - 1}]`
      );
    }
    const rawLabel = renderRawMessage(label);
    const renderedItems = items.map((it) => renderRawMessage(it));
    this._controls.push({
      slotIndex: this._controls.length,
      type: "dropdown",
      kind: "dropdown",
      decorative: false,
      label: rawLabel,
      labelText: rawLabel,
      plainLabel: stripFormatCodes(rawLabel).trim(),
      options: renderedItems,
      items: renderedItems,
      plainOptions: renderedItems.map((s) => stripFormatCodes(s).trim()),
      defaultValueIndex,
      tooltip: options?.tooltip !== undefined ? renderRawMessage(options.tooltip) : undefined,
    });
    return this;
  }

  slider(label, minimumValue, maximumValue, options = undefined) {
    if (arguments.length > 4 || (options !== undefined && !isPlainObject(options))) {
      throw new TypeError(
        "ModalFormData.slider(@minecraft/server-ui 2.0.0) expects (label, min, max, options?: { valueStep?, defaultValue?, tooltip? }) — legacy 1.x positional arguments are not allowed"
      );
    }
    if (!Number.isFinite(minimumValue) || !Number.isFinite(maximumValue) || minimumValue > maximumValue) {
      throw new RangeError(
        `ModalFormData.slider invalid bounds [${minimumValue}, ${maximumValue}]`
      );
    }
    const valueStep = options?.valueStep !== undefined ? Number(options.valueStep) : 1;
    if (!Number.isFinite(valueStep) || valueStep <= 0) {
      throw new RangeError(`ModalFormData.slider invalid valueStep: ${valueStep}`);
    }
    const defaultValue =
      options?.defaultValue !== undefined ? Number(options.defaultValue) : minimumValue;
    const rawLabel = renderRawMessage(label);
    this._controls.push({
      slotIndex: this._controls.length,
      type: "slider",
      kind: "slider",
      decorative: false,
      label: rawLabel,
      labelText: rawLabel,
      plainLabel: stripFormatCodes(rawLabel).trim(),
      min: minimumValue,
      max: maximumValue,
      step: valueStep,
      valueStep,
      defaultValue,
      tooltip: options?.tooltip !== undefined ? renderRawMessage(options.tooltip) : undefined,
    });
    return this;
  }

  toggle(label, options = undefined) {
    if (arguments.length > 2 || (options !== undefined && !isPlainObject(options))) {
      throw new TypeError(
        "ModalFormData.toggle(@minecraft/server-ui 2.0.0) expects (label, options?: { defaultValue?, tooltip? }) — legacy 1.x positional arguments are not allowed"
      );
    }
    const rawLabel = renderRawMessage(label);
    this._controls.push({
      slotIndex: this._controls.length,
      type: "toggle",
      kind: "toggle",
      decorative: false,
      label: rawLabel,
      labelText: rawLabel,
      plainLabel: stripFormatCodes(rawLabel).trim(),
      defaultValue: options?.defaultValue !== undefined ? Boolean(options.defaultValue) : false,
      tooltip: options?.tooltip !== undefined ? renderRawMessage(options.tooltip) : undefined,
    });
    return this;
  }

  async show(player) {
    const sim = getActiveSimulation();
    const title = renderRawMessage(this._title);
    const descriptor = {
      kind: "modal",
      formType: "ModalFormData",
      playerId: player?.id,
      playerName: player?.name,
      title,
      titleText: title,
      plainTitle: stripFormatCodes(title).trim(),
      submitButton: this._submitButton,
      controls: this._controls.map((c) => ({
        ...c,
        options: c.options ? [...c.options] : undefined,
        items: c.items ? [...c.items] : undefined,
        plainOptions: c.plainOptions ? [...c.plainOptions] : undefined,
      })),
    };
    const res = await sim._showForm(player, descriptor);
    return new ModalFormResponse(res);
  }
}

export class MessageFormData {
  constructor() {
    this._title = "";
    this._body = "";
    this._button1 = "";
    this._button2 = "";
  }

  title(titleText) {
    this._title = titleText;
    return this;
  }

  body(bodyText) {
    this._body = bodyText;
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
    const sim = getActiveSimulation();
    const title = renderRawMessage(this._title);
    const body = renderRawMessage(this._body);
    const b1 = renderRawMessage(this._button1);
    const b2 = renderRawMessage(this._button2);
    const descriptor = {
      kind: "message",
      formType: "MessageFormData",
      playerId: player?.id,
      playerName: player?.name,
      title,
      titleText: title,
      plainTitle: stripFormatCodes(title).trim(),
      body,
      bodyText: body,
      plainBody: stripFormatCodes(body),
      button1: { index: 0, text: b1, plainText: stripFormatCodes(b1).trim() },
      button2: { index: 1, text: b2, plainText: stripFormatCodes(b2).trim() },
    };
    const res = await sim._showForm(player, descriptor);
    return new MessageFormResponse(res);
  }
}

export class UIManager {
  closeAllForms(player) {
    getActiveSimulation()._closeAllForms(player);
  }
}

export const uiManager = new UIManager();

export { FormCancelationReason };
