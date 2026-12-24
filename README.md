# Bedrock TickingArea Atlas

Addon modular, leve e resiliente a atualizações para **Minecraft: Bedrock Edition 26.70** / **Bedrock Dedicated Server (BDS) 1.26.70.3**, projetado para gerenciar áreas carregadas (`/tickingarea`) em servidores com pouca memória RAM — especificamente dimensionado para um **Samsung Galaxy A03s (4 GB RAM total, < 2 GB livre para o BDS)**.

> **Idiomas suportados:** Português do Brasil (`pt_BR`, padrão) e Inglês (`en_US`), alternáveis no menu do jogo.

---

## Principais Recursos

- **Exclusivamente `/tickingarea` nativo:** toda área persistente usa `Dimension.runCommand("tickingarea ...")` síncrono (sem `/` inicial, sem `runCommandAsync`, sem `world.tickingAreaManager` e sem entidades/bots falsos carregadores de chunk).
- **Prévia com mapa, linhas brancas sobrepostas e deslocamento antes da confirmação:**
  - Mapa interativo **13×13 chunks** em Unicode (`█▓▒░` + códigos `§`) com paleta atualizada para Bedrock **26.70**, escaneamento cooperativo via `system.runJob` e cache LRU+TTL em RAM.
  - **Linhas brancas sobrepostas** (`ta_border_line_overlay` com `DisableDepthTest`, `DisableDepthWrite`, `DisableCulling` e `depthFunc: "Always"`) formando um wireframe 3D alinhado aos chunks, **visíveis para todos os jogadores** na dimensão e com **ativação/desativação pelo menu** (global ou por área), limite de partículas respeitado e **zero intervalos ativos quando ocioso**.
  - Durante a criação, é possível **desativar o menu para caminhar e visualizar a demarcação** antes de confirmar (reabrir o Atlas volta direto para a prévia) e **deslocar a seleção** (`Norte / Sul / Leste / Oeste`, passo `1/2/4` chunks, centralizar no jogador ou zerar).
- **Sobrevivência a atualizações:** zero APIs Beta, zero toggles experimentais, zero overrides de JSON UI (`ui/hud_screen.json` / `ui/server_form.json`), `"product_type": "addon"`, apenas `@minecraft/server` `2.3.0` e `@minecraft/server-ui` `2.0.0`.
- **Arquitetura modular desacoplada com Pub/Sub assíncrono:** 12 módulos ES independentes comunicando-se por 24 tópicos canônicos com backpressure, coalescing e isolamento de erros.
- **Controle de acesso e Painel Admin:**
  - Jogadores comuns gerenciam apenas suas próprias áreas usando o item **`ta:control_atlas`** (recebido no primeiro join ou craftável) ou o comando **`/ta:atlas`** (`cheatsRequired: false`).
  - O **Painel Admin** fica oculto para não-admins e todas as ações administrativas são revalidadas server-side (`playerPermissionLevel === Operator`, `commandPermissionLevel >= GameDirectors` ou tag `ta_admin`). `PlayerPermissionLevel.Custom` (`3`) **não** concede privilégios de admin.
- **Persistência sharded segura:** cada área fica em sua própria chave `ta:v1:area:<id>` (`< 16 KB`), evitando o limite de `32.767` bytes do Bedrock. Dados efêmeros (prévias, destaques, locks de UI, cache do mapa) permanecem exclusivamente em RAM.

---

## Perfil Padrão — Samsung Galaxy A03s (4 GB RAM)

No Galaxy A03s (~1,5 GB Android + ~0,5 GB BDS base = **< 2 GB livre**), os padrões conservadores protegem o servidor contra OOM:

| Política | Padrão A03s | Limite do motor Bedrock | Impacto estimado |
|---|---:|---:|---|
| Áreas globais (`maxGlobalAreas`) | **6** | 10 | Limite rígido de áreas simultâneas |
| Chunks globais (`maxGlobalChunks`) | **32** | 1.000 | ~160 MB (a `5,0 MB/chunk`) |
| Áreas por jogador (`maxAreasPerPlayer`) | **2** | 10 | Divisão justa entre jogadores |
| Chunks por jogador (`maxChunksPerPlayer`) | **12** | 100 | ≤ 60 MB por jogador |
| Raio máximo de círculo (`maxCircleRadius`) | **1** (`3×3 = 9` ch) | 4 (`9×9 = 81` ch) | Evita picos de RAM em um clique |
| Retângulo máximo (`maxRectChunks`) | **9** | 100 | Padrão seguro `3×3` |
| `preload` por jogador (`allowPlayerPreload`) | **false** | n/a | Restrito a Admin (evita pico no boot) |

Consulte [`docs/PERFORMANCE_GALAXY_A03S.md`](./docs/PERFORMANCE_GALAXY_A03S.md) para cálculos detalhados e `server.properties` recomendado.

---

## Nota Honesta sobre Conquistas (`MCPE-242529`)

Este addon foi construído seguindo **todas** as boas práticas para compatibilidade com conquistas: `"product_type": "addon"`, `allow-cheats=false`, zero toggles experimentais, zero APIs Beta e comando `/ta:atlas` com `cheatsRequired: false`.

Porém, desde o Bedrock **26.50** (mantido na **26.70**), a Mojang classificou no issue **`MCPE-242529`** como *Works As Intended* o comportamento de Behavior Packs externos com scripts desabilitarem conquistas dependendo da política/cliente/servidor. Consulte os detalhes completos em [`docs/ACHIEVEMENTS_MCPE_242529.md`](./docs/ACHIEVEMENTS_MCPE_242529.md).

---

## Instalação (BDS / Mundo)

1. Baixe `bedrock-tickingarea-atlas-v1.0.0.mcaddon` na página de **Releases** (ou gere localmente com `npm run build:strict`).
2. **Em um cliente Bedrock:** abra o arquivo `.mcaddon` para importar automaticamente o Behavior Pack (`BP`) e o Resource Pack (`RP`).
3. **Em um BDS (Samsung Galaxy A03s / Termux / Linux):**
   - Extraia os packs `BP` em `behavior_packs/` e `RP` em `resource_packs/`.
   - Adicione os UUIDs e versão `[1, 0, 0]` em `world_behavior_packs.json` e `world_resource_packs.json` do mundo:
     - BP UUID: `44974c93-8b33-4a91-9b23-248d2f73becb`
     - RP UUID: `0b5f6ebc-0f1b-4f58-a66c-80d99ae896c3`
   - Mantenha `allow-cheats=false` no `server.properties`.
4. No jogo, use o **Atlas de Controle TickingArea** (`ta:control_atlas`) recebido no primeiro join ou execute `/ta:atlas`.

### Receita de Craft (Survival)
Se perder o item inicial ou o admin desativar `grantStarterItem`, o item `ta:control_atlas` pode ser fabricado na bancada com **1 Bússola + 1 Papel + 1 Pó de Redstone** (ou basta usar `/ta:atlas`).

---

## Documentação

| Documento | Conteúdo |
|---|---|
| [`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md) | Arquitetura em camadas, diagramas Mermaid, invariantes e persistência sharded |
| [`docs/PUBSUB_TOPICS.md`](./docs/PUBSUB_TOPICS.md) | Catálogo completo dos 24 tópicos assíncronos, prioridades e payloads |
| [`docs/API_REFERENCE.md`](./docs/API_REFERENCE.md) | Assinaturas completas de módulos, métodos, schemas e harness de testes |
| [`docs/USER_ADMIN_GUIDE.md`](./docs/USER_ADMIN_GUIDE.md) | Manual do jogador e do administrador (farms AFK, redstone, trabalho, resets) |
| [`docs/PERFORMANCE_GALAXY_A03S.md`](./docs/PERFORMANCE_GALAXY_A03S.md) | Orçamento de 4 GB de RAM no Galaxy A03s e ajuste fino do BDS |
| [`docs/ACHIEVEMENTS_MCPE_242529.md`](./docs/ACHIEVEMENTS_MCPE_242529.md) | Análise técnica de conquistas no Bedrock 26.50–26.70 (`MCPE-242529`) |
| [`docs/MINIMAP_REFERENCE_ANALYSIS.md`](./docs/MINIMAP_REFERENCE_ANALYSIS.md) | Estudo comparativo dos 6 addons de minimapa Bedrock 26.70 analisados |
| [`CHANGELOG.md`](./CHANGELOG.md) | Histórico de versões |

---

## Desenvolvimento e Verificação

Requer **Node.js >= 22**.

```bash
# Testes unitários (harness determinístico @minecraft/server 2.3.0 + server-ui 2.0.0)
npm run test:unit

# Validação estrita de manifests, UUIDs, zero Beta, zero JSON UI overrides e i18n
npm run validate:strict

# Empacotamento e validação do arquivo .mcaddon
npm run build:strict

# Suíte E2E completa (160 testes em 4 tiers)
node tests/e2e/run_e2e.mjs --tier all
```

---

## Licença

[MIT](./LICENSE)
