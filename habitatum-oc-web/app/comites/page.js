'use client';
// 095 · Comités de Obra (Entrega 1): lista de comités de la obra y lo que llegó por Telegram (asistentes, textos,
// notas de voz transcritas y fotos). La clasificación por temas, el editor del acta y el PDF llegan en las entregas 2 y 3.
import { useEffect, useState } from 'react';
import { useUsuarioActual } from '@/lib/useUsuarioActual';
import { useProyectoActual } from '@/lib/useProyectoActual';
import { crearClienteSupabase } from '@/lib/supabaseClient';
import NavBar from '@/components/NavBar';

const ESTADOS = {
  ABIERTO: ['En curso', 'bg-amber-100 text-amber-900'],
  CERRADO: ['Cerrado · pendiente de revisión', 'bg-blue-100 text-blue-800'],
  DEFINITIVA: ['Acta definitiva', 'bg-green-100 text-green-800'],
};
const fechaLarga = (f) => (f ? new Date(`${f}T12:00:00`).toLocaleDateString('es-CO', { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' }) : '');
const hora = (t) => (t ? String(t).slice(0, 5) : '');

export default function Comites() {
  const { usuario, cargando } = useUsuarioActual();
  const { proyecto, cargando: cargandoProyecto } = useProyectoActual();
  const [comites, setComites] = useState(null);
  const [sel, setSel] = useState(null);
  const [detalle, setDetalle] = useState(null);
  const [urls, setUrls] = useState({});
  const permitido = ['admin', 'operativo'].includes(usuario?.rol);

  useEffect(() => {
    if (!proyecto || !permitido) return;
    (async () => {
      const s = crearClienteSupabase();
      const { data } = await s.from('comites_obra').select('*').eq('proyecto_id', proyecto.id).order('numero', { ascending: false });
      setComites(data || []);
      if (data?.length) setSel((x) => x || data[0].id);
    })();
  }, [proyecto?.id, permitido]); // eslint-disable-line

  useEffect(() => {
    if (!sel) return;
    (async () => {
      setDetalle(null);
      const s = crearClienteSupabase();
      const [{ data: asistentes }, { data: mensajes }] = await Promise.all([
        s.from('comite_asistentes').select('*').eq('comite_id', sel).order('orden'),
        s.from('comite_mensajes').select('*').eq('comite_id', sel).order('enviado_en'),
      ]);
      setDetalle({ asistentes: asistentes || [], mensajes: mensajes || [] });
      const rutas = (mensajes || []).filter((m) => m.archivo_path).map((m) => m.archivo_path);
      if (rutas.length) {
        const { data: firmadas } = await s.storage.from('comites').createSignedUrls(rutas, 3600);
        const m = {};
        (firmadas || []).forEach((f) => { if (f.signedUrl) m[f.path] = f.signedUrl; });
        setUrls(m);
      }
    })();
  }, [sel]);

  if (cargando || !usuario || cargandoProyecto || !proyecto) return null;
  const c = comites?.find((x) => x.id === sel);

  return (
    <div>
      <NavBar usuario={usuario} proyecto={proyecto} />
      <main className="p-4 sm:p-8 max-w-6xl mx-auto">
        <div className="mb-6">
          <h1 className="text-2xl font-semibold">Comités de Obra</h1>
          <p className="text-sm text-neutral-500">{proyecto.nombre}</p>
        </div>
        {!permitido ? <p className="text-sm text-neutral-600">Solo administradores y operativos.</p> : (
          <>
            {!proyecto.telegram_chat_id_comites && (
              <div className="bg-amber-50 border border-amber-300 text-amber-900 rounded-lg p-4 text-sm mb-4">
                Esta obra todavía no tiene el tema <b>📋 Comités</b> de Telegram vinculado. Escriba cualquier mensaje en ese tema del
                grupo de la obra y vincúlelo en <b>Proyectos → Grupos y temas de Telegram por vincular → 📋 Comités</b>.
              </div>
            )}
            {comites === null ? <p className="text-sm text-neutral-500">Cargando…</p> : comites.length === 0 ? (
              <div className="bg-white border rounded-lg p-6 text-sm text-neutral-600">
                <p className="font-medium mb-2">Aún no hay comités en esta obra.</p>
                <p>En el tema <b>📋 Comités</b> del grupo de Telegram de la obra escriba <b>/iniciocomite</b>, responda con los asistentes,
                  envíe los puntos (texto, notas de voz o fotos con descripción) y al terminar escriba <b>/cerrarcomite</b>.</p>
              </div>
            ) : (
              <div className="grid md:grid-cols-[260px_1fr] gap-4">
                <div className="space-y-2">
                  {comites.map((x) => (
                    <button key={x.id} onClick={() => setSel(x.id)}
                      className={`w-full text-left bg-white border rounded-lg p-3 hover:border-dorado ${sel === x.id ? 'border-dorado shadow' : ''}`}>
                      <p className="font-medium">Comité No. {x.numero}</p>
                      <p className="text-xs text-neutral-500">{fechaLarga(x.fecha)} · {hora(x.hora_inicio)}{x.hora_fin ? `–${hora(x.hora_fin)}` : ''}</p>
                      <span className={`inline-block mt-1 text-[11px] px-2 py-0.5 rounded-full ${ESTADOS[x.estado]?.[1]}`}>{ESTADOS[x.estado]?.[0]}</span>
                    </button>
                  ))}
                </div>

                <div className="bg-white border rounded-lg p-4 sm:p-6 min-w-0">
                  {!c || !detalle ? <p className="text-sm text-neutral-500">Cargando…</p> : (
                    <div className="space-y-5">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <h2 className="text-lg font-semibold">Acta de Comité de Obra No. {c.numero}</h2>
                          <p className="text-sm text-neutral-600">{fechaLarga(c.fecha)} · {hora(c.hora_inicio)}{c.hora_fin ? ` a ${hora(c.hora_fin)}` : ' (en curso)'} · Lugar: {c.lugar}</p>
                        </div>
                        <span className={`text-xs px-2 py-1 rounded-full ${ESTADOS[c.estado]?.[1]}`}>{ESTADOS[c.estado]?.[0]}</span>
                      </div>

                      <section>
                        <h3 className="text-xs uppercase tracking-wide text-neutral-500 mb-2">Participantes</h3>
                        {detalle.asistentes.length ? (
                          <ol className="text-sm list-decimal pl-5 space-y-0.5">
                            {detalle.asistentes.map((a) => <li key={a.id}>{a.nombre}{a.cargo ? <span className="text-neutral-500"> — {a.cargo}</span> : null}</li>)}
                          </ol>
                        ) : <p className="text-sm text-neutral-500">Sin asistentes registrados.</p>}
                      </section>

                      <section>
                        <h3 className="text-xs uppercase tracking-wide text-neutral-500 mb-2">Lo que llegó por Telegram ({detalle.mensajes.length})</h3>
                        <p className="text-xs text-neutral-500 mb-3">La clasificación por temas y el borrador del acta se activan en la siguiente entrega.</p>
                        <div className="space-y-3">
                          {detalle.mensajes.map((m) => (
                            <div key={m.id} className="border rounded-lg p-3 text-sm">
                              <p className="text-[11px] text-neutral-500 mb-1">
                                {m.tipo === 'VOZ' ? '🎙 Nota de voz' : m.tipo === 'FOTO' ? '📷 Foto' : '💬 Texto'} · {m.autor || '—'} · {new Date(m.enviado_en).toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit' })}
                              </p>
                              {m.tipo === 'FOTO' && urls[m.archivo_path] && (
                                <a href={urls[m.archivo_path]} target="_blank" rel="noreferrer"><img src={urls[m.archivo_path]} alt="" className="max-h-56 rounded mb-2" /></a>
                              )}
                              {m.tipo === 'VOZ' && (
                                <>
                                  {urls[m.archivo_path] && <audio controls src={urls[m.archivo_path]} className="w-full mb-2" />}
                                  {m.transcripcion ? <p className="whitespace-pre-wrap">{m.transcripcion}</p> : <p className="text-amber-800">Sin transcripción (la IA no respondió).</p>}
                                </>
                              )}
                              {m.texto && <p className="whitespace-pre-wrap">{m.texto}</p>}
                            </div>
                          ))}
                          {detalle.mensajes.length === 0 && <p className="text-sm text-neutral-500">Sin mensajes todavía.</p>}
                        </div>
                      </section>
                    </div>
                  )}
                </div>
              </div>
            )}
          </>
        )}
      </main>
    </div>
  );
}
