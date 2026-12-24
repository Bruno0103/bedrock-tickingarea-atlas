# Guia do Jogador e do Administrador — Bedrock TickingArea Atlas

> **Versão:** `1.1.0` · **Plataforma:** Minecraft Bedrock `26.70` / BDS `1.26.70.3`
> **Perfil padrão:** Samsung Galaxy A03s (`6` áreas globais, `32` chunks globais, `~160 MB` RAM estimada)

---

## 1. Como Abrir o Atlas

Existem duas formas equivalentes (ambas funcionam com `allow-cheats=false`):

1. **Item Survival (`ta:control_atlas`):** entregue automaticamente no primeiro join (quando `grantStarterItem` está ativo). Também pode ser fabricado na bancada ou usado na barra rápida.
2. **Comando customizado (`/ta:atlas`):** registrado com `cheatsRequired: false` e `CommandPermissionLevel.Any`.

---

## 2. Guia do Jogador

### 2.1 Menu Principal
- **Criar Nova Área:** inicia o fluxo guiado com prévia visual e partículas antes da confirmação.
- **Ver Mapa Interativo:** abre o mapa 13×13 chunks da dimensão atual com controles `▲ Norte`, `▼ Sul`, `▶ Leste`, `◀ Oeste` e `◎ Centralizar`.
- **Minhas Áreas (`N`):** lista apenas as áreas pertencentes a você.
- **Idioma (`pt_BR` / `en_US`):** alterna o idioma da interface em tempo real.
- *(O botão **Painel Admin** só aparece para administradores reais.)*

### 2.2 Criar Área com Prévia e Demarcação
1. Informe um **Nome** amigável (até 32 caracteres; códigos `§` e caracteres de controle são removidos automaticamente).
2. Escolha a **Forma**:
   - **Retângulo (`W×D`):** largura e profundidade em chunks centradas na sua posição.
   - **Círculo (Raio):** área quadrada `(2r + 1)²` chunks conforme regra nativa do `/tickingarea` (`r=0 → 1`, `r=1 → 9`, `r=4 → 81`).
3. Escolha o **Preset de Uso** (tag organizacional para ajudar jogadores e admins):
   - **Farm AFK (`afk_farm`):** fornalhas, plantações mecânicas, coletores com funil e farms baseadas em redstone.
   - **Redstone (`redstone`):** relógios, sistemas de triagem, portas e circuitos grandes.
   - **Trabalho (`work`):** bases em construção, áreas de armazenamento ou projetos ativos.
   - **Reset de Interações (`reset`):** mantém chunks carregados para timers/comportamentos de interação sem exigir presença do jogador.
4. Na tela de **Prévia**, o addon:
   - Exibe o **mapa 13×13** destacando a prévia em ciano (`§b▓`), suas áreas em verde (`§a▓`), áreas de outros jogadores em vermelho (`§c▒`), sobreposições em amarelo (`§e▒`) e chunks não carregados em cinza (`§8░`).
   - Emite **partículas privadas** (`ta:border_marker`) visíveis **apenas para você** demarcando o perímetro e os cantos no mundo.
   - Mostra o custo estimado em chunks e MB de RAM antes de gravar qualquer comando.
5. Escolha **Confirmar e Criar**, **Ajustar Área** ou **Cancelar Prévia** (cancelar/confirmar/expirar em 30s desliga imediatamente todas as partículas).

### 2.3 Limitações Honestas do `/tickingarea` no Bedrock
Como o addon usa exclusivamente o `/tickingarea` nativo (zero bots/entidades falsas):
- ✅ **Funciona sem jogador perto:** redstone, hoppers, fornalhas, pistões, linhas de comando e chunks de trabalho.
- ⚠️ **Depende de jogador nas proximidades (regra vanilla do Bedrock):** *random ticks* (crescimento natural de plantações/cana/árvores) e *spawning natural de mobs* exigem um jogador real dentro da distância de simulação.

### 2.4 Gerenciar Suas Áreas
Em **Minhas Áreas**, toque em uma área para:
- **Destacar Bordas:** exibe partículas verdes por ~10s visíveis apenas para você.
- **Ver no Mapa:** centraliza o mapa 13×13 sobre os chunks da área.
- **Renomear / Preset:** altera nome amigável e tag de preset sem precisar remover/recriar no motor.
- **Remover Área:** exige confirmação e libera imediatamente os chunks da sua cota e da RAM do servidor.

> **Dica de navegação:** clicar em **Voltar** sobe um nível de menu; fechar com **ESC** encerra toda a interface e libera o lock imediatamente.

---

## 3. Guia do Administrador

### 3.1 Quem tem Acesso Admin?
A permissão é sempre verificada no servidor (`engine/quota_guard.js` e `engine/ticking_adapter.js`):
- `playerPermissionLevel === Operator` (`2`)
- `commandPermissionLevel >= GameDirectors` (`1`+)
- Tag allowlisted opcional (`ta_admin` por padrão)

> **Segurança:** `PlayerPermissionLevel.Custom` (`3`) **não** concede acesso admin. Se um administrador for rebaixado no meio de uma tela aberta, a ação falha fechada ao confirmar (proteção TOCTOU).

### 3.2 Ferramentas do Painel Admin
1. **Dashboard Global:** mostra áreas globais (`X/máx`), chunks globais (`X/máx`), RAM estimada (`MB`), bytes usados em Dynamic Properties, sessões visuais ativas e contagem por dimensão (`OW`, `NE`, `EN`).
2. **Todas as Áreas (`N`):** lista áreas de **todos** os jogadores com filtro por **Dimensão** (`Todas`, `Overworld`, `Nether`, `The End`) e **Dono** (nome ou ID). Permite inspecionar no mapa, destacar privativamente (invisível ao dono da área) ou revogar uma área individual.
3. **Revogar Áreas do Jogador:** remove em lote todas as áreas de um único jogador mediante confirmação.
4. **Cotas e Política (RAM):** editor ao vivo salvo em `ta:v1:policy` (sobrevive a reinícios do BDS):
   - `maxGlobalAreas` (1–10), `maxGlobalChunks` (1–1000)
   - `maxAreasPerPlayer` (1–10), `maxChunksPerPlayer` (1–100)
   - `maxCircleRadius` (0–4), `maxRectChunks` (1–100)
   - `allowPlayerCreation`, `allowPlayerPreload`, `grantStarterItem`
   - `mbPerChunk` (estimativa de RAM exibida no dashboard)
   - `defaultLanguage` (`pt_BR` / `en_US`)
5. **Reconciliar Motor:** executa verificação não-destrutiva (`tickingarea preload <cmdName>` sem argumento booleano + `tickingarea list all-dimensions`) para limpar registros órfãos caso alguém tenha removido áreas pelo console do BDS, sem alterar áreas criadas externamente.
6. **Purga de Emergência (Remover Todas):** exige **dupla confirmação** (`1/2` e `2/2`). Remove todas as áreas em Overworld, Nether e The End, apaga os shards de persistência e interrompe imediatamente quaisquer destaques ativos para recuperar RAM em segundos.
7. **Diagnóstico e Métricas:** exibe contadores do Pub/Sub (`queued`, `proc`, `drop`, `coal`, `err`), taxa de acerto do cache do mapa, sessões de demarcação ativas e os 5 logs mais recentes do ring buffer.

---

## 4. Resolução Rápida de Problemas

| Sintoma | Causa provável | Ação |
|---|---|---|
| "Limite global de chunks/RAM atingido" | Servidor chegou em `maxGlobalChunks` (32 padrão) | Peça a um jogador para remover área ociosa ou revogue/ajuste no Painel Admin |
| "Apenas administradores podem ativar preload" | `allowPlayerPreload` está `false` | Comportamento intencional para proteger o boot no Galaxy A03s |
| Área sumiu após comando no console BDS | Alguém rodou `tickingarea remove` externamente | Clique em **Reconciliar Motor** no Painel Admin |
| Menu não abriu ao clicar no item | Jogador está com outra UI aberta (`UserBusy`) | Feche o chat/inventário e tente novamente |
| Partículas não aparecem | `ta:border_marker` indisponível ou chunk não carregado | O addon faz fallback automático para `minecraft:colored_flame_particle` em chunks carregados |
