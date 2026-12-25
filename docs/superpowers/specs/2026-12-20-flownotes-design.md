# FlowNotes — Documento de Diseño (Spec)

- **Fecha:** 2026-12-20
- **Estado:** Aprobado (listo para planificación por fases)
- **Idioma de la aplicación:** Español (textos centralizados en diccionarios de UI para facilitar i18n futura)
- **Plataforma objetivo v1:** Escritorio macOS (arquitectura portable a Windows y Linux mediante Tauri v2)

---

## 1. Intención y Por Qué (Intent & Why)

### El problema
Las herramientas de organización actuales obligan al usuario a elegir entre dos extremos incómodos:
1. **Parálisis por sobre-organización (Notion):** El usuario dedica más tiempo a diseñar propiedades, relaciones, rollups, filtros y vistas de bases de datos que a ejecutar sus tareas reales. Crear una simple tabla con checkboxes y etiquetas exige montar una *Database* completa (donde cada fila además se convierte en una subpágina vacía).
2. **Exceso de simplicidad sin contexto (Google Calendar / notas sueltas):** Un calendario tradicional solo guarda fecha, hora y un título plano; no permite adjuntar un checklist de actividades, apuntes técnicos, enlaces a carpetas de trabajo ni etiquetas semánticas ricas. Por otro lado, las notas rápidas carecen de estructura visual y terminan perdidas.

### Público y caso de uso inicial
Uso personal, universitario y de **docencia**:
- Llevar una agenda viva de clases que se imparten, evaluaciones, actividades de estudio y eventos personales con contexto real dentro de cada ítem.
- Organizar apuntes, rúbricas, temarios y documentos técnicos con fórmulas matemáticas y diagramación limpia (**Typst**), en carpetas reales y archivos Markdown portables (estilo **Obsidian**).
- Capturar ideas efímeras en segundos mediante **post-its visuales** en una pizarra libre, sin decidir de inmediato en qué carpeta vivirán.

### Propuesta de valor de FlowNotes
Un **Notion compacto y local-first** que calca la estética cálida, tipografía y ergonomía visual de Notion, pero reemplaza su burocracia por:
- **Tablas Inteligentes en 1 clic:** Inmediatez de tabla simple + columnas tipadas ligeras (Checkbox, Tag, Fecha, Estado, Número) sin crear bases de datos complejas.
- **Carpetas reales + Markdown `.md` estilo Obsidian:** Propiedad total de archivos, enlaces `[[Página]]`, backlinks y vista de Grafo interactivo.
- **Agenda + Tareas unificadas:** Eventos y tareas comparten tags de color, recurrencia para clases y un **Side Peek** con el editor de bloques completo adentro.
- **Pizarra espacial de Post-its:** Lienzo libre X/Y con notas pastel arrastrables, agrupables y promovibles en 1 clic a Página o Tarea.
- **Protección triple contra pérdida de datos:** Vault elegible para sincronización en carpeta cloud (iCloud/Google Drive/Dropbox), auto-backups diarios rotativos e historial local de versiones + papelera.

---

## 2. Objetivos, No-Objetivos y Anti-Objetivos

### Objetivos (Goals)
1. **Cero fricción al capturar y estructurar:** Crear un post-it (`Cmd+Shift+N`), una tabla inteligente (`/tabla`), un evento o una tarea toma segundos, sin configuraciones previas obligatorias.
2. **Calco visual fiel de Notion:** Reproducir con precisión el *warm minimalism* de Notion (paleta Light y Dark, tipografía, bordes hairline de `1px`, menú `/`, pestañas, breadcrumbs, barra flotante de selección, manija `⋮⋮` y Side Peek).
3. **100% offline y local-first:** Todas las funciones (edición, búsqueda `Cmd+K`, agenda, pizarra, grafo, renderizado Typst y respaldos) operan sin conexión a internet.
4. **Propiedad y portabilidad de datos:** Las notas viven como archivos `.md` legibles en carpetas reales elegidas por el usuario; nunca quedan atrapadas en un binario propietario.
5. **Confiabilidad extrema ante fallos o sincronización externa:** Escrituras atómicas, índice SQLite reconstruible fuera de la carpeta sincronizada, papelera, historial por página y backups automáticos `.zip`.

### No-Objetivos (Non-Goals para v1)
- Sincronización en nube propia con cuentas de usuario o backend remoto (ej. Supabase queda diferido a una fase posterior).
- Sincronización bidireccional con Google Calendar / iCal en v1.
- Aplicación móvil (iOS/Android) o versión web alojada.
- Colaboración multiusuario en tiempo real (CRDTs compartidos por red).
- Ecosistema de plugins de terceros o scripting arbitrario de usuario.
- Bases de datos relacionales completas de Notion (rollups, fórmulas entre tablas, permisos granulares).

### Anti-Objetivos (Condiciones de fallo aunque el código compile)
- Reintroducir formularios obligatorios o configuración de propiedades al insertar una tabla o tarea rápida.
- Almacenar el texto de las páginas en un formato binario opaco o dentro de una base de datos como única fuente de verdad.
- Bloquear el hilo principal de la UI esperando compilación de Typst o indexación de archivos grandes.
- Colocar la base SQLite activa dentro de la carpeta del Vault sincronizada por iCloud/Dropbox/Google Drive (provocaría archivos de conflicto y corrupción de WAL).

---

## 3. Restricciones Globales (Constraints)

- **Stack obligatorio:** Tauri v2 (Rust `rustc >= 1.96`, `cargo >= 1.96`), React 19, TypeScript estricto (`strict: true`), Vite, Tailwind CSS v4, gestor de paquetes `npm` (`>= 11`).
- **Offline completo:** Ninguna dependencia de CDN externo en tiempo de ejecución (fuentes UI `Inter` y fuentes matemáticas de Typst empaquetadas localmente).
- **Idioma:** Interfaz de usuario completamente en español en v1.
- **Separación estricta de estado:** El Vault en disco es la **única fuente de verdad**; SQLite es exclusivamente un índice/caché derivado y reconstruible.

---

## 4. Enfoques Evaluados y Decisión Arquitectónica

Se evaluaron tres enfoques técnicos para construir FlowNotes:

| Criterio | Enfoque A (Elegido): TipTap a medida + Rust Typst nativo + Canvas propio | Enfoque B (Descartado): BlockNote + `typst.ts` WASM | Enfoque C (Descartado): Plate.js + `tldraw` |
| :--- | :--- | :--- | :--- |
| **Fidelidad visual a Notion** | Control total al 100% con Tailwind CSS sobre cada bloque, menú `/`, drag handle y toolbar flotante. | Estilos predefinidos de BlockNote (Mantine/Ariakit) difíciles de adaptar al calco exacto de Notion. | Bueno con shadcn/ui, pero menos flexible en nodos híbridos. |
| **Tablas Inteligentes (`SmartTable`)** | Implementación nativa sobre nodo ProseMirror personalizado con tipos por columna y serialización híbrida `.md` / JSON limpio. | El esquema cerrado de tablas de BlockNote restringe columnas tipadas por celda. | Slate tiene selección multi-celda y conversión a Markdown más frágiles. |
| **Motor Typst** | Crates nativos en Rust (`typst` + `typst-svg` + `typst-assets`). 0 MB de WASM en frontend, fuentes embebidas y base lista para exportar PDF en el futuro. | Añade ~5–8 MB de WASM al WebView y requiere gestión manual de fuentes virtuales en JS. | Igual que A o B. |
| **Pizarra Post-its** | Canvas 2D ligero propio (CSS transform pan/zoom + estado JSON simple) con look exacto de tarjetas pastel Notion. | Canvas propio o librería externa. | `tldraw` impone estética de dibujo libre distinta a Notion y restricciones de licencia comercial sin marca de agua. |
| **Velocidad de archivos** | Operaciones paralelas y escrituras atómicas en Rust nativo + `notify` watcher. | Igual si usa Tauri, pero más pesado en frontend. | Mayor consumo de memoria en WebView. |

**Decisión:** **Enfoque A**. Maximiza la velocidad de gestión de archivos en Rust, garantiza un calco visual preciso de Notion y evita dependencias que bloqueen el diseño de las Tablas Inteligentes o la Pizarra de Post-its.

---

## 5. Sistema de Diseño Visual (Calco Fiel de Notion)

### 5.1 Principios Visuales
- **Warm Minimalism (*Paper-calm*):** Nunca usar `#000000` puro para texto en modo claro ni sombras pesadas. Separar superficies mediante cambios sutiles de tono cálido y bordes hairline de `1px`.
- **Controles bajo demanda (Zero Chrome):** Botones secundarios de filas del sidebar (`+`, `•••`), manijas de arrastre (`⋮⋮`) y botones `+ Fila` / `+ Columna` de tablas permanecen ocultos y aparecen suavemente en `:hover`.
- **Densidad cómoda:** Renglones compactos en listas y menús (`4px–8px` de padding), ancho de lectura cómodo por defecto (`720px` centrado, con opción `Ancho completo` por página).

### 5.2 Tipografía
Fuente principal empaquetada localmente: **`Inter`** (`@fontsource/inter` o assets `.woff2` locales), con fallbacks `-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`. Opcional por página (selector en `•••`): **Predeterminada (Sans)**, **Serif** (Georgia / Newsreader) y **Mono** (JetBrains Mono / ui-monospace).

| Uso | Tamaño | Peso | Line-height | Letter-spacing |
| :--- | :--- | :--- | :--- | :--- |
| Título principal de página | `36px` (H1 doc: `30px`) | `700` | `1.2` | `-0.025em` |
| H2 / H3 de documento | `24px` / `20px` | `600` | `1.3` | `-0.015em` |
| Cuerpo de texto (editor) | `15.5px` | `400` | `1.55` | `0` |
| UI / Botones / Topbar | `13.5px` | `500` | `1.4` | `0` |
| Sidebar / Secciones / Metadata | `12px–13.5px` | `500` / `600` | `1.35` | `0` (`+0.02em` en labels de sección) |

### 5.3 Paleta de Colores Exacta (Light & Dark)

#### Superficies Base e Interacción
| Token | Light Mode | Dark Mode | Uso |
| :--- | :--- | :--- | :--- |
| `--bg-canvas` | `#FFFFFF` | `#191919` | Lienzo principal del editor, Inicio, Agenda |
| `--bg-sidebar` | `#F7F6F3` | `#202020` | Panel lateral izquierdo y barra de pestañas inactivas |
| `--bg-elevated` | `#FFFFFF` | `#252525` | Menú `/`, popovers, Side Peek, modales |
| `--bg-hover` | `#EFEFEF` | `#2F2F2F` | Hover en filas del sidebar, menús, botones fantasma |
| `--bg-subtle` | `#F1F1EF` | `#2A2A2A` | Chips de atajos, cabeceras de tabla, estados suaves |
| `--border-hairline` | `#E1E1DE` | `#373737` | Divisores `1px`, bordes de tablas, tarjetas y Side Peek |
| `--text-primary` | `#37352F` | `#E6E6E6` | Texto principal |
| `--text-secondary` | `#787774` | `#9B9B9B` | Subtítulos, breadcrumbs inactivos, placeholders |
| `--text-muted` | `#9B9A97` | `#6F6F6F` | Fechas discretas, iconos en reposo |
| `--accent-blue` | `#2383E2` | `#2383E2` | Foco, checkboxes marcados, enlaces activos, botón primario |

#### Los 9 Colores Semánticos Pastel (Tags, Callouts, Highlights y Post-its)
| Color (`id`) | Light: Texto | Light: Tag / Highlight BG | Light: Callout / Post-it BG | Dark: Texto | Dark: Tag / Highlight BG | Dark: Callout / Post-it BG |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `gray` | `#787774` | `#EBECED` | `#F1F1EF` | `#9B9B9B` | `#454B4E` | `#252525` |
| `brown` | `#64473A` | `#E9E5E3` | `#F3EEEE` | `#A27763` | `#2E2724` | `#2E2724` |
| `orange` | `#D9730D` | `#FAEBDD` | `#F8ECDF` | `#CB7B37` | `#36291F` | `#36291F` |
| `yellow` | `#DFAB01` | `#FBF3DB` | `#FAF3DD` | `#C19138` | `#372E20` | `#372E20` |
| `green` | `#0F7B6C` | `#DDEDEA` | `#EEF3ED` | `#4F9768` | `#242B26` | `#242B26` |
| `blue` | `#0B6E99` | `#DDEBF1` | `#E9F3F7` | `#447ACB` | `#1F282D` | `#1F282D` |
| `purple` | `#6940A5` | `#EAE4F2` | `#F6F3F8` | `#865DBB` | `#2A2430` | `#2A2430` |
| `pink` | `#AD1A72` | `#F4DFEB` | `#F9F2F5` | `#BA4A78` | `#2E2328` | `#2E2328` |
| `red` | `#E03E3E` | `#FBE4E4` | `#FAECEC` | `#BE524B` | `#332523` | `#332523` |

### 5.4 Layout y Navegación de Ventana (Chrome)
```text
┌─────────────────────────────────────────────────────────────────────────┐
│ [● ● ●]  [🏠 Inicio] [📐 Clase 04 ×] [📅 Agenda ×] [📌 Post-its ×]  [+] │ ← Barra de Pestañas (38px)
├───────────────────┬─────────────────────────────────────────────────────┤
│ FlowNotes     [«] │  Docencia / Cálculo I / Clase 04       ⭐  🕒  ••• │ ← Topbar de Vista (44px)
│ ───────────────── ├─────────────────────────────────────────────────────┤
│ 🔍 Buscar     ⌘K  │                                                     │
│ 🏠 Inicio         │                  ÁREA DE CONTENIDO                  │
│ 📅 Agenda         │         (Dashboard / Editor / Agenda /              │
│ 📌 Post-its       │           Pizarra / Grafo)                          │
│ 🕸️ Grafo          │                                        ┌──────────┐ │
│ ───────────────── │                                        │ SIDE     │ │
│ FAVORITOS         │                                        │ PEEK     │ │
│   📄 Plan Semestre│                                        │ (480px)  │ │
│ ───────────────── │                                        │          │ │
│ CARPETAS      [+] │                                        │          │ │
│ ▾ 📁 Docencia     │                                        │          │ │
│     📄 Clase 04   │                                        │          │ │
│     📄 Rúbrica    │                                        │          │ │
│ ▸ 📁 Universidad  │                                        │          │ │
│ ▸ 📁 Personal     │                                        │          │ │
│ ───────────────── │                                        │          │ │
│ 🗑️ Papelera       │                                        │          │ │
│ 🛡️ Respaldos  ⚙️  │                                        └──────────┘ │
└───────────────────┴─────────────────────────────────────────────────────┘
```

- **Barra superior de pestañas múltiples:** Estilo Notion Desktop (`38px` de alto, integrada con los controles de ventana macOS `traffic lights` mediante `titleBarStyle: "Overlay"`). Cada pestaña guarda su ruta/vista y posición de scroll. Atajos: `Cmd+T` nueva pestaña (abre Inicio), `Cmd+W` cerrar pestaña actual (si es la última, vuelve a Inicio), `Cmd+1..9` cambiar pestaña, `Cmd+Click` abre cualquier página/nodo en pestaña nueva.
- **Sidebar colapsable (`Cmd+\`):** Ancho redimensionable (`220px–340px`, default `248px`). Se divide en:
  1. Cabecera con nombre del Vault actual y botón colapsar `«`.
  2. Navegación fija: `Buscar (⌘K)`, `Inicio`, `Agenda`, `Post-its`, `Grafo`.
  3. `FAVORITOS`: listado plano de páginas marcadas con `⭐`.
  4. `CARPETAS`: árbol jerárquico real reflejando el sistema de archivos. Distingue visualmente **Carpetas** (chevron `▸/▾` + icono carpeta/emoji) y **Páginas `.md`** (icono documento/emoji). En `:hover`, cada carpeta muestra `+` (crear subpágina o subcarpeta) y `•••` (renombrar, mover, duplicar, eliminar a papelera); soporta drag-and-drop para reorganizar carpetas y archivos.
  5. Pie fijo: `Papelera`, `Respaldos y Vault`, `Ajustes` (incluye selector rápido de Tema Claro/Oscuro y gestión de Tags).
- **Topbar (`44px`):** Izquierda: botón `»` (solo cuando el sidebar está colapsado) + breadcrumbs clicables para navegar a cualquier carpeta padre. Derecha: icono `⭐` favorito, icono `🕒` historial de versiones de la página, y menú `•••` (fuente Sans/Serif/Mono, ancho completo, portada/icono, exportar `.md` o `.html`, mover a papelera).
- **Side Peek:** Panel lateral derecho superpuesto (`480px` por defecto, redimensionable hasta `680px`) que se desliza suavemente sin desmontar la vista detrás (`Agenda`, `Inicio` o `Post-its`). Incluye botón expandir a pestaña completa y botón cerrar (`Esc`).

---

## 6. Arquitectura de Datos, Almacenamiento Local-First y Protección Triple

### 6.1 Separación Vault (Portátil / Cloud-Safe) vs. Caché SQLite (Local-Only)
Para evitar corrupción de archivos si el usuario ubica su Vault dentro de **iCloud Drive, Google Drive o Dropbox**:

1. **Carpeta del Vault (elegible por el usuario en onboarding, por defecto `~/Documents/FlowNotes`):**
   Contiene exclusivamente archivos planos legibles y estructuras atómicas amigables con la sincronización de archivos:
   ```text
   <VaultRoot>/
   ├── Docencia/
   │   ├── Calculo-I/
   │   │   ├── Clase 04 - Derivadas.md
   │   │   └── Rubrica.md
   ├── Universidad/
   │   └── Tesis.md
   ├── Bienvenida.md
   └── .flownotes/
       ├── vault.json            # Metadatos del workspace (nombre, versión de esquema, config de orden)
       ├── tags.json             # Catálogo editable de tags y colores Notion
       ├── agenda/
       │   └── <item-id>.json    # 1 archivo JSON por evento/tarea (evita conflictos de escritura en sync)
       ├── postits.json          # Tableros, grupos visuales y tarjetas post-it
       ├── assets/               # Imágenes insertadas en notas (nombre con hash/UUID corto)
       ├── history/
       │   └── <note-id>/
       │       └── <unix_ms>.md  # Snapshots de historial de versiones por página
       └── trash/
           └── <trash-id>/       # Archivo/carpeta movido + metadata.json (originalPath, deletedAt)
   ```

2. **Directorio de Datos de Aplicación (FUERA del Vault — nunca sincronizado por terceros):**
   En macOS `~/Library/Application Support/FlowNotes/` (vía `tauri::Manager::path().app_data_dir()`):
   - `config.json`: ruta del Vault activo, lista de Vaults recientes, tema (`light | dark | system`), estado de pestañas, ruta de carpeta de backups y última fecha de backup.
   - `indexes/<sha256-vault-path>/index.db`: base **SQLite en modo WAL**, **100% derivada y reconstruible**. Si se borra o daña, FlowNotes la reconstruye automáticamente escaneando el Vault al iniciar (<1s para cientos de notas).
   - `backups/<vault-slug>/flownotes-backup-YYYY-MM-DD-HHMMSS.zip`: copias automáticas comprimidas.

### 6.2 Garantías de Escritura Atómica y Watcher
- **Escritura atómica en Rust:** Toda modificación a `.md` o `.json` escribe primero en un archivo temporal en el mismo directorio (`<nombre>.tmp.<pid>`), ejecuta `file.sync_all()`, y reemplaza con `std::fs::rename()`. Así un cierre inesperado o corte de energía nunca deja un archivo a la mitad.
- **Resolución de nombres, sincronización H1 ↔ `.md` y colisiones (Decisión 1.A):** Editar el título H1 de una página en el editor actualiza automáticamente el nombre visible en el Sidebar y, al perder foco, pulsar Enter o tras el debounce de guardado, renombra el archivo `.md` en disco sanitizando únicamente caracteres inválidos de filesystem (`/ \ : * ? " < > |` → `-`, conservando espacios y tildes legibles; ej. `Clase 04: Derivadas` → `Clase 04 - Derivadas.md`). Si existe colisión al crear, renombrar o convertir, añade sufijo incremental (`Nota (2).md`). La acción `Renombrar` del Sidebar y editar el H1 ejecutan exactamente esta misma operación sincronizada (`title` en frontmatter + nombre de archivo sanitizado) y actualizan los `[[WikiLinks]]` entrantes en el Vault.
- **Watcher (`notify` crate):** Observa el Vault ignorando `.tmp` y filtrando eco de escrituras propias mediante registro temporal de hashes/rutas recientes. Al detectar cambios externos (ej. edición desde Obsidian o Finder, o descarga vía iCloud), actualiza SQLite y notifica al frontend por evento Tauri (`vault://changed`).
- **Si un archivo está abierto en el editor y cambia externamente:** Si no hay cambios locales sin guardar, recarga silenciosamente; si el usuario está editando, muestra un banner no intrusivo en la página (*"Este archivo cambió en disco: Recargar / Mantener mi versión"*).

### 6.3 Esquema de Archivos de Datos

#### Página Markdown (`*.md`) con Frontmatter YAML
```yaml
---
id: "01JFG8X9K2M..."         # ULID único estable (permite mover/renombrar sin perder historial ni links)
title: "Clase 04: Derivadas"
icon: "📐"                   # Emoji o null
cover: null                  # Color preset o ruta relativa en .flownotes/assets/
tags: ["tag_docencia"]       # IDs de tags del catálogo
favorite: true
fullWidth: false
fontStyle: "sans"            # "sans" | "serif" | "mono"
createdAt: "2026-12-20T10:00:00Z"
updatedAt: "2026-12-20T14:30:00Z"
---
```
*(Si un archivo `.md` importado o creado fuera de FlowNotes no trae frontmatter ni `id`, FlowNotes le asigna un `id` y frontmatter mínimo al indexarlo o guardarlo por primera vez).*

#### Catálogo de Tags (`.flownotes/tags.json`)
```json
{
  "version": 1,
  "tags": [
    { "id": "tag_docencia", "name": "Docencia", "color": "blue" },
    { "id": "tag_estudio",  "name": "Estudio",  "color": "purple" },
    { "id": "tag_evento",   "name": "Evento",   "color": "orange" },
    { "id": "tag_entrega",  "name": "Entrega",  "color": "red" },
    { "id": "tag_personal", "name": "Personal", "color": "green" }
  ]
}
```

#### Ítem de Agenda / Tarea (`.flownotes/agenda/<id>.json`)
```json
{
  "id": "ag_01JFG9...",
  "kind": "event",
  "title": "Clase de Cálculo I - Grupo B",
  "date": "2026-12-21",
  "startTime": "08:00",
  "endTime": "10:00",
  "allDay": false,
  "status": "todo",
  "priority": "medium",
  "tagIds": ["tag_docencia"],
  "recurrence": {
    "frequency": "weekly",
    "interval": 1,
    "daysOfWeek": [1, 3, 5],
    "until": "2027-05-30"
  },
  "excludedDates": [],
  "linkedNoteIds": ["01JFG8X9K2M..."],
  "bodyMarkdown": "- [ ] Subir guía de ejercicios\n- [ ] Revisar asistencia\n",
  "createdAt": "2026-12-20T12:00:00Z",
  "updatedAt": "2026-12-20T12:00:00Z"
}
```
*(Decisión de diseño para recurrencias: cuando el usuario marca como completada o edita una ocurrencia puntual de una clase recurrente, se materializa una excepción o instancia desacoplada agregando esa fecha a `excludedDates` en la serie padre y creando un registro hijo ligado por `seriesId` si es necesario, manteniendo simple el formato JSON).*

#### Pizarra de Post-its (`.flownotes/postits.json`)
```json
{
  "version": 1,
  "boards": [
    {
      "id": "board_default",
      "name": "Pizarra Principal",
      "viewport": { "x": 0, "y": 0, "zoom": 1 },
      "groups": [
        {
          "id": "grp_1",
          "title": "Ideas Docencia",
          "x": 80,
          "y": 60,
          "width": 520,
          "height": 340,
          "color": "blue"
        }
      ],
      "notes": [
        {
          "id": "pi_01JFG...",
          "title": "Preparar examen corto",
          "items": [
            { "id": "c1", "text": "3 ejercicios de regla de la cadena", "done": true },
            { "id": "c2", "text": "Imprimir 25 copias", "done": false }
          ],
          "body": "",
          "color": "yellow",
          "x": 110,
          "y": 120,
          "width": 240,
          "height": 190,
          "pinnedToHome": true,
          "zIndex": 3,
          "createdAt": "2026-12-20T15:00:00Z",
          "updatedAt": "2026-12-20T15:00:00Z"
        }
      ]
    }
  ]
}
```

### 6.4 Esquema SQLite Derivado (`index.db`)
Tablas clave:
- `notes (id TEXT PRIMARY KEY, path TEXT UNIQUE, title TEXT, icon TEXT, favorite INTEGER, updated_at TEXT, mtime_ns INTEGER, content_hash TEXT, body_text TEXT)`
- `notes_fts USING fts5(id UNINDEXED, title, path, body_text, tokenize='unicode61 remove_diacritics 2')` — búsqueda instantánea `Cmd+K` insensible a tildes en español.
- `links (source_note_id TEXT, target_raw TEXT, target_note_id TEXT)` — alimenta panel de Backlinks y Grafo.
- `note_tags (note_id TEXT, tag_id TEXT)`
- `agenda_index (id TEXT PRIMARY KEY, kind TEXT, title TEXT, date TEXT, start_time TEXT, status TEXT, series_id TEXT, has_recurrence INTEGER, recurrence_json TEXT, excluded_dates_json TEXT, json_path TEXT)` *(Decisión del arquitecto: almacenar `recurrence_json` y `excluded_dates_json` en el índice permite que las vistas `Lista` y `Tablero` expandan ocurrencias en memoria desde SQLite sin leer cientos de archivos JSON).*
- `typst_cache (hash TEXT PRIMARY KEY, svg TEXT, created_at INTEGER)`

### 6.5 Sistema de Protección Triple
1. **Carpeta Vault compatible con la nube:** El usuario puede crear/mover el Vault en iCloud Drive, Google Drive o Dropbox; se documenta dentro de Ajustes que el índice SQLite nunca se guarda allí para evitar conflictos.
2. **Auto-backups diarios rotativos:**
   - Al iniciar la app (en hilo background de Rust, sin bloquear UI), verifica la fecha del último backup en la carpeta de backups. Si no existe backup del día actual (o han pasado >=24h), genera `flownotes-backup-YYYY-MM-DD-HHMMSS.zip` incluyendo todo el Vault (excluyendo archivos temporales y reduciendo historial antiguo si excede umbral).
   - **Retención:** Mantiene los últimos **14 backups** diarios (configurable entre 7 y 30 en Ajustes); elimina automáticamente los más antiguos tras confirmar que el nuevo `.zip` se escribió completo.
   - **Botón "Crear respaldo ahora"** y **"Restaurar desde respaldo"** en Ajustes: permite restaurar a una nueva carpeta elegida por el usuario (opción más segura) o reemplazar el Vault actual creando antes un backup de seguridad automático `pre-restore-*.zip`.
3. **Papelera e Historial de versiones por página:**
   - **Papelera:** Borrar una carpeta, página o ítem de agenda lo mueve a `.flownotes/trash/<trash-id>/` con su `metadata.json`. Desde la vista `Papelera` se puede **Restaurar** a su ubicación original (o raíz si la carpeta padre ya no existe) o **Eliminar definitivamente**. Auto-purga opcional >30 días (desactivada o configurable, por defecto manual para máxima seguridad).
   - **Historial de versiones:** Antes de cerrar una sesión de edición o cada **5 minutos** si el contenido de una página cambió significativamente (hash distinto al último snapshot), Rust guarda un snapshot `.md` en `.flownotes/history/<note-id>/<timestamp>.md`, conservando las últimas **30 versiones** por página. Desde el icono `🕒` del Topbar se visualiza la lista de versiones con diff legible o vista previa y botón **Restaurar esta versión**.

---

## 7. Especificación Detallada de los 5 Módulos Funcionales

### Módulo 1: Dashboard de Inicio (`Inicio`)
Pensado para resolver en una sola pantalla *"¿Qué tengo hoy, qué ideas rápidas anoté y dónde estaba trabajando?"*:
1. **Cabecera + Barra de Captura Rápida:**
   - Saludo según hora del día + fecha larga en español (ej. *"Domingo, 20 de diciembre"*).
   - 3 botones rápidos estilo Notion limpio: **`+ Post-it rápido`**, **`+ Evento / Tarea`** y **`+ Nueva Página`**.
2. **Agenda de Hoy y Próximos 7 Días (2 columnas o tarjeta superior):**
   - Muestra las ocurrencias de eventos/clases y tareas para **Hoy** y **Mañana / Próximos días**, con su tag pastel, hora (si es evento) y checkbox directo (si es tarea).
   - Hacer clic en cualquier fila abre ese ítem directamente en el **Side Peek** sin cambiar de pantalla.
   - Enlace discreto `Ver agenda completa →`.
3. **Post-its Fijados:**
   - Grid compacto con las tarjetas pastel marcadas con chincheta (`pinnedToHome: true`). Permite tachar mini-checklists o editar texto inline ahí mismo, o abrir en la pizarra.
4. **Pendientes Rápidos (Tareas sin fecha):**
   - Lista breve de tareas pendientes que aún no tienen fecha asignada, con botón rápido para asignar fecha (`Hoy`, `Mañana`, `Elegir fecha`) o marcar completadas.
5. **Páginas Recientes y Favoritos:**
   - Tarjetas compactas horizontales estilo Notion *Recently Visited* con icono de página, título, carpeta contenedora y tiempo relativo (`hace 10 min`).

### Módulo 2: Editor Estilo Notion + Obsidian (`Carpetas y Páginas`)
Basado en **TipTap (ProseMirror)** con UI personalizada en Tailwind CSS calcando la ergonomía de Notion:

- **Cabecera de Página:** Icono emoji editable (selector limpio), portada opcional (gradientes/colores suaves de Notion o imagen local), selector discreto de **Tags de página** (mismo catálogo pastel) y título H1 editable sincronizado con el Sidebar y el archivo `.md` en disco (Enter pasa al primer bloque del cuerpo; renombrar actualiza `[[WikiLinks]]` entrantes).
- **Menú Slash (`/`):** Flotante con bordes hairline y sombra sutil, navegable con flechas/Enter y filtrable escribiendo en español o inglés (ej. `/tabla` o `/table`, `/tarea` o `/todo`, `/typst`, `/callout`).
  - **Bloques incluidos:**
    1. Texto (Párrafo)
    2. Encabezados (`H1`, `H2`, `H3`)
    3. Lista con viñetas (`- `)
    4. Lista numerada (`1. `)
    5. Checklist / To-do (`[] `)
    6. **Toggle desplegable** (`> `) — serializado como bloque HTML estándar `<details><summary>Título</summary>...</details>` en Markdown.
    7. **Callout de color** — serializado como `> [!callout|blue|💡] ...` en Markdown, con selector de icono y cualquiera de los 9 colores pastel.
    8. Bloque de código con resaltado de sintaxis (Shiki o Lowlight) y botón copiar.
    9. Cita (`Quote`) y Divisor (`---`).
    10. Imagen (soporte drag-and-drop / pegar desde portapapeles; copia el archivo a `.flownotes/assets/` e inserta ruta relativa segura).
    11. **Tabla Inteligente (`SmartTable`)** (`/tabla`).
    12. **Ecuación / Bloque Typst** (`/typst` o `$$ ... $$` para bloque; `$ ... $` para inline).
- **Atajos Markdown en vivo:** `# `, `## `, `### `, `- `, `1. `, `[] `, `> `, ```` ``` ````, `---`, `**negrita**`, `*cursiva*`, `` `código` ``, `~~tachado~~`, `$math$`.
- **Controles de bloque estilo Notion:**
  - Hover en margen izquierdo muestra `+` (insertar bloque / abrir menú `/`) y `⋮⋮` (arrastrar para reordenar bloque, o clic para menú contextual: *Duplicar, Convertir en..., Color de bloque, Eliminar*).
  - **Bubble Menu** al seleccionar texto: Negrita, Cursiva, Subrayado, Tachado, Código, Typst inline, Color de texto/highlight (paleta Notion de 9 colores), Enlace externo o `[[Página]]`.

#### Tablas Inteligentes (`SmartTable`)
Resuelve la brecha entre tablas simples y bases de datos pesadas:
- **Creación en 1 clic:** `/tabla` inserta de inmediato una tabla de `3 columnas × 3 filas` (con encabezados editables y celdas de texto listas para escribir). Cero asistentes ni modales.
- **Hover intuitivo:** Botón `+` en el borde derecho para añadir columna y `+` en el borde inferior para añadir fila. Redimensionamiento de ancho de columnas arrastrando el divisor.
- **Columnas tipadas en 1 clic:** Clic en cualquier cabecera de columna abre un popover minimalista estilo Notion para:
  - Renombrar columna.
  - Elegir tipo: `Texto` *(texto plano rápido en v1: NodeView atómico en React sobre JSON, ordenamiento/filtrado instantáneo y cero editores anidados; un tipo de columna `Enlace a página` podrá agregarse en el futuro — Decisión 3.A)*, `Checkbox ✓`, `Tag (Select)` (usa colores pastel Notion y crea opciones al vuelo), `Estado` (`Pendiente`, `En progreso`, `Listo`), `Fecha` (selector calendario compacto), `Número`.
  - **Ordenar** ascendente / descendente por esa columna.
  - **Filtrar** rápido por texto o por tag/estado (barra discreta opcional sobre la tabla cuando hay filtros activos).
  - Mover columna izquierda/derecha o eliminar columna.
- **Serialización en `.md`:**
  - Si todas las columnas son tipo `Texto` sin configuración extra, se serializa como **tabla Markdown GFM estándar** (`| Col 1 | Col 2 | ...`).
  - Si tiene tipos enriquecidos (`checkbox`, `tag`, `date`, `status`, `number`), se serializa como bloque fenced legible:
    ````markdown
    ```flownotes-table
    {
      "columns": [
        { "id": "c1", "name": "Actividad", "type": "text", "width": 220 },
        { "id": "c2", "name": "Hecho", "type": "checkbox", "width": 90 },
        { "id": "c3", "name": "Tag", "type": "tag", "width": 130, "options": [...] }
      ],
      "rows": [ ... ]
    }
    ```
    ````
  *(Decisión del arquitecto: esto mantiene el archivo `.md` 100% legible e invertible sin corromper sintaxis Markdown estándar).*

#### Motor Typst Nativo en Rust
- **Tipos:**
  - **Inline Typst (`$...$`):** Para fórmulas dentro de párrafos (ej. `$integral_0^infinity e^(-x^2) d x = sqrt(pi)/2$`). Clic sobre el SVG abre un popover compacto con campo de código Typst y vista previa en vivo.
  - **Bloque Typst (`/typst` o `$$`):** Para ecuaciones desplegadas, matrices, sistemas o pequeños diagramas/tablas Typst. Editor expandible al hacer clic con botón *"Listo"* o `Cmd+Enter`.
- **Implementación en Rust (`typst_engine.rs`):**
  - Crates: `typst`, `typst-svg`, `typst-assets` (fuentes embebidas en el binario, cero acceso a red).
  - Implementa un `World` mínimo en memoria (sin acceso al sistema de archivos arbitrario por seguridad; solo preámbulo seguro + texto del usuario).
  - Para **inline/bloque matemático**, envuelve automáticamente el fragmento en `#set page(width: auto, height: auto, margin: 2pt, fill: none)` y `#set text(fill: rgb(...))` acorde al tema Light (`#37352F`) o Dark (`#E6E6E6`) — y para modo matemático puro envuelve en `$ ... $` cuando corresponde (o permite código Typst completo en bloque avanzado con toggle `Modo fórmula / Modo documento Typst`).
  - Caché en memoria (`lru`) + caché en SQLite (`typst_cache`) indexada por `sha256(source + mode + theme)`.
  - Si hay error de sintaxis mientras el usuario escribe, devuelve el error legible de compilación debajo del input sin borrar el último SVG válido.

#### Enlaces `[[Página]]` y Backlinks (estilo Obsidian)
- Escribir `[[` abre un popover filtrable con todas las páginas del Vault (y permite crear una página nueva al instante si no existe).
- El enlace en el texto se renderiza como chip sutil estilo Notion (`📄 Nombre de Página`), y al hacer clic navega (o `Cmd+clic` abre en pestaña nueva).
- En `.md` se guarda usando el nombre base del archivo en disco (o `[[Subcarpeta/Nombre]]` si hay archivos homónimos en distintas carpetas) para compatibilidad directa con Obsidian. Cuando el título H1 original incluye caracteres sanitizados en el archivo (ej. `:`), se preserva visualmente mediante alias Obsidian (`[[Clase 04 - Derivadas|Clase 04: Derivadas]]`).
- Al pie de cada página, un bloque colapsable discreto **"Referencias entrantes (Backlinks)"** lista todas las páginas e ítems de agenda que enlazan a la nota actual con un fragmento de contexto.

### Módulo 3: Agenda + Tareas Unificadas (`Agenda`)
Diseñada para tener más contexto que Google Calendar sin la sobrecarga de Notion:

- **Modelo unificado (`AgendaItem`):**
  - `kind: 'event'` (Clase, reunión, evento; tiene fecha y horario opcional, no exige ser tachado) vs. `kind: 'task'` (Tarea o entrega; tiene checkbox `✓`, fecha opcional y estado `todo | doing | done`).
  - **Tags compartidos:** Colores pastel Notion (`Docencia`, `Estudio`, `Evento`, `Entrega`, `Personal` + tags personalizados).
  - **Recurrencia ligera:** Para clases y horarios semanales (diaria, semanal con selector de días `L M X J V S D`, mensual, con fecha fin opcional).
  - **Cuerpo rico dentro de cada ítem:** Al abrir cualquier evento o tarea en el **Side Peek**, se muestra su cabecera (Título, tipo Evento/Tarea, Fecha/Hora, Recurrencia, Tags, Vínculo a Página/Carpeta) y debajo el **mismo editor de bloques TipTap** (puedes agregar checklists de clase, Tablas Inteligentes o fórmulas Typst dentro del evento).
- **3 Vistas sobre los mismos datos (selector de pestañas estilo Notion arriba de la Agenda):**
  1. **Calendario (Mes / Semana):** Cuadrícula limpia con bordes hairline; las tarjetas muestran hora + título + punto/pill de color del tag + mini-checkbox si es tarea. Permite **drag-and-drop** para mover un evento o tarea a otro día, y hacer clic en un día vacío para crear al instante.
  2. **Lista:** Agrupada cronológicamente (`Atrasadas`, `Hoy`, `Mañana`, `Esta semana`, `Próximamente`, `Sin fecha`), ideal para revisar pendientes rápidamente. *(Decisión del arquitecto: `Atrasadas` incluye únicamente `kind: "task"` con `status != "done"` y `date < hoy` — los eventos pasados nunca se acumulan como atrasados — y `Próximamente` expande recurrencias en una ventana inicial de 30 días con botón "Cargar 30 días más").*
  3. **Tablero (Kanban compacto):** Columnas agrupables por **Estado** (`Por hacer`, `En progreso`, `Completado`) o por **Tag** (`Docencia`, `Estudio`, etc.), con drag-and-drop entre columnas. *(Decisión 2.A: cada serie recurrente aparece en el Tablero como **una sola tarjeta representando su próxima ocurrencia activa**, evitando saturar el tablero).*
- **Edición, movimiento o borrado de ítems recurrentes (Decisión 2.A):** Al arrastrar, editar o eliminar una ocurrencia en Calendario, Tablero o Side Peek, FlowNotes muestra un selector limpio de 2 opciones: **"Solo esta ocurrencia"** (agrega la fecha a `excludedDates` en la serie padre y materializa una instancia hija con `seriesId` si fue edición/movimiento) o **"Toda la serie"** (actualiza o mueve a Papelera el archivo padre).
- **Panel de "Tareas sin fecha":** Colapsible al costado en vista Calendario para arrastrar tareas sueltas directamente al día en que planeas hacerlas.
- **Filtros rápidos en barra superior:** Por Tag (pills), por Tipo (`Todos | Eventos | Tareas`) y búsqueda por texto.

### Módulo 4: Pizarra Espacial de Post-its (`Post-its`)
- **Lienzo 2D interactivo:**
  - Fondo sutil de puntos discretos (adaptado a Light/Dark).
  - Pan fluido (arrastrar fondo, rueda de trackpad o `Espacio + Arrastrar`) y Zoom (`50%` a `150%`) con barra flotante inferior: selector de Pizarras (permite tener varias pizarras, ej. *"General"*, *"Semestre 2027"*), zoom `-/100%/+`, botón **"Centrar contenido"** y botón **`+ Nuevo Post-it`**.
- **Tarjetas Post-it (paleta pastel Notion):**
  - Arrastrables libremente a cualquier coordenada `(x, y)` y redimensionables desde la esquina inferior derecha.
  - Soportan título breve opcional, texto libre y/o **mini-checklist interactivo** dentro del mismo post-it.
  - Barra superior discreta en hover: cambiar color (9 pasteles), **Chincheta (`📌 Fijar en Inicio`)**, menú `•••` con **Promover a Página `.md`** (crea nota en carpeta elegida con su contenido) y **Enviar a Agenda como Tarea** (crea `AgendaItem` de tipo `task` y abre su Side Peek si se desea añadir fecha).
- **Grupos Visuales (Marcos):**
  - Botón `+ Grupo` crea un marco rectangular traslúcido con título editable y color sutil (ej. *"Pendientes de Docencia"*). Mover el marco arrastra consigo los post-its contenidos dentro de sus límites.
- **Captura Ultra-Rápida (`Cmd+Shift+N` dentro de la app):**
  - Abre un modal flotante minimalista desde cualquier pantalla para escribir un post-it en 2 segundos, elegir color y marcar si se fija en Inicio; al pulsar `Cmd+Enter` se coloca automáticamente en un espacio libre de la pizarra activa sin sacarte de lo que estabas haciendo.

### Módulo 5: Vista de Grafo Interactivo (`Grafo`)
- Implementado con **`react-force-graph-2d`** sobre Canvas HTML5 para soportar cientos de notas fluidamente.
- Estética Notion: fondo `#FFFFFF` / `#191919`, nodos circulares con etiquetas limpias en `Inter`, aristas finas `#E1E1DE` / `#373737` que se iluminan en `#2383E2` al hacer hover sobre un nodo y sus vecinos directos.
- **Nodos y conexiones:**
  - Nodos principales: Páginas `.md` (tamaño proporcional a número de enlaces; color configurable por Tag principal o Carpeta raíz).
  - Toggle opcional en barra superior: **"Mostrar ítems de Agenda vinculados"** (muestra eventos/tareas que apuntan a páginas).
- **Controles flotantes limpios:** Buscador para enfocar nodo, filtro por Carpeta o Tag, toggle *"Ocultar notas sin enlaces (huérfanas)"*.
- **Interacción:** Clic en nodo abre la página en pestaña activa (`Cmd+clic` abre en pestaña nueva).

---

## 8. Arquitectura Técnica y Contratos IPC (Rust ↔ React)

### 8.1 Estructura de Módulos Backend (`src-tauri/src/`)
| Módulo | Responsabilidad |
| :--- | :--- |
| `main.rs` / `lib.rs` | Inicialización Tauri v2, registro de comandos, estado compartido (`AppState` con `Mutex`/pool SQLite y ruta del Vault). |
| `vault.rs` | Selección/apertura de Vault, lectura/creación de `.flownotes/`, reconstrucción completa de SQLite si falta o es versión vieja. |
| `fs_ops.rs` | Árbol de carpetas/páginas, lectura/escritura atómica (`temp + sync_all + rename`), mover/renombrar actualizando links `[[...]]` si el usuario lo confirma, gestión de `.flownotes/assets/`. |
| `sqlite_index.rs` | Esquema SQLite WAL, FTS5 (`Cmd+K`), extracción e indexación de links `[[...]]`, backlinks, páginas recientes y consultas rápidas de agenda. |
| `watcher.rs` | Observador `notify` con debounce (250ms) y supresión de auto-ecos para reflejar cambios externos en disco. |
| `agenda.rs` | CRUD atómico de `.flownotes/agenda/*.json`, expansión de recurrencias en rango `[startDate, endDate]`, gestión de `tags.json`. |
| `postits.rs` | Lectura/escritura atómica de `.flownotes/postits.json` (pizarras, grupos, post-its) y helpers de promoción a Página `.md` / Tarea. |
| `history.rs` | Snapshots de versiones por `note-id` (retención máx. 30) y listado/restauración. |
| `trash.rs` | Movimiento seguro a `.flownotes/trash/`, listado y restauración a ruta original. |
| `backup.rs` | Generación de archivos `.zip` diarios rotativos (retención configurable, default 14) y restauración segura. |
| `typst_engine.rs` | Compilador Typst embebido (`typst` + `typst-svg` + `typst-assets`), caché LRU + SQLite y normalización de color de tema. |

### 8.2 Comandos IPC Principales (`#[tauri::command]`)
```rust
// Vault y Búsqueda
get_app_config() -> Result<AppConfig, AppError>
select_or_create_vault(path: String) -> Result<VaultSummary, AppError>
get_vault_tree() -> Result<Vec<TreeNode>, AppError>
search_vault(query: String, limit: usize) -> Result<Vec<SearchHit>, AppError> // FTS5 <20ms

// Notas y Carpetas
read_note(note_id: String) -> Result<NoteDocument, AppError>
save_note(input: SaveNoteInput) -> Result<NoteMeta, AppError>
create_note(parent_rel_path: String, title: String) -> Result<NoteDocument, AppError>
create_folder(parent_rel_path: String, name: String) -> Result<TreeNode, AppError>
rename_node(rel_path: String, new_name: String, update_links: bool) -> Result<RenameResult, AppError>
move_node(rel_path: String, new_parent_rel_path: String, update_links: bool) -> Result<MoveResult, AppError>
save_asset(filename: String, bytes: Vec<u8>) -> Result<String, AppError> // devuelve ruta relativa .flownotes/assets/...
get_backlinks(note_id: String) -> Result<Vec<BacklinkHit>, AppError>
get_graph_data(include_agenda: bool) -> Result<GraphData, AppError>

// Agenda y Tags
list_tags() -> Result<Vec<TagDef>, AppError>
save_tags(tags: Vec<TagDef>) -> Result<(), AppError>
list_agenda_range(start_date: String, end_date: String) -> Result<Vec<AgendaOccurrence>, AppError>
list_agenda_list_view(upcoming_days: u32) -> Result<AgendaListGroups, AppError>
list_agenda_board_view(upcoming_days: u32) -> Result<Vec<AgendaBoardCard>, AppError>
list_unscheduled_tasks() -> Result<Vec<AgendaItem>, AppError>
upsert_agenda_item(item: AgendaItem) -> Result<AgendaItem, AppError>
delete_agenda_item(id: String) -> Result<(), AppError> // mueve a Papelera

// Post-its
load_postits_state() -> Result<PostitsStore, AppError>
save_postits_state(store: PostitsStore) -> Result<(), AppError>
promote_postit_to_note(board_id: String, postit_id: String, parent_rel_path: String) -> Result<NoteDocument, AppError>
promote_postit_to_task(board_id: String, postit_id: String, date: Option<String>) -> Result<AgendaItem, AppError>

// Protección Triple (Papelera, Historial, Backups)
move_to_trash(kind: TrashKind, target_id_or_path: String) -> Result<(), AppError>
list_trash() -> Result<Vec<TrashEntry>, AppError>
restore_trash_entry(trash_id: String) -> Result<(), AppError>
purge_trash_entry(trash_id: String) -> Result<(), AppError>
list_note_history(note_id: String) -> Result<Vec<HistorySnapshotMeta>, AppError>
read_history_snapshot(note_id: String, snapshot_id: String) -> Result<String, AppError>
restore_note_history(note_id: String, snapshot_id: String) -> Result<NoteDocument, AppError>
create_backup_now() -> Result<BackupMeta, AppError>
list_backups() -> Result<Vec<BackupMeta>, AppError>
restore_backup(backup_filename: String, target_mode: RestoreTarget) -> Result<VaultSummary, AppError>

// Motor Typst
render_typst(source: String, display_mode: bool, theme: ThemeMode, formula_only: bool) -> Result<TypstRenderResult, AppError>
```

### 8.3 Estructura de Módulos Frontend (`src/`)
```text
src/
├── styles/
│   └── tokens.css             # Tokens CSS exactos Notion Light/Dark + paleta 9 pasteles
├── i18n/
│   └── es.ts                  # Todos los textos de UI en español
├── lib/
│   ├── ipc.ts                 # Wrappers tipados sobre @tauri-apps/api/core invoke()
│   └── markdownCodec.ts       # Conversión bidireccional TipTap JSON <-> Markdown (GFM + Callouts + Toggles + SmartTable + Typst + [[Links]])
├── stores/                    # Estado global UI (pestañas, tema, vault, modal Cmd+K, Side Peek, Toast)
├── components/
│   ├── shell/                 # TitlebarTabs, Sidebar, SidebarTree, Topbar, SidePeekDrawer, CommandPalette (Cmd+K)
│   ├── home/                  # HomeDashboard, QuickCaptureBar, UpcomingAgendaCard, PinnedPostitsGrid
│   ├── editor/                # NotionEditor (TipTap), SlashMenu, BubbleMenu, BlockHandle, SmartTableView, TypstNodeView, WikiLinkSuggestion, BacklinksPanel, HistoryDrawer
│   ├── agenda/                # AgendaWorkspace, CalendarMonthWeek, AgendaListView, AgendaBoardView, UnscheduledDrawer, AgendaItemEditor (dentro de Side Peek)
│   ├── postits/               # PostitBoardCanvas, PostitCard, VisualGroupFrame, QuickPostitModal (Cmd+Shift+N)
│   ├── graph/                 # GraphView (react-force-graph-2d + filtros)
│   └── settings/              # OnboardingVaultModal, TrashView, BackupsView, TagManagerModal
└── App.tsx
```

---

## 9. Roadmap de Desarrollo por Fases Incrementales

Cada fase produce una versión compilable, verificable con tests automatizados y usable en macOS:

1. **Fase 1: Fundación, Shell Visual de Notion, Vault `.md` y Protección Triple**
   - Inicialización de proyecto Tauri v2 + React 19 + Tailwind CSS v4 + `Inter` local.
   - Implementación completa de tokens visuales Notion Light/Dark (`tokens.css`), Barra de Pestañas múltiples, Sidebar colapsable con árbol de Carpetas/Páginas, Topbar con breadcrumbs y `Cmd+K` instantáneo sobre SQLite FTS5.
   - Motor Vault en Rust: escritura atómica, watcher `notify`, conversión Markdown esencial, `[[links]]` + Backlinks, **Papelera**, **Historial de versiones por página** y **Auto-backups `.zip` diarios rotativos**.
   - Editor TipTap base con menú `/`, Bubble Menu, manija `⋮⋮`, Toggles, Callouts de 9 colores, Código, Checklists e Imágenes locales.

2. **Fase 2: Diferenciadores del Editor — Tablas Inteligentes y Typst Nativo**
   - Extensión TipTap `SmartTable` (creación `/tabla` en 1 clic, 6 tipos de columna, ordenar, filtrar rápido, `+` fila/columna en hover, serialización híbrida GFM / JSON fenced).
   - Crate `typst` + `typst-svg` + `typst-assets` en Rust (`typst_engine.rs`) con caché SHA-256 + nodos TipTap para Typst inline (`$...$`) y bloque (`/typst` / `$$...$$`) con edición popover y previsualización en vivo.

3. **Fase 3: Agenda Unificada + Side Peek + Dashboard de Inicio**
   - Backend `agenda.rs` (eventos + tareas + recurrencias + tags editables) e indexación SQLite.
   - Vistas de Agenda: **Calendario (Mes y Semana con drag-and-drop)**, **Lista cronológica**, **Tablero Kanban (Estado / Tag)** y **Drawer de Tareas sin fecha**.
   - **Side Peek** deslizable con el editor TipTap completo dentro de cada evento o tarea.
   - **Dashboard de Inicio** conectado en vivo a Agenda, Tareas, Páginas recientes y Favoritos.

4. **Fase 4: Pizarra Espacial de Post-its**
   - Backend `postits.rs` (`.flownotes/postits.json` con múltiples tableros, marcos de grupo y tarjetas).
   - Lienzo 2D fluido (pan/zoom, drag X/Y, redimensionado, grupos contenedores, mini-checklists editables).
   - Atajo `Cmd+Shift+N` para captura rápida desde cualquier pantalla, sección **Post-its fijados** en Inicio y promoción en 1 clic a **Página `.md`** o **Tarea de Agenda**.

5. **Fase 5: Vista de Grafo Interactivo, Pulido UX y Empaquetado macOS**
   - Integración de `react-force-graph-2d` estilizado en paleta Notion Light/Dark, filtros por carpeta/tag, ocultar huérfanas y navegación en pestañas.
   - Auditoría de accesibilidad por teclado, optimización de rendimiento en Vaults grandes (1,000+ notas), bienvenida inicial (`Bienvenida.md` con guía visual) y build de distribución macOS (`.app` / `.dmg`).

---

## 10. Decisiones Dejadas al Implementador (What's Left to the Builder)

Las siguientes decisiones técnicas menores no cambian la experiencia de usuario ni la arquitectura y quedan a criterio del implementador durante la redacción y ejecución del plan:
- Librería de estado en React (ej. `zustand` vs React Context + reducers) y manejo de suscripciones a eventos Tauri.
- Librería específica de resaltado de sintaxis en bloques de código del editor (`lowlight` integrado con `@tiptap/extension-code-block-lowlight` o `shiki`) y librería de iconos UI (`lucide-react`).
- Nombre exacto de structs internos en Rust, helper functions de CSS/Tailwind y estructura exacta de pruebas unitarias (Rust `cargo test` y frontend `vitest`).
- Algoritmo específico de colocación libre automática para nuevos post-its creados con `Cmd+Shift+N` (espiral o cuadrícula con detección de colisión).

---

## 11. Decisiones Confirmadas (Cierre del Builder Check)

Todas las preguntas abiertas detectadas durante el *Builder Check* fueron resueltas por el usuario (2026-12-20) e integradas en las secciones §6 y §7:
1. **1.A — Título H1 sincronizado con `.md`:** Editar el H1 actualiza el Sidebar, renombra el archivo `.md` sanitizado y actualiza `[[WikiLinks]]` entrantes.
2. **2.A — Recurrencias en Tablero y edición de ocurrencias:** El Tablero muestra 1 tarjeta por serie (próxima ocurrencia activa); editar, arrastrar o borrar una ocurrencia pregunta **"Solo esta ocurrencia"** vs **"Toda la serie"**.
3. **3.A — Celdas `Texto` en `SmartTable`:** Texto plano rápido en v1 (atómico sobre JSON, sin editores ricos anidados).
