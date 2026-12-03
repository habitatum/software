'use client';
import { useEffect, useState } from 'react';
import { useUsuarioActual } from '@/lib/useUsuarioActual';
import { useProyectoActual } from '@/lib/useProyectoActual';
import { crearClienteSupabase } from '@/lib/supabaseClient';
import NavBar from '@/components/NavBar';

// 092 · Firma guardada del representante legal (solo admin). Se guarda en el bucket privado `firmas` y se usa
// con "Firmar con mi firma guardada" en contratos y otrosíes de obras todo costo. Nunca queda en una URL pública.
export default function MiFirma() {
  const { usuario, cargando } = useUsuarioActual();
  const { proyecto } = useProyectoActual();
  const [url, setUrl] = useState(null);
  const [fecha, setFecha] = useState(null);
  const [archivo, setArchivo] = useState(null);
  const [previa, setPrevia] = useState(null);
  const [error, setError] = useState('');
  const [aviso, setAviso] = useState('');
  const [guardando, setGuardando] = useState(false);
  const esAdmin = usuario?.rol === 'admin';

  async function cargar() {
    const s = crearClienteSupabase();
    const { data } = await s.from('firmas_usuario').select('path, actualizada_en').eq('usuario_id', usuario.id).maybeSingle();
    if (data?.path) {
      const { data: u } = await s.storage.from('firmas').createSignedUrl(data.path, 300);
      setUrl(u?.signedUrl || null);
      setFecha(data.actualizada_en);
    } else { setUrl(null); setFecha(null); }
  }
  useEffect(() => { if (usuario && esAdmin) cargar(); }, [usuario]); // eslint-disable-line

  function elegir(e) {
    const f = e.target.files?.[0] || null;
    setError(''); setAviso('');
    if (f && f.type !== 'image/png') { setError('La firma debe ser un PNG (idealmente con fondo transparente).'); return; }
    if (f && f.size > 2 * 1024 * 1024) { setError('La imagen no puede pasar de 2 MB.'); return; }
    setArchivo(f);
    setPrevia(f ? URL.createObjectURL(f) : null);
  }

  async function guardar() {
    if (!archivo) return;
    if (url) {
      if (!window.confirm('¿Reemplazar tu firma guardada? Los próximos contratos y otrosíes se firmarán con la nueva.')) return;
      if (!window.confirm('Confirma de nuevo: se reemplaza la firma del representante legal. ¿Continuar?')) return;
    }
    setGuardando(true); setError('');
    try {
      const s = crearClienteSupabase();
      const ruta = `${usuario.id}/firma-${Date.now()}.png`;
      const { error: e1 } = await s.storage.from('firmas').upload(ruta, archivo, { contentType: 'image/png' });
      if (e1) throw e1;
      const { error: e2 } = await s.rpc('guardar_mi_firma', { p_path: ruta });
      if (e2) throw e2;
      setArchivo(null); setPrevia(null);
      setAviso('Firma guardada.');
      await cargar();
    } catch (e) { setError(e.message || String(e)); }
    setGuardando(false);
  }

  if (cargando || !usuario) return null;
  return (
    <div>
      <NavBar usuario={usuario} proyecto={proyecto} />
      <main className="p-4 sm:p-8 max-w-2xl mx-auto space-y-5">
        <h1 className="text-2xl font-semibold">Mi firma</h1>
        {!esAdmin ? (
          <p className="text-sm text-neutral-600">Solo el administrador (representante legal) tiene firma guardada.</p>
        ) : (
          <>
            <p className="text-sm text-neutral-600">
              Tu firma se usa con el botón <b>Firmar con mi firma guardada</b> en los contratos y otrosíes de obras todo costo
              (bloque de HABITATUM). Está en un almacenamiento privado: solo tú la ves y la usas.
            </p>
            <section className="bg-white border rounded-lg p-5 space-y-3">
              <h2 className="font-medium">Firma actual</h2>
              {url ? (
                <>
                  <div className="border rounded bg-white p-3 inline-block"><img src={url} alt="Firma guardada" className="max-h-32" /></div>
                  <p className="text-xs text-neutral-500">Guardada el {new Date(fecha).toLocaleString('es-CO')}</p>
                </>
              ) : <p className="text-sm text-amber-800">Todavía no has guardado tu firma.</p>}
            </section>
            <section className="bg-white border rounded-lg p-5 space-y-3">
              <h2 className="font-medium">{url ? 'Reemplazar firma' : 'Guardar firma'}</h2>
              <input type="file" accept="image/png" onChange={elegir} className="text-sm" />
              {previa && <div className="border rounded bg-white p-3 inline-block"><img src={previa} alt="Vista previa" className="max-h-32" /></div>}
              <div>
                <button onClick={guardar} disabled={!archivo || guardando} className="bg-carbon text-hueso px-4 py-2 rounded text-sm disabled:opacity-50">
                  {guardando ? 'Guardando…' : url ? 'Reemplazar firma' : 'Guardar firma'}
                </button>
              </div>
            </section>
            {error && <p className="text-red-600 text-sm bg-red-50 border border-red-200 rounded p-3">{error}</p>}
            {aviso && <p className="text-green-800 text-sm bg-green-50 border border-green-200 rounded p-3">{aviso}</p>}
          </>
        )}
      </main>
    </div>
  );
}
