import { renderToBuffer } from '@react-pdf/renderer';
import PlantillaDocumentoContratoPDF from '@/lib/PlantillaDocumentoContratoPDF';
import { precargar, modeloDocumento } from '@/lib/documentoContrato';
import { clienteConToken, ipDe, firmaGuardada, datosFirma, sha256 } from '@/lib/firmaHabitatum';

// 092 · Firmar el documento del contrato con la firma guardada del representante legal (solo admin, todo costo).
export const dynamic = 'force-dynamic';
export const fetchCache = 'force-no-store'; // nunca reutilizar respuestas de Supabase guardadas en caché

export async function POST(request, { params }) {
  const s = clienteConToken(request);
  if (!s) return new Response('Inicie sesión.', { status: 401 });
  const { data: esAdmin } = await s.rpc('es_admin');
  if (!esAdmin) return new Response('Solo el administrador puede firmar como representante legal.', { status: 403 });
  const { data, error } = await s.rpc('documento_contrato_datos', { p_contrato: params.id });
  if (error || !data) return new Response(error?.message || 'Contrato no encontrado', { status: 404 });
  if (data.documento?.estado !== 'GENERADO' || !data.snapshot) return new Response('Solo se firma un contrato en estado Generado.', { status: 400 });
  const P = data.snapshot?.plantilla?.contenido;
  if (!P?.contratante_fijo) return new Response('HABITATUM firma como contratante solo en obras todo costo.', { status: 400 });
  const img = await firmaGuardada(s);
  if (!img) return new Response('Primero guarde su firma en Mi firma.', { status: 400 });

  const form = precargar(data.snapshot);
  const firmante = form?.campos?.contratante_rep_legal || P.contratante_fijo.rep_legal || 'Representante legal';
  const f = datosFirma({ contenido: data.snapshot, firmante });
  const m = modeloDocumento(data.snapshot, form);
  const buffer = await renderToBuffer(PlantillaDocumentoContratoPDF({ m, borrador: false, firma: { img, texto: f.texto } }));
  const hash = sha256(buffer);
  const ruta = `${params.id}/habitatum-firmado-${Date.now()}.pdf`;
  const { error: e1 } = await s.storage.from('contratos-firmados').upload(ruta, buffer, { contentType: 'application/pdf' });
  if (e1) return new Response(`No se pudo guardar el PDF firmado: ${e1.message}`, { status: 500 });
  const { error: e2 } = await s.rpc('registrar_firma_habitatum', { p_tipo: 'CONTRATO', p_id: params.id, p_codigo: f.codigo, p_hash: hash, p_ip: ipDe(request), p_path: ruta });
  if (e2) return new Response(e2.message, { status: 400 });
  return Response.json({ ok: true, codigo: f.codigo, hash });
}
