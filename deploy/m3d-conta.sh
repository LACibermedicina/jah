#!/usr/bin/env bash
# Conta única m3d.pro: /etc/m3d/conta.env, comum a todos os apps que usam o mesmo login.
#   m3d-conta                      mostra as chaves (mascaradas) e os apps que usam o arquivo
#   m3d-conta definir CHAVE        grava uma chave (pede o valor sem mostrar)
#   m3d-conta ajuda google|microsoft   passo a passo para criar o login
#   m3d-conta aplicar              reinicia os apps que usam o arquivo
set -euo pipefail
[ "$(id -u)" -eq 0 ] || exec sudo bash "$0" "$@"
F=/etc/m3d/conta.env
PERMITIDAS=" M3D_SSO_SECRET COOKIE_DOMAIN SESSAO_DIAS GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET MICROSOFT_CLIENT_ID MICROSOFT_CLIENT_SECRET "
mkdir -p /etc/m3d; touch "$F"; chmod 600 "$F"
apps(){ grep -l "/etc/m3d/conta.env" /etc/systemd/system/*.service 2>/dev/null | xargs -r -n1 basename | sed 's/\.service$//'; }
case "${1:-}" in
  definir)
    k="${2:-}"; [[ "$PERMITIDAS" == *" $k "* ]] || { echo "Chave não permitida. Use uma destas:$PERMITIDAS"; exit 2; }
    read -rsp "Valor de $k: " v; echo; [ -n "$v" ] || { echo "Vazio, nada mudou."; exit 1; }
    { grep -vE "^$k=" "$F" || true; echo "$k=$v"; } > "$F.novo"; mv "$F.novo" "$F"; chmod 600 "$F"
    echo "Gravado. Rode: m3d-conta aplicar" ;;
  aplicar) for a in $(apps); do systemctl restart "$a" && echo "reiniciado: $a"; done ;;
  ajuda)
    URLS=""; for a in $(apps); do d="$(grep -h '^PUBLIC_URL=' /opt/$a/jah.env /opt/$a/server/.env /opt/$a/.env 2>/dev/null | head -1 | cut -d= -f2-)"; [ -n "$d" ] && URLS="$URLS\n   $d/api/auth/${2:-google}/retorno"; done
    case "${2:-}" in
      google) printf '%b\n' "Google (console.cloud.google.com > APIs e serviços):
 1. Tela de consentimento OAuth: tipo Externo, nome m3d.pro, e-mail de suporte, domínio m3d.pro; publique o app.
 2. Credenciais > Criar credenciais > ID do cliente OAuth > Aplicativo da Web.
 3. URIs de redirecionamento autorizados:${URLS:-\n   https://jah.m3d.pro/api/auth/google/retorno}
 4. m3d-conta definir GOOGLE_CLIENT_ID ; m3d-conta definir GOOGLE_CLIENT_SECRET ; m3d-conta aplicar" ;;
      microsoft) printf '%b\n' "Microsoft (entra.microsoft.com > Registros de aplicativo > Novo registro):
 1. Tipos de conta: contas em qualquer diretório organizacional e contas pessoais da Microsoft.
 2. URI de redirecionamento (Web):${URLS:-\n   https://jah.m3d.pro/api/auth/microsoft/retorno}
 3. Configuração de token > Adicionar declaração opcional > ID > marque email e xms_edov.
 4. Certificados e segredos > Novo segredo do cliente (copie o Valor).
 5. m3d-conta definir MICROSOFT_CLIENT_ID (ID do aplicativo) ; m3d-conta definir MICROSOFT_CLIENT_SECRET ; m3d-conta aplicar" ;;
      *) echo "Use: m3d-conta ajuda google  ou  m3d-conta ajuda microsoft" ;;
    esac ;;
  ""|listar)
    echo "Arquivo: $F"
    while IFS='=' read -r k v; do [ -n "$k" ] && [[ "$k" != \#* ]] && printf '  %-24s %s\n' "$k" "$( [ "$k" = COOKIE_DOMAIN ] && echo "$v" || echo "${v:0:4}…(${#v})" )"; done < "$F"
    echo "Apps que usam: $(apps | tr '\n' ' ')" ;;
  *) sed -n '2,7p' "$0"; exit 2 ;;
esac
