# FlowNotes — Plan de implementación de Nube propia

> **Para quien implemente:** usar ejecución por tareas con pruebas (superpowers:executing-plans o superpowers:subagent-driven-development). Marcar cada paso al verificarlo.

**Objetivo:** habilitar sincronización privada y offline-first entre dos instalaciones de escritorio de FlowNotes con un servidor Docker individual por propietario.

**Arquitectura:** el Vault conserva archivos Markdown e iCalendar; un diario SQLite separado coordina los cambios y una API Rust independiente guarda una réplica cifrada con revisiones. El cliente aplica transacciones incrementales con resolución explícita de conflictos. El servidor se distribuye como imagen OCI con código fuente.

**Stack:** Rust, Tauri 2, React 19/TypeScript, Zustand, SQLite WAL/rusqlite, Axum/Tokio, reqwest/rustls, RustCrypto, Docker Compose, Caddy.

**Diseño vinculante:** [2026-12-23-flownotes-self-hosted-sync-design.md](../specs/2026-12-23-flownotes-self-hosted-sync-design.md). Contratos, límites, datos y UX están definidos allí.

## Vista ejecutiva

| Hito | Entregable usable | Criterio de salida |
|---|---|---|
| A — Fundaciones | Protocolo y servidor API Docker ejecutable | Dos clientes de prueba autentican, envían bloques cifrados y reconstruyen una réplica. |
| B — Motor local | Dos instancias reales de escritorio trabajando offline | Migración, búsqueda, calendario, tareas, adjuntos y papelera convergen tras reconectar. |
| C — Nube propia | Ajustes con conexión, cola y conflictos | El usuario configura su servidor propio desde la UI y puede volver a local. |
| D — Distribución | Docker Compose, backup/restore, licencias y release | Instalación personal reproducible y pruebas de fallos, privacidad y recursos de una e2-micro. |

Cada hito es ejecutable independientemente y mantiene operativo el modo Local. Estimación de planificación, sujeta al resultado de pruebas: 1–2 semanas para A, 2–3 para B, 1–2 para C y 1–2 para D si lo realiza un desarrollador a tiempo completo. La ruta crítica es consistencia y recuperación, con la interfaz y el servidor como dependientes. El móvil queda para una fase futura y puede reutilizar el protocolo y el motor.

## Restricciones globales

- UI 100% español, textos centralizados en `src/i18n/es.ts`; mismas superficies, tamaños, colores y componentes visuales que FlowNotes.
- Local es siempre el valor predeterminado, sin solicitudes externas, telemetría ni dependencias de red funcionales. Guardar y editar offline depende únicamente de archivos locales.
- Mantener los formatos actuales Markdown YAML e ICS RFC 5545 y las entidades de Calendario/Tareas existentes. Índice SQLite FTS fuera del Vault; `sync.db` en directorio de datos de aplicación separado del índice.
- Claves de 256 bits generadas por CSPRNG, HKDF-SHA256, XChaCha20-Poly1305, HTTPS con verificación de identidad y tokens de dispositivo. El servidor almacena los contenidos como sobres y bloques cifrados; límites y cuotas del diseño.
- IPC serde camelCase. Trabajo pesado de almacenamiento en Rust fuera del hilo UI. Escrituras atómicas y supresión previa de eco. Una aplicación de remoto no dispara una mutación local espuria.
- El servidor tiene un propietario y un Vault activo por instancia, permite dispositivos múltiples; API/versionado independiente de GUI. Usar lockfiles; mantener CSP restrictiva, peticiones a Docker desde backend Rust.
- Fixtures sintéticos y artefactos sin información privada. No se publica ni se abre facturación en esta fase de planificación.

## Estado de partida comprobado

Repositorio FlowNotes, commit inicial `939b758`. El plan previo implementó Tareas sobre VTODO; el backend contiene `list_all_tasks`, `toggle_task_completion`, `update_calendar_item`, `save_note`, y emite eventos de calendario/notas utilizados por `App.tsx`. La capa actual crea/abre Vault, construye índice y watcher en `init_vault_and_index` y `swap_active_vault` de `src-tauri/src/lib.rs`. `AppConfig` en models.rs ya usa defaults serde. `SettingsModal.tsx` contiene Tema, Vault, Respaldos, Etiquetas y Calendario. No hay servidor ni módulo de sync, ni proyecto móvil generado.

### Mapa de archivos

| Crear | Contenido |
|---|---|
| `crates/sync-protocol/{Cargo.toml,src/lib.rs,src/crypto.rs,src/wire.rs,tests/vectors.rs}` | Contratos y formato versionado compartido. |
| `server/{Cargo.toml,src/main.rs,src/lib.rs,src/config.rs,src/api.rs,src/auth.rs,src/db.rs,src/admin.rs,migrations/001_initial.sql,tests/http.rs}` | API, SQLite, administración y migraciones. |
| `src-tauri/src/sync/{mod.rs,models.rs,inventory.rs,journal.rs,secrets.rs,transport.rs,engine.rs,apply.rs,conflicts.rs,commands.rs}` | Integración local-first y estado del diario. |
| `src-tauri/tests/sync_e2e.rs` | Dos Vaults, servidor temporal y fallos inyectados. |
| `src/stores/syncStore.ts`, `src/components/settings/CloudSettings.tsx`, `src/components/settings/SyncConflictsView.tsx` y tests adyacentes | UI de ajustes y recuperación. |
| `deploy/{Dockerfile,compose.dev.yml,compose.yml,Caddyfile,.env.example,Dockerfile.dockerignore}`, `docs/self-hosted/{install.md,protocol-v1.md,recovery.md,privacy.md}` | Despliegue reproducible, contrato público y operación. |
| `THIRD_PARTY_NOTICES.md`, `SECURITY.md`, `README.md` | Avisos y publicación revisable. |

Modificar `src-tauri/Cargo.toml`, `src-tauri/src/{lib,models,vault,watcher,fs_ops,sqlite_index,calendar_store,trash,history,backup}.rs` cuando el flujo requiera guard o evento, sin reestructurar subsistemas completos; `src/{App.tsx,lib/types.ts,lib/ipc.ts,i18n/es.ts}`, `src/stores/{workspaceStore,calendarStore,tabsStore}.ts`, editor/Side Peek para precondiciones y `SettingsModal.tsx`. Mantener CSP actual, dependencias offline y configuración de tests.

## Review Focus

1. **Durabilidad:** una caída después de que el servidor confirma pero antes del ACK, o entre escrituras locales, debe recuperar el grupo exactamente una vez (tareas 2, 5, 6).
2. **Concurrencia:** un cambio remoto llega mientras TipTap tiene un borrador sin guardar, mientras se completa una VTODO recurrente o mientras otra operación cambia el nombre de archivo (tareas 4, 5, 6, 7).
3. **Identidad y seguridad:** colisión de nota con UID duplicado, unicode/casing, rutas relativas maliciosas, token revocado, servidor diferente, contenido adulterado o head regresivo (tareas 1, 2, 3, 4, 5).
4. **Estado offline:** migración interrumpida/reinicio, dos equipos con cambios separados, edición vs borrado, disco lleno y cola visible; ningún caso invalida el Vault local (tareas 4, 5, 6, 7).
5. **Datos reales y recuperación:** copia de servidor y Docker sin contenido legible, licencias y fixtures seguros, restauración a generación anterior y objetivo de consumo de e2-micro (tareas 8, 9, 10).

---

# Hito A — Protocolo y servidor

### Tarea 1 — Formato versionado y criptografía compartida

**Archivos:** `crates/sync-protocol/Cargo.toml`, `crates/sync-protocol/src/{lib,wire,crypto}.rs`, `crates/sync-protocol/tests/vectors.rs`, `docs/self-hosted/protocol-v1.md`.

**Interfaces producidas:**

- `Head`, `PutCommit`, `CommitRecord`, `CommitAck`, `Change`, `ChangeSet`, `CommitBody`, `BlobId`, `SyncErrorCode`, `PairRequest`, `PairResponse`, `Usage`, `DeviceInfo` según el diseño.
- `VaultKey::generate() -> VaultKey`, `VaultKey::from_recovery_code(&str) -> Result<VaultKey, CryptoError>`, `VaultKey::recovery_code(&self) -> SecretString`. No Debug/Serialize que exponga la clave.
- `seal_block(key: &VaultKey, context: &VaultContext, domain: BlockDomain, plaintext: &[u8]) -> Result<EncryptedBlock, CryptoError>`; `open_block(..., id: &BlobId, ciphertext: &[u8]) -> Result<Vec<u8>, CryptoError>`.
- `seal_commit(key: &VaultKey, context: &CommitContext, body: &CommitBody) -> Result<String, CryptoError>`; `open_commit(..., envelope: &str) -> Result<CommitBody, CryptoError>`; `commit_hash(context: &CommitContext, envelope: &str) -> Hash`.
- `VaultContext` = protocol=1, vaultId, generation. `CommitContext` añade deviceId, operationId, baseRevision, baseHash, blobIds ordenados, sealInitialUpload. AAD codificado binario con longitudes y endian fijo, dominio separado; las demás formas JSON tienen límites definidos en diseño.

- [ ] **RED.** Crear pruebas:
  - `block_round_trip_rejects_wrong_key_domain_and_bit_flip`: cifra fixture `# nota sintética`; abre exactamente igual; clave diferente, dominio manifiesto vs datos y mutación de un byte dan error.
  - `identical_plaintext_has_different_blob_ids`: dos cifrados de mismos bytes usan nonces distintos y hashes distintos.
  - `commit_binds_vault_generation_parent_device_references_and_seal`: modificar individualmente un campo del contexto impide descifrado.
  - `recovery_code_version_checksum_and_roundtrip`: clave exacta, error con prefijo, longitud o checksum incorrectos.
  - `wire_fixture_is_canonical`: vectores fijos de bytes AAD/hash con salida hex documentada, roundtrip camelCase de una operación put/move/delete.
- [ ] Ejecutar `cargo test --manifest-path crates/sync-protocol/Cargo.toml`. Expected: RED para APIs nuevas.
- [ ] **Implementar:** crate Rust sin Tauri. Fijar dependencias mantenidas para CSPRNG, HKDF, AEAD y zeroize/secrecy; nonce 24 bytes generado por la biblioteca. Hash SHA-256 del ciphertext. Codificar referencias de forma canónica, validar IDs/hashes/longitudes y orden. Usar JSON solo dentro del sobre y en transporte. Documentar exactamente nulabilidad, códigos, AAD y formato de recuperación.
- [ ] **GREEN:** repetir tests; `cargo clippy --manifest-path crates/sync-protocol/Cargo.toml --all-targets -- -D warnings`. Expected: todos pasan.
- [ ] Commit `feat(sync): define authenticated encrypted replication protocol`.

### Tarea 2 — Persistencia, CAS e idempotencia del servidor

**Archivos:** `server/Cargo.toml`, `server/src/{lib,db,config}.rs`, `server/migrations/001_initial.sql`, `server/tests/db.rs`.
**Consume:** tipos de Tarea 1.
**Produce:**

```rust
pub struct ServerDb { /* conexión SQLite administrada */ }
pub fn open(path: &Path) -> Result<ServerDb, ServerError>;
pub fn head(&self) -> Result<Head, ServerError>;
pub fn put_blob(&self, device: DeviceId, id: BlobId, bytes: &[u8]) -> Result<(), ServerError>;
pub fn get_blob(&self, id: BlobId) -> Result<Vec<u8>, ServerError>;
pub fn commit(&mut self, device: DeviceId, request: PutCommit) -> Result<CommitAck, ServerError>;
pub fn commits(&self, after: u64, limit: usize) -> Result<Vec<CommitRecord>, ServerError>;
```

- [ ] **RED:** `commit_cas_is_atomic_and_idempotent` carga B1, confirma rev 1 con operación O1; retry exacto devuelve ACK1 aunque head=2; O1 con bytes distintos da `operation_mismatch`; un nuevo O2 con base 0 da `stale_head`; blob ausente produce error y head sigue igual. `concurrent_writers_choose_single_head` ejecuta dos conexiones SQLite contra base 0 y solo una commit gana. `quota_full_rolls_back` con cuota de 4 KiB impide carga excesiva, sin fila parcial. `reopen_retains_sealed_commits` cierra/reabre el servidor y lee el mismo head y blobs.
- [ ] Ejecutar `cargo test --manifest-path server/Cargo.toml --test db`. Expected: RED.
- [ ] **Implementar:** migración SQLite de sección 4.1, WAL/synchronous FULL/foreign keys, busy_timeout, permisos 0700 directorio. Guardar bytes ciphertext exclusivamente. Confirmación `BEGIN IMMEDIATE`: buscar recibo por operationId y comparar digest/device, comprobar generación/head y blobs, insertar commit y relaciones, aumentar head, devolver ACK solo después de COMMIT. `commits` devuelve páginas consecutivas, con límite 100 entradas/2 MiB. Limitar cuotas de staging y commits. Eliminar únicamente blobs no referenciados y más viejos de 7 días tras comprobación transaccional.
- [ ] **GREEN:** tests anteriores, `cargo test --manifest-path server/Cargo.toml`. Expected: el head siempre es consistente y los blobs sobreviven reapertura.
- [ ] Commit `feat(server): persist encrypted commits and enforce compare-and-swap`.

### Tarea 3 — Autorización, HTTP y administración

**Archivos:** `server/src/{auth,api,admin,main}.rs`, `server/tests/http.rs`, `deploy/{Dockerfile,compose.dev.yml}`, `deploy/Dockerfile.dockerignore`, ampliar migración inicial mientras haya solo entorno de desarrollo.
**Consume:** ServerDb y protocolo.
**Produce:** binario `flownotes-sync serve --data-dir /data --listen 0.0.0.0:8080`, router Axum, CLI administrativa `admin pair [--initial]`, `admin devices`, `admin revoke <id>`, `healthcheck`.

- [ ] **RED:** `pair_code_is_single_use_and_expires` usa reloj inyectable: token generado ahora vale 15 min, segundo uso y expirado dan error (incluye dos solicitudes simultáneas). `unpaired_and_revoked_cannot_fetch_or_commit`: GET/PUT/POST privados dan 401; revocar corta el acceso. `joining_requires_sealed_initialization`: no se crea token adicional antes de sellar primera carga. `http_honors_sizes_etag_and_retry_after`: 1 MiB límite, 304 para head idéntico, 429 con Retry-After y 413 para cuerpo sobredimensionado. `synthetic_secret_absent_in_logs`: enviar fixture con marcador sensible y bearer; logs quedan redactados.
- [ ] Run: `cargo test --manifest-path server/Cargo.toml --test http`. Expected: RED.
- [ ] **Implementar:** endpoints del diseño mediante Axum. Tokens 32 bytes de RNG seguro, hashes en DB y comparación segura; pairing consume e inserta credencial en una sola transacción. Otorgar token inicial solo si instancia sin dueño; recuperar inicialización interrumpida mediante CLI autorizada en host. Incluir GET /v1/devices y /v1/usage. Rechazar tokens en query, deshabilitar registro y evitar reflexionar cuerpos. Rate limit en pairing, request size/timeouts y semáforo de concurrencia. CLI administrativa usa DB en volumen local con permisos de propietario, sin endpoints de administración abiertos. Las operaciones bloqueantes usan `spawn_blocking` y nunca esperan red con una transacción abierta.
- [ ] **Docker de desarrollo:** construir binario en una etapa Rust y copiar artefacto release a runtime mínimo con CA, usuario 10001 y volumen /data. `compose.dev.yml` expone exclusivamente `127.0.0.1:18080` (uso de fixtures y test de transporte loopback). Crear volumen temporal, probar inicialización, token inicial y head, reiniciar y comprobar persistencia. El cliente de producción requiere HTTPS; la composición de lanzamiento con TLS se completa en tarea 8.
- [ ] **GREEN:** `cargo test --manifest-path server/Cargo.toml`; `cargo build --manifest-path server/Cargo.toml --release`; `docker compose -f deploy/compose.dev.yml config -q` y smoke del contenedor en loopback.
- [ ] Commit `feat(server): expose authenticated sync API and device administration`.

**Puerta A:** iniciar binario con TempDir y test HTTP de dos clientes sintéticos. Demostrar que el servidor no conoce el texto ni las rutas y que una segunda conexión sin token está bloqueada. Docker se ejecuta con la composición de desarrollo de tarea 3; la composición HTTPS de producción se completa en tarea 8.

# Hito B — Persistencia offline y sincronización entre Vaults

### Tarea 4 — Identidades, inventario y diario durable

**Archivos:** `src-tauri/src/sync/{mod,models,inventory,journal,secrets}.rs`, `src-tauri/src/{lib,models,vault,fs_ops,frontmatter}.rs`, Cargo.
**Consume:** protocolo.
**Produce:**

- `SyncProfile { mode: Local|SelfHosted, server_url, instance_id, vault_id, generation, device_id, paused }`; configuración por Vault, defaults Local. Identificadores públicos fuera del Vault, secretos en keyring por (instanceId, vaultId, deviceId).
- `scan_vault(root: &Path, journal: &mut Journal) -> Result<Inventory, SyncError>`, `preview_migration(...) -> Result<MigrationPreview, SyncError>`, `prepare_migration(...) -> Result<Inventory, SyncError>`.
- `Journal::open(data_dir: &Path, local_vault_id: &str)`; `record_local_group(group: LocalGroup)`; `record_outbound(record: OutboundCommit)`; `record_ack(ack: CommitAck)`; `record_remote(revision: CommitRecord, state: RemoteInventory)` en transacciones; `load_pending() -> Vec<LocalGroup>`.
- Tablas locales `profile`, `local_inventory`, `base_inventory`, `remote_inventory`, `outbox`, `outbound`, `conflicts`, `apply_journal`. La base conserva bytes/refs para comparar y recuperar; staging fuera del Vault.

- [ ] **RED:** `inventory_preserves_note_and_ics_identity_after_move`, nota ULID=N y tarea UID=T pasan a nueva ruta sin cambiar objectId; carpeta vacía incluida. `inventory_rejects_symlinks_and_casefold_collisions` nunca abre destino externo. `legacy_vault_mode_is_local` abre config anterior sin solicitudes, conserva hashes de todos los archivos. `journal_survives_index_rebuild_and_restart`: dos pendientes y base confirmada sobreviven reindex y cierre/reapertura. `duplicate_logical_id_and_external_note_without_frontmatter` detecta duplicación y migra nota externa sin eliminar texto ni YAML desconocido.
- [ ] Run: `cd src-tauri && cargo test sync::inventory && cargo test sync::journal`. Expected: RED.
- [ ] **Implementar:** el inventario inspecciona únicamente allowlist; hash local de contenido SHA-256; identifica movimientos internos por ID, los externos ambiguos por conflicto. Mantener IDs aleatorios de carpeta en journal. Sincronizar metadatos de papelera como grupo. Guardar perfiles por identidad estable e impedir clonar accidentalmente el perfil al copiar un Vault; la ruta canónica y el origen remoto se verifican al abrir. No crear sync.db ni generar claves para modo Local. Migración explícita con backup previo. Guardar secretos en Keychain u otro almacén seguro, no en configuración.
- [ ] **GREEN:** tests de inventario/journal, regresiones `cargo test vault::tests`, `cargo test fs_ops::tests`. Comprobar no hay nuevos archivos .db en Vault.
- [ ] Commit `feat(sync): add durable journal and stable vault inventory`.

### Tarea 5 — Captura local consistente y aplicación remota recuperable

**Archivos:** `src-tauri/src/sync/{apply,conflicts}.rs`, ampliar journal/inventory y modificar `src-tauri/src/{lib,watcher,fs_ops,sqlite_index,calendar_store,trash,history,backup}.rs`; `src/lib/types.ts` para revisión opcional de nota/calendario.
**Consume:** Journal, Inventory, ChangeSet.
**Produce:**

- Guard por Vault `VaultMutationGuard` compartido entre comandos locales y aplicación remota; `capture_local_group(before: &Inventory, after: &Inventory) -> LocalGroup`. Marcar pendiente de rescan durable antes de mutar y capturar qué rutas se tocaron al salir, incluso en caso de error.
- `reconcile(base: &Inventory, local: &Inventory, remote: &RemoteInventory) -> ReconcilePlan` con puts/moves/deletes, grupos coherentes y conflictos.
- `apply_remote_group(ctx: &VaultContext, plan: &ApplyPlan) -> Result<ApplyOutcome, SyncError>` y `recover_apply_journal(...)`; `resolve_conflict(conflict_id, resolution, expected_remote_revision)`.
- DTO `ConflictSummary` con ID, tipo, revisión, paths seguros local/remoto y datos mínimos para UI; `ConflictDetails` carga ambas versiones localmente. Campos `expectedContentHash` opcionales en save_note y mutaciones de calendario, requeridos para el UX vinculado cuando existe una versión previa.

- [ ] **RED:** `complete_recurring_and_note_marker_are_one_group` usa funciones existentes: completar ocurrencia deja master intacto y reescribe marcador de nota como hoy. `apply_crash_mid_group_recovers_before_index_reads`: failpoint después del primer rename; abrir repite o revierte y ve grupo íntegro. `stale_editor_save_does_not_overwrite_remote`: hash inicial A, remoto B, intento guardado C con base A retorna conflicto, conserva C. `three_way_disjoint_and_delete_edit`: cambios distintos aplicados, delete vs edit preserva ambos. `restore_trash_keeps_same_ics_uid`, `move_folder_rewrites_wikilinks_as_group`, `external_path_escape_and_symlink_swap_rejected`.
- [ ] Ejecutar `cd src-tauri && cargo test sync::apply && cargo test sync::conflicts`. Expected: RED.
- [ ] **Implementar:** envolver comandos de escritura enumerados: create/save/rename/move notes, save_asset, save_tags, create_folder, move/restore/purge trash, restore_history, restore_backup, calendario create/update/delete/import, complete_task y preferencias. Watcher debe encolar cambios externos solo tras estabilizarse; comparar hashes, no `mtime`. Si una operación desencadena escritura de nota y calendario, captura ambos en el mismo grupo. Evitar bucle `EchoSuppressor` al aplicar remote; reindexar por rutas afectadas y emitir lote vault://changed/calendar://changed para refrescar Inicio, Tareas, Cmd+K y Side Peek. Todo grupo conserva journal y stage durable antes de escribir, comprobaciones previas y réplicas de versiones para regreso tras fallos. Si existe conflicto en relación nota/evento/tarea, conservar grupo; no ejecutar mutaciones sobre masters de recurrencia durante merge. Guard por Vault bloquea operaciones de app solo al capturar/stage/aplicar; nunca durante peticiones HTTP.
- [ ] **GREEN:** tests anteriores + `cargo test` en src-tauri. Expected: verificaciones de archivos, índice y UID reales; pruebas de regresión de calendario pasan.
- [ ] Commit `feat(sync): capture coherent local mutations and recover remote apply`.

### Tarea 6 — Cliente HTTPS, bootstrap y coordinador

**Archivos:** `src-tauri/src/sync/{transport,engine,commands}.rs`, `lib.rs`, `src-tauri/tests/sync_e2e.rs`.
**Consume:** protocolo, Journal, apply/reconcile, servidor HTTP.
**Produce:**

```rust
pub trait SyncTransport { /* testable async boundary */ }
pub struct HttpTransport;              // reqwest/rustls, origen fijo y validado
pub struct SyncEngine;                  // una sesión por vault/epoch
impl SyncEngine {
    pub async fn sync_once(&self) -> Result<SyncStatus, SyncError>;
    pub async fn bootstrap_initial(&self, plan: MigrationPreview) -> Result<(), SyncError>;
    pub async fn bootstrap_join(&self, destination: &Path) -> Result<(), SyncError>;
    pub fn pause(&self);
    pub fn resume(&self);
}
```

Comandos Tauri async (registrados en generate_handler directamente o por módulo): `sync_status`, `sync_check_server(url)`, `sync_preview`, `sync_prepare_initial(url,pair_code)`, `sync_confirm_initial(recovery_confirmed)`, `sync_join(url,pair_code,recovery_code,destination_path)`, `sync_now`, `sync_pause`, `sync_resume`, `sync_disconnect(keep_pending)`, `sync_conflicts`, `sync_conflict_details(id)`, `sync_resolve_conflict(input)`. Estado serializado `SyncStatus { mode, state, pending_count, conflicts_count, last_synced_at, server_url, usage?, devices_count?, error_code? }` donde state = local|connecting|initializing|syncing|synced|offline|paused|conflict|error. Evento `sync://status` con vaultId/epoch, sin secretos.

- [ ] **RED integración:** servidor efímero real y dos TempDir con perfil separado:
  - `two_devices_incremental_with_offline_restart`: A migra fixtures, B importa; offline ambos editan notas distintas; matar proceso B; abrir/conectar y comparar árboles/hashes. Descargar bloque de adjunto una sola vez por dispositivo.
  - `lost_ack_retries_same_operation`: interrumpir respuesta HTTP después del commit; retry operationId conserva 1 revisión y cola se vacía.
  - `concurrent_edits_show_conflict_until_resolved`: editar misma nota, recibir dos versiones más base; resolver local, ambos convergen a revisión nueva. Tercera versión interpuesta obliga reabrir conflicto.
  - `wrong_recovery_code_does_not_activate_or_overwrite`, `new_server_identity_or_rollback_blocks_apply`, `pair_existing_nonempty_folder_rejected`.
  - `bootstrap_resumes_after_restart_without_resending_all_chunks`: interrumpir primera carga de al menos 501 registros; ningún segundo equipo entra hasta sellado; reiniciar y importar todos.
  - `stale_vault_epoch_cannot_write_into_newly_selected_vault`: lentitud/red; cambio de Vault a otro, respuesta descartada. `offline_server_does_not_block_local_save`: retener conexión > tiempo límite, completar guardado local inmediatamente.
  - `commit_tamper_and_missing_blob_preserve_previous_cursor`: manipular ciphertext/matar servidor después de parte de descarga; no confirmar local, retry válido converge.
- [ ] Run: `cd src-tauri && cargo test --test sync_e2e`. Expected: RED.
- [ ] **Implementar:** reqwest/rustls en Rust, valida HTTPS/origen, tiempos límite (connect 5s, metadata 15s, bloque 30s), no sigue redirects de autenticados. Páginas/bloques por lotes y reintentos, conserva journal y payload cifrado exactamente. Aplicar protocolo del diseño: primero pull, autenticación y reconciliación, luego push contra head; usar CAS y ACK idempotente. Retener eventos locales capturados durante red. Reutilizar bloques al mover notas o materializar cambios sin descarga extra. SyncEngine arranca por Vault vinculado; cancelación + epoch guard antes de operaciones de escritura. En switch o cerrar, conservar pendientes y liberar contexto, sin bloquear UI. Al recuperar red/foco o Sync now, dispara un nuevo único ciclo. B importa a staging con API de creación de nuevo Vault que evita Bienvenida automática si se migra contenido remoto. Validar antes de seleccionar Vault.
- [ ] **GREEN:** `cargo test --test sync_e2e`, `cargo test`, `cargo check`, pruebas con servidor ejecutado localmente. Expected: convergencia, generación/clave verificadas, archivos correctos aun tras fallos, cero duplicados.
- [ ] Commit `feat(sync): implement offline-first sync lifecycle over HTTPS`.

**Puerta B:** demostración con 2 procesos de FlowNotes usando perfiles temporales y servidor real. En cada proceso abrir la misma nota, Tareas y Calendario. Interrumpir red, cambiar contenidos, reiniciar, reconectar y contrastar hashes/UIDs. El modo local anterior sigue pasando todas las pruebas.

# Hito C — Interfaz limpia y uso habitual

### Tarea 7 — Ajustes Nube propia, estado, conflictos y editor

**Archivos:** `src/components/settings/{CloudSettings,SyncConflictsView,SettingsModal}.tsx`, `src/components/settings/__tests__/CloudSettings.test.tsx`, `src/{i18n/es.ts,lib/types.ts,lib/ipc.ts,App.tsx}`, `src/stores/syncStore.ts`, `src/stores/{workspaceStore,calendarStore}.ts`, editor/Side Peek para expectedContentHash; opcional icono pequeño en Sidebar.
**Consume:** comandos/status del hito B.
**Produce:** `useSyncStore` con `refreshStatus()`, `checkServer(url)`, `syncNow()`, `pause()`, `resume()`, `disconnect()`, acciones de pairing/conflictos, `handleStatusEvent(status, vaultId, epoch)`; `CloudSettings` dentro del modal existente. Las claves de recuperación no se mantienen en Zustand persistido.

- [ ] **RED:** crear `CloudSettings.test.tsx`:
  - `local_mode_shows_no_credentials_and_makes_no_server_requests`.
  - `pairing_validates_preview_shows_recovery_once_and_invokes_confirmation`.
  - `shows_real_pending_counts_offline_paused_and_conflict` (ej. 3 pendientes, retry, sin falsos sincronicados).
  - `disconnect_with_pending_requires_explicit_choice_and_retains_local_vault`.
  - `old_vault_events_are_ignored`.
  - `only_one_resolve_action_while_conflict_in_flight`.
  - `remote_note_refresh_preserves_dirty_draft_and_surfaces_conflict` en editor, `remote_calendar_refresh_reloads_task_catalog` en test de integración.
- [ ] Ejecutar `npx vitest run src/components/settings/__tests__/CloudSettings.test.tsx`. Expected: RED.
- [ ] **Implementar UI:** sección Nube propia bajo Vault, selector Local / Nube propia. Modo Local muestra descripción breve. Activación usa formulario URL, Comprobar conexión, pairing code, vista previa; recuperación se presenta una vez con confirmación de guardado, sin logs ni persistencia web. Otro equipo ofrece importar a carpeta vacía. Estado vinculado compacto con indicador, hora, pendientes, cuotas, dispositivos y acciones. Conexión offline informa que se guardan localmente. Modal existente y tokens Light/Dark; un icono Lucide por acción; no añadir otra navegación principal. Conflictos compara datos locales y remotos, dejar resolver por grupo y confirmar si la revisión sigue vigente. Reutilizar el historial y Side Peek para comparar versiones. App escucha sync://status y eventos post-apply; los almacenes usan vaultEpoch. El editor guarda revision base y envía expectedContentHash; ante conflicto mantiene borrador y evita flush obsoleto. Side Peek aplica el mismo control al editar o completar VTODO en modo nube.
- [ ] **GREEN:** `npx vitest run src/components/settings/__tests__/CloudSettings.test.tsx src/components/settings/__tests__/SafetyViews.test.tsx src/components/editor/__tests__/EditorCalendarSync.test.tsx src/components/calendar/__tests__/CalendarIntegrationViews.test.tsx src/components/tasks/__tests__/TasksWorkspace.test.tsx`; `npm run build`.
- [ ] Prueba manual macOS: abrir Vault existente con red apagada, habilitar tema claro/oscuro y comprobar sección; bootstrap en servidor temporal, pausar, editar y reanudar, cerrar conflicto, volver Local. Verificar que cuenta y archivos siguen presentes. Registrar capturas sin datos personales.
- [ ] Commit `feat(settings): add private cloud controls and conflict recovery`.

**Puerta C:** un usuario instala el contenedor y vincula dos escritorios siguiendo el asistente. Tras recuperar Internet, no necesita volver a pulsar Sincronizar ahora. La prueba no usa un Vault personal real.

# Hito D — Docker, operación, licencias y entrega pública

### Tarea 8 — Imagen OCI y Compose de producción

**Archivos:** `deploy/{Dockerfile,compose.yml,Caddyfile,.env.example,Dockerfile.dockerignore}`, Docker ignore específico de Dockerfile para controlar contexto raíz, `docs/self-hosted/install.md`.
**Consume:** binario servidor y CLI.

- [ ] **RED:** `tests/self-hosted/compose-smoke.sh` inicia desde volúmenes temporales en proyecto Compose de prueba, espera healthcheck, genera token inicial, autentica cliente fixture, confirma contenido; `docker compose restart sync` mantiene head y los bloques. `test -z "$(docker compose port sync 8080)"` demuestra que no publica API sin proxy. Inspección de imagen final comprueba usuario no root y ausencia de fuentes privadas/credenciales. Validar arquitectura amd64 en VM Linux y arm64 en Mac.
- [ ] Run: `docker compose -f deploy/compose.yml config -q` y script smoke. Expected: config inexistente RED.
- [ ] **Implementar:** Dockerfile multi-stage con contexto allowlist (solo server, crates/sync-protocol, lockfiles). Compilar release fuera de VPS; imagen runtime mínima con CA/trust, UID fijo no root, root FS read-only, cap_drop ALL, no privileged ni socket Docker. `sync-data:/data`, tmpfs /tmp y healthcheck `flownotes-sync healthcheck`. Caddy proxy con puertos 80 y 443/TCP, volúmenes caddy-data/caddy-config y sin DB expuesta. Tag release fija y digest documentado. Cuota y retención configurables por dueño; límite de recursos inicial de 256/128 MiB y logs rotativos. Docker Compose accede a un dominio variable configurado por usuario; README muestra HTTPS y alternativa de proxy propio/red privada.
- [ ] **GREEN:** smoke integrado, `docker compose -f deploy/compose.yml config -q`, comprobación HTTPS con certificado válido de prueba o CA de pruebas confinada al test. Documentar construcción local `docker build -f deploy/Dockerfile -t flownotes-sync:dev .` y uso mediante Compose desde carpeta de despliegue.
- [ ] Commit `feat(deploy): package private sync server and HTTPS proxy`.

**Borrador de Compose a implementar** (versiones y digest concretos se fijan tras compilar; no son recursos desplegados):

```yaml
services:
  sync:
    image: ${FLOWNOTES_SYNC_IMAGE:?Define una versión de imagen}
    command: ["serve", "--data-dir", "/data", "--listen", "0.0.0.0:8080"]
    restart: unless-stopped
    user: "10001:10001"
    read_only: true
    cap_drop: [ALL]
    security_opt: ["no-new-privileges:true"]
    tmpfs: [/tmp]
    volumes: [sync-data:/data]
    expose: ["8080"]
    mem_limit: 256m
    healthcheck:
      test: ["CMD", "flownotes-sync", "healthcheck"]
      interval: 30s
      timeout: 5s
      retries: 3
    logging:
      driver: json-file
      options: {max-size: "5m", max-file: "3"}
  proxy:
    image: ${CADDY_IMAGE:?Define una versión de Caddy}
    restart: unless-stopped
    environment: {FLOWNOTES_DOMAIN: "${FLOWNOTES_DOMAIN:?Define tu dominio}"}
    ports: ["80:80", "443:443"]
    mem_limit: 128m
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - caddy-data:/data
      - caddy-config:/config
volumes:
  sync-data: {}
  caddy-data: {}
  caddy-config: {}
```

Caddyfile (variable suministrada desde Compose):

```caddy
{$FLOWNOTES_DOMAIN} {
    reverse_proxy sync:8080
}
```

La ejecución del primer contenedor debe comprobar que /data es propiedad del UID de servicio. La imagen establece permisos apropiados para un volumen nuevo, y el doc describe la inicialización segura de un volumen existente.

### Tarea 9 — Operación, recuperación y piloto e2-micro

**Archivos:** `server/src/{admin,db,api,auth}.rs`, `server/tests/recovery.rs`, `crates/sync-protocol/src/wire.rs`, `src-tauri/src/sync/{engine,commands,transport}.rs`, `src/components/settings/CloudSettings.tsx`, `tests/self-hosted/{restore-smoke,benchmark}.sh`, `docs/self-hosted/{install,recovery,privacy}.md`.
**Consume:** servidor, motor de sync, Compose.
**Produce:** CLI `admin backup --output <db>`, `admin verify-backup <db>`, `admin restore --source <db> --recovery-only` operado offline del servicio, recuperación autenticada en carpeta vacía y repoblación con generación nueva; procedimiento de nuevo Vault/generación para rotar clave.

- [ ] **RED:** `online_backup_contains_consistent_commit_and_blob_refs`: guardar mientras hay commit concurrente; restaurar copia a TempDir y verificar cada FK/vector. `restore_readonly_recovery_and_fresh_generation_reject_stale_client`: cliente con head posterior rechaza el servidor temporal; un emparejamiento explícito recupera la copia original descifrable en carpeta nueva y publica una nueva generación con clave nueva. `rekey_new_generation_revoked_device_cannot_read_new_commits`: generar nueva instancia desde copia local válida, token anterior da 401, cliente antiguo no descifra nueva clave. `quota_usage_reflects_committed_and_staged_bytes` y `server_unavailable_preserves_local_edits`.
- [ ] Run `cargo test --manifest-path server/Cargo.toml --test recovery` y scripts. Expected: RED.
- [ ] **Implementar:** backup SQLite coherente con Online Backup API, permisos y validación de `integrity_check`, FKs y hashes de bloques; manifest de versión/head. Para recuperar un punto anterior, importar DB con servicio parado a una instancia temporal de recuperación de solo lectura, nuevo instanceId pero vaultId/generation originales; revocar credenciales anteriores y admitir solo un nuevo emparejamiento de recuperación. Rechazar PUT de bloques y POST de commits con un código recovery_read_only. Actualizar el asistente de descarga para reconocer ese modo y materializar los archivos en staging/carpeta vacía sin dejar el Vault vinculado a esa instancia. Verificar head y blobs con la generación/clave original. Crear nueva instancia activa y nueva generación/clave a partir de los datos recuperados. Conservar la copia preexistente hasta validar recuperación. No reinterpretar los ciphertext con otro AAD. Procedimiento de rotación: exportar Vault confiable, crear instancia limpia, nueva clave y migrar, revocar antigua conexión. Probar portabilidad mediante Docker nuevo.
- [ ] **GREEN:** tests y script backup/restore. Verificar que copia del servidor no contiene nombres o texto fixture. Ejecutar benchmark sintético con 1.000 notas, 500 ICS y 100 MiB assets; medir latencia p50/p95 desde ACK, RSS y `docker stats`, bytes de salida, tamaño DB y reinicio. Probar dos clientes con 30 minutos de desconexión y luego catch-up.
- [ ] **Piloto VPS:** cuando exista acceso autorizado a Google Cloud, provisionar e2-micro elegible con PD-standard 30 GB en región permitida, HTTPS, alertas de gasto, límite de SSH y Compose. Medir mismo benchmark; si supera 256/128 MiB o carga CPU sostenida, ajustar bloques/colas y medir antes de recomendar tamaño. No provisionar si no hay cuenta/VM concedida. El plan conserva ejecución en cualquier VPS/NAS.
- [ ] Commit `feat(server): add reproducible backup recovery and operating limits`.

### Tarea 10 — Licencias, repositorio limpio y verificación integral

**Archivos:** `THIRD_PARTY_NOTICES.md`, `SECURITY.md`, `README.md`, metadatos de paquetes, CI y .gitignore/.dockerignore cuando corresponda.
**Consume:** todos los hitos.
**Produce:** versión reproducible del código y el contenedor.

- [ ] **RED:** comprobación de publicación exige avisos de terceros, fuente de versión exacta del contenedor, SBOM, y rechazo de fixture con secreto/credencial o DB de Vault en contexto de imagen. Comprobar explícitamente archivos Git, historia y build manifest.
- [ ] **Implementar:** inventariar dependencias y licencias usando `cargo metadata --locked`, herramientas SPDX/cargo-deny y `npm ls --all --json` en entorno reproducible; verificar compatibilidad de transitivas, fuentes Inter, iconos y base Docker. Añadir notices y fuentes correspondientes. Documentar que Vaults, datos y claves no se publican con el código. Secret scanning en repo/artefactos (incluido historial antes de abrir público), fuentes y dependencias auditadas con cargo audit y npm audit, sin subir registros privados. Publicar solamente fixtures generados. CI compila/tests desktop y servidor y genera OCI amd64/arm64, checksum, SBOM y fuente asociada a tag. Publicación efectiva y modificación de visibilidad se ejecutan cuando estén autorizadas por el propietario.
- [ ] **GREEN final:**
  ```bash
  cargo test --manifest-path crates/sync-protocol/Cargo.toml
  cargo test --manifest-path server/Cargo.toml
  cargo check --manifest-path server/Cargo.toml
  cargo test --manifest-path src-tauri/Cargo.toml
  cargo check --manifest-path src-tauri/Cargo.toml
  npx vitest run
  npm run build
  docker compose -f deploy/compose.yml config -q
  bash tests/self-hosted/compose-smoke.sh
  bash tests/self-hosted/restore-smoke.sh
  ```
  Expected: sin pruebas fallidas ni regresiones; todos los endpoints protegidos, instancia reiniciable, revisión/UID y archivos coinciden; warning histórico de tamaño Vite documentado si persiste.
- [ ] Revisión de seguridad acotada al modelo de amenazas y criptografía (nonce/AAD, límites, paths y tokens); resolver hallazgos importantes antes de distribuir. Ejecutar de nuevo las pruebas de regresión asociadas a cada hallazgo.
- [ ] Ejecutar los 10 criterios de aceptación del diseño y registrar resultados exactos y límites medidos. Etiquetar release solo después de que la implementación y el usuario aprueben publicación.
- [ ] Commit `chore(release): prepare auditable open-source self-hosted distribution`.

## Flujo completo de validación manual previo a la publicación

1. FlowNotes A en Local: desconectar Wi-Fi, crear nota y VTODO; reconectar, confirmar que el modo Local sigue sin requests.
2. Instalar el Compose en servidor temporal, comprobar TLS. En Ajustes, seleccionar Nube propia, probar URL, emparejar A, guardar código de recuperación y confirmar carga.
3. Instalar FlowNotes B en otro perfil, generar código nuevo con Docker e importar en carpeta nueva, introducir código de recuperación. Comprobar índices, links, calendario, tarea programada, adjunto y papelera.
4. Apagar Docker. En A editar una nota y en B editar otra, añadir una tarea y completar una ocurrencia. Reiniciar B offline; comprobar cola. Encender Docker; verificar convergencia sin duplicados.
5. Editar la misma nota en ambos equipos desconectados; reactivar red y resolver el conflicto manteniendo el contenido elegido. Validar que las versiones perdedoras están preservadas en el registro de conflictos y el Vault sigue operativo.
6. Mover una carpeta con enlaces y borrar una tarea concurrentemente con su edición. Comprobar conflictos como grupo y preservación de identidades.
7. Guardar DB del servidor, buscar marcador sintético del contenido en binario y logs (debe estar ausente). Reiniciar contenedor; probar backup restaurado y nueva generación; token revocado debe ser rechazado.
8. Pausar/desconectar, pasar a Local conservando pendientes por decisión explícita y comprobar que el Vault sigue editable.
9. Revisar Light/Dark, ventanas pequeñas, texto en español, botón de Nube y una sola acción visual para cada operación. Medir ancho de banda y RSS del VPS.
10. Publicar una versión con código, documentación y contenedor verificados, usando una cuenta de repositorio autorizada y libre de información privada.

## Decisiones propuestas para aprobación antes de implementar

- **Cifrado obligatorio en Nube propia** desde V1: protege archivos en el VPS; la contrapartida es conservar una clave de recuperación y manejar conflictos en los clientes.
- **Una instancia Docker por propietario/Vault en V1:** reduce permisos y superficie de ataque; permite varios equipos, sin servicio central. Más Vaults = más instancias o ampliación posterior del protocolo.
- **SQLite en servidor:** un binario, un volumen y transacciones; suficiente como objetivo de piloto individual sujeto a medición. Evita administrar un motor separado.
- **Prioridad:** cliente de escritorio a escritorio y Docker primero, móvil después. No se toca el esquema de notas y eventos fuera de las identidades necesarias para sync.
- **Proveedor:** instalar inicialmente con una VM temporal o LAN; si se usa e2-micro de Google Cloud, las condiciones y estimación de USD 3.60–3.72/mes con IPv4 pública están detalladas en la especificación.
