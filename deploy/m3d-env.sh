#!/usr/bin/env bash
# m3d-env — credenciais COMUNS a todos os apps m3d.pro na VPS (appet, clinigraph e os próximos).
# Arquivo: /etc/m3d/comum.env (só root). Cada app carrega o seu .env e DEPOIS o comum, que prevalece:
#   EnvironmentFile=<.env do app>
#   EnvironmentFile=-/etc/m3d/comum.env
# Assim, trocar uma chave aqui vale para todos os apps no próximo reinício (m3d-env aplicar).
# Este arquivo é idêntico em todos os repositórios (deploy/m3d-env.sh) e é instalado em /usr/local/bin/m3d-env.
#
#   m3d-env                       lista as chaves comuns (valores mascarados) e os apps que as usam
#   m3d-env definir CHAVE         pergunta o valor sem mostrar e grava (Enter vazio cancela)
#   m3d-env remover CHAVE         apaga a chave do arquivo comum
#   m3d-env importar ARQUIVO.env  copia do .env de um app as chaves comuns preenchidas (não sobrescreve as que já existem)
#   m3d-env carregar ARQUIVO.env  substitui o arquivo comum pelas chaves comuns do arquivo (usado pelo GitHub: segredo M3D_ENV_COMUM)
#   m3d-env aplicar               reinicia todos os apps que usam o arquivo comum
#   m3d-env chaves                mostra quais nomes podem ser comuns
set -euo pipefail
COMUM=/etc/m3d/comum.env
# Só credenciais compartilháveis. Ficam no .env de cada app: porta, endereço, banco, JWT, remetente (MAIL_FROM),
# segredo do webhook do Stripe (um por endereço), ordem da IA e opções de cada app.
PERMITIDAS=" ANTHROPIC_API_KEY ANTHROPIC_MODEL CLAUDE_MODEL GEMINI_API_KEY GOOGLE_API_KEY GEMINI_MODEL GEMINI_FALLBACK_MODELS
 OPENAI_API_KEY OPENAI_BASE_URL OPENAI_MODEL OPENAI_ALT_API_KEY OPENAI_ALT_BASE_URL OPENAI_ALT_MODEL
 POLLINATIONS_API_KEY POLLINATIONS_BASE_URL POLLINATIONS_MODEL
 AGORA_APP_ID AGORA_APP_CERTIFICATE AGORA_TOKEN_TTL
 SMTP_HOST SMTP_PORT SMTP_SECURE SMTP_USER SMTP_PASS
 STRIPE_SECRET_KEY STRIPE_PUBLISHABLE_KEY STRIPE_PMC_TEST STRIPE_PMC_LIVE MERCADOPAGO_ACCESS_TOKEN MERCADOPAGO_PUBLIC_KEY
 NCBI_API_KEY ADMIN_EMAILS "
PERMITIDAS=$(echo $PERMITIDAS)  # uma linha só
permitida(){ [[ " $PERMITIDAS " == *" $1 "* ]]; }

[ "$(id -u)" -eq 0 ] || exec sudo "$0" "$@"
install -d -m 700 /etc/m3d
[ -f "$COMUM" ] || { : > "$COMUM"; }
chown root:root "$COMUM"; chmod 600 "$COMUM"

ler(){ { grep -E "^$1=" "$COMUM" || true; } | tail -1 | cut -d= -f2-; }
gravar(){ local t; t=$(mktemp); grep -vE "^$1=" "$COMUM" > "$t" || true; printf '%s=%s\n' "$1" "$2" >> "$t"; cat "$t" > "$COMUM"; rm -f "$t"; }
apagar(){ local t; t=$(mktemp); grep -vE "^$1=" "$COMUM" > "$t" || true; cat "$t" > "$COMUM"; rm -f "$t"; }
mascara(){ local v=$1; [ ${#v} -le 8 ] && { echo "••••"; return; }; echo "${v:0:4}…${v: -4} (${#v} caracteres)"; }
apps(){ grep -l "/etc/m3d/comum.env" /etc/systemd/system/*.service 2>/dev/null | xargs -r -n1 basename | sed 's/\.service$//'; }
linhas_comuns(){ # filtra um .env: só chaves permitidas e preenchidas
  tr -d '\r' < "$1" | while IFS= read -r l; do
    [[ $l =~ ^([A-Z_][A-Z0-9_]*)=(.+)$ ]] || continue
    if permitida "${BASH_REMATCH[1]}"; then printf '%s\n' "$l"; fi
  done
}

case "${1:-listar}" in
  listar|"")
    echo "Arquivo comum: $COMUM"
    if [ -s "$COMUM" ]; then while IFS= read -r l; do [[ $l =~ ^([A-Z_][A-Z0-9_]*)=(.*)$ ]] && printf '  %-24s %s\n' "${BASH_REMATCH[1]}" "$(mascara "${BASH_REMATCH[2]}")"; done < "$COMUM"
    else echo "  (vazio)"; fi
    echo "Apps que usam: $(apps | tr '\n' ' ')"
    ;;
  chaves) echo "$PERMITIDAS" | tr ' ' '\n' ;;
  definir)
    k=${2:?uso: m3d-env definir CHAVE}
    permitida "$k" || { echo "✘ $k não é uma credencial comum (fica no .env do app). Veja: m3d-env chaves"; exit 1; }
    if [ $# -ge 3 ]; then v=$3; else read -r -s -p "Valor de $k (não aparece; Enter cancela): " v </dev/tty; echo; fi
    [ -n "$v" ] || { echo "Nada alterado."; exit 0; }
    gravar "$k" "$v"; echo "✔ $k gravado. Para valer nos apps: m3d-env aplicar"
    ;;
  remover) k=${2:?uso: m3d-env remover CHAVE}; apagar "$k"; echo "✔ $k removido. Para valer nos apps: m3d-env aplicar" ;;
  importar)
    arq=${2:?uso: m3d-env importar /opt/appet/server/.env}; [ -r "$arq" ] || { echo "✘ não consigo ler $arq"; exit 1; }
    n=0; while IFS= read -r l; do k=${l%%=*}; [ -n "$(ler "$k")" ] && continue; gravar "$k" "${l#*=}"; echo "  + $k"; n=$((n+1)); done < <(linhas_comuns "$arq")
    echo "✔ $n chaves importadas de $arq (as que já existiam no comum foram mantidas). Para valer nos apps: m3d-env aplicar"
    ;;
  carregar)
    arq=${2:?uso: m3d-env carregar ARQUIVO.env}; [ -r "$arq" ] || { echo "✘ não consigo ler $arq"; exit 1; }
    novo=$(linhas_comuns "$arq"); [ -n "$novo" ] || { echo "✘ nenhuma credencial comum em $arq; nada alterado."; exit 1; }
    cp -p "$COMUM" "$COMUM.anterior"; printf '%s\n' "$novo" > "$COMUM"; chmod 600 "$COMUM"
    echo "✔ Arquivo comum substituído ($(printf '%s\n' "$novo" | wc -l) chaves; o anterior ficou em $COMUM.anterior)"
    ;;
  aplicar)
    for a in $(apps); do systemctl restart "$a" && echo "✔ $a reiniciado" || echo "✘ $a não reiniciou: journalctl -u $a -n 30"; done
    ;;
  -h|--help|ajuda) sed -n '2,17p' "$0" | sed 's/^# \{0,1\}//' ;;
  *) echo "Comando desconhecido: $1 (veja: m3d-env ajuda)"; exit 2 ;;
esac
