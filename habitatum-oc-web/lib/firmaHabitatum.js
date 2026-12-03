import crypto from 'crypto';
import { createClient } from '@supabase/supabase-js';

// 092 · Firma electrónica de HABITATUM (servidor). Cliente con el token del usuario: la firma guardada y el
// PDF firmado se leen y escriben con sus permisos (bucket privado `firmas`, solo admin).

export function clienteConToken(request) {
  const token = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!token) return null;
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY, {
    global: { headers: { Authorization: `Bearer ${token}` }, fetch: (u, o) => fetch(u, { ...o, cache: 'no-store' }) }, auth: { persistSession: false, autoRefreshToken: false },
  });
}

export function ipDe(request) {
  return (request.headers.get('x-forwarded-for') || '').split(',')[0].trim() || request.headers.get('x-real-ip') || '';
}

/** Imagen de la firma guardada del admin (data URI) o null. */
export async function firmaGuardada(s) {
  const { data: { user } } = await s.auth.getUser();
  if (!user) return null;
  const { data: f } = await s.from('firmas_usuario').select('path').eq('usuario_id', user.id).maybeSingle();
  if (!f?.path) return null;
  const { data: blob, error } = await s.storage.from('firmas').download(f.path);
  if (error || !blob) return null;
  const b64 = Buffer.from(await blob.arrayBuffer()).toString('base64');
  return `data:image/png;base64,${b64}`;
}

/** Código (huella del contenido firmado) y texto del pie de auditoría. */
export function datosFirma({ contenido, firmante }) {
  const ahora = new Date();
  const fechaTexto = ahora.toLocaleString('es-CO', { timeZone: 'America/Bogota', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
  const codigo = crypto.createHash('sha256').update(JSON.stringify(contenido) + '|' + firmante + '|' + ahora.toISOString()).digest('hex').slice(0, 12).toUpperCase();
  const nombre = String(firmante || '').replace(/^Arq\.?\s*/i, '').trim();
  return {
    codigo, fechaISO: ahora.toISOString(),
    texto: `Firmado electrónicamente por ${nombre}, representante legal de HABITATUM S.A.S., el ${fechaTexto} (hora de Colombia) – código ${codigo}. Firma electrónica según la Ley 527 de 1999 y el Decreto 2364 de 2012.`,
  };
}

export const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

/** Descarga un PDF guardado del bucket contratos-firmados (o null). */
export async function pdfGuardado(s, path) {
  if (!path) return null;
  const { data: blob, error } = await s.storage.from('contratos-firmados').download(path);
  if (error || !blob) return null;
  return Buffer.from(await blob.arrayBuffer());
}
