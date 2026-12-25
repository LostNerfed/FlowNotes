# FlowNotes — Especificación de Diseño: Calendario / Planner Nativo (RFC 5545 / CalDAV-Ready)

- **Fecha:** 2026-12-22
- **Estado:** Aprobado (listo para planificación e implementación)
- **Alcance:** Reemplaza y adelanta el Módulo 3 (*"Agenda Unificada"*) de [2026-12-20-flownotes-design.md](2026-12-20-flownotes-design.md), incorporándolo como nueva opción principal **`Calendario`** inmediatamente debajo de **`Inicio`** en el Sidebar, con motor **RFC 5545** nativo en Rust listo para **CalDAV (RFC 4791)** e integración bidireccional con páginas `.md`.
- **Idioma de la UI:** Español (textos centralizados en [src/i18n/es.ts](../../../src/i18n/es.ts)).

---

## 1. Intención y Por Qué (Intent & Why)

### El problema
La razón principal por la que se construye FlowNotes es contar con un **planner real y nativo** dentro del mismo espacio de trabajo donde viven las notas y apuntes. En la Fase 1 ya existe la base del editor Notion + Vault `.md`, pero no hay calendario ni gestión de eventos/tareas con fecha. Por separado:
- **Google Calendar** resuelve muy bien la interacción temporal (vistas horarias, recurrencias con excepción por ocurrencia, drag-and-drop, múltiples calendarios y recordatorios), pero separa pobremente el contexto rico (apuntes, checklists, páginas del curso) y no integra tareas escritas dentro de documentos.
- **Obsidian + plugins** exige sintaxis manual frágil y configuración de varios complementos para lograr un flujo básico de calendario + tareas.

### Casos de uso clave
1. **Clases y eventos recurrentes de docencia (`VEVENT` + `RRULE`):** ej. *Cálculo I — Lun/Mié/Vie 08:00–10:00* hasta fin de semestre, pudiendo cancelar o mover solo la clase de un día festivo sin alterar el resto de la serie.
2. **Tareas recurrentes (`VTODO` + `RRULE`):** ej. *Publicar guía semanal cada jueves*, marcando como completada la ocurrencia actual sin cerrar las semanas futuras.
3. **Tareas aisladas (`VTODO`):** ej. *Examen parcial 1* o *Entrega de laboratorio*, con fecha/hora opcional (o en bandeja *Sin fecha* para hacer *time-blocking*), opcionalmente vinculadas a un evento padre mediante `RELATED-TO`.
4. **Tareas nacidas dentro de una página `.md`:** escribir un checklist normal en los apuntes de una clase o proyecto y promoverlo al calendario en 1 clic — pidiendo fecha, hora, recurrencia, calendario y evento vinculado — manteniendo ambos lados sincronizados automáticamente.

---

## 2. Objetivos, No-Objetivos y Anti-Objetivos

### Objetivos (Goals)
1. **Paridad funcional diaria con Google Calendar:** vistas **Día**, **Semana**, **Mes** y **Lista**; clic o arrastre en la grilla para crear; arrastrar para mover y redimensionar duración (snap de 15 min); eventos *Todo el día* vs. con horario; múltiples calendarios toggleables con color Notion; búsqueda y filtros rápidos; recordatorios locales; y diálogo de 3 alcances para series recurrentes (*"Solo esta ocurrencia / Esta y las siguientes / Toda la serie"*).
2. **Implementación profunda y fiel de RFC 5545:** soporte nativo para `VEVENT`, `VTODO`, `RRULE`, `RDATE`, `EXDATE`, `RECURRENCE-ID`, `RELATED-TO`, `VALARM` y zonas horarias IANA (`VTIMEZONE` / `chrono-tz`), guardando archivos `.ics` estándar en el Vault estructurados según **CalDAV (RFC 4791)** e importación/exportación `.ics` sin pérdida de propiedades externas.
3. **Integración bidireccional sin fricción Página ↔ Calendario (Opción 1 elegida por el usuario):** promover cualquier checklist `- [ ]` de una nota al calendario mediante un popover rápido en hover, además de los comandos `/tarea` y `/evento` en el menú `/`, manteniendo estado y título sincronizados en ambos sentidos.
4. **Coherencia visual 100% Notion Light/Dark:** reutilización estricta de [tokens.css](../../../src/styles/tokens.css), bordes hairline `1px`, controles discretos en hover, `SidePeekDrawer` y `NotionEditor` existentes.
5. **Protección de datos consistente con Fase 1:** escrituras atómicas (`temp + sync_all + rename`), índice SQLite derivado fuera del Vault, watcher con supresión de eco, Papelera y auto-backups `.zip` diarios.

### No-Objetivos (esta entrega — v1 del Calendario)
- **Cliente HTTP CalDAV remoto (`PROPFIND` / `REPORT` / `PUT` / `DELETE` contra iCloud, Nextcloud, Fastmail) y OAuth2 de Google Calendar / Google Tasks:** la arquitectura en disco queda 100% preparada (1 recurso `.ics` por `UID`, `SEQUENCE`, metadatos `caldav` opcionales en `calendars.json`, preservación lossless de propiedades externas), pero la sincronización por red se implementará en una iteración posterior para mantener FlowNotes 100% offline y con CSP estricta en esta fase. *(Nota de ecosistema: Google CalDAV no soporta `VTODO`, por lo que una integración futura con Google requerirá API propietaria de Google Tasks aparte).*
- **Invitaciones de asistentes por correo (`iTIP` / `iMIP`)** o generación automática de enlaces de videollamada.
- **Notificaciones persistentes con la app cerrada (`launchd` daemon):** en v1 los recordatorios `VALARM` se evalúan y notifican mientras FlowNotes permanece abierta.

### Anti-Objetivos (Condiciones de fallo aunque compile)
- Almacenar el calendario en JSON propietario incompatible con `.ics`/CalDAV o destruir propiedades RFC 5545 al reescribir un archivo `.ics` importado.
- Duplicar fechas, horas o `RRULE` dentro del Markdown `.md` (generando desincronización entre la nota y el calendario).
- Borrar silenciosamente una tarea `.ics` del calendario cuando el usuario corta o elimina una línea de checklist en el editor de notas.
- Romper la estética cálida Notion Light/Dark imponiendo estilos rígidos de librerías de calendario de terceros.

---

## 3. Restricciones y Contexto del Código Existente

- **Stack actual (Fase 1 en `main`):** Tauri v2, Rust, React 19, TypeScript (`strict: true`), Vite, Tailwind CSS v4, TipTap v3, Zustand, SQLite WAL + FTS5 fuera del Vault (`<app_data_dir>/indexes/<sha256>/index.db`).
- **Nuevas dependencias permitidas:**
  - Rust (`src-tauri/Cargo.toml`): `icalendar` (con features `parser` y `chrono-tz`), `rrule`, `chrono-tz`, `iana-time-zone`, `tauri-plugin-notification` (`v2`).
  - Frontend (`package.json`): `@tauri-apps/plugin-notification` (`v2`).
  - Se mantiene la restricción de **0 dependencias de CDN/red** y la **CSP estricta** en [tauri.conf.json](../../../src-tauri/tauri.conf.json).
- **Puntos de contacto reales en Fase 1:**
  - [Sidebar.tsx](../../../src/components/shell/Sidebar.tsx) — insertar `Calendario` justo debajo de `Inicio`.
  - [tabsStore.ts](../../../src/stores/tabsStore.ts) — ya reserva `TabKind = "agenda"`; extender `SidePeekState` a unión discriminada (`note | calendarItem`).
  - [SidePeekDrawer.tsx](../../../src/components/shell/SidePeekDrawer.tsx) — renderizar editor/detalle completo de `VEVENT`/`VTODO` reutilizando `NotionEditor` para el cuerpo Markdown.
  - [HomeBaseView.tsx](../../../src/components/home/HomeBaseView.tsx) — incorporar resumen de hoy/próximos 7 días y tareas pendientes.
  - [CommandPalette.tsx](../../../src/components/shell/CommandPalette.tsx) — buscar e incluir eventos y tareas junto a páginas `.md`.
  - [NotionEditor.tsx](../../../src/components/editor/NotionEditor.tsx), [SlashMenu.tsx](../../../src/components/editor/SlashMenu.tsx), [BacklinksPanel.tsx](../../../src/components/editor/BacklinksPanel.tsx) y [markdownCodec.ts](../../../src/lib/markdownCodec.ts) — extender `TaskItem` con `calUid`, añadir bloque `/evento`, `/tarea` y subsección de vínculos de calendario en backlinks.
  - [sqlite_index.rs](../../../src-tauri/src/sqlite_index.rs) — incrementar `SCHEMA_VERSION` de `"1"` a `"2"` y añadir tablas/índices de calendario (dispara reconstrucción limpia automática al abrir un Vault existente).
  - [watcher.rs](../../../src-tauri/src/watcher.rs) — permitir `.flownotes/calendars/calendars.json` y `.flownotes/calendars/<cal-id>/*.ics` en `should_ignore_rel_path`.
  - [trash.rs](../../../src-tauri/src/trash.rs) — añadir `TrashKind::CalendarItem` (conservando `TrashKind::AgendaItem` por compatibilidad).
  - [lib.rs](../../../src-tauri/src/lib.rs) y [default.json](../../../src-tauri/capabilities/default.json) — registrar comandos IPC, `tauri-plugin-notification` y scheduler Tokio de alarmas.

---

## 4. Enfoques Evaluados y Decisión

| Criterio | Enfoque A (Elegido): Motor RFC 5545 en Rust + Grilla propia React/Tailwind | Enfoque B (Descartado): Motor Rust + librería UI (`FullCalendar` / `Schedule-X`) | Enfoque C (Descartado): Motor iCalendar/RRULE en TypeScript |
| :--- | :--- | :--- | :--- |
| **Fidelidad visual Notion** | Total: control directo sobre tokens Light/Dark, bordes hairline `1px`, checkboxes `VTODO` y controles hover. | Media-baja: el DOM/CSS propio de librerías externas choca con la estética Notion y requiere overrides frágiles. | Alta en UI, pero rompe coherencia backend. |
| **Compatibilidad RFC 5545 / CalDAV** | Real en Rust (`icalendar` + `rrule` + `chrono-tz`), 1 `.ics` por `UID`, preservación lossless y DST correcto. | Igual que A. | Duplica lógica o la mueve fuera de Rust; más difícil mantener paridad futura con CalDAV. |
| **Integración con arquitectura Fase 1** | Reutiliza escrituras atómicas, `EchoSuppressor`, watcher, SQLite FTS5 (`Cmd+K`), Papelera y notificaciones Tokio. | Igual que A, pero añade riesgo de licencias comerciales en vistas/drag avanzados. | Rompe el principio de Rust como dueño del Vault, watcher, indexación y recordatorios en background. |
| **Esfuerzo inicial** | Mayor trabajo en layout de grilla horaria (columnas solapadas + resize drag), acotado y limpio. | Menor arranque inicial, mayor fricción al personalizar. | Más rápido de prototipar, deuda técnica inmediata. |

**Decisión:** **Enfoque A** (aprobado por el usuario).

---

## 5. Arquitectura de Datos RFC 5545 / CalDAV-Ready

### 5.1 Disposición en el Vault (Cloud-Safe y CalDAV RFC 4791)
```text
<VaultRoot>/.flownotes/calendars/
├── calendars.json                  # Catálogo de calendarios + preferencias
├── personal/
│   ├── 01JFG9...@flownotes.local.ics
│   └── 01JFGA...@flownotes.local.ics
├── docencia/
│   └── 01JFGB...@flownotes.local.ics
└── estudio/
    └── 01JFGC...@flownotes.local.ics
```

- **Regla fundamental CalDAV (RFC 4791):** exactamente **1 archivo `.ics` por recurso `UID`** (`<uid>.ics`, sanitizando caracteres no seguros de filesystem si un `UID` importado contiene `/` o `:` y guardando el `UID` real intacto dentro del `.ics`). Cada archivo contiene un `VCALENDAR` completo (`VERSION:2.0`, `PRODID:-//FlowNotes//Calendar 1.0//ES`, `CALSCALE:GREGORIAN`) con el componente maestro (`VEVENT` o `VTODO`) y **todas** sus excepciones/overrides `RECURRENCE-ID` del mismo `UID` dentro de ese mismo archivo.
- **Metadatos del catálogo (`.flownotes/calendars/calendars.json`):**
  ```json
  {
    "version": 1,
    "defaultTimezone": "America/Guatemala",
    "displayTimezone": null,
    "weekStartsOn": "monday",
    "calendars": [
      {
        "id": "personal",
        "name": "Personal",
        "color": "green",
        "visible": true,
        "isDefault": true,
        "description": "",
        "sortOrder": 0,
        "caldav": null
      }
    ]
  }
  ```
  - Si `calendars.json` no existe al inicializar el módulo por primera vez, se detecta la zona horaria IANA del sistema operativo (`iana-time-zone`, fallback `"UTC"`) para `defaultTimezone` y se crean 3 calendarios iniciales: **`Personal`** (`green`, `isDefault: true`), **`Docencia`** (`blue`) y **`Estudio`** (`purple`).
  - **Zona horaria de visualización vs. creación:** cuando `displayTimezone` es `null`, la grilla sigue dinámicamente la zona horaria actual del sistema operativo (ideal al viajar); si el usuario fija una zona explícita, la proyección usa esa zona. `defaultTimezone` es el `TZID` asignado por defecto a los nuevos ítems con hora. Ambas preferencias y `weekStartsOn` (`monday | sunday`) se editan mediante `update_calendar_preferences` desde Ajustes y desde un acceso de engranaje en el panel izquierdo del Calendario.
  - Siempre debe existir al menos 1 calendario (impedir borrar el último; si se elimina un calendario no vacío, el usuario elige entre mover sus ítems al calendario por defecto o enviarlos a la Papelera).
  - El campo opcional `caldav` reserva la estructura para la futura capa de red (`{ accountId, collectionHref, ctag, syncToken, readOnly }`).

### 5.2 Preservación Lossless de Propiedades Externas y Conflictos de Descripción
Al parsear un `.ics` (creado en FlowNotes, importado manualmente o modificado externamente por otro cliente), el modelo interno en Rust conserva un vector de propiedades crudas no modeladas directamente en UI (`ATTENDEE`, `ORGANIZER`, `GEO`, `CLASS`, `ATTACH`, `FREEBUSY`, `X-*` desconocidos) así como bloques `VTIMEZONE` originales y parámetros de propiedades no alteradas. Al reescribir el archivo tras una edición en FlowNotes, estas propiedades y bloques se re-emiten sin pérdida, incrementando `SEQUENCE` y actualizando `LAST-MODIFIED` / `DTSTAMP`.

- **Resolución de conflicto `DESCRIPTION` vs. `X-FLOWNOTES-BODY-MD`:** al guardar, FlowNotes almacena `X-FLOWNOTES-DESC-HASH` con el hash SHA-256 en hexadecimal del texto plano normalizado `DESCRIPTION` que generó desde `X-FLOWNOTES-BODY-MD`. Al cargar, importar o recargar vía watcher:
  - Si `X-FLOWNOTES-BODY-MD` existe y (`X-FLOWNOTES-DESC-HASH` coincide con `sha256(DESCRIPTION)` o `DESCRIPTION` está vacío), se usa `X-FLOWNOTES-BODY-MD`.
  - Si `DESCRIPTION` cambió externamente (`sha256(DESCRIPTION) != X-FLOWNOTES-DESC-HASH`), FlowNotes **adopta el `DESCRIPTION` entrante** como cuerpo para no descartar silenciosamente ediciones hechas desde clientes CalDAV/externos, y refresca `X-FLOWNOTES-BODY-MD` + `X-FLOWNOTES-DESC-HASH` al volver a guardar.

### 5.3 Campos Soportados en `VEVENT` (Eventos)
- **Estándar RFC 5545 / RFC 7986:** `UID` (ULID `@flownotes.local` para ítems nuevos; preservado si importado), `DTSTAMP`, `CREATED`, `LAST-MODIFIED`, `SEQUENCE`, `SUMMARY`, `DESCRIPTION` (texto plano derivado del cuerpo Markdown para compatibilidad con otros clientes), `LOCATION`, `URL`, `DTSTART` (`VALUE=DATE` para todo el día o `TZID=<IANA>` / UTC para horario), `DTEND` (**exclusivo** en `VALUE=DATE`: un evento de 1 día el `2026-12-22` se escribe como `DTSTART;VALUE=DATE:20261222` y `DTEND;VALUE=DATE:20261223`), `DURATION` (soportado al leer; al escribir se normaliza o preserva si fue definido así externamente), `RRULE`, `RDATE`, `EXDATE`, `RECURRENCE-ID`, `STATUS` (`CONFIRMED | TENTATIVE | CANCELLED`), `TRANSP` (`OPAQUE | TRANSPARENT`), `CATEGORIES` (mapea a nombres de tags del Vault), `COLOR` (RFC 7986 opcional), `VALARM` (múltiples alarmas con `ACTION:DISPLAY`, `TRIGGER` relativo ej. `-PT15M` / `-PT1H` / `-P1D` o absoluto, y `DESCRIPTION`).
- **Extensiones propias de FlowNotes (`X-FLOWNOTES-*`):**
  - `X-FLOWNOTES-BODY-MD`: cuerpo completo en Markdown/TipTap (tablas, checklists, callouts, fórmulas) para el Side Peek sin perder interoperabilidad del `DESCRIPTION` plano.
  - `X-FLOWNOTES-NOTE-IDS`: lista separada por comas de ULIDs de páginas `.md` vinculadas.
  - `X-FLOWNOTES-COLOR`: override opcional de `SemanticColor` Notion.

### 5.4 Campos Soportados en `VTODO` (Tareas aisladas y recurrentes)
- **Estándar RFC 5545:** `UID`, `DTSTAMP`, `CREATED`, `LAST-MODIFIED`, `SEQUENCE`, `SUMMARY`, `DESCRIPTION`, `LOCATION`, `URL`, `DTSTART` (opcional; inicio de bloque de trabajo/time-blocking o fecha de inicio), `DUE` (opcional; fecha/hora límite — si faltan tanto `DTSTART` como `DUE`, la tarea es **"Sin fecha"**), `DURATION` (opcional; usado cuando una tarea se programa como bloque horario en la grilla), `COMPLETED` (UTC), `PERCENT-COMPLETE` (`0..100`), `STATUS` (`NEEDS-ACTION | IN-PROCESS | COMPLETED | CANCELLED`), `PRIORITY` (`0` ninguna, `1` alta, `5` media, `9` baja; al importar se mapean rangos RFC 5545 `1–4 → alta`, `5 → media`, `6–9 → baja`), `RRULE`, `RDATE`, `EXDATE`, `RECURRENCE-ID`, `RELATED-TO;RELTYPE=PARENT:<parent-uid>` (vincula la tarea a un `VEVENT` o `VTODO` padre), `CATEGORIES`, `VALARM`.
- **Extensiones propias de FlowNotes:**
  - `X-FLOWNOTES-BODY-MD`: cuerpo Markdown para el Side Peek.
  - `X-FLOWNOTES-DESC-HASH`: hash SHA-256 del `DESCRIPTION` generado (ver §5.2).
  - `X-FLOWNOTES-SOURCE-NOTE-ID`: ULID de la página `.md` origen si la tarea nació de un checklist inline.
  - `X-FLOWNOTES-LINKED-NOTE-IDS`: ULIDs de páginas `.md` adicionales vinculadas (incluidos `[[WikiLinks]]` del cuerpo).
  - `X-FLOWNOTES-COLOR`: override opcional de `SemanticColor`.
- **Semántica temporal exacta de `VTODO` (`DTSTART` vs. `DUE` vs. `DURATION`):**
  - **Creación con una sola fecha/hora (`QuickCreatePopover` / `ScheduleTaskPopover`):**
    - *Todo el día* (`VALUE=DATE`): escribe `DUE;VALUE=DATE:YYYYMMDD`; si además tiene `RRULE`, escribe también `DTSTART;VALUE=DATE:YYYYMMDD` (requisito RFC 5545 §3.8.5.3 para interoperabilidad estricta con servidores CalDAV).
    - *Con hora*: escribe `DTSTART` (hora elegida) y `DUE` (`DTSTART + duración`, por defecto `30m` si solo se dio hora o el fin elegido).
  - **En Side Peek:** expone tanto **"Fecha límite (`DUE`)"** como el campo opcional **"Bloque de trabajo (`DTSTART` + duración)"**.
  - **Renderizado cuando `DTSTART` y `DUE` difieren:** la tarea se dibuja como bloque horario en `DTSTART` (+ `DURATION`, default `30m`) en las vistas Día/Semana y muestra un badge/marcador discreto de vencimiento en `DUE` (en la bandeja superior o en el día correspondiente).
  - **Drag-and-drop (*time-blocking*):** arrastrar una tarea a una franja horaria de Día/Semana asigna `DTSTART` + `DURATION` (default `60m`) **sin borrar `DUE`** si ya tenía una fecha límite distinta; arrastrar una tarea solo-fecha entre días en Mes o bandeja superior mueve `DUE` (y `DTSTART` si coincidía o si es recurrente).
  - **Regla de `Atrasadas` (`list_overdue_tasks`):** una `VTODO` con `STATUS` distinto de `COMPLETED`/`CANCELLED` está atrasada si `DUE < now`, o (si `DUE` es nulo) si `DTSTART < now`.

### 5.5 Semántica Exacta de Recurrencias y Excepciones (`RRULE` / `RDATE` / `EXDATE` / `RECURRENCE-ID`)
- **Expansión temporal:** realizada exclusivamente en Rust sobre la ventana `[rangeStart, rangeEnd]` usando `rrule` + `chrono-tz` para respetar transiciones de horario de verano (DST). Para series con `DTSTART` en `TZID=<IANA>`, se expande en la zona horaria del componente antes de proyectar a UTC y a la zona de visualización.
- **Unión de instancias:** instancias generadas por `RRULE` ∪ `RDATE` − `EXDATE`, reemplazando cada coincidencia por su override `RECURRENCE-ID` correspondiente (si el override tiene `STATUS:CANCELLED`, se oculta salvo filtro explícito).
- **3 alcances de edición, movimiento y borrado (paridad Google Calendar):**
  1. **`this` (*"Solo esta ocurrencia"*):**
     - **Editar / mover:** inserta o actualiza un componente override con `RECURRENCE-ID` igual al inicio original de esa ocurrencia dentro del **mismo `<uid>.ics`** (sin crear archivos sueltos, conforme a RFC 4791).
     - **Borrar:** añade la fecha/hora original de esa ocurrencia a `EXDATE` en el componente maestro y elimina cualquier override previo con ese `RECURRENCE-ID`.
     - **Completar un `VTODO` recurrente:** crea/actualiza un override con `RECURRENCE-ID` marcado `STATUS:COMPLETED`, `COMPLETED:<now_utc>` y `PERCENT-COMPLETE:100`, dejando intactas las ocurrencias futuras.
  2. **`following` (*"Esta y las siguientes"*):**
     - Si la ocurrencia seleccionada es la primera de la serie, equivale automáticamente a `all`.
     - En otro caso: trunca la serie maestra fijando `UNTIL` en el instante inmediatamente anterior a la ocurrencia seleccionada (reemplazando `COUNT` si existía, conservando solo `EXDATE` y overrides anteriores).
     - Si la acción es editar/mover: crea un **nuevo recurso `<new-uid>.ics`** iniciando en la nueva fecha/hora con los cambios aplicados (migrando overrides posteriores al corte únicamente si siguen siendo válidos bajo la nueva regla). Si la acción es borrar, únicamente trunca el maestro y descarta overrides posteriores.
  3. **`all` (*"Toda la serie"*):**
     - **Editar:** actualiza el componente maestro. Si cambia `DTSTART` manteniendo la misma frecuencia de `RRULE`, desplaza los `RECURRENCE-ID` y `EXDATE` existentes por el delta temporal correspondiente; si cambia la frecuencia o regla estructural de `RRULE` (ej. diaria → semanal), limpia overrides/`EXDATE` incompatibles tras indicarlo brevemente en el diálogo.
     - **Borrar:** mueve `<uid>.ics` completo a la Papelera (`TrashKind::CalendarItem`).
- **Ocurrencia activa y expansión de `Atrasadas` para `VTODO` recurrentes:**
  - `list_overdue_tasks(nowIso, calendarIds?, lookbackDays?)` limita la búsqueda hacia atrás a **`90` días** por defecto (`lookbackDays = 90`) para evitar expansiones ilimitadas.
  - En **`Atrasadas`** (panel derecho y vista `Lista`), cada serie `VTODO` recurrente con ocurrencias vencidas sin completar se colapsa en **1 sola entrada** representando su **ocurrencia atrasada no completada más antigua** dentro de la ventana, junto con `missedCount` (ej. badge `"+2 atrasadas"` si hay más de una).
  - **"Ocurrencia activa actual"** (al marcar `[x]` desde una nota `.md` o llamar `toggle_task_completion` sin `occurrenceStart`): equivale a la ocurrencia no completada más antigua dentro de la ventana de 90 días (si hay atrasadas) o, si no hay atrasadas, la próxima ocurrencia `>= now`.

### 5.6 Importación, Exportación `.ics` y Política de `UID` Único
- **`calendar_items.uid` es globalmente único en el Vault** (`PRIMARY KEY` en SQLite; simplifica `fn-cal:<uid>`, `fn-event:<uid>`, `RELATED-TO` e IPC).
- **Importar `.ics`:** soporta archivos con uno o múltiples componentes `VEVENT`/`VTODO` en el mismo `VCALENDAR`. Agrupa cada componente maestro con sus overrides `RECURRENCE-ID` por `UID` y escribe 1 archivo `<uid>.ics` por recurso en el calendario destino elegido (devuelve `{ imported, updated, skipped, errors }`):
  - Si el `UID` ya existe en el **mismo** `calendarId`: actualiza in-place (preservando `X-FLOWNOTES-*` si el entrante no los trae, aplicando la regla `X-FLOWNOTES-DESC-HASH` de §5.2) y cuenta como `updated`.
  - Si el `UID` ya existe en **otro** calendario del Vault: clona con un nuevo `UID` generado (guardando el original en `X-FLOWNOTES-IMPORTED-FROM-UID` y remapeando referencias `RELATED-TO` internas dentro del mismo lote `.ics`) y cuenta como `imported`, sin sobrescribir el otro calendario.
- **Exportar `.ics`:** genera un `VCALENDAR` válido RFC 5545 para un calendario completo o para un ítem individual (maestro + overrides + `VTIMEZONE` necesario), guardado mediante diálogo nativo `save()` de Tauri.

---

## 6. Índice SQLite Derivado, Watcher, Papelera y Backups

### 6.1 Esquema SQLite (`SCHEMA_VERSION = "2"`)
En [sqlite_index.rs](../../../src-tauri/src/sqlite_index.rs) se añade la versión `"2"` (mantiene `index.db` estrictamente fuera del Vault y reconstruible desde disco):

```sql
CREATE TABLE IF NOT EXISTS calendars (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    color TEXT NOT NULL,
    visible INTEGER NOT NULL DEFAULT 1,
    is_default INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0,
    json_meta TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS calendar_items (
    uid TEXT PRIMARY KEY,
    calendar_id TEXT NOT NULL,
    kind TEXT NOT NULL,               -- 'vevent' | 'vtodo'
    summary TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    location TEXT,
    dtstart_utc INTEGER,              -- Unix seconds (NULL si tarea sin fecha)
    dtend_utc INTEGER,
    due_utc INTEGER,
    all_day INTEGER NOT NULL DEFAULT 0,
    timezone TEXT,
    status TEXT NOT NULL,
    priority INTEGER NOT NULL DEFAULT 0,
    has_rrule INTEGER NOT NULL DEFAULT 0,
    rrule_raw TEXT,
    related_to_uid TEXT,
    source_note_id TEXT,
    linked_note_ids_json TEXT NOT NULL DEFAULT '[]',
    categories_json TEXT NOT NULL DEFAULT '[]',
    color_override TEXT,
    ics_rel_path TEXT UNIQUE NOT NULL,
    mtime_ns INTEGER NOT NULL DEFAULT 0,
    content_hash TEXT NOT NULL DEFAULT ''
);

CREATE VIRTUAL TABLE IF NOT EXISTS calendar_items_fts USING fts5(
    uid UNINDEXED,
    summary,
    description,
    location,
    categories,
    tokenize='unicode61 remove_diacritics 2'
);

CREATE TABLE IF NOT EXISTS calendar_note_links (
    item_uid TEXT NOT NULL REFERENCES calendar_items(uid) ON DELETE CASCADE,
    note_id TEXT NOT NULL,
    role TEXT NOT NULL,               -- 'source' | 'linked' | 'embed'
    PRIMARY KEY (item_uid, note_id, role)
);

CREATE TABLE IF NOT EXISTS fired_alarms (
    alarm_key TEXT PRIMARY KEY,       -- '<uid>|<occurrence_start>|<trigger>'
    fired_at_utc INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_cal_items_cal_kind ON calendar_items(calendar_id, kind);
CREATE INDEX IF NOT EXISTS idx_cal_items_dtstart ON calendar_items(dtstart_utc, dtend_utc);
CREATE INDEX IF NOT EXISTS idx_cal_items_due ON calendar_items(due_utc);
CREATE INDEX IF NOT EXISTS idx_cal_items_rrule ON calendar_items(has_rrule);
CREATE INDEX IF NOT EXISTS idx_cal_items_related ON calendar_items(related_to_uid);
CREATE INDEX IF NOT EXISTS idx_cal_items_source_note ON calendar_items(source_note_id);
CREATE INDEX IF NOT EXISTS idx_cal_note_links_note ON calendar_note_links(note_id);
```

*(Nota: `calendar_note_links.note_id` no usa FK dura a `notes(id)` para que la reindexación de notas y calendario sea independiente en orden y no pierda vínculos si un `.md` se mueve o está temporalmente ausente en sync cloud).*

### 6.2 Watcher, Papelera y Backups
- **Watcher ([watcher.rs](../../../src-tauri/src/watcher.rs)):** `should_ignore_rel_path` deja pasar `.flownotes/calendars/calendars.json` y `.flownotes/calendars/<cal-id>/*.ics` (excluyendo `.tmp.`). Al detectar cambios externos, reindexa de forma incremental y emite `calendar://changed` (`{ kind, calendarId, uid?, relPath }`). Todas las escrituras de FlowNotes marcan la ruta en `EchoSuppressor` antes de escribir. Ante una colisión externa de `UID` duplicado entre archivos al reindexar, gana de forma determinística el primer archivo por orden lexicográfico de `ics_rel_path` y se registra advertencia sin sobrescribir el dueño existente.
- **Papelera ([trash.rs](../../../src-tauri/src/trash.rs)):** nuevo variante `TrashKind::CalendarItem`. Borrar un evento o tarea (o `scope: "all"`) mueve `<uid>.ics` a `.flownotes/trash/<trash-id>/` con su `originalRelPath`; restaurar lo devuelve a su calendario original (o al calendario por defecto si ese calendario ya no existe) y reindexa en SQLite. Si el `UID` ya existe en algún calendario activo al restaurar, se regenera un nuevo `UID` dentro del `.ics` restaurado y en su nombre `<new-uid>.ics` (nunca se produce `<uid> (2).ics` con un `UID` duplicado).
- **Backups ([backup.rs](../../../src-tauri/src/backup.rs)):** ya incluye `.flownotes/` completo dentro del `.zip` diario rotativo, por lo que los calendarios `.ics` quedan protegidos sin cambios adicionales de formato.

---

## 7. Integración Bidireccional Página ↔ Calendario (Opción 1)

### 7.1 Formato en Markdown (`.md`) sin duplicación de estado
1. **Checklist vinculado a un `VTODO`:**
   ```markdown
   - [ ] Preparar examen parcial 1 <!-- fn-cal:01JFG9...@flownotes.local -->
   ```
   - En Markdown estándar/Obsidian el comentario HTML es invisible y la línea sigue siendo una tarea GFM válida.
   - **Cero duplicación de fechas o `RRULE`:** el `.ics` es la única fuente de verdad temporal; la nota solo guarda el puntero `UID`.
   - En TipTap: extensión de `TaskItem` con atributo `calUid: string | null`. El NodeView lee en vivo los metadatos desde el store de calendario (chip discreto `📅 28 dic · 10:00`, icono `🔁` si es recurrente, icono del evento padre si existe `RELATED-TO`, y tono rojo suave si está vencida).

2. **Tarjeta de Evento incrustada (`/evento`):**
   ```markdown
   <!-- fn-event:01JFGB...@flownotes.local -->
   ```
   - En su propia línea en `.md`. En TipTap se renderiza como bloque atómico `CalendarEventEmbedNode`: tarjeta compacta estilo Notion con franja lateral del color del calendario, título, fecha/hora, icono `🔁` si aplica y contador de tareas vinculadas. Clic abre el evento en **Side Peek**. Si el `.ics` fue borrado o movido a Papelera, muestra estado discreto *"Evento no encontrado"* con acciones *Quitar* o *Abrir Papelera*.

### 7.2 Flujos de Usuario en el Editor
1. **Promover un checklist existente:** en hover sobre cualquier `- [ ]` aparece un botón discreto `📅`. Al hacer clic se abre `ScheduleTaskPopover` (pide fecha, hora opcional / *Todo el día*, recurrencia, calendario y campo opcional **"Relacionar con evento"**). Al confirmar, Rust crea `<uid>.ics` (`VTODO` con `X-FLOWNOTES-SOURCE-NOTE-ID:<noteId>` y `RELATED-TO` si se seleccionó evento), asigna `calUid` al `TaskItem` y persiste la nota.
2. **Menú `/`:**
   - `/tarea` inserta un `TaskItem` y abre inmediatamente `ScheduleTaskPopover`.
   - `/evento` abre un selector compacto con 2 pestañas (**Crear nuevo evento** / **Vincular evento existente**) e inserta la tarjeta `CalendarEventEmbedNode`.
3. **Acceso directo desde el chip:** clic en el chip `📅 ...` junto a un checklist abre ese `VTODO` en el **Side Peek**.

### 7.3 Reglas de Sincronización Bidireccional y Prevención de Bucles
- **Nota → Calendario (dentro de `save_note` en Rust):**
  - **Checklists (`<!-- fn-cal:<uid> -->`):** escanea las líneas `- [ ]` / `- [x]` con ese marcador. Como salvaguarda contra duplicados/copias, Rust **solo modifica `<uid>.ics` si `X-FLOWNOTES-SOURCE-NOTE-ID == noteId`**:
    - Si cambió el texto visible del checklist respecto a `SUMMARY`, actualiza `SUMMARY` en el maestro (`scope: "all"` en `VTODO` recurrentes) y emite `calendar://changed`.
    - Si cambió el estado `[x]` / `[ ]`:
      - `VTODO` aislado: alterna entre `STATUS:COMPLETED` (+ `COMPLETED:<now_utc>`) y `STATUS:NEEDS-ACTION`.
      - `VTODO` recurrente: marcar `[x]` completa la **ocurrencia activa actual** (ver §5.5) creando override `RECURRENCE-ID` con `STATUS:COMPLETED`. Si quedan ocurrencias futuras pendientes, `save_note` devuelve el parche de sincronización para desmarcar el checkbox en la nota (y la UI muestra toast *"Ocurrencia completada · Próxima: <fecha>"*); si era la última ocurrencia, el checkbox queda `[x]`. Desmarcar `[ ]` tras haberse completado la última ocurrencia la reabre (`STATUS:NEEDS-ACTION`, limpiando `COMPLETED`).
    - Si un `uid` que tenía `X-FLOWNOTES-SOURCE-NOTE-ID == noteId` ya no aparece en la nota guardada, **NO se elimina el `.ics`** (protege contra cortar/pegar o refactorizar apuntes); únicamente se limpia `X-FLOWNOTES-SOURCE-NOTE-ID` para desvincularlo de forma segura.
  - **Tarjetas de Evento incrustadas (`<!-- fn-event:<uid> -->`):** `save_note` escanea todos los marcadores `fn-event:<uid>` del `.md` y sincroniza `calendar_note_links(role='embed')` y `X-FLOWNOTES-NOTE-IDS` en el `VEVENT` correspondiente (añadiendo o retirando `noteId`), de modo que *"Páginas vinculadas"* en Side Peek y Backlinks siempre estén al día.
- **Calendario → Nota (al editar título o completar un `VTODO` con `sourceNoteId`):**
  - Rust actualiza `<uid>.ics` y, si la nota origen existe en el Vault, parchea atómicamente solo la línea con `<!-- fn-cal:<uid> -->` (preservando el resto del `.md`), marca la ruta en `EchoSuppressor` y emite `calendar://note-task-synced` (`{ noteId, uid, newUid?, summary, checked }`).
  - **Consistencia en `VTODO` recurrente:** completar una ocurrencia desde el Calendario mantiene el checkbox `[ ]` en el `.md` origen mientras queden ocurrencias futuras pendientes (`checked: false` + toast/info con la próxima ocurrencia); solo lo cambia a `[x]` cuando ya no quedan ocurrencias futuras sin completar.
  - **Corte `following` en un `VTODO` recurrente vinculado:** migra `X-FLOWNOTES-SOURCE-NOTE-ID` desde `<old-uid>.ics` hacia `<new-uid>.ics` y reescribe atómicamente `<!-- fn-cal:<old-uid> -->` → `<!-- fn-cal:<new-uid> -->` en la nota origen (emitiendo `calendar://note-task-synced` con `newUid`), para que el checklist siga enlazado a la serie vigente hacia adelante.
  - Si la nota origen está abierta en `NotionEditor`, el frontend aplica una transacción ProseMirror quirúrgica exclusivamente sobre el `TaskItem` con ese `calUid` — sin recargar el documento completo ni perder el cursor o ediciones no guardadas del usuario.
- **Prevención al duplicar o pegar:** `handleDuplicateNode` en [App.tsx](../../../src/App.tsx) y el pegado en TipTap limpian `calUid` / `<!-- fn-cal:<uid> -->` en las copias para que duplicar una nota plantilla nunca secuestre la tarea original.
- **Renombrar/mover páginas:** al enlazar siempre por **ULID** (`X-FLOWNOTES-SOURCE-NOTE-ID`, `X-FLOWNOTES-NOTE-IDS`), renombrar o mover archivos `.md` jamás rompe los vínculos del calendario.
- **Panel de Backlinks ([BacklinksPanel.tsx](../../../src/components/editor/BacklinksPanel.tsx)):** incorpora una subsección discreta **"Eventos y tareas vinculados"** listando los `VEVENT`/`VTODO` que referencian la nota actual (`source`, `embed` o `linked`), clicables para abrir en Side Peek.

---

## 8. Diseño Visual y UX del Módulo `Calendario`

### 8.1 Ubicación en el Shell (Sidebar a Altura Completa + Pestañas sin `Inicio`)
```text
┌───────────────────┬─────────────────────────────────────────────────────────┐
│ [● ● ●]       [«] │ [📘 Clase 04 ×] [📅 Calendario ×] [+]                   │ ← Strip 38px (división vertical prolongada hasta y=0)
│ [F] FlowNotes     ├─────────────────────────────────────────────────────────┤
│ ───────────────── │  ◀ Hoy ▶  Diciembre 2026 [Día][Semana][Mes][Lista] [+Nuevo]
│ 🔍 Buscar     ⌘K  ├──────────────┬──────────────────────────┬───────────────┤
│ 🏠 Inicio         │ Mini-mes     │  Lun 21   Mar 22   Mié 23│ TAREAS        │
│ 📅 Calendario ◀   │  < Dic >     │ 08:00 ┌────────┐         │ ▾ Atrasadas   │
│ ───────────────── │              │       │📘Cálc I│         │  ☐ Calificar  │
│ FAVORITOS         │ CALENDARIOS  │ 10:00 └────────┘  ┌─────┐│ ▾ Próximas    │
│ CARPETAS          │ ☑ Personal   │                   │📝Exa││  ☐ Examen 1   │
│                   │ ☑ Docencia   │ 12:00   (arrastra │     ││ ▾ Sin fecha   │
│                   │ ☑ Estudio    │          o estira)└─────┘│  ☐ Leer paper │
│                   │ [+ Calend.]  │                          │               │
│                   │ Importar.ics │                          │               │
└───────────────────┴──────────────┴──────────────────────────┴───────────────┘
```

- **Sidebar a altura completa (`y = 0` hasta el fondo):** el panel lateral izquierdo sube hasta el borde superior de la ventana y prolonga su borde vertical divisor de `1px` hasta arriba del todo. Su franja superior de `38px` (`data-tauri-drag-region`) deja el espacio libre a la izquierda para los botones de ventana de macOS (`traffic lights`, `74px`) y aloja el botón de colapsar `«` alineado a la derecha; inmediatamente debajo aparece la cabecera `[F] FlowNotes`, luego `Buscar`, `Inicio`, **`Calendario`**, `Favoritos`, `Carpetas` y el pie (`Papelera`, `Respaldos`, `Ajustes`).
- **Barra de pestañas alineada a la derecha de la división:** `<TitlebarTabs />` vive dentro de la columna principal derecha (`<main>`), por lo que las pestañas de documentos abiertos y de `Calendario` comienzan **justo después de la línea vertical divisoria** del sidebar. Cuando el sidebar está colapsado, `<TitlebarTabs />` reserva los `74px` a la izquierda para los botones de macOS y muestra el botón `»` para volver a expandirlo.
- **Sin pestaña fija de `Inicio` arriba:** `Inicio` se abre exclusivamente desde el botón `🏠 Inicio` del sidebar (estado `activeTabId = null` en [tabsStore.ts](../../../src/stores/tabsStore.ts)), sin ocupar una pestaña superior. Las pestañas abiertas (`note`, `agenda`, etc.) se mantienen visibles arriba para volver con 1 clic; el botón `+` y `Cmd+T` crean una nueva página y la abren en pestaña; cerrar la última pestaña (`×` o `Cmd+W`) vuelve limpiamente a `Inicio`. `<Topbar />` se renderiza únicamente cuando la pestaña activa es una nota (`kind === "note"`), evitando una barra redundante en `Inicio` y `Calendario`.
- Entrada fija **`Calendario`** en [Sidebar.tsx](../../../src/components/shell/Sidebar.tsx) inmediatamente debajo de **`Inicio`**. Atajo global in-app: `Cmd+Shift+C`.
- Abre la pestaña `"agenda"` en [tabsStore.ts](../../../src/stores/tabsStore.ts) (pestaña única por defecto; `Cmd+Click` abre pestaña adicional).

### 8.2 Layout de 3 Paneles Responsivos
- **Barra superior (`48px`):** navegación `◀` `Hoy` `▶`, título de periodo (ej. *"Diciembre 2026"* / *"21 – 27 dic 2026"*), selector segmentado `[Día | Semana | Mes | Lista]`, toggles discretos para mostrar/ocultar panel izquierdo y panel de tareas, buscador/filtro rápido (texto, tipo `Todos | Eventos | Tareas`, ocultar completadas) y botón primario `+ Nuevo`.
- **Panel izquierdo colapsable (`220px`):** mini-calendario mensual navegable (salto rápido a día/semana) + sección **Mis Calendarios** con checkboxes de color Notion, menú `•••` en hover (renombrar, cambiar color, exportar `.ics`, eliminar), botón `+ Nuevo calendario`, acción `Importar .ics` y acceso rápido de engranaje para preferencias de calendario (inicio de semana `Lunes`/`Domingo`, `defaultTimezone`, `displayTimezone`; también disponibles en Ajustes).
- **Área central:**
  - **Vistas Día y Semana:** cabecera sticky con nombre de día + número (círculo `--accent-blue` para hoy), bandeja superior colapsable para eventos *Todo el día* y tareas solo-fecha (`VALUE=DATE`), y grilla horaria `00:00–24:00` (auto-scroll inicial a `07:00`, líneas hairline cada hora y punteadas cada 30 min, línea roja indicadora de hora actual). Layout automático en columnas para eventos solapados. Interacciones: clic en slot para crear rápido, arrastrar en espacio vacío para seleccionar rango horario, arrastrar evento/tarea para mover (snap 15 min) y arrastrar borde inferior para redimensionar duración.
  - **Vista Mes:** cuadrícula de 5–6 semanas × 7 días, barras continuas para eventos multi-día, chips con hora + color para eventos y checkbox interactivo para tareas, enlace `+N más` con popover del día completo, drag-and-drop entre días y doble clic para crear.
  - **Vista Lista:** agrupación cronológica (`Atrasadas` solo `VTODO` no completadas; luego encabezados por día en ventana de 30 días con botón *"Cargar 30 días más"*).
- **Panel derecho colapsable (`260px` — Tareas / Time-blocking):** secciones colapsables `Atrasadas`, `Próximas`, `Sin fecha` y `Completadas`; input rápido `+ Nueva tarea`; drag-and-drop directo hacia cualquier día o franja horaria de la grilla para programar o reprogramar.

### 8.3 Diferenciación Visual de los 3 Tipos
- **Evento (`VEVENT`):** bloque tintado con el fondo pastel del calendario y franja lateral izquierda de `3px`; icono `🔁` discreto si tiene `RRULE`.
- **Tarea aislada (`VTODO`):** tarjeta en superficie elevada/sutil con **checkbox interactivo** al frente (tachado + menor opacidad al completarse) y badge discreto si está vinculada a un evento padre (`RELATED-TO`).
- **Tarea recurrente (`VTODO` + `RRULE`):** igual que tarea aislada + icono `🔁` discreto; al marcar el checkbox solo completa la ocurrencia actual.

### 8.4 Popover de Creación Rápida, Side Peek y Modal de Alcance
- **Popover rápido (`QuickCreatePopover`):** anclado al slot clicado o al botón `+ Nuevo`: toggle `Evento | Tarea`, título con autofoco, fecha/hora + `Todo el día`, selector de recurrencia (presets: *No repetir*, *Diario*, *Cada semana*, *Cada mes*, *Cada año*, *Días hábiles* + constructor visual `RRULE`: intervalo, días `L M X J V S D`, fin *Nunca / Fecha / N veces*), selector de calendario, recordatorio rápido (`VALARM`), campo opcional **"Relacionar con evento"** (en modo Tarea), y botones *Más opciones (Side Peek)* / *Guardar*.
- **Side Peek de Calendario ([SidePeekDrawer.tsx](../../../src/components/shell/SidePeekDrawer.tsx)):** edición completa de propiedades RFC 5545 (título, tipo, calendario, `DUE` y `DTSTART`+duración opcional, zona horaria, recurrencia, ubicación, URL, prioridad, estado, tags/`CATEGORIES`, alarmas `VALARM`, color override), selector de evento padre (`RELATED-TO`), sección **"Tareas de este evento"** (con `+ Añadir tarea` directo cuando es `VEVENT`), sección **"Páginas vinculadas"** (destacando la nota origen si nació de un checklist), acciones *Exportar `.ics`* y *Eliminar*, y editor **TipTap** persistido en `X-FLOWNOTES-BODY-MD` (permite formato rico estándar — encabezados, listas, checklists locales, callouts, toggles, código, imágenes — y **`[[WikiLinks]]`** indexados en `calendar_note_links(role='linked')` para Backlinks; **deshabilita** `/tarea` y `/evento` dentro del cuerpo para evitar ciclos anidados).
- **Modal de alcance (`RecurrenceScopeModal`):** siempre que se edite, mueva, redimensione o elimine una ocurrencia de una serie con `RRULE`, solicita elegir entre:
  - *"Solo esta ocurrencia"* (`this`)
  - *"Esta y las siguientes"* (`following`)
  - *"Toda la serie"* (`all`)

### 8.5 Atajos de Teclado y Conexión con `Inicio` / `Cmd+K`
- **Atajos (cuando el foco no está en un input/editor):** `D` Día, `W` Semana, `M` Mes, `A` Lista, `T` Hoy, `←`/`→` periodo anterior/siguiente, `C` crear nuevo, `Esc` cerrar popover/Side Peek.
- **`Inicio` ([HomeBaseView.tsx](../../../src/components/home/HomeBaseView.tsx)):** añade tarjeta **"Agenda de hoy y próximos 7 días"** + **"Tareas pendientes"** + botón rápido `+ Evento / Tarea`, abriendo Side Peek en clic y enlace `Ver calendario →`.
- **`Cmd+K` ([CommandPalette.tsx](../../../src/components/shell/CommandPalette.tsx)):** muestra resultados de Calendario (con icono de evento/tarea, fecha y calendario) junto con las Páginas `.md`.

---

## 9. Recordatorios Locales (`VALARM`)

- Módulo Rust `src-tauri/src/calendar_alarms.rs`: tarea Tokio en segundo plano que se despierta cada **30 segundos** (y se recalcula al abrir/cambiar de Vault o guardar/borrar un ítem).
- Evalúa alarmas `VALARM` con `ACTION:DISPLAY` de ocurrencias no completadas/no canceladas dentro de la ventana `[now - 60s, now + 5s]`:
  - **Ítems con hora:** cálculo RFC 5545 estricto respecto a `DTSTART` (o `DUE` si `DTSTART` es nulo, respetando `TRIGGER;RELATED=END` → `DTEND`/`DUE` cuando esté presente).
  - **Ítems *Todo el día* (`VALUE=DATE`):** se evalúan estrictamente respecto a **`00:00` hora local** (RFC 5545). Los presets de la UI para *Todo el día* generan triggers RFC válidos que disparan a las **09:00**: *"El mismo día a las 09:00"* (`TRIGGER;RELATED=START:PT9H`), *"1 día antes a las 09:00"* (`TRIGGER;RELATED=START:-PT15H`) y *"2 días antes a las 09:00"* (`TRIGGER;RELATED=START:-PT39H`).
- Deduplica contra la tabla SQLite `fired_alarms` (`alarm_key = "<uid>|<occurrence_start>|<trigger>"`) para no repetir alertas tras reiniciar la app o en ciclos consecutivos.
- Envía notificación nativa de macOS mediante `tauri-plugin-notification` (solicitando permiso al usuario la primera vez que configura una alarma o desde Ajustes) y emite `calendar://alarm-fired` para mostrar un toast interactivo in-app con acción **`Ver`** (que abre el Side Peek del ítem).

---

## 10. Contratos IPC (Rust ↔ TypeScript)

Todos los DTOs usan `#[serde(rename_all = "camelCase")]` de forma consistente con Fase 1.

### Comandos Tauri (`invoke`)
- `list_calendars() -> CalendarConfigState`
- `update_calendar_preferences(input: UpdateCalendarPreferencesInput) -> CalendarConfigState` *(`defaultTimezone?`, `displayTimezone?`, `weekStartsOn?`)*
- `create_calendar(input: CreateCalendarInput) -> CalendarDef`
- `update_calendar(input: UpdateCalendarInput) -> CalendarDef`
- `delete_calendar(calendarId: String, target: DeleteCalendarTarget) -> ()` *(mover ítems a otro calendario o a Papelera)*
- `list_calendar_occurrences(rangeStart: String, rangeEnd: String, calendarIds?: Vec<String>) -> Vec<CalendarOccurrence>` *(expande `VEVENT` y `VTODO` con fecha en la ventana)*
- `list_unscheduled_tasks(calendarIds?: Vec<String>) -> Vec<CalendarItemSummary>`
- `list_overdue_tasks(nowIso: String, calendarIds?: Vec<String>, lookbackDays?: u32) -> Vec<CalendarItemSummary>` *(default `lookbackDays = 90`, colapsando cada serie recurrente a su ocurrencia vencida más antigua con `missedCount`)*
- `get_calendar_item(uid: String) -> CalendarItemDetail` *(maestro + overrides + tareas hijas `RELATED-TO` + notas vinculadas)*
- `create_calendar_item(input: CreateCalendarItemInput) -> CalendarItemDetail`
- `update_calendar_item(input: UpdateCalendarItemInput) -> CalendarItemDetail` *(incluye `scope?: "this" | "following" | "all"` y `occurrenceStart?: String`)*
- `toggle_task_completion(uid: String, occurrenceStart?: String, completed: bool) -> TaskCompletionResult` *(incluye posible parche a nota origen y fecha de próxima ocurrencia)*
- `delete_calendar_item(uid: String, scope?: "this" | "following" | "all", occurrenceStart?: String) -> ()`
- `import_ics(calendarId: String, icsContent: String) -> ImportIcsResult`
- `export_ics(calendarId?: String, uid?: String) -> String`
- `search_calendar_items(query: String, limit: usize) -> Vec<CalendarSearchHit>`
- `get_note_calendar_items(noteId: String) -> NoteCalendarLinks` *(chips inline en vivo + subsección en Backlinks)*
- Extensión de `save_note`: además de guardar la nota `.md`, devuelve `calendarSyncPatches` si alguna tarea recurrente marcada `[x]` debe desmarcarse para su siguiente ocurrencia.

### Eventos Tauri (`listen`)
- `calendar://changed` — `{ kind: "created" | "modified" | "removed" | "calendarsUpdated", calendarId: string, uid?: string, relPath: string }`
- `calendar://note-task-synced` — `{ noteId: string, uid: string, newUid?: string, summary: string, checked: boolean }`
- `calendar://alarm-fired` — `{ uid: string, occurrenceStart: string, summary: string, calendarId: string }`

---

## 11. Qué Queda a Criterio del Constructor (Builder Discretion)

- Algoritmo exacto de reparto en columnas para eventos solapados en Día/Semana (ej. sweep-line / interval graph estándar).
- Desglose interno de subcomponentes React bajo `src/components/calendar/` y `src/stores/calendarStore.ts`.
- Detalles de debounce y guardado del editor TipTap incrustado en el Side Peek de calendario (recomendado `400ms` consistente con [NotionEditor.tsx](../../../src/components/editor/NotionEditor.tsx)).
- Estructura exacta de pruebas unitarias e integración (cubriendo round-trip RFC 5545 lossless, DST/zonas horarias, `this`/`following`/`all`, import/export `.ics`, `SCHEMA_VERSION` 2, sincronización bidireccional `.md`↔`.ics`, drag-and-drop y UI en español).
