# Componentes de terceros

Cada dependencia conserva las condiciones y avisos de su autor.

| Componente | Distribución | Licencia declarada |
|---|---|---|
| React, Zustand y TipTap | Aplicación de escritorio | MIT |
| Lucide | Iconos | ISC |
| Inter mediante Fontsource | Fuente incluida localmente | SIL Open Font License 1.1 |
| Tauri | Aplicación de escritorio | MIT o Apache-2.0 |
| Axum, Tokio y rustls | Servidor y transporte | Consultar la licencia de cada crate |
| SQLite | Biblioteca integrada mediante rusqlite | Dominio público para SQLite. Aplican las licencias de los crates de enlace. |
| Caddy | Contenedor proxy distribuido por Caddy | Apache-2.0 |
| Debian | Base del contenedor | Licencias por paquete en `/usr/share/doc` |

Los lockfiles fijan las versiones de las dependencias Rust y JavaScript. Al publicar binarios o imágenes, acompaña cada artefacto de un inventario de esas versiones y los avisos de las dependencias incorporadas, incluidas las transitivas y los paquetes del sistema.
