// Utilidades compartidas por el bot de Telegram (bitácora y finanzas).

const TELEGRAM_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
// Modelos en orden de preferencia. Si uno no existe o no tiene cupo en la llave,
// se prueba el siguiente (los alias *-latest apuntan siempre al modelo vigente).
export const MODELOS_GEMINI = ['gemini-3.8-flash', 'gemini-flash-latest', 'gemini-3.5-flash', 'gemini-3.8-flash-lite', 'gemini-flash-lite-latest', 'gemini-3.1-flash-lite'];
// Modelos que respondieron 404 (retirados): no se vuelven a intentar mientras la función siga viva.
const modelosRetirados = new Set();

// Último error de Gemini (para mostrarlo en el bot y en el diagnóstico).
export let ultimoErrorGemini = null;

export const hayGemini = () => !!GEMINI_API_KEY;

// Con tiempo límite: si Telegram no responde, no se cuelga la función (Telegram reintentaría el mensaje).
export async function telegramFetch(metodo, params, ms = 12000) {
  try {
    const res = await fetch(`https://api.telegram.org/bot${TELEGRAM_TOKEN}/${metodo}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(ms),
    });
    const j = await res.json();
    if (!j?.ok && metodo !== 'answerCallbackQuery') console.error(`Telegram ${metodo}:`, j?.description);
    return j;
  } catch (e) {
    console.error(`Telegram ${metodo} sin respuesta:`, e.message);
    return { ok: false, description: e.message };
  }
}

export async function descargarArchivoTelegram(fileId) {
  const info = await telegramFetch('getFile', { file_id: fileId });
  const ruta = info?.result?.file_path;
  if (!ruta) return null;
  const res = await fetch(`https://api.telegram.org/file/bot${TELEGRAM_TOKEN}/${ruta}`, { signal: AbortSignal.timeout(20000) });
  return { buffer: Buffer.from(await res.arrayBuffer()), ruta };
}

// Prueba cada modelo; dentro de cada uno reintenta una vez ante 429/503.
// Cualquier falla (404, 400, 403, 429 persistente…) pasa al siguiente modelo.
export async function llamarGemini(parts, { json = false, presupuestoMs = 48000 } = {}) {
  if (!GEMINI_API_KEY) { ultimoErrorGemini = 'Falta GEMINI_API_KEY'; return null; }
  const inicio = Date.now();
  const errores = [];
  // Hasta 3 rondas sobre los modelos disponibles: ante saturación (503/429) se espera y se reintenta.
  for (let ronda = 1; ronda <= 3; ronda++) {
    let huboSaturacion = false;
    for (const modelo of MODELOS_GEMINI) {
      if (modelosRetirados.has(modelo)) continue;
      if (Date.now() - inicio > presupuestoMs) break;
      try {
        const body = { contents: [{ parts }] };
        if (json) body.generationConfig = { responseMimeType: 'application/json', temperature: 0.1 };
        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${modelo}:generateContent?key=${GEMINI_API_KEY}`,
          // Tope por modelo (24 s): si uno está lento, queda tiempo para probar el siguiente (los "lite" son más rápidos)
          // y la función responde antes del límite de Vercel (60 s).
          { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
            signal: AbortSignal.timeout(Math.min(24000, Math.max(6000, presupuestoMs - (Date.now() - inicio)))) }
        );
        if (res.ok) {
          const data = await res.json();
          const texto = data?.candidates?.[0]?.content?.parts?.filter((p) => !p.thought).map((p) => p.text || '').join('').trim();
          if (texto) { ultimoErrorGemini = null; return texto; }
          errores.push(`${modelo}: respuesta vacía (${data?.candidates?.[0]?.finishReason || data?.promptFeedback?.blockReason || 'sin detalle'})`);
          continue;
        }
        const detalle = (await res.text().catch(() => '')).replace(/\s+/g, ' ');
        if (res.status === 404) { modelosRetirados.add(modelo); continue; }
        if (res.status === 503 || (res.status === 429 && !/limit: 0/.test(detalle))) huboSaturacion = true;
        const msg = detalle.match(/"message":\s*"([^"]{0,120})/)?.[1] || detalle.slice(0, 120);
        errores.push(`${modelo}: ${res.status} ${msg}`);
      } catch (e) {
        errores.push(`${modelo}: ${e.message}`);
      }
    }
    if (!huboSaturacion || Date.now() - inicio > presupuestoMs) break;
    await new Promise((r) => setTimeout(r, 4000 * ronda));
  }
  const unicos = [...new Set(errores.map((e) => e.replace(/^[^:]+: /, '')))];
  ultimoErrorGemini = unicos.join(' | ').slice(0, 400) || 'sin modelos disponibles';
  console.error('Gemini sin respuesta:', errores.join(' | '));
  return null;
}

// Lentitud (tiempo agotado) también se trata como saturación: el bot ofrece "Reintentar" en vez de fallar.
export const geminiSaturado = () => /503|high demand|429|overloaded|UNAVAILABLE|timeout|aborted/i.test(ultimoErrorGemini || '');

// Prueba rápida de la llave con cada modelo (para el diagnóstico en /proyectos).
export async function probarModelosGemini() {
  if (!GEMINI_API_KEY) return [{ modelo: '-', estado: 'Falta GEMINI_API_KEY en Vercel' }];
  // En paralelo y con tiempo límite, para no pasar del límite de Vercel.
  return Promise.all(MODELOS_GEMINI.map(async (modelo) => {
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${modelo}:generateContent?key=${GEMINI_API_KEY}`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ contents: [{ parts: [{ text: 'Responde solo: OK' }] }] }),
          signal: AbortSignal.timeout(20000) }
      );
      const t = (await res.text()).replace(/\s+/g, ' ');
      return { modelo, estado: res.ok ? 'OK ✅' : `${res.status} ${t.slice(0, 140)}` };
    } catch (e) { return { modelo, estado: 'Error: ' + e.message }; }
  }));
}

export function parsearJSON(texto) {
  if (!texto) return null;
  try {
    return JSON.parse(texto.replace(/^```(?:json)?\s*|```\s*$/g, '').trim());
  } catch {
    const m = texto.match(/\{[\s\S]*\}/);
    if (!m) return null;
    try { return JSON.parse(m[0]); } catch { return null; }
  }
}

export function pesos(v) {
  const n = Math.round(Number(v) || 0);
  return '$ ' + n.toLocaleString('es-CO');
}

// Colombia es UTC-5 todo el año.
export function fechaColombia(segundosUnix) {
  const d = new Date((segundosUnix || Date.now() / 1000) * 1000 - 5 * 3600 * 1000);
  return d.toISOString().slice(0, 10);
}

export function escaparHTML(t) {
  return String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
