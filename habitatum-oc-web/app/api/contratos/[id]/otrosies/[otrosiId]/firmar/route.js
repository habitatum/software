import { renderToBuffer } from '@react-pdf/renderer';
import PlantillaOtrosiPDF from '@/lib/PlantillaOtrosiPDF';
import { modeloOtrosi, entradaModelo } from '@/lib/otrosiContrato';
import { clienteConToken, ipDe, firmaGuardada, datosFirma, sha256 } from '@/lib/firmaHabitatum';

// 092 · Firmar un otrosí con la firma guardada del representante legal (solo admin, todo costo).
export const dynamic = 'force-dynamic';
export const fetchCache = 'force-no-store'; // nunca reutilizar respuestas de Supabase guardadas en caché

export async function POST(request, { params }) {
  const s = clienteConToken(request);
  if (!s) return new Response('Inicie sesión.', { status: 401 });
  const { data: esAdmin } = await s.rpc('es_admin');
  if (!esAdmin) return new Response('Solo el administrador puede firmar como representante legal.', { status: 403 });
  const { data, error } = await s.rpc('otrosi_datos', { p_otrosi: params.otrosiId });
  if (error || !data || data.contrato?.id !== params.id) return new Response(error?.message || 'Otrosí no encontrado', { status: 404 });
  if (data.otrosi?.estado !== 'GENERADO') return new Response('Solo se firma un otrosí en estado Generado.', { status: 400 });
  const { data: o } = await s.from('contrato_otrosies').select('snapshot').eq('id', params.otrosiId).single();
  const fuente = o?.snapshot || data;
  if (!fuente.plantilla?.contratante_fijo) return new Response('HABITATUM firma como contratante solo en obras todo costo.', { status: 400 });
  const img = await firmaGuardada(s);
  if (!img) return new Response('Primero guarde su firma en Mi firma.', { status: 400 });

  const firmante = fuente.documento?.campos?.contratante_rep_legal || fuente.plantilla.contratante_fijo.rep_legal || 'Representante legal';
  const f = datosFirma({ contenido: fuente, firmante });
  const m = modeloOtrosi(entradaModelo(fuente));
  const buffer = await renderToBuffer(PlantillaOtrosiPDF({ m, borrador: false, firma: { img, texto: f.texto } }));
  const hash = sha256(buffer);
  const ruta = `${params.id}/otrosi-${data.otrosi.numero}-habitatum-firmado-${Date.now()}.pdf`;
  const { error: e1 } = await s.storage.from('contratos-firmados').upload(ruta, buffer, { contentType: 'application/pdf' });
  if (e1) return new Response(`No se pudo guardar el PDF firmado: ${e1.message}`, { status: 500 });
  const { error: e2 } = await s.rpc('registrar_firma_habitatum', { p_tipo: 'OTROSI', p_id: params.otrosiId, p_codigo: f.codigo, p_hash: hash, p_ip: ipDe(request), p_path: ruta });
  if (e2) return new Response(e2.message, { status: 400 });
  return Response.json({ ok: true, codigo: f.codigo, hash });
}
