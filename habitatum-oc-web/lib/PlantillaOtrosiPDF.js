import fs from 'fs';
import path from 'path';
import { Document, Page, Text, View, Image, StyleSheet, Font } from '@react-pdf/renderer';
import { formatoPesos } from './calculosOC';

// ============================================================
// PDF del Otrosí al contrato (misma identidad del Documento del contrato). Antes: PDF del contrato estándar con contratista v1.0: Contrato + Anexo 1 + Anexo 2 en un solo
// documento, tamaño carta, numeración de páginas continua. Todo el texto viene del
// modelo (lib/documentoContrato.js → modeloDocumento), que a su vez lo toma de la plantilla
// guardada en la base de datos. Fuente: Liberation Sans (métrica equivalente a Arial).
// ============================================================

const CARBON = '#2e2e2e';
const DORADO = '#b88a52';
const DORADO_OSCURO = '#8a6430';
const HUESO = '#efece6';
const HUESO_CLARO = '#f7f5f1';
const GRIS = '#cdc5ba';
const SUAVE = '#6b655d';

// Liberation Sans: métrica idéntica a Arial y con todos los signos (·, ², ³, Ø) que la Helvetica
// estándar del PDF no trae. Si no se encuentra el archivo, se usa Helvetica.
let FUENTE = 'Helvetica', FUENTE_B = 'Helvetica-Bold';
try {
  const dir = path.join(process.cwd(), 'public', 'fonts');
  if (fs.existsSync(path.join(dir, 'LiberationSans-Regular.ttf'))) {
    Font.register({ family: 'Arial', fonts: [
      { src: path.join(dir, 'LiberationSans-Regular.ttf') },
      { src: path.join(dir, 'LiberationSans-Bold.ttf'), fontWeight: 'bold' },
    ] });
    Font.registerHyphenationCallback((w) => [w]);
    FUENTE = 'Arial'; FUENTE_B = 'Arial';
  }
} catch { /* Helvetica */ }
const B = FUENTE === 'Arial' ? { fontFamily: 'Arial', fontWeight: 'bold' } : { fontFamily: 'Helvetica-Bold' };

let logo = null;
try { logo = `data:image/png;base64,${fs.readFileSync(path.join(process.cwd(), 'public', 'logo-habitatum-pdf.png')).toString('base64')}`; } catch { logo = null; }

const e = StyleSheet.create({
  pagina: { paddingTop: 92, paddingBottom: 46, paddingHorizontal: 42, fontSize: 8.6, fontFamily: FUENTE, color: CARBON, lineHeight: 1.35 },
  banda: { position: 'absolute', top: 0, left: 0, right: 0, height: 66, backgroundColor: CARBON, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 42 },
  lineaDorada: { position: 'absolute', top: 66, left: 0, right: 0, height: 2.2, backgroundColor: DORADO },
  logo: { width: 24, height: 38, marginRight: 12 },
  marca: { color: 'white', fontSize: 15, ...B, letterSpacing: 1 },
  subt: { color: DORADO, fontSize: 10, marginTop: 2 },
  lineaProy: { color: '#d9d4cc', fontSize: 7.6, marginTop: 2 },
  numDer: { color: 'white', fontSize: 9, ...B, textAlign: 'right' },
  pie: { position: 'absolute', bottom: 18, left: 42, right: 42, flexDirection: 'row', justifyContent: 'space-between', fontSize: 6.8, color: SUAVE, borderTopWidth: 0.5, borderTopColor: GRIS, paddingTop: 4 },
  titulo: { fontSize: 13, ...B, textAlign: 'center' },
  subtitulo: { fontSize: 10, textAlign: 'center', color: DORADO_OSCURO, marginTop: 2, marginBottom: 12 },
  h1: { fontSize: 10, ...B, marginTop: 12, marginBottom: 6, paddingBottom: 2, borderBottomWidth: 1, borderBottomColor: DORADO },
  just: { textAlign: 'justify' },
  bandaSec: { backgroundColor: CARBON, color: 'white', ...B, fontSize: 8, paddingVertical: 3.5, paddingHorizontal: 6, marginTop: 6 },
  fila: { flexDirection: 'row', borderBottomWidth: 0.5, borderBottomColor: HUESO, borderLeftWidth: 0.5, borderRightWidth: 0.5, borderLeftColor: HUESO, borderRightColor: HUESO },
  et: { width: '31%', backgroundColor: HUESO_CLARO, padding: 4, color: SUAVE },
  va: { width: '69%', padding: 4, textAlign: 'justify' },
  th: { flexDirection: 'row', backgroundColor: CARBON, color: 'white', ...B, fontSize: 7.4, paddingVertical: 4, paddingHorizontal: 3 },
  tr: { flexDirection: 'row', paddingVertical: 3, paddingHorizontal: 3, borderBottomWidth: 0.5, borderBottomColor: HUESO, fontSize: 7.6 },
  trAlt: { flexDirection: 'row', paddingVertical: 3, paddingHorizontal: 3, borderBottomWidth: 0.5, borderBottomColor: HUESO, backgroundColor: HUESO_CLARO, fontSize: 7.6 },
  nota: { fontSize: 7.2, color: SUAVE, marginTop: 4, textAlign: 'justify' },
  clausulaT: { ...B, color: DORADO_OSCURO, fontSize: 8.8, marginTop: 8, marginBottom: 3 },
  parrafo: { textAlign: 'justify', marginBottom: 3 },
  literal: { textAlign: 'justify', marginBottom: 2.5, paddingLeft: 14 },
  firmas: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', marginTop: 10 },
  firma: { width: '46%', marginTop: 40 },
  raya: { borderTopWidth: 0.7, borderTopColor: CARBON, paddingTop: 3 },
  rol: { fontSize: 7, color: SUAVE, letterSpacing: 0.5 },
  firmaNom: { ...B, fontSize: 8.4 },
  cierre: { textAlign: 'center', color: SUAVE, fontSize: 7.5, marginTop: 22 },
  totFila: { flexDirection: 'row', justifyContent: 'flex-end', paddingVertical: 3, borderBottomWidth: 0.5, borderBottomColor: HUESO, fontSize: 8 },
  totEt: { width: '42%', paddingHorizontal: 6 },
  totPct: { width: '12%', textAlign: 'right', paddingHorizontal: 6, color: SUAVE },
  totVa: { width: '22%', textAlign: 'right', paddingHorizontal: 6 },
  totBanda: { flexDirection: 'row', justifyContent: 'flex-end', backgroundColor: CARBON, color: 'white', ...B, paddingVertical: 5, marginTop: 2, fontSize: 9 },
  check: { width: 7, height: 7, borderWidth: 0.8, borderColor: CARBON, marginRight: 7, marginTop: 1.5 },
  num: { width: 18, ...B },
});

const pesos = (v) => formatoPesos(Math.round(Number(v) || 0));
const cant = (n) => (n === null || n === undefined || n === '' ? '—' : Number(n).toLocaleString('es-CO', { maximumFractionDigits: 2 }));

function Encabezado({ m }) {
  return (
    <>
      <View style={e.banda} fixed>
        {logo && <Image src={logo} style={e.logo} />}
        <View style={{ flex: 1 }}>
          <Text style={e.marca}>HABITATUM</Text>
          <Text style={e.subt}>Otrosí al contrato de obra</Text>
          <Text style={e.lineaProy}>{[m.proyecto, `Contrato No. ${m.numero}`].filter(Boolean).join('  ·  ')}</Text>
        </View>
        <Text style={e.numDer}>Otrosí No. {m.nOt}</Text>
      </View>
      <View style={e.lineaDorada} fixed />
    </>
  );
}

function Pie({ m, nombre }) {
  return (
    <View style={e.pie} fixed>
      <Text>{m.pie}</Text>
      <Text>{nombre}</Text>
      <Text render={({ pageNumber, totalPages }) => `Página ${pageNumber} de ${totalPages}`} />
    </View>
  );
}

// 092: firma electrónica de HABITATUM (imagen sobre la línea del contratante + pie de auditoría).
function Firmas({ lista, firma }) {
  return (
    <View style={e.firmas} wrap={false}>
      {lista.map((f, i) => (
        <View key={i} style={e.firma}>
          {firma?.img && f.rol === 'EL CONTRATANTE' && /HABITATUM/i.test(f.nombre || '') ? (
            <Image src={firma.img} style={{ position: 'absolute', left: 10, top: -54, width: 120, height: 50, objectFit: 'contain', objectPosition: 'left bottom' }} />
          ) : null}
          <View style={e.raya}>
            <Text style={e.rol}>{f.rol}</Text>
            <Text style={e.firmaNom}>{f.nombre}</Text>
            <Text>{f.id}</Text>
            {f.extra ? <Text style={{ color: SUAVE }}>{f.extra}</Text> : null}
          </View>
        </View>
      ))}
    </View>
  );
}

function TablaGarantias({ m }) {
  return (
    <View style={{ marginTop: 3, marginBottom: 3 }}>
      <View style={e.th} wrap={false}>
        <Text style={{ width: '34%' }}>Amparo</Text>
        <Text style={{ width: '8%', textAlign: 'right' }}>%</Text>
        <Text style={{ width: '20%', paddingLeft: 6 }}>Base</Text>
        <Text style={{ width: '16%', textAlign: 'right' }}>Nuevo valor asegurado</Text>
        <Text style={{ width: '22%', paddingLeft: 6 }}>Vigencia</Text>
      </View>
      {m.garantias.map((g, i) => (
        <View key={g.amparo} style={i % 2 ? e.trAlt : e.tr} wrap={false}>
          <Text style={{ width: '34%' }}>{g.amparo}</Text>
          <Text style={{ width: '8%', textAlign: 'right' }}>{g.pct}</Text>
          <Text style={{ width: '20%', paddingLeft: 6 }}>{g.base}</Text>
          <Text style={{ width: '16%', textAlign: 'right' }}>{g.valor}</Text>
          <Text style={{ width: '22%', paddingLeft: 6 }}>{g.vigencia}</Text>
        </View>
      ))}
      {m.nota_garantias ? <Text style={e.nota}>{m.nota_garantias}</Text> : null}
    </View>
  );
}

export default function PlantillaOtrosiPDF({ m, borrador, firma = null }) {
  const marca = borrador ? <Text fixed style={{ position: 'absolute', top: 300, left: 60, fontSize: 64, color: '#b88a52', opacity: 0.12, transform: 'rotate(-30deg)' }}>BORRADOR</Text> : null;
  return (
    <Document title={`Otrosí No. ${m.nOt} · Contrato ${m.numero}`} author="HABITATUM S.A.S.">
      <Page size="LETTER" style={e.pagina}>
        <Encabezado m={m} />
        {marca}
        <Text style={e.titulo}>OTROSÍ No. {m.nOt} AL CONTRATO DE OBRA No. {m.numero}</Text>
        <Text style={e.subtitulo}>{m.actividad}</Text>

        <Text style={e.h1}>I. PARTES</Text>
        <Text style={e.just}>{m.partes}</Text>

        <Text style={e.h1}>II. CONSIDERACIONES</Text>
        {m.consideraciones.map((t, i) => (
          <View key={i} style={{ flexDirection: 'row', marginBottom: 3 }} wrap={false}>
            <Text style={e.num}>{i + 1}.</Text><Text style={[e.just, { flex: 1 }]}>{t}</Text>
          </View>
        ))}

        <Text style={e.h1} minPresenceAhead={60}>III. CONDICIONES DEL OTROSÍ</Text>
        {m.condiciones.map(([et, va]) => (
          <View key={et} style={e.fila} wrap={false}>
            <Text style={e.et}>{et}</Text><Text style={[e.va, et.startsWith('Valor vigente') ? B : null]}>{va}</Text>
          </View>
        ))}

        <Text style={e.h1} minPresenceAhead={60}>IV. CLÁUSULAS</Text>
        {m.clausulas.map((c) => (
          <View key={c.ordinal}>
            <Text style={e.clausulaT} minPresenceAhead={30}>CLÁUSULA {c.ordinal}. {c.titulo}</Text>
            {c.parrafos.map((p, i) => <Text key={i} style={e.parrafo}>{p}</Text>)}
            {c.tablaGarantias ? <TablaGarantias m={m} /> : null}
          </View>
        ))}

        <View wrap={false}>
          <Text style={e.h1}>V. FIRMAS</Text>
          <Text style={e.just}>Las Partes manifiestan su conformidad con el presente Otrosí y su Anexo 1, y lo suscriben en el lugar y la fecha indicados en las Condiciones del Otrosí.</Text>
          <Firmas lista={m.firmas} firma={firma} />
          {firma?.texto ? <Text style={[e.nota, { marginTop: 6 }]}>{firma.texto}</Text> : null}
        </View>
        <Text style={e.cierre}>— Sin texto posterior a esta línea —</Text>
        <Pie m={m} nombre={`Otrosí No. ${m.nOt} · Contrato No. ${m.numero}`} />
      </Page>

      <Page size="LETTER" style={e.pagina}>
        <Encabezado m={m} />
        {marca}
        <Text style={e.h1}>ANEXO 1. A. Ítems que se adicionan al contrato</Text>
        {m.items.length ? (
          <>
            <View style={e.th}>
              <Text style={{ width: '7%' }}>Ítem</Text><Text style={{ width: '45%' }}>Descripción de la actividad</Text>
              <Text style={{ width: '6%' }}>Un</Text><Text style={{ width: '10%', textAlign: 'right' }}>Cant.</Text>
              <Text style={{ width: '14%', textAlign: 'right' }}>V. unitario</Text><Text style={{ width: '18%', textAlign: 'right' }}>V. total</Text>
            </View>
            {m.items.map((it, i) => (
              <View key={it.codigo + i} style={i % 2 ? e.trAlt : e.tr} wrap={false}>
                <Text style={{ width: '7%' }}>{it.codigo || ''}</Text>
                <Text style={{ width: '45%', paddingRight: 4 }}>{it.descripcion}</Text>
                <Text style={{ width: '6%' }}>{it.unidad || ''}</Text>
                <Text style={{ width: '10%', textAlign: 'right' }}>{cant(it.cantidad)}</Text>
                <Text style={{ width: '14%', textAlign: 'right' }}>{pesos(it.valor_unitario)}</Text>
                <Text style={{ width: '18%', textAlign: 'right' }}>{pesos(Number(it.cantidad || 0) * Number(it.valor_unitario || 0))}</Text>
              </View>
            ))}
          </>
        ) : <Text style={e.nota}>Este Otrosí no adiciona ítems nuevos.</Text>}

        {m.cambios.length > 0 && (
          <View>
            <Text style={e.h1} minPresenceAhead={60}>B. Ítems del contrato que se modifican</Text>
            <View style={e.th} wrap={false}>
              <Text style={{ width: '7%' }}>Ítem</Text><Text style={{ width: '33%' }}>Descripción</Text>
              <Text style={{ width: '10%', textAlign: 'right' }}>Cant. ant.</Text><Text style={{ width: '10%', textAlign: 'right' }}>Cant. nueva</Text>
              <Text style={{ width: '12%', textAlign: 'right' }}>V.U. ant.</Text><Text style={{ width: '12%', textAlign: 'right' }}>V.U. nuevo</Text>
              <Text style={{ width: '16%', textAlign: 'right' }}>Diferencia</Text>
            </View>
            {m.cambios.map((it, i) => (
              <View key={it.codigo + i} style={i % 2 ? e.trAlt : e.tr} wrap={false}>
                <Text style={{ width: '7%' }}>{it.codigo || ''}</Text>
                <Text style={{ width: '33%', paddingRight: 4 }}>{it.descripcion}</Text>
                <Text style={{ width: '10%', textAlign: 'right' }}>{cant(it.cantidad_anterior)}</Text>
                <Text style={{ width: '10%', textAlign: 'right' }}>{cant(it.cantidad_nueva)}</Text>
                <Text style={{ width: '12%', textAlign: 'right' }}>{pesos(it.valor_unitario_anterior)}</Text>
                <Text style={{ width: '12%', textAlign: 'right' }}>{pesos(it.valor_unitario_nuevo)}</Text>
                <Text style={{ width: '16%', textAlign: 'right' }}>{pesos(it.cantidad_nueva * it.valor_unitario_nuevo - it.cantidad_anterior * it.valor_unitario_anterior)}</Text>
              </View>
            ))}
          </View>
        )}

        <View wrap={false} style={{ marginTop: 6 }}>
          {m.totales.map(([et, pc, v]) => (
            <View key={et} style={e.totFila}>
              <Text style={e.totEt}>{et}</Text><Text style={e.totPct}>{pc}</Text><Text style={e.totVa}>{pesos(v)}</Text>
            </View>
          ))}
          <View style={e.totBanda}>
            <Text style={{ width: '54%', paddingHorizontal: 6 }}>VALOR DEL OTROSÍ No. {m.nOt}</Text>
            <Text style={{ width: '22%', textAlign: 'right', paddingHorizontal: 6 }}>{pesos(m.v.total)}</Text>
          </View>
        </View>

        <View wrap={false}>
          <Text style={e.h1}>{m.cambios.length ? 'C' : 'B'}. Valor vigente del contrato</Text>
          <View style={e.th}>
            <Text style={{ width: '40%' }}>Concepto</Text>
            <Text style={{ width: '20%', textAlign: 'right' }}>{m.conImp ? 'Antes de impuestos' : ''}</Text>
            <Text style={{ width: '20%', textAlign: 'right' }}>{m.conImp ? 'Impuestos' : ''}</Text>
            <Text style={{ width: '20%', textAlign: 'right' }}>Total</Text>
          </View>
          {m.resumen.map(([et, b, im, t], i) => (
            <View key={et} style={i % 2 ? e.trAlt : e.tr}>
              <Text style={{ width: '40%' }}>{et}</Text>
              <Text style={{ width: '20%', textAlign: 'right' }}>{m.conImp ? pesos(b) : ''}</Text>
              <Text style={{ width: '20%', textAlign: 'right' }}>{m.conImp ? pesos(im) : ''}</Text>
              <Text style={{ width: '20%', textAlign: 'right' }}>{pesos(t)}</Text>
            </View>
          ))}
          <View style={[e.th, { fontSize: 8.4 }]}>
            <Text style={{ width: '40%' }}>VALOR VIGENTE DEL CONTRATO</Text>
            <Text style={{ width: '20%', textAlign: 'right' }}>{m.conImp ? pesos(m.v.base_vigente) : ''}</Text>
            <Text style={{ width: '20%', textAlign: 'right' }}>{m.conImp ? pesos(m.v.total_vigente - m.v.base_vigente) : ''}</Text>
            <Text style={{ width: '20%', textAlign: 'right' }}>{pesos(m.v.total_vigente)}</Text>
          </View>
        </View>
        <Firmas lista={m.firmas} firma={firma} />
        {firma?.texto ? <Text style={[e.nota, { marginTop: 6 }]}>{firma.texto}</Text> : null}
        <Pie m={m} nombre={`Anexo 1 · Otrosí No. ${m.nOt} · Contrato No. ${m.numero}`} />
      </Page>
    </Document>
  );
}
