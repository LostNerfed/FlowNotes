# Copias de seguridad y recuperación

El volumen contiene la base SQLite con revisiones y bloques cifrados. Conserva un respaldo de esa base en otra ubicación y guarda la clave de recuperación por separado.

## Generar una copia coherente

Desde `deploy/` con los contenedores en ejecución:

```sh
docker compose exec sync flownotes-sync admin backup --output /data/backup-01.sqlite3
docker compose exec sync flownotes-sync admin verify-backup /data/backup-01.sqlite3
docker compose cp sync:/data/backup-01.sqlite3 ./backup-01.sqlite3
```

Cada copia utiliza la API de backup de SQLite durante el servicio, verifica la integridad, las referencias y la cadena de revisiones. El archivo de destino debe ser nuevo. Transfiere el respaldo a una ubicación cifrada y de confianza. Elimina la copia intermedia del volumen cuando hayas comprobado el respaldo externo.

## Recuperación de una versión anterior

Prepara una instancia nueva y vacía, con su propio volumen y dominio. Conserva la instancia y todas las copias existentes hasta comprobar que la recuperación funciona.

Detén el servicio de sincronización de la instancia temporal antes de restaurar. Ejecuta la CLI de recuperación con la copia montada de solo lectura y un volumen de datos vacío.

```sh
docker volume create flownotes-recovery-data
docker run --rm \
  -v flownotes-recovery-data:/data \
  -v "$(pwd)/backup-01.sqlite3:/restore.sqlite3:ro" \
  flownotes-sync:0.1.0 flownotes-sync admin restore --source /restore.sqlite3 --recovery-only
```

Usa ese volumen como `sync-data` externo en la composición temporal, con un nombre de proyecto y dominio distintos. Arranca el servidor, genera un código nuevo con `admin pair` y utiliza la clave original para descargar el Vault a un directorio local vacío. Solo se permiten descargas. La identidad de servidor es nueva, se revocan todos los tokens anteriores y los contenidos mantienen su generación criptográfica original.

Tras validar el Vault local recuperado y su índice, activa una instancia de sincronización nueva y vincula los otros dispositivos al nuevo servidor con una clave nueva. Conserva la instancia anterior en pausa o desconéctala después de verificar la convergencia. Evita regresar un escritorio a una revisión inferior de su servidor original.

## Cambios locales al desvincular un equipo

Al volver a Local, el Vault conserva sus archivos. El diario y las versiones en conflicto quedan en un directorio con sufijo `-archive-` dentro de `sync` en los datos privados de la aplicación. Conserva ese directorio si necesitas recuperar una versión. Los objetos de `sync-content` se identifican por su hash. El campo `json` de `sync_state` dentro de `sync.db` conserva las rutas y hashes para identificarlos. Los borradores rechazados debido a una edición simultánea también se guardan en `editor-recovery`.
