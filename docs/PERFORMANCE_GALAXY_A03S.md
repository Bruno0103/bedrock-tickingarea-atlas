# Guia de Desempenho — Samsung Galaxy A03s (4 GB RAM)

> **Hardware alvo:** Samsung Galaxy A03s (`4 GB` RAM total — MediaTek Helio P35 / ARM64)
> **Orçamento disponível:** `~1,5 GB` Android/sistema + `~0,5 GB` BDS base = **`< 2,0 GB` de RAM livre** para jogadores, entidades, plugins e ticking areas.

---

## 1. Matemática de Memória e Por Que o Padrão é 32 Chunks

No Bedrock Dedicated Server (BDS) em Android/ARM, cada chunk mantido carregado com entidades, block entities, buffers de simulação e caches de seção consome tipicamente **3–8 MB** (pior caso com farms de funis/redstone/baús). Este addon usa **`mbPerChunk = 5.0` MB** como estimativa conservadora padrão:

| Cenário | Áreas Globais | Chunks Globais | RAM Est. (5 MB/ch) | Margem Restante (< 2 GB livre) | Recomendação A03s |
|---|---:|---:|---:|---:|---|
| Ocioso | 0 | 0 | 0 MB | ~2.000 MB | Baseline |
| **Leve (2 jogadores)** | 4 | 16 | ~80 MB | ~1.920 MB | Muito seguro |
| **Padrão A03s (recomendado)** | **6** | **32** | **~160 MB** | **~1.840 MB** | **Ótimo equilíbrio** |
| Moderado (ajustado pelo Admin) | 8 | 48 | ~240 MB | ~1.760 MB | Aceitável com poucos jogadores |
| Alto risco (limite Bedrock) | 10 | 100–1.000 | 500–5.000 MB | **Risco de OOM / Kill do Android** | **Evite no A03s** |

> O padrão **`6` áreas / `32` chunks / `preload = false`** garante que jogadores consigam manter farms AFK, redstone e áreas de trabalho ativas **sem** acionar o *Low Memory Killer* (LMK) do Android durante picos de exploração ou reinício do BDS.

---

## 2. Otimizações Arquiteturais Integradas ao Addon

1. **Zero intervalos ociosos (`0` ticks/s em repouso):**
   - O barramento `core/pubsub.js` agenda um único `system.run` na transição `0 → 1` da fila e volta a dormir assim que drena.
   - `visual/demarcation.js` só cria `system.runInterval` enquanto existe pelo menos 1 prévia ou destaque ativo; ao terminar/expirar/sair, o intervalo é cancelado imediatamente com `system.clearRun`.
2. **Partículas privadas e com teto rígido:**
   - Demarcação prioriza `player.spawnParticle("ta:border_marker", ...)` (reaproveitando o atlas vanilla `textures/particle/particles`, **zero PNG adicional em RAM**).
   - Máximo de **`48` partículas por atualização** (`maxParticlesPerRefresh`) a cada **`10` ticks** (`particleIntervalTicks`), expirando automaticamente em **`600` ticks (30s)** (`previewTtlTicks`).
3. **Mapa on-demand cooperativo (Watchdog-safe):**
   - Nenhuma varredura contínua em segundo plano ou renderização de minimapa em HUD.
   - `visual/map_renderer.js` usa `system.runJob` processando **`24` colunas por tick** (`mapScanColsPerTick`) com cache LRU+TTL em RAM limitado a **`256` entradas** (`mapTileCacheMaxEntries`, TTL 5 min). Chunks não carregados nunca são cacheados nem forçados a carregar.
4. **Ring buffer e fila limitados:**
   - `core/logger.js` usa ring buffer circular fixo de **`200` entradas** (~64 KB máximo, sobrescrita O(1)).
   - `core/pubsub.js` limita a fila em **`256` eventos** e **`32` eventos/tick**, com coalescing por jogador para eventos visuais/mapa.
5. **Persistência sharded enxuta:**
   - Cada área ocupa ~320–450 bytes em `ta:v1:area:<id>` (com teto de segurança `< 16.384` bytes UTF-8).
   - No teto padrão de 6 áreas, todo o estado persistido do addon usa **menos de 3 KB** no World Dynamic Properties.

---

## 3. Recomendações de `server.properties` (BDS no A03s)

Ajustes recomendados para acompanhar o addon em 4 GB de RAM:

```properties
allow-cheats=false
view-distance=8
tick-distance=4
max-players=6
max-threads=4
compression-threshold=256
player-idle-timeout=30
```

- **`view-distance=8` e `tick-distance=4`** reduzem drasticamente o custo por jogador explorando, sobrando folga para os `32` chunks de `/tickingarea`.
- **`allow-cheats=false`** mantém compatibilidade máxima com o modo survival.

---

## 4. Procedimento de Alívio Rápido de RAM (Painel Admin)

Se o Android começar a apresentar lentidão ou avisos de memória:

1. Abra o **Atlas** → **Painel Admin** → **Todas as Áreas** e revogue áreas grandes ou inativas.
2. Em **Cotas e Política (RAM)**, reduza temporariamente `maxGlobalChunks` (ex.: `32 → 16`) e desative `allowPlayerCreation` se necessário. *(Áreas existentes são preservadas, novas criações acima do teto são bloqueadas.)*
3. Em caso crítico de crise de memória, use **Purga de Emergência (Remover Todas)** com dupla confirmação (`1/2` → `2/2`) para liberar todos os chunks imediatamente em todas as dimensões.
4. Em **Diagnóstico e Métricas**, confira `drop`, `err` e o uso do cache do mapa para validar a estabilidade pós-alívio.
