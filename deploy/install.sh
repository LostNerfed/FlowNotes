#!/usr/bin/env bash
set -euo pipefail

INSTALL_DIR="/opt/flownotes-sync"
IMAGE="ghcr.io/lostnerfed/flownotes-sync:latest"
MODE=""
DOMAIN=""
DRY_RUN=0

usage() {
  cat <<'EOF'
Instalador de FlowNotes Sync (nube propia cifrada)

Uso:
  install.sh --funnel [--dir RUTA] [--image IMAGEN] [--dry-run]
  install.sh --domain notas.tudominio.com [--dir RUTA] [--image IMAGEN] [--dry-run]
EOF
}

sanitize_domain() {
  local raw="$1"
  raw="$(printf '%s' "$raw" | tr -d '[:space:]' | tr '[:upper:]' '[:lower:]')"
  raw="${raw#https://}"
  raw="${raw#http://}"
  raw="${raw%%/*}"
  raw="${raw%%:*}"
  if [[ -z "$raw" || ! "$raw" =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$ ]]; then
    echo "Error: dominio inválido: '$1'. Usa algo como notas.tudominio.com" >&2
    exit 1
  fi
  printf '%s' "$raw"
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --funnel)
      MODE="funnel"
      shift
      ;;
    --domain)
      if [[ $# -lt 2 ]]; then
        echo "Error: --domain requiere un nombre de dominio." >&2
        exit 1
      fi
      MODE="domain"
      DOMAIN="$(sanitize_domain "$2")"
      shift 2
      ;;
    --dir)
      if [[ $# -lt 2 ]]; then
        echo "Error: --dir requiere una ruta." >&2
        exit 1
      fi
      INSTALL_DIR="$2"
      shift 2
      ;;
    --image)
      if [[ $# -lt 2 ]]; then
        echo "Error: --image requiere un nombre de imagen." >&2
        exit 1
      fi
      IMAGE="$2"
      shift 2
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Opción desconocida: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

if [[ -z "$MODE" ]]; then
  if [[ ! -r /dev/tty ]]; then
    echo "Error: indica --funnel o --domain notas.tudominio.com" >&2
    exit 1
  fi
  echo "=== FlowNotes Sync ==="
  echo "1) Sin dominio (Tailscale Funnel — recomendado si no tienes dominio)"
  echo "2) Dominio propio (HTTPS automático con Caddy)"
  printf "Elige una opción [1/2]: " > /dev/tty
  read -r choice < /dev/tty
  case "$choice" in
    2)
      printf "Escribe tu dominio (ej. notas.tudominio.com): " > /dev/tty
      read -r raw_domain < /dev/tty
      MODE="domain"
      DOMAIN="$(sanitize_domain "$raw_domain")"
      ;;
    *)
      MODE="funnel"
      ;;
  esac
fi

if [[ "$DRY_RUN" -eq 0 && "$(id -u)" -ne 0 ]]; then
  echo "Error: ejecuta este script con sudo." >&2
  exit 1
fi

install_docker() {
  if command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
    return
  fi
  echo "-> Instalando Docker..."
  local tmp
  tmp="$(mktemp)"
  trap 'rm -f "$tmp"' RETURN
  curl -fsSL https://get.docker.com -o "$tmp"
  sh "$tmp"
  if command -v systemctl >/dev/null 2>&1; then
    systemctl enable --now docker >/dev/null 2>&1 || true
  fi
}

mkdir -p "$INSTALL_DIR"

QUOTA_BYTES="10737418240"
if [[ -f "$INSTALL_DIR/.env" ]]; then
  existing_quota="$(grep -E '^FLOWNOTES_QUOTA_BYTES=' "$INSTALL_DIR/.env" | tail -n 1 | cut -d= -f2- || true)"
  if [[ -n "$existing_quota" ]]; then
    QUOTA_BYTES="$existing_quota"
  fi
fi

if [[ "$MODE" == "funnel" ]]; then
  cat > "$INSTALL_DIR/.env" <<EOF
FLOWNOTES_SYNC_IMAGE=${IMAGE}
FLOWNOTES_QUOTA_BYTES=${QUOTA_BYTES}
EOF

  cat > "$INSTALL_DIR/compose.yml" <<'EOF'
services:
  sync:
    image: "${FLOWNOTES_SYNC_IMAGE:-ghcr.io/lostnerfed/flownotes-sync:latest}"
    restart: unless-stopped
    user: "10001:10001"
    read_only: true
    cap_drop: [ALL]
    security_opt: ["no-new-privileges:true"]
    tmpfs: ["/tmp:size=16m"]
    environment:
      FLOWNOTES_DATA_DIR: /data
      FLOWNOTES_LISTEN: 0.0.0.0:8080
      FLOWNOTES_QUOTA_BYTES: "${FLOWNOTES_QUOTA_BYTES:-10737418240}"
    volumes:
      - sync-data:/data
    ports:
      - "127.0.0.1:18080:8080"
    mem_limit: 256m
    healthcheck:
      test: ["CMD", "flownotes-sync", "healthcheck"]
      interval: 30s
      timeout: 5s
      retries: 3
    logging:
      driver: json-file
      options: {max-size: "5m", max-file: "3"}
volumes:
  sync-data: {}
EOF
  rm -f "$INSTALL_DIR/Caddyfile"
else
  cat > "$INSTALL_DIR/.env" <<EOF
FLOWNOTES_DOMAIN=${DOMAIN}
FLOWNOTES_SYNC_IMAGE=${IMAGE}
CADDY_IMAGE=caddy:2.10.2-alpine
FLOWNOTES_QUOTA_BYTES=${QUOTA_BYTES}
EOF

  cat > "$INSTALL_DIR/Caddyfile" <<'EOF'
{$FLOWNOTES_DOMAIN} {
    reverse_proxy sync:8080
}
EOF

  cat > "$INSTALL_DIR/compose.yml" <<'EOF'
services:
  sync:
    image: "${FLOWNOTES_SYNC_IMAGE:-ghcr.io/lostnerfed/flownotes-sync:latest}"
    restart: unless-stopped
    user: "10001:10001"
    read_only: true
    cap_drop: [ALL]
    security_opt: ["no-new-privileges:true"]
    tmpfs: ["/tmp:size=16m"]
    environment:
      FLOWNOTES_DATA_DIR: /data
      FLOWNOTES_LISTEN: 0.0.0.0:8080
      FLOWNOTES_QUOTA_BYTES: "${FLOWNOTES_QUOTA_BYTES:-10737418240}"
    volumes:
      - sync-data:/data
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
    image: "${CADDY_IMAGE:-caddy:2.10.2-alpine}"
    restart: unless-stopped
    environment:
      FLOWNOTES_DOMAIN: "${FLOWNOTES_DOMAIN:?Define un dominio HTTPS}"
    ports: ["80:80", "443:443"]
    mem_limit: 128m
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - caddy-data:/data
      - caddy-config:/config
    depends_on:
      sync:
        condition: service_healthy
    logging:
      driver: json-file
      options: {max-size: "5m", max-file: "3"}
volumes:
  sync-data: {}
  caddy-data: {}
  caddy-config: {}
EOF
fi

if [[ "$DRY_RUN" -eq 1 ]]; then
  echo "DRY_RUN OK: archivos creados en $INSTALL_DIR (modo=$MODE${DOMAIN:+, dominio=$DOMAIN})"
  if command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
    docker compose --project-directory "$INSTALL_DIR" config -q
    echo "DRY_RUN COMPOSE_VALID"
  fi
  exit 0
fi

install_docker

echo "-> Descargando e iniciando FlowNotes Sync en $INSTALL_DIR..."
docker compose --project-directory "$INSTALL_DIR" pull
docker compose --project-directory "$INSTALL_DIR" up -d --wait

SERVER_URL=""
if [[ "$MODE" == "domain" ]]; then
  SERVER_URL="https://${DOMAIN}"
else
  if ! command -v tailscale >/dev/null 2>&1; then
    echo "-> Instalando Tailscale..."
    ts_tmp="$(mktemp)"
    curl -fsSL https://tailscale.com/install.sh -o "$ts_tmp"
    sh "$ts_tmp"
    rm -f "$ts_tmp"
  fi
  if ! tailscale status >/dev/null 2>&1; then
    echo "-> Abre el enlace siguiente para vincular este servidor con tu cuenta gratuita de Tailscale:"
    tailscale up
  fi
  echo "-> Publicando dirección HTTPS con Tailscale Funnel..."
  tailscale funnel --bg --https=443 18080
  funnel_out="$(tailscale funnel status 2>/dev/null || true)"
  SERVER_URL="$(printf '%s\n' "$funnel_out" | grep -Eo 'https://[A-Za-z0-9.-]+\.ts\.net' | head -n 1 || true)"
  if [[ -z "$SERVER_URL" ]]; then
    ts_dns="$(tailscale status 2>/dev/null | awk 'NR==1{print $2}' || true)"
    if [[ "$ts_dns" == *.ts.net ]]; then
      SERVER_URL="https://${ts_dns}"
    fi
  fi
fi

PAIRING_CODE="$(docker compose --project-directory "$INSTALL_DIR" exec -T sync flownotes-sync admin pair --initial 2>/dev/null || true)"
if [[ -z "$PAIRING_CODE" ]]; then
  PAIRING_CODE="$(docker compose --project-directory "$INSTALL_DIR" exec -T sync flownotes-sync admin pair)"
fi

echo ""
echo "=============================================="
echo "  FlowNotes Sync está listo"
echo "=============================================="
if [[ -n "$SERVER_URL" ]]; then
  echo "Dirección HTTPS:   $SERVER_URL"
else
  echo "Dirección HTTPS:   Ejecuta 'sudo tailscale funnel status' para ver tu URL .ts.net"
fi
echo "Código temporal:   $PAIRING_CODE"
echo "Carpeta:           $INSTALL_DIR"
echo "=============================================="
echo "Pega esa dirección y código en FlowNotes → Ajustes → Nube propia."
echo "El código caduca en 15 minutos y sirve una sola vez."
