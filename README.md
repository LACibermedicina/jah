# JAH — Jogos e Altas Habilidades

App de **triagem** (não diagnóstico) para crianças de cerca de 9 anos: missões em forma de jogo para a criança, questionário para família e escola e um relatório para levar a um profissional. Página única (`public/index.html`) servida por um pequeno servidor Node (`server/`), sem banco de dados: as respostas ficam só no navegador de quem usa.

## IA (a mesma do APPET)

No relatório, o botão **Explicar com IA** envia o relatório (sem nome da criança) para `/api/explicar`, que usa o mesmo `ai.js` do APPET: mesmos provedores, mesma ordem (`AI_ORDER`) e as mesmas chaves. As chaves ficam só na VPS:

- `/etc/m3d/comum.env` (administrado com `m3d-env`, igual em todos os apps m3d.pro) — prevalece;
- se faltar alguma, o instalador copia **só as chaves de IA** de `/opt/appet/server/.env` para `/opt/jah/jah.env`.

O JAH desliga o provedor anônimo e gratuito (`AI_POLLINATIONS_ANON=false`) porque recebe dados de crianças, limita a 12 explicações por IP por hora (`AI_LIMIT_HOUR`) e não grava o conteúdo dos relatórios. Sem nenhuma chave, o app funciona normalmente, sem o botão.

Endereço: **https://jah.m3d.pro**

## Conta única m3d.pro

Entrar por **código no e-mail** (SMTP comum de `/etc/m3d/comum.env`), **Google** ou **Microsoft**. Cada conta guarda várias crianças (apelido, ano, respostas) em `server/data/jah.json`, com backup diário em `/opt/jah-backups` (14 dias).

A sessão é um cookie assinado no domínio `.m3d.pro`, válido em todos os apps que tiverem o mesmo `M3D_SSO_SECRET` em `/etc/m3d/conta.env` (o instalador cria). Formato, para outros apps lerem: `v1.<base64url(JSON)>.<base64url(HMAC-SHA256 de "v1.<base64url(JSON)>")>`, com `JSON = {t:"conta", e:email, n:nome, iat, exp}` e nome do cookie `m3d_conta`. Os dados das crianças ficam só no JAH.

Para ligar Google e Microsoft, na VPS:

```bash
m3d-conta ajuda google        # passo a passo no Google Cloud
m3d-conta ajuda microsoft     # passo a passo no Microsoft Entra
m3d-conta                     # o que já está configurado
```

Política de privacidade: [`public/privacidade.html`](public/privacidade.html).

## Instalar na VPS (uma linha)

No terminal da VPS, como root:

```bash
curl -fsSL https://raw.githubusercontent.com/LACibermedicina/jah/main/deploy/autoconfigurar.sh | bash
```

Baixa o código em `/opt/jah`, instala tudo (Node, porta livre acima de 1000, serviço `jah`, IA igual à do APPET, proxy reverso `jah.m3d.pro` e HTTPS) e liga a **atualização automática**: a cada 10 minutos a VPS confere o GitHub e se atualiza sozinha quando houver mudança. Não precisa de chave SSH no GitHub. Opções: `EMAIL=voce@exemplo.com` (certificado), `SEM_AUTO=1` (sem atualização automática), antes do `bash`.

## Como é publicado

Mesmo modelo do APPET. A cada push na `main` que mude `public/`, `deploy/` ou o workflow, o GitHub Actions ([`deploy.yml`](.github/workflows/deploy.yml)):

1. copia `public/`, `server/` e `deploy/` para `/opt/jah` na VPS;
2. roda [`deploy/vps-preparar.sh`](deploy/vps-preparar.sh), que na 1ª vez escolhe uma porta livre acima de 1000 (a partir de 3200, gravada em `/opt/jah/jah.env`), instala Node.js 20 se faltar, cria o serviço `jah` só em `127.0.0.1`, configura o proxy reverso `jah.m3d.pro` (nginx ou Caddy) e o HTTPS;
3. confere se o app responde.

Para publicar à mão: **Actions → Publicar na VPS → Run workflow**.

## Alternativa: publicar pelo GitHub Actions (com chave SSH)

1. **DNS:** registro **A** `jah` → `159.223.22.82` no domínio `m3d.pro`.
2. **Segredo `VPS_SSH_KEY`:** em *Settings → Secrets and variables → Actions → New repository secret*, cole a mesma chave privada usada no APPET.
3. Rode o workflow (Actions → Publicar na VPS → Run workflow).

## Na VPS

```bash
systemctl status jah
journalctl -u jah -f
cat /opt/jah/jah.env      # porta interna e opções
m3d-env                   # chaves comuns (mascaradas)
curl -s localhost:$(grep ^PORT= /opt/jah/jah.env | cut -d= -f2)/api/health
```
