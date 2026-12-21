// IA com failsafe: tenta cada provedor na ordem de AI_ORDER até um responder.
// Copiado do APPET (mesmos provedores e ordem). Todas as chaves ficam só no servidor; o JAH chama /api/explicar.

const env = process.env;
const TIMEOUT = Number(env.AI_TIMEOUT_MS || 20000);

async function withTimeout(promiseFactory) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT);
  try { return await promiseFactory(ctrl.signal); } finally { clearTimeout(t); }
}
async function postJSON(url, headers, body, signal) {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal });
  const text = await r.text();
  if (!r.ok) throw new Error(`${r.status} ${text.slice(0, 200)}`);
  return JSON.parse(text);
}

// messages: [{role:'user'|'assistant', content:string}], system: string
const providers = {
  claude: {
    ok: () => !!env.ANTHROPIC_API_KEY,
    run: (system, messages, signal) => postJSON('https://api.anthropic.com/v1/messages',
      { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
      { model: env.CLAUDE_MODEL || 'claude-haiku-5-5', max_tokens: 800, system, messages }, signal)
      .then(d => d.content?.map(c => c.text || '').join('') || ''),
  },
  gemini: {
    ok: () => !!env.GEMINI_API_KEY,
    // tenta o modelo principal e, se falhar, os de GEMINI_FALLBACK_MODELS
    run: async (system, messages, signal) => {
      const models = [env.GEMINI_MODEL || 'gemini-flash-latest', ...String(env.GEMINI_FALLBACK_MODELS || '').split(',').map(x => x.trim()).filter(Boolean)];
      let last;
      for (const model of models) {
        try {
          const d = await postJSON(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
            { 'x-goog-api-key': env.GEMINI_API_KEY },
            { systemInstruction: system ? { parts: [{ text: system }] } : undefined,
              contents: messages.map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })) }, signal);
          const t = d.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') || '';
          if (t.trim()) return t; last = new Error('resposta vazia');
        } catch (e) { last = e; if (signal.aborted) break; }
      }
      throw last;
    },
  },
  openai: {
    ok: () => !!env.OPENAI_API_KEY,
    run: (system, messages, signal) => openaiCompat(env.OPENAI_BASE_URL || 'https://api.openai.com/v1', env.OPENAI_API_KEY, env.OPENAI_MODEL || 'gpt-4o-mini', system, messages, signal),
  },
  openai_alt: { // segundo provedor compatível com OpenAI (opcional)
    ok: () => !!(env.OPENAI_ALT_API_KEY && env.OPENAI_ALT_BASE_URL),
    run: (system, messages, signal) => openaiCompat(env.OPENAI_ALT_BASE_URL, env.OPENAI_ALT_API_KEY, env.OPENAI_ALT_MODEL || 'gpt-4o-mini', system, messages, signal),
  },
  pollinations: {
    ok: () => !!(env.POLLINATIONS_BASE_URL || env.POLLINATIONS_API_KEY),
    run: (system, messages, signal) => openaiCompat(env.POLLINATIONS_BASE_URL || POLL_URL, env.POLLINATIONS_API_KEY, env.POLLINATIONS_MODEL || 'openai', system, messages, signal, true),
  },
  pollinations_free: { // sem chave (anônimo), último recurso
    ok: () => env.AI_POLLINATIONS_ANON !== 'false',
    run: (system, messages, signal) => openaiCompat(env.POLLINATIONS_BASE_URL || POLL_URL, null, env.POLLINATIONS_MODEL || 'openai', system, messages, signal, true),
  },
};
const POLL_URL = 'https://text.pollinations.ai/openai';
const ALIAS = { anthropic: 'claude' };
export const aiConfigured = () => Object.keys(providers).filter(k => providers[k].ok());
function openaiCompat(base, key, model, system, messages, signal, fullUrl = false) {
  const url = fullUrl && !base.endsWith('/chat/completions') ? base : `${base.replace(/\/$/, '')}/chat/completions`;
  return postJSON(url, key ? { authorization: `Bearer ${key}` } : {},
    { model, messages: [...(system ? [{ role: 'system', content: system }] : []), ...messages] }, signal)
    .then(d => d.choices?.[0]?.message?.content || '');
}

export async function askAI({ system = '', messages, json = false }) {
  const order = [...new Set((env.AI_ORDER || 'claude,gemini,openai,pollinations,pollinations_free').split(',').map(s => ALIAS[s.trim()] || s.trim()).filter(Boolean))];
  const sys = json ? `${system}\nResponda SOMENTE com JSON válido, sem texto extra.` : system;
  const errors = [];
  for (const name of order) {
    const p = providers[name];
    if (!p || !p.ok()) { errors.push(`${name}: não configurado`); continue; }
    try {
      const text = await withTimeout(signal => p.run(sys, messages, signal));
      if (!text.trim()) throw new Error('resposta vazia');
      if (json) {
        const m = text.match(/\{[\s\S]*\}/);
        return { provider: name, value: JSON.parse(m ? m[0] : text) };
      }
      return { provider: name, text };
    } catch (e) {
      errors.push(`${name}: ${e.message}`);
    }
  }
  const err = new Error('Nenhum provedor de IA respondeu');
  err.details = errors;
  throw err;
}
