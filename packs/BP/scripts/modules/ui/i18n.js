/**
 * @module ui/i18n
 * Complete pt_BR (primary) and en_US localization catalog with safe token interpolation
 * and strict key parity between both locales. Zero external dependencies.
 */

export const SUPPORTED_LANGUAGES = Object.freeze(["pt_BR", "en_US"]);

const PT_BR = Object.freeze({
  // Item & general
  "item.name": "Atlas de Controle TickingArea",
  "common.yes": "Sim",
  "common.no": "Não",
  "common.confirm": "Confirmar",
  "common.cancel": "Cancelar",
  "common.back": "Voltar",
  "common.close": "Fechar",
  "common.adjust": "Ajustar",
  "common.ok": "OK",
  "common.none": "Nenhum",
  "common.overworld": "Overworld",
  "common.nether": "Nether",
  "common.the_end": "The End",

  // Presets
  "preset.afk_farm": "Farm AFK",
  "preset.redstone": "Redstone",
  "preset.work": "Trabalho",
  "preset.reset": "Reset de Interações",
  "preset.custom": "Personalizado",

  // Main menu
  "menu.title": "§l§bTickingArea Atlas",
  "menu.body": "§7Servidor: §f{areas}/{maxAreas} áreas §8| §f{chunks}/{maxChunks} chunks §8| §e~{ram} MB\n§7Suas áreas: §a{ownAreas}/{maxOwnAreas} §8| §a{ownChunks}/{maxOwnChunks} chunks",
  "menu.btn.create": "Criar Nova Área",
  "menu.btn.map": "Ver Mapa Interativo",
  "menu.btn.my_areas": "Minhas Áreas ({count})",
  "menu.btn.lines_on": "Linhas das Áreas: §aON §r({count})",
  "menu.btn.lines_off": "Linhas das Áreas: §cOFF",
  "menu.btn.admin": "Painel Admin",
  "menu.btn.language": "Idioma: {lang}",

  // Create form
  "create.title": "Criar Nova Área",
  "create.name.label": "Nome da Área",
  "create.name.placeholder": "Ex: Farm de Ferro",
  "create.shape.label": "Forma da Área",
  "create.shape.rect": "Retângulo (W×D)",
  "create.shape.circle": "Círculo (Raio)",
  "create.preset.label": "Preset de Uso",
  "create.width.label": "Largura (X chunks)",
  "create.depth.label": "Profundidade (Z chunks)",
  "create.radius.label": "Raio do Círculo",
  "create.preload.label": "Preload (Pré-carregar no boot)",

  // Preview confirm
  "preview.title": "Prévia: {name}",
  "preview.info": "§7Forma: §f{shape} §8| §7Preset: §e{preset} §8| §7Chunks: §b{chunks} §8(~{ram} MB)\n§7Dimensão: §f{dim} §8| §7X: {minX}..{maxX} Z: {minZ}..{maxZ}\n§7Deslocamento: §fΔX={offX} ΔZ={offZ} ch\n§fLinhas brancas ativas (visíveis a todos) antes de confirmar.",
  "preview.overlap_warn": "\n§eAviso: sobrepõe parcialmente área(s) existente(s).",
  "preview.btn.confirm": "Confirmar e Criar",
  "preview.btn.hide_menu": "Desativar Menu e Ver Demarcação",
  "preview.btn.shift": "Deslocar Seleção (ΔX={offX}, ΔZ={offZ})",
  "preview.btn.adjust": "Ajustar Área",
  "preview.btn.cancel": "Cancelar Prévia",
  "preview.cancelled": "§7Prévia cancelada.",
  "preview.menu_hidden": "§fMenu desativado! Caminhe para ver as linhas brancas sobre tudo. Use o Atlas ou §b/ta:atlas§f para deslocar, ajustar ou confirmar.",

  // Preview shift sub-menu
  "shift.title": "Deslocar Seleção",
  "shift.body": "§7Área: §f{name} §8| §7Passo: §e{step} chunk(s)\n§7Deslocamento: §fΔX={offX} §8| §fΔZ={offZ}\n§7Chunks: §bX {minCx}..{maxCx}, Z {minCz}..{maxCz}\n§7Blocos: §fX {minX}..{maxX}, Z {minZ}..{maxZ}",
  "shift.btn.north": "▲ Norte (-Z {step} ch)",
  "shift.btn.south": "▼ Sul (+Z {step} ch)",
  "shift.btn.east": "▶ Leste (+X {step} ch)",
  "shift.btn.west": "◀ Oeste (-X {step} ch)",
  "shift.btn.step": "Passo: {step} chunk(s)",
  "shift.btn.recenter": "◎ Mover para Mim",
  "shift.btn.reset": "↺ Zerar Deslocamento",
  "shift.btn.hide_menu": "Ver Demarcação (Fechar Menu)",
  "shift.btn.back": "Voltar à Prévia",

  // Map screen
  "map.title": "Mapa Interativo",
  "map.btn.north": "▲ Norte",
  "map.btn.south": "▼ Sul",
  "map.btn.east": "▶ Leste",
  "map.btn.west": "◀ Oeste",
  "map.btn.center": "◎ Centralizar",
  "map.btn.back": "Voltar ao Menu",

  // My areas
  "my_areas.title": "Minhas Áreas ({count})",
  "my_areas.empty": "§7Você ainda não possui áreas ativas.",
  "my_areas.item": "§a{name}\n§7{dim} • {chunks} chunks • {preset}",
  "area_detail.title": "Área: {name}",
  "area_detail.body": "§7ID: §f{cmdName}\n§7Dono: §f{owner}\n§7Dimensão: §f{dim}\n§7Forma: §f{shape} §8| §7Preset: §e{preset}\n§7Chunks: §b{chunks} §8(~{ram} MB)\n§7Blocos: §fX {minX}..{maxX}, Z {minZ}..{maxZ}\n§7Preload: §f{preload}\n§7Linhas Brancas: §f{lines}",
  "area_detail.btn.highlight": "Ativar Linhas Brancas (OFF)",
  "area_detail.btn.highlight_on": "Desativar Linhas Brancas (ON)",
  "area_detail.btn.map": "Ver no Mapa",
  "area_detail.btn.rename": "Renomear / Preset",
  "area_detail.btn.remove": "Remover Área",
  "area_detail.rename.title": "Renomear Área",
  "area_detail.remove.title": "Confirmar Remoção",
  "area_detail.remove.body": "Deseja remover permanentemente a área §e{name}§r ({chunks} chunks)?",
  "area_detail.highlighted": "§fLinhas brancas §aATIVADAS§f para '{name}' (visíveis para todos).",
  "area_detail.highlight_off": "§fLinhas brancas §cDESATIVADAS§f para '{name}'.",
  "area_detail.renamed": "§aÁrea atualizada para '{name}'.",
  "area_detail.removed": "§aÁrea '{name}' removida.",

  // Feedback & notifications
  "msg.created": "§aÁrea '{name}' criada ({chunks} chunks, ~{ram} MB)!",
  "msg.busy": "§eFeche a tela atual e tente novamente.",
  "msg.error_prefix": "§cErro: {detail}",
  "msg.starter_received": "§bVocê recebeu o §fAtlas de Controle TickingArea§b! Use para abrir o menu.",
  "msg.lang_updated": "§aIdioma atualizado para Português (BR).",
  "msg.lines_all_on": "§fLinhas brancas §aATIVADAS§f para {count} área(s) (visíveis para todos).",
  "msg.lines_all_off": "§fLinhas brancas §cDESATIVADAS§f para todas as áreas.",
  "msg.lines_empty": "§7Nenhuma área ativa para exibir linhas brancas.",

  // Errors
  "err.INVALID_PLAYER": "Jogador inválido ou desconectado.",
  "err.INVALID_DRAFT": "Rascunho de área inválido.",
  "err.CREATION_DISABLED": "A criação de áreas por jogadores está desativada pelo admin.",
  "err.INVALID_DIMENSION": "Dimensão inválida.",
  "err.INVALID_SHAPE": "Forma inválida.",
  "err.INVALID_PRELOAD": "Valor de preload inválido.",
  "err.PRELOAD_FORBIDDEN": "Apenas administradores podem ativar preload no boot.",
  "err.INVALID_PRESET": "Preset de uso inválido.",
  "err.INVALID_COORDINATES": "Coordenadas inválidas.",
  "err.COORDINATES_OUT_OF_BOUNDS": "Coordenadas fora do limite do mundo (±30.000.000).",
  "err.BEDROCK_RECT_CHUNK_LIMIT": "Limite rígido do Bedrock excedido (máx. 100 chunks por retângulo).",
  "err.RECT_CHUNKS_EXCEEDED": "Retângulo excede o limite configurado ({requested}/{limit} chunks).",
  "err.INVALID_CIRCLE_RADIUS": "Raio do círculo deve ser inteiro entre 0 e 4.",
  "err.CIRCLE_RADIUS_EXCEEDED": "Raio excede o limite do servidor ({requested}/{limit}).",
  "err.BEDROCK_GLOBAL_AREA_LIMIT": "Limite rígido do Bedrock atingido (10 áreas globais).",
  "err.GLOBAL_AREA_LIMIT_EXCEEDED": "Limite global de áreas atingido ({current}/{limit}).",
  "err.GLOBAL_CHUNK_LIMIT_EXCEEDED": "Limite global de chunks/RAM atingido ({current}+{requested}/{limit}).",
  "err.PLAYER_AREA_LIMIT_EXCEEDED": "Seu limite de áreas foi atingido ({current}/{limit}).",
  "err.PLAYER_CHUNK_LIMIT_EXCEEDED": "Seu limite de chunks foi atingido ({current}+{requested}/{limit}).",
  "err.INVALID_CMD_NAME": "Identificador técnico inválido.",
  "err.DUPLICATE_CMD_NAME": "Identificador técnico já existe.",
  "err.DUPLICATE_AREA_BOUNDS": "Já existe uma área exatamente nesses chunks.",
  "err.AREA_NOT_FOUND": "Área não encontrada.",
  "err.FORBIDDEN_NOT_OWNER": "Você só pode gerenciar suas próprias áreas.",
  "err.FORBIDDEN_ADMIN_ONLY": "Ação restrita a administradores.",
  "err.UNKNOWN_POLICY_KEY": "Chave de política desconhecida.",
  "err.INVALID_POLICY_VALUE": "Valor de política inválido.",
  "err.ENGINE_COMMAND_FAILED": "Falha ao executar /tickingarea no motor BDS.",
  "err.STATE_PERSISTENCE_FAILED": "Falha ao salvar estado; alteração revertida.",
  "err.PURGE_NOT_CONFIRMED": "Purga cancelada: confirmação dupla necessária.",
  "err.UNKNOWN": "Operação recusada ({code}).",

  // Admin panel
  "admin.title": "Painel Admin — Servidor",
  "admin.dashboard": "§7Áreas Globais: §f{areas}/{maxAreas} §8| §7Chunks: §f{chunks}/{maxChunks}\n§7RAM Est. (BDS): §e~{ram} MB §8(@ {mbPerChunk} MB/chunk)\n§7DynamicProps: §f{dpBytes} B §8| §7Sessões visuais: §f{visuals}\n§7Dimensões: §fOW:{ow} NE:{ne} EN:{en}",
  "admin.btn.all_areas": "Todas as Áreas ({count})",
  "admin.btn.revoke_player": "Revogar Áreas do Jogador",
  "admin.btn.policy": "Cotas e Política (RAM)",
  "admin.btn.reconcile": "Reconciliar Motor",
  "admin.btn.purge": "Purga de Emergência (Remover Todas)",
  "admin.btn.diagnostics": "Diagnóstico e Métricas",
  "admin.all_areas.title": "Todas as Áreas ({count})",
  "admin.all_areas.empty": "§7Nenhuma área ativa no servidor.",
  "admin.all_areas.item": "§c{name} §8({owner})\n§7{dim} • {chunks} ch • {preset}",
  "admin.all_areas.filter": "Filtrar Áreas",
  "admin.filter.title": "Filtrar Áreas",
  "admin.filter.dimension": "Dimensão",
  "admin.filter.all": "Todas",
  "admin.filter.owner": "Dono (nome/ID, vazio = todos)",
  "admin.revoke.title": "Revogar Áreas por Jogador",
  "admin.revoke.empty": "§7Nenhum jogador com áreas ativas.",
  "admin.revoke.item": "§e{owner}\n§7{areas} área(s) • {chunks} chunks",
  "admin.revoke.confirm_title": "Revogar Todas: {owner}",
  "admin.revoke.confirm_body": "Remover todas as §e{areas}§r áreas ({chunks} chunks) de §c{owner}§r?",
  "admin.revoke.done": "§aRevogadas {count} área(s) de {owner}.",
  "admin.policy.title": "Cotas e Política (Galaxy A03s)",
  "admin.policy.maxGlobalAreas": "Máx. Áreas Globais (1-10)",
  "admin.policy.maxGlobalChunks": "Máx. Chunks Globais (1-1000)",
  "admin.policy.maxAreasPerPlayer": "Máx. Áreas por Jogador (1-10)",
  "admin.policy.maxChunksPerPlayer": "Máx. Chunks por Jogador (1-100)",
  "admin.policy.maxCircleRadius": "Máx. Raio do Círculo (0-4)",
  "admin.policy.maxRectChunks": "Máx. Chunks Retângulo (1-100)",
  "admin.policy.allowPlayerCreation": "Permitir Criação por Jogadores",
  "admin.policy.allowPlayerPreload": "Permitir Preload por Jogadores",
  "admin.policy.grantStarterItem": "Entregar Item Inicial no Join",
  "admin.policy.mbPerChunk": "RAM Estimada (MB/chunk)",
  "admin.policy.defaultLanguage": "Idioma Padrão",
  "admin.policy.updated": "§aPolítica atualizada com sucesso!",
  "admin.reconcile.done": "§aReconciliação: {verified} ok, {pruned} órfã(s) limpa(s), {unmanaged} externa(s) (motor={total}).",
  "admin.purge.step1_title": "Purga de Emergência (1/2)",
  "admin.purge.step1_body": "§cATENÇÃO: Isso removerá TODAS as {areas} ticking areas ({chunks} chunks) em TODAS as dimensões para liberar RAM imediatamente. Continuar?",
  "admin.purge.step2_title": "Confirmação Final (2/2)",
  "admin.purge.step2_body": "§4Tem certeza absoluta? Todas as áreas de jogadores serão apagadas do motor BDS e do armazenamento.",
  "admin.purge.done": "§aPurga concluída: {store} removida(s) da loja, {engine} do motor.",
  "admin.diag.title": "Diagnóstico e Telemetria",
  "admin.diag.body": "§7Pub/Sub: §fqueued={queued}, proc={proc}, drop={drop}, coal={coal}, err={err}\n§7Cache Mapa: §f{cacheEntries}/{cacheMax} (hits={hits}, miss={misses})\n§7Demarcação: §f{demarc} sessão(ões)\n§7Logs: §f{logSize}/{logCap} (erros={logErr})\n§7Recentes:\n{recent}",
});

const EN_US = Object.freeze({
  // Item & general
  "item.name": "TickingArea Control Atlas",
  "common.yes": "Yes",
  "common.no": "No",
  "common.confirm": "Confirm",
  "common.cancel": "Cancel",
  "common.back": "Back",
  "common.close": "Close",
  "common.adjust": "Adjust",
  "common.ok": "OK",
  "common.none": "None",
  "common.overworld": "Overworld",
  "common.nether": "Nether",
  "common.the_end": "The End",

  // Presets
  "preset.afk_farm": "AFK Farm",
  "preset.redstone": "Redstone",
  "preset.work": "Work",
  "preset.reset": "Interaction Reset",
  "preset.custom": "Custom",

  // Main menu
  "menu.title": "§l§bTickingArea Atlas",
  "menu.body": "§7Server: §f{areas}/{maxAreas} areas §8| §f{chunks}/{maxChunks} chunks §8| §e~{ram} MB\n§7Your areas: §a{ownAreas}/{maxOwnAreas} §8| §a{ownChunks}/{maxOwnChunks} chunks",
  "menu.btn.create": "Create New Area",
  "menu.btn.map": "View Interactive Map",
  "menu.btn.my_areas": "My Areas ({count})",
  "menu.btn.lines_on": "Area Lines: §aON §r({count})",
  "menu.btn.lines_off": "Area Lines: §cOFF",
  "menu.btn.admin": "Admin Panel",
  "menu.btn.language": "Language: {lang}",

  // Create form
  "create.title": "Create New Area",
  "create.name.label": "Area Name",
  "create.name.placeholder": "e.g. Iron Farm",
  "create.shape.label": "Area Shape",
  "create.shape.rect": "Rectangle (W×D)",
  "create.shape.circle": "Circle (Radius)",
  "create.preset.label": "Usage Preset",
  "create.width.label": "Width (X chunks)",
  "create.depth.label": "Depth (Z chunks)",
  "create.radius.label": "Circle Radius",
  "create.preload.label": "Preload on Startup",

  // Preview confirm
  "preview.title": "Preview: {name}",
  "preview.info": "§7Shape: §f{shape} §8| §7Preset: §e{preset} §8| §7Chunks: §b{chunks} §8(~{ram} MB)\n§7Dimension: §f{dim} §8| §7X: {minX}..{maxX} Z: {minZ}..{maxZ}\n§7Offset: §fΔX={offX} ΔZ={offZ} ch\n§fWhite overlay lines active (visible to all) before confirming.",
  "preview.overlap_warn": "\n§eWarning: partially overlaps existing area(s).",
  "preview.btn.confirm": "Confirm & Create",
  "preview.btn.hide_menu": "Hide Menu & Inspect Lines",
  "preview.btn.shift": "Shift Selection (ΔX={offX}, ΔZ={offZ})",
  "preview.btn.adjust": "Adjust Area",
  "preview.btn.cancel": "Cancel Preview",
  "preview.cancelled": "§7Preview cancelled.",
  "preview.menu_hidden": "§fMenu hidden! Walk around to inspect the white overlay lines. Use the Atlas or §b/ta:atlas§f to shift, adjust, or confirm.",

  // Preview shift sub-menu
  "shift.title": "Shift Selection",
  "shift.body": "§7Area: §f{name} §8| §7Step: §e{step} chunk(s)\n§7Offset: §fΔX={offX} §8| §fΔZ={offZ}\n§7Chunks: §bX {minCx}..{maxCx}, Z {minCz}..{maxCz}\n§7Blocks: §fX {minX}..{maxX}, Z {minZ}..{maxZ}",
  "shift.btn.north": "▲ North (-Z {step} ch)",
  "shift.btn.south": "▼ South (+Z {step} ch)",
  "shift.btn.east": "▶ East (+X {step} ch)",
  "shift.btn.west": "◀ West (-X {step} ch)",
  "shift.btn.step": "Step: {step} chunk(s)",
  "shift.btn.recenter": "◎ Move to Me",
  "shift.btn.reset": "↺ Reset Offset",
  "shift.btn.hide_menu": "Inspect Lines (Hide Menu)",
  "shift.btn.back": "Back to Preview",

  // Map screen
  "map.title": "Interactive Map",
  "map.btn.north": "▲ North",
  "map.btn.south": "▼ South",
  "map.btn.east": "▶ East",
  "map.btn.west": "◀ West",
  "map.btn.center": "◎ Center",
  "map.btn.back": "Back to Menu",

  // My areas
  "my_areas.title": "My Areas ({count})",
  "my_areas.empty": "§7You have no active areas yet.",
  "my_areas.item": "§a{name}\n§7{dim} • {chunks} chunks • {preset}",
  "area_detail.title": "Area: {name}",
  "area_detail.body": "§7ID: §f{cmdName}\n§7Owner: §f{owner}\n§7Dimension: §f{dim}\n§7Shape: §f{shape} §8| §7Preset: §e{preset}\n§7Chunks: §b{chunks} §8(~{ram} MB)\n§7Blocks: §fX {minX}..{maxX}, Z {minZ}..{maxZ}\n§7Preload: §f{preload}\n§7White Lines: §f{lines}",
  "area_detail.btn.highlight": "Enable White Lines (OFF)",
  "area_detail.btn.highlight_on": "Disable White Lines (ON)",
  "area_detail.btn.map": "View on Map",
  "area_detail.btn.rename": "Rename / Preset",
  "area_detail.btn.remove": "Remove Area",
  "area_detail.rename.title": "Rename Area",
  "area_detail.remove.title": "Confirm Removal",
  "area_detail.remove.body": "Permanently remove area §e{name}§r ({chunks} chunks)?",
  "area_detail.highlighted": "§fWhite lines §aENABLED§f for '{name}' (visible to all).",
  "area_detail.highlight_off": "§fWhite lines §cDISABLED§f for '{name}'.",
  "area_detail.renamed": "§aArea updated to '{name}'.",
  "area_detail.removed": "§aArea '{name}' removed.",

  // Feedback & notifications
  "msg.created": "§aArea '{name}' created ({chunks} chunks, ~{ram} MB)!",
  "msg.busy": "§ePlease close your current screen and try again.",
  "msg.error_prefix": "§cError: {detail}",
  "msg.starter_received": "§bYou received the §fTickingArea Control Atlas§b! Use it to open the menu.",
  "msg.lang_updated": "§aLanguage updated to English (US).",
  "msg.lines_all_on": "§fWhite lines §aENABLED§f for {count} area(s) (visible to all).",
  "msg.lines_all_off": "§fWhite lines §cDISABLED§f for all areas.",
  "msg.lines_empty": "§7No active areas to display white lines.",

  // Errors
  "err.INVALID_PLAYER": "Invalid or disconnected player.",
  "err.INVALID_DRAFT": "Invalid area draft.",
  "err.CREATION_DISABLED": "Player area creation is disabled by admin.",
  "err.INVALID_DIMENSION": "Invalid dimension.",
  "err.INVALID_SHAPE": "Invalid shape.",
  "err.INVALID_PRELOAD": "Invalid preload value.",
  "err.PRELOAD_FORBIDDEN": "Only admins may enable startup preload.",
  "err.INVALID_PRESET": "Invalid usage preset.",
  "err.INVALID_COORDINATES": "Invalid coordinates.",
  "err.COORDINATES_OUT_OF_BOUNDS": "Coordinates exceed world bounds (±30,000,000).",
  "err.BEDROCK_RECT_CHUNK_LIMIT": "Bedrock hard cap exceeded (max 100 chunks per rectangle).",
  "err.RECT_CHUNKS_EXCEEDED": "Rectangle exceeds configured limit ({requested}/{limit} chunks).",
  "err.INVALID_CIRCLE_RADIUS": "Circle radius must be an integer between 0 and 4.",
  "err.CIRCLE_RADIUS_EXCEEDED": "Radius exceeds server limit ({requested}/{limit}).",
  "err.BEDROCK_GLOBAL_AREA_LIMIT": "Bedrock hard cap reached (10 global areas).",
  "err.GLOBAL_AREA_LIMIT_EXCEEDED": "Global area limit reached ({current}/{limit}).",
  "err.GLOBAL_CHUNK_LIMIT_EXCEEDED": "Global chunk/RAM limit reached ({current}+{requested}/{limit}).",
  "err.PLAYER_AREA_LIMIT_EXCEEDED": "Your area limit is reached ({current}/{limit}).",
  "err.PLAYER_CHUNK_LIMIT_EXCEEDED": "Your chunk limit is reached ({current}+{requested}/{limit}).",
  "err.INVALID_CMD_NAME": "Invalid technical identifier.",
  "err.DUPLICATE_CMD_NAME": "Technical identifier already exists.",
  "err.DUPLICATE_AREA_BOUNDS": "An area already exists with those exact chunk bounds.",
  "err.AREA_NOT_FOUND": "Area not found.",
  "err.FORBIDDEN_NOT_OWNER": "You can only manage your own areas.",
  "err.FORBIDDEN_ADMIN_ONLY": "Admin-only action.",
  "err.UNKNOWN_POLICY_KEY": "Unknown policy key.",
  "err.INVALID_POLICY_VALUE": "Invalid policy value.",
  "err.ENGINE_COMMAND_FAILED": "Failed to execute /tickingarea on BDS engine.",
  "err.STATE_PERSISTENCE_FAILED": "Failed to save state; change rolled back.",
  "err.PURGE_NOT_CONFIRMED": "Purge cancelled: double confirmation required.",
  "err.UNKNOWN": "Operation rejected ({code}).",

  // Admin panel
  "admin.title": "Admin Panel — Server",
  "admin.dashboard": "§7Global Areas: §f{areas}/{maxAreas} §8| §7Chunks: §f{chunks}/{maxChunks}\n§7Est. RAM (BDS): §e~{ram} MB §8(@ {mbPerChunk} MB/chunk)\n§7DynamicProps: §f{dpBytes} B §8| §7Visual sessions: §f{visuals}\n§7Dimensions: §fOW:{ow} NE:{ne} EN:{en}",
  "admin.btn.all_areas": "All Player Areas ({count})",
  "admin.btn.revoke_player": "Revoke Player Areas",
  "admin.btn.policy": "Quotas & Policy (RAM)",
  "admin.btn.reconcile": "Reconcile Engine",
  "admin.btn.purge": "Emergency Purge All",
  "admin.btn.diagnostics": "Diagnostics & Metrics",
  "admin.all_areas.title": "All Player Areas ({count})",
  "admin.all_areas.empty": "§7No active areas on the server.",
  "admin.all_areas.item": "§c{name} §8({owner})\n§7{dim} • {chunks} ch • {preset}",
  "admin.all_areas.filter": "Filter Areas",
  "admin.filter.title": "Filter Areas",
  "admin.filter.dimension": "Dimension",
  "admin.filter.all": "All",
  "admin.filter.owner": "Owner (name/ID, blank = all)",
  "admin.revoke.title": "Revoke Player Areas",
  "admin.revoke.empty": "§7No players have active areas.",
  "admin.revoke.item": "§e{owner}\n§7{areas} area(s) • {chunks} chunks",
  "admin.revoke.confirm_title": "Revoke All: {owner}",
  "admin.revoke.confirm_body": "Remove all §e{areas}§r areas ({chunks} chunks) belonging to §c{owner}§r?",
  "admin.revoke.done": "§aRevoked {count} area(s) from {owner}.",
  "admin.policy.title": "Quotas & Policy (Galaxy A03s)",
  "admin.policy.maxGlobalAreas": "Max Global Areas (1-10)",
  "admin.policy.maxGlobalChunks": "Max Global Chunks (1-1000)",
  "admin.policy.maxAreasPerPlayer": "Max Areas per Player (1-10)",
  "admin.policy.maxChunksPerPlayer": "Max Chunks per Player (1-100)",
  "admin.policy.maxCircleRadius": "Max Circle Radius (0-4)",
  "admin.policy.maxRectChunks": "Max Rect Chunks (1-100)",
  "admin.policy.allowPlayerCreation": "Allow Player Creation",
  "admin.policy.allowPlayerPreload": "Allow Player Preload",
  "admin.policy.grantStarterItem": "Give Starter Item on Join",
  "admin.policy.mbPerChunk": "Estimated RAM (MB/chunk)",
  "admin.policy.defaultLanguage": "Default Language",
  "admin.policy.updated": "§aPolicy updated successfully!",
  "admin.reconcile.done": "§aReconciled: {verified} ok, {pruned} orphan(s) pruned, {unmanaged} external (engine={total}).",
  "admin.purge.step1_title": "Emergency Purge (1/2)",
  "admin.purge.step1_body": "§cWARNING: This removes ALL {areas} ticking areas ({chunks} chunks) across ALL dimensions to free RAM immediately. Proceed?",
  "admin.purge.step2_title": "Final Confirmation (2/2)",
  "admin.purge.step2_body": "§4Are you absolutely sure? All player areas will be wiped from BDS and storage.",
  "admin.purge.done": "§aPurge complete: {store} removed from store, {engine} from engine.",
  "admin.diag.title": "Diagnostics & Telemetry",
  "admin.diag.body": "§7Pub/Sub: §fqueued={queued}, proc={proc}, drop={drop}, coal={coal}, err={err}\n§7Map Cache: §f{cacheEntries}/{cacheMax} (hits={hits}, misses={misses})\n§7Demarcation: §f{demarc} session(s)\n§7Logs: §f{logSize}/{logCap} (errors={logErr})\n§7Recent:\n{recent}",
});

export const LOCALE_CATALOGS = Object.freeze({
  pt_BR: PT_BR,
  en_US: EN_US,
});

/**
 * Translate a key in the given locale with `{token}` interpolation.
 * @param {string} key
 * @param {Record<string, unknown>} [params]
 * @param {string} [lang="pt_BR"]
 * @returns {string}
 */
export function t(key, params = {}, lang = "pt_BR") {
  const catalog = LOCALE_CATALOGS[lang] ?? PT_BR;
  let template = catalog[key] ?? PT_BR[key] ?? key;
  if (!params || typeof params !== "object") return template;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, token) => {
    if (Object.prototype.hasOwnProperty.call(params, token) && params[token] !== undefined) {
      return String(params[token]);
    }
    return match;
  });
}

/**
 * Format a dimension ID nicely for display.
 * @param {string} dimensionId
 * @param {string} [lang="pt_BR"]
 * @returns {string}
 */
export function formatDimension(dimensionId, lang = "pt_BR") {
  if (dimensionId === "minecraft:nether") return t("common.nether", {}, lang);
  if (dimensionId === "minecraft:the_end") return t("common.the_end", {}, lang);
  return t("common.overworld", {}, lang);
}

/**
 * Format a preset ID nicely for display.
 * @param {string} preset
 * @param {string} [lang="pt_BR"]
 * @returns {string}
 */
export function formatPreset(preset, lang = "pt_BR") {
  return t(`preset.${preset}`, {}, lang);
}

/**
 * Format a validation/engine error code into a localized human message.
 * @param {string} code
 * @param {Record<string, unknown>} [details]
 * @param {string} [lang="pt_BR"]
 * @returns {string}
 */
export function formatError(code, details = null, lang = "pt_BR") {
  const key = `err.${code}`;
  const catalog = LOCALE_CATALOGS[lang] ?? PT_BR;
  if (Object.prototype.hasOwnProperty.call(catalog, key)) {
    return t(key, details && typeof details === "object" ? details : {}, lang);
  }
  return t("err.UNKNOWN", { code: String(code ?? "UNKNOWN") }, lang);
}

/**
 * Create an i18n helper bound to a stateStore so defaultLanguage changes take effect immediately.
 * @param {{ getPolicy?: () => { defaultLanguage?: string } }} [stateStore]
 */
export function createI18n(stateStore) {
  function getLang(playerLang) {
    if (playerLang === "pt_BR" || playerLang === "en_US") return playerLang;
    const pol = stateStore?.getPolicy?.();
    return pol?.defaultLanguage === "en_US" ? "en_US" : "pt_BR";
  }

  return Object.freeze({
    SUPPORTED_LANGUAGES,
    getLang,
    t: (key, params = {}, playerLang) => t(key, params, getLang(playerLang)),
    formatDimension: (dimId, playerLang) => formatDimension(dimId, getLang(playerLang)),
    formatPreset: (preset, playerLang) => formatPreset(preset, getLang(playerLang)),
    formatError: (code, details, playerLang) => formatError(code, details, getLang(playerLang)),
  });
}
