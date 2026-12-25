# FlowNotes — Roadmap Maestro de Desarrollo (Fases 1 a 5)

- **Spec de Diseño:** [2026-12-20-flownotes-design.md](../specs/2026-12-20-flownotes-design.md)
- **Estrategia de Planificación:** Desarrollo incremental en **5 fases verticales**. Cada fase produce una aplicación Tauri v2 compilable, probada y usable en macOS. El plan detallado de **Fase 1** ya está escrito; los planes detallados de las Fases 2 a 5 se redactan justo al iniciar cada fase para apoyarse en las interfaces reales ya probadas en la fase previa y evitar deriva.

---

## Vista Panorámica de las 5 Fases

| Fase | Nombre | Módulos Cubiertos | Entregable Verificable en macOS | Plan Detallado |
| :--- | :--- | :--- | :--- | :--- |
| **Fase 1** | **Fundación, Shell Notion, Vault `.md` y Editor Core** | Tauri v2 + React + Tailwind v4, Tokens Light/Dark Notion, Pestañas múltiples, Sidebar árbol, Topbar breadcrumbs, `Cmd+K`, Vault `.md` + SQLite WAL/FTS5 + Watcher, Editor TipTap core + `[[WikiLinks]]` + Backlinks, Papelera + Historial + Auto-backups `.zip` | App de escritorio utilizable para organizar carpetas reales, tomar notas Markdown estilo Notion con Light/Dark, buscar en <20ms y recuperar versiones/backups sin pérdida de datos. | [2026-12-20-phase-1-core-shell-vault-editor.md](2026-12-20-phase-1-core-shell-vault-editor.md) |
| **Fase 2** | **Diferenciadores del Editor (`SmartTable` y `Typst`)** | Nodo `SmartTable` en TipTap (6 tipos de columna, ordenar, filtrar rápido, serialización híbrida GFM/JSON), Motor `typst_engine.rs` (`typst` + `typst-svg` + `typst-assets` con caché SHA-256), Nodos Typst inline (`$...$`) y bloque (`/typst` / `$$`) | Tablas inteligentes creadas en 1 clic con `/tabla` (Texto plano, Checkbox, Tag pastel, Estado, Fecha, Número) y fórmulas/bloques Typst renderizados a SVG offline en milisegundos. | Se genera al completar Fase 1 |
| **Fase 3** | **Agenda Unificada, Side Peek e Inicio** | `agenda.rs` (Eventos + Tareas + Recurrencias + `tags.json`), Índice SQLite de agenda, Vistas Calendario (Mes/Semana con drag-and-drop), Lista cronológica y Tablero Kanban, Drawer de Tareas sin fecha, Side Peek con TipTap completo, Dashboard `Inicio` conectado en vivo | Agenda universitaria y docente completa con selector *"Solo esta ocurrencia / Toda la serie"*, Side Peek con editor de bloques dentro de cada clase/tarea y pantalla de `Inicio` funcional. | Se genera al completar Fase 2 |
| **Fase 4** | **Pizarra Espacial de Post-its** | `postits.rs` (`.flownotes/postits.json`), Lienzo 2D pan/zoom, Tarjetas pastel X/Y redimensionables con mini-checklists, Marcos/Grupos contenedores, Atajo global `Cmd+Shift+N`, Post-its fijados en `Inicio`, Promoción en 1 clic a Página `.md` o Tarea | Captura de ideas en 2 segundos desde cualquier pantalla, organización visual espacial en grupos y conversión directa en apuntes o tareas de agenda. | Se genera al completar Fase 3 |
| **Fase 5** | **Vista de Grafo Interactivo, Pulido UX y Release macOS** | `GraphView` (`react-force-graph-2d` en paleta Notion Light/Dark, filtros por carpeta/tag, ocultar huérfanas, enlace opcional a Agenda), Auditoría de teclado/accesibilidad, Benchmark 1,000+ notas, Empaquetado `.app` / `.dmg` | Mapa de conocimiento interactivo completo, experiencia pulida para uso diario intensivo y paquete instalable `.dmg` para macOS. | Se genera al completar Fase 4 |

---

## Alcance Detallado y Criterios de Salida por Fase

### Fase 1: Fundación, Shell Notion, Vault `.md` y Editor Core
- **Incluye:**
  - Scaffolding Tauri v2 (`rustc >= 1.96`), React 19, TypeScript `strict: true`, Tailwind CSS v4, `@fontsource/inter`.
  - Paleta exacta Notion Light/Dark (`tokens.css`) y textos centralizados en español (`src/i18n/es.ts`).
  - Chrome de escritorio: Barra de pestañas múltiples (`Cmd+T`, `Cmd+W`, `Cmd+1..9`, `Cmd+Click`), Sidebar colapsable (`Cmd+\`) con `Favoritos` y árbol real `Carpetas y Páginas`, Topbar con breadcrumbs, `SidePeekDrawer` base (reutilizado en Fases 1–3) y `CommandPalette` (`Cmd+K`).
  - Backend Rust: escrituras atómicas (`temp + sync_all + rename`), frontmatter YAML con ULID, sincronización H1 ↔ archivo `.md` sanitizado + reescritura de `[[WikiLinks]]`, SQLite WAL + FTS5 insensible a tildes fuera del Vault, watcher `notify` con supresión de eco, Papelera, Historial de versiones (máx. 30 snapshots por nota) y Auto-backups `.zip` diarios rotativos (14 días).
  - Editor TipTap base: `/menu` (Párrafo, H1–H3, listas, checklist, Toggle `<details>`, Callout 9 colores, Código `lowlight`, Cita, Divisor, Imágenes locales en `.flownotes/assets/`), Bubble Menu, manija `⋮⋮`, autocompletado `[[WikiLinks]]` y panel de Backlinks.
- **Criterio de salida (*Definition of Done*):** `cargo test`, `npx vitest run`, `npm run build` y `cargo check` pasan al 100%; el flujo completo crear carpeta → crear nota → editar H1 → crear `[[WikiLink]]` → buscar con `Cmd+K` → borrar a Papelera → restaurar → generar y restaurar backup funciona end-to-end.

### Fase 2: Diferenciadores del Editor (`SmartTable` y `Typst`)
- **Incluye:**
  - Extensión `SmartTable`: `/tabla` inserta 3×3 al instante; cabecera de columna editable en 1 clic (`Texto` plano rápido, `Checkbox`, `Tag`, `Estado`, `Fecha`, `Número`), ordenamiento asc/desc, filtro rápido, `+ Fila` / `+ Columna` en hover, redimensionamiento de columnas y serialización híbrida (GFM vs. ```` ```flownotes-table ````).
  - Motor `typst_engine.rs` con `typst`, `typst-svg`, `typst-assets`, `World` en memoria, adaptación automática Light/Dark, caché LRU + SQLite `typst_cache`, nodo inline `$...$` con popover y bloque `/typst` (`$$...$$`).
- **Criterio de salida:** Round-trip Markdown ↔ TipTap preserva 100% de tablas inteligentes y bloques Typst sin pérdida; fórmulas Typst complejas compilan offline en <50ms en caché caliente y muestran errores legibles sin borrar el último SVG válido.

### Fase 3: Agenda Unificada, Side Peek e Inicio
- **Incluye:**
  - `agenda.rs`: CRUD atómico en `.flownotes/agenda/*.json`, catálogo editable `.flownotes/tags.json`, expansión de recurrencias (diaria/semanal/mensual) y manejo de excepciones (`excludedDates` + `seriesId`) con diálogo *"Solo esta ocurrencia / Toda la serie"*.
  - 3 vistas en `AgendaWorkspace`: Calendario Mes/Semana (con drag-and-drop entre días y desde el drawer de tareas sin fecha), Lista cronológica (`Atrasadas` solo tareas, `Hoy`, `Mañana`, `Esta semana`, `Próximamente` 30 días, `Sin fecha`), y Tablero Kanban (1 tarjeta por próxima ocurrencia activa de serie).
  - `SidePeekDrawer` con el editor TipTap completo dentro de `AgendaItem`.
  - `HomeDashboard` (`Inicio`) con captura rápida, agenda de hoy/próximos 7 días, tareas sin fecha y páginas recientes/favoritos.
- **Criterio de salida:** Crear una clase recurrente de docencia, mover una ocurrencia puntual sin afectar la serie, tachar tareas desde `Inicio`, editar apuntes/tablas dentro del Side Peek y filtrar por tags funciona con tests unitarios Rust + UI pasando.

### Fase 4: Pizarra Espacial de Post-its
- **Incluye:**
  - `postits.rs` leyendo/escribiendo `.flownotes/postits.json` de forma atómica.
  - `PostitBoardCanvas` con pan/zoom suave (50%–150%), múltiples tableros, tarjetas pastel redimensionables en X/Y con mini-checklists, marcos/grupos contenedores que arrastran sus post-its internos.
  - Atajo global en la app `Cmd+Shift+N` (`QuickPostitModal`), widget `PinnedPostitsGrid` en `Inicio`, y acciones `promote_postit_to_note` / `promote_postit_to_task`.
- **Criterio de salida:** Arrastrar grupos/tarjetas se siente fluido a 60fps, los post-its fijados sincronizan bidireccionalmente con `Inicio`, y promover a `.md` o a Agenda crea archivos válidos e indexados en SQLite.

### Fase 5: Vista de Grafo Interactivo, Pulido UX y Release macOS
- **Incluye:**
  - `GraphView` (`react-force-graph-2d`) en paleta Notion Light/Dark, filtros por carpeta/tag, ocultar huérfanas, toggle de vínculos de Agenda, `Cmd+Click` para abrir nodos en pestaña nueva.
  - Benchmark con Vault sintético de 1,000+ notas `.md` (arranque e indexación <2s, búsqueda `Cmd+K` <20ms).
  - Pulido final de atajos de teclado, contraste Light/Dark, `Bienvenida.md` enriquecida y configuración de bundle macOS (`tauri build` → `.app` / `.dmg`).
- **Criterio de salida:** Bundle `.app`/`.dmg` generado sin errores ni dependencias de red externas, pasando todas las suites `cargo test` y `vitest`.
