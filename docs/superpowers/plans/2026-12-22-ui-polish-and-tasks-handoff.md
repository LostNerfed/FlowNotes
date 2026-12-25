# FlowNotes — Handoff Detallado: Pulido Visual, Simplificación UX y Nuevo Módulo `Tareas`

> **Fecha:** 2026-12-22  
> **Repositorio:** `~/FlowNotes`  
> **Rama / Commit base:** `main` en `bab44bb` (`fix(calendar): resolve final whole-branch review integration and coherence findings`)  
> **Estado del árbol de trabajo:** Limpio (sin cambios pendientes, sin worktrees activos, sin remoto configurado).  
> **Propósito:** Documento completamente autocontenido para transferir a otra IA o ingeniero la especificación técnica, causas raíz verificadas, snippets exactos y plan TDD de ejecución sin depender del historial previo del chat.

---

## 1. Resumen Ejecutivo

FlowNotes es una aplicación de escritorio local-first (Tauri v2 + React 19 + TypeScript `strict: true` + TipTap v3 + SQLite WAL/FTS5 fuera del Vault) inspirada visualmente en Notion Light/Dark y pensada para agenda universitaria/docencia, notas Markdown y gestión RFC 5545 (`VEVENT` / `VTODO`).

Ya están **fusionados en `main` (`bab44bb`) y verificados**:

- **Fase 1 (Core):** Vault Markdown en disco, árbol de carpetas, pestañas, `SidePeekDrawer`, editor TipTap v3, `[[WikiLinks]]`, Backlinks, `Cmd+K`, Favoritos, Home Base, Papelera, Historial de versiones y Backups `.zip` diarios.
- **Fase 2 (Calendario RFC 5545 / CalDAV-ready + Sidebar a altura completa):** Almacenamiento `.flownotes/calendars/<cal-id>/<uid>.ics`, índice SQLite derivado, recurrencias `RRULE`/`RDATE`/`EXDATE`, overrides `RECURRENCE-ID`, alarmas `VALARM`, vistas Día/Semana/Mes/Lista, panel derecho de tareas, integración en editor (`<!-- fn-cal:<uid> -->`), `Cmd+Shift+C`, y barra lateral extendida hasta el borde superior sin pestaña `Inicio` fijada.

Resultados de verificación conocidos en `bab44bb`:

- `cargo test`: **91/91 passed** (0 warnings)
- `cargo check`: **OK** (0 warnings)
- `npx vitest run`: **20 archivos / 162 tests passed**
- `npm run build` (`tsc --noEmit && vite build`): **OK** (371 ms; warning esperado de chunk `> 500 kB` de Vite)

Este documento cubre **dos partes** listas para implementar secuencialmente:

1. **Parte A — 6 correcciones, pulidos visuales y simplificaciones UX:**
   - **A.1:** Fix macOS WKWebView — checkboxes de calendarios (y del resto de la app) que pierden el color al deseleccionar la ventana.
   - **A.2:** Fix alineación vertical del checkbox en checklists del editor y reemplazo del emoji nativo `📅` por icono Lucide `<Calendar />`.
   - **A.3:** Mejora de contraste WCAG AA en Modo Claro manteniendo la estética cálida de Notion.
   - **A.4:** Campos adicionales visibles al crear en `QuickCreatePopover` (`Ubicación`, `Prioridad`, `Descripción`, `URL`).
   - **A.5:** Reubicación del botón de preferencias de calendario a la barra superior, eliminación del footer de `CalendarLeftPanel` y simplificación de filtros en un popover compacto `Filtrar`.
   - **A.6:** Pestañas con unión curva cóncava estilo Google Chrome (`TitlebarTabs.tsx`).
2. **Parte B — Nuevo módulo `Tareas` (To-Do List independiente y unificado):**
   - Entrada fija `Tareas` debajo de `Calendario` en el sidebar (`Cmd+Shift+T`).
   - **Cero duplicación de almacenamiento:** usa los mismos recursos RFC 5545 `VTODO` en `.flownotes/calendars/<cal-id>/<uid>.ics` y el mismo índice SQLite `calendar_items`.
   - Nuevo comando IPC `list_all_tasks` + DTO `TaskListItem` + `TasksWorkspace` con listas inteligentes, captura rápida inline, vista `Lista detallada` y vista `Tablero Kanban`.

---

## 2. Solicitud de producto

El alcance funcional está recogido en el resumen y en las tareas de implementación.

---

## 3. Contexto Técnico, Mapa de Archivos Clave y Restricciones Globales

### 3.1 Stack y versiones

- **Desktop:** Tauri v2 (Rust `rustc >= 1.96`)
- **Frontend:** React 19, TypeScript (`strict: true`), Vite, Tailwind CSS v4, `@fontsource/inter`, `lucide-react`
- **Editor:** TipTap v3 (`^3.35.3`)
- **Estado:** Zustand (`tabsStore`, `workspaceStore`, `calendarStore`, `themeStore`)
- **Índice:** SQLite WAL + FTS5 **estrictamente fuera del Vault** (`<app_data_dir>/indexes/<sha256>/index.db`)
- **Tests:** `cargo test` (Rust) + Vitest + jsdom + Testing Library (`vitest.config.ts` excluye `.worktrees/**`)

### 3.2 Restricciones obligatorias del proyecto

1. **Idioma 100% español** en la UI, centralizado en `src/i18n/es.ts` (evitar strings visibles hardcodeados).
2. **100% offline**, 0 CDNs, mantener intacta la CSP estricta en `src-tauri/tauri.conf.json`.
3. **Contrato IPC Rust ↔ TS:** todos los DTOs usan `#[serde(rename_all = "camelCase")]`.
4. **Vault como única fuente de verdad:**
   - Notas: archivos `.md` con frontmatter YAML.
   - Calendario y tareas: `.flownotes/calendars/<cal-id>/<uid>.ics` (RFC 5545 `VEVENT` / `VTODO`) y `.flownotes/calendars/calendars.json`.
   - Toda escritura en disco debe usar `write_atomic` y marcar `EchoSuppressor` **antes** de escribir.
   - SQLite es índice derivado reconstruible.
5. **Comandos Tauri pesados:** implementar como `async fn` delegando el trabajo bloqueante con `run_blocking`.
6. **Sistema visual:** fidelidad a Notion Light/Dark usando exclusivamente los CSS custom properties de `src/styles/tokens.css` (sin librerías CSS externas de calendario).

### 3.3 Mapa rápido de archivos clave existentes

| Área | Archivo | Rol / Referencia |
|---|---|---|
| Tokens / CSS | `src/styles/tokens.css` | Tokens Light (`:root`, líneas 1–55) y Dark (`[data-theme="dark"]`, líneas 57–106) |
| Test tokens | `src/styles/__tests__/tokens.test.ts` | Aserta valores hex literales (líneas 8–16) |
| Estilos editor | `src/index.css` | `.flownotes-prose` (líneas 27–33) y `ul[data-type="taskList"]` (líneas 88–120) |
| Shell / Tabs | `src/components/shell/TitlebarTabs.tsx` | Barra de pestañas superior (`38px`) sin pestaña `Inicio` fijada |
| Shell / Sidebar | `src/components/shell/Sidebar.tsx` | Sidebar a altura completa (`Buscar` → `Inicio` → `Calendario` en líneas 157–199) |
| App / Atajos | `src/App.tsx` | Atajos (`Cmd+Shift+C` en líneas 293–298, `Cmd+T` en líneas 300–305), render por `activeTab.kind` (línea 677) |
| Stores | `src/stores/tabsStore.ts` | `TabKind` (línea 4), `openTab`, `openCalendarSidePeek`, `SidePeekState` |
| Stores | `src/stores/calendarStore.ts` | Calendarios, ocurrencias, `overdueTasks`, `unscheduledTasks`, `itemsByUidCache`, acciones CRUD |
| Calendario UI | `src/components/calendar/CalendarWorkspace.tsx` | Cabecera `48px` (líneas 425–549), selector vista, filtros, `+ Nuevo`, toggle panel derecho |
| Calendario UI | `src/components/calendar/CalendarLeftPanel.tsx` | Lista de calendarios y checkboxes (líneas 435–462), footer preferencias (líneas 615–626) |
| Calendario UI | `src/components/calendar/QuickCreatePopover.tsx` | Popover de creación rápida (`popoverStyle` líneas 298–304, formulario líneas 318–568) |
| Calendario UI | `src/components/calendar/CalendarTasksPanel.tsx` | Panel derecho de tareas del calendario |
| Calendario UI | `src/components/calendar/CalendarItemSidePeek.tsx` | Editor completo en Side Peek (`childTasks` actualmente solo en `draft.kind === "vevent"`, línea 1580) |
| Editor TipTap | `src/components/editor/CalendarTaskItemView.tsx` | Nodo `taskItem` con `calUid` (`label` línea 113, `input` líneas 115–120, emojis `📅` líneas 146 y 174) |
| Home | `src/components/home/HomeBaseView.tsx` | Checkboxes de agenda y tareas pendientes (líneas 254, 343) |
| i18n | `src/i18n/es.ts` | `ES.calendar.quickCreate` en líneas 472–496 |
| IPC / Tipos TS | `src/lib/ipc.ts`, `src/lib/types.ts` | Contratos `CalendarItemSummary`, `CalendarItemDetail`, `CreateCalendarItemInput`, `childTasks` (línea 332) |
| Backend Rust | `src-tauri/src/calendar_models.rs` | DTOs `CalendarItemSummary` (207–226), `CalendarItemDetail` (230–263), `CreateCalendarItemInput` (267–300+) |
| Backend Rust | `src-tauri/src/calendar_ics.rs` | Parseo y serialización RFC 5545 |
| Backend Rust | `src-tauri/src/calendar_store.rs` | Lectura/escritura atómica `.ics` + `calendars.json` |
| Backend Rust | `src-tauri/src/calendar_alarms.rs` | Motor de recordatorios `VALARM` |
| Backend Rust | `src-tauri/src/sqlite_index.rs` | `calendar_items` (con índice `idx_cal_items_related` línea 165), `list_unscheduled_task_paths` (1919), `list_overdue_task_paths` (1947), `list_child_task_paths` (1975) |
| Backend Rust | `src-tauri/src/lib.rs` | Comandos IPC (`list_calendar_occurrences` 2333, `list_unscheduled_tasks` 2353, `list_overdue_tasks` 2363) |
| Especificaciones | `docs/superpowers/specs/2026-12-20-flownotes-design.md`, `docs/superpowers/specs/2026-12-22-calendar-caldav-design.md` | Specs base del proyecto |

---

## 4. Parte A — Pulido Visual, Simplificación UX y Corrección de Bugs (6 Bloques)

### A.1 — Fix macOS WKWebView: checkboxes de calendarios (y notas) pierden el color al perder foco

- **Problema observado:** Al hacer clic en otra ventana (p. ej. Voice / Antigravity) y dejar FlowNotes en segundo plano, los checkboxes de `Personal`, `Docencia` y `Estudio` pierden el color del check y se ven grises/lavados.
- **Causa raíz exacta:**
  - `src/components/calendar/CalendarLeftPanel.tsx:446-453`: usa `<input type="checkbox" style={{ accentColor: accentCss }}>` nativo junto con un punto redundante `<span style={{ backgroundColor: accentCss }} className="h-2 w-2 shrink-0 rounded-full">` en líneas `454-458`. En macOS WKWebView, la pseudo-clase `:window-inactive` desatura `accent-color` automáticamente en controles nativos de formulario.
  - Mismo patrón nativo con `accent-[var(--accent-blue)]` o `accent-color` en:
    - `src/components/editor/CalendarTaskItemView.tsx:115-120`
    - `src/index.css:105-110` (`.flownotes-prose ul[data-type="taskList"] li > label input[type="checkbox"]`)
    - `src/components/calendar/CalendarListView.tsx:146,270`
    - `src/components/calendar/CalendarTimeGrid.tsx:707,958`
    - `src/components/calendar/CalendarMonthView.tsx:356,637`
    - `src/components/calendar/CalendarTasksPanel.tsx:442`
    - `src/components/calendar/CalendarItemSidePeek.tsx:972,1601`
    - `src/components/calendar/QuickCreatePopover.tsx:409`
    - `src/components/editor/ScheduleTaskPopover.tsx:378`
    - `src/components/home/HomeBaseView.tsx:254,343`
- **Solución exacta:**
  - Crear un componente reutilizable `src/components/ui/CustomCheckbox.tsx` (o `src/components/shared/CustomCheckbox.tsx`) que **conserve un `<input type="checkbox" className="peer sr-only" />` nativo** dentro de un `<label>` para preservar al 100% la accesibilidad por teclado, foco (`peer-focus-visible:ring-2`) y todos los tests existentes que usan `getByRole("checkbox", { name: ... })`:
    ```tsx
    import { Check } from "lucide-react";
    import type { ChangeEvent } from "react";

    export interface CustomCheckboxProps {
      checked: boolean;
      onChange: (event: ChangeEvent<HTMLInputElement>) => void;
      color?: string;
      ariaLabel?: string;
      disabled?: boolean;
      size?: "sm" | "md";
      title?: string;
      onMouseDown?: (event: React.MouseEvent<HTMLLabelElement>) => void;
      onClick?: (event: React.MouseEvent<HTMLLabelElement>) => void;
    }

    export function CustomCheckbox({
      checked,
      onChange,
      color = "var(--accent-blue)",
      ariaLabel,
      disabled = false,
      size = "sm",
      title,
      onMouseDown,
      onClick,
    }: CustomCheckboxProps) {
      const boxSize = size === "md" ? "h-[15px] w-[15px]" : "h-3.5 w-3.5";
      const iconSize = size === "md" ? "h-3 w-3" : "h-2.5 w-2.5";

      return (
        <label
          title={title}
          onMouseDown={onMouseDown}
          onClick={onClick}
          className={`relative inline-flex shrink-0 items-center justify-center select-none ${
            disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer"
          }`}
        >
          <input
            type="checkbox"
            checked={checked}
            disabled={disabled}
            aria-label={ariaLabel}
            onChange={onChange}
            className="peer sr-only"
          />
          <span
            aria-hidden="true"
            style={{
              backgroundColor: checked ? color : "transparent",
              borderColor: color,
            }}
            className={`flex ${boxSize} items-center justify-center rounded-[3.5px] border-[1.5px] transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--accent-blue)] peer-focus-visible:ring-offset-1 peer-focus-visible:ring-offset-[var(--bg-canvas)]`}
          >
            {checked && (
              <Check className={`${iconSize} text-white`} strokeWidth={3} />
            )}
          </span>
        </label>
      );
    }
    ```
  - En `CalendarLeftPanel.tsx:445-462`:
    - Si se usa `<label>` contenedor con el nombre del calendario, **no anidar dos `<label>`** — colocar el `<input type="checkbox" className="peer sr-only" />` + el `<span>` visual directamente dentro del `<label>` existente (o usar `ariaLabel={cal.name}` en `CustomCheckbox` y un `<span>` clickable hermano o `<label htmlFor={id}>`).
    - **Eliminar el punto de color redundante** (`<span style={{ backgroundColor: accentCss }} className="h-2 w-2 shrink-0 rounded-full" aria-hidden="true" />` en líneas `454-458`): el propio checkbox pintado con `accentCss` cumple esa función visual con mayor limpieza.
  - En `src/index.css:105-110`: para los checkboxes estándar de TipTap que no pasan por `CalendarTaskItemView` (o como fallback CSS global en `.flownotes-prose`), estilizar con `appearance: none; -webkit-appearance: none;` + `border` + `background-color` + `::after` o SVG mask en `:checked` para que WKWebView jamás desature el color al perder foco.
  - Aplicar `CustomCheckbox` (o `appearance-none`) en `CalendarTaskItemView`, `CalendarListView`, `CalendarTimeGrid`, `CalendarMonthView`, `CalendarTasksPanel`, `CalendarItemSidePeek` (sección `childTasks` y `allDay`), `QuickCreatePopover` (`allDay`), `ScheduleTaskPopover` y `HomeBaseView`.
- **Nota de compatibilidad con tests:** Mantener `<input type="checkbox">` presente en el DOM (con `sr-only` o `appearance-none`) asegura que `EditorCalendarSync.test.tsx:980` (`li[data-type="taskItem"] input[type="checkbox"]`) y `getByRole("checkbox")` sigan pasando sin cambios estructurales frágiles.
- **Archivos a tocar:** `src/components/ui/CustomCheckbox.tsx` (nuevo), `src/components/calendar/CalendarLeftPanel.tsx`, `src/components/editor/CalendarTaskItemView.tsx`, `src/index.css`, `CalendarListView.tsx`, `CalendarTimeGrid.tsx`, `CalendarMonthView.tsx`, `CalendarTasksPanel.tsx`, `CalendarItemSidePeek.tsx`, `QuickCreatePopover.tsx`, `ScheduleTaskPopover.tsx`, `HomeBaseView.tsx`.
- **Tests a actualizar/añadir:**
  - `src/components/calendar/__tests__/CalendarShellAndModals.test.tsx`: verificar que el checkbox de cada calendario sigue accesible por `getByRole("checkbox", { name: cal.name })`, conserva `backgroundColor` inline cuando `checked` y no renderiza el punto duplicado.
  - `src/components/editor/__tests__/EditorCalendarSync.test.tsx`: asegurar que toggling `li[data-type="taskItem"] input[type="checkbox"]` continúa funcionando.

---

### A.2 — Fix alineación vertical del checkbox y reemplazo del emoji `📅` en checklists del editor

- **Problema observado:** El checkbox en las tareas del editor se ve ligeramente desplazado hacia arriba respecto al texto (especialmente con tipografía de `15px` o al editar encabezados/líneas múltiples), y el icono nativo de calendario (`📅`) se ve disonante ("raro") frente al estilo monocromo de FlowNotes.
- **Causa raíz exacta:**
  - `src/components/editor/CalendarTaskItemView.tsx:113`: `<label className="mt-[0.22rem] flex shrink-0 select-none items-center">` frente a `.flownotes-prose` (`font-size: 15px; line-height: 1.65;` = `24.75px` line box en `src/index.css:29-30`). Con `mt-[0.22rem]` (`~3.5px`), el centro del checkbox de `15px` queda en `~11px` en vez de `~12.375px`, y al variar tamaño de texto en `em` se desalinea todavía más.
  - `src/index.css:99-103`: repite `margin-top: 0.22rem;` en `.flownotes-prose ul[data-type="taskList"] li > label`.
  - `src/components/editor/CalendarTaskItemView.tsx:145-147` y `:174`: renderizan `<span>📅</span>` (emoji a color del SO).
- **Solución exacta:**
  - En `CalendarTaskItemView.tsx:110-121`: cambiar `<label>` a `flex h-[1.65em] shrink-0 select-none items-center` (eliminar `mt-[0.22rem]`). Esto centra matemáticamente el checkbox con la primera línea de texto independientemente del zoom o tamaño de fuente.
  - En `src/index.css:99-103`:
    ```css
    .flownotes-prose ul[data-type="taskList"] li > label {
      flex: 0 0 auto;
      display: flex;
      align-items: center;
      height: 1.65em;
      margin-top: 0;
      user-select: none;
    }
    ```
  - En `CalendarTaskItemView.tsx`: importar `Calendar` de `lucide-react` y reemplazar:
    - Línea `145-147` (dentro del chip de fecha): `<Calendar className="h-3 w-3 shrink-0" strokeWidth={1.75} aria-hidden="true" />`
    - Línea `172-175` (botón hover para programar tarea):
      ```tsx
      <button
        type="button"
        aria-label={ES.calendar.editor.scheduleButtonLabel}
        title={ES.calendar.editor.scheduleTask}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={handleScheduleClick}
        className="flex h-6 w-6 items-center justify-center rounded-[4px] text-[var(--text-muted)] opacity-0 transition-opacity hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] focus-visible:opacity-100 group-hover/cal-task:opacity-100"
      >
        <Calendar className="h-3.5 w-3.5" strokeWidth={1.75} aria-hidden="true" />
      </button>
      ```
  - **Nota sobre checklists en títulos:** Verificar también si existe algún caso donde un `taskItem` contenga un `<h1/h2/h3>` y alinear `label` si aplica (`li:has(> div > h1) > label { height: 1.25em; }` o mantener `h-[1.65em]` para `<p>` y asegurar que el `<span contentEditable={false}>` de la derecha en línea `128` use `flex h-[1.65em] shrink-0 items-center` en vez de `mt-0.5`).
- **Archivos a tocar:** `src/components/editor/CalendarTaskItemView.tsx`, `src/index.css`.
- **Tests a actualizar/añadir:** `src/components/editor/__tests__/EditorCalendarSync.test.tsx` (verificar que el botón de programar y el chip no renderizan el emoji `📅` y sí un `<svg>` Lucide, y que el `<label>` usa alineación centrada `h-[1.65em]`).

---

### A.3 — Mejora de contraste en Modo Claro (WCAG AA manteniendo calidez Notion)

- **Problema observado:** En Modo Claro el contraste de textos secundarios, muted y bordes se siente débil / lavado.
- **Causa raíz exacta (`src/styles/tokens.css:1-49`):**
  - `--text-muted: #9B9A97` ≈ **2.7:1** sobre `#FFFFFF` y **2.5:1** sobre `#F7F6F3` (falla WCAG AA para texto normal 4.5:1).
  - `--text-secondary: #787774` ≈ **4.2:1** sobre `#F7F6F3` (falla WCAG AA en el sidebar).
  - `--border-hairline: #E1E1DE` muy tenue en pantallas brillantes.
  - `--color-yellow-text: #DFAB01` sobre `--color-yellow-tag-bg: #FBF3DB` ≈ **2.1:1**.
- **Valores exactos propuestos para `:root` (Light Mode):**

| Token | Actual | Nuevo | Notas / Contraste aprox. |
|---|---|---|---|
| `--bg-canvas` | `#FFFFFF` | `#FFFFFF` | Sin cambio |
| `--bg-sidebar` | `#F7F6F3` | `#F6F5F1` | (O mantener `#F7F6F3` si se prefiere mínimo diff; ver nota abajo sobre `tokens.test.ts:9`) |
| `--bg-hover` | `#EFEFEF` | `#ECEBE7` | Hover cálido más legible |
| `--bg-subtle` | `#F1F1EF` | `#F0EFEA` | Separación sutil respecto al lienzo blanco |
| `--border-hairline` | `#E1E1DE` | `#D8D6D0` | Líneas más nítidas sin verse duras |
| `--text-primary` | `#37352F` | `#262522` | ~`15.1:1` sobre `#FFFFFF` |
| `--text-secondary` | `#787774` | `#52504B` | ~`7.7:1` sobre canvas, ~`7.1:1` sobre sidebar (WCAG AAA) |
| `--text-muted` | `#9B9A97` | `#6C6A64` | ~`5.2:1` sobre canvas (WCAG AA) |
| `--color-gray-text` | `#787774` | `#5C5A54` | ~`6.5:1` sobre `#EBECED` |
| `--color-yellow-text` | `#DFAB01` | `#9E7400` | ~`4.5:1` sobre `#FBF3DB` (antes ~`2.1:1`) |

  *(No tocar `[data-theme="dark"]` en líneas `57-106`, el usuario únicamente reportó bajo contraste en Modo Claro.)*
- **Trampa de test obligatoria:** `src/styles/__tests__/tokens.test.ts:8-11` aserta los hex literales exactos:
  ```ts
  expect(css).toContain("--bg-canvas: #FFFFFF");
  expect(css).toContain("--bg-sidebar: #F7F6F3"); // actualizar solo si se cambia a #F6F5F1
  expect(css).toContain("--text-primary: #37352F"); // -> #262522
  expect(css).toContain("--border-hairline: #E1E1DE"); // -> #D8D6D0
  ```
  Actualizar `tokens.test.ts` en el mismo commit/tarea y añadir una verificación numérica de ratio de contraste WCAG AA (≥ 4.5:1 para `--text-primary`, `--text-secondary` y `--text-muted` sobre `--bg-canvas`, y ≥ 4.5:1 para `--text-secondary` sobre `--bg-sidebar`).
- **Archivos a tocar:** `src/styles/tokens.css`, `src/styles/__tests__/tokens.test.ts`.

---

### A.4 — Campos adicionales al crear en `QuickCreatePopover.tsx`

- **Problema observado:** Al crear un nuevo evento o tarea en `QuickCreatePopover`, no aparecen campos como `Ubicación` (ni descripción, prioridad o URL); el usuario tiene que crearlo primero y luego abrir el Side Peek para añadirlos.
- **Causa raíz exacta:** `CreateCalendarItemInput` en `src-tauri/src/calendar_models.rs:267-300+` y `src/lib/types.ts` **ya soportan** `location`, `url`, `priority`, `bodyMd` / `description` y `categories`, pero `src/components/calendar/QuickCreatePopover.tsx` solo expone título, fecha, todo el día, hora inicio/fin, calendario, `RecurrenceBuilder`, `VALARM` y `relatedToUid`.
- **Solución exacta:**
  1. Añadir estado local en `QuickCreatePopover.tsx`:
     - `location` (`""`)
     - `priority` (`0` = ninguna; opciones `0 | 9 | 5 | 1`)
     - `url` (`""`)
     - `bodyMd` (`""`)
     - `showMoreDetails` (`false`)
  2. UI compacta dentro del cuerpo scrollable del `<form>` (`max-h-[85vh]` + contenedor interno `min-h-0 flex-1 overflow-y-auto`):
     - **Ubicación (siempre visible tanto en `vevent` como en `vtodo`):** fila con icono `<MapPin className="h-3.5 w-3.5 text-[var(--text-muted)]" />` + `<input type="text" value={location} placeholder={ES.calendar.quickCreate.locationPlaceholder} />`.
     - **Prioridad (visible en modo `vtodo`):** `<select>` compacto (`Ninguna` → `0`, `Baja` → `9`, `Media` → `5`, `Alta` → `1`).
     - **Toggle colapsable `+ Más detalles (Descripción, URL)`:** al expandirlo muestra:
       - `<input type="url" value={url} placeholder={ES.calendar.quickCreate.urlPlaceholder} />`
       - `<textarea rows={2} value={bodyMd} placeholder={ES.calendar.quickCreate.descriptionPlaceholder} />`
  3. Al llamar `createItem(...)`: enviar los campos normalizados (`location: location.trim() || null`, `url: url.trim() || null`, `priority: kind === "vtodo" ? priority : 0`, `bodyMd: bodyMd.trim() || null`).
  4. Reajustar `popoverStyle.top` en `QuickCreatePopover.tsx:302` de `window.innerHeight - 520` a `window.innerHeight - 580` (y asegurar `Math.max(12, ...)`) para evitar cortes en pantallas de `768–800px` de altura.
  5. Añadir claves faltantes en `src/i18n/es.ts` dentro de `ES.calendar.quickCreate` (después de línea `495`):
     - `locationLabel: "Ubicación"`
     - `locationPlaceholder: "Añadir ubicación o sala"`
     - `priorityLabel: "Prioridad"`
     - `moreDetails: "+ Más detalles (Descripción, URL)"`
     - `hideDetails: "− Ocultar detalles"`
     - `urlLabel: "URL"`
     - `urlPlaceholder: "https://..."`
     - `descriptionLabel: "Descripción"`
     - `descriptionPlaceholder: "Notas o detalles iniciales..."`
- **Archivos a tocar:** `src/components/calendar/QuickCreatePopover.tsx`, `src/i18n/es.ts`.
- **Tests a actualizar/añadir:** `src/components/calendar/__tests__/CalendarShellAndModals.test.tsx` (verificar que `location`, `priority` en `vtodo`, `url` y `bodyMd` bajo `+ Más detalles` se pasan correctamente en el payload de `createItem`).

---

### A.5 — Reubicar preferencias de calendario arriba, quitar footer inferior y simplificar filtros

- **Problema observado:** `CalendarLeftPanel.tsx:615-626` tiene una división inferior (`border-t`) únicamente para el botón de engranaje `⚙️` (`ES.calendar.leftPanel.preferences`). Además, la cabecera de `48px` de `CalendarWorkspace.tsx:433-548` agrupa demasiados controles planos en línea (selector de vista + buscador + select de tipo + ocultar completadas + limpiar + `+ Nuevo` + toggle panel derecho).
- **Causa raíz exacta:**
  - `src/components/calendar/CalendarLeftPanel.tsx:615-626`: bloque `{/* Footer preferences */}`.
  - `src/components/calendar/CalendarWorkspace.tsx:460-522`: filtros expandidos permanentemente en la cabecera.
- **Solución exacta:**
  1. Eliminar por completo el bloque `{/* Footer preferences */}` (`lines 615-626`) de `src/components/calendar/CalendarLeftPanel.tsx` y la prop `onOpenSettings` de `CalendarLeftPanel` (o dejarla opcional sin renderizar nada).
  2. Colocar el botón de preferencias `⚙️` (`Settings` de `lucide-react`, `aria-label={ES.calendar.leftPanel.preferences}`, `title={ES.calendar.leftPanel.preferences}`, `onClick={onOpenSettings}`) en la barra superior de `48px` de `CalendarWorkspace.tsx`, entre el botón `Filtrar` y `+ Nuevo` (separado opcionalmente por un sutil divisor vertical `h-4 w-px bg-[var(--border-hairline)]`).
  3. **Simplificación de la barra superior:** compactar el bloque `lines 460-522` (buscador `input[type="search"]`, `select` de tipo `Todos / Eventos / Tareas`, toggle `hideCompleted` y botón `Limpiar filtros`) dentro de un único botón **`Filtrar`** (`SlidersHorizontal` de `lucide-react`) con un punto indicador `bg-[var(--accent-blue)]` de `6px` cuando `hasActiveFilters` es `true`. Al hacer clic abre un popover posicionado `right-0 top-full mt-1.5 z-40` con cierre al pulsar `Escape` o clic fuera, conteniendo los mismos 4 controles.
  4. Añadir claves en `src/i18n/es.ts` (`ES.calendar.filterButton: "Filtrar"`).
- **Archivos a tocar:** `src/components/calendar/CalendarLeftPanel.tsx`, `src/components/calendar/CalendarWorkspace.tsx`, `src/i18n/es.ts`.
- **Tests a actualizar/añadir:** `src/components/calendar/__tests__/CalendarShellAndModals.test.tsx` (verificar que el botón de preferencias vive en el header de `CalendarWorkspace`, ya no existe footer en `CalendarLeftPanel`, y abrir `Filtrar` permite buscar, cambiar tipo, ocultar completadas y limpiar).

---

### A.6 — Pestañas con unión curva cóncava estilo Google Chrome (`TitlebarTabs.tsx`)

- **Problema observado:** Las pestañas actuales (`src/components/shell/TitlebarTabs.tsx:73-77`) usan un `rounded-t-[6px]` recto con `border` rectangular y `relative top-[1px]`. El usuario pidió imitar la unión curva orgánica de Google Chrome.
- **Geometría exacta (Chrome Refresh / Material You, 100% compatible con macOS WKWebView):**
  - **Pestaña activa:** `h-[31px]`, `rounded-t-[10px]`, `border border-b-0 border-[var(--border-hairline)]`, `bg-[var(--bg-canvas)]`, `text-[var(--text-primary)]`, `-mb-[1px] z-10 overflow-visible` (para que las orejas inversas nunca se recorten).
  - **Orejas cóncavas inversas (`8px × 8px` SVG inline, `aria-hidden="true"`, `pointer-events-none`):**
    - Izquierda (`className="pointer-events-none absolute bottom-0 -left-[8px] h-[8px] w-[8px]"`):
      ```tsx
      <svg viewBox="0 0 8 8" className="pointer-events-none absolute bottom-0 -left-[8px] h-[8px] w-[8px]" aria-hidden="true">
        <path d="M 8 8 L 0 8 A 8 8 0 0 0 8 0 Z" fill="var(--bg-canvas)" />
        <path d="M 0 8 A 8 8 0 0 0 8 0" fill="none" stroke="var(--border-hairline)" strokeWidth="1" />
      </svg>
      ```
    - Derecha (`className="pointer-events-none absolute bottom-0 -right-[8px] h-[8px] w-[8px]"`):
      ```tsx
      <svg viewBox="0 0 8 8" className="pointer-events-none absolute bottom-0 -right-[8px] h-[8px] w-[8px]" aria-hidden="true">
        <path d="M 0 8 L 8 8 A 8 8 0 0 1 0 0 Z" fill="var(--bg-canvas)" />
        <path d="M 8 8 A 8 8 0 0 1 0 0" fill="none" stroke="var(--border-hairline)" strokeWidth="1" />
      </svg>
      ```
    - *Por qué SVG inline en lugar de `corner-shape` o `radial-gradient`:* soporte perfecto en WKWebView, bordes vectoriales nítidos a Retina 2x y adaptación automática a Light/Dark tokens CSS.
  - **Pestañas inactivas:** sin borde propio, `h-[28px] mb-[3px] rounded-[8px]`, `text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]`.
  - **Separador vertical entre inactivas:** `<span aria-hidden="true" className="h-3.5 w-px shrink-0 bg-[var(--border-hairline)]" />` renderizado solo entre pestaña `i` e `i + 1` cuando ni `i` ni `i + 1` estén activas ni en hover (se puede manejar con estado `hoveredTabId` o `group-hover` + lógica limpia de `activeIndex`).
  - **Overflow con muchas pestañas:** en `<div role="tablist">` (`TitlebarTabs.tsx:43-47`), cambiar `max-w-full` por `min-w-0 px-2` (`overflow-x-auto overflow-y-hidden` cuidando que `pt-1` + `h-[38px]` del `<header>` contenga perfectamente `31px` + las orejas `bottom-0`), evitando que el botón `+` (`onNewTab`) salga empujado fuera de la ventana. *Comprobar visualmente que `overflow-x-auto` no corte el `-left-[8px]` de la primera pestaña activa gracias a `px-2` (`8px`).*
  - En la misma tarea (o en Parte B Tarea 5), preparar el renderizado de icono para `tab.kind === "tasks"` con `<CheckSquare className="h-3.5 w-3.5" strokeWidth={1.75} />`.
- **Archivos a tocar:** `src/components/shell/TitlebarTabs.tsx`.
- **Tests a actualizar/añadir:** `src/components/shell/__tests__/TitlebarTabs.test.tsx` (verificar presencia de los dos SVG cóncavos en la pestaña activa y ausencia en inactivas, ocultar separadores adyacentes a la pestaña activa, y accesibilidad `role="tab"` + `aria-selected`).

---

## 5. Parte B — Nuevo Módulo `Tareas` (To-Do List Independiente y Unificado)

### 5.1 Principio arquitectónico: cero duplicación

- **NO crear una tabla ni formato paralelo para tareas.**
- Toda tarea del apartado **`Tareas`** es un recurso **`VTODO` RFC 5545** estándar guardado en `.flownotes/calendars/<cal-id>/<uid>.ics` e indexado en `calendar_items` (`kind = 'vtodo'`).
- Beneficios inmediatos:
  - Una tarea creada en **`Tareas`** (con o sin fecha), una tarea creada en **`Calendario`**, y una tarea promovida desde una nota `.md` (`<!-- fn-cal:<uid> -->`) comparten el mismo `UID`.
  - Sincronización automática en **Inicio**, **Calendario**, **Tareas**, **Side Peek**, **`Cmd+K`**, **Papelera**, **Backups `.zip`** y futura sincronización **CalDAV**.
  - `Calendario` sigue mostrando las tareas de forma resumida (ideal para *time-blocking*), mientras **`Tareas`** ofrece vista detallada, gestión por listas inteligentes y tablero Kanban.

### 5.2 Navegación y Shell

- **Sidebar (`src/components/shell/Sidebar.tsx:157-199`):** agregar botón **`Tareas`** (icono `CheckSquare` de `lucide-react`) inmediatamente debajo de **`Calendario`**:
  - Orden: `Buscar` → `Inicio` → `Calendario` → **`Tareas`**
  - Prop nueva: `isTasksActive: boolean`, `onOpenTasks: (options?: { newTab?: boolean }) => void`
- **Tabs (`src/stores/tabsStore.ts:4`):** extender `TabKind`:
  ```ts
  export type TabKind = "home" | "note" | "agenda" | "tasks" | "postits" | "graph";
  ```
- **Pestaña (`src/components/shell/TitlebarTabs.tsx`):** icono `CheckSquare` cuando `tab.kind === "tasks"`.
- **Atajo global (`src/App.tsx:293-305`):**
  - `Cmd+Shift+T` (`event.shiftKey && lower === "t"`, con guard `if (!vault) return;`) abre/activa la pestaña singleton `"tasks"` (`Cmd+Click` en el sidebar abre una pestaña adicional).
  - *Nota:* `Cmd+T` (`!event.shiftKey && lower === "t"`) permanece intacto para crear nueva nota.
- **Render principal (`src/App.tsx:677`):** agregar rama `activeTab.kind === "tasks"` → `<TasksWorkspace />`.
- **i18n (`src/i18n/es.ts`):** `ES.sidebar.tasks = "Tareas"`, `ES.tabs.tasksTitle = "Tareas"`, y sección `ES.tasks.*` con todos los textos de listas inteligentes, prioridades, vistas, agrupación, Kanban y estados vacíos.

### 5.3 Contrato Backend Rust e IPC (`list_all_tasks` + `TaskListItem`)

Hoy el backend dispone de `list_calendar_occurrences`, `list_unscheduled_tasks` y `list_overdue_tasks` (`src-tauri/src/lib.rs:2333, 2353, 2363`), pero **no existe** un comando que devuelva todas las `VTODO` (incluyendo completadas, próximas, atrasadas, sin fecha, `parentSummary`, `sourceNoteTitle` y conteo de subtareas).

#### Nuevo DTO `TaskListItem` en `src-tauri/src/calendar_models.rs`

```rust
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskListItem {
    // Campos base equivalentes a CalendarItemSummary
    pub uid: String,
    pub calendar_id: String,
    pub kind: CalendarItemKind, // siempre Vtodo
    pub summary: String,
    pub dtstart: Option<String>,
    pub dtend: Option<String>,
    pub due: Option<String>,
    pub all_day: bool,
    pub timezone: Option<String>,
    pub status: String,
    pub priority: i32,
    pub is_recurring: bool,
    pub related_to_uid: Option<String>,
    pub source_note_id: Option<String>,
    pub categories: Vec<String>,
    pub color_override: Option<String>,
    pub overdue_occurrence_start: Option<String>,
    pub missed_count: u32,

    // Extensiones específicas para vista detallada de Tareas
    pub description: String,
    pub location: Option<String>,
    pub url: Option<String>,
    pub duration: Option<String>,
    pub completed_at: Option<String>,
    pub percent_complete: Option<u8>,
    pub parent_summary: Option<String>,
    pub source_note_title: Option<String>,
    pub subtasks_total: u32,
    pub subtasks_completed: u32,
}
```

*(Crear el interface espejo `TaskListItem` en `src/lib/types.ts` y wrapper `listAllTasks` en `src/lib/ipc.ts`.)*

#### Nuevo método SQLite en `src-tauri/src/sqlite_index.rs`

- `list_all_task_paths(&self, calendar_ids: Option<&[String]>, include_completed: bool) -> Result<Vec<(String, String)>, AppError>`
  - Consulta `calendar_items WHERE kind = 'vtodo'`.
  - Si `!include_completed`, filtra `UPPER(status) NOT IN ('COMPLETED', 'CANCELLED')`.
  - Si se especifican `calendar_ids`, filtra por `calendar_id IN (...)`.
  - Resolver `parent_summary` (consulta por `uid = related_to_uid`) y `source_note_title` (JOIN o lookup contra tabla `notes` por `source_note_id`).
  - Reutilizar `list_child_task_paths(&uid)` (`sqlite_index.rs:1975`) para contar subtareas `VTODO` hijas (`related_to_uid == uid`) y sumar los checkboxes Markdown `- [ ]` / `- [x]` / `- [X]` detectados en `X-FLOWNOTES-BODY-MD` (ignorando bloques de código fenced).

#### Nuevo comando Tauri `async fn list_all_tasks` en `src-tauri/src/lib.rs`

```rust
#[tauri::command]
async fn list_all_tasks(
    now_iso: String,
    calendar_ids: Option<Vec<String>>,
    include_completed: bool,
    lookback_days: Option<u32>,
    state: State<'_, AppState>,
) -> Result<Vec<TaskListItem>, AppError>
```

- Ejecutar dentro de `run_blocking`.
- Calcular `overdue_occurrence_start` y `missed_count` de forma consistente con `list_overdue_tasks_impl` (`lib.rs:1527`), usando `lookback_days.unwrap_or(90)` para tareas recurrentes atrasadas.
- Registrar en `tauri::generate_handler![...]` en `src-tauri/src/lib.rs`.

#### Extensión en `CalendarItemSidePeek.tsx` (subtareas en `VTODO`)

- Actualmente `src/components/calendar/CalendarItemSidePeek.tsx:1580` condiciona la sección `childTasks` a `{draft.kind === "vevent" && (...)}`.
- Cambiar a mostrar la sección **"Subtareas"** también cuando `draft.kind === "vtodo"` (reutilizando `detail.childTasks`, que ya se puebla en `src-tauri/src/lib.rs:944-947` desde `list_child_task_paths`). Ajustar etiqueta/título contextual para `vtodo` (p. ej. `Subtareas` vs `Tareas vinculadas`).

### 5.4 Diseño de la Interfaz `TasksWorkspace` (`src/components/tasks/`)

Layout de **2 paneles** respetando los tokens Notion Light/Dark:

1. **Panel izquierdo (`220px`, colapsable — `TasksSidebar.tsx`):**
   - **Listas inteligentes** con contadores en vivo:
     - `Bandeja de entrada` (`dtstart == null && due == null`, no completadas — tareas independientes por organizar)
     - `Hoy` (vencen o inician hoy, más indicador opcional de atrasadas)
     - `Próximas` (con fecha futura)
     - `Atrasadas` (badge rojo suave `--color-red-surface-bg` / `--color-red-text` si `> 0`)
     - `Todas` (todas las pendientes)
     - `Completadas` (ordenadas por `completedAt DESC`)
   - **Sección `Listas / Calendarios`:** filtra por calendario (`Personal`, `Docencia`, `Estudio`, etc.) usando los mismos colores pastel y `CustomCheckbox`.
   - **Sección `Prioridad`:** filtro rápido `Alta (1)` / `Media (5)` / `Baja (9)`.

2. **Área principal (`TasksWorkspace.tsx`):**
   - **Barra superior (`48px`):**
     - Toggle panel izquierdo
     - Título de la vista activa + contador
     - Selector de vista **`[Lista | Tablero Kanban]`**
     - Selector **`Agrupar por`** (`Ninguno | Fecha | Prioridad | Lista | Estado`, visible en modo Lista)
     - Buscador rápido
     - Botón primario **`+ Nueva tarea`** (abre `QuickCreatePopover` en `defaultKind: "vtodo"`)
   - **Barra de captura rápida inline (`TasksQuickAddBar.tsx`, justo debajo de la barra superior):**
     - Input *"Añadir tarea y pulsar Enter..."* con controles compactos inline (sin modal):
       - **Fecha** (`Sin fecha / Hoy / Mañana / Elegir fecha`)
       - **Prioridad** (`Flag` con colores semánticos: rojo=Alta `1`, naranja=Media `5`, azul=Baja `9`, gris=Ninguna `0`)
       - **Lista / Calendario** (`Personal`, `Docencia`, `Estudio`)
       - **Evento vinculado** opcional (`RELATED-TO`)
     - `Enter` crea el `VTODO` inmediatamente mediante `calendarStore.createItem(...)` y limpia el input para captura rápida en serie.
   - **Vista `Lista detallada` (`TasksListView.tsx`):**
     - Filas compactas pero ricas (más detalle que en el calendario):
       - `CustomCheckbox` coloreado según prioridad (rojo Alta, naranja Media, azul Baja, borde neutro Ninguna) que llama a `toggleTaskCompletion`.
       - Título (tachado si completada) + línea secundaria discreta con:
         - Badge de **fecha/hora** (rojo si vencida) + icono `Repeat` si es recurrente + badge `missedCount`
         - Chip de **Lista/Calendario**
         - Chip de **Ubicación** (si existe)
         - Chip de **Evento padre** (`Link2` + `parentSummary`)
         - Chip de **Nota origen** (`FileText` + `sourceNoteTitle`, clicable para abrir la nota)
         - Badge de **Subtareas** (`subtasksCompleted/subtasksTotal`, solo si `subtasksTotal > 0`)
       - Acciones rápidas en hover: `Programar fecha`, `Cambiar prioridad`, `Abrir en Side Peek`, `Eliminar`.
       - Clic en la fila abre el **Side Peek** (`useTabsStore.getState().openCalendarSidePeek(task.uid, ...)`).
   - **Vista `Tablero Kanban` (`TasksKanbanView.tsx`):**
     - 3 columnas: **`Por hacer`** (`NEEDS-ACTION`), **`En progreso`** (`IN-PROCESS`), **`Completadas`** (`COMPLETED`).
     - Drag-and-drop entre columnas actualiza `status` vía `updateItem`:
       - **Regla crítica para tareas recurrentes (Decision 2.A):** si la tarea es recurrente y se mueve a `Completadas`, usar `toggleTaskCompletion` para completar solo la ocurrencia activa en lugar de sobrescribir la serie maestra. Para otros cambios de columna en tareas recurrentes, abrir `RecurrenceScopeModal`.
     - Tarjetas muestran prioridad, título, fecha, calendario, subtareas y evento/nota vinculada; `+ Añadir` al pie de cada columna.

3. **Integración / simplificación en `CalendarWorkspace`:**
   - En `src/components/calendar/CalendarTasksPanel.tsx`, añadir un enlace discreto arriba **`Abrir Tareas →`** que llama a `useTabsStore.getState().openTab({ kind: "tasks", title: ES.tabs.tasksTitle, closable: true })`, manteniendo el panel derecho del calendario enfocado en *time-blocking* rápido.

### 5.5 Plan de Implementación por Tareas (TDD, orden recomendado)

Ejecutar Parte A y luego Parte B en 6 tareas pequeñas y verificables:

1. **Tarea 1 (Parte A — Tokens, Checkbox custom y Editor):**
   - Actualizar `src/styles/tokens.css` (Light Mode) + `src/styles/__tests__/tokens.test.ts` (incluir check de contraste WCAG AA).
   - Crear `src/components/ui/CustomCheckbox.tsx` y reemplazar checkboxes nativos en `CalendarLeftPanel.tsx` (quitando el punto redundante `:454-458`), `CalendarTaskItemView.tsx`, `src/index.css` y vistas restantes listadas en A.1.
   - Corregir `h-[1.65em]` (`mt-0`) y reemplazar emojis `📅` por `<Calendar />` de Lucide en `CalendarTaskItemView.tsx`.
   - Verificar: `npx vitest run src/styles/__tests__/tokens.test.ts src/components/editor/__tests__/EditorCalendarSync.test.tsx src/components/calendar/__tests__/CalendarShellAndModals.test.tsx`.

2. **Tarea 2 (Parte A — Pestañas Chrome, engranaje arriba y popover `Filtrar`):**
   - Implementar geometría SVG cóncava de Chrome + separadores inteligentes + `min-w-0 px-2` en `src/components/shell/TitlebarTabs.tsx`.
   - Eliminar footer de `CalendarLeftPanel.tsx:615-626`.
   - Añadir botón `Settings` y popover compacto `Filtrar` (`SlidersHorizontal` + punto azul cuando `hasActiveFilters`) en `CalendarWorkspace.tsx`.
   - Actualizar tests en `TitlebarTabs.test.tsx` y `CalendarShellAndModals.test.tsx`.

3. **Tarea 3 (Parte A — Campos extra en `QuickCreatePopover`):**
   - Agregar `location`, `priority` (en `vtodo`), `+ Más detalles` (`url` + `bodyMd`) y ajuste de `popoverStyle.top` (`window.innerHeight - 580`) en `QuickCreatePopover.tsx` + claves en `src/i18n/es.ts`.
   - Añadir tests en `CalendarShellAndModals.test.tsx`.

4. **Tarea 4 (Parte B — Backend `list_all_tasks` + subtareas `VTODO`):**
   - Añadir `TaskListItem` en `src-tauri/src/calendar_models.rs`, `list_all_task_paths` + conteo de subtareas (hijas `VTODO` + checkboxes Markdown en `body_md`) en `src-tauri/src/sqlite_index.rs`, y comando `async fn list_all_tasks` en `src-tauri/src/lib.rs` (registrado en `generate_handler!`).
   - Espejar tipos/IPC en `src/lib/types.ts` y `src/lib/ipc.ts`.
   - Habilitar sección `Subtareas` (`detail.childTasks`) en `CalendarItemSidePeek.tsx` también para `draft.kind === "vtodo"`.
   - Añadir unit/integration tests en Rust (`cargo test`) cubriendo: tareas sin fecha, atrasadas (incluyendo recurrentes), completadas, `parentSummary`, `sourceNoteTitle`, conteo de subtareas `VTODO` + Markdown.

5. **Tarea 5 (Parte B — Store, navegación Sidebar, pestaña y `Cmd+Shift+T`):**
   - Extender `TabKind` con `"tasks"` en `src/stores/tabsStore.ts`.
   - Añadir entrada **`Tareas`** en `src/components/shell/Sidebar.tsx` debajo de **`Calendario`**.
   - Añadir icono `CheckSquare` para `tab.kind === "tasks"` en `TitlebarTabs.tsx`.
   - Cablear `Cmd+Shift+T` (con guard `if (!vault) return;`) y render `<TasksWorkspace />` en `src/App.tsx`.
   - Añadir estado `allTasks` + acción `refreshAllTasks` (sincronizada con el evento `calendar://changed`) en `src/stores/calendarStore.ts` (o un `src/stores/tasksStore.ts` suscrito al mismo evento).
   - Actualizar `Sidebar.test.tsx` y `TitlebarTabs.test.tsx`.

6. **Tarea 6 (Parte B — UI completa de `Tareas` y enlace desde Calendario):**
   - Crear `src/components/tasks/TasksWorkspace.tsx`, `TasksSidebar.tsx`, `TasksQuickAddBar.tsx`, `TasksListView.tsx`, `TasksKanbanView.tsx`.
   - Añadir claves `ES.tasks.*` en `src/i18n/es.ts`.
   - Añadir enlace `Abrir Tareas →` en `src/components/calendar/CalendarTasksPanel.tsx`.
   - Escribir suite `src/components/tasks/__tests__/TasksWorkspace.test.tsx` (listas inteligentes, filtros, captura rápida con Enter, agrupación, Kanban D&D respetando recurrentes, apertura de Side Peek, sincronización tras crear/completar).
   - Ejecutar verificación integral final.

---

## 6. Checklist de Verificación y Pitfalls Conocidos del Codebase

### 6.1 Comandos de verificación obligatorios

```bash
cd ~/FlowNotes/src-tauri && cargo test && cargo check
cd ~/FlowNotes && npx vitest run && npm run build
```

Criterios de aceptación adicionales:
- Prueba manual en macOS (`npm run tauri dev`):
  1. Con `Personal`, `Docencia` y `Estudio` marcados, hacer clic fuera de la ventana de FlowNotes — los checkboxes deben mantener el 100% de su color.
  2. En Modo Claro, textos secundarios, placeholders y etiquetas muted deben leerse con claridad sin esfuerzo.
  3. En un documento con checklist y en un encabezado/título, el checkbox queda centrado respecto a la primera línea y el icono es Lucide monocromo (no emoji `📅`).
  4. Al crear un elemento desde `+ Nuevo` o clic en el calendario, `Ubicación`, `Prioridad` (`vtodo`), `URL` y `Descripción` están disponibles sin abrir Side Peek.
  5. El botón de preferencias `⚙️` aparece en la cabecera del calendario y no queda footer inferior en `CalendarLeftPanel`; `Filtrar` abre el popover compacto con búsqueda, tipo y ocultar completadas.
  6. La pestaña activa muestra unión curva cóncava estilo Chrome hacia el lienzo y las pestañas inactivas muestran divisores sutiles que desaparecen junto a la activa/hover; con muchas pestañas el botón `+` permanece visible.
  7. **`Tareas`** aparece debajo de **`Calendario`**, abre con clic y `Cmd+Shift+T`, sincroniza en vivo con **Calendario**, **Inicio** y notas `.md`, y soporta listas inteligentes, captura rápida inline, vista Lista y Tablero Kanban.

### 6.2 Pitfalls conocidos del codebase

- **`tokens.test.ts` aserta hex literales:** líneas `8-16` verifican `--text-primary: #37352F` y `--border-hairline: #E1E1DE` literalmente. Cambiar `tokens.css` sin actualizar el test lo romperá de inmediato.
- **WKWebView `:window-inactive` desatura `accent-color`:** nunca confiar en `accent-color` nativo de `<input type="checkbox">` en macOS; usar `CustomCheckbox` o `appearance-none`.
- **`RecurrenceScopeModal` debe permanecer en `createPortal(..., document.body)`:** si se renderiza dentro de `SidePeekDrawer`, el `transform: translate-x-0` atrapa `position: fixed`.
- **`VTODO` con `duration` exige `dtend: null`:** el backend prioriza `DTEND` sobre `DURATION`; además, una `VTODO` recurrente de todo el día requiere `DTSTART;VALUE=DATE`.
- **`EchoSuppressor` antes de escribir:** en cualquier escritura nueva al Vault, marcar siempre el supresor de eco antes de `write_atomic` para evitar reindexaciones circulares del file watcher.
- **SQLite estrictamente fuera del Vault:** no guardar caches ni `.db` dentro de la carpeta del usuario.
- **`vitest.config.ts` excluye `.worktrees/**`:** no eliminar esa exclusión si se trabaja con git worktrees.
- **Flake preexistente de 1 segundo en Rust:** `backup::tests::concurrent_backups_and_daily_checks_do_not_collide_or_leave_tmp_files` puede fallar ocasionalmente por colisión de timestamp de 1 segundo (p. ej. `left: 3, right: 4`); al re-ejecutar `cargo test` pasa `91/91`.
- **Notas no bloqueantes preexistentes de la revisión final de Calendario:**
  1. En `docs/superpowers/specs/2026-12-22-calendar-caldav-design.md` §5.1 conviene alinear la redacción sobre `displayTimezone: null` vs fallback a `defaultTimezone`.
  2. `CommandPalette` muestra dígitos de reloj en UTC para algunos `CalendarSearchHit` con hora (mejora independiente opcional).
