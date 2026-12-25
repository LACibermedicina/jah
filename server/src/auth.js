// Conta única m3d.pro: um cookie assinado (HMAC) no domínio .m3d.pro, válido para todos os apps que tenham
// o mesmo M3D_SSO_SECRET (/etc/m3d/conta.env). Formato: v1.<base64url(JSON)>.<base64url(HMAC-SHA256)>,
// JSON = { t:'conta', e:email, n:nome, iat, exp } (segundos). A identidade é o e-mail verificado.
// Formas de entrar: código por e-mail (SMTP comum), Google e Microsoft (OpenID Connect com PKCE).
import crypto from 'node:crypto';
import { emailPronto, enviarEmail } from './mail.js';

const env = process.env;
const PUBLIC_URL = (env.PUBLIC_URL || `http://localhost:${env.PORT || 3200}`).replace(/\/$/, '');
const SEGURO = env.COOKIE_SECURE ? env.COOKIE_SECURE !== 'false' : PUBLIC_URL.startsWith('https://');
const DOMINIO = env.COOKIE_DOMAIN || '';
const COOKIE = 'm3d_conta';
const DIAS = Number(env.SESSAO_DIAS || 30);
let SEGREDO = env.M3D_SSO_SECRET || '';
if (SEGREDO.length < 32) { SEGREDO = crypto.randomBytes(32).toString('hex'); console.warn('M3D_SSO_SECRET ausente: sessões valem só até reiniciar'); }

const b64 = s => Buffer.from(s).toString('base64url');
const hmac = s => crypto.createHmac('sha256', SEGREDO).update(s).digest('base64url');
export function assinar(obj) { const p = 'v1.' + b64(JSON.stringify(obj)); return p + '.' + hmac(p); }
export function verificar(token, tipo) {
  const [v, p, s] = String(token || '').split('.');
  if (v !== 'v1' || !p || !s) return null;
  const esperado = hmac(v + '.' + p);
  if (s.length !== esperado.length || !crypto.timingSafeEqual(Buffer.from(s), Buffer.from(esperado))) return null;
  try { const o = JSON.parse(Buffer.from(p, 'base64url')); return o.t === tipo && o.exp > Date.now() / 1000 ? o : null; } catch { return null; }
}

export function lerCookies(req) {
  const out = {};
  for (const par of String(req.headers.cookie || '').split(';')) { const i = par.indexOf('='); if (i > 0) out[par.slice(0, i).trim()] = decodeURIComponent(par.slice(i + 1).trim()); }
  return out;
}
function cookie(nome, valor, segundos, dominio = DOMINIO) {
  return `${nome}=${encodeURIComponent(valor)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${segundos}` + (SEGURO ? '; Secure' : '') + (dominio ? `; Domain=${dominio}` : '');
}
export function contaDe(req) { const o = verificar(lerCookies(req)[COOKIE], 'conta'); return o ? { email: o.e, nome: o.n || '' } : null; }
export function cookieConta(email, nome) {
  const iat = Math.floor(Date.now() / 1000);
  return cookie(COOKIE, assinar({ t: 'conta', e: email, n: nome || '', iat, exp: iat + DIAS * 86400 }), DIAS * 86400);
}
export const cookieSair = () => cookie(COOKIE, '', 0);

export const normalizarEmail = e => String(e || '').trim().toLowerCase();
const emailValido = e => /^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,}$/i.test(e) && e.length <= 254;

/* ---------- código por e-mail ---------- */
const codigos = new Map();             // email -> { h, exp, tentativas }
const limites = new Map();             // chave -> [instantes]
function passou(chave, max, janelaMs) {
  const t = Date.now(), l = (limites.get(chave) || []).filter(x => t - x < janelaMs);
  if (l.length >= max) { limites.set(chave, l); return true; }
  l.push(t); limites.set(chave, l); return false;
}
setInterval(() => { const t = Date.now(); for (const [k, c] of codigos) if (c.exp < t) codigos.delete(k); for (const [k, l] of limites) if (!l.some(x => t - x < 3600e3)) limites.delete(k); }, 600e3).unref();
const hashCodigo = (email, codigo) => crypto.createHash('sha256').update(email + ':' + codigo + ':' + SEGREDO).digest('hex');

export async function pedirCodigo(email, ip) {
  email = normalizarEmail(email);
  if (!emailValido(email)) return { status: 400, erro: 'Confira o e-mail.' };
  if (passou('ip:' + ip, 20, 3600e3) || passou('em:' + email, 5, 3600e3)) return { status: 429, erro: 'Muitos códigos pedidos. Espere um pouco e tente de novo.' };
  const codigo = String(crypto.randomInt(0, 1e6)).padStart(6, '0');
  codigos.set(email, { h: hashCodigo(email, codigo), exp: Date.now() + 10 * 60e3, tentativas: 0 });
  if (emailPronto()) {
    try { await enviarEmail(email, `Seu código do JAH: ${codigo}`, `Seu código para entrar no JAH é:\n\n${codigo}\n\nEle vale por 10 minutos e serve para a sua conta m3d.pro.`); }
    catch (e) { console.error('E-mail falhou:', e.message); codigos.delete(email); return { status: 502, erro: 'Não consegui enviar o e-mail agora. Tente de novo em alguns minutos.' }; }
  } else if (env.JAH_DEV_CODIGO === '1') console.log(`[dev] código de ${email}: ${codigo}`);
  else { codigos.delete(email); return { status: 503, erro: 'Entrar por e-mail ainda não está configurado.' }; }
  return { status: 200, ok: true };
}
export function conferirCodigo(email, codigo) {
  email = normalizarEmail(email);
  const c = codigos.get(email);
  if (!c || c.exp < Date.now()) return { status: 400, erro: 'O código expirou. Peça um novo.' };
  if (++c.tentativas > 5) { codigos.delete(email); return { status: 429, erro: 'Tentativas demais. Peça um novo código.' }; }
  const h = hashCodigo(email, String(codigo || '').replace(/\D/g, ''));
  if (!crypto.timingSafeEqual(Buffer.from(h), Buffer.from(c.h))) return { status: 400, erro: 'Código incorreto.' };
  codigos.delete(email);
  return { status: 200, email };
}

/* ---------- Google e Microsoft (OpenID Connect, código + PKCE) ---------- */
const MSA_TENANT = '9188040d-6c67-4c5b-b112-36a304b66dad';   // contas pessoais da Microsoft
export const PROVEDORES = {
  google: {
    ok: () => !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
    auth: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token',
    id: () => env.GOOGLE_CLIENT_ID, segredo: () => env.GOOGLE_CLIENT_SECRET, extra: { prompt: 'select_account' },
    identidade: c => c.email && c.email_verified === true ? { email: c.email, nome: c.name } : null,
  },
  microsoft: {
    ok: () => !!(env.MICROSOFT_CLIENT_ID && env.MICROSOFT_CLIENT_SECRET),
    auth: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize', token: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    id: () => env.MICROSOFT_CLIENT_ID, segredo: () => env.MICROSOFT_CLIENT_SECRET, extra: { prompt: 'select_account' },
    // conta pessoal: e-mail da própria conta. Conta de empresa/escola: só se o domínio do e-mail for verificado
    // pela organização (claim opcional xms_edov), para ninguém entrar com um e-mail que não é seu.
    identidade: c => c.email && (c.tid === MSA_TENANT || c.xms_edov === true || c.xms_edov === 'true' || c.xms_edov === 1) ? { email: c.email, nome: c.name } : null,
  },
};
export const provedoresAtivos = () => ({ email: emailPronto() || env.JAH_DEV_CODIGO === '1', google: PROVEDORES.google.ok(), microsoft: PROVEDORES.microsoft.ok() });
const retorno = nome => `${PUBLIC_URL}/api/auth/${nome}/retorno`;

export function inicioOAuth(nome) {
  const p = PROVEDORES[nome]; if (!p?.ok()) return null;
  const state = crypto.randomBytes(16).toString('base64url'), verifier = crypto.randomBytes(32).toString('base64url'), nonce = crypto.randomBytes(16).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const url = new URL(p.auth);
  Object.entries({ client_id: p.id(), redirect_uri: retorno(nome), response_type: 'code', scope: 'openid email profile', state, nonce,
    code_challenge: challenge, code_challenge_method: 'S256', ...p.extra }).forEach(([k, v]) => url.searchParams.set(k, v));
  const exp = Math.floor(Date.now() / 1000) + 600;
  return { url: url.toString(), cookie: cookie('jah_oauth', assinar({ t: 'oauth', p: nome, s: state, v: verifier, n: nonce, exp }), 600, '') };
}
export async function retornoOAuth(nome, req, url) {
  const p = PROVEDORES[nome]; if (!p?.ok()) throw new Error('provedor desligado');
  const o = verificar(lerCookies(req).jah_oauth, 'oauth');
  if (!o || o.p !== nome || !url.searchParams.get('state') || url.searchParams.get('state') !== o.s) throw new Error('estado inválido');
  if (url.searchParams.get('error')) throw new Error('cancelado: ' + url.searchParams.get('error'));
  const r = await fetch(p.token, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code: url.searchParams.get('code') || '', redirect_uri: retorno(nome),
      client_id: p.id(), client_secret: p.segredo(), code_verifier: o.v }), signal: AbortSignal.timeout(15000) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.id_token) throw new Error(`token ${r.status} ${d.error || ''}`);
  // id_token recebido direto do provedor, por TLS, em troca do segredo do app: confere audiência, validade e nonce
  const c = JSON.parse(Buffer.from(d.id_token.split('.')[1], 'base64url'));
  if (c.aud !== p.id() || c.exp < Date.now() / 1000 || c.nonce !== o.n) throw new Error('id_token inválido');
  const id = p.identidade(c);
  if (!id) throw new Error('e-mail não verificado');
  return { email: normalizarEmail(id.email), nome: String(id.nome || '').slice(0, 80) };
}
export const limparOAuth = () => cookie('jah_oauth', '', 0, '');
