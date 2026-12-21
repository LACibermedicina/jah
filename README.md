# JAH — Jogos e Altas Habilidades

App de **triagem** (não diagnóstico) para crianças de cerca de 9 anos: missões em forma de jogo para a criança, questionário para família e escola e um relatório para levar a um profissional. Página única (`public/index.html`), sem banco de dados: as respostas ficam só no navegador de quem usa.

Endereço: **https://jah.m3d.pro**

## Como é publicado

Mesmo modelo do APPET. A cada push na `main` que mude `public/`, `deploy/` ou o workflow, o GitHub Actions ([`deploy.yml`](.github/workflows/deploy.yml)):

1. copia `public/` e `deploy/` para `/opt/jah` na VPS;
2. roda [`deploy/vps-preparar.sh`](deploy/vps-preparar.sh), que na 1ª vez escolhe uma porta livre acima de 1000 (a partir de 3200, gravada em `/opt/jah/jah.env`), cria o serviço `jah` só em `127.0.0.1`, configura o proxy reverso `jah.m3d.pro` (nginx ou Caddy) e o HTTPS;
3. confere se o app responde.

Para publicar à mão: **Actions → Publicar na VPS → Run workflow**.

## Para ligar (uma vez)

1. **DNS:** registro **A** `jah` → `159.223.22.82` no domínio `m3d.pro`.
2. **Segredo `VPS_SSH_KEY`:** em *Settings → Secrets and variables → Actions → New repository secret*, cole a mesma chave privada usada no APPET.
3. Rode o workflow (Actions → Publicar na VPS → Run workflow).

## Na VPS

```bash
systemctl status jah
journalctl -u jah -f
cat /opt/jah/jah.env      # porta interna
```
