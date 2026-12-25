# FlowNotes — Plan de Implementación: Calendario RFC 5545 / CalDAV-Ready y Shell Sidebar Completo

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Refactorizar el shell superior para elevar el sidebar a altura completa (`y = 0`) con pestañas alineadas tras la división vertical y sin pestaña fija de `Inicio`, e implementar el Calendario / Planner nativo RFC 5545 (`VEVENT`, `VTODO`, `RRULE`, `RDATE`, `EXDATE`, `RECURRENCE-ID`, `RELATED-TO`, `VALARM`, zonas horarias IANA) en Rust + React/Tailwind con paridad funcional diaria frente a Google Calendar, recordatorios locales y sincronización bidireccional Página ↔ Calendario.

**Architecture:** Rust administra `.flownotes/calendars/calendars.json` y archivos `.ics` (1 recurso por `UID`, formato CalDAV RFC 4791) con escrituras atómicas, preservación lossless de propiedades externas (`X-FLOWNOTES-DESC-HASH`), expansión DST-safe (`icalendar` + `rrule` + `chrono-tz`), índice SQLite externo `SCHEMA_VERSION = "2"` + FTS5, watcher con `EchoSuppressor`, Papelera con regeneración de `UID` ante colisión y scheduler Tokio de alarmas cada 30s. React renderiza un módulo de 3 paneles con tokens Notion exactos (`Día`/`Semana`/`Mes`/`Lista` + panel derecho de tareas + `CalendarItemSidePeek`), conecta `Inicio` y `Cmd+K`, y añade sincronización quirúrgica TipTap ↔ `.ics` (`<!-- fn-cal:<uid> -->` / `<!-- fn-event:<uid> -->`).

**Tech Stack:** Tauri v2, Rust (`rustc >= 1.96`, `icalendar`, `rrule`, `chrono`, `chrono-tz`, `iana-time-zone`, `rusqlite`, `tauri-plugin-notification`), React 19, TypeScript (`strict: true`), Vite, Tailwind CSS v4, TipTap v3, Zustand, Vitest.

**Spec:** [2026-12-22-calendar-caldav-design.md](../specs/2026-12-22-calendar-caldav-design.md)

## Global Constraints

- Textos de interfaz en **español**, centralizados en `src/i18n/es.ts`.
- Operación **100% offline**, 0 dependencias CDN/red en tiempo de ejecución y CSP estricta intacta en `src-tauri/tauri.conf.json`.
- Todos los DTOs IPC Rust ↔ TypeScript usan `#[serde(rename_all = "camelCase")]`.
- Los archivos `.ics` y `.md` dentro del Vault son la única fuente de verdad (escrituras atómicas `temp + sync_all + rename`); `index.db` permanece estrictamente fuera del Vault y se reconstruye automáticamente al subir `SCHEMA_VERSION` a `"2"`.
- Comandos Tauri con I/O pesado deben ser `async fn` delegando a `run_blocking`.
- Estética fiel a Notion Light/Dark usando exclusivamente los tokens de `src/styles/tokens.css` (sin librerías CSS externas de calendario).
- Cero pérdida silenciosa de datos: quitar una línea de checklist en `.md` solo limpia `X-FLOWNOTES-SOURCE-NOTE-ID` (no borra `.ics`); duplicar/pegar notas limpia `calUid`; cambios externos en `DESCRIPTION` ganan sobre `X-FLOWNOTES-BODY-MD` obsoleto vía `X-FLOWNOTES-DESC-HASH`.
- Sin `git` destructivo ni pushes remotos. Excluir `.worktrees/**` en `vitest.config.ts`.

## Review Focus

1. **Preservación de hora local ante DST (Task 2):** Un `VEVENT` semanal a las `08:00` en `America/New_York` que cruza un cambio de horario de verano debe mantener `08:00` hora local en todas sus ocurrencias.
2. **Divergencia externa de `DESCRIPTION` vs. `X-FLOWNOTES-BODY-MD` (Task 2):** Si un cliente CalDAV externo actualiza `DESCRIPTION` dejando intacto `X-FLOWNOTES-BODY-MD`, la discrepancia con `X-FLOWNOTES-DESC-HASH` debe adoptar el `DESCRIPTION` entrante y no descartarlo al volver a guardar.
3. **Nota duplicada o pegada intentando mutar un `VTODO` ajeno (Tasks 3 y 10):** `handleDuplicateNode` y el pegado en TipTap limpian `calUid`/`<!-- fn-cal:<uid> -->`, y Rust `save_note` ignora cambios sobre `<uid>.ics` si `X-FLOWNOTES-SOURCE-NOTE-ID != noteId`.
4. **Colisión de `UID` entre calendarios al importar `.ics` o restaurar desde Papelera (Tasks 3 y 4):** Importar un `.ics` con `UID` existente en otro calendario o restaurar un `CalendarItem` cuyo `UID` ya está activo clona con un nuevo `UID` (remapeando `RELATED-TO` dentro del lote), sin romper `PRIMARY KEY` ni sobrescribir el otro calendario.
5. **Bucle de eco y pérdida de cursor/ediciones no guardadas durante sync bidireccional (Tasks 5 y 10):** Completar un `VTODO` recurrente desde la nota o desde el Calendario mientras la nota tiene cambios sin guardar en otros párrafos debe parchear únicamente el `TaskItem` correspondiente vía transacción ProseMirror, sin recargar el documento completo ni disparar un eco.

---

## File Structure

### Backend Rust (`src-tauri/`)
- Modify: `src-tauri/Cargo.toml` — añadir `icalendar`, `rrule`, `chrono-tz`, `iana-time-zone`, `tauri-plugin-notification`.
- Modify: `src-tauri/capabilities/default.json` — añadir `"notification:default"`.
- Modify: `src-tauri/src/models.rs` — añadir `TrashKind::CalendarItem` y extender `SaveNoteResult` si aplica (`calendar_sync_patches`).
- Create: `src-tauri/src/calendar_models.rs` — DTOs serde `camelCase` del dominio de calendario y contratos IPC.
- Create: `src-tauri/src/calendar_ics.rs` — parser/serializer lossless RFC 5545 (`VEVENT`, `VTODO`, `VALARM`, `VTIMEZONE`, `X-FLOWNOTES-DESC-HASH`), expansión `RRULE`/`RDATE`/`EXDATE`/`RECURRENCE-ID` DST-safe y mutaciones `this`/`following`/`all`.
- Create: `src-tauri/src/calendar_store.rs` — persistencia atómica de `calendars.json` y `<cal-id>/<uid>.ics`, sanitización de `UID`, `import_ics` / `export_ics`, remapeo `RELATED-TO` y escáner/parcheador puro Markdown (`fn-cal` y `fn-event`).
- Modify: `src-tauri/src/trash.rs` — soporte `TrashKind::CalendarItem` con fallback a calendario por defecto y regeneración de `UID` ante colisión.
- Modify: `src-tauri/src/sqlite_index.rs` — `SCHEMA_VERSION = "2"`, tablas `calendars`, `calendar_items`, `calendar_items_fts`, `calendar_note_links`, `fired_alarms`, reindexación incremental/completa, búsqueda FTS5, `list_unscheduled_tasks`, `list_overdue_tasks` (lookback 90d colapsado), `get_note_calendar_items` e indexación de `[[WikiLinks]]` en `X-FLOWNOTES-BODY-MD`.
- Modify: `src-tauri/src/watcher.rs` — permitir `.flownotes/calendars/calendars.json` y `<cal-id>/*.ics`, reindexar y emitir `calendar://changed`.
- Create: `src-tauri/src/calendar_alarms.rs` — scheduler Tokio cada 30s para `VALARM` (`VALUE=DATE` anclado a `00:00` local, timed a `DTSTART`/`DUE`/`RELATED=END`), dedup `fired_alarms`, notificación nativa macOS + `calendar://alarm-fired`.
- Modify: `src-tauri/src/lib.rs` — registrar módulo, plugin de notificaciones, 17 comandos IPC async, sync bidireccional dentro de `save_note` y ciclo de vida del scheduler de alarmas al cambiar Vault.

### Frontend (`src/`)
- Modify: `vitest.config.ts` — excluir `.worktrees/**`.
- Modify: `src/i18n/es.ts` — textos en español de Calendario, recurrencias, preferencias, recordatorios e integración de editor.
- Modify: `src/lib/types.ts` — tipos TypeScript espejo de `calendar_models.rs`.
- Modify: `src/lib/ipc.ts` — wrappers IPC y listeners `calendar://changed`, `calendar://note-task-synced`, `calendar://alarm-fired`.
- Modify: `src/stores/tabsStore.ts` — `activeTabId: string | null` (`null` = `Inicio`, sin pestaña fija `Inicio`), `openHome()`, `SidePeekState` discriminado (`note | calendarItem`), `openCalendarSidePeek`.
- Create: `src/stores/calendarStore.ts` — estado React/Zustand de calendarios, preferencias, ocurrencias, tareas atrasadas/sin fecha, filtros, vistas, popover rápido y suscripciones a eventos Tauri.
- Modify: `src/stores/workspaceStore.ts` — propagar `calendarSyncPatches` devueltos por `saveNote`.
- Modify: `src/components/shell/Sidebar.tsx`, `TitlebarTabs.tsx`, `Topbar.tsx`, `src/App.tsx` — sidebar a altura completa con franja `38px` macOS + `«`, botón `Calendario` debajo de `Inicio`, pestañas alineadas tras la división sin `Inicio`, `Topbar` solo en notas, `Cmd+Shift+C`, limpieza `fn-cal` en `handleDuplicateNode`.
- Create: `src/components/calendar/CalendarWorkspace.tsx` — layout 3 paneles, barra superior, atajos (`D`/`W`/`M`/`A`/`T`/`←`/`→`/`C`/`Esc`) y drag-and-drop coordinator.
- Create: `src/components/calendar/CalendarLeftPanel.tsx` — mini-mes navegable, lista de calendarios, `+ Nuevo calendario`, `Importar .ics`, engranaje de preferencias.
- Create: `src/components/calendar/CalendarTimeGrid.tsx` — vistas Día y Semana con bandeja todo-el-día/vencimientos, línea hora actual, layout en columnas para solapes, crear/mover/redimensionar (snap 15m) y drop time-blocking.
- Create: `src/components/calendar/CalendarMonthView.tsx` — cuadrícula 5–6 semanas × 7 días, barras multi-día, `+N más`, drag entre días.
- Create: `src/components/calendar/CalendarListView.tsx` — lista cronológica (`Atrasadas` colapsadas + ventana 30 días paginada).
- Create: `src/components/calendar/CalendarTasksPanel.tsx` — panel derecho (`Atrasadas`, `Próximas`, `Sin fecha`, `Completadas`), alta rápida y fuente drag.
- Create: `src/components/calendar/QuickCreatePopover.tsx` — creación rápida `Evento | Tarea`.
- Create: `src/components/calendar/RecurrenceBuilder.tsx` — presets + constructor visual `RRULE`.
- Create: `src/components/calendar/RecurrenceScopeModal.tsx` — diálogo 3 alcances (*"Solo esta ocurrencia / Esta y las siguientes / Toda la serie"*).
- Create: `src/components/calendar/CalendarItemSidePeek.tsx` — detalle completo RFC 5545, `DUE` + `DTSTART`/duración, `RELATED-TO`, *"Tareas de este evento"*, *"Páginas vinculadas"*, exportar `.ics`, eliminar y editor TipTap reutilizable.
- Modify: `src/components/shell/SidePeekDrawer.tsx` — soportar unión discriminada `note | calendarItem`.
- Modify: `src/components/settings/SettingsModal.tsx` — sección de preferencias de calendario (`weekStartsOn`, `defaultTimezone`, `displayTimezone`).
- Modify: `src/components/home/HomeBaseView.tsx` — tarjeta en vivo *"Agenda de hoy y próximos 7 días"* + *"Tareas pendientes"* + `+ Evento / Tarea` + `Ver calendario →`.
- Modify: `src/components/shell/CommandPalette.tsx` — sección de resultados de Calendario vía `searchCalendarItems`.
- Modify: `src/lib/markdownCodec.ts` — round-trip de `<!-- fn-cal:<uid> -->` en `TaskItem` y `<!-- fn-event:<uid> -->` como `calendarEventEmbed`.
- Create: `src/components/editor/CalendarTaskItemView.tsx` — NodeView de `TaskItem` con botón hover `📅` y chip en vivo.
- Create: `src/components/editor/ScheduleTaskPopover.tsx` — popover de programación y vínculo `RELATED-TO` para `/tarea` y checkboxes.
- Create: `src/components/editor/CalendarEventEmbedNode.ts` — bloque atómico `/evento` (y selector *Crear nuevo / Vincular existente*).
- Modify: `src/components/editor/SlashMenu.tsx`, `NotionEditor.tsx`, `BacklinksPanel.tsx` — comandos `/tarea` y `/evento`, parches ProseMirror quirúrgicos en sync, limpieza `calUid` en pegado y subsección *"Eventos y tareas vinculados"*.

---

### Task 1: Shell Chrome Refactor (Sidebar a Altura Completa, Pestañas sin `Inicio`, Entrada `Calendario`) & `vitest.config.ts`

**Files:**
- Modify: `vitest.config.ts`
- Modify: `src/i18n/es.ts`
- Modify: `src/stores/tabsStore.ts`
- Modify: `src/components/shell/Sidebar.tsx`
- Modify: `src/components/shell/TitlebarTabs.tsx`
- Modify: `src/components/shell/Topbar.tsx`
- Modify: `src/App.tsx`
- Modify: `src/stores/__tests__/tabsStore.test.ts`
- Modify: `src/components/shell/__tests__/TitlebarTabs.test.tsx`
- Modify: `src/components/shell/__tests__/Topbar.test.tsx`
- Create: `src/components/shell/__tests__/Sidebar.test.tsx`

**Interfaces:**
- Produces en `src/stores/tabsStore.ts`:
  - `type SidePeekState = { kind: "note"; noteId: string; title?: string; relPath?: string } | { kind: "calendarItem"; uid: string; occurrenceStart?: string; title?: string }`
  - `tabs: TabItem[]` (inicia `[]`, **sin** `HOME_TAB`), `activeTabId: string | null` (inicia `null` = vista `Inicio`).
  - `openHome(): void` (pone `activeTabId: null`).
  - `openCalendarSidePeek(uid: string, meta?: { occurrenceStart?: string; title?: string }): void`.
  - `openTab(input: OpenTabInput): string` (ignora `kind: "home"` llamando `openHome()` y retornando `""`; `closeTab` sobre la última pestaña deja `tabs: []` y `activeTabId: null`; `resetForVaultChange` y `reconcileTabs` dejan `activeTabId: null` cuando no quedan pestañas).
- Produces en `src/components/shell/Sidebar.tsx`:
  - Nuevas props: `isCalendarActive: boolean`, `onOpenCalendar: (options?: { newTab?: boolean }) => void`.
  - Estructura superior: franja `h-[38px]` (`data-tauri-drag-region`) con spacer `w-[74px]` para traffic lights macOS y botón `«` a la derecha; debajo, cabecera `h-[44px]` `[F] FlowNotes`.
  - Navegación fija en orden: `Buscar`, `Inicio`, `Calendario` (`Calendar` de `lucide-react`).
- Produces en `src/components/shell/TitlebarTabs.tsx`:
  - Props: `{ sidebarCollapsed: boolean; onExpandSidebar: () => void; onNewTab: () => void }`.
  - Cuando `sidebarCollapsed === true`: muestra spacer `w-[74px]` + botón `»` (`ES.sidebar.expand`).
  - Cuando `sidebarCollapsed === false`: las pestañas comienzan inmediatamente después del borde vertical `1px` del sidebar (sin spacer `74px`). Muestra icono `Calendar` si `tab.kind === "agenda"`.
- Modifies `src/App.tsx`:
  - Layout externo `flex h-screen w-screen flex-row overflow-hidden`.
  - `<Sidebar />` a altura completa a la izquierda; `<main>` a la derecha con `<TitlebarTabs />` arriba, `<Topbar />` **solo** cuando `activeTab?.kind === "note"`, y área de contenido (`!activeTab` → `<HomeBaseView />`, `activeTab.kind === "agenda"` → placeholder temporal `"Calendario"`, `activeTab.kind === "note"` → `<NotionEditor />`).
  - Atajo `Cmd+Shift+C` abre la pestaña `"agenda"`; `+` y `Cmd+T` llaman `handleCreateNote("")` abriendo una nueva pestaña de documento.
  - Actualizar lecturas de `sidePeek` en `SidePeekDrawer.tsx` (`sidePeek.kind === "note"`) para mantener `tsc --noEmit` verde hasta Task 9.

- [ ] **Step 1: Actualizar `vitest.config.ts` para excluir `.worktrees/**` y añadir claves base de shell en `src/i18n/es.ts` (`sidebar.calendar: "Calendario"`, `tabs.calendarTitle: "Calendario"`)**
- [ ] **Step 2: Escribir tests que fallen en `tabsStore.test.ts`, `TitlebarTabs.test.tsx`, `Topbar.test.tsx` y `Sidebar.test.tsx`**
  - `tabsStore.test.ts`:
    - `expect(useTabsStore.getState().tabs).toEqual([])` y `expect(useTabsStore.getState().activeTabId).toBeNull()`.
    - `openTab` para `note` y `agenda` (reutilización vs `inNewTab: true`); `openHome()` establece `activeTabId: null` conservando pestañas abiertas.
    - `closeTab` de la última pestaña deja `tabs: []` y `activeTabId: null`.
    - `openCalendarSidePeek("uid-1", { title: "Examen" })` produce `{ kind: "calendarItem", uid: "uid-1", title: "Examen" }`.
    - `updateTabForNoteRename` actualiza `sidePeek` solo si `sidePeek.kind === "note"`.
  - `TitlebarTabs.test.tsx`:
    - No renderiza tab `Inicio`.
    - Renderiza `Clase 04` y `Calendario`, cierra la pestaña correcta, invoca `onNewTab` al pulsar `+`.
    - Muestra botón `Expandir barra lateral` únicamente cuando `sidebarCollapsed={true}` y oculta el spacer `74px` cuando `sidebarCollapsed={false}`.
  - `Sidebar.test.tsx`:
    - Verifica orden visual `Buscar` → `Inicio` → `Calendario` (`Calendario` inmediatamente debajo de `Inicio`), clic en `Calendario` llama `onOpenCalendar`, y estado activo `isCalendarActive`.
  - `Topbar.test.tsx`:
    - Actualizado si se simplifica `sidebarCollapsed` (sigue verificando `ES.topbar.breadcrumbsLabel` y clic en breadcrumbs de carpeta).
- [ ] **Step 3: Ejecutar tests para verificar que fallan**
  - Run: `npx vitest run src/stores/__tests__/tabsStore.test.ts src/components/shell/__tests__/TitlebarTabs.test.tsx src/components/shell/__tests__/Sidebar.test.tsx src/components/shell/__tests__/Topbar.test.tsx`
  - Expected: FAIL por cambio de contrato (`tabs` inicial, `openHome`, `isCalendarActive`, props de `TitlebarTabs`).
- [ ] **Step 4: Implementar cambios en `tabsStore.ts`, `Sidebar.tsx`, `TitlebarTabs.tsx`, `Topbar.tsx`, `SidePeekDrawer.tsx` (guard `kind === "note"`) y `App.tsx`**
- [ ] **Step 5: Verificar tests y tipos**
  - Run: `npx vitest run && npm run build`
  - Expected: todos los tests verdes y build TypeScript/Vite limpio.
- [ ] **Step 6: Commit**
  ```bash
  git add vitest.config.ts src/i18n/es.ts src/stores/tabsStore.ts src/components/shell/ src/App.tsx src/stores/__tests__/tabsStore.test.ts
  git commit -m "feat(shell): full-height sidebar, right-aligned tabs without Inicio, and Calendario nav"
  ```

---

### Task 2: Modelos Rust y Motor RFC 5545 Lossless (`calendar_models.rs` + `calendar_ics.rs`)

**Files:**
- Modify: `src-tauri/Cargo.toml`
- Modify: `src-tauri/src/lib.rs` (declarar `pub mod calendar_models; pub mod calendar_ics;`)
- Create: `src-tauri/src/calendar_models.rs`
- Create: `src-tauri/src/calendar_ics.rs`

**Interfaces:**
- Produces en `calendar_models.rs` (todos `#[serde(rename_all = "camelCase")]`):
  - `WeekStart` (`Monday | Sunday`), `CalendarItemKind` (`Vevent | Vtodo`), `RecurrenceScope` (`This | Following | All`), `CaldavMeta`, `CalendarDef`, `CalendarConfigState`, `UpdateCalendarPreferencesInput`, `CreateCalendarInput`, `UpdateCalendarInput`, `DeleteCalendarTarget` (`MoveTo { calendar_id } | Trash`), `AlarmDef` (`trigger: String`, `related_end: bool`, `description: Option<String>`), `RecurrenceSpec` (`frequency`, `interval`, `days_of_week`, `until`, `count`, `raw_rrule`), `CalendarOccurrence`, `CalendarItemSummary` (incluye `missed_count: u32`), `CalendarItemDetail` (incluye `overrides`, `child_tasks`, `linked_notes`, `body_md`, `desc_conflict: bool`), `CreateCalendarItemInput`, `UpdateCalendarItemInput`, `TaskCompletionResult` (`item`, `note_patch: Option<NoteTaskSyncPatch>`, `next_occurrence_start: Option<String>`), `NoteTaskSyncPatch` (`note_id`, `uid`, `new_uid: Option<String>`, `summary`, `checked`), `ImportIcsResult`, `CalendarSearchHit`, `NoteCalendarLinks`.
- Produces en `calendar_ics.rs`:
  - `pub struct RawProp { pub name: String, pub params: Vec<(String, String)>, pub value: String }`
  - `pub struct ParsedCalendarResource { pub uid: String, pub master: ParsedComponent, pub overrides: Vec<ParsedComponent>, pub vtimezones: Vec<String>, pub cal_extra_props: Vec<RawProp> }`
  - `pub fn compute_desc_hash(description: &str) -> String` (SHA-256 hex normalizado `\r\n` → `\n` + `trim`).
  - `pub fn parse_ics_resource(raw: &str) -> Result<ParsedCalendarResource, AppError>` (detecta `DESCRIPTION` vs `X-FLOWNOTES-BODY-MD` mediante `X-FLOWNOTES-DESC-HASH` — **Review Focus #2**).
  - `pub fn parse_ics_bundle(raw: &str) -> Result<Vec<ParsedCalendarResource>, AppError>` (agrupa multi-componente por `UID`, preserva `VTIMEZONE`).
  - `pub fn serialize_ics_resource(resource: &ParsedCalendarResource) -> Result<String, AppError>` (lossless: re-emite `vtimezones`, `extra_props` y `VEVENT`/`VTODO` + overrides).
  - `pub fn serialize_ics_bundle(resources: &[ParsedCalendarResource]) -> Result<String, AppError>`.
  - `pub fn expand_occurrences(resource: &ParsedCalendarResource, calendar_id: &str, range_start_utc: i64, range_end_utc: i64, display_tz: Tz) -> Result<Vec<CalendarOccurrence>, AppError>`.
  - `pub fn apply_recurrence_mutation(resource: &ParsedCalendarResource, scope: RecurrenceScope, occurrence_start: Option<&str>, patch: ComponentPatch, new_uid: &str) -> Result<RecurrenceMutationResult, AppError>` (`UpdateSingle(res) | Split { truncated_master, new_series } | Deleted`).
  - `pub fn find_active_todo_occurrence(resource: &ParsedCalendarResource, now_utc: i64, lookback_days: u32) -> Result<Option<(String, bool)>, AppError>` (retorna `(occurrence_start_iso, has_future_pending)`: ocurrencia no completada más antigua en ventana 90d, o próxima `>= now`).
  - `pub fn compute_overdue_summary(resource: &ParsedCalendarResource, now_utc: i64, lookback_days: u32) -> Result<Option<(String, u32)>, AppError>` (retorna `(oldest_overdue_iso, missed_count)`).
  - `pub fn regenerate_resource_uid(resource: &ParsedCalendarResource, new_uid: &str) -> ParsedCalendarResource`.

- [ ] **Step 1: Añadir dependencias compatibles en `src-tauri/Cargo.toml`**
  - Añadir `icalendar = { version = "0.17", features = ["parser", "chrono-tz"] }`, `chrono-tz = "0.10"`, `iana-time-zone = "0.1"`, y `rrule` alineada con la versión que resuelva `icalendar 0.17` (verificar con `cargo check --tests` antes de seguir).
- [ ] **Step 2: Escribir tests unitarios que fallen en `calendar_ics.rs`**
  - `roundtrip_preserves_unknown_props_vtimezone_and_increments_sequence`: `ATTENDEE`, `ORGANIZER`, `GEO`, `X-CUSTOM`, `VTIMEZONE` sobreviven intactos al parsear → editar título → serializar.
  - `all_day_vevent_uses_exclusive_dtend`: evento de 1 día `2026-12-22` produce `DTSTART;VALUE=DATE:20261222` y `DTEND;VALUE=DATE:20261223`.
  - `vtodo_priority_mapping_and_recurring_requires_dtstart`: rangos `1-4 → 1`, `5 → 5`, `6-9 → 9`; `VTODO` recurrente *Todo el día* emite tanto `DTSTART;VALUE=DATE` como `DUE;VALUE=DATE`.
  - `dst_spring_forward_and_fall_back_preserve_wall_clock_0800` (**Review Focus #1**): `VEVENT` semanal `08:00` en `America/New_York` cruzando marzo y noviembre 2026 mantiene hora local `08:00` en todas las ocurrencias.
  - `external_description_edit_overrides_stale_body_md_via_hash` (**Review Focus #2**): editar `DESCRIPTION` dejando `X-FLOWNOTES-BODY-MD` y `X-FLOWNOTES-DESC-HASH` previos produce `body_md == new_description` y `desc_conflict == true`.
  - `recurrence_scopes_this_following_and_all`: `this` añade override `RECURRENCE-ID` en el mismo recurso (o `EXDATE` al borrar); `following` trunca `UNTIL` y crea nuevo recurso (equivalente a `all` si es la 1.ª ocurrencia); `all` desplaza overrides cuando la frecuencia no cambia y los limpia cuando sí cambia.
  - `overdue_and_active_occurrence_collapse_within_90_day_window`: `VTODO` diaria con 5 días atrasados devuelve la más antigua + `missed_count == 5`.
- [ ] **Step 3: Ejecutar tests y confirmar que fallan**
  - Run: `cd ~/FlowNotes/src-tauri && cargo test calendar_ics`
  - Expected: FAIL (módulos aún no existen).
- [ ] **Step 4: Implementar `calendar_models.rs` y `calendar_ics.rs`**
  - Nota: en `rrule` + `chrono-tz`, expandir siempre en la zona horaria `Tz` del componente antes de convertir a UTC; si `DTSTART` es `VALUE=DATE` (floating), mantener aritmética en `NaiveDate`.
- [ ] **Step 5: Ejecutar `cargo test calendar_ics`**
  - Expected: PASS (0 warnings).
- [ ] **Step 6: Commit**
  ```bash
  git add src-tauri/Cargo.toml src-tauri/Cargo.lock src-tauri/src/calendar_models.rs src-tauri/src/calendar_ics.rs src-tauri/src/lib.rs
  git commit -m "feat(calendar): add lossless RFC 5545 engine with DST recurrence and VTODO semantics"
  ```

---

### Task 3: Almacén Atómico de Calendarios (`calendar_store.rs`), Helpers de Sync `.md` y Papelera (`trash.rs`)

**Files:**
- Create: `src-tauri/src/calendar_store.rs`
- Modify: `src-tauri/src/models.rs` (`TrashKind::CalendarItem`)
- Modify: `src-tauri/src/trash.rs`
- Modify: `src-tauri/src/lib.rs` (declarar `pub mod calendar_store;`)

**Interfaces:**
- Consumes: `atomic_fs::write_atomic`, `calendar_ics::*`, `calendar_models::*`, `watcher::EchoSuppressor`.
- Produces en `calendar_store.rs`:
  - `pub const CALENDARS_REL_PATH: &str = ".flownotes/calendars/calendars.json";`
  - `pub fn sanitize_uid_filename(uid: &str) -> String` (reemplaza `/ \ : * ? " < > |` por `_`, evita traversal, agrega sufijo corto SHA-256 si hubo colisión de sanitización).
  - `pub fn init_or_load_calendars(vault_path: &Path) -> Result<CalendarConfigState, AppError>` (si no existe `calendars.json`, detecta TZ del SO con `iana_time_zone::get_timezone()` fallback `"UTC"`, `display_timezone: None`, `week_starts_on: WeekStart::Monday`, y crea `Personal`/`green`/`is_default: true`, `Docencia`/`blue`, `Estudio`/`purple`).
  - `pub fn save_calendar_config(vault_path: &Path, cfg: &CalendarConfigState, suppressor: &EchoSuppressor) -> Result<(), AppError>`.
  - `pub fn update_calendar_preferences(vault_path: &Path, input: &UpdateCalendarPreferencesInput, suppressor: &EchoSuppressor) -> Result<CalendarConfigState, AppError>`.
  - `pub fn create_calendar(...)`, `update_calendar(...)`, `delete_calendar(vault_path, calendar_id, target: DeleteCalendarTarget, suppressor)` (impide borrar el último calendario; si `Trash`, mueve cada `.ics` a Papelera).
  - `pub fn write_ics_resource(vault_path: &Path, calendar_id: &str, resource: &ParsedCalendarResource, suppressor: &EchoSuppressor) -> Result<String, AppError>` (retorna `rel_path` `.flownotes/calendars/<cal-id>/<safe-uid>.ics`).
  - `pub fn read_ics_resource(vault_path: &Path, rel_path: &str) -> Result<ParsedCalendarResource, AppError>`.
  - `pub fn import_ics_into_calendar(vault_path: &Path, calendar_id: &str, ics_content: &str, existing_owners: &HashMap<String, (String, String)>, suppressor: &EchoSuppressor) -> Result<(ImportIcsResult, Vec<(String, String)>), AppError>` (mismo calendario → update preservando `X-FLOWNOTES-*` ausentes; otro calendario → clona con nuevo `UID`, guarda `X-FLOWNOTES-IMPORTED-FROM-UID` y remapea `RELATED-TO` del mismo lote — **Review Focus #4**).
  - `pub fn scan_markdown_calendar_markers(body: &str) -> MarkdownCalendarMarkers` (`tasks: Vec<{ line_index, checked, text, uid }>`, `event_embeds: Vec<String>`).
  - `pub fn patch_markdown_task_line(body: &str, uid: &str, new_uid: Option<&str>, new_summary: Option<&str>, new_checked: Option<bool>) -> Option<String>`.
  - `pub fn extract_wikilinks_from_body(body: &str) -> Vec<String>` (reutiliza `fs_ops::extract_wikilinks`).
- Modifies `src-tauri/src/trash.rs`:
  - Añade `TrashKind::CalendarItem` y `restore_calendar_item(vault_path, entry, existing_uids: &HashSet<String>) -> Result<String, AppError>`: restaura al calendario original o al calendario por defecto si ya no existe; si `uid` está en `existing_uids`, regenera un nuevo `UID` dentro del `.ics` y en el nombre `<new-safe-uid>.ics` (**Review Focus #4**).

- [ ] **Step 1: Escribir tests unitarios que fallen en `calendar_store.rs` y `trash.rs`**
  - `init_seeds_three_default_calendars_only_once` y `cannot_delete_last_calendar`.
  - `import_ics_updates_same_calendar_and_clones_cross_calendar_remapping_related_to` (**Review Focus #4**).
  - `markdown_marker_scan_and_surgical_patch_preserves_other_lines_and_migrates_uid`.
  - `trash_restore_calendar_item_falls_back_to_default_and_regenerates_uid_on_collision` (**Review Focus #4**).
  - `sanitize_uid_filename_blocks_path_traversal_and_colons`.
- [ ] **Step 2: Ejecutar tests y confirmar que fallan**
  - Run: `cd ~/FlowNotes/src-tauri && cargo test calendar_store && cargo test trash`
  - Expected: FAIL.
- [ ] **Step 3: Implementar `calendar_store.rs`, actualizar `models.rs` (`TrashKind::CalendarItem`) y `trash.rs`**
- [ ] **Step 4: Ejecutar `cargo test calendar_store && cargo test trash`**
  - Expected: PASS (0 warnings).
- [ ] **Step 5: Commit**
  ```bash
  git add src-tauri/src/calendar_store.rs src-tauri/src/models.rs src-tauri/src/trash.rs src-tauri/src/lib.rs
  git commit -m "feat(calendar): add atomic ICS vault store, import/export, markdown sync helpers, and trash support"
  ```

---

### Task 4: SQLite Schema v2 (`sqlite_index.rs`) y Watcher Externo (`watcher.rs`)

**Files:**
- Modify: `src-tauri/src/sqlite_index.rs`
- Modify: `src-tauri/src/watcher.rs`

**Interfaces:**
- Consumes: `calendar_store::*`, `calendar_ics::*`, `calendar_models::*`.
- Produces en `sqlite_index.rs`:
  - `SCHEMA_VERSION` `"1"` → `"2"` (reconstrucción limpia automática).
  - Tablas exactas de spec §6.1: `calendars`, `calendar_items`, `calendar_items_fts` (`unicode61 remove_diacritics 2`), `calendar_note_links` (`role IN ('source', 'linked', 'embed')`, sin FK dura a `notes(id)`), `fired_alarms`, más los 7 índices.
  - `pub fn reindex_all_calendars(&self, vault_path: &Path) -> Result<(), AppError>` (ante colisión externa de `UID` duplicado, gana determinísticamente el primer archivo por orden lexicográfico de `ics_rel_path` — **Review Focus #4**).
  - `pub fn upsert_calendar_resource(&self, calendar_id: &str, ics_rel_path: &str, mtime_ns: i64, resource: &ParsedCalendarResource, body_md: &str) -> Result<bool, AppError>` (indexa `source`, `embed` y `[[WikiLinks]]` de `body_md` como `linked`).
  - `pub fn remove_calendar_item_by_rel_path(&self, rel_path: &str) -> Result<Option<String>, AppError>`.
  - `pub fn get_calendar_item_location(&self, uid: &str) -> Result<Option<(String, String)>, AppError>` (`(calendar_id, ics_rel_path)`).
  - `pub fn list_all_calendar_owners(&self) -> Result<HashMap<String, (String, String)>, AppError>`.
  - `pub fn list_calendar_item_rel_paths_for_range(&self, calendar_ids: Option<&[String]>, range_start_utc: i64, range_end_utc: i64) -> Result<Vec<(String, String)>, AppError>` (incluye `has_rrule = 1` o solape con ventana).
  - `pub fn list_unscheduled_task_paths(&self, calendar_ids: Option<&[String]>) -> Result<Vec<(String, String)>, AppError>`.
  - `pub fn list_overdue_task_paths(&self, calendar_ids: Option<&[String]>, now_utc: i64) -> Result<Vec<(String, String)>, AppError>` (`kind = 'vtodo'`, `status NOT IN ('COMPLETED','CANCELLED')`, `has_rrule = 1 OR COALESCE(due_utc, dtstart_utc) < now_utc`).
  - `pub fn list_child_task_paths(&self, parent_uid: &str) -> Result<Vec<(String, String)>, AppError>`.
  - `pub fn list_source_task_uids_for_note(&self, note_id: &str) -> Result<Vec<String>, AppError>`.
  - `pub fn search_calendar_items(&self, query: &str, limit: usize) -> Result<Vec<CalendarSearchHit>, AppError>` (FTS5 insensible a tildes).
  - `pub fn get_note_calendar_items(&self, note_id: &str) -> Result<Vec<CalendarItemSummary>, AppError>`.
  - `pub fn is_alarm_fired(&self, alarm_key: &str) -> Result<bool, AppError>` y `pub fn mark_alarm_fired(&self, alarm_key: &str, fired_at_utc: i64) -> Result<(), AppError>`.
- Produces en `watcher.rs`:
  - `pub enum CalendarChangeKind { Created, Modified, Removed, CalendarsUpdated }`
  - `pub struct CalendarChangeEvent { pub kind: CalendarChangeKind, pub calendar_id: String, pub uid: Option<String>, pub rel_path: String }`
  - `should_ignore_rel_path` deja pasar `.flownotes/calendars/calendars.json` y `.flownotes/calendars/<cal-id>/*.ics` (excluyendo `.tmp.`).
  - Emite evento Tauri `"calendar://changed"` al detectar cambios externos no suprimidos.

- [ ] **Step 1: Escribir tests que fallen en `sqlite_index.rs` y `watcher.rs`**
  - `schema_v2_rebuilds_from_v1_and_indexes_calendars_fts_accent_insensitive` (*"calculo"* encuentra *"Cálculo I"*).
  - `external_duplicate_uid_collision_picks_lexicographically_first_path` (**Review Focus #4**).
  - `calendar_note_links_tracks_source_embed_and_wikilinks_from_body_md`.
  - `watcher_allows_calendar_json_and_ics_and_ignores_tmp`.
  - `fired_alarms_deduplicates_keys`.
- [ ] **Step 2: Ejecutar tests y confirmar que fallan**
  - Run: `cd ~/FlowNotes/src-tauri && cargo test sqlite_index && cargo test watcher`
  - Expected: FAIL.
- [ ] **Step 3: Implementar `SCHEMA_VERSION = "2"` en `sqlite_index.rs` y soporte de calendarios en `watcher.rs`**
- [ ] **Step 4: Ejecutar `cargo test sqlite_index && cargo test watcher`**
  - Expected: PASS (0 warnings).
- [ ] **Step 5: Commit**
  ```bash
  git add src-tauri/src/sqlite_index.rs src-tauri/src/watcher.rs
  git commit -m "feat(calendar): bump SQLite index to schema v2 with FTS5, note links, and watcher sync"
  ```

---

### Task 5: Scheduler Local `VALARM` (`calendar_alarms.rs`) y Cableado IPC Completo (`lib.rs`)

**Files:**
- Modify: `src-tauri/Cargo.toml` (`tauri-plugin-notification = "2"`)
- Modify: `package.json` (`@tauri-apps/plugin-notification`)
- Modify: `src-tauri/capabilities/default.json` (añadir `"notification:default"`)
- Create: `src-tauri/src/calendar_alarms.rs`
- Modify: `src-tauri/src/lib.rs`

**Interfaces:**
- Produces en `calendar_alarms.rs`:
  - `pub fn evaluate_due_alarms(vault_path: &Path, index: &SqliteIndex, now_utc: i64, display_tz: Tz) -> Result<Vec<FiredAlarmEvent>, AppError>` (ventana `[now - 60s, now + 5s]`; `VALUE=DATE` anclado a `00:00` hora local para que `PT9H` dispare a las `09:00`, `-PT15H` a las `09:00` del día anterior, `-PT39H` 2 días antes; timed anclado a `DTSTART` o `DUE` si `DTSTART` falta, respetando `RELATED=END`; deduplica contra `fired_alarms`).
  - `pub fn spawn_alarm_scheduler(app: tauri::AppHandle, active: Arc<Mutex<Option<ActiveVault>>>) -> tokio::task::AbortHandle` (intervalo `30s`, envía notificación nativa macOS + emite `calendar://alarm-fired`).
- Produces en `lib.rs` (todos `async fn` + `run_blocking`, registrados en `generate_handler!`):
  - `list_calendars`, `update_calendar_preferences`, `create_calendar`, `update_calendar`, `delete_calendar`
  - `list_calendar_occurrences`, `list_unscheduled_tasks`, `list_overdue_tasks`
  - `get_calendar_item`, `create_calendar_item`, `update_calendar_item`, `toggle_task_completion`, `delete_calendar_item`
  - `import_ics`, `export_ics`, `search_calendar_items`, `get_note_calendar_items`
  - Extiende `save_note` para devolver `SaveNoteResult { note: NoteDocument, calendar_sync_patches: Vec<NoteTaskSyncPatch> }`:
    - Checklists `<!-- fn-cal:<uid> -->`: **solo muta `<uid>.ics` si `X-FLOWNOTES-SOURCE-NOTE-ID == noteId`** (**Review Focus #3**); actualiza `SUMMARY` (`scope: "all"`), completa ocurrencia activa al marcar `[x]` en `VTODO` recurrente devolviendo parche `checked: false` si quedan ocurrencias futuras (**Review Focus #5**), reabre última ocurrencia si se desmarca `[ ]`, y si un `uid` origen ya no está en `.md` solo limpia `X-FLOWNOTES-SOURCE-NOTE-ID`.
    - Bloques `<!-- fn-event:<uid> -->`: sincroniza `X-FLOWNOTES-NOTE-IDS` en el `VEVENT` y `calendar_note_links(role='embed')`.
  - En `update_calendar_item(scope: "following")` sobre `VTODO` vinculado a `sourceNoteId`: migra `X-FLOWNOTES-SOURCE-NOTE-ID` al nuevo `<new-uid>.ics`, reescribe atómicamente `<!-- fn-cal:<old-uid> -->` → `<!-- fn-cal:<new-uid> -->` en la nota origen con `EchoSuppressor`, y emite `calendar://note-task-synced` con `newUid`.
  - En `toggle_task_completion` / `update_calendar_item` (cambio de título/estado): parchea atómicamente la nota origen si existe (manteniendo `[ ]` si es `VTODO` recurrente con ocurrencias futuras), marca `EchoSuppressor` y emite `calendar://note-task-synced`.
  - Al abrir/cambiar Vault en `swap_active_vault`, llama `calendar_store::init_or_load_calendars` + `reindex_all_calendars` si hace falta y reinicia el scheduler de alarmas (o despierta usando `active` actualizado).

- [ ] **Step 1: Instalar `tauri-plugin-notification` en Rust y npm, y añadir `"notification:default"` en `src-tauri/capabilities/default.json`**
- [ ] **Step 2: Escribir tests unitarios que fallen en `calendar_alarms.rs` y `lib.rs`**
  - `all_day_pt9h_fires_at_0900_local_and_minus_pt15h_fires_previous_day_0900`.
  - `timed_valarm_respects_related_end_and_deduplicates_via_fired_alarms`.
  - `save_note_ignores_fn_cal_owned_by_another_note` (**Review Focus #3**).
  - `save_note_detaches_source_note_id_without_deleting_ics_when_line_removed`.
  - `save_note_recurring_check_returns_uncheck_patch_when_future_occurrences_remain` (**Review Focus #5**).
  - `save_note_syncs_fn_event_embeds_into_vevent_note_ids`.
  - `following_split_migrates_source_note_id_and_rewrites_fn_cal_marker`.
  - `toggle_task_completion_from_calendar_keeps_md_unchecked_for_recurring_with_future`.
- [ ] **Step 3: Ejecutar tests y confirmar que fallan**
  - Run: `cd ~/FlowNotes/src-tauri && cargo test calendar_alarms && cargo test lib`
  - Expected: FAIL.
- [ ] **Step 4: Implementar `calendar_alarms.rs` y cablear IPC + `save_note` sync en `lib.rs`**
  - Nota: confirmar si `save_note` en `workspaceStore.ts` / tests existentes espera `NoteDocument` — actualizar `ipc.ts` y `workspaceStore.ts` en Task 6 (o mantener compatibilidad hasta Task 6 revisando `cargo check`). Como los tests Vitest mockean `api.saveNote`, `cargo test` pasará en Task 5 y Task 6 alineará TypeScript.
- [ ] **Step 5: Ejecutar `cargo test && cargo check`**
  - Expected: PASS (0 warnings).
- [ ] **Step 6: Commit**
  ```bash
  git add src-tauri/Cargo.toml src-tauri/Cargo.lock package.json package-lock.json src-tauri/capabilities/default.json src-tauri/src/calendar_alarms.rs src-tauri/src/lib.rs
  git commit -m "feat(calendar): add VALARM scheduler, 17 calendar IPC commands, and bidirectional save_note sync"
  ```

---

### Task 6: Tipos Frontend, Puente IPC, Diccionario Español y `calendarStore.ts`

**Files:**
- Modify: `src/lib/types.ts`
- Modify: `src/lib/ipc.ts`
- Modify: `src/i18n/es.ts`
- Modify: `src/stores/workspaceStore.ts`
- Create: `src/stores/calendarStore.ts`
- Create: `src/stores/__tests__/calendarStore.test.ts`

**Interfaces:**
- Consumes: contratos IPC de Task 5.
- Produces:
  - En `src/lib/types.ts`: tipos espejo exactos de `calendar_models.rs` + `SaveNoteResult` + `CalendarChangeEvent` + `NoteTaskSyncEvent` + `CalendarAlarmEvent`.
  - En `src/lib/ipc.ts`: 17 métodos `api.listCalendars`, `api.updateCalendarPreferences`, `api.createCalendar`, `api.updateCalendar`, `api.deleteCalendar`, `api.listCalendarOccurrences`, `api.listUnscheduledTasks`, `api.listOverdueTasks`, `api.getCalendarItem`, `api.createCalendarItem`, `api.updateCalendarItem`, `api.toggleTaskCompletion`, `api.deleteCalendarItem`, `api.importIcs`, `api.exportIcs`, `api.searchCalendarItems`, `api.getNoteCalendarItems`, más listeners `onCalendarChanged`, `onNoteTaskSynced`, `onCalendarAlarmFired`.
  - En `src/stores/workspaceStore.ts`: `saveActiveNote` consume `SaveNoteResult`, actualiza `activeNote` con `result.note` y reenvía `result.calendarSyncPatches` a un callback/cola consumida por `NotionEditor` (sin romper firmas existentes).
  - En `src/stores/calendarStore.ts`: estado de `config`, `calendars`, `occurrences`, `unscheduledTasks`, `overdueTasks`, `itemsByUidCache` (para chips en vivo del editor), `activeView` (`"day" | "week" | "month" | "list"`), `anchorDate`, filtros (`query`, `kindFilter`, `hideCompleted`), `quickCreate`, acciones async con manejo de errores/toasts en español y `resetForVaultChange()`.

- [ ] **Step 1: Escribir tests que fallen en `src/stores/__tests__/calendarStore.test.ts`**
  - Verifica carga inicial de calendarios + ocurrencias en ventana, filtrado por `calendar.visible` / `query` / `kindFilter` / `hideCompleted`.
  - Verifica `toggleTaskCompletion` mostrando toast con fecha de próxima ocurrencia cuando es recurrente y actualizando `itemsByUidCache`.
  - Verifica `resetForVaultChange` limpiando cachés y anulando respuestas async obsoletas de un Vault anterior.
- [ ] **Step 2: Ejecutar `npx vitest run src/stores/__tests__/calendarStore.test.ts` (debe fallar)**
- [ ] **Step 3: Implementar `types.ts`, `ipc.ts`, `es.ts`, `workspaceStore.ts` y `calendarStore.ts`**
- [ ] **Step 4: Ejecutar `npx vitest run src/stores/__tests__/calendarStore.test.ts && npm run build`**
  - Expected: PASS.
- [ ] **Step 5: Commit**
  ```bash
  git add src/lib/types.ts src/lib/ipc.ts src/i18n/es.ts src/stores/workspaceStore.ts src/stores/calendarStore.ts src/stores/__tests__/calendarStore.test.ts
  git commit -m "feat(calendar): add TypeScript types, IPC bridge, i18n strings, and calendarStore"
  ```

---

### Task 7: Shell de `Calendario`, Panel Izquierdo, `QuickCreatePopover`, `RecurrenceBuilder`, `RecurrenceScopeModal` y Preferencias en `SettingsModal`

**Files:**
- Create: `src/components/calendar/CalendarWorkspace.tsx`
- Create: `src/components/calendar/CalendarLeftPanel.tsx`
- Create: `src/components/calendar/QuickCreatePopover.tsx`
- Create: `src/components/calendar/RecurrenceBuilder.tsx`
- Create: `src/components/calendar/RecurrenceScopeModal.tsx`
- Modify: `src/components/settings/SettingsModal.tsx`
- Modify: `src/App.tsx` (sustituir placeholder de `"agenda"` por `<CalendarWorkspace />` + listeners Tauri `calendar://changed` y `calendar://alarm-fired` con toast interactivo `Ver`)
- Create: `src/components/calendar/__tests__/CalendarShellAndModals.test.tsx`

**Interfaces:**
- Consumes: `useCalendarStore`, `useTabsStore.openCalendarSidePeek`, `api.importIcs`, `api.exportIcs`.
- Produces:
  - `CalendarWorkspace`: barra superior `48px` (`◀ Hoy ▶`, título de periodo, selector `[Día | Semana | Mes | Lista]`, toggles de paneles laterales, búsqueda/filtros, `+ Nuevo`), atajos (`D`/`W`/`M`/`A`/`T`/`←`/`→`/`C`/`Esc` ignorando inputs/contenteditable), hosting de vistas (Tasks 8) y `RecurrenceScopeModal`.
  - `CalendarLeftPanel` (`220px` colapsable): mini-calendario mensual navegable, checkboxes de color Notion, menú `•••` (renombrar, color, exportar `.ics`, eliminar con diálogo mover/papelera), `+ Nuevo calendario`, `Importar .ics` (diálogo nativo) y engranaje de preferencias.
  - `QuickCreatePopover`: toggle `Evento | Tarea`, título autofoco, fecha/hora + `Todo el día`, `RecurrenceBuilder`, calendario, preset `VALARM` (presets *Todo el día*: `PT9H`, `-PT15H`, `-PT39H`), vínculo opcional a evento padre (en modo Tarea), botones *Más opciones (Side Peek)* / *Guardar*.
  - `RecurrenceScopeModal`: 3 opciones (`this`, `following`, `all`), con aviso si cambia la frecuencia `RRULE`.
  - `SettingsModal`: sección *Calendario* (`weekStartsOn`, `defaultTimezone`, `displayTimezone`).

- [ ] **Step 1: Escribir tests que fallen en `CalendarShellAndModals.test.tsx`**
  - Atajos `D`/`W`/`M`/`A`/`T`/`C` cambian vistas / abren popover (y no disparan mientras un `<input>` tiene foco).
  - `RecurrenceBuilder` construye `RRULE` semanal con días `L M V` y `UNTIL`; `QuickCreatePopover` crea `VTODO` con preset *Todo el día* `PT9H` y `relatedToUid`.
  - `RecurrenceScopeModal` invoca callback con `"this"`, `"following"` o `"all"`.
  - `CalendarLeftPanel` alterna visibilidad de calendario, bloquea borrado del último calendario e importa `.ics`.
  - `SettingsModal` persiste `weekStartsOn: "sunday"` y `displayTimezone` vía `api.updateCalendarPreferences`.
- [ ] **Step 2: Ejecutar `npx vitest run src/components/calendar/__tests__/CalendarShellAndModals.test.tsx` (debe fallar)**
- [ ] **Step 3: Implementar los 5 componentes de calendario, sección en `SettingsModal.tsx` y listeners en `App.tsx`**
- [ ] **Step 4: Ejecutar `npx vitest run src/components/calendar/__tests__/CalendarShellAndModals.test.tsx && npm run build`**
  - Expected: PASS.
- [ ] **Step 5: Commit**
  ```bash
  git add src/components/calendar/CalendarWorkspace.tsx src/components/calendar/CalendarLeftPanel.tsx src/components/calendar/QuickCreatePopover.tsx src/components/calendar/RecurrenceBuilder.tsx src/components/calendar/RecurrenceScopeModal.tsx src/components/settings/SettingsModal.tsx src/App.tsx src/components/calendar/__tests__/CalendarShellAndModals.test.tsx
  git commit -m "feat(calendar): add 3-panel workspace shell, quick create, recurrence builder, scope modal, and preferences"
  ```

---

### Task 8: Vistas Día/Semana (`CalendarTimeGrid`), Mes (`CalendarMonthView`), Lista (`CalendarListView`) y Panel de Tareas (`CalendarTasksPanel`)

**Files:**
- Create: `src/components/calendar/CalendarTimeGrid.tsx`
- Create: `src/components/calendar/CalendarMonthView.tsx`
- Create: `src/components/calendar/CalendarListView.tsx`
- Create: `src/components/calendar/CalendarTasksPanel.tsx`
- Create: `src/components/calendar/layoutUtils.ts` (algoritmo sweep-line determinístico para columnas de solape, snapping 15m, barras multi-día)
- Modify: `src/components/calendar/CalendarWorkspace.tsx` (renderizar las 4 vistas y el panel derecho)
- Create: `src/components/calendar/__tests__/CalendarViews.test.tsx`

**Interfaces:**
- Consumes: `CalendarOccurrence[]`, `CalendarItemSummary[]`, `weekStartsOn`, callbacks de creación/movimiento/resize/toggle/SidePeek/scope.
- Produces:
  - `layoutOverlappingEvents(events: TimedBlock[]): PositionedBlock[]` en `layoutUtils.ts`.
  - `CalendarTimeGrid` (`mode: "day" | "week"`): cabecera sticky con círculo `--accent-blue` en hoy, bandeja superior colapsable para *Todo el día* y badges de vencimiento `DUE`, auto-scroll a `07:00`, línea roja de hora actual, clic/arrastre en vacío para crear, drag-and-drop para mover (snap 15m), resize del borde inferior, y drop de tarea desde `CalendarTasksPanel` (time-blocking: asigna `DTSTART`+`DURATION` default `60m` preservando `DUE`).
  - `CalendarMonthView`: 5–6 semanas × 7 días respetando `weekStartsOn`, barras continuas multi-día, chips con franja `3px` (`VEVENT`) o checkbox interactivo (`VTODO`), `+N más` con popover, drag entre días, doble clic para crear.
  - `CalendarListView`: sección `Atrasadas` (solo `VTODO` no completadas con badge `missedCount`), luego encabezados diarios en ventana de 30 días + botón *"Cargar 30 días más"*.
  - `CalendarTasksPanel` (`260px` colapsable): `Atrasadas`, `Próximas`, `Sin fecha`, `Completadas`, input `+ Nueva tarea`, drag source.

- [ ] **Step 1: Escribir tests que fallen en `CalendarViews.test.tsx`**
  - `layoutOverlappingEvents` reparte 3 eventos solapados en 2–3 columnas sin colisiones.
  - `CalendarTimeGrid` diferencia visualmente `VEVENT` (franja `3px`), `VTODO` (checkbox clicable) y `VTODO` recurrente (`Repeat` icon), abre `QuickCreatePopover` al clicar un slot, y al soltar una tarea con `DUE` distinto envía `dtstart` + `duration` (`60m`) preservando `due`.
  - `CalendarMonthView` respeta `weekStartsOn: "sunday"` vs `"monday"`, muestra `+N más` y popover del día.
  - `CalendarListView` muestra badge `"+2 atrasadas"` en `VTODO` recurrente colapsada y carga 30 días adicionales al pulsar *"Cargar 30 días más"*.
  - `CalendarTasksPanel` crea una tarea sin fecha desde el input rápido y permite completarla.
- [ ] **Step 2: Ejecutar `npx vitest run src/components/calendar/__tests__/CalendarViews.test.tsx` (debe fallar)**
- [ ] **Step 3: Implementar `layoutUtils.ts`, `CalendarTimeGrid.tsx`, `CalendarMonthView.tsx`, `CalendarListView.tsx`, `CalendarTasksPanel.tsx` y conectar en `CalendarWorkspace.tsx`**
- [ ] **Step 4: Ejecutar `npx vitest run src/components/calendar/__tests__/CalendarViews.test.tsx && npm run build`**
  - Expected: PASS.
- [ ] **Step 5: Commit**
  ```bash
  git add src/components/calendar/layoutUtils.ts src/components/calendar/CalendarTimeGrid.tsx src/components/calendar/CalendarMonthView.tsx src/components/calendar/CalendarListView.tsx src/components/calendar/CalendarTasksPanel.tsx src/components/calendar/CalendarWorkspace.tsx src/components/calendar/__tests__/CalendarViews.test.tsx
  git commit -m "feat(calendar): add Day/Week time grid with drag/resize, Month, List, and Tasks time-blocking panel"
  ```

---

### Task 9: `CalendarItemSidePeek`, Dashboard `Inicio` en Vivo y Búsqueda de Calendario en `Cmd+K`

**Files:**
- Create: `src/components/calendar/CalendarItemSidePeek.tsx`
- Modify: `src/components/shell/SidePeekDrawer.tsx`
- Modify: `src/components/home/HomeBaseView.tsx`
- Modify: `src/components/shell/CommandPalette.tsx`
- Modify: `src/App.tsx` (pasar acciones de calendario a `HomeBaseView` y `CommandPalette`)
- Create: `src/components/calendar/__tests__/CalendarIntegrationViews.test.tsx`

**Interfaces:**
- Consumes: `api.getCalendarItem`, `api.updateCalendarItem`, `api.deleteCalendarItem`, `api.createCalendarItem`, `api.exportIcs`, `api.searchCalendarItems`.
- Produces:
  - `RichBodyEditor` (o modo embebido opcional en `NotionEditor.tsx` mediante props opcionales `{ bodyOnly?: boolean; initialBody?: string; onBodyChange?: (md: string) => void; allowCalendarBlocks?: boolean }`): renderiza TipTap desacoplado de `workspaceStore.activeNote` para editar `X-FLOWNOTES-BODY-MD` con debounce `400ms`, `[[WikiLinks]]` activos y `/tarea`/`/evento` deshabilitados (`allowCalendarBlocks={false}`).
  - `CalendarItemSidePeek`: edición completa RFC 5545 (título, tipo, calendario, `DUE`, `DTSTART` + duración opcional, zona horaria, recurrencia, ubicación, URL, prioridad, estado, `CATEGORIES`/tags, alarmas `VALARM`, color override), selector de evento padre (`RELATED-TO`), lista **"Tareas de este evento"** con `+ Añadir tarea` (en `VEVENT`), lista **"Páginas vinculadas"** (destacando nota origen), botones *Exportar `.ics`* y *Eliminar* (vía `RecurrenceScopeModal` si es recurrente), y editor TipTap `bodyOnly` para `X-FLOWNOTES-BODY-MD`.
  - `SidePeekDrawer`: enruta `sidePeek.kind === "note"` al lector actual y `sidePeek.kind === "calendarItem"` a `<CalendarItemSidePeek />`.
  - `HomeBaseView`: sección **"Agenda de hoy y próximos 7 días"** + **"Tareas pendientes"** + botón `+ Evento / Tarea` + enlace `Ver calendario →`, abriendo Side Peek en clic.
  - `CommandPalette`: llama `api.searchCalendarItems(query, 10)` en paralelo con `api.searchVault(query, 20)` y renderiza sección **"Calendario"** (icono evento/tarea, fecha, nombre del calendario) abriendo Side Peek o pestaña.

- [ ] **Step 1: Escribir tests que fallen en `CalendarIntegrationViews.test.tsx`**
  - `CalendarItemSidePeek` muestra `DUE` + `DTSTART` opcional, lista *"Tareas de este evento"*, permite añadir una tarea hija (`relatedToUid`), dispara `RecurrenceScopeModal` al guardar cambios en serie recurrente y guarda `bodyMd` con debounce.
  - `HomeBaseView` renderiza ocurrencias de hoy/7 días, permite marcar checkbox de tarea y navega a Calendario con `Ver calendario →`.
  - `CommandPalette` consulta `searchCalendarItems` en paralelo y abre Side Peek del evento seleccionado con Enter.
- [ ] **Step 2: Ejecutar `npx vitest run src/components/calendar/__tests__/CalendarIntegrationViews.test.tsx` (debe fallar)**
- [ ] **Step 3: Implementar `CalendarItemSidePeek.tsx` y actualizar `NotionEditor.tsx` (modo `bodyOnly` desacoplado), `SidePeekDrawer.tsx`, `HomeBaseView.tsx`, `CommandPalette.tsx` y `App.tsx`**
- [ ] **Step 4: Ejecutar `npx vitest run src/components/calendar/__tests__/CalendarIntegrationViews.test.tsx && npm run build`**
  - Expected: PASS.
- [ ] **Step 5: Commit**
  ```bash
  git add src/components/calendar/CalendarItemSidePeek.tsx src/components/editor/NotionEditor.tsx src/components/shell/SidePeekDrawer.tsx src/components/home/HomeBaseView.tsx src/components/shell/CommandPalette.tsx src/App.tsx src/components/calendar/__tests__/CalendarIntegrationViews.test.tsx
  git commit -m "feat(calendar): add Side Peek RFC 5545 editor, live Home agenda, and Cmd+K calendar search"
  ```

---

### Task 10: Integración Bidireccional Página ↔ Calendario en el Editor y Verificación Integral

**Files:**
- Modify: `src/lib/markdownCodec.ts` (`calUid` en `taskItem` vía `<!-- fn-cal:<uid> -->`, nodo `calendarEventEmbed` vía `<!-- fn-event:<uid> -->`)
- Create: `src/components/editor/CalendarTaskItemView.tsx`
- Create: `src/components/editor/ScheduleTaskPopover.tsx`
- Create: `src/components/editor/CalendarEventEmbedNode.ts`
- Modify: `src/components/editor/SlashMenu.tsx` (añadir `/tarea` y `/evento` solo cuando `allowCalendarBlocks !== false`)
- Modify: `src/components/editor/NotionEditor.tsx` (prop `allowCalendarBlocks?: boolean`, default `true`; extensión de `TaskItem` con `calUid` + `CalendarTaskItemView`; registro `CalendarEventEmbedNode`; handler `transformPastedHTML`/`transformPastedText` que limpia `calUid` / `<!-- fn-cal:... -->` al pegar; listener `calendar://note-task-synced` y aplicación de `calendarSyncPatches` vía transacción ProseMirror quirúrgica sin perder cursor ni cambios no guardados)
- Modify: `src/components/editor/BacklinksPanel.tsx` (subsección *"Eventos y tareas vinculados"* vía `api.getNoteCalendarItems`)
- Modify: `src/App.tsx` (limpiar `<!-- fn-cal:<uid> -->` en `handleDuplicateNode`)
- Create: `src/components/editor/__tests__/EditorCalendarSync.test.tsx`

**Interfaces:**
- Consumes: `api.createCalendarItem`, `api.getNoteCalendarItems`, `api.listCalendarOccurrences`, `useCalendarStore.itemsByUidCache`, `onNoteTaskSynced`, `saveActiveNote` patches.
- Produces:
  - En `markdownCodec.ts`: round-trip exacto `- [ ] Texto <!-- fn-cal:<uid> -->` ↔ `taskItem { checked, calUid }` y `<!-- fn-event:<uid> -->` ↔ `calendarEventEmbed { uid }`.
  - `stripCalendarTaskMarkers(markdown: string): string` (exportada en `markdownCodec.ts`, usada por `handleDuplicateNode` y pegado en TipTap — **Review Focus #3**).
  - `ScheduleTaskPopover`: fecha, hora / *Todo el día*, recurrencia, calendario y buscador opcional *"Relacionar con evento"*.
  - `CalendarEventEmbedNode`: tarjeta compacta estilo Notion con color del calendario, título, fecha/hora, icono `🔁`, contador de tareas vinculadas; clic abre Side Peek; estado *"Evento no encontrado"* con *Quitar* / *Abrir Papelera*.
  - `NotionEditor`: `allowCalendarBlocks={false}` deshabilita `/tarea`, `/evento` y botón hover `📅` dentro de `CalendarItemSidePeek` (dejando activos `[[WikiLinks]]`).

- [ ] **Step 1: Escribir tests que fallen en `EditorCalendarSync.test.tsx`**
  - Round-trip `markdownCodec`: `- [x] Entregar lab <!-- fn-cal:01ABC@flownotes.local -->` y `<!-- fn-event:01EVT@flownotes.local -->` preservan atributos sin perder formato ni texto.
  - `stripCalendarTaskMarkers` limpia `<!-- fn-cal:<uid> -->` al duplicar nota (`handleDuplicateNode`) y al pegar en TipTap (**Review Focus #3**).
  - Clic en botón hover `📅` o `/tarea` abre `ScheduleTaskPopover`, crea `VTODO` con `sourceNoteId` y `relatedToUid`, asigna `calUid` y muestra chip en vivo.
  - `/evento` ofrece *Crear nuevo* / *Vincular existente* e inserta tarjeta `CalendarEventEmbedNode` (y muestra *"Evento no encontrado"* si falta en caché).
  - Al llegar `calendar://note-task-synced` o `calendarSyncPatches` (con cambio `newUid` por corte `following` o `checked: false` por ocurrencia recurrente) mientras hay texto sin guardar en otro párrafo, el editor actualiza **solo** el `TaskItem` objetivo sin perder el otro párrafo ni el cursor (**Review Focus #5**).
  - `allowCalendarBlocks={false}` oculta `/tarea` y `/evento` manteniendo `[[WikiLinks]]`.
  - `BacklinksPanel` renderiza *"Eventos y tareas vinculados"* y abre Side Peek al hacer clic.
- [ ] **Step 2: Ejecutar `npx vitest run src/components/editor/__tests__/EditorCalendarSync.test.tsx` (debe fallar)**
- [ ] **Step 3: Implementar los cambios en `markdownCodec.ts`, los 3 nuevos módulos de editor, `SlashMenu.tsx`, `NotionEditor.tsx`, `BacklinksPanel.tsx` y `App.tsx`**
- [ ] **Step 4: Ejecutar la suite de verificación completa (Rust + Frontend + Build)**
  - Run: `cd ~/FlowNotes/src-tauri && cargo test && cargo check && cd ~/FlowNotes && npx vitest run && npm run build`
  - Expected: `cargo test` 100% PASS (0 warnings), `cargo check` exit 0 (0 warnings), `npx vitest run` 100% PASS, `npm run build` exit 0.
- [ ] **Step 5: Commit**
  ```bash
  git add src/lib/markdownCodec.ts src/components/editor/ src/App.tsx
  git commit -m "feat(calendar): add bidirectional fn-cal/fn-event editor sync, backlinks, and duplicate/paste hygiene"
  ```

---

## Self-Review

- **Spec coverage:** §5.1–5.6 (Tasks 2–3), §6.1–6.2 (Tasks 3–4), §7.1–7.3 (Tasks 3, 5, 10), §8.1 shell completo sin pestaña `Inicio` (Task 1), §8.2–8.5 (Tasks 7–9), §9 `VALARM` (Task 5), §10 IPC completo (Tasks 5–6). Sin huecos.
- **Type consistency:** `TrashKind::CalendarItem`, `NoteTaskSyncPatch`, `SaveNoteResult`, `CalendarItemSummary` (con `missedCount`), `CalendarConfigState` (`defaultTimezone`, `displayTimezone`, `weekStartsOn`), `SidePeekState` (`note | calendarItem`), `openCalendarSidePeek` y `stripCalendarTaskMarkers` coinciden exactamente entre backend, tipos TS y tests.
- **Review Focus:** los 5 puntos críticos están mapeados a tests explícitos en Tasks 2, 3, 4, 5 y 10.
- **Proportion:** plan enfocado en firmas, contratos, valores exactos y aserciones de test sin transcribir implementaciones completas.
