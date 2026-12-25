# Instalar tu nube propia

FlowNotes conserva todos tus archivos localmente. **Nube propia** es un servidor opcional cifrado de extremo a extremo para sincronizar tus notas entre computadoras (Mac y Windows). La imagen oficial precompilada está publicada en GitHub Container Registry (`ghcr.io/lostnerfed/flownotes-sync:latest`), así que no tienes que subir ningún ZIP ni compilar nada en tu servidor.

## Instalación rápida en un VPS (Debian o Ubuntu)

1. Conéctate a tu VPS por SSH (Terminal en Mac, PowerShell en Windows o la consola web de tu proveedor):

   ```sh
   ssh USUARIO@IP_DEL_VPS
   ```

2. Ejecuta **un solo comando**:

   - **Sin dominio propio (Tailscale Funnel gratuito — recomendado):**

     ```sh
     curl -fsSL https://raw.githubusercontent.com/LostNerfed/FlowNotes/main/deploy/install.sh | sudo bash -s -- --funnel
     ```

   - **Con dominio propio** *(crea antes un registro DNS A/AAAA hacia tu VPS y permite puertos 80 y 443)*:

     ```sh
     curl -fsSL https://raw.githubusercontent.com/LostNerfed/FlowNotes/main/deploy/install.sh | sudo bash -s -- --domain notas.tudominio.com
     ```

El script instala Docker si hace falta, descarga la imagen oficial, levanta HTTPS automático e imprime en pantalla:
- **Dirección HTTPS**
- **Código temporal** (caduca en 15 minutos y sirve una sola vez)

3. En **FlowNotes → Ajustes → Nube propia**, pega esa dirección y código, guarda tu clave de recuperación y pulsa iniciar sincronización.

## Conectar una segunda computadora

1. En el primer equipo (ya sincronizado), abre **Ajustes → Nube propia → Administrar conexión → Configurar acceso con contraseña** y define tu usuario y contraseña (o genera un código temporal).
2. En el otro equipo, pulsa **Abrir desde Nube propia**, escribe la misma dirección HTTPS e inicia sesión.

## Comandos útiles (en el VPS)

Todos los archivos quedan en `/opt/flownotes-sync`:

```sh
# Ver estado
sudo docker compose --project-directory /opt/flownotes-sync ps

# Generar otro código temporal
sudo docker compose --project-directory /opt/flownotes-sync exec -T sync flownotes-sync admin pair

# Actualizar a la última versión
sudo docker compose --project-directory /opt/flownotes-sync pull && sudo docker compose --project-directory /opt/flownotes-sync up -d --wait
```

## Prueba local sin VPS

Desde la raíz del repositorio:

```sh
docker compose -f deploy/compose.dev.yml up -d --build
docker compose -f deploy/compose.dev.yml exec sync flownotes-sync admin pair --initial
```

Usa `http://127.0.0.1:18080` en el mismo equipo. FlowNotes exige HTTPS para cualquier dirección remota.

Consulta [Copias de seguridad y recuperación](recovery.md) para respaldar el volumen de datos del servidor.
