// JAH — serve a página (public/index.html) e explica o relatório com a IA comum dos apps m3d.pro.
// Sem banco de dados e sem registro do conteúdo dos relatórios: nada é guardado no servidor.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { askAI, aiConfigured } from './ai.js';

const env = process.env;
const PUBLIC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../public');
const PORT = Number(env.PORT || 3200);
const HOST = env.HOST || '127.0.0.1';
const LIMITE_HORA = Number(env.AI_LIMIT_HOUR || 12);   // explicações por IP por hora
const MAX_RELATORIO = 15000;                            // caracteres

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

function enviar(res, code, corpo, tipo = 'application/json; charset=utf-8') {
  res.writeHead(code, { 'content-type': tipo, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(typeof corpo === 'string' || Buffer.isBuffer(corpo) ? corpo : JSON.stringify(corpo));
}

async function lerCorpo(req) {
  let corpo = '';
  for await (const parte of req) { corpo += parte; if (corpo.length > MAX_RELATORIO * 2) throw Object.assign(new Error('grande'), { code: 413 }); }
  return corpo;
}

http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://jah');
    if (url.pathname === '/api/health') return enviar(res, 200, { ok: true, ia: aiConfigured().length > 0 });

    if (url.pathname === '/api/explicar') {
      if (req.method !== 'POST') return enviar(res, 405, { erro: 'Use POST' });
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

    if (req.method !== 'GET' && req.method !== 'HEAD') return enviar(res, 405, 'Método não permitido', 'text/plain; charset=utf-8');
    if (url.pathname === '/' || url.pathname === '/index.html') {
      return enviar(res, 200, await readFile(path.join(PUBLIC, 'index.html')), 'text/html; charset=utf-8');
    }
    enviar(res, 404, 'Não encontrado', 'text/plain; charset=utf-8');
  } catch (e) {
    console.error(e.message);
    if (!res.headersSent) enviar(res, 500, { erro: 'Erro interno' });
  }
}).listen(PORT, HOST, () => console.log(`JAH em http://${HOST}:${PORT} · IA: ${aiConfigured().join(', ') || 'nenhuma configurada'}`));
