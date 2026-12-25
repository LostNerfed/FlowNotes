# Privacidad y funcionamiento local

**Local** es el modo inicial. Las notas Markdown, los eventos y tareas ICS, y sus adjuntos quedan en el Vault. El índice de búsqueda se mantiene en el equipo y FlowNotes no inicia conexiones de sincronización en este modo.

**Nube propia** conserva esa misma copia local. El cliente envía al servidor personal bloques y revisiones cifrados, con HTTPS fuera de loopback. El servidor puede observar dispositivos autorizados, volumen y tiempos de conexión. Las rutas y el contenido viajan dentro de sobres autenticados. El servicio no necesita un proveedor de cuentas.

Guarda la clave de recuperación fuera del servidor. La cuenta privada, administrada desde Docker, autoriza nuevos equipos igual que un código temporal. La clave de recuperación descifra los datos en el cliente. El servidor guarda el usuario y un hash Argon2id de la contraseña con sal aleatoria. Cada equipo vinculado guarda su propio token en el almacén seguro del sistema. Un token revocado deja de conceder acceso al servidor. La rotación de la clave exige una nueva instancia o generación desde un equipo confiable. Las copias previamente descargadas se gestionan en cada equipo.

Al configurar el acceso con contraseña en el equipo original, la cuenta anterior se reemplaza con una cuenta OPAQUE. El cliente envía únicamente los mensajes del protocolo y una copia cifrada de la clave del espacio. Un equipo nuevo obtiene localmente la clave que abre esa copia al iniciar sesión. Conserva la clave de recuperación para recuperar el espacio mediante un código temporal.

El directorio de datos de aplicación conserva el diario, las versiones de conflicto y las copias necesarias para reintentar. El Vault y sus respaldos ZIP locales son legibles en el equipo. Protege ese disco y respalda la clave por separado. El respaldo del servidor conserva los contenidos cifrados.

Editar sin red funciona en ambos modos. En Nube propia, el estado avisa de los cambios pendientes y reintenta cuando el servidor vuelve a responder. Las dos versiones de una edición simultánea permanecen disponibles al resolver un conflicto.

Consulta [qué se replica y qué queda en el dispositivo](../superpowers/specs/2026-12-23-flownotes-self-hosted-sync-design.md#3-datos-replicados-y-compatibilidad).
