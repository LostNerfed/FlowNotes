# FlowNotes en Windows x64

## Instalar FlowNotes

1. Abre [GitHub Releases](https://github.com/LostNerfed/FlowNotes/releases/latest) y descarga el archivo que termina en `_Windows_x64_setup.exe`.
2. Abre el archivo desde Descargas y sigue el asistente de instalación. El instalador actual está pendiente de firma de editor. Puedes comprobar su SHA-256 en las notas de la versión.
3. Abre **FlowNotes** desde Inicio. Si vas a trabajar en modo local, elige una carpeta para tu espacio o usa la predeterminada.

Para comprobar el instalador desde PowerShell, ejecuta este comando en la carpeta donde lo guardaste y adapta el nombre a tu versión:

```powershell
Get-FileHash -Algorithm SHA256 -LiteralPath '.\FlowNotes_0.1.2_Windows_x64_setup.exe'
```

## Abrir el espacio que ya tienes en otro equipo

1. En el equipo que ya sincroniza, abre **Ajustes → Nube propia → Administrar conexión → Configurar acceso con contraseña** y configura tu usuario y contraseña si todavía falta ese paso.
2. En Windows, pulsa **Abrir desde Nube propia** en la primera pantalla. Si ya abriste un espacio local, ve a **Ajustes → Nube propia**.
3. Introduce la misma dirección **HTTPS** que usa el otro equipo y pulsa **Comprobar**.
4. Ingresa tu usuario y contraseña de FlowNotes y pulsa **Iniciar sesión y descargar**. Espera a que indique **Sincronizado**.

También puedes generar un código temporal desde **Administrar conexión** en el otro equipo. Si FlowNotes muestra el formulario de usuario, pulsa **Usar código temporal**. Pega el código y la clave de recuperación, selecciona una carpeta vacía y pulsa **Descargar espacio**.

Para abrir y sincronizar un espacio desde Windows, basta con FlowNotes y la conexión HTTPS al servidor.

## Instalar tu nube propia desde Windows

No hace falta subir ningún archivo ZIP ni instalar herramientas extra:

1. Abre **PowerShell** en Windows y conéctate a tu VPS (o usa la consola web de tu proveedor):

   ```powershell
   ssh.exe USUARIO@IP_DEL_VPS
   ```

2. Ya dentro del VPS, copia y ejecuta el único comando de instalación indicado en [Instalar tu nube propia](self-hosted/install.md) (o directo desde **Ajustes → Nube propia → Instalar servidor en 1 comando** en FlowNotes).
3. Pega en FlowNotes la dirección HTTPS y el código temporal que muestra la terminal.

## Compilar el instalador de Windows

Para generar tu propio `.exe`, instala Git, Node.js 24, Rust estable, WebView2 y Visual Studio Build Tools con la carga **Desarrollo para el escritorio con C++**. [Requisitos de Tauri para Windows](https://v2.tauri.app/start/prerequisites/#windows)

Ejecuta en PowerShell:

```powershell
git clone https://github.com/LostNerfed/FlowNotes.git
Set-Location -LiteralPath '.\FlowNotes'
rustup target add x86_64-pc-windows-msvc
npm.cmd ci
Remove-Item Env:VITE_FLOWNOTES_SYNC_SERVER_URL -ErrorAction SilentlyContinue
npm.cmd run tauri -- build --bundles nsis --target x86_64-pc-windows-msvc --ci
Get-ChildItem '.\src-tauri\target\x86_64-pc-windows-msvc\release\bundle\nsis\*-setup.exe'
```

El instalador de esa carpeta pide la dirección de cada servidor cuando el usuario activa Nube propia.
