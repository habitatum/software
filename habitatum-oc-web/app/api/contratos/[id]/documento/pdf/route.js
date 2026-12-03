import { createClient } from '@supabase/supabase-js';
import { renderToBuffer } from '@react-pdf/renderer';
import PlantillaDocumentoContratoPDF from '@/lib/PlantillaDocumentoContratoPDF';
import { precargar, modeloDocumento } from '@/lib/documentoContrato';
import { pdfGuardado } from '@/lib/firmaHabitatum';

// Documento del contrato estándar (059). Exige sesión: los datos se leen CON el token del usuario.
//  GET  → si está GENERADO o FIRMADO, el PDF sale de la FOTO FIJA (nunca cambia); si no, borrador.
//  POST → vista previa con el formulario en pantalla (sin guardar), con marca BORRADOR.
// Todo costo (068): los adjuntos de los documentos que hacen parte integral se pegan en el navegador
// (lib/adjuntarAnexosContrato.js), no aquí: Vercel no responde más de 4,5 MB.
export const dynamic = 'force-dynamic';
export const fetchCache = 'force-no-store'; // nunca reutilizar respuestas de Supabase guardadas en caché

function cliente(request) {
  const token = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!token) return null;
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY, {
    global: { headers: { Authorization: `Bearer ${token}` }, fetch: (u, o) => fetch(u, { ...o, cache: 'no-store' }) },
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

async function responder(datos, form, borrador) {
  if (!datos?.plantilla?.contenido) return new Response('No hay plantilla de contrato vigente.', { status: 400 });
  const m = modeloDocumento(datos, form || precargar(datos));
  const buffer = await renderToBuffer(PlantillaDocumentoContratoPDF({ m, borrador }));
  const nombre = `Contrato ${m.numero} - ${m.proyecto}.pdf`.replace(/[\\/:*?"<>|]/g, '');
  return new Response(buffer, {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(nombre)}`,
      'Cache-Control': 'no-store',
    },
  });
}

export async function GET(request, { params }) {
  const s = cliente(request);
  if (!s) return new Response('Inicie sesión.', { status: 401 });
  const { data, error } = await s.rpc('documento_contrato_datos', { p_contrato: params.id });
  if (error || !data) return new Response(error?.message || 'Contrato no encontrado', { status: 404 });
  const estado = data.documento?.estado;
  // 092: firmado por HABITATUM → se entrega el PDF congelado con la firma y el pie de auditoría.
  if (data.documento?.firma_pdf_path) {
    const buf = await pdfGuardado(s, data.documento.firma_pdf_path);
    if (buf) {
      const nombre = `Contrato ${data.contrato?.numero_contrato || ''} - firmado HABITATUM.pdf`.replace(/[\\/:*?"<>|]/g, '');
      return new Response(buf, { headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(nombre)}`, 'Cache-Control': 'no-store' } });
    }
  }
  if ((estado === 'GENERADO' || estado === 'FIRMADO_HABITATUM' || estado === 'FIRMADO') && data.snapshot) return responder(data.snapshot, null, false);
  return responder(data, null, true);
}

export async function POST(request, { params }) {
  const s = cliente(request);
  if (!s) return new Response('Inicie sesión.', { status: 401 });
  const { data, error } = await s.rpc('documento_contrato_datos', { p_contrato: params.id });
  if (error || !data) return new Response(error?.message || 'Contrato no encontrado', { status: 404 });
  let form = null;
  try { form = (await request.json())?.form || null; } catch { form = null; }
  return responder(data, form, true);
}
