#!/usr/bin/env bash
# Instala ou atualiza o JAH (Jogos e Altas Habilidades) numa VPS Ubuntu/Debian, atrás de proxy reverso com HTTPS.
# Mesmo modelo do APPET. Uso (root ou sudo), na pasta do app (/opt/jah):
#   bash deploy/vps-preparar.sh --dominio jah.m3d.pro [--email voce@exemplo.com] [--porta 3200] [--env-comum /tmp/m3d-comum.env]
# É o que o GitHub Actions roda a cada push na main. Pode rodar quantas vezes quiser:
#   1. instala Node.js 20 se faltar;
#   2. escolhe uma porta livre acima de 1000 (só na 1ª vez; fica gravada em jah.env) e prende o app em 127.0.0.1;
#   3. usa a IA igual à do APPET: credenciais comuns em /etc/m3d/comum.env (m3d-env) e, se faltar alguma,
#      copia as chaves de IA de /opt/appet/server/.env para o jah.env (só as de IA, sem sobrescrever);
#   4. (re)inicia o serviço systemd "jah";
#   5. configura o proxy reverso do domínio (nginx existente, Caddy existente ou instala nginx) e o HTTPS;
#   6. confere se o app responde pela porta local e pelo domínio.
set -euo pipefail
if [ "$(id -u)" -ne 0 ]; then exec sudo -E bash "$0" "$@"; fi
cd "$(dirname "$0")/.."
APP_DIR="$(pwd)"
APP_USER="jah"
SVC="jah"

DOMINIO=""; EMAIL=""; PORTA_PEDIDA=""; ENV_COMUM=""
while [ $# -gt 0 ]; do
  case "$1" in
    --dominio) DOMINIO="${2:-}"; shift 2 ;;
    --email) EMAIL="${2:-}"; shift 2 ;;
    --porta) PORTA_PEDIDA="${2:-}"; shift 2 ;;
    --env-comum) ENV_COMUM="${2:-}"; shift 2 ;;
    -h|--help) sed -n '2,13p' "$0"; exit 0 ;;
    *) echo "Opção desconhecida: $1" >&2; exit 2 ;;
  esac
done
[ -n "$DOMINIO" ] || { echo "Informe --dominio (ex.: --dominio jah.m3d.pro)" >&2; exit 2; }
URL="https://$DOMINIO"

ok()  { printf '\033[32m✔\033[0m %s\n' "$*"; }
av()  { printf '\033[33m!\033[0m %s\n' "$*"; }
erro(){ printf '\033[31m✘\033[0m %s\n' "$*" >&2; }
titulo(){ printf '\n\033[1m== %s ==\033[0m\n' "$*"; }
export DEBIAN_FRONTEND=noninteractive
apt_instalar(){ command -v apt-get >/dev/null 2>&1 || { erro "Sem apt-get: instale manualmente: $*"; return 1; }; apt-get update -qq >/dev/null; apt-get install -y -qq "$@" >/dev/null; }

[ -f "$APP_DIR/public/index.html" ] && [ -f "$APP_DIR/server/src/server.js" ] || { erro "Faltam public/index.html ou server/ em $APP_DIR"; exit 1; }

# ---------- 0) DNS ----------
titulo "DNS de $DOMINIO"
command -v curl >/dev/null 2>&1 || apt_instalar curl ca-certificates
IP_VPS="$(curl -fsS4 --max-time 6 https://api.ipify.org 2>/dev/null || { hostname -I 2>/dev/null || true; } | awk '{print $1}')"
IP_DNS="$( { getent ahostsv4 "$DOMINIO" 2>/dev/null || true; } | awk 'NR==1{print $1}')"
DNS_OK=0
if [ -z "$IP_DNS" ]; then av "$DOMINIO ainda não resolve. Crie um registro A: $DOMINIO -> $IP_VPS (o HTTPS fica para a próxima execução)."
elif [ "$IP_DNS" != "$IP_VPS" ]; then av "$DOMINIO aponta para $IP_DNS, mas esta VPS é $IP_VPS (Cloudflare com proxy laranja também causa isso)."
else DNS_OK=1; ok "$DOMINIO -> $IP_VPS"; fi

# ---------- 1) Node.js e usuário ----------
titulo "Node.js"
command -v ss >/dev/null 2>&1 || apt_instalar iproute2
if ! command -v node >/dev/null 2>&1 || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 20 ]; then
  av "Instalando Node.js 20…"; curl -fsSL https://deb.nodesource.com/setup_20.x | bash - >/dev/null; apt_instalar nodejs
fi
ok "Node $(node -v)"
id "$APP_USER" >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin "$APP_USER"

# ---------- 2) porta (só escolhe na primeira vez) ----------
titulo "Porta"
ENVC="$APP_DIR/jah.env"
touch "$ENVC"
lerenv(){ { grep -E "^$1=" "$ENVC" 2>/dev/null || true; } | tail -1 | cut -d= -f2-; }
gravar(){ if grep -qE "^$1=" "$ENVC"; then sed -i "s|^$1=.*|$1=$2|" "$ENVC"; else echo "$1=$2" >> "$ENVC"; fi; }
ocupada(){ ss -ltnH 2>/dev/null | awk '{print $4}' | grep -qE "[:.]$1\$"; }
livre_a_partir(){ local p="$1"; while ocupada "$p"; do p=$((p+1)); done; echo "$p"; }
if [ -z "$(lerenv PORT)" ]; then
  if [ -n "$PORTA_PEDIDA" ]; then
    [ "$PORTA_PEDIDA" -gt 1000 ] 2>/dev/null || { erro "--porta deve ser maior que 1000"; exit 2; }
    ocupada "$PORTA_PEDIDA" && { erro "A porta $PORTA_PEDIDA já está em uso."; exit 1; }
    gravar PORT "$PORTA_PEDIDA"
  else gravar PORT "$(livre_a_partir 3200)"; fi
fi
PORTA="$(lerenv PORT)"
gravar HOST "127.0.0.1"
gravar PUBLIC_URL "$URL"
# o JAH recebe dados de crianças: sem o provedor de IA anônimo e gratuito (Pollinations sem chave)
grep -qE '^AI_POLLINATIONS_ANON=' "$ENVC" || echo "AI_POLLINATIONS_ANON=false" >> "$ENVC"
chmod 600 "$ENVC"
ok "Porta interna: $PORTA (somente 127.0.0.1)"

# ---------- IA igual à do APPET ----------
titulo "IA (mesmas chaves do APPET)"
install -m 755 "$APP_DIR/deploy/m3d-env.sh" /usr/local/bin/m3d-env
if [ -n "$ENV_COMUM" ] && [ -f "$ENV_COMUM" ]; then /usr/local/bin/m3d-env carregar "$ENV_COMUM" >/dev/null && ok "Credenciais comuns atualizadas (segredo M3D_ENV_COMUM)"; rm -f "$ENV_COMUM"; fi
CHAVES_IA="ANTHROPIC_API_KEY ANTHROPIC_MODEL CLAUDE_MODEL GEMINI_API_KEY GOOGLE_API_KEY GEMINI_MODEL GEMINI_FALLBACK_MODELS OPENAI_API_KEY OPENAI_BASE_URL OPENAI_MODEL OPENAI_ALT_API_KEY OPENAI_ALT_BASE_URL OPENAI_ALT_MODEL POLLINATIONS_API_KEY POLLINATIONS_BASE_URL POLLINATIONS_MODEL AI_ORDER AI_PROVIDER_ORDER AI_TIMEOUT_MS"
APPET_ENV="${APPET_ENV:-/opt/appet/server/.env}"
copiadas=0
if [ -f "$APPET_ENV" ]; then
  for k in $CHAVES_IA; do
    v="$( { grep -E "^$k=" "$APPET_ENV" || true; } | tail -1 | cut -d= -f2- | tr -d '\r')"
    if [ -n "$v" ] && [ -z "$(lerenv "$k")" ]; then printf '%s=%s\n' "$k" "$v" >> "$ENVC"; copiadas=$((copiadas+1)); fi
  done
fi
chmod 600 "$ENVC"
NCOMUM="$( { grep -cE '^(ANTHROPIC|GEMINI|GOOGLE|OPENAI|POLLINATIONS)_[A-Z_]*=.' /etc/m3d/comum.env 2>/dev/null || true; } )"
ok "Comuns de IA em /etc/m3d/comum.env: ${NCOMUM:-0} (prevalecem) · copiadas do APPET para jah.env: $copiadas"
[ "${NCOMUM:-0}" -gt 0 ] || [ -n "$(lerenv ANTHROPIC_API_KEY)$(lerenv GEMINI_API_KEY)$(lerenv OPENAI_API_KEY)$(lerenv POLLINATIONS_API_KEY)" ] \
  || av "Nenhuma chave de IA encontrada: o botão de explicação fica escondido. Configure com: m3d-env definir ANTHROPIC_API_KEY && m3d-env aplicar"

# ---------- conta única m3d.pro ----------
titulo "Conta única m3d.pro"
install -m 755 "$APP_DIR/deploy/m3d-conta.sh" /usr/local/bin/m3d-conta
mkdir -p /etc/m3d; chmod 755 /etc/m3d
CONTA_ENV=/etc/m3d/conta.env
touch "$CONTA_ENV"; chmod 600 "$CONTA_ENV"
if ! grep -qE '^M3D_SSO_SECRET=.{32,}' "$CONTA_ENV"; then
  sed -i '/^M3D_SSO_SECRET=/d' "$CONTA_ENV"; echo "M3D_SSO_SECRET=$(head -c 48 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 64)" >> "$CONTA_ENV"
  ok "Segredo da sessão criado (o mesmo deve ir para os outros apps que usarem a conta única)"
fi
BASE="$(echo "$DOMINIO" | awk -F. 'NF>=2{print "."$(NF-1)"."$NF}')"
grep -qE '^COOKIE_DOMAIN=' "$CONTA_ENV" || echo "COOKIE_DOMAIN=$BASE" >> "$CONTA_ENV"
for k in GOOGLE MICROSOFT; do grep -qE "^${k}_CLIENT_ID=." "$CONTA_ENV" && ok "Entrar com ${k,,}: configurado" || av "Entrar com ${k,,}: falta configurar (m3d-conta ajuda ${k,,})"; done

# ---------- 3) dependências e serviço ----------
titulo "Serviço"
chown -R root:root "$APP_DIR"; chmod -R a+rX "$APP_DIR/public" "$APP_DIR/server"; chmod 600 "$ENVC"
( cd "$APP_DIR/server" && npm install --omit=dev --no-audit --no-fund --ignore-scripts --loglevel=error >/dev/null ) && ok "Dependências instaladas" || { erro "npm install falhou"; exit 1; }
chmod -R a+rX "$APP_DIR/server/node_modules"
mkdir -p "$APP_DIR/server/data"; chown -R "$APP_USER:$APP_USER" "$APP_DIR/server/data"; chmod 700 "$APP_DIR/server/data"
sed -e "s#__DIR__#$APP_DIR#g" -e "s#__USER__#$APP_USER#g" "$APP_DIR/deploy/jah.service" > /etc/systemd/system/$SVC.service
systemctl daemon-reload
systemctl enable $SVC >/dev/null 2>&1
systemctl restart $SVC
sleep 2
systemctl is-active --quiet $SVC && ok "Serviço $SVC ativo" || { erro "O serviço não subiu: journalctl -u $SVC -n 50"; journalctl -u $SVC -n 30 --no-pager || true; exit 1; }

# ---------- 4) proxy reverso + HTTPS ----------
titulo "Proxy reverso $DOMINIO -> 127.0.0.1:$PORTA"
ativo(){ systemctl is-active --quiet "$1" 2>/dev/null; }
dono_porta(){ ss -ltnpH "( sport = :$1 )" 2>/dev/null | grep -o 'users:(("[^"]*' | head -1 | cut -d'"' -f2; }
MODO=""
if ativo nginx; then MODO=nginx
elif ativo caddy; then MODO=caddy
else
  D80="$(dono_porta 80)"; D443="$(dono_porta 443)"
  if [ -n "$D80$D443" ]; then
    erro "As portas 80/443 estão com outro programa (${D80:-?}/${D443:-?}), que não é nginx nem Caddy."
    echo "   Configure nele: $DOMINIO -> http://127.0.0.1:$PORTA"; exit 1
  fi
  av "Nenhum proxy encontrado: instalando o nginx…"; apt_instalar nginx; systemctl enable --now nginx >/dev/null 2>&1; MODO=nginx
fi
if [ "$MODO" = nginx ]; then
  if [ -d /etc/nginx/sites-available ]; then CONF="/etc/nginx/sites-available/$DOMINIO.conf"; LINK="/etc/nginx/sites-enabled/$DOMINIO.conf"
  else CONF="/etc/nginx/conf.d/$DOMINIO.conf"; LINK=""; fi
  CERT="/etc/letsencrypt/live/$DOMINIO"
  bloco_proxy="    location / {
        proxy_pass http://127.0.0.1:$PORTA;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        add_header Cache-Control \"no-cache\" always;
        add_header X-Content-Type-Options nosniff always;
        add_header Referrer-Policy no-referrer always;
    }"
  escrever_conf(){
    {
      echo "# JAH — gerado por deploy/vps-preparar.sh (é regravado a cada atualização)"
      if [ -f "$CERT/fullchain.pem" ]; then
        echo "server { listen 80; listen [::]:80; server_name $DOMINIO;"
        echo "    location /.well-known/acme-challenge/ { root /var/www/html; }"
        echo "    location / { return 301 https://\$host\$request_uri; } }"
        echo "server { listen 443 ssl; listen [::]:443 ssl; http2 on; server_name $DOMINIO;"
        echo "    ssl_certificate $CERT/fullchain.pem; ssl_certificate_key $CERT/privkey.pem;"
        echo "    access_log /var/log/nginx/jah.access.log;"
        [ -f /etc/letsencrypt/options-ssl-nginx.conf ] && echo "    include /etc/letsencrypt/options-ssl-nginx.conf;"
        echo "$bloco_proxy"; echo "}"
      else
        echo "server { listen 80; listen [::]:80; server_name $DOMINIO;"
        echo "    location /.well-known/acme-challenge/ { root /var/www/html; }"
        echo "    access_log /var/log/nginx/jah.access.log;"
        echo "$bloco_proxy"; echo "}"
      fi
    } > "$CONF"
    [ -n "$LINK" ] && ln -sf "$CONF" "$LINK"
    if ! nginx -t >/dev/null 2>&1; then
      sed -i 's/listen 443 ssl; listen \[::\]:443 ssl; http2 on;/listen 443 ssl http2; listen [::]:443 ssl http2;/' "$CONF"
    fi
    nginx -t 2>&1 | tail -2; systemctl reload nginx
  }
  mkdir -p /var/www/html
  escrever_conf
  ok "nginx: $CONF"
  if [ ! -f "$CERT/fullchain.pem" ]; then
    if [ "$DNS_OK" -eq 1 ]; then
      command -v certbot >/dev/null 2>&1 || apt_instalar certbot
      if [ -n "$EMAIL" ]; then CB_MAIL=(-m "$EMAIL"); else CB_MAIL=(--register-unsafely-without-email); fi
      if certbot certonly --webroot -w /var/www/html -d "$DOMINIO" --non-interactive --agree-tos "${CB_MAIL[@]}" >/dev/null 2>&1; then
        escrever_conf; ok "HTTPS ativo (Let's Encrypt; renovação automática pelo certbot)"
      else av "Não consegui o certificado agora (o DNS propagou? a porta 80 está aberta?). Roda de novo no próximo push."; fi
    else av "Sem HTTPS por enquanto: o DNS de $DOMINIO ainda não aponta para esta VPS."; fi
  else ok "Certificado HTTPS já existente"; fi
  mkdir -p /etc/letsencrypt/renewal-hooks/deploy 2>/dev/null && printf '#!/bin/sh\nsystemctl reload nginx\n' > /etc/letsencrypt/renewal-hooks/deploy/recarregar-nginx.sh && chmod +x /etc/letsencrypt/renewal-hooks/deploy/recarregar-nginx.sh || true
else
  CF=/etc/caddy/Caddyfile; touch "$CF"
  sed -i '/# jah-inicio/,/# jah-fim/d' "$CF"
  printf '# jah-inicio (gerado por deploy/vps-preparar.sh)\n%s {\n    reverse_proxy 127.0.0.1:%s\n    header Cache-Control "no-cache"\n}\n# jah-fim\n' "$DOMINIO" "$PORTA" >> "$CF"
  caddy validate --config "$CF" --adapter caddyfile >/dev/null 2>&1 && systemctl reload caddy
  ok "Caddy: $DOMINIO -> 127.0.0.1:$PORTA (o Caddy cuida do HTTPS sozinho)"
fi
if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q "Status: active"; then ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null; ok "Firewall (ufw): 80 e 443 liberadas"; fi

# backup diário dos dados das crianças: 14 dias, fora da pasta do app
cat > /etc/cron.d/jah-backup <<CR
30 3 * * * root mkdir -p -m 700 /opt/jah-backups && [ -f $APP_DIR/server/data/jah.json ] && cp $APP_DIR/server/data/jah.json /opt/jah-backups/jah-\$(date +\%F).json && chmod 600 /opt/jah-backups/*.json && find /opt/jah-backups -name 'jah-*.json' -mtime +14 -delete
CR
chmod 644 /etc/cron.d/jah-backup
ok "Backup diário às 03:30 em /opt/jah-backups (14 dias)"

# Marco Civil (art. 15): registros de acesso por 6 meses
cat > /etc/logrotate.d/jah <<'LR'
/var/log/nginx/jah.access.log {
    daily
    rotate 190
    missingok
    notifempty
    compress
    delaycompress
    dateext
    sharedscripts
    postrotate
        [ -s /run/nginx.pid ] && kill -USR1 "$(cat /run/nginx.pid)" || true
    endscript
}
LR

# ---------- 5) conferência ----------
titulo "Conferência"
falhou=0
for i in $(seq 1 15); do curl -fsS --max-time 3 "http://127.0.0.1:$PORTA/" >/dev/null 2>&1 && break; sleep 1; done
curl -fsS --max-time 10 "http://127.0.0.1:$PORTA/" | grep -q "Jogos e Altas Habilidades" && ok "app responde em 127.0.0.1:$PORTA" || { erro "app não responde em 127.0.0.1:$PORTA"; falhou=1; }
SAUDE="$(curl -fsS --max-time 10 "http://127.0.0.1:$PORTA/api/health" 2>/dev/null || true)"
PROV="$(curl -fsS --max-time 10 "http://127.0.0.1:$PORTA/api/auth/provedores" 2>/dev/null || true)"
ok "Formas de entrar: ${PROV:-?}"
case "$SAUDE" in *'"ia":true'*) ok "IA disponível ($(journalctl -u $SVC -n 20 --no-pager 2>/dev/null | grep -o 'IA: .*' | tail -1))";; *) av "IA não configurada: o app funciona, sem o botão de explicação.";; esac
if curl -fsS --max-time 15 "$URL/" >/dev/null 2>&1; then ok "$URL no ar"
elif curl -fsS --max-time 15 -H "Host: $DOMINIO" "http://127.0.0.1/" >/dev/null 2>&1; then av "O proxy funciona, mas $URL ainda não abre de fora (DNS/HTTPS)."
else av "$URL ainda não responde."; fi
[ "$falhou" -eq 0 ] || exit 1
ok "Pronto: $URL"
