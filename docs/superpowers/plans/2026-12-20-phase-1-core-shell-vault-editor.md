# FlowNotes — Fase 1 (Fundación, Shell Notion, Vault `.md` y Editor Core) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Construir la aplicación de escritorio Tauri v2 + React + Tailwind de FlowNotes con el calco visual fiel de Notion (Light/Dark, pestañas múltiples, sidebar árbol, breadcrumbs, `Cmd+K`), almacenamiento local-first en carpeta Vault `.md` con SQLite WAL/FTS5 derivado y file watcher, editor TipTap core con `[[WikiLinks]]`/backlinks y Protección Triple (Papelera, Historial de versiones y Auto-backups `.zip`).

**Architecture:** Backend nativo en Rust (Tauri v2) encargado de escrituras atómicas (`temp + sync_all + rename`) sobre el Vault `.md`/JSON, índice SQLite WAL/FTS5 estrictamente derivado fuera del Vault (`app_data_dir`), watcher `notify` con supresión de auto-ecos, papelera, historial y backups rotativos. Frontend en React 19 + TypeScript estricto + Tailwind CSS v4 + TipTap headless + Zustand comunicándose mediante comandos IPC tipados (`#[serde(rename_all = "camelCase")]`).

**Tech Stack:** Tauri v2 (`rustc >= 1.96`, `cargo >= 1.96`), Rust (`rusqlite` bundled, `serde`, `serde_json`, `serde_yaml`, `ulid`, `sha2`, `chrono`, `notify`, `notify-debouncer-mini`, `zip`, `walkdir`, `thiserror`, `regex`), React 19, TypeScript (`strict: true`), Vite, Tailwind CSS v4, `@fontsource/inter`, TipTap (`@tiptap/react`, `@tiptap/starter-kit`, `@tiptap/extension-task-list`, `@tiptap/extension-task-item`, `@tiptap/extension-code-block-lowlight`, `@tiptap/extension-image`, `@tiptap/extension-link`, `@tiptap/extension-underline`, `@tiptap/extension-text-style`, `@tiptap/extension-color`, `@tiptap/extension-highlight`, `@tiptap/extension-placeholder`, `@tiptap/suggestion`), `lowlight`, `lucide-react`, `zustand`, `vitest`, `@testing-library/react`, `jsdom`.

**Spec:** [docs/superpowers/specs/2026-12-20-flownotes-design.md](../specs/2026-12-20-flownotes-design.md)

---

## Global Constraints

- Stack: Tauri v2 (`rustc >= 1.96`, `cargo >= 1.96`), React 19, TypeScript (`strict: true`), Vite, Tailwind CSS v4, gestor de paquetes `npm >= 11`.
- 100% offline en tiempo de ejecución: fuentes UI `Inter` vía `@fontsource/inter` local, cero CDNs externos en CSS/HTML/JS.
- Toda la UI en español centralizada en `src/i18n/es.ts`.
- El Vault en disco es la única fuente de verdad; SQLite (`index.db` en modo WAL) vive fuera del Vault (`app_data_dir/indexes/<sha256-vault-path>/index.db`) y es 100% reconstruible desde el Vault.
- Toda escritura a `.md` o `.json` dentro del Vault usa patrón atómico (`temp + sync_all + rename`).
- Edición del título H1 sincronizada con el archivo `.md` en disco (Decisión 1.A): sanitizar caracteres inválidos `/ \ : * ? " < > |` → `-` conservando espacios y tildes, resolver colisiones con sufijo ` (2)` y reescribir `[[WikiLinks]]` entrantes automáticamente.
- Todos los DTOs IPC entre Rust y TypeScript usan `#[serde(rename_all = "camelCase")]`.

## Review Focus

1. **Sanitización, colisión y reescritura de `[[WikiLinks]]` al renombrar H1 o mover carpetas:** Renombrar una página a `"Clase 04: Derivadas / Parte 1"` cuando ya existe `"Clase 04 - Derivadas - Parte 1.md"` debe generar `"Clase 04 - Derivadas - Parte 1 (2).md"` y actualizar `[[...]]` entrantes sin corromper otros enlaces en el mismo párrafo (ejercitado en **Task 3**).
2. **Archivo `.md` externo sin frontmatter ni `id` (ej. creado en Finder/Obsidian):** Debe indexarse y abrirse sin fallar, derivar `title` del nombre del archivo y asignar un ULID + frontmatter YAML mínimo al guardarlo sin perder contenido del cuerpo (ejercitado en **Task 2**).
3. **Búsqueda `Cmd+K` insensible a tildes y tolerante a caracteres especiales FTS5:** Buscar `"calculo"` debe encontrar `"Cálculo I"`, y consultas con operadores/paréntesis sin cerrar como `"C++ OR (test"` no deben provocar errores SQLite (ejercitado en **Task 4**).
4. **Supresión de auto-ecos en File Watcher (`notify`):** Guardar una nota desde `save_note` no debe disparar un falso evento `vault://changed`, mientras que una edición externa real sí debe emitirse y activar el banner de conflicto sin sobrescribir trabajo sin guardar en el editor (ejercitado en **Task 5** + **Task 10**).
5. **Restauración segura desde Papelera y Backups:** Restaurar una nota desde Papelera cuya carpeta padre ya no existe debe recrear la ruta necesaria (o resolver colisión con sufijo); y `restore_backup(ReplaceCurrent)` debe crear obligatoriamente `pre-restore-*.zip` antes de sobrescribir el Vault activo (ejercitado en **Task 6**).

---

## Mapa de Estructura de Archivos (Fase 1)

### Backend Rust (`src-tauri/`)
- `src-tauri/Cargo.toml` & `src-tauri/tauri.conf.json`: configuración Tauri v2 (`titleBarStyle: "Overlay"` en macOS) y crates de Fase 1.
- `src-tauri/src/error.rs`: `AppError` serializable hacia el frontend y `Result<T, AppError>`.
- `src-tauri/src/models.rs`: DTOs IPC (`AppConfig`, `VaultSummary`, `TreeNode`, `NoteFrontmatter`, `NoteDocument`, `NoteMeta`, `SaveNoteInput`, `RenameResult`, `MoveResult`, `SearchHit`, `BacklinkHit`, `TagDef`, `TrashKind`, `TrashEntry`, `HistorySnapshotMeta`, `RestoreTarget`, `BackupMeta`, `ThemeMode`).
- `src-tauri/src/atomic_fs.rs`: escritura atómica (`write_atomic`), sanitización de nombres (`sanitize_filename`), resolución de colisiones (`resolve_unique_path`).
- `src-tauri/src/frontmatter.rs`: parseo y serialización segura de frontmatter YAML + asignación automática de ULID cuando falta.
- `src-tauri/src/vault.rs`: gestión de `config.json`, inicialización de `.flownotes/`, seed de `tags.json` + `Bienvenida.md`, selección/creación de Vault y reconstrucción completa de índice.
- `src-tauri/src/fs_ops.rs`: árbol de carpetas/páginas, lectura/escritura de notas, creación/renombrado/movimiento sincronizado con `[[WikiLinks]]` y guardado de assets en `.flownotes/assets/`.
- `src-tauri/src/sqlite_index.rs`: conexión SQLite WAL (`index.db` fuera del Vault), FTS5 `unicode61 remove_diacritics 2`, extracción e indexación de `[[WikiLinks]]`, `search_vault`, `get_backlinks`, `list_recent_notes`.
- `src-tauri/src/watcher.rs`: observador `notify-debouncer-mini` (250ms) con registro temporal de escrituras propias para suprimir ecos y emisión de `vault://changed`.
- `src-tauri/src/trash.rs`: mover notas/carpetas a `.flownotes/trash/<id>/`, listar, restaurar y purgar.
- `src-tauri/src/history.rs`: snapshots `.md` en `.flownotes/history/<note-id>/` (regla 5 min / force + retención máx. 30) y restauración.
- `src-tauri/src/backup.rs`: creación automática diaria y manual de `.zip` rotativos (retención 14 por defecto) fuera del Vault y restauración segura (`pre-restore-*.zip`).
- `src-tauri/src/lib.rs`: `AppState`, comandos `#[tauri::command]` y arranque de auto-backup/watcher en background.

### Frontend React (`src/`)
- `src/styles/tokens.css` & `src/index.css`: variables CSS exactas de Notion Light/Dark, 9 colores semánticos pastel y Tailwind v4 `@theme`.
- `src/i18n/es.ts`: diccionario completo en español.
- `src/lib/types.ts` & `src/lib/ipc.ts`: tipos TS alineados 1:1 con Rust y wrappers sobre `invoke`/`listen`.
- `src/lib/markdownCodec.ts`: conversión bidireccional TipTap JSON ↔ Markdown (GFM + `[[WikiLinks]]` + Toggle `<details>` + Callout `> [!callout|color|icon]` + Imágenes locales).
- `src/stores/`: `themeStore.ts`, `tabsStore.ts`, `workspaceStore.ts`.
- `src/components/shell/`: `TitlebarTabs.tsx`, `Sidebar.tsx`, `SidebarTree.tsx`, `Topbar.tsx`, `SidePeekDrawer.tsx`, `CommandPalette.tsx`, `ToastContainer.tsx`.
- `src/components/settings/`: `OnboardingVaultModal.tsx`, `TrashView.tsx`, `BackupsView.tsx`, `SettingsModal.tsx`.
- `src/components/editor/`: `NotionEditor.tsx`, `PageHeader.tsx`, `SlashMenu.tsx`, `EditorBubbleMenu.tsx`, `BlockHandle.tsx`, `ToggleNode.ts`, `CalloutNode.ts`, `WikiLinkNode.ts`, `WikiLinkSuggestion.tsx`, `BacklinksPanel.tsx`, `HistoryDrawer.tsx`.
- `src/App.tsx`: composición de shell, atajos globales (`Cmd+K`, `Cmd+\`, `Cmd+T`, `Cmd+W`, `Cmd+1..9`) y routing entre pestañas (`Inicio` placeholder limpio de Fase 1 con Recientes/Favoritos/Acciones rápidas, `Nota`, `Papelera`, `Respaldos`).

---

### Task 1: Scaffolding Tauri v2 + React 19 + Tailwind v4 + Tokens Notion + Setup de Tests

**Files:**
- Create: `package.json`, `tsconfig.json`, `vite.config.ts`, `vitest.config.ts`, `index.html`
- Create: `src-tauri/Cargo.toml`, `src-tauri/build.rs`, `src-tauri/tauri.conf.json`, `src-tauri/capabilities/default.json`, `src-tauri/src/main.rs`, `src-tauri/src/lib.rs`
- Create: `src/styles/tokens.css`, `src/index.css`, `src/i18n/es.ts`, `src/main.tsx`, `src/App.tsx`
- Test: `src/styles/__tests__/tokens.test.ts`, `src-tauri/src/lib.rs` (`#[cfg(test)]`)

**Interfaces:**
- Produces:
  - CSS variables en `src/styles/tokens.css`: `--bg-canvas`, `--bg-sidebar`, `--bg-elevated`, `--bg-hover`, `--bg-subtle`, `--border-hairline`, `--text-primary`, `--text-secondary`, `--text-muted`, `--accent-blue` y los 9 colores `--color-<name>-text`, `--color-<name>-tag-bg`, `--color-<name>-surface-bg` (`gray`, `brown`, `orange`, `yellow`, `green`, `blue`, `purple`, `pink`, `red`) bajo `:root` (Light) y `[data-theme="dark"]` (Dark).
  - `src/i18n/es.ts`: export `ES` con literales agrupados (`app`, `sidebar`, `tabs`, `topbar`, `editor`, `search`, `trash`, `history`, `backups`, `onboarding`, `errors`).
  - Comando inicial IPC `health_check() -> String` en `src-tauri/src/lib.rs`.

- [ ] **Step 1: Escribir tests iniciales que fallen (tokens CSS de Notion y smoke test Rust)**

Crear `src/styles/__tests__/tokens.test.ts`:
```ts
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

describe("Notion design tokens", () => {
  it("defines exact Notion Light and Dark core surface tokens and all 9 semantic pastel colors", () => {
    const css = fs.readFileSync(path.resolve(__dirname, "../tokens.css"), "utf8");
    expect(css).toContain("--bg-canvas: #FFFFFF");
    expect(css).toContain("--bg-sidebar: #F7F6F3");
    expect(css).toContain("--text-primary: #37352F");
    expect(css).toContain("--border-hairline: #E1E1DE");
    expect(css).toContain("--accent-blue: #2383E2");
    expect(css).toContain('[data-theme="dark"]');
    expect(css).toContain("--bg-canvas: #191919");
    expect(css).toContain("--bg-sidebar: #202020");
    expect(css).toContain("--text-primary: #E6E6E6");
    for (const color of ["gray", "brown", "orange", "yellow", "green", "blue", "purple", "pink", "red"]) {
      expect(css).toContain(`--color-${color}-tag-bg:`);
      expect(css).toContain(`--color-${color}-surface-bg:`);
    }
  });
});
```

- [ ] **Step 2: Crear `package.json`, configuraciones Vite/Vitest/TypeScript y esqueleto `src-tauri` y correr tests para confirmar fallo inicial**

Inicializar `package.json` con las dependencias exactas (`react@^19`, `react-dom@^19`, `@tauri-apps/api@^2`, `@tauri-apps/plugin-dialog@^2`, `zustand`, `lucide-react`, `@fontsource/inter`, `@tiptap/*`, `lowlight`, `prosemirror-state`, `prosemirror-view`; devDeps: `vite`, `@vitejs/plugin-react`, `tailwindcss@^4`, `@tailwindcss/vite`, `typescript`, `vitest`, `@testing-library/react`, `@testing-library/jest-dom`, `jsdom`, `@tauri-apps/cli@^2`) y `src-tauri/Cargo.toml` con `tauri = "2"`, `tauri-plugin-dialog = "2"`, `serde`, `serde_json`, `serde_yaml`, `rusqlite = { version = "0.32", features = ["bundled"] }`, `ulid`, `sha2`, `chrono`, `notify`, `notify-debouncer-mini`, `zip`, `walkdir`, `thiserror`, `regex`, `tempfile` (en `[dev-dependencies]`).
Configurar `src-tauri/tauri.conf.json` con `productName: "FlowNotes"`, `identifier: "com.flownotes.desktop"`, ventana principal con `titleBarStyle: "Overlay"`, `hiddenTitle: true`, `minWidth: 960`, `minHeight: 640`.
Ejecutar `npm install` y luego:
Run: `npx vitest run src/styles/__tests__/tokens.test.ts`
Expected: FAIL porque `src/styles/tokens.css` todavía no existe.

- [ ] **Step 3: Implementar `src/styles/tokens.css`, `src/index.css`, `src/i18n/es.ts`, `src/App.tsx` y `src-tauri/src/lib.rs`**

- En `src/styles/tokens.css`: definir todos los hex exactos de §5.3 del Spec para `:root` (Light) y `[data-theme="dark"]`, más variables tipográficas (`--font-sans: "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`, `--font-serif`, `--font-mono`).
- En `src/index.css`: importar `@fontsource/inter/400.css`, `500.css`, `600.css`, `700.css`, `@import "tailwindcss";` e `@import "./styles/tokens.css";`.
- En `src/i18n/es.ts`: definir `export const ES = { ... } as const` con los textos en español para shell, editor, búsqueda y protección triple.
- En `src-tauri/src/lib.rs`: registrar `health_check() -> &'static str` (`"ok"`) y un test unitario `#[test] fn health_check_returns_ok()`.

- [ ] **Step 4: Ejecutar pruebas para verificar que pasan**

Run: `npx vitest run src/styles/__tests__/tokens.test.ts && cd src-tauri && cargo test`
Expected: ambos comandos salen con código 0 y `PASS`.

- [ ] **Step 5: Commit**

```bash
git add package.json package-lock.json tsconfig.json vite.config.ts vitest.config.ts index.html src src-tauri
git commit -m "chore: scaffold Tauri v2, React 19, Tailwind v4 and Notion tokens"
```

---

### Task 2: Escritura Atómica, Frontmatter YAML y Gestión de Vault (`.flownotes/`)

**Files:**
- Create: `src-tauri/src/error.rs`, `src-tauri/src/models.rs`, `src-tauri/src/atomic_fs.rs`, `src-tauri/src/frontmatter.rs`, `src-tauri/src/vault.rs`
- Modify: `src-tauri/src/lib.rs`
- Test: inline `#[cfg(test)]` en `atomic_fs.rs`, `frontmatter.rs`, `vault.rs`

**Interfaces:**
- Produces:
  - `error.rs`: `pub enum AppError` (`Io`, `Yaml`, `Json`, `Sqlite`, `NotFound`, `InvalidInput`, `VaultNotSelected`, `Zip`) que implementa `serde::Serialize`.
  - `models.rs`: structs `#[serde(rename_all = "camelCase")]`: `ThemeMode`, `FontStyle`, `AppConfig`, `VaultSummary`, `TreeNode` (`id: Option<String>`, `name`, `relPath`, `isFolder`, `icon: Option<String>`, `favorite`, `children`), `NoteFrontmatter`, `NoteDocument`, `NoteMeta`, `SaveNoteInput`, `RenameResult`, `MoveResult`, `SearchHit`, `BacklinkHit`, `TagDef`, `TrashKind`, `TrashEntry`, `HistorySnapshotMeta`, `RestoreTarget`, `BackupMeta`.
  - `atomic_fs.rs`: `pub fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), AppError>`, `pub fn sanitize_filename(raw: &str) -> String`, `pub fn resolve_unique_path(dir: &Path, base_stem: &str, ext: &str, ignore_path: Option<&Path>) -> PathBuf`.
  - `frontmatter.rs`: `pub fn parse_markdown_note(raw: &str, fallback_title: &str) -> (NoteFrontmatter, String, bool)` (el booleano indica si faltaba `id`/frontmatter) y `pub fn serialize_markdown_note(fm: &NoteFrontmatter, body: &str) -> Result<String, AppError>`.
  - `vault.rs`: `pub fn init_or_load_vault(vault_path: &Path, app_data_dir: &Path) -> Result<VaultSummary, AppError>`, `pub fn index_db_path(app_data_dir: &Path, vault_path: &Path) -> PathBuf`, `pub fn load_app_config(app_data_dir: &Path) -> Result<AppConfig, AppError>`, `pub fn save_app_config(app_data_dir: &Path, cfg: &AppConfig) -> Result<(), AppError>`, `pub fn default_tags() -> Vec<TagDef>`, `pub fn read_tags(vault_path: &Path) -> Result<Vec<TagDef>, AppError>`, `pub fn write_tags(vault_path: &Path, tags: &[TagDef]) -> Result<(), AppError>`.

- [ ] **Step 1: Escribir tests que fallen en `atomic_fs.rs`, `frontmatter.rs` y `vault.rs` (incluyendo Review Focus #2)**

Definir tests unitarios cubriendo:
- `atomic_fs::tests::sanitize_and_resolve_unique_handles_invalid_chars_and_collisions`: `sanitize_filename("Clase 04: Derivadas / Parte 1?") == "Clase 04 - Derivadas - Parte 1-"`; al crear en temp dir donde ya existe `Clase 04.md`, `resolve_unique_path` devuelve `Clase 04 (2).md`.
- `atomic_fs::tests::write_atomic_leaves_no_temp_files_and_replaces_content`: tras `write_atomic`, solo existe el archivo destino con los nuevos bytes y cero archivos `.tmp.*`.
- `frontmatter::tests::parses_external_markdown_without_frontmatter_and_preserves_body` (**Review Focus #2**): entrada `"# Apunte externo\n\nContenido sin YAML"` con `fallback_title: "Apunte externo"` retorna `needs_id_write = true`, `fm.id` válido de 26 chars ULID, `fm.title == "Apunte externo"`, y `body == "# Apunte externo\n\nContenido sin YAML"`. Round-trip `serialize_markdown_note` → `parse_markdown_note` conserva todos los campos (`icon`, `tags`, `favorite`, `fullWidth`, `fontStyle`).
- `vault::tests::init_or_load_vault_creates_flownotes_structure_and_sqlite_path_outside_vault`: verificar que `.flownotes/vault.json`, `.flownotes/tags.json` (5 tags default: `Docencia`, `Estudio`, `Evento`, `Entrega`, `Personal`), `.flownotes/agenda`, `.flownotes/assets`, `.flownotes/history`, `.flownotes/trash` y `Bienvenida.md` existan dentro del Vault, y que `index_db_path` NO esté bajo `vault_path`.

- [ ] **Step 2: Correr tests para confirmar fallo**

Run: `cd src-tauri && cargo test vault atomic_fs frontmatter`
Expected: FAIL de compilación porque los módulos aún no existen.

- [ ] **Step 3: Implementar `error.rs`, `models.rs`, `atomic_fs.rs`, `frontmatter.rs` y `vault.rs`**

Implementar siguiendo las firmas exactas del bloque `Interfaces` y registrar los módulos en `src-tauri/src/lib.rs`. Para `write_atomic`: escribir a `<filename>.tmp.<pid>.<nanos>` en el mismo directorio, llamar `sync_all()` y `std::fs::rename()`. Para `sanitize_filename`: reemplazar `/ \ : * ? " < > |` por `-` (colapsar espacios múltiples y recortar `.` o espacios al final; si queda vacío usar `"Sin título"`).

- [ ] **Step 4: Correr tests para verificar que pasan**

Run: `cd src-tauri && cargo test atomic_fs frontmatter vault`
Expected: PASS en todos los tests.

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src
git commit -m "feat(vault): add atomic writes, frontmatter YAML and vault initialization"
```

---

### Task 3: Gestión de Carpetas/Páginas, Sincronización H1 ↔ `.md` y Reescritura de `[[WikiLinks]]`

**Files:**
- Create: `src-tauri/src/fs_ops.rs`
- Modify: `src-tauri/src/lib.rs`
- Test: inline `#[cfg(test)]` en `src-tauri/src/fs_ops.rs`

**Interfaces:**
- Consumes: `atomic_fs`, `frontmatter`, `models`, `error`
- Produces:
  - `pub fn build_vault_tree(vault_path: &Path) -> Result<Vec<TreeNode>, AppError>` (excluye `.flownotes`, ordena carpetas primero y luego alfabéticamente respetando tildes en español).
  - `pub fn create_folder(vault_path: &Path, parent_rel: &str, name: &str) -> Result<TreeNode, AppError>`
  - `pub fn create_note(vault_path: &Path, parent_rel: &str, title: &str) -> Result<NoteDocument, AppError>`
  - `pub fn read_note_by_rel_path(vault_path: &Path, rel_path: &str) -> Result<NoteDocument, AppError>`
  - `pub fn save_note_to_disk(vault_path: &Path, current_rel_path: &str, input: &SaveNoteInput) -> Result<(NoteDocument, Vec<String>), AppError>` (devuelve el documento actualizado — tras renombrar en disco si cambió el H1 sanitizado — y la lista de `rel_path` afectados por reescritura de `[[WikiLinks]]`).
  - `pub fn rename_node(vault_path: &Path, rel_path: &str, new_name: &str, update_links: bool) -> Result<RenameResult, AppError>`
  - `pub fn move_node(vault_path: &Path, rel_path: &str, new_parent_rel: &str, update_links: bool) -> Result<MoveResult, AppError>`
  - `pub fn save_asset(vault_path: &Path, filename: &str, bytes: &[u8]) -> Result<String, AppError>`
  - `pub fn extract_wikilinks(markdown: &str) -> Vec<(String, Option<String>)>` (captura `[[target]]` y `[[target|alias]]` fuera de code fences/inline code).
  - `pub fn rewrite_wikilinks_in_vault(vault_path: &Path, old_stems: &[String], new_stem: &str, new_alias: Option<&str>) -> Result<Vec<String>, AppError>`

- [ ] **Step 1: Escribir tests que fallen en `fs_ops.rs` (incluyendo Review Focus #1)**

Incluir:
- `fs_ops::tests::create_read_and_tree_sorting_folders_first`: crea carpeta `Docencia` y notas `Bienvenida`, `Apunte`; verifica orden carpetas primero y exclusión de `.flownotes`.
- `fs_ops::tests::h1_title_change_sanitizes_handles_collision_and_rewrites_wikilinks` (**Review Focus #1**):
  - Vault con `Clase 04 - Derivadas - Parte 1.md`, `Borrador.md`, e `Indice.md` con cuerpo `"Ver [[Borrador]] y [[Otra Nota|Alias]] pero no [[Borrador Extra]]."`.
  - Llamar `save_note_to_disk` sobre `Borrador.md` cambiando `title` a `"Clase 04: Derivadas / Parte 1"`.
  - Assert: archivo renombrado a `Clase 04 - Derivadas - Parte 1 (2).md`, frontmatter `title == "Clase 04: Derivadas / Parte 1"`, `Indice.md` actualizado para referenciar `[[Clase 04 - Derivadas - Parte 1 (2)|Clase 04: Derivadas / Parte 1]]` manteniendo intactos `[[Otra Nota|Alias]]` y `[[Borrador Extra]]`.
- `fs_ops::tests::move_node_updates_folder_qualified_links_when_requested`: verifica que mover una nota duplicada actualiza `[[CarpetaA/Nota]]` → `[[CarpetaB/Nota]]` cuando `update_links = true`.
- `fs_ops::tests::save_asset_stores_hashed_file_inside_flownotes_assets`: verifica ruta relativa `.flownotes/assets/...` y persistencia exacta de bytes.

- [ ] **Step 2: Correr tests para verificar fallo**

Run: `cd src-tauri && cargo test fs_ops`
Expected: FAIL de compilación porque `fs_ops.rs` no existe.

- [ ] **Step 3: Implementar `src-tauri/src/fs_ops.rs`**

Cuidar que `rewrite_wikilinks_in_vault` ignore bloques de código fenced (```` ``` ````) y código inline (`` `...` ``), haga coincidencia exacta sobre target (`[[target]]` o `[[target|alias]]` o `[[folder/target]]`) sin tocar enlaces parciales como `[[Borrador Extra]]`, y use `atomic_fs::write_atomic`. Prevenir mover una carpeta dentro de sí misma (`InvalidInput`).

- [ ] **Step 4: Correr tests para verificar que pasan**

Run: `cd src-tauri && cargo test fs_ops`
Expected: PASS en todos los tests de `fs_ops`.

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/fs_ops.rs src-tauri/src/lib.rs
git commit -m "feat(fs): add tree operations, H1 filename sync and WikiLink rewriting"
```

---

### Task 4: Índice SQLite Derivado (WAL + FTS5 + Links/Backlinks + Recientes)

**Files:**
- Create: `src-tauri/src/sqlite_index.rs`
- Modify: `src-tauri/src/lib.rs`
- Test: inline `#[cfg(test)]` en `src-tauri/src/sqlite_index.rs`

**Interfaces:**
- Consumes: `models`, `error`, `frontmatter`, `fs_ops`
- Produces:
  - `pub struct SqliteIndex` (envuelve `rusqlite::Connection` en modo `PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;`).
  - `pub fn open_or_rebuild(db_path: &Path, vault_path: &Path) -> Result<Self, AppError>`
  - `pub fn reindex_all(&self, vault_path: &Path) -> Result<usize, AppError>` (escanea `.md` fuera de `.flownotes`, asignando `id` si un archivo externo no lo tenía aún en memoria para indexarlo en SQLite).
  - `pub fn upsert_note(&self, note: &NoteDocument) -> Result<(), AppError>`
  - `pub fn remove_note_by_path(&self, rel_path: &str) -> Result<(), AppError>`
  - `pub fn get_rel_path_by_id(&self, note_id: &str) -> Result<Option<String>, AppError>`
  - `pub fn search_vault(&self, query: &str, limit: usize) -> Result<Vec<SearchHit>, AppError>`
  - `pub fn get_backlinks(&self, note_id: &str) -> Result<Vec<BacklinkHit>, AppError>`
  - `pub fn list_recent_notes(&self, limit: usize) -> Result<Vec<NoteMeta>, AppError>`
  - `pub fn list_favorites(&self) -> Result<Vec<NoteMeta>, AppError>`

- [ ] **Step 1: Escribir tests que fallen en `sqlite_index.rs` (incluyendo Review Focus #3)**

Incluir:
- `sqlite_index::tests::fts5_search_is_diacritic_insensitive_and_safe_with_malformed_queries` (**Review Focus #3**):
  - Indexar nota `"Cálculo I"` con cuerpo `"Repaso de límites e integrales"`.
  - `search_vault("calculo", 10)` devuelve `"Cálculo I"`.
  - `search_vault("C++ OR (test\"", 10)` y `search_vault("", 10)` devuelven `Ok(...)` sin error SQLite (sanitización FTS5 envolviendo tokens en comillas dobles seguras o fallback `LIKE`).
- `sqlite_index::tests::backlinks_resolve_both_stem_and_folder_qualified_links`: nota A contiene `[[Clase 04]]` con snippet; `get_backlinks(clase04.id)` retorna nota A con `excerpt`.
- `sqlite_index::tests::rebuild_after_deleting_index_db_restores_all_notes_and_links`: borrar `index.db`, abrir de nuevo con `open_or_rebuild` y comprobar mismo conteo de notas, FTS5 y backlinks.

- [ ] **Step 2: Correr tests para confirmar fallo**

Run: `cd src-tauri && cargo test sqlite_index`
Expected: FAIL de compilación porque `sqlite_index.rs` no existe.

- [ ] **Step 3: Implementar `src-tauri/src/sqlite_index.rs`**

Crear tablas `notes`, `notes_fts USING fts5(id UNINDEXED, title, path, body_text, tokenize='unicode61 remove_diacritics 2')`, `links`, `note_tags` y `schema_meta`. Escapar tokens de consulta FTS5 (tokenizando palabras seguras `"tok"*` conectadas con `AND` para búsqueda instantánea tipo prefix en `Cmd+K`).

- [ ] **Step 4: Correr tests para verificar que pasan**

Run: `cd src-tauri && cargo test sqlite_index`
Expected: PASS en todos los tests.

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/sqlite_index.rs src-tauri/src/lib.rs
git commit -m "feat(sqlite): add derived WAL index, FTS5 accent-insensitive search and backlinks"
```

---

### Task 5: File Watcher (`notify`) con Supresión de Eco y Cableado IPC Base

**Files:**
- Create: `src-tauri/src/watcher.rs`
- Modify: `src-tauri/src/lib.rs`
- Test: inline `#[cfg(test)]` en `src-tauri/src/watcher.rs`

**Interfaces:**
- Consumes: `sqlite_index`, `fs_ops`, `vault`, `models`, `error`
- Produces:
  - `pub struct EchoSuppressor`: `mark_internal_write(&self, rel_path: &str)`, `is_suppressed(&self, rel_path: &str) -> bool` (ventana de supresión configurable, default 1500ms).
  - `pub fn start_vault_watcher(vault_path: PathBuf, index: Arc<Mutex<SqliteIndex>>, suppressor: Arc<EchoSuppressor>, app_handle: tauri::AppHandle) -> Result<RecommendedDebouncer, AppError>`
  - `pub fn process_fs_events(...) -> Vec<VaultChangeEvent>` (lógica pura desacoplada de Tauri para testear determinísticamente en `cargo test`, ignorando `.tmp.*` y `.flownotes/history` / `.flownotes/trash`).
  - Registrar en `lib.rs` los comandos IPC de Configuración (`get_app_config`, `update_app_config`, `select_or_create_vault`), Árbol/Notas/Carpetas, Búsqueda, Backlinks, Tags (`list_tags`, `save_tags`) y Recientes (`list_recent_notes`).

- [ ] **Step 1: Escribir tests que fallen en `watcher.rs` (incluyendo Review Focus #4)**

Incluir:
- `watcher::tests::echo_suppressor_ignores_internal_writes_and_passes_external_edits` (**Review Focus #4**):
  - `suppressor.mark_internal_write("Docencia/Clase.md")` → `process_fs_events` para ese path en los siguientes 100ms devuelve lista vacía y no emite evento externo.
  - Una modificación externa sobre `"Universidad/Tesis.md"` (no marcada como interna) reindexa SQLite y devuelve `VaultChangeEvent { kind: Modified, rel_path: "Universidad/Tesis.md", note_id: Some(...) }`.
  - Archivos `.tmp.*` y `.flownotes/history/...` son ignorados siempre.

- [ ] **Step 2: Correr tests para confirmar fallo**

Run: `cd src-tauri && cargo test watcher`
Expected: FAIL de compilación.

- [ ] **Step 3: Implementar `src-tauri/src/watcher.rs` y cablear `AppState` + comandos Vault/Notas en `src-tauri/src/lib.rs`**

`AppState` mantiene `Mutex<Option<ActiveVaultState>>` (`vault_path`, `index`, `suppressor`, `_watcher_guard`) y `app_data_dir: PathBuf`. Al llamar `select_or_create_vault`, cierra el watcher previo si existía, inicializa el nuevo Vault, abre/reconstruye `index.db`, inicia el nuevo watcher y dispara la verificación de auto-backup diario en hilo secundario (conectado en Task 6). Emitir evento Tauri `"vault://changed"` al frontend.

- [ ] **Step 4: Correr tests y compilación Rust**

Run: `cd src-tauri && cargo test`
Expected: PASS en todos los tests y `cargo check` sin errores.

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src/watcher.rs src-tauri/src/lib.rs
git commit -m "feat(watcher): add file watcher with echo suppression and core IPC commands"
```

---

### Task 6: Protección Triple — Papelera, Historial de Versiones y Auto-Backups `.zip`

**Files:**
- Create: `src-tauri/src/trash.rs`, `src-tauri/src/history.rs`, `src-tauri/src/backup.rs`
- Modify: `src-tauri/src/lib.rs`
- Test: inline `#[cfg(test)]` en `trash.rs`, `history.rs`, `backup.rs`

**Interfaces:**
- Consumes: `atomic_fs`, `sqlite_index`, `fs_ops`, `models`, `error`
- Produces:
  - `trash.rs`: `move_to_trash(vault_path, kind, target_rel_path) -> Result<TrashEntry, AppError>`, `list_trash(vault_path) -> Result<Vec<TrashEntry>, AppError>`, `restore_trash_entry(vault_path, trash_id) -> Result<String, AppError>`, `purge_trash_entry(vault_path, trash_id) -> Result<(), AppError>`.
  - `history.rs`: `maybe_record_snapshot(vault_path, note_id, raw_markdown, force: bool, now_ms: i64) -> Result<Option<HistorySnapshotMeta>, AppError>` (guarda si `force` o pasaron `>= 300_000 ms` desde último snapshot y cambió el SHA-256; conserva máx. `30` snapshots por `note_id`), `list_note_history(vault_path, note_id)`, `read_history_snapshot(vault_path, note_id, snapshot_id)`, `restore_note_history(vault_path, note_id, current_rel_path, snapshot_id)`.
  - `backup.rs`: `create_backup_zip(vault_path, backups_dir, prefix: &str, retention: usize) -> Result<BackupMeta, AppError>`, `maybe_run_daily_backup(vault_path, backups_dir, retention: usize, now_utc) -> Result<Option<BackupMeta>, AppError>`, `list_backups(backups_dir)`, `restore_backup(backups_dir, backup_filename, active_vault_path, target_mode: RestoreTarget) -> Result<PathBuf, AppError>`.
  - Registrar todos los comandos IPC de Protección Triple en `lib.rs` (y en `save_note` invocar `history::maybe_record_snapshot`).

- [ ] **Step 1: Escribir tests que fallen en `trash.rs`, `history.rs` y `backup.rs` (incluyendo Review Focus #5)**

Incluir:
- `trash::tests::restore_recreates_missing_parent_folder_and_avoids_overwrite_collision` (**Review Focus #5a**): mover `CarpetaA/Apunte.md` a Papelera, borrar `CarpetaA`, crear otro `CarpetaA/Apunte.md` en destino, llamar `restore_trash_entry` → debe recrear `CarpetaA` si falta y restaurar sin sobreescribir (`CarpetaA/Apunte (2).md`).
- `history::tests::snapshots_respect_5_min_interval_dedup_and_30_retention_cap`: 2 llamadas en t=0 y t=60s con `force=false` producen 1 snapshot; llamada con mismo hash y `force=false` en t=400s no duplica; 35 snapshots distintos dejan exactamente los 30 más recientes.
- `backup::tests::daily_backup_rotates_and_replace_restore_creates_pre_restore_zip` (**Review Focus #5b**):
  - Rotación: crear 16 backups diarios con `retention = 14` → quedan exactamente 14 archivos `.zip`.
  - `restore_backup(..., RestoreTarget::ReplaceCurrent)` sobre un Vault modificado: primero crea `pre-restore-*.zip` con el estado previo y luego restaura exactamente los archivos del `.zip` elegido.

- [ ] **Step 2: Correr tests para confirmar fallo**

Run: `cd src-tauri && cargo test trash history backup`
Expected: FAIL de compilación.

- [ ] **Step 3: Implementar `trash.rs`, `history.rs`, `backup.rs` y registrar comandos en `lib.rs`**

Usar `zip::ZipWriter` (`Deflated`) excluyendo `.tmp.*` dentro del Vault; al escribir `.zip`, usar patrón atómico (`backup.zip.tmp` → `rename`) y verificar integridad básica antes de rotar los antiguos. En `restore_backup`, proteger contra Zip Slip validando que cada entrada relativa no contenga `..` ni rutas absolutas.

- [ ] **Step 4: Correr todos los tests Rust**

Run: `cd src-tauri && cargo test`
Expected: PASS en toda la suite Rust.

- [ ] **Step 5: Commit**

```bash
git add src-tauri/src
git commit -m "feat(safety): add trash, 30-version note history and rotating zip backups"
```

---

### Task 7: Wrappers IPC Tipados, Stores Zustand y Codec Markdown Bidireccional

**Files:**
- Create: `src/lib/types.ts`, `src/lib/ipc.ts`, `src/lib/markdownCodec.ts`, `src/stores/themeStore.ts`, `src/stores/tabsStore.ts`, `src/stores/workspaceStore.ts`
- Test: `src/lib/__tests__/markdownCodec.test.ts`, `src/stores/__tests__/tabsStore.test.ts`

**Interfaces:**
- Consumes: comandos IPC definidos en Tasks 2–6.
- Produces:
  - `src/lib/types.ts`: tipos TS idénticos al JSON camelCase de Rust (`TreeNode`, `NoteDocument`, `NoteMeta`, `SaveNoteInput`, `SearchHit`, `BacklinkHit`, `TagDef`, `TrashEntry`, `HistorySnapshotMeta`, `BackupMeta`, `VaultSummary`, `AppConfig`).
  - `src/lib/ipc.ts`: objeto `api` con métodos tipados por cada comando (`getAppConfig`, `updateAppConfig`, `selectOrCreateVault`, `getVaultTree`, `searchVault`, `readNote`, `saveNote`, `createNote`, `createFolder`, `renameNode`, `moveNode`, `saveAsset`, `getBacklinks`, `listRecentNotes`, `listTags`, `saveTags`, `moveToTrash`, `listTrash`, `restoreTrashEntry`, `purgeTrashEntry`, `listNoteHistory`, `readHistorySnapshot`, `restoreNoteHistory`, `createBackupNow`, `listBackups`, `restoreBackup`, `onVaultChanged`).
  - `src/lib/markdownCodec.ts`:
    - `markdownToTipTapDoc(markdown: string): JSONContent`
    - `tipTapDocToMarkdown(doc: JSONContent): string`
    - Soporta: párrafos, `h1..h3`, listas con viñetas/numeradas, checklists (`- [ ]` / `- [x]`), bloques de código fenced (con lenguaje), citas, divisores, imágenes (`![alt](.flownotes/assets/...)`), **Toggle** (`<details><summary>...</summary>...</details>`), **Callout** (`> [!callout|color|icon]\n> contenido`), formato inline (`**bold**`, `*italic*`, `` `code` ``, `~~strike~~`, `<u>underline</u>`, links `[text](url)`), y **`[[target]]` / `[[target|alias]]`**.
  - `tabsStore.ts`: `tabs` (inicialmente `[{ id: 'tab-home', kind: 'home', title: 'Inicio', closable: false }]` o cerrable volviendo a Inicio si queda 0), `activeTabId`, `openTab`, `closeTab`, `activateTab`, `activateTabByIndex`, `updateTabForNoteRename(noteId, newTitle, newRelPath)`, `openSidePeek(noteId)` / `closeSidePeek()`.

- [ ] **Step 1: Escribir tests que fallen en `markdownCodec.test.ts` y `tabsStore.test.ts`**

En `src/lib/__tests__/markdownCodec.test.ts`:
- Verificar round-trip `markdownToTipTapDoc` → `tipTapDocToMarkdown` preservando:
  - Toggle `<details><summary>Demostración</summary>\n\nPaso 1\n\n</details>`
  - Callout `> [!callout|blue|💡]\n> Entregar guía el jueves`
  - Checklist `- [x] Revisar rúbrica\n- [ ] Subir notas`
  - WikiLinks `Ver [[Clase 04 - Derivadas|Clase 04: Derivadas]] y [[Plan Semestre]]`
  - Bloque de código fenced y ruta de imagen `.flownotes/assets/img.png`.
En `src/stores/__tests__/tabsStore.test.ts`:
- `openTab` reutiliza pestaña si ya está abierta (salvo `inNewTab: true` para `Cmd+Click`), `closeTab` en última pestaña vuelve a `Inicio`, `updateTabForNoteRename` actualiza título y `relPath` en pestaña y Side Peek.

- [ ] **Step 2: Correr Vitest para verificar fallo**

Run: `npx vitest run src/lib/__tests__/markdownCodec.test.ts src/stores/__tests__/tabsStore.test.ts`
Expected: FAIL porque los módulos aún no existen.

- [ ] **Step 3: Implementar `types.ts`, `ipc.ts`, `markdownCodec.ts` y los 3 stores Zustand**

- En `themeStore.ts`: sincronizar `document.documentElement.dataset.theme = resolvedTheme` (`"light"` o `"dark"`), soportar `"light" | "dark" | "system"` con `matchMedia('(prefers-color-scheme: dark)')`.
- En `workspaceStore.ts`: almacenar `vault`, `tree`, `recents`, `tags`, `activeNote`, `isDirty`, `externalConflict`, `toasts`, y acciones async sobre `api`.

- [ ] **Step 4: Correr Vitest para verificar que pasan**

Run: `npx vitest run src/lib/__tests__/markdownCodec.test.ts src/stores/__tests__/tabsStore.test.ts`
Expected: PASS en todos los casos.

- [ ] **Step 5: Commit**

```bash
git add src/lib src/stores
git commit -m "feat(frontend): add typed IPC wrappers, Zustand stores and Markdown codec"
```

---

### Task 8: Shell Visual de Notion Desktop (`TitlebarTabs`, `Sidebar`, `Topbar`, `Onboarding`, `Inicio` Base)

**Files:**
- Create: `src/components/shell/TitlebarTabs.tsx`, `src/components/shell/Sidebar.tsx`, `src/components/shell/SidebarTree.tsx`, `src/components/shell/Topbar.tsx`, `src/components/shell/SidePeekDrawer.tsx`, `src/components/shell/ToastContainer.tsx`, `src/components/settings/OnboardingVaultModal.tsx`, `src/components/home/HomeBaseView.tsx`
- Modify: `src/App.tsx`
- Test: `src/components/shell/__tests__/SidebarTree.test.tsx`, `src/components/shell/__tests__/TitlebarTabs.test.tsx`

**Interfaces:**
- Consumes: `tabsStore`, `workspaceStore`, `themeStore`, `ES` (`i18n/es.ts`), `api` (`ipc.ts`)
- Produces:
  - `TitlebarTabs`: barra superior `38px` con `data-tauri-drag-region`, espacio izquierdo para traffic lights macOS (`pl-[74px]`), pestañas estilo Notion, botón `+`, atajos `Cmd+T` / `Cmd+W` / `Cmd+1..9`.
  - `Sidebar`: `248px` (redimensionable `220px–340px`), colapsable con `Cmd+\`, accesos fijos (`Buscar ⌘K`, `Inicio`; ítems de Fases 3–5 `Agenda`, `Post-its`, `Grafo` visibles en estado "Próximamente" o desactivados limpiamente con badge discreto o ocultos hasta su fase — decisión de UX Fase 1: mostrar botón `Buscar ⌘K` e `Inicio` + secciones `Favoritos` y `Carpetas` + pie `Papelera`, `Respaldos`, `Ajustes` y toggle Tema Claro/Oscuro), sin botones muertos.
  - `SidebarTree`: árbol recursivo con carpetas reales (`▸/▾`), páginas `.md` con icono/emoji, botones `+` y `•••` visibles únicamente en hover, menú contextual (`Nueva subpágina`, `Nueva subcarpeta`, `Renombrar`, `Duplicar`, `Mover a papelera`) y drag-and-drop para mover nodos (`api.moveNode`).
  - `Topbar`: `44px` con `»` cuando sidebar colapsado, breadcrumbs clicables, botones `⭐ Favorito`, `🕒 Historial`, y menú `•••` (Fuente `Sans / Serif / Mono`, `Ancho completo`, `Exportar .md`, `Mover a papelera`).
  - `SidePeekDrawer`: cajón lateral derecho deslizable (`480px`, redimensionable hasta `680px`, cierre con `Esc`) preparado como contenedor reutilizable para abrir notas o vistas rápidas sin perder la pantalla actual.
  - `HomeBaseView`: vista limpia de `Inicio` para Fase 1 con saludo, botón `+ Nueva página`, tarjetas horizontales de **Páginas recientes** y **Favoritos**.
  - `OnboardingVaultModal`: se muestra automáticamente en el primer arranque si `config.activeVaultPath` es `null`; permite usar la carpeta default `~/Documents/FlowNotes` o elegir cualquier carpeta con `@tauri-apps/plugin-dialog`.

- [ ] **Step 1: Escribir tests que fallen para `SidebarTree` y `TitlebarTabs`**

En `SidebarTree.test.tsx`:
- Renderiza árbol con carpeta `Docencia` y página `Clase 04`; clic en chevron colapsa/expande hijos; clic en `+` dentro de carpeta invoca `onCreateNote("Docencia")`; `Cmd+Click` sobre página invoca `onOpenNote(node, { newTab: true })`.
En `TitlebarTabs.test.tsx`:
- Muestra pestañas activas, botón cerrar `×` cierra la pestaña correcta, botón `+` crea nueva pestaña de `Inicio`.

- [ ] **Step 2: Correr Vitest para confirmar fallo**

Run: `npx vitest run src/components/shell/__tests__/SidebarTree.test.tsx src/components/shell/__tests__/TitlebarTabs.test.tsx`
Expected: FAIL porque los componentes no existen.

- [ ] **Step 3: Implementar los componentes del shell, `OnboardingVaultModal`, `HomeBaseView` y cablear `App.tsx`**

Respetar al píxel la paleta de `tokens.css` (Sidebar `#F7F6F3`/`#202020`, Canvas `#FFFFFF`/`#191919`, bordes `1px` `var(--border-hairline)`, hover `var(--bg-hover)`). Conectar listener global `api.onVaultChanged` en `App.tsx` para recargar árbol, recientes y gestionar conflictos si la nota abierta cambió en disco.

- [ ] **Step 4: Correr tests para verificar que pasan**

Run: `npx vitest run src/components/shell/__tests__`
Expected: PASS en todos los tests.

- [ ] **Step 5: Commit**

```bash
git add src/components/shell src/components/settings/OnboardingVaultModal.tsx src/components/home src/App.tsx
git commit -m "feat(ui): implement Notion-style tabs, collapsible sidebar, topbar and onboarding"
```

---

### Task 9: Paleta `Cmd+K` (`CommandPalette`) y Vistas de Protección Triple (`Papelera`, `Historial`, `Respaldos`)

**Files:**
- Create: `src/components/shell/CommandPalette.tsx`, `src/components/settings/TrashView.tsx`, `src/components/settings/BackupsView.tsx`, `src/components/settings/SettingsModal.tsx`, `src/components/editor/HistoryDrawer.tsx`
- Modify: `src/App.tsx`
- Test: `src/components/shell/__tests__/CommandPalette.test.tsx`, `src/components/settings/__tests__/SafetyViews.test.tsx`

**Interfaces:**
- Consumes: `api` (`searchVault`, `listTrash`, `restoreTrashEntry`, `purgeTrashEntry`, `listBackups`, `createBackupNow`, `restoreBackup`, `listNoteHistory`, `readHistorySnapshot`, `restoreNoteHistory`), `tabsStore`, `workspaceStore`
- Produces:
  - `CommandPalette`: modal flotante con atajo `Cmd+K`, búsqueda debounced (`80ms`) contra `api.searchVault`, navegación con teclado `↑ / ↓ / Enter / Esc`, apertura en pestaña actual (`Enter`) o nueva (`Cmd+Enter`), y opción rápida `"Crear página '<query>'"` si no hay coincidencia exacta.
  - `TrashView`: lista elementos eliminados con ruta original, fecha y botones **Restaurar** y **Eliminar definitivamente** (con confirmación).
  - `BackupsView`: muestra ruta del Vault actual, ruta de carpeta de backups `.zip`, botón **Crear respaldo ahora**, listado de backups con tamaño/fecha y modal de **Restaurar respaldo** eligiendo entre *Carpeta nueva (recomendado)* o *Reemplazar Vault actual*.
  - `HistoryDrawer`: panel lateral derecho para la nota activa listando hasta 30 snapshots; clic en un snapshot muestra vista previa del contenido antes de confirmar **Restaurar esta versión**.
  - `SettingsModal`: modal limpio de Ajustes (Tema `Claro / Oscuro / Sistema`, cambiar o crear Vault, retención de backups `7–30` días, gestor básico de `Tags` pastel) conectado a `api.updateAppConfig` y `api.saveTags`.

- [ ] **Step 1: Escribir tests que fallen para `CommandPalette` y `SafetyViews`**

En `CommandPalette.test.tsx`:
- Al escribir `"calculo"`, invoca `api.searchVault("calculo", 20)`, muestra los `SearchHit` con su breadcrumb de ruta, y pulsar `ArrowDown` + `Enter` abre la nota seleccionada y cierra el modal.
En `SafetyViews.test.tsx`:
- `TrashView` muestra ruta original y dispara `restoreTrashEntry(id)` al pulsar **Restaurar**.
- `BackupsView` muestra lista de `.zip` y dispara `createBackupNow()` / `restoreBackup(...)`.

- [ ] **Step 2: Correr Vitest para confirmar fallo**

Run: `npx vitest run src/components/shell/__tests__/CommandPalette.test.tsx src/components/settings/__tests__/SafetyViews.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implementar `CommandPalette.tsx`, `TrashView.tsx`, `BackupsView.tsx`, `HistoryDrawer.tsx` e integrarlos en `App.tsx`**

- [ ] **Step 4: Correr tests para verificar que pasan**

Run: `npx vitest run src/components/shell/__tests__/CommandPalette.test.tsx src/components/settings/__tests__/SafetyViews.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/components/shell/CommandPalette.tsx src/components/settings src/components/editor/HistoryDrawer.tsx src/App.tsx
git commit -m "feat(safety-ui): add Cmd+K search palette, trash, note history and backup UI"
```

---

### Task 10: Editor TipTap Estilo Notion (`PageHeader`, `SlashMenu`, `BubbleMenu`, `BlockHandle`, `Toggle`, `Callout`, Imágenes)

**Files:**
- Create: `src/components/editor/ToggleNode.ts`, `src/components/editor/CalloutNode.ts`, `src/components/editor/SlashMenu.tsx`, `src/components/editor/EditorBubbleMenu.tsx`, `src/components/editor/BlockHandle.tsx`, `src/components/editor/PageHeader.tsx`, `src/components/editor/NotionEditor.tsx`
- Modify: `src/App.tsx`
- Test: `src/components/editor/__tests__/NotionEditor.test.tsx`

**Interfaces:**
- Consumes: `markdownCodec`, `api` (`saveNote`, `saveAsset`, `listTags`), `workspaceStore`, `tabsStore`, `ES`
- Produces:
  - `ToggleNode.ts`: nodo TipTap `toggle` con atributo `summary: string` y `open: boolean` (`content: 'block+'`), UI limpia con triángulo `▸/▾` estilo Notion.
  - `CalloutNode.ts`: nodo TipTap `callout` con atributos `color: SemanticColor` (9 colores Notion) e `icon: string`, UI con selector de icono y paleta de 9 colores pastel al hacer clic en el icono.
  - `SlashMenu.tsx`: menú flotante disparado al escribir `/` con filtrado bilingüe ES/EN (`Texto`, `Encabezado 1/2/3`, `Lista`, `Lista numerada`, `Checklist / To-do`, `Toggle desplegable`, `Callout`, `Código`, `Cita`, `Divisor`, `Imagen`).
  - `EditorBubbleMenu.tsx`: barra flotante al seleccionar texto (Negrita, Cursiva, Subrayado, Tachado, Código, Color de texto y Highlight en los 9 colores Notion, Enlace URL).
  - `BlockHandle.tsx`: manija izquierda `+` y `⋮⋮` en hover sobre bloques con drag-and-drop para reordenar y menú contextual (*Duplicar, Convertir en..., Eliminar*).
  - `PageHeader.tsx`: selector de icono emoji, portada opcional (gradientes suaves Notion), selector de Tags pastel, H1 editable sincronizado (al pulsar Enter pasa foco al editor; al `onBlur`, Enter o debounce `450ms` ejecuta `saveNote` sincronizando archivo `.md` y actualizando pestaña/sidebar).
  - `NotionEditor.tsx`: integra TipTap + `StarterKit` + `TaskList`/`TaskItem` + `CodeBlockLowlight` + `Image` (pegar/soltar imagen llama `api.saveAsset` y la guarda en `.flownotes/assets/`) + autosave debounced (`400ms`) + banner de conflicto externo (*"Este archivo cambió en disco: Recargar / Mantener mi versión"*).

- [ ] **Step 1: Escribir tests que fallen en `NotionEditor.test.tsx`**

Cubrir:
- Renderizar una nota con `PageHeader` + `NotionEditor`; editar H1 y disparar `onBlur` llama `saveNote` con el nuevo título.
- Escribir `/` abre `SlashMenu`, filtrar `"call"` muestra `Callout` y seleccionarlo inserta un nodo `callout` en el editor.
- Mostrar banner de conflicto externo cuando `externalConflict` es `true` para la nota abierta sin sobrescribir automáticamente el borrador actual (**Review Focus #4b**).

- [ ] **Step 2: Correr Vitest para confirmar fallo**

Run: `npx vitest run src/components/editor/__tests__/NotionEditor.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implementar nodos TipTap, `SlashMenu`, `EditorBubbleMenu`, `BlockHandle`, `PageHeader` y `NotionEditor`**

Asegurar estilo de lectura centrado `max-w-[720px]` (o `max-w-full px-12` cuando `fullWidth: true`) y soporte para `fontStyle` (`sans` / `serif` / `mono`).

- [ ] **Step 4: Correr Vitest para verificar que pasan**

Run: `npx vitest run src/components/editor/__tests__/NotionEditor.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/components/editor src/App.tsx
git commit -m "feat(editor): implement Notion-style TipTap editor with slash menu, bubble menu, toggles and callouts"
```

---

### Task 11: Autocompletado `[[WikiLinks]]`, Panel de Backlinks y Verificación Integral de Fase 1

**Files:**
- Create: `src/components/editor/WikiLinkNode.ts`, `src/components/editor/WikiLinkSuggestion.tsx`, `src/components/editor/BacklinksPanel.tsx`
- Modify: `src/components/editor/NotionEditor.tsx`, `src/lib/markdownCodec.ts`, `src/App.tsx`
- Test: `src/components/editor/__tests__/WikiLinks.test.tsx`

**Interfaces:**
- Consumes: `api` (`searchVault`, `createNote`, `getBacklinks`), `tabsStore`, `workspaceStore`
- Produces:
  - `WikiLinkNode.ts`: nodo inline `wikiLink` (`target: string`, `alias: string | null`) renderizado como chip Notion (`📄 Nombre`), clic abre la nota (creándola si aún no existe tras confirmación rápida o directa) y `Cmd+Click` abre en pestaña nueva.
  - `WikiLinkSuggestion.tsx`: disparado al escribir `[[` (vía `@tiptap/suggestion`), filtra notas existentes del Vault en vivo y ofrece `"Crear nueva página '<query>'"`.
  - `BacklinksPanel.tsx`: acordeón discreto al pie del documento que consulta `api.getBacklinks(note.id)` y muestra título, ruta y fragmento de contexto con clic para navegar.

- [ ] **Step 1: Escribir tests que fallen en `WikiLinks.test.tsx`**

Cubrir:
- Escribir `[[` muestra sugerencias filtradas y permite seleccionar una página insertando el nodo `wikiLink`.
- `BacklinksPanel` renderiza la lista de backlinks devuelta por `api.getBacklinks` y navegar en clic / `Cmd+Click` llama `openTab` con `inNewTab: true` cuando `metaKey` está activo.

- [ ] **Step 2: Correr Vitest para confirmar fallo**

Run: `npx vitest run src/components/editor/__tests__/WikiLinks.test.tsx`
Expected: FAIL.

- [ ] **Step 3: Implementar `WikiLinkNode.ts`, `WikiLinkSuggestion.tsx`, `BacklinksPanel.tsx` e integrarlos en `NotionEditor.tsx` y `markdownCodec.ts`**

- [ ] **Step 4: Verificación integral de toda la Fase 1 (Rust + Frontend + Build + Check)**

Run:
```bash
cd ~/FlowNotes/src-tauri && cargo test && cargo check && cd ~/FlowNotes && npx vitest run && npm run build
```
Expected: `cargo test` PASS (0 failed), `cargo check` exit 0, `npx vitest run` PASS (0 failed), `npm run build` exit 0 generando `dist/` sin errores de TypeScript (`tsc --noEmit` limpio).

- [ ] **Step 5: Commit final de Fase 1**

```bash
git add src/components/editor src/lib/markdownCodec.ts src/App.tsx
git commit -m "feat(links): add WikiLink suggestion, Backlinks panel and complete Phase 1 verification"
```
