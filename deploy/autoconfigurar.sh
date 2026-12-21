#!/usr/bin/env bash
# Autoconfiguração do JAH (Jogos e Altas Habilidades) numa VPS Ubuntu/Debian. Uma linha só, como root:
#   curl -fsSL https://raw.githubusercontent.com/LACibermedicina/jah/main/deploy/autoconfigurar.sh | bash
# Opções por variável:  DOMINIO=jah.m3d.pro  EMAIL=voce@exemplo.com  JAH_DIR=/opt/jah  SEM_AUTO=1 (não liga a atualização automática)
# O que faz (pode rodar quantas vezes quiser):
#   1. baixa ou atualiza o código do GitHub em /opt/jah (mantém o jah.env com porta e chaves);
#   2. roda deploy/vps-preparar.sh: Node, porta livre > 1000, serviço "jah", IA igual à do APPET, proxy reverso e HTTPS;
#   3. liga a atualização automática: a cada 10 minutos a VPS confere o GitHub e, se houver mudança, se atualiza sozinha.
#      Assim não é preciso guardar chave SSH no GitHub.
# Uso interno do timer:  bash /opt/jah/deploy/autoconfigurar.sh --atualizar
set -euo pipefail
REPO="https://github.com/LACibermedicina/jah.git"
RAW="https://raw.githubusercontent.com/LACibermedicina/jah/main/deploy/autoconfigurar.sh"
DIR="${JAH_DIR:-/opt/jah}"
DOMINIO="${DOMINIO:-jah.m3d.pro}"
MODO="${1:-instalar}"

ok()  { printf '\033[32m✔\033[0m %s\n' "$*"; }
av()  { printf '\033[33m!\033[0m %s\n' "$*"; }
erro(){ printf '\033[31m✘\033[0m %s\n' "$*" >&2; }
titulo(){ printf '\n\033[1m== %s ==\033[0m\n' "$*"; }

# root: quando veio por "curl | bash", baixa para um arquivo e reexecuta com sudo
if [ "$(id -u)" -ne 0 ]; then
  command -v sudo >/dev/null 2>&1 || { erro "Rode como root (ou instale o sudo)."; exit 1; }
  T="$(mktemp)"; curl -fsSL "$RAW" -o "$T"
  exec sudo DOMINIO="$DOMINIO" EMAIL="${EMAIL:-}" JAH_DIR="$DIR" SEM_AUTO="${SEM_AUTO:-}" bash "$T" "$@"
fi

# roda de uma cópia: o "git reset" abaixo troca este arquivo, e o bash lê o script aos poucos
if [ -f "$0" ] && [ -z "${JAH_COPIA:-}" ]; then
  T="$(mktemp)"; cp "$0" "$T"; JAH_COPIA=1 exec bash "$T" "$@"
fi

export DEBIAN_FRONTEND=noninteractive
precisa=""; for c in git curl; do command -v "$c" >/dev/null 2>&1 || precisa="$precisa $c"; done
[ -z "$precisa" ] || { apt-get update -qq >/dev/null; apt-get install -y -qq $precisa ca-certificates >/dev/null; }
git config --global --add safe.directory "$DIR" 2>/dev/null || true

# ---------- 1) código ----------
baixar(){
  if [ -d "$DIR/.git" ]; then
    git -C "$DIR" fetch -q --depth 1 origin main
    if [ "$MODO" = "--atualizar" ] && [ "$(git -C "$DIR" rev-parse HEAD)" = "$(git -C "$DIR" rev-parse origin/main)" ]; then
      exit 0   # nada novo
    fi
    git -C "$DIR" reset -q --hard origin/main
  elif [ -d "$DIR" ] && [ -n "$(ls -A "$DIR" 2>/dev/null)" ]; then
    # pasta já existia (por exemplo, copiada pelo GitHub Actions): vira um clone, mantendo o jah.env
    T="$(mktemp -d)"; git clone -q --depth 1 "$REPO" "$T/jah"
    mv "$T/jah/.git" "$DIR/.git"; rm -rf "$T"
    git -C "$DIR" reset -q --hard origin/main
  else
    mkdir -p "$(dirname "$DIR")"; git clone -q --depth 1 "$REPO" "$DIR"
  fi
}

if [ "$MODO" = "--atualizar" ]; then
  baixar
  echo "$(date '+%F %T') atualizando para $(git -C "$DIR" log -1 --format='%h %s')"
  bash "$DIR/deploy/vps-preparar.sh" --dominio "$DOMINIO" ${EMAIL:+--email "$EMAIL"}
  exit 0
fi

titulo "Código do GitHub"
baixar
ok "$DIR na versão $(git -C "$DIR" log -1 --format='%h — %s')"

# ---------- 2) instalação ----------
bash "$DIR/deploy/vps-preparar.sh" --dominio "$DOMINIO" ${EMAIL:+--email "$EMAIL"}

# ---------- 3) atualização automática ----------
titulo "Atualização automática"
if [ -n "${SEM_AUTO:-}" ]; then
  av "Desligada (SEM_AUTO=1). Para atualizar: bash $DIR/deploy/autoconfigurar.sh"
else
  {
    echo "DOMINIO=$DOMINIO"; [ -n "${EMAIL:-}" ] && echo "EMAIL=$EMAIL"; echo "JAH_DIR=$DIR"
  } > /etc/jah-atualizar.env
  cat > /etc/systemd/system/jah-atualizar.service <<UNIT
[Unit]
Description=JAH: confere o GitHub e se atualiza se houver mudança
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
EnvironmentFile=/etc/jah-atualizar.env
ExecStart=/bin/bash $DIR/deploy/autoconfigurar.sh --atualizar
UNIT
  cat > /etc/systemd/system/jah-atualizar.timer <<UNIT
[Unit]
Description=JAH: atualização automática a cada 10 minutos

[Timer]
OnBootSec=3min
OnUnitActiveSec=10min
RandomizedDelaySec=60

[Install]
WantedBy=timers.target
UNIT
  systemctl daemon-reload
  systemctl enable --now jah-atualizar.timer >/dev/null 2>&1
  ok "Ligada: a VPS confere o GitHub a cada 10 minutos (journalctl -u jah-atualizar para ver)"
fi

titulo "Resumo"
echo "Endereço:   https://$DOMINIO"
echo "Serviço:    systemctl status jah   ·   journalctl -u jah -f"
echo "Atualizar:  bash $DIR/deploy/autoconfigurar.sh   (ou espere até 10 minutos depois de um push)"
