# FlowNotes — Diseño de sincronización privada y self-hosted

**Fecha:** 23 de diciembre de 2026
**Base examinada:** `939b758`, rama `feature/tareas-y-pulido`
**Estado:** propuesta para revisión antes de implementar.
**Alcance:** FlowNotes de escritorio, servidor Docker y protocolo reutilizable. La aplicación móvil queda fuera de esta etapa.

## 1. Objetivo y experiencia de uso

Cada persona descarga FlowNotes gratuitamente y elige cómo usar cada Vault.

| Modalidad | Dónde están los datos | Con Internet | Sin Internet |
|---|---|---|---|
| Local | Archivos Markdown, ICS, adjuntos e índice SQLite del equipo | Uso normal, sin conexión a ningún servidor | Uso normal |
| Nube propia | Los mismos archivos en el equipo y una réplica cifrada en un servidor personal | Sincronización automática entre equipos autorizados | Uso normal; los cambios pendientes se envían al recuperar conexión |

Cambiar de modalidad nunca exige convertir notas y tareas a otro formato. El usuario puede desconectar temporalmente la red, reiniciar FlowNotes o apagar el servidor sin perder el acceso a su Vault. La elección Local debe existir desde la primera instalación y ser el valor predeterminado incluso después de actualizar una versión anterior.

El servidor de cada usuario se ejecuta en su propio Docker Compose, en su VPS, NAS o equipo doméstico. Una instalación del servidor pertenece a un propietario y admite varios dispositivos de ese propietario. Para acotar V1, cada instancia sirve un único Vault remoto; diferentes Vaults pueden usar diferentes instancias. Se puede ampliar posteriormente sin cambiar el formato de las notas. FlowNotes no gestiona cuentas centrales ni recibe copias de los datos.

**Metas de V1:** sincronizar dos escritorios, incluyendo tareas recurrentes y notas vinculadas; mantener compatibilidad con Vaults actuales; resolver conflictos de edición sin descartar una copia; restaurar después de fallos; preparar una imagen reproducible para su distribución. El contrato HTTP quedará documentado para un cliente móvil futuro.

**Fuera de V1:** cliente iOS/Android, edición colaborativa carácter a carácter, administración de organizaciones o permisos compartidos, SaaS, push móvil, sincronización CalDAV externa automática, panel web de contenidos y sincronización transparente con proveedores de archivos simultáneamente.

## 2. Arquitectura

```mermaid
flowchart LR
    subgraph Mac["Equipo A · FlowNotes"]
        A["Markdown · ICS · adjuntos"]
        AI["SQLite index.db"]
        AJ["SQLite sync.db"]
        AC["Motor Rust + cifrado"]
        A --- AI
        A --- AC
        AC --- AJ
    end
    subgraph VPS["Servidor personal · Docker Compose"]
        P["Caddy · HTTPS"]
        S["API Rust · Axum"]
        DB[("SQLite WAL\nrevisiones y bloques cifrados")]
        P --> S --> DB
    end
    subgraph Second["Equipo B · FlowNotes"]
        BC["Motor Rust + cifrado"]
        BJ["SQLite sync.db"]
        B["Markdown · ICS · adjuntos"]
        BI["SQLite index.db"]
        BC --- BJ
        BC --- B --- BI
    end
    AC <-->|HTTPS · contenido cifrado| P
    BC <-->|HTTPS · contenido cifrado| P
```

### 2.1 Tres responsabilidades de almacenamiento

- **Vault local:** representación de trabajo y datos legibles del usuario. El editor sigue guardando archivos con `write_atomic`, y Calendario/Tareas conserva su UID iCalendar. La interfaz lee de los archivos y del índice local incluso con la máquina desconectada.
- **SQLite local fuera del Vault:** `index.db` sigue siendo un índice derivado y reconstruible. Una nueva `sync.db`, independiente de index.db, registra versión común, inventario, cambios pendientes, conflictos, recibos y recuperación. Su contenido tiene importancia operativa y se conserva al reindexar.
- **SQLite del servidor:** persistencia efectiva de revisiones, transacciones y contenido cifrado. SQLite WAL con un escritor, transacciones y volumen persistente. El servidor valida autenticación, cuotas, integridad estructural e idempotencia; las operaciones sobre contenido de calendarios y Markdown se ejecutan en los clientes. Nunca se transfiere por HTTP un archivo .db ni sus ficheros WAL/SHM.

Este diseño mantiene la información de trabajo disponible durante desconexiones y evita reescribir TipTap, Inicio, Calendario, Tareas, la papelera y el sistema de búsqueda como clientes de una base de datos remota.

### 2.2 Módulos

| Módulo | Responsabilidad |
|---|---|
| `crates/sync-protocol/` | DTOs serde, límites, formato de cifrado, hash y versión del protocolo. Independiente de Tauri. |
| `server/` | Binario `flownotes-sync`: HTTP Axum/Tokio, migraciones SQLite, autorización, revisiones, operaciones administrativas. Sin WebView ni herramientas de escritorio. |
| `src-tauri/src/sync/` | Inventario, diario, secretos, cifrado/descifrado, transporte HTTPS reqwest/rustls, coordinador, aplicación de cambios y resolución de conflictos. |
| `src/components/settings/CloudSettings.tsx` | Sección Nube propia, emparejamiento y estado. |
| `src/stores/syncStore.ts` | Estado reactivo y uso de los comandos IPC. |
| `deploy/` | Dockerfile, Compose, Caddyfile, instrucciones de instalación, recuperación y actualizaciones. |

Se añaden paquetes Rust independientes con sus lockfiles y dependencias comunes por ruta. El servidor se construye sin dependencias de Tauri. Mantener `rusqlite` con SQLite actual y compatible, `serde`, `sha2` y el Rust ya usado por el proyecto; añadir Axum, Tokio, reqwest/rustls y primitivas criptográficas mantenidas. Las versiones concretas se fijarán en lockfiles después de comprobar compatibilidad y avisos de seguridad. Sin Redis, PostgreSQL administrado, Firebase ni Supabase para el piloto.

## 3. Datos replicados y compatibilidad

### 3.1 Inventario permitido

| Archivo o entidad | Identidad lógica | Tratamiento |
|---|---|---|
| Nota `.md` | ULID presente en frontmatter | Replicar archivo completo, ruta, título, tags, favoritos y portada. |
| Recurso `.flownotes/calendars/<cal-id>/<uid>.ics` | UID iCalendar dentro del recurso | Replicar bytes completos: VTODO, VEVENT, RRULE, overrides, alarmas y extensiones FlowNotes. |
| `.flownotes/calendars/calendars.json` | Catálogo único | Replicar listas, colores, calendario predeterminado y preferencias compartidas; conservar metadatos CalDAV conocidos. |
| `.flownotes/vault.json` y `tags.json` | Dos registros con identidad fija | Replicar nombre/identidad y catálogo de tags. |
| Carpetas, incluidas las vacías | Identificador aleatorio persistido en sync.db | Replicar jerarquía y cambios de ruta. |
| `.flownotes/assets/**` | Identidad por ruta de adjunto existente | Replicar en bloques; inspeccionar referencias de notas y portadas. |
| `.flownotes/trash/<id>/**` | ID de papelera y sus rutas de payload | Replicar metadata y contenido como parte de la misma transacción que mueve, restaura o purga el original. |

`index.db`, `sync.db`, WAL/SHM, configuración de aplicación `config.json`, historial local `.flownotes/history/`, directorio legado `.flownotes/agenda/`, respaldos ZIP, temporales, dotfiles desconocidos, credenciales y carpetas externas se quedan en el dispositivo. Las revisiones remotas proveen recuperación adicional para contenidos sincronizados. Una vista previa de la migración enumera archivos omitidos, ilegibles o que excedan límites configurados y permite exportarlos o corregirlos antes de proceder. Los archivos desconocidos se conservan en su sitio.

Para nombres y rutas se rechazan segmentos absolutos, `..`, NUL, enlaces simbólicos, travesía mediante codificación, nombres reservados o colisiones de mayúsculas/normalización Unicode en cualquiera de los sistemas de archivos admitidos. La ruta efectiva siempre se valida contra la raíz de destino antes de escribir o borrar. Una colisión se registra como conflicto y se conservan ambos contenidos. No se utiliza el título de la nota como identidad.

### 3.2 Migrar el Vault actual

1. Elegir **Activar nube propia** desde el Vault abierto. Mantener todos los archivos y crear un respaldo local verificado usando la función existente.
2. Escanear el contenido permitido con la misma validación de rutas del backend. Asignar IDs persistidos a los Markdown externos sin ULID, conservando frontmatter no reconocido y contenido exacto de la nota. Detectar UIDs duplicados y ubicaciones ambiguas. Mostrar y resolver los problemas antes de sincronizar.
3. Crear la identidad aleatoria del Vault remoto y una clave de recuperación de 256 bits en el dispositivo. Mantener credenciales fuera del directorio del Vault.
4. Tomar un inventario coherente, persistir su estado y comenzar la carga cifrada por lotes. Mientras dura la carga el usuario puede editar; esas modificaciones quedan registradas por separado y se envían después del punto inicial.
5. Una vez sellada la carga inicial y confirmada su revisión en el servidor, mostrar Sincronizado cuando la cola y conflictos estén vacíos.

En otro equipo se importa la nube dentro de una carpeta nueva o vacía. Los datos se verifican en staging y solo después se selecciona como Vault activo y se construye su índice. Si ya existe contenido en esa ruta se ofrece otra carpeta. La vinculación de un Vault local existente con una nube no vacía se aplaza para una operación explícita de reconciliación, evitando combinar silenciosamente dos Vaults.

## 4. Protocolo de sincronización V1

### 4.1 Persistencia del servidor

SQLite con `foreign_keys=ON`, WAL y `synchronous=FULL`, migraciones versionadas. Los números de revisión son monotónicos, asignados por una sola transacción, y el cliente también guarda el hash de la cadena. La tabla actual remota es un registro cifrado de modificaciones; el manifiesto materializado se construye localmente reproduciendo esas modificaciones. Esto minimiza la exposición de rutas y el ancho de banda en sincronización incremental.

| Tabla | Campos principales / claves |
|---|---|
| `instance` | `instance_id` aleatorio, `vault_id` aleatorio, `generation`, `head_revision`, `head_hash`, `initialized`, `protocol_version`. Una fila. |
| `devices` | `device_id` aleatorio PK, `token_digest` UNIQUE, etiqueta opcional del dispositivo, fechas alta/revocación. |
| `pairings` | digest único, expiración, uso, tipo inicial/adicional. |
| `blobs` | `blob_id` SHA-256 de los bytes cifrados, tamaño, bytes ciphertext, creation time; PK blob_id. |
| `commits` | `revision` PK, `parent_revision`, `parent_hash`, `operation_id` UNIQUE, `device_id`, `envelope`, `request_hash`, `commit_hash`, timestamp servidor. |
| `commit_blobs` | FK revision y blob_id, PK compuesta. |

Cada bloque cifrado es inmutable. La cabecera pública de un bloque V1 contiene un byte de versión seguido de nonce de 24 bytes y ciphertext con tag de 16 bytes; los límites incluyen estos 41 bytes. Las operaciones privadas llevan Authorization Bearer y versión de protocolo; el dispositivo se determina en el servidor a partir del token. La generación se incluye como cabecera de solicitud y se verifica contra la instancia antes de servir o confirmar. Los hash públicos se calculan sobre ciphertext aleatorio, no sobre Markdown u otros contenidos en claro. No hay tablas de notas, tareas, usuarios globales ni contraseñas en claro en el servidor. Se limita la carga huérfana por dispositivo y se eliminan solo bloques sin referencias, con una transacción y gracia de 7 días. V1 conserva todas las revisiones confirmadas y sus bloques para evitar pérdida de dispositivos que permanecieron mucho tiempo offline. La cuota y el espacio del disco se muestran en el cliente. La compactación mediante checkpoint cifrado autenticado y retención acordada se propone después del piloto.

### 4.2 Contrato

JSON camelCase para metadatos; `application/octet-stream` para bloques. Todos los IDs aleatorios son 128 bits como mínimo; hashes SHA-256 en hex minúsculas, revisiones enteros no negativos de hasta 53 bits para interoperabilidad con JS. El cuerpo de cada revisión es un sobre AEAD binario codificado en base64url sin padding.

```ts
type Revision = number;
type BlobId = string;

interface Head {
  protocol: 1;
  instanceId: string;
  vaultId: string;
  generation: string;
  revision: Revision;
  hash: string;
  initialized: boolean;
}

interface PutCommit {
  protocol: 1;
  operationId: string;
  baseRevision: Revision;
  baseHash: string;
  envelope: string;             // cifrado, incluye nonce y tag
  blobIds: BlobId[];            // ordenados, únicos: contenido y manifiesto
  sealInitialUpload: boolean;   // solo durante preparación inicial
}

interface CommitRecord extends PutCommit {
  revision: Revision;
  deviceId: string;
  commitHash: string;
}
interface CommitAck { revision: Revision; hash: string; operationId: string; }

// Dentro de envelope, solo los clientes descifran.
type Change =
  | { op: "put"; objectId: string; kind: "note" | "calendarItem" | "catalog" | "folder" | "asset" | "trash"; logicalId: string; path: string; contentHash: string; size: number; blocks: BlobId[] }
  | { op: "move"; objectId: string; path: string; expectedContentHash: string }
  | { op: "delete"; objectId: string; deletedBaseHash: string };
interface ChangeSet { changes: Change[]; }
type CommitBody =
  | { format: "inline"; changes: Change[] }
  | { format: "chunked"; manifest: BlobId[]; size: number; contentHash: string };
```

`objectId` aleatorio estable, persistido en el inventario. `logicalId` representa ULID, UID, identidad del catálogo, ID de carpeta o papelera. Un cambio de ruta para el mismo objeto sigue usando objectId. Un `put` contiene el estado completo del objeto; para carpetas se usa tamaño 0, SHA-256 de bytes vacíos y una lista de bloques vacía. Una operación move conserva la misma identidad y bloques, y cambia únicamente la ruta cuando coincide el hash esperado. Se verifican hash, tamaño, rutas y coherencia de identidades al descifrar. Cuando el ChangeSet excede 500 cambios o el límite inline, se serializa como JSON UTF-8, se divide en bloques AEAD de manifiesto (dominio separado), y el CommitBody chunked autentica su tamaño, hash y orden de bloques. El campo blobIds público incluye la unión ordenada de bloques citados por put y los del manifiesto chunked. Las operaciones move y delete reutilizan estado histórico y no requieren subir contenido. El cliente comprueba que la unión coincide tras descifrar. Aunque un servidor presenta una lista correcta en apariencia, solo se aplica una revisión cuya autenticación AEAD, referencias, hash de cadena y estructura sean válidos.

| Método y ruta | Comportamiento |
|---|---|
| GET `/healthz` | Vida del proceso, sin variables de entorno ni datos personales. |
| GET `/v1/info` | Versión de protocolo e identidad pública del servidor. |
| POST `/v1/pair` | Consume token TLS de un solo uso; devuelve bearer aleatorio de dispositivo, identidad y head. |
| GET `/v1/head` | Estado del Vault y generación, admite ETag/If-None-Match. |
| PUT `/v1/blobs/{blobId}` | Reintento idempotente, verifica hash y longitud, publica bytes inmutables. |
| GET `/v1/blobs/{blobId}` | Devuelve el bloque a dispositivo autorizado. |
| GET `/v1/commits?after=N&limit=100` | Revisiones consecutivas ordenadas, limitadas además por bytes. |
| POST `/v1/commits` | Confirma un lote con CAS sobre head previo. Comprueba que existen todos los blobIds y que el token es del dispositivo. |
| GET `/v1/usage` | Bytes de cuota, revisiones, espacio disponible. |
| GET `/v1/devices` | IDs opacos y fechas de alta de dispositivos autorizados, sin tokens. |

`409 stale_head` indica que otro equipo avanzó. Repetir un operationId con el mismo payload autenticado devuelve su recibo previo incluso con head posterior. Reutilizarlo con otro payload devuelve 409 `operation_mismatch`. `401` requiere nuevo emparejamiento si el token está revocado. `413` indica límite de tamaño; `429` incluye Retry-After; `507` cuota/disco lleno. Una versión de protocolo incompatible impide sincronizar y conserva el trabajo local. Todos los errores son códigos sanitizados.

Límites iniciales configurables: plaintext por bloque hasta 1 MiB, ciphertext en transporte hasta 1 MiB + 41 bytes; petición de commit hasta 1 MiB y máximo 500 cambios inline, máximo 10.000 cambios chunked y 12.000 referencias por commit; páginas hasta 100 revisiones y 2 MiB de respuesta; concurrencia de bloques 2 por dispositivo y 4 total al inicio. Archivos grandes se dividen en bloques de 1 MiB. La carga inicial puede usar varias revisiones sin permitir nuevos dispositivos hasta la revisión sellada; después se reproducen los pendientes que aparecieron durante la carga. Un grupo de cambios que exceda el límite inline se transmite mediante CommitBody chunked y se publica en una sola revisión. Si excede el límite absoluto, conserva todos los cambios pendientes, expone el tamaño y permite al dueño aumentar el límite mediante configuración compatible servidor/cliente; nunca divide una operación interdependiente de forma silenciosa. Límite por Vault de 10 GiB por defecto para dejar espacio en un VPS de 30 GB, configurable por el dueño.

### 4.3 Ciclo cliente

1. El coordinador de Rust arranca únicamente para un Vault vinculado, captura su generación y ejecuta un solo ciclo por Vault. El guardado local nunca espera solicitudes de red. Una cola única controla los cambios y reintentos.
2. Escanea cambios locales frente a la base confirmada y persiste nuevos bytes/snapshots y el lote correspondiente. Las mutaciones normales usan un guard común por Vault; cada operación compleja agrupa sus efectos (por ejemplo, completar VTODO y cambiar el checkbox de la nota). El watcher detecta cambios externos y el arranque reescanea los pendientes para cubrir cierres abruptos y eventos perdidos.
3. Comprueba head con ETag. Descarga y verifica cada revisión desde el cursor durable, materializa el estado remoto e identifica los bloques necesarios. Desconexiones se recuperan retomando bloques inmutables y confirmaciones en curso.
4. Compara versión común, estado local y estado remoto, por identidad y hash. Aplica cambios remotos sin conflictos a través de un diario de aplicación; agrupa dependencias para que una transacción no deje notas/ICS incoherentes. Reindexa, marca EchoSuppressor antes de escribir y emite eventos una vez completada la aplicación.
5. Construye un lote contra el head que acaba de validar. Cifra y persiste su operationId, payload y bloques **antes** de enviar. Carga bloques ausentes. Confirma cambios con CAS; ante 409 descarga la nueva revisión y vuelve a comparar. Ante timeout reintenta el mismo request para obtener el recibo ya confirmado. Si un archivo cambió después de hacer el snapshot, ese nuevo cambio sigue pendiente.
6. Solo después de persistir el recibo y actualizar la base común se marca la cola como sincronizada. El cursor global de descarga no avanza antes de guardar durablemente el estado aplicado o la copia de conflicto correspondiente. La base de reconciliación es por objeto/grupo y puede ser anterior al cursor global durante un conflicto. La vista remota se mantiene en sync.db separada de esa base, así recibir una tercera versión actualiza el conflicto sin perder su ancestro.

Objetivos de temporización: cambios locales disparan un ciclo tras 500–1500 ms de debounce; consulta de head cada 5 segundos en primer plano conectado y 30 segundos minimizado. Con red caída, retroceso exponencial con jitter 2 / 4 / 8 / 16 / 32 / 60 segundos. Al recuperar red, recuperar foco, abrir el Vault o pulsar Sincronizar ahora se intenta inmediatamente. HTTP keep-alive/conexión reutilizada, ETag, páginas y archivos incrementales. Las esperas, lectura/hash y peticiones se ejecutan fuera del hilo UI y la base de datos no queda bloqueada durante la red.

### 4.4 Consistencia local y conflictos

Para cada identidad se compara la base confirmada con local y remoto.

| Resultado | Acción |
|---|---|
| Solo cambió local | Enviar el nuevo estado. |
| Solo cambió remoto | Aplicar al Vault local. |
| Ambos convergieron al mismo contenido y ruta | Reconocer una sola versión. |
| Ambos cambiaron, rutas distintas o colisión con otra identidad | Conflicto persistente. Conservar ambos estados y el ancestro. |
| Borrar vs editar, mover vs borrar, restaurar vs modificar | Conflicto persistente. Conservar el estado borrado y el contenido editado. |
| Dos operaciones sobre tareas/notes vinculadas | Resolver como grupo de consistencia, preferir decisión humana sobre mezclar bytes parcialmente. |

Si un grupo tiene conflicto, se difiere la aplicación de esa parte conectada, pero se permiten cambios de otras identidades y se conserva el cursor con el conflicto persistido. Se incluye en la misma unidad de resolución las notas con marcadores fn-cal/fn-event, sus VTODO/VEVENT, catálogos afectados y payload de papelera. Las opciones de UI son Conservar local, Conservar servidor, Comparar y, para notas ordinarias sin enlaces mutables, combinar texto o crear copia independiente con nuevo ULID. El usuario ve las dos versiones y puede recuperar la otra. La resolución genera una nueva revisión contra el head actual. Si existe una tercera versión, se vuelve a presentar el conflicto. Las decisiones se emiten como operaciones idempotentes. Nunca se duplican VTODO recurrentes ni se sustituyen masters por ocurrencias.

Los guardados del editor se protegen con una revisión/hash base de archivo leída de Rust. Antes de aplicar remoto a una nota abierta se coordina con el editor y se preserva el borrador pendiente. Un save tardío con hash obsoleto devuelve conflicto y conserva el texto. Las mutaciones de calendario iniciadas con un detalle obsoleto se detectan mediante la misma revisión de recurso en modo nube. Se reutilizan Side Peek, historial y notificaciones existentes.

Un journal local de aplicación (preparado/aplicando/confirmado) indica destinos, contenido esperado previo/posterior y backups temporales. Se comprueba precondición justo antes de cada reemplazo; se usan escrituras atómicas, archivos staging y recuperación al iniciar para terminar o deshacer la operación. Los comandos de lectura/escritura y reindexación de FlowNotes respetan el guard por Vault durante esa ventana. Las escrituras externas concurrentes se preservan al detectarse y generan conflicto. No se promete atomicidad frente a editores externos que ignoran el bloqueo del proceso.

## 5. Identidad, seguridad y datos personales

- Transporte HTTPS obligatorio en conexiones reales, validación estándar de CA y hostname mediante rustls. Puede haber un modo de pruebas exclusivamente loopback con transporte de prueba. Una URL desconocida, certificado inválido, redirección a otro origen o cambio de instanceId/generation interrumpe la sesión y exige acción del usuario.
- El servidor crea tokens de emparejamiento de 256 bits con caducidad de 15 minutos y de un solo uso. El propietario los obtiene en su propia terminal Docker. Solo almacena digest SHA-256 de tokens aleatorios, con comparación segura. Un bearer nuevo de 256 bits se genera por dispositivo y lo autoriza para esa instancia y Vault; se puede revocar mediante CLI. Inicialización única y emparejamiento adicional bajo control del dueño. No se admiten registros públicos.
- El dispositivo generador crea una **clave maestra aleatoria de 32 bytes**, entrega al usuario un código de recuperación base64url verificable (prefijo de versión y checksum) y lo guarda con el bearer en el almacén seguro del sistema operativo. La clave no se envía en el emparejamiento. El segundo equipo necesita recibir el código de recuperación por un canal privado. Perder todas las copias y el código hace irrecuperable la nube; FlowNotes no mantiene claves de recuperación.
- Derivar claves independientes de contenido y manifiesto mediante HKDF-SHA256 (sal vaultId; etiquetas versionadas). AEAD XChaCha20-Poly1305 con nonce aleatorio 24 bytes único por mensaje. AAD con etiqueta de dominio, versión, vaultId, generation, operación, baseRevision/baseHash, deviceId y digest ordenado de referencias para el sobre de cada commit. En bloques, AAD liga vaultId/generation, dominio y versión; el SHA-256 del bloque cifrado identifica exactamente sus bytes. Hash de commit deriva de una codificación binaria canónica, longitud-prefijada y especificada en el crate del protocolo, excluyendo campos no autenticados como tiempo de recepción. Usar bibliotecas mantenidas, pruebas de vectores y revisión de seguridad independiente antes de publicación.
- El cliente rechaza sobres alterados, cruzados entre Vaults o generaciones, repetición/reordenamiento de revisiones, hash de cadena inválido y un head anterior al último confirmado localmente. El servidor controla la disponibilidad y puede retener o bifurcar una historia; un servidor malicioso puede ocultar cambios o presentar historiales diferentes a dos dispositivos. Un dispositivo nuevo que nunca vio un head requiere una referencia confiable de otro equipo para detectar una restauración a un estado válido anterior. Los clientes conservan la última revisión confiable y permiten comparar identificadores entre equipos. El servidor puede observar volumen, tiempos de actividad, IDs opacos y conexión IP, aunque el contenido y las rutas quedan cifrados.
- Revocar un token impide solicitudes nuevas. Para un dispositivo que tuvo la clave maestra, la protección frente a accesos futuros exige rekey y una nueva generación: crear una nueva instancia/Vault remoto, nueva clave y replicar el estado de un equipo confiable; emparejar únicamente dispositivos vigentes. En V1 se documenta este procedimiento manual, se comprueba en el piloto, y el asistente automatizado queda después. Las copias que estuvieron en el dispositivo revocado pueden seguir existiendo.
- No registrar cuerpos, rutas, nombres de documentos, claves, bearer, URLs con tokens, ni errores de decodificación con contenido. Sin telemetría, CDN, analítica, monitor de fallos remoto ni servicio de actualización por defecto. Los datos locales y los ZIP actuales siguen siendo legibles por sus propietarios; el almacenamiento seguro cubre las credenciales, no sustituye el cifrado de disco del sistema ni los permisos del equipo. Los backups remotos preservan solo ciphertext. Los diagnósticos exportados son locales y redactados.
- Las credenciales no van en `config.json`, `.flownotes`, variables expuestas en el frontend, URL, Git ni capas Docker. Keychain macOS en el piloto, Windows Credential Manager y Secret Service para futuras pruebas de escritorio. Si el almacén seguro no está disponible, deshabilitar vinculación con un mensaje y preservar el Vault.

Referencias de primitivas: [RFC 5869 (HKDF)](https://datatracker.ietf.org/doc/html/rfc5869), [RustCrypto chacha20poly1305](https://docs.rs/chacha20poly1305/latest/chacha20poly1305/). El diseño usa una clave aleatoria de alta entropía; una contraseña humana como sustituto requeriría diseño separado con KDF y revisión, por ejemplo [RFC 9106](https://www.rfc-editor.org/info/rfc9106/).

## 6. Interfaz en FlowNotes

Una sección **Nube propia** en el modal actual de Ajustes, situada inmediatamente después de Vault y antes de Respaldos. Reutilizar los tokens CSS, bordes, botones, campos y selectores segmentados de ajustes y Lucide Cloud/CloudOff/RefreshCw/Check. Todo en español desde `ES.settings.cloud` y `ES.sync`.

```text
Ajustes
  Tema
  Vault activo
  Nube propia
    [ Local ]  [ Nube propia ]
    Conserva tu Vault en este dispositivo.

  (Nube propia)
    Servidor         https://notas.tudominio.example
    [Comprobar conexión]
    Código de emparejamiento    •••••••••••••
    [Vincular este Vault]   [Descargar en otro equipo]
    …
    ● Sincronizado              Hace unos segundos
    Cambios pendientes         0
    Dispositivos                2
    Almacenamiento servidor     234 MB / 10 GB
    [Sincronizar ahora]        [Administrar conexión]
  Respaldos
```

Una vez conectado, no se muestra el formulario en cada visita. En estado sin conexión: “Sin conexión · 3 cambios pendientes”. Icono discreto en barra lateral inferior/parte inferior de Ajustes al lado de ajustes, solamente si el Vault está vinculado. Conflictos abre un panel con comparación de versiones, agrupado por identidad, no una interrupción modal por archivo. Mostrar último éxito, cola real, errores recuperables, botón reintentar y revocación/rotación mediante instrucciones Docker. Mostrar almacenamiento y dispositivos con datos reales de /v1/usage y /v1/devices.

**Pausar** conserva la relación y pendientes, detiene el transporte hasta reanudar. **Volver a Local** detiene el coordinador, revoca el token cuando es posible y elimina credenciales locales únicamente tras confirmar qué sucede con la nube. Si hay cola o conflictos, ofrece sincronizar primero o conservar local y desconectar explícitamente; las versiones conflictivas pendientes deben poder exportarse a un directorio local protegido antes de desconectar; siempre deja los archivos intactos. Desconectar offline permite revocar después en Docker. El servidor no elimina su réplica por esta acción. Volver a vincular una copia divergente requiere reconciliación o importación en carpeta vacía.

## 7. Docker, despliegue y coste

Un Docker Compose con dos servicios: `sync` (Rust binario sin GUI, UID no root, filesystem raíz de solo lectura, volumen `sync-data:/data`) y `proxy` (Caddy, 80/443, datos TLS persistentes). Solo el proxy publica puertos; SQLite escucha en ningún puerto. Compilar fuera de la VM y distribuir imágenes OCI versionadas amd64/arm64. El VPS descarga el binario y ejecuta el contenedor; Rust, Node, SDK móviles y compiladores quedan fuera de runtime. Usar etiquetas/digests de versiones comprobadas, healthcheck, reinicio, log rotation, límites de memoria/concurrencia y backups del volumen. Referencias: [Docker multi-stage builds](https://docs.docker.com/build/building/multi-stage/), [Docker Compose secrets](https://docs.docker.com/compose/how-tos/use-secrets/), [Caddy HTTPS](https://caddyserver.com/docs/automatic-https).

Uso previsto tras publicar la imagen y archivos Compose:

```bash
docker compose up -d
docker compose ps
docker compose exec sync flownotes-sync admin pair --initial
# Para sumar un equipo tras finalizar la primera carga:
docker compose exec sync flownotes-sync admin pair
docker compose exec sync flownotes-sync admin devices
docker compose exec sync flownotes-sync admin revoke <device-id>
```

Los comandos son contrato del futuro servidor, todavía no existen en el repositorio. Las guías deben mostrar DNS apuntando al VPS y HTTPS válido, cómo abrir 80/443, cómo limitar SSH y cómo desplegar por red privada si se prefiere. El dueño genera credenciales localmente. No hay clave privada ni dirección de servidor del autor incorporadas en la imagen.

### 7.1 Piloto económico en Google Cloud

La oferta consultada el 23 de diciembre de 2026 incluye una VM e2-micro elegible por mes en Iowa (`us-central1`), Oregon (`us-west1`) o Carolina del Sur (`us-east1`), 30 GB-mes de disco persistente estándar y 1 GB de salida mensual sujeto a sus regiones/destinos. E2-micro tiene 1 GiB de RAM y CPU compartida. Requiere una cuenta de facturación; confirmar disponibilidad en el proyecto concreto. [Google Cloud Free Tier](https://docs.cloud.google.com/free/docs/free-cloud-features), [Tipos E2](https://docs.cloud.google.com/compute/docs/general-purpose-machines).

| Concepto | Estimación de piloto |
|---|---|
| e2-micro elegible + PD estándar dentro de la cuota | USD 0 |
| IPv4 externa en uso | USD 0.005/h, con una hora gratuita por cuenta al mes; aproximadamente USD 3.60 por 30 días de disponibilidad continua. |
| Salida mensual | Dentro de 1 GB, USD 0 para el tramo elegible; exceso según destino/tarifa. |
| DNS/dominio y backup externo | Variable; DNS puede ser gratuito y usar un dominio ya disponible. |
| Total orientativo | Cerca de USD 3.60–3.72/mes más otros consumos, con IPv4 pública activa todo el mes. |

Fuentes: [precios de IPv4 y tráfico](https://cloud.google.com/vpc/network-pricing), [precios de Compute Engine](https://cloud.google.com/products/compute/pricing/general-purpose). La opción IPv6 o red privada puede evitar una IPv4 dedicada según conectividad y costes concretos, pero se debe comprobar desde los clientes. Las alertas de presupuesto simples no son un límite duro de cargos. [Google Cloud Billing](https://docs.cloud.google.com/billing/docs/how-to/budgets).

Perfil de prueba: Linux ligero, 30 GB PD-standard, sin compilación ni Postgres, servidor limitado a 256 MiB, proxy 128 MiB, al menos margen para OS y Docker. Ajustar contra mediciones en esa máquina. Una carga de 100 cambios de 5 KiB al día repartida hacia otros dos dispositivos equivale a unos 29 MiB mensuales de contenidos, antes de protocolo, consultas y TLS. Con 5 segundos de sondeo y 8 horas de uso activo se realizan alrededor de 173.000 consultas de head mensuales por equipo, por lo que ETag, conexiones reutilizadas y medir tráfico inactivo también son importantes. Un Vault de 500 MB descargado dos veces ya ronda 1 GB. Conviene probar la primera carga en LAN o contabilizarla en el presupuesto. Establecer alerta y medir salida real; la capacidad de CPU/RAM no determina por sí sola el coste ni garantiza que la VM soporte todos los tamaños de Vault.

## 8. Operación, licencias y protección

- Backup remoto con `rusqlite` Online Backup API o `VACUUM INTO`, más revisión/hash y versión de esquema. Copia validada fuera del VPS elegida por el dueño, rotación diaria 7 y semanal 4 como propuesta. Restauración de prueba antes del lanzamiento; SQLite y blobs residen juntos en la misma DB y se capturan coherentemente. Para recuperar un punto anterior, abrir la copia cifrada en una instancia temporal de solo lectura con nueva identidad de instancia, conservando sus vaultId/generation originales para que el cliente pueda verificar el AAD. Emparejar exclusivamente para recuperación, descargar y descifrar en una carpeta nueva con la clave original; ningún cliente vinculado se conecta automáticamente a ese servidor. Crear una instancia activa limpia con nueva generación y clave desde los archivos recuperados, o repoblarla desde una réplica local confiable. Así se evita reinterpretar ciphertext bajo otra generación o aceptar una regresión de head. Retirar el servidor de recuperación tras comprobar la restauración. [SQLite Online Backup API](https://sqlite.org/backup.html), [SQLite WAL](https://sqlite.org/wal.html).
- Antes de publicar, confirmar la titularidad y compatibilidad de dependencias directas/transitivas, fuentes incorporadas, iconos e imágenes base. Mantener avisos y licencias originales; por ejemplo dependencias con licencias MIT/Apache, SIL OFL cuando corresponda y software con otras condiciones compatibles. Producir inventario SPDX/SBOM, `THIRD_PARTY_NOTICES.md` y referencias reproducibles a fuentes de cada imagen. Cargo usa expresiones SPDX. [Cargo manifest](https://doc.rust-lang.org/cargo/reference/manifest.html).
- Antes de abrir el repositorio verificar también historial completo, artefactos y rutas: secretos, copias de Vault, bases de datos, datos de pruebas reales, URLs privadas y claves de firma. Usar fixtures sintéticos, contexto Docker con allowlist, exclusión de volúmenes y credenciales, escaneo de secretos en CI localmente y revisión de archivos empaquetados. Si hay un secreto histórico, revocarlo y remediar la publicación de forma explícita.
- Mantener releases verificables, checksum y fuentes asociadas con versión, arquitectura, dependencias y migraciones. Sin crear cuentas de facturación ni desplegar el VPS hasta que exista un servidor implementado y validado y el propietario proporcione acceso.

## 9. Criterios de aceptación

1. Actualización de un Vault local existente: abre normalmente, no genera ninguna solicitud de red, no toca los archivos por activar el modo Local. Configuración ausente equivale a Local.
2. Una instancia Docker recién instalada se empareja con cliente A; cliente B descarga y muestra notas, tareas, fechas, vínculos, alarmas compartidas, adjuntos, carpetas y papelera.
3. Con ambos offline se editan recursos distintos, se reinician y reconectan; los dos convergen al mismo conjunto y hash de recursos, incluidos archivos previos a la migración. En simultáneo, los conflictos conservan las tres versiones necesarias.
4. Completar una VTODO recurrente desde A modifica la ocurrencia correspondiente y su marcador Markdown según el comportamiento actual. B observa el mismo UID, serie, override y nota, sin duplicados ni completar toda la serie.
5. Cortar conectividad durante carga de bloque, commit, descarga, escritura local o aplicación de un grupo, matar el backend y volver a abrir; los reintentos no crean revisiones duplicadas ni dan por guardadas operaciones sin recibo.
6. Una clave incorrecta, contenido manipulado, URL falsa, token revocado o revisión antigua no modifica archivos locales ni expone datos en logs. Una inspección de DB/backup/imagen del servidor no encuentra texto, ruta de nota o nombre de archivo de un fixture sensible.
7. Mantener el servidor con el Compose parado y trabajar normalmente. Reanudar y sincronizar sin interacción adicional, salvo conflictos que necesiten decisión.
8. El icono de nube, botones y secciones se ajustan a Light/Dark de FlowNotes y no duplican acciones visuales. Estado, errores y cola se muestran con datos reales.
9. Docker restart mantiene datos; restauración validada recupera un Vault de prueba en otra instancia. El objetivo del piloto es p95 de sincronización menor de 5 segundos desde el commit confirmado hasta la actualización del otro cliente activo, por LAN o red de latencia moderada. Medir memoria, disco y tráfico reales con 1.000 notas, 500 VTODO/VEVENT y 100 MiB de adjuntos.
10. Imágenes y código reproducibles, avisos de terceros revisados, sin datos del autor ni credenciales empaquetados. Documentación suficiente para replicar la instalación personal.
