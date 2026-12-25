// Dados do JAH em arquivo JSON (gravação atômica), no mesmo modelo do APPET.
// Contas pela conta única m3d.pro (e-mail); crianças sempre por dono.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const DIR = process.env.JAH_DATA_DIR || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../data');
const FILE = path.join(DIR, 'jah.json');
fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
const vazio = () => ({ usuarios: {}, criancas: {} });
let db = fs.existsSync(FILE) ? { ...vazio(), ...JSON.parse(fs.readFileSync(FILE, 'utf8')) } : vazio();
function salvar() { const t = FILE + '.tmp'; fs.writeFileSync(t, JSON.stringify(db), { mode: 0o600 }); fs.renameSync(t, FILE); }

export const VERSAO_TERMOS = '2026-12-25';
const agora = () => new Date().toISOString();
const resumo = c => ({ id: c.id, apelido: c.apelido, ano: c.ano || null, criado: c.criado, atualizado: c.atualizado });

export const dados = {
  usuario: email => db.usuarios[email] || null,
  garantirUsuario(email, nome) {
    const u = db.usuarios[email];
    if (u) { if (nome && !u.nome) { u.nome = nome; salvar(); } return u; }
    db.usuarios[email] = { email, nome: nome || '', criado: agora(), aceite: null }; salvar();
    return db.usuarios[email];
  },
  aceitar(email) { const u = db.usuarios[email]; if (!u) return null; u.aceite = { versao: VERSAO_TERMOS, data: agora() }; salvar(); return u; },
  criancasDe: email => Object.values(db.criancas).filter(c => c.dono === email).sort((a, b) => a.criado.localeCompare(b.criado)).map(resumo),
  crianca(email, id) { const c = db.criancas[id]; return c && c.dono === email ? c : null; },
  criarCrianca(email, { apelido, ano, estado }) {
    const id = crypto.randomUUID();
    db.criancas[id] = { id, dono: email, apelido, ano: ano || null, estado: estado || null, criado: agora(), atualizado: agora() };
    salvar(); return db.criancas[id];
  },
  alterarCrianca(email, id, campos) {
    const c = this.crianca(email, id); if (!c) return null;
    for (const k of ['apelido', 'ano', 'estado']) if (k in campos) c[k] = campos[k];
    c.atualizado = agora(); salvar(); return c;
  },
  apagarCrianca(email, id) { const c = this.crianca(email, id); if (!c) return false; delete db.criancas[id]; salvar(); return true; },
  exportar(email) {
    return { exportado: agora(), conta: db.usuarios[email] || null, criancas: Object.values(db.criancas).filter(c => c.dono === email) };
  },
  excluirConta(email) {
    for (const [id, c] of Object.entries(db.criancas)) if (c.dono === email) delete db.criancas[id];
    delete db.usuarios[email]; salvar();
  },
};
