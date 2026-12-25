// JAH — serve a página (public/index.html) e explica o relatório com a IA comum dos apps m3d.pro.
// Contas pela conta única m3d.pro (auth.js); crianças e respostas em data/jah.json (dados.js).
// O conteúdo enviado à IA não é registrado.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { askAI, aiConfigured } from './ai.js';
import { dados, VERSAO_TERMOS } from './dados.js';
import { contaDe, cookieConta, cookieSair, pedirCodigo, conferirCodigo, provedoresAtivos, inicioOAuth, retornoOAuth, limparOAuth } from './auth.js';

const env = process.env;
const PUBLIC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../public');
const PORT = Number(env.PORT || 3200);
const HOST = env.HOST || '127.0.0.1';
const LIMITE_HORA = Number(env.AI_LIMIT_HOUR || 12);   // explicações por IP por hora
const MAX_RELATORIO = 15000;                            // caracteres
const MAX_ESTADO = 200000;                              // bytes do estado de uma criança
const ESTATICOS = { '/': 'index.html', '/index.html': 'index.html', '/privacidade.html': 'privacidade.html' };

const SYSTEM = `Você ajuda famílias brasileiras a entender um relatório de TRIAGEM do app JAH (Jogos e Altas Habilidades), feito para crianças de cerca de 9 anos.
O relatório junta um questionário original (não validado, sem normas por idade) respondido por família e/ou escola e resultados brutos de jogos curtos.
Regras:
- Português do Brasil, linguagem simples e acolhedora, até 250 palavras, em parágrafos curtos, sem tabelas e sem markdown (sem asteriscos, sem #).
- NUNCA diga que a criança tem ou não tem TDAH, autismo, dislexia, superdotação ou qualquer condição. Fale em "sinais" e "o que vale investigar".
- Não indique remédios, doses ou tratamentos.
- Explique o que mais chamou atenção, como as áreas se relacionam (inclusive dupla excepcionalidade, quando houver sinais de altas habilidades junto com outra área), o que pode explicar os sinais de outras formas (sono, visão, audição, ansiedade, tédio, mudanças) e quais profissionais procurar.
- Lembre que os jogos não têm comparação por idade e variam com cansaço e aparelho.
- Se houver sinais de sofrimento intenso, ideia de se machucar ou de morrer, oriente procurar ajuda imediata (UPA, SAMU 192, CVV 188) antes de qualquer outra coisa.
- Termine com uma frase lembrando que é uma triagem e que o diagnóstico só pode ser feito por profissional.`;

const pedidos = new Map();
function excedeu(ip) {
  const agora = Date.now(), lista = (pedidos.get(ip) || []).filter(t => agora - t < 3600e3);
  const passou = lista.length >= LIMITE_HORA;
  if (!passou) lista.push(agora);
  pedidos.set(ip, lista);
  return passou;
}
setInterval(() => { const agora = Date.now(); for (const [ip, l] of pedidos) if (!l.some(t => agora - t < 3600e3)) pedidos.delete(ip); }, 600e3).unref();

function enviar(res, code, corpo, tipo = 'application/json; charset=utf-8', extra = {}) {
  res.writeHead(code, { 'content-type': tipo, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...extra });
  res.end(typeof corpo === 'string' || Buffer.isBuffer(corpo) ? corpo : JSON.stringify(corpo));
}

async function lerCorpo(req, max = MAX_RELATORIO * 2) {
  let corpo = '';
  for await (const parte of req) { corpo += parte; if (corpo.length > max) throw Object.assign(new Error('grande'), { code: 413 }); }
  return corpo;
}
async function lerJSON(req, max) {
  try { return JSON.parse(await lerCorpo(req, max) || '{}'); }
  catch (e) { throw Object.assign(new Error(e.code === 413 ? 'Dados grandes demais' : 'Pedido inválido'), { code: e.code === 413 ? 413 : 400 }); }
}
const ipDe = req => String(req.headers['x-real-ip'] || req.socket.remoteAddress || '?');
const redirecionar = (res, para, cookies = []) => { res.writeHead(302, { location: para, 'set-cookie': cookies, 'cache-control': 'no-store' }); res.end(); };
const limpaTexto = (v, n) => String(v ?? '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, n);
const anoValido = v => { const n = Number(v); return Number.isInteger(n) && n >= 1990 && n <= new Date().getFullYear() ? n : null; };
function estadoValido(e) {
  if (e == null) return null;
  if (typeof e !== 'object' || Array.isArray(e) || !e.q || !e.g) throw Object.assign(new Error('Estado inválido'), { code: 400 });
  if (JSON.stringify(e).length > MAX_ESTADO) throw Object.assign(new Error('Dados grandes demais'), { code: 413 });
  return e;
}

/* ---------- API de contas e crianças ---------- */
async function api(req, res, url) {
  const m = req.method, caminho = url.pathname;
  // pedidos que mudam algo exigem o cabeçalho do app: um site de outro endereço não consegue enviá-lo
  if (m !== 'GET' && req.headers['x-jah'] !== '1') return enviar(res, 403, { erro: 'Pedido recusado' });

  if (caminho === '/api/auth/provedores') return enviar(res, 200, provedoresAtivos());
  if (caminho === '/api/auth/codigo' && m === 'POST') { const b = await lerJSON(req, 2000); const r = await pedirCodigo(b.email, ipDe(req)); return enviar(res, r.status, r.erro ? { erro: r.erro } : { ok: true }); }
  if (caminho === '/api/auth/entrar' && m === 'POST') {
    const b = await lerJSON(req, 2000), r = conferirCodigo(b.email, b.codigo);
    if (r.erro) return enviar(res, r.status, { erro: r.erro });
    const u = dados.garantirUsuario(r.email, '');
    return enviar(res, 200, { ok: true }, undefined, { 'set-cookie': cookieConta(r.email, u.nome) });
  }
  const oa = caminho.match(/^\/api\/auth\/(google|microsoft)(\/retorno)?$/);
  if (oa && m === 'GET') {
    if (!oa[2]) { const i = inicioOAuth(oa[1]); return i ? redirecionar(res, i.url, [i.cookie]) : redirecionar(res, '/#conta-erro'); }
    try { const id = await retornoOAuth(oa[1], req, url); const u = dados.garantirUsuario(id.email, id.nome); return redirecionar(res, '/#conta', [cookieConta(id.email, u.nome || id.nome), limparOAuth()]); }
    catch (e) { console.error(`Login ${oa[1]} recusado:`, e.message); return redirecionar(res, '/#conta-erro', [limparOAuth()]); }
  }
  if (caminho === '/api/auth/sair' && m === 'POST') return enviar(res, 200, { ok: true }, undefined, { 'set-cookie': cookieSair() });

  const conta = contaDe(req);
  if (!conta) return enviar(res, 401, { erro: 'Entre na sua conta' });
  const eu = dados.garantirUsuario(conta.email, conta.nome);
  if (caminho === '/api/eu' && m === 'GET') return enviar(res, 200, { email: eu.email, nome: eu.nome, aceite: eu.aceite?.versao === VERSAO_TERMOS, versao: VERSAO_TERMOS });
  if (caminho === '/api/aceite' && m === 'POST') { dados.aceitar(eu.email); return enviar(res, 200, { ok: true }); }
  if (caminho === '/api/conta/dados' && m === 'GET') return enviar(res, 200, JSON.stringify(dados.exportar(eu.email), null, 2), 'application/json; charset=utf-8', { 'content-disposition': 'attachment; filename="jah-meus-dados.json"' });
  if (caminho === '/api/conta' && m === 'DELETE') { dados.excluirConta(eu.email); return enviar(res, 200, { ok: true }, undefined, { 'set-cookie': cookieSair() }); }
  if (eu.aceite?.versao !== VERSAO_TERMOS) return enviar(res, 403, { erro: 'Aceite a política de privacidade para continuar', aceite: false });

  if (caminho === '/api/criancas') {
    if (m === 'GET') return enviar(res, 200, dados.criancasDe(eu.email));
    if (m === 'POST') {
      const b = await lerJSON(req, MAX_ESTADO + 2000), apelido = limpaTexto(b.apelido, 40);
      if (!apelido) return enviar(res, 400, { erro: 'Dê um apelido para a criança' });
      if (dados.criancasDe(eu.email).length >= 200) return enviar(res, 400, { erro: 'Limite de crianças atingido' });
      const c = dados.criarCrianca(eu.email, { apelido, ano: anoValido(b.ano), estado: estadoValido(b.estado) });
      return enviar(res, 201, c);
    }
  }
  const cm = caminho.match(/^\/api\/criancas\/([0-9a-f-]{36})$/);
  if (cm) {
    const c = dados.crianca(eu.email, cm[1]);
    if (!c) return enviar(res, 404, { erro: 'Criança não encontrada' });
    if (m === 'GET') return enviar(res, 200, c);
    if (m === 'PUT') {
      const b = await lerJSON(req, MAX_ESTADO + 2000), campos = {};
      if ('apelido' in b) { campos.apelido = limpaTexto(b.apelido, 40); if (!campos.apelido) return enviar(res, 400, { erro: 'Apelido vazio' }); }
      if ('ano' in b) campos.ano = anoValido(b.ano);
      if ('estado' in b) campos.estado = estadoValido(b.estado);
      const n = dados.alterarCrianca(eu.email, c.id, campos);
      return enviar(res, 200, { id: n.id, atualizado: n.atualizado });
    }
    if (m === 'DELETE') { dados.apagarCrianca(eu.email, c.id); return enviar(res, 200, { ok: true }); }
  }
  return enviar(res, 404, { erro: 'Não encontrado' });
}

http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://jah');
    if (url.pathname === '/api/health') return enviar(res, 200, { ok: true, ia: aiConfigured().length > 0 });

    if (url.pathname === '/api/explicar') {
      if (req.method !== 'POST') return enviar(res, 405, { erro: 'Use POST' });
      if (req.headers['x-jah'] !== '1') return enviar(res, 403, { erro: 'Pedido recusado' });
      const ip = String(req.headers['x-real-ip'] || req.socket.remoteAddress || '?');
      if (excedeu(ip)) return enviar(res, 429, { erro: 'Muitos pedidos seguidos. Tente de novo daqui a uma hora.' });
      let relatorio;
      try { relatorio = String(JSON.parse(await lerCorpo(req)).relatorio || '').slice(0, MAX_RELATORIO); }
      catch (e) { return enviar(res, e.code === 413 ? 413 : 400, { erro: e.code === 413 ? 'Relatório grande demais' : 'Pedido inválido' }); }
      if (relatorio.length < 80) return enviar(res, 400, { erro: 'Relatório vazio' });
      try {
        const r = await askAI({ system: SYSTEM, messages: [{ role: 'user', content: relatorio }] });
        return enviar(res, 200, { texto: r.text.trim(), provedor: r.provider });
      } catch (e) {
        console.error('IA falhou:', (e.details || [e.message]).join(' | '));   // nunca registra o relatório
        return enviar(res, 502, { erro: 'A IA não respondeu agora. Tente de novo em alguns minutos.' });
      }
    }

    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    if (req.method !== 'GET' && req.method !== 'HEAD') return enviar(res, 405, 'Método não permitido', 'text/plain; charset=utf-8');
    if (ESTATICOS[url.pathname]) {
      return enviar(res, 200, await readFile(path.join(PUBLIC, ESTATICOS[url.pathname])), 'text/html; charset=utf-8',
        { 'cache-control': 'no-cache', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY' });
    }
    enviar(res, 404, 'Não encontrado', 'text/plain; charset=utf-8');
  } catch (e) {
    if (e.code === 400 || e.code === 413) return enviar(res, e.code, { erro: e.message });
    console.error(e.message);
    if (!res.headersSent) enviar(res, 500, { erro: 'Erro interno' });
  }
}).listen(PORT, HOST, () => console.log(`JAH em http://${HOST}:${PORT} · IA: ${aiConfigured().join(', ') || 'nenhuma configurada'} · entrar: ${Object.entries(provedoresAtivos()).filter(([, v]) => v).map(([k]) => k).join(', ') || 'nenhum'}`));
