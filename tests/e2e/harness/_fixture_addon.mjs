/**
 * Minimal self-test fixture addon used ONLY by `harness.self.test.mjs`.
 * Exercises startup custom command registration, worldLoad hydration, DynamicProperties,
 * `/tickingarea`, per-player particles, ActionFormData/ModalFormData/MessageFormData,
 * and transitive module state via `_fixture_dep.mjs`.
 */
import {
  world,
  system,
  CommandPermissionLevel,
  CustomCommandStatus,
  MolangVariableMap,
} from "@minecraft/server";
import { ActionFormData, ModalFormData, MessageFormData } from "@minecraft/server-ui";
import { incrementCounter, getCounter } from "./_fixture_dep.mjs";

const bootCount = incrementCounter();

system.beforeEvents.startup.subscribe((ev) => {
  ev.customCommandRegistry.registerCommand(
    {
      name: "ta:fixture_ping",
      description: "Fixture ping command",
      permissionLevel: CommandPermissionLevel.Any,
      cheatsRequired: false,
    },
    (origin) => {
      const player = origin.sourceEntity;
      system.run(() => {
        if (player?.isValid) {
          player.sendMessage(`fixture_pong:${getCounter()}`);
        }
      });
      return { status: CustomCommandStatus.Success };
    }
  );
});

world.afterEvents.worldLoad.subscribe(() => {
  const prevBoots = Number(world.getDynamicProperty("fixture:boots") ?? 0);
  world.setDynamicProperty("fixture:boots", prevBoots + 1);
  world.setDynamicProperty("fixture:last_module_counter", bootCount);
});

world.afterEvents.itemUse.subscribe((ev) => {
  if (ev.itemStack.typeId !== "ta:control_atlas") return;
  const player = ev.source;
  system.run(async () => {
    const form = new ActionFormData()
      .title("§bAtlas Fixture")
      .body("§2█████████████\n".repeat(13) + "Legenda: Jogador / Area / Chunk (0, 0) Overworld")
      .header("Navigation")
      .button("§aCriar Area")
      .divider()
      .button("§eVer Mapa");

    const res = await form.show(player);
    if (res.canceled) return;
    if (res.selection === 0) {
      const modal = new ModalFormData()
        .title("Create Fixture Area")
        .header("Parameters")
        .textField("Nome da Area", "Farm", { defaultValue: "Farm1" })
        .divider()
        .slider("Raio", 1, 4, { valueStep: 1, defaultValue: 1 })
        .toggle("Preload", { defaultValue: false });
      const mRes = await modal.show(player);
      if (mRes.canceled) return;
      const name = String(mRes.formValues[1] ?? "Farm1");
      const molang = new MolangVariableMap();
      molang.setColorRGB("variable.color", { red: 0.1, green: 0.9, blue: 0.8 });
      player.spawnParticle?.("ta:border_marker", player.location, molang);

      const confirm = new MessageFormData()
        .title("Confirm")
        .body(`Create ${name}?`)
        .button1("Confirmar")
        .button2("Cancelar");
      const cRes = await confirm.show(player);
      if (!cRes.canceled && cRes.selection === 0) {
        player.dimension.runCommand("tickingarea add 0 0 0 15 0 15 fixture_area false");
        world.setDynamicProperty("fixture:last_area", name);
      }
    }
  });
});
