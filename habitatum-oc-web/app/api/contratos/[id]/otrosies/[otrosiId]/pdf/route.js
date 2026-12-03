import { createClient } from '@supabase/supabase-js';
import { renderToBuffer } from '@react-pdf/renderer';
import PlantillaOtrosiPDF from '@/lib/PlantillaOtrosiPDF';
import { modeloOtrosi, entradaModelo } from '@/lib/otrosiContrato';
import { pdfGuardado } from '@/lib/firmaHabitatum';

// 085 · PDF del otrosí. Exige sesión (los datos se leen con el token del usuario).
// GENERADO o FIRMADO → sale de la foto fija (no cambia); BORRADOR → datos actuales con marca BORRADOR.
export const dynamic = 'force-dynamic';

export async function GET(request, { params }) {
  const token = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!token) return new Response('Inicie sesión.', { status: 401 });
  const s = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY, {
    global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await s.rpc('otrosi_datos', { p_otrosi: params.otrosiId });
  if (error || !data) return new Response(error?.message || 'Otrosí no encontrado', { status: 404 });
  if (data.contrato?.id !== params.id) return new Response('Otrosí no encontrado', { status: 404 });
  const estado = data.otrosi?.estado;
  // 092: firmado por HABITATUM → PDF congelado con la firma.
  if (data.otrosi?.firma_pdf_path) {
    const buf = await pdfGuardado(s, data.otrosi.firma_pdf_path);
    if (buf) {
      const nombre = `Otrosí No. ${data.otrosi.numero} - Contrato ${data.contrato?.numero_contrato || ''} - firmado HABITATUM.pdf`.replace(/[\\/:*?"<>|]/g, '');
      return new Response(buf, { headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(nombre)}`, 'Cache-Control': 'no-store' } });
    }
  }
  let fuente = data;
  if (estado === 'GENERADO' || estado === 'FIRMADO_HABITATUM' || estado === 'FIRMADO') {
    const { data: o } = await s.from('contrato_otrosies').select('snapshot').eq('id', params.otrosiId).single();
    if (o?.snapshot) fuente = o.snapshot;
  }
  if (!fuente.plantilla?.partes) return new Response('No hay plantilla de contrato vigente.', { status: 400 });
  const m = modeloOtrosi(entradaModelo(fuente));
  const buffer = await renderToBuffer(PlantillaOtrosiPDF({ m, borrador: estado === 'BORRADOR' }));
  const nombre = `Otrosí No. ${m.nOt} - Contrato ${m.numero}.pdf`.replace(/[\\/:*?"<>|]/g, '');
  return new Response(buffer, {
    headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(nombre)}`, 'Cache-Control': 'no-store',
      'X-Diag': encodeURIComponent(JSON.stringify({ src: fuente === data ? 'live' : 'snap', og: (fuente.otrosi?.garantias || []).map((g) => g.clave), mg: m.garantias.map((g) => g.amparo.slice(0, 12)) })) },
  });
}
