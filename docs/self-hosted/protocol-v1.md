# Protocolo de sincronización V1

El código de referencia está en `crates/sync-protocol`. El servidor almacena contenido cifrado y una cadena de revisiones confirmadas. No dispone de la clave de recuperación.

## Transporte HTTP

Usa HTTPS salvo las pruebas de desarrollo en loopback. El cliente comprueba que protocolo, identidad de instancia, Vault y generación coinciden con los datos de su perfil. Las peticiones privadas incluyen `Authorization: Bearer TOKEN` y `X-FlowNotes-Generation: GENERATION`. El cliente recibe un token individual al usar un código de emparejamiento de un solo uso o iniciar sesión con la cuenta del servidor.

| Método y ruta | Formato |
| --- | --- |
| GET /healthz | 204 |
| GET /v1/info | ServerInfo público |
| POST /v1/pair | PairRequest { code }, devuelve PairResponse |
| POST /v1/login | LoginRequest { username, password }, devuelve PairResponse |
| GET /v1/head | Head o 304 si coincide If-None-Match |
| GET /v1/commits?after=0&limit=100 | Array de CommitRecord ordenado por revisión |
| POST /v1/commits | PutCommit, devuelve CommitAck |
| PUT /v1/blobs/{blobId} | bytes cifrados, responde 204 |
| GET /v1/blobs/{blobId} | bytes cifrados |
| GET /v1/usage | Usage |
| GET /v1/devices | Array de DeviceInfo |

La estructura y nombres exactos de campos JSON camelCase se encuentran en `wire.rs`. Los identificadores aleatorios son 16 bytes representados como hex minúscula; SHA-256 son 32 bytes en hex minúscula. Los códigos temporales y tokens de dispositivo se representan mediante 32 bytes aleatorios en base64url sin relleno. El hash inicial de la cadena es 64 ceros.

`ServerInfo.accountEnabled` anuncia la disponibilidad del inicio de sesión después de la carga inicial. El campo puede faltar en servidores anteriores. El servidor limita los intentos de inicio de sesión por separado del emparejamiento. Las respuestas con tokens llevan `Cache-Control: no-store`. El servidor de recuperación solo admite códigos temporales.

La respuesta JSON de error usa `{ "code": "stale_head" }` u otro código de `SyncErrorCode`. Un envío idempotente con mismo operationId y contenido autenticado devuelve su ACK original. Una cabeza distinta a la base especificada da 409 y el cliente debe descargar las revisiones nuevas.

## Criptografía

La clave maestra del Vault es de 32 bytes generados por CSPRNG. La clave de recuperación se representa como `FN1-` seguido de los bytes de clave y cuatro bytes de checksum SHA-256 con prefijo `FlowNotes recovery code v1`, en base64url sin relleno.

HKDF-SHA256 usa el identificador del Vault como salt y etiquetas de dominio separadas para contenido, manifiesto y commit. El contexto incluye la generación. Cifrado con XChaCha20-Poly1305 y nonce aleatorio nuevo de 24 bytes en cada cifrado.

Cada bloque contiene un byte de versión 1, seguido de nonce de 24 bytes y ciphertext AEAD con tag de 16 bytes. El ID de bloque es SHA-256 de toda esa secuencia. El texto en claro por bloque no supera 1 MiB. Cada commit contiene un cuerpo JSON cifrado en el mismo formato y codificado base64url sin relleno.

## AAD y hash canónico

Toda cadena se representa por longitud u64 big endian y bytes UTF-8. El AAD de Vault concatena campos en este orden:

1. La cadena `FlowNotes sync`.
2. Dominio `content-block`, `manifest-block` o `commit`.
3. Versión u32 big endian.
4. Vault ID.
5. Generación.

El AAD de commit añade device ID, operation ID, baseRevision u64 big endian, baseHash, byte sealInitialUpload (0 o 1), cantidad de blobIds u64 big endian y SHA-256 de la concatenación de los blob IDs con sus prefijos de longitud. Los IDs de bloque exteriores deben ser únicos y estar ordenados de forma lexicográfica.

El hash de commit es SHA-256 del AAD de commit seguido del envelope base64url precedido por la longitud u64 big endian. El cliente verifica hash, AEAD, cadena de revisiones y referencias antes de aplicar cambios. Pruebas de vectores en `crates/sync-protocol/tests/vectors.rs`.

`DELETE /v1/devices/current` revoca únicamente la credencial que autentica la petición. El propietario puede revocar desde la CLI si el equipo se desconectó sin red.
