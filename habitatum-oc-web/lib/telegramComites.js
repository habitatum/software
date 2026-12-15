// 095 · Bot de Telegram: Comités de Obra (tema 📋 Comités del grupo de la obra).
// Flujo: /iniciocomite → el bot pide asistentes → el equipo envía los puntos (texto, notas de voz, fotos con
// descripción) → /cerrarcomite → el comité queda cargado en la App para revisión.
// El bot no responde cada mensaje (solo lo marca con ✍) para no llenar el chat.
import { telegramFetch, descargarArchivoTelegram, llamarGemini, escaparHTML } from '@/lib/telegramComun';

const OFFSET_COLOMBIA_MS = 5 * 3600 * 1000;
function fechaHoraColombia(segundosUnix) {
  const d = new Date((segundosUnix || Date.now() / 1000) * 1000 - OFFSET_COLOMBIA_MS).toISOString();
  return { fecha: d.slice(0, 10), hora: d.slice(11, 19) };
}
const normalizar = (t) => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
const autorDe = (m) => [m.from?.first_name, m.from?.last_name].filter(Boolean).join(' ') || m.from?.username || null;

// "/iniciocomite", "/iniciocomite@bot", "Inicio comité", "Iniciar comite" …
function esInicio(texto) {
  const t = normalizar(texto);
  return /^\/inicio_?comite(@\w+)?$/.test(t) || /^\/?inici(o|ar)\s+(de\s+)?comite$/.test(t);
}
function esCierre(texto) {
  const t = normalizar(texto);
  return /^\/cerrar_?comite(@\w+)?$/.test(t) || /^\/?(cerrar|fin|finalizar|cierre)\s+(de\s+)?(el\s+)?comite$/.test(t);
}

// "Nombre – Cargo / Empresa" (un asistente por línea; el guion puede ser -, – o —).
export function parsearAsistentes(texto) {
  return String(texto || '')
    .split(/\n|;/)
    .map((l) => l.replace(/^\s*(\d+[.)-]?|[-•*])\s+/, '').trim())
    .filter(Boolean)
    .map((l) => {
      const m = l.match(/^(.+?)\s+[-–—]\s+(.+)$/) || l.match(/^(.+?),\s*(.+)$/);
      return m ? { nombre: m[1].trim(), cargo: m[2].trim() } : { nombre: l, cargo: null };
    })
    .slice(0, 30);
}

async function transcribirAudio(buffer, mime) {
  const texto = await llamarGemini([
    { inline_data: { mime_type: mime || 'audio/ogg', data: buffer.toString('base64') } },
    { text: 'Transcribe fielmente en español esta nota de voz de un comité de obra de construcción en Colombia. '
      + 'Devuelve solo la transcripción, con puntuación, sin comentarios ni encabezados. Si no se entiende algo, escribe [inaudible].' },
  ], { presupuestoMs: 40000 });
  return texto ? texto.trim() : null;
}

export async function procesarMensajeComites(supabase, mensaje, proyecto, threadId) {
  const chatId = String(mensaje.chat.id);
  const texto = (mensaje.text || mensaje.caption || '').trim();
  const enviar = (html, extra = {}) => telegramFetch('sendMessage', {
    chat_id: chatId, text: html, parse_mode: 'HTML',
    ...(threadId ? { message_thread_id: threadId } : {}), ...extra,
  });
  const marcar = (emoji = '✍') => telegramFetch('setMessageReaction', {
    chat_id: chatId, message_id: mensaje.message_id, reaction: [{ type: 'emoji', emoji }],
  });
  const { fecha, hora } = fechaHoraColombia(mensaje.date);
  const { data: abierto } = await supabase.from('comites_obra').select('*')
    .eq('proyecto_id', proyecto.id).eq('estado', 'ABIERTO').maybeSingle();

  // ---- Abrir ----
  if (esInicio(mensaje.text)) {
    if (abierto) {
      return enviar(`ℹ️ Ya está abierto el <b>Comité No. ${abierto.numero}</b> de ${escaparHTML(proyecto.nombre)}. Para cerrarlo escriba /cerrarcomite.`);
    }
    const { data: c, error } = await supabase.rpc('abrir_comite', {
      p_proyecto: proyecto.id, p_chat: chatId, p_thread: threadId || null, p_autor: autorDe(mensaje), p_fecha: fecha, p_hora: hora,
    });
    if (error || !c) return enviar(`⚠️ No se pudo abrir el comité: ${escaparHTML(error?.message || 'sin respuesta')}`);
    const { data: previo } = await supabase.from('comites_obra').select('id, numero')
      .eq('proyecto_id', proyecto.id).lt('numero', c.numero).order('numero', { ascending: false }).limit(1).maybeSingle();
    let teclado;
    if (previo) {
      const { count } = await supabase.from('comite_asistentes').select('id', { count: 'exact', head: true }).eq('comite_id', previo.id);
      if (count) teclado = { inline_keyboard: [[{ text: `👥 Mismos del Comité No. ${previo.numero} (${count})`, callback_data: `cm:mismos:${c.id}` }]] };
    }
    return enviar(
      `📋 <b>Comité No. ${c.numero}</b> · ${escaparHTML(proyecto.nombre)} abierto (${fecha.split('-').reverse().join('/')} · ${hora.slice(0, 5)}).\n\n`
      + '¿Quiénes asisten? Escriban un asistente por línea:\n<i>Nombre – Cargo / Empresa</i>',
      teclado ? { reply_markup: teclado } : {}
    );
  }

  // ---- Cerrar ----
  if (esCierre(mensaje.text)) {
    if (!abierto) return enviar('ℹ️ No hay ningún comité abierto. Para abrir uno escriba /iniciocomite.');
    const { data: msgs } = await supabase.from('comite_mensajes').select('tipo').eq('comite_id', abierto.id);
    const n = { TEXTO: 0, VOZ: 0, FOTO: 0 };
    (msgs || []).forEach((m) => { n[m.tipo] = (n[m.tipo] || 0) + 1; });
    const { error } = await supabase.from('comites_obra').update({
      estado: 'CERRADO', hora_fin: hora, cerrado_por: autorDe(mensaje), cerrado_en: new Date().toISOString(),
    }).eq('id', abierto.id).eq('estado', 'ABIERTO');
    if (error) return enviar(`⚠️ No se pudo cerrar el comité: ${escaparHTML(error.message)}`);
    const total = (msgs || []).length;
    return enviar(
      `✅ <b>Comité No. ${abierto.numero}</b> cerrado y cargado en la App HABITATUM.\n`
      + `${total} mensaje${total === 1 ? '' : 's'}: ${n.TEXTO} de texto, ${n.VOZ} nota${n.VOZ === 1 ? '' : 's'} de voz, ${n.FOTO} foto${n.FOTO === 1 ? '' : 's'}.\n`
      + 'Queda pendiente de revisión en <b>Comités de Obra</b>.'
    );
  }

  if (!abierto) return; // fuera de un comité el bot no hace nada
  if (/^\//.test(mensaje.text || '')) return; // otros comandos

  // ---- Asistentes (primer mensaje de texto después de abrir) ----
  if (abierto.fase === 'ASISTENTES' && mensaje.text) {
    const lista = parsearAsistentes(mensaje.text);
    if (lista.length) {
      await supabase.from('comite_asistentes').insert(lista.map((a, i) => ({ comite_id: abierto.id, orden: i + 1, ...a })));
    }
    await supabase.from('comites_obra').update({ fase: 'CAPTURA' }).eq('id', abierto.id);
    return enviar(
      `👥 ${lista.length} asistente${lista.length === 1 ? '' : 's'} registrado${lista.length === 1 ? '' : 's'}:\n`
      + lista.map((a, i) => `${i + 1}. ${escaparHTML(a.nombre)}${a.cargo ? ` — ${escaparHTML(a.cargo)}` : ''}`).join('\n')
      + '\n\nYa pueden enviar los puntos del comité (texto, notas de voz o fotos con descripción). Al terminar: /cerrarcomite'
    );
  }

  // ---- Puntos del comité ----
  const base = { comite_id: abierto.id, telegram_message_id: mensaje.message_id, autor: autorDe(mensaje), enviado_en: new Date((mensaje.date || Date.now() / 1000) * 1000).toISOString() };
  const carpeta = `${proyecto.id}/${abierto.id}`;
  if (abierto.fase === 'ASISTENTES') await supabase.from('comites_obra').update({ fase: 'CAPTURA' }).eq('id', abierto.id);

  const audio = mensaje.voice || mensaje.audio;
  if (audio) {
    const archivo = await descargarArchivoTelegram(audio.file_id);
    if (!archivo) return marcar('🤔');
    const ext = (archivo.ruta.split('.').pop() || 'ogg').toLowerCase();
    const ruta = `${carpeta}/${mensaje.message_id}.${ext}`;
    await supabase.storage.from('comites').upload(ruta, archivo.buffer, { contentType: audio.mime_type || 'audio/ogg', upsert: true });
    const transcripcion = await transcribirAudio(archivo.buffer, audio.mime_type || 'audio/ogg');
    await supabase.from('comite_mensajes').upsert({ ...base, tipo: 'VOZ', texto: mensaje.caption || null, transcripcion, archivo_path: ruta }, { onConflict: 'comite_id,telegram_message_id' });
    return marcar(transcripcion ? '✍' : '🤔');
  }

  const foto = mensaje.photo?.length ? mensaje.photo[mensaje.photo.length - 1]
    : (mensaje.document && /^image\//.test(mensaje.document.mime_type || '') ? mensaje.document : null);
  if (foto) {
    const archivo = await descargarArchivoTelegram(foto.file_id);
    if (!archivo) return marcar('🤔');
    const ruta = `${carpeta}/${mensaje.message_id}.jpg`;
    await supabase.storage.from('comites').upload(ruta, archivo.buffer, { contentType: 'image/jpeg', upsert: true });
    await supabase.from('comite_mensajes').upsert({ ...base, tipo: 'FOTO', texto: mensaje.caption || null, archivo_path: ruta }, { onConflict: 'comite_id,telegram_message_id' });
    return marcar('✍');
  }

  if (mensaje.text) {
    await supabase.from('comite_mensajes').upsert({ ...base, tipo: 'TEXTO', texto: mensaje.text }, { onConflict: 'comite_id,telegram_message_id' });
    return marcar('✍');
  }
}

// Botón "👥 Mismos del comité anterior".
export async function procesarCallbackComites(supabase, cb) {
  const [, accion, comiteId] = String(cb.data || '').split(':');
  const contestar = (t) => telegramFetch('answerCallbackQuery', { callback_query_id: cb.id, ...(t ? { text: t } : {}) });
  if (accion !== 'mismos') return contestar();
  const { data: c } = await supabase.from('comites_obra').select('*').eq('id', comiteId).maybeSingle();
  if (!c || c.estado !== 'ABIERTO' || c.chat_id !== String(cb.message?.chat?.id || '')) return contestar('Este comité ya no está abierto.');
  if (c.fase !== 'ASISTENTES') return contestar('Los asistentes ya fueron registrados.');
  const { data: previo } = await supabase.from('comites_obra').select('id, numero')
    .eq('proyecto_id', c.proyecto_id).lt('numero', c.numero).order('numero', { ascending: false }).limit(1).maybeSingle();
  const { data: lista } = previo
    ? await supabase.from('comite_asistentes').select('nombre, cargo, orden').eq('comite_id', previo.id).order('orden')
    : { data: [] };
  if (!lista?.length) return contestar('El comité anterior no tiene asistentes.');
  await supabase.from('comite_asistentes').insert(lista.map((a) => ({ comite_id: c.id, orden: a.orden, nombre: a.nombre, cargo: a.cargo })));
  await supabase.from('comites_obra').update({ fase: 'CAPTURA' }).eq('id', c.id);
  await contestar('Asistentes registrados');
  return telegramFetch('editMessageText', {
    chat_id: c.chat_id, message_id: cb.message.message_id, parse_mode: 'HTML',
    text: `📋 <b>Comité No. ${c.numero}</b> abierto.\n\n👥 Asistentes (los mismos del Comité No. ${previo.numero}):\n`
      + lista.map((a, i) => `${i + 1}. ${escaparHTML(a.nombre)}${a.cargo ? ` — ${escaparHTML(a.cargo)}` : ''}`).join('\n')
      + '\n\nYa pueden enviar los puntos del comité (texto, notas de voz o fotos con descripción). Al terminar: /cerrarcomite',
  });
}
