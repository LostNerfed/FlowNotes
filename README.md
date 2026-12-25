# FlowNotes

<img src="src-tauri/icons/brand/128x128.png" alt="Logo de FlowNotes" width="64" height="64">

Notas Markdown, calendario y tareas en una sola aplicación de escritorio. Disponibilidad offline y online con sincronización automatica. Se espera tener integreaciones automaticas con servicios de google y microsoft a futuro. 

## Descargar

[Abre GitHub Releases](https://github.com/LostNerfed/FlowNotes/releases/latest) y elige el instalador de tu equipo.

- **macOS con Apple Silicon** · Abre el DMG e instala.
- **Windows x64** · Descarga y ejecuta el archivo `_Windows_x64_setup.exe`. [Instalación y comandos de PowerShell](docs/windows.md)

En el primer inicio, elige la carpeta de tu espacio de trabajo o usa la predeterminada. El modo **Local** está activo desde el inicio y funciona sin cuenta.

## Sincronizar con tu propio servidor

1. En FlowNotes, abre **Ajustes → Nube propia → Configurar servidor con Docker**.
2. Guarda el ZIP del servidor y sigue la guía de **Tailscale Funnel** o **Dominio propio**. Cada bloque indica en qué terminal se ejecuta.
3. Genera el código inicial en Docker y pega la dirección HTTPS y el código en FlowNotes.
4. Guarda tu clave de recuperación. Tras sincronizar el primer equipo, ve a **Administrar conexión** para configurar tu usuario y contraseña o generar códigos para otros equipos.

Cada instancia tiene su propia dirección y su propio volumen Docker. El cliente cifra las notas antes de enviarlas. Los equipos conservan su copia local y vuelven a sincronizar cuando recuperan la conexión.

- [Instalar FlowNotes Sync paso a paso](docs/self-hosted/install.md)
- [Respaldar y recuperar una instancia](docs/self-hosted/recovery.md)
- [Datos, claves y privacidad](docs/self-hosted/privacy.md)
- [Protocolo de sincronización V1](docs/self-hosted/protocol-v1.md)

## Respaldos locales

Abre **Respaldos** en la barra lateral para crear una copia, restaurarla o eliminar un ZIP. La eliminación pide confirmación sobre el archivo elegido. En **Ajustes → Respaldos locales** puedes cambiar la carpeta y el período de conservación.

## Desarrollo

Instala Node.js 24, Rust estable y los [requisitos de Tauri](https://v2.tauri.app/start/prerequisites/) para tu sistema.

```sh
npm ci
npm run tauri dev
npm test
npm run build
cargo test --locked --manifest-path src-tauri/Cargo.toml
cargo test --locked --manifest-path server/Cargo.toml
```

Para generar un instalador general, compila con `VITE_FLOWNOTES_SYNC_SERVER_URL` vacío. Usa `npm run tauri -- build --bundles dmg` en macOS o sigue los [pasos de compilación para Windows x64](docs/windows.md#compilar-el-instalador-de-windows). El instalador público pide la dirección del servidor cuando se activa Nube propia.

## Avisos de terceros

Consulta [los avisos de las dependencias](THIRD_PARTY_NOTICES.md) para distribuir la aplicación o el contenedor.
