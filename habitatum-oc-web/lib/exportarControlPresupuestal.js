'use client';
import ExcelJS from 'exceljs';

// Paleta de marca HABITATUM (igual a tailwind.config.js: carbon / dorado /
// gris-calido / hueso). Todo el Excel exportado debe usar SIEMPRE estos
// colores, nunca colores genéricos.
const CARBON = 'FF2E2E2E';
const DORADO = 'FFB88A52';
const GRIS_CALIDO = 'FFCDC5BA';
const HUESO = 'FFEFECE6';
const DORADO_CLARO = 'FFF0E2D0'; // tinte suave de dorado, para resaltar la columna acumulada

const BORDE_FINO = { style: 'thin', color: { argb: 'FFB9AFA0' } };

function estilizarCelda(celda, { negrita = false, relleno, colorTexto, alineacion = 'right', numero = true } = {}) {
  celda.font = { bold: negrita, color: colorTexto ? { argb: colorTexto } : undefined };
  celda.alignment = { horizontal: alineacion, vertical: 'middle' };
  celda.border = { top: BORDE_FINO, bottom: BORDE_FINO, left: BORDE_FINO, right: BORDE_FINO };
  if (relleno) celda.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: relleno } };
  if (numero) celda.numFmt = '#,##0';
}

// Convierte un número de columna (1 = A, 27 = AA, ...) a su letra de Excel,
// para poder escribir fórmulas con referencias de celda (=F12/D12, etc).
function columnaLetra(n) {
  let s = '';
  let num = n;
  while (num > 0) {
    const m = (num - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    num = Math.floor((num - 1) / 26);
  }
  return s;
}

// Construye y descarga el Excel de Control Presupuestal por cortes, replicando
// el formato de referencia: columnas base del presupuesto + un bloque de 3
// columnas (Cantidad / Vr Unitario / Vr Parcial) por cada corte cerrado hasta
// el elegido + un bloque de Total acumulado + totales generales (incluyendo el
// total de cada corte y del acumulado, no solo del presupuesto). Incluye
// además la hoja de detalle del corte que se exporta (solo la suya), la hoja
// de Órdenes de Compra de ese corte y la hoja ANTICIPOS.
//
// La columna PRESUPUESTO (base) es siempre un valor fijo, sin fórmulas: es
// el contrato/presupuesto original, no se toca desde aquí (excepto en la
// fila de ADMINISTRACIÓN, donde esa columna es la celda editable del %).
//
// Las columnas de cada CORTE y del ACUMULADO sí llevan FÓRMULAS reales de
// Excel (para que el usuario pueda auditar/editar en el propio archivo):
//   - Vr Unitario de cada ítem = Vr Parcial / Cantidad (de esa misma columna).
//   - Vr Parcial de cada Capítulo, por corte = suma de sus ítems (nunca de
//     otro Capítulo) en la columna de ese corte.
//   - TOTAL COSTOS DIRECTOS / INDIRECTOS, por corte = suma de los ítems de
//     esa categoría (nunca de las filas de Capítulo, para no sumar doble).
//   - ANTICIPOS PENDIENTES, por corte = variación del saldo de anticipos en
//     ese periodo (saldo al cierre de este corte - saldo al cierre del
//     corte anterior), para que sea sumable sin duplicar.
//   - ADMINISTRACIÓN, por corte = (TOTAL COSTOS DIRECTOS + ANTICIPOS
//     PENDIENTES DE AMORTIZAR de ese corte) × % —
//     el % se escribe siempre a mano en la celda de "Presupuesto" de esa
//     fila (columna F) y aplica igual a todas las columnas.
//   - (La fila TOTAL CONTROL PRESUPUESTAL se eliminó el 06/10/2026.)
//   - En el ACUMULADO, TODAS las filas (Cantidad, Vr Parcial, Directos,
//     Indirectos, Anticipos y Administración)
//     son siempre la sumatoria de esa misma casilla en cada corte
//     (Corte 1 + Corte 2 + Corte 3...).
// La CANTIDAD de cada corte es la cantidad medida registrada en la app
// (Presupuesto → Cantidades del corte, migración 052). Si un ítem no la tiene,
// queda en blanco y se puede llenar a mano. La cantidad de las OC (materiales,
// jornales) no se usa: no mide la obra presentada al cliente.
//
// esPreview: cuando es true, el último "corte" incluido (numero === hastaNumero)
// en realidad es un corte virtual (ver construirCorteVirtual en calcularCorte.js)
// que todavía no se ha cerrado en la base de datos — solo cambia las
// etiquetas del Excel para dejarlo claro (no afecta los cálculos).
export async function exportarControlPresupuestal({ proyecto, presupuesto, capitulos, cortes, hastaNumero, esPreview = false, anticipos = null }) {
  const cortesAIncluir = cortes.filter((c) => c.numero <= hastaNumero).sort((a, b) => a.numero - b.numero);
  const numCortes = cortesAIncluir.length;

  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'HABITATUM';
  workbook.created = new Date();
  // Fuerza a Excel a recalcular todas las fórmulas apenas se abra el
  // archivo, para que las casillas nunca queden mostrando un valor
  // desactualizado (por ejemplo apenas el usuario llene la Cantidad).
  workbook.calcProperties = { fullCalcOnLoad: true };

  const hoja = workbook.addWorksheet('CONTROL PPTAL');

  // ---------- Columnas ----------
  const columnasBase = [
    { header: 'ÍTEM', key: 'codigo', width: 10 },
    { header: 'DESCRIPCIÓN', key: 'descripcion', width: 42 },
    { header: 'UNIDAD', key: 'unidad', width: 8 },
    { header: 'CANTIDAD', key: 'cantidad', width: 11 },
    { header: 'VR UNITARIO', key: 'vr_unitario', width: 14 },
    { header: 'VR PARCIAL', key: 'vr_parcial', width: 15 },
  ];
  const columnas = [...columnasBase];
  cortesAIncluir.forEach(() => {
    columnas.push({ width: 2 }, { width: 11 }, { width: 14 }, { width: 15 });
  });
  columnas.push({ width: 2 }, { width: 11 }, { width: 14 }, { width: 15 });
  // Semáforo después del acumulado: separador + % ejecutado + estado.
  columnas.push({ width: 2 }, { width: 10 }, { width: 15 });
  hoja.columns = columnas;

  // Posiciones de columna: cada bloque (corte j, o el acumulado) ocupa 1
  // columna de separación + 3 columnas (cantidad/vr unitario/vr parcial).
  const baseCol = columnasBase.length + 1; // primera columna después de la base
  const colBloqueCorte = (j) => baseCol + 1 + 4 * j;
  const colVrParcialCorte = (j) => colBloqueCorte(j) + 2;
  const colBloqueTotalAcum = baseCol + 1 + 4 * numCortes;
  const colVrParcialTotalAcum = colBloqueTotalAcum + 2;
  const colPctSemaforo = colVrParcialTotalAcum + 2;
  const colEstadoSemaforo = colPctSemaforo + 1;
  const totalColumnas = columnas.length;

  // ---------- Encabezado de proyecto ----------
  hoja.mergeCells(1, 1, 1, totalColumnas);
  const tituloCelda = hoja.getCell(1, 1);
  tituloCelda.value = `HABITATUM · CONTROL PRESUPUESTAL — ${proyecto?.nombre || ''}`;
  tituloCelda.font = { bold: true, size: 14, color: { argb: HUESO } };
  tituloCelda.alignment = { horizontal: 'center', vertical: 'middle' };
  tituloCelda.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: CARBON } };
  hoja.getRow(1).height = 26;

  hoja.mergeCells(2, 1, 2, totalColumnas);
  const subtituloCelda = hoja.getCell(2, 1);
  const fechaCorteFinal = cortesAIncluir[cortesAIncluir.length - 1]?.fecha_hasta;
  subtituloCelda.value = esPreview
    ? `Vista previa al ${fechaCorteFinal || ''} — corte aún sin cerrar`
    : `Corte ${hastaNumero} — al ${fechaCorteFinal || ''}`;
  subtituloCelda.font = { italic: true, size: 10, color: { argb: CARBON } };
  subtituloCelda.alignment = { horizontal: 'center' };

  // ---------- Filas de encabezado de columnas ----------
  const filaGrupo = 4;
  const filaSub = 5;
  columnasBase.forEach((c, i) => {
    hoja.mergeCells(filaGrupo, i + 1, filaSub, i + 1);
    const celda = hoja.getCell(filaGrupo, i + 1);
    celda.value = c.header;
    estilizarCelda(celda, { negrita: true, relleno: DORADO, colorTexto: HUESO, numero: false, alineacion: i <= 1 ? 'left' : 'center' });
  });

  cortesAIncluir.forEach((c, j) => {
    const inicio = colBloqueCorte(j);
    hoja.mergeCells(filaGrupo, inicio, filaGrupo, inicio + 2);
    const celdaGrupo = hoja.getCell(filaGrupo, inicio);
    celdaGrupo.value = esPreview && c.numero === hastaNumero ? 'A HOY (SIN CERRAR)' : `CONTROL PRESUPUESTAL ${c.numero}`;
    estilizarCelda(celdaGrupo, { negrita: true, relleno: CARBON, colorTexto: HUESO, numero: false, alineacion: 'center' });
    ['CANTIDAD', 'VR UNITARIO', 'VR PARCIAL'].forEach((titulo, k) => {
      const celda = hoja.getCell(filaSub, inicio + k);
      celda.value = titulo;
      estilizarCelda(celda, { negrita: true, relleno: GRIS_CALIDO, colorTexto: CARBON, numero: false, alineacion: 'center' });
    });
  });

  const inicioTotal = colBloqueTotalAcum;
  hoja.mergeCells(filaGrupo, inicioTotal, filaGrupo, inicioTotal + 2);
  const celdaTotalGrupo = hoja.getCell(filaGrupo, inicioTotal);
  celdaTotalGrupo.value = 'TOTAL COSTOS DE OBRA (acumulado)';
  estilizarCelda(celdaTotalGrupo, { negrita: true, relleno: DORADO, colorTexto: HUESO, numero: false, alineacion: 'center' });
  ['CANTIDAD', 'VR UNITARIO', 'VR PARCIAL'].forEach((titulo, k) => {
    const celda = hoja.getCell(filaSub, inicioTotal + k);
    celda.value = titulo;
    estilizarCelda(celda, { negrita: true, relleno: DORADO, colorTexto: HUESO, numero: false, alineacion: 'center' });
  });

  hoja.mergeCells(filaGrupo, colPctSemaforo, filaGrupo, colEstadoSemaforo);
  const celdaSemGrupo = hoja.getCell(filaGrupo, colPctSemaforo);
  celdaSemGrupo.value = 'SEMÁFORO';
  estilizarCelda(celdaSemGrupo, { negrita: true, relleno: CARBON, colorTexto: HUESO, numero: false, alineacion: 'center' });
  ['% EJEC.', 'ESTADO'].forEach((titulo, k) => {
    const celda = hoja.getCell(filaSub, colPctSemaforo + k);
    celda.value = titulo;
    estilizarCelda(celda, { negrita: true, relleno: GRIS_CALIDO, colorTexto: CARBON, numero: false, alineacion: 'center' });
  });

  // ---------- Filas de capítulos / ítems ----------
  // rangosPorCapitulo: fila de inicio/fin de los ÍTEMS de cada capítulo (no
  // incluye la fila del propio capítulo), para poder sumar SOLO ítems tanto
  // en la fórmula del capítulo como en la de TOTAL DIRECTOS/INDIRECTOS.
  const rangosPorCapitulo = [];

  let fila = filaSub + 1;
  let sumaDirecto = 0;
  let sumaIndirecto = 0;
  const sumaDirectoPorCorte = new Array(numCortes).fill(0);
  const sumaIndirectoPorCorte = new Array(numCortes).fill(0);
  let sumaDirectoAcum = 0;
  let sumaIndirectoAcum = 0;
  // Pedido 02/12/2026 (Casa 101): el presupuesto de TOTAL COSTOS DIRECTOS es el INICIAL; los adicionales
  // (capítulo ADIC) van en su propia fila. En lo ejecutado los adicionales siguen sumando (costo real y base
  // de administración) y se muestra el desglose "de los cuales, adicionales".
  const esCapAdicional = (cap) => cap.categoria !== 'INDIRECTO'
    && (String(cap.categoria || '').toUpperCase().startsWith('ADIC') || String(cap.codigo || '').toUpperCase() === 'ADIC');
  let sumaAdic = 0;
  const sumaAdicPorCorte = new Array(numCortes).fill(0);
  let sumaAdicAcum = 0;

  capitulos.forEach((cap) => {
    const esIndirecto = cap.categoria === 'INDIRECTO';
    const esAdic = esCapAdicional(cap);
    const filaCap = fila;

    hoja.mergeCells(fila, 1, fila, 2);
    const celdaCap = hoja.getCell(fila, 1);
    celdaCap.value = `${cap.codigo} ${cap.nombre}`;
    estilizarCelda(celdaCap, { negrita: true, relleno: GRIS_CALIDO, colorTexto: CARBON, numero: false, alineacion: 'left' });
    [3, 4, 5, 6].forEach((c) => estilizarCelda(hoja.getCell(fila, c), { negrita: true, relleno: GRIS_CALIDO, colorTexto: CARBON, numero: false }));

    cortesAIncluir.forEach((c, j) => {
      const col = colBloqueCorte(j);
      [col, col + 1, col + 2].forEach((cc) => estilizarCelda(hoja.getCell(fila, cc), { relleno: GRIS_CALIDO, numero: false }));
    });
    [inicioTotal, inicioTotal + 1, inicioTotal + 2].forEach((cc) => estilizarCelda(hoja.getCell(fila, cc), { relleno: DORADO_CLARO, numero: false }));

    if (esIndirecto) sumaIndirecto += Number(cap.valor_presupuestado || 0);
    else sumaDirecto += Number(cap.valor_presupuestado || 0);
    if (esAdic) sumaAdic += Number(cap.valor_presupuestado || 0);

    fila += 1;
    const filaInicioItems = fila;

    let acumValCap = 0;
    const acumValCapPorCorte = new Array(numCortes).fill(0);
    (cap.presupuesto_items || []).forEach((it) => {
      hoja.getCell(fila, 1).value = it.codigo;
      hoja.getCell(fila, 2).value = it.descripcion;
      hoja.getCell(fila, 3).value = it.unidad || '';
      hoja.getCell(fila, 4).value = Number(it.cantidad || 0);
      hoja.getCell(fila, 6).value = Number(it.valor_parcial || 0);
      // Presupuesto: valor fijo, tal como se cargó — sin fórmula (no se
      // toca desde aquí, a diferencia de los bloques de cada corte).
      hoja.getCell(fila, 5).value = Number(it.valor_unitario || 0);
      [1, 2, 3, 4, 5, 6].forEach((c) => estilizarCelda(hoja.getCell(fila, c), { numero: c >= 4, alineacion: c <= 2 ? 'left' : 'right' }));

      let acumVal = 0;
      let acumCant = 0;
      let hayCantidad = false;
      cortesAIncluir.forEach((c, j) => {
        const registro = (c.items || []).find((ci) => ci.presupuesto_item_id === it.id);
        const val = Number(registro?.valor_ejecutado || 0);
        acumVal += val;
        acumValCapPorCorte[j] += val;
        if (esIndirecto) sumaIndirectoPorCorte[j] += val; else sumaDirectoPorCorte[j] += val;
        if (esAdic) sumaAdicPorCorte[j] += val;
        const col = colBloqueCorte(j);
        // Cantidad de este corte: la cantidad medida registrada en la app
        // (052). Si no se registró, queda en blanco para llenarla a mano.
        const cantMedida = registro?.cantidad_medida;
        const tieneCant = !(cantMedida === null || cantMedida === undefined);
        if (tieneCant) { acumCant += Number(cantMedida); hayCantidad = true; }
        hoja.getCell(fila, col).value = tieneCant ? Number(cantMedida) : null;
        // Resultado precalculado del Vr Unitario (se ve en cualquier visor, no solo en Excel).
        const unitCorte = tieneCant && Number(cantMedida) > 0 && val ? val / Number(cantMedida) : '';
        hoja.getCell(fila, col + 1).value = { formula: `IFERROR(${columnaLetra(col + 2)}${fila}/${columnaLetra(col)}${fila},"")`, result: unitCorte };
        hoja.getCell(fila, col + 2).value = val || null;
        [col, col + 1, col + 2].forEach((cc) => estilizarCelda(hoja.getCell(fila, cc), { alineacion: 'right' }));
      });
      acumValCap += acumVal;
      if (esIndirecto) sumaIndirectoAcum += acumVal; else sumaDirectoAcum += acumVal;
      if (esAdic) sumaAdicAcum += acumVal;

      const colCantAcum = colVrParcialTotalAcum - 2;
      const colUnitAcum = colVrParcialTotalAcum - 1;
      // Cantidad acumulada = suma de las cantidades manuales de cada corte
      // (fórmula: se recalcula sola a medida que el usuario las va
      // llenando en cada bloque de corte).
      if (numCortes > 0) {
        const sumaCantidades = cortesAIncluir.map((c, j) => `${columnaLetra(colBloqueCorte(j))}${fila}`).join('+');
        hoja.getCell(fila, colCantAcum).value = { formula: sumaCantidades, result: hayCantidad ? acumCant : 0 };
      } else {
        hoja.getCell(fila, colCantAcum).value = null;
      }
      // Vr Parcial acumulado = suma de los Vr Parcial de cada corte
      // (fórmula real, no el número que ya sumamos por dentro en JS).
      if (numCortes > 0) {
        const sumaVrParciales = cortesAIncluir.map((c, j) => `${columnaLetra(colBloqueCorte(j) + 2)}${fila}`).join('+');
        hoja.getCell(fila, colVrParcialTotalAcum).value = { formula: sumaVrParciales, result: acumVal };
      } else {
        hoja.getCell(fila, colVrParcialTotalAcum).value = null;
      }
      hoja.getCell(fila, colUnitAcum).value = { formula: `IFERROR(${columnaLetra(colVrParcialTotalAcum)}${fila}/${columnaLetra(colCantAcum)}${fila},"")`, result: hayCantidad && acumCant > 0 && acumVal ? acumVal / acumCant : '' };
      [colCantAcum, colUnitAcum, colVrParcialTotalAcum].forEach((cc) => estilizarCelda(hoja.getCell(fila, cc), { relleno: DORADO_CLARO, alineacion: 'right' }));

      fila += 1;
    });

    const filaFinItems = fila - 1;
    rangosPorCapitulo.push({ filaInicioItems, filaFinItems, esIndirecto, esAdic });

    // Presupuesto: valor fijo (cap.valor_presupuestado), sin fórmula.
    const celdaCapBase = hoja.getCell(filaCap, 6);
    celdaCapBase.value = Number(cap.valor_presupuestado || 0);
    celdaCapBase.numFmt = '#,##0';

    // Vr Parcial de este Capítulo, por cada corte = suma de SUS ítems
    // (nunca de otro capítulo), en la columna de ese corte.
    const colsCorteValor = cortesAIncluir.map((c, j) => colVrParcialCorte(j));
    colsCorteValor.forEach((colValor, j) => {
      const letra = columnaLetra(colValor);
      const celda = hoja.getCell(filaCap, colValor);
      if (filaFinItems >= filaInicioItems) {
        celda.value = { formula: `SUM(${letra}${filaInicioItems}:${letra}${filaFinItems})`, result: acumValCapPorCorte[j] };
      } else {
        celda.value = 0;
      }
      celda.numFmt = '#,##0';
    });

    // Vr Parcial acumulado del Capítulo = suma de SUS PROPIOS Vr Parcial de
    // cada corte (fórmula), el mismo criterio que en las filas de ítem.
    const celdaAcumCap = hoja.getCell(filaCap, colVrParcialTotalAcum);
    if (colsCorteValor.length > 0) {
      const sumaVrParcialesCap = colsCorteValor.map((colValor) => `${columnaLetra(colValor)}${filaCap}`).join('+');
      celdaAcumCap.value = { formula: sumaVrParcialesCap, result: acumValCap };
    } else {
      celdaAcumCap.value = 0;
    }
    celdaAcumCap.numFmt = '#,##0';
  });

  // ---------- Totales generales (presupuesto, cada corte y el acumulado) ----------
  fila += 1;
  const directoInicial = sumaDirecto - sumaAdic;
  const valorTotal = directoInicial + sumaIndirecto; // presupuesto inicial + indirectos (sin adicionales)

  // Fórmula de TOTAL COSTOS DIRECTOS / INDIRECTOS: suma SOLO las filas de
  // ÍTEM de esa categoría (nunca las filas de Capítulo, para no sumar
  // doble), en la columna de valor indicada.
  function formulaCategoria(colValor, indirecto, soloAdic = false) {
    const letra = columnaLetra(colValor);
    const rangos = rangosPorCapitulo.filter((r) => (soloAdic ? r.esAdic : r.esIndirecto === indirecto) && r.filaFinItems >= r.filaInicioItems);
    if (rangos.length === 0) return '0';
    return rangos.map((r) => `SUM(${letra}${r.filaInicioItems}:${letra}${r.filaFinItems})`).join('+');
  }

  const hayAdic = sumaAdic > 0 || sumaAdicAcum !== 0;
  const filaDirectos = fila;
  const filaAdic = hayAdic ? fila + 1 : null;
  const filaConAdic = hayAdic ? fila + 2 : null;
  const filaIndirectos = fila + (hayAdic ? 3 : 1);
  const filaValorTotal = filaIndirectos + 1;

  const filasTotales = [
    { fila: filaDirectos, texto: hayAdic ? 'TOTAL COSTOS DIRECTOS (presupuesto inicial; ejecutado con adicionales) =' : 'TOTAL COSTOS DIRECTOS =', base: directoInicial, porCorte: sumaDirectoPorCorte, acum: sumaDirectoAcum, indirecto: false },
    ...(hayAdic ? [{ fila: filaAdic, texto: 'ADICIONALES APROBADOS (ejecutado: de los cuales, adicionales) =', base: sumaAdic, porCorte: sumaAdicPorCorte, acum: sumaAdicAcum, indirecto: false, soloAdic: true, suave: true }] : []),
    { fila: filaIndirectos, texto: 'TOTAL COSTOS INDIRECTOS =', base: sumaIndirecto, porCorte: sumaIndirectoPorCorte, acum: sumaIndirectoAcum, indirecto: true },
  ];
  filasTotales.forEach(({ fila: filaFila, texto, base, porCorte, acum, indirecto, soloAdic = false, suave = false }) => {
    hoja.mergeCells(filaFila, 1, filaFila, 5);
    const celdaTexto = hoja.getCell(filaFila, 1);
    celdaTexto.value = texto;
    estilizarCelda(celdaTexto, { negrita: true, relleno: suave ? GRIS_CALIDO : DORADO, colorTexto: suave ? CARBON : HUESO, numero: false, alineacion: 'right' });
    [2, 3, 4, 5].forEach((c) => estilizarCelda(hoja.getCell(filaFila, c), { negrita: true, relleno: suave ? GRIS_CALIDO : DORADO, colorTexto: suave ? CARBON : HUESO, numero: false }));

    // Presupuesto: valor fijo, sin fórmula.
    const celdaBase = hoja.getCell(filaFila, 6);
    celdaBase.value = base;
    estilizarCelda(celdaBase, { negrita: true, relleno: suave ? GRIS_CALIDO : DORADO, colorTexto: suave ? CARBON : HUESO });

    const colsCorteTotal = [];
    porCorte.forEach((valor, j) => {
      const col = colBloqueCorte(j);
      colsCorteTotal.push(col + 2);
      [col, col + 1].forEach((cc) => estilizarCelda(hoja.getCell(filaFila, cc), { negrita: true, relleno: suave ? GRIS_CALIDO : DORADO, colorTexto: suave ? CARBON : HUESO, numero: false }));
      const celda = hoja.getCell(filaFila, col + 2);
      celda.value = { formula: formulaCategoria(col + 2, indirecto, soloAdic), result: valor };
      estilizarCelda(celda, { negrita: true, relleno: suave ? GRIS_CALIDO : DORADO, colorTexto: suave ? CARBON : HUESO });
    });

    [colVrParcialTotalAcum - 2, colVrParcialTotalAcum - 1].forEach((cc) => estilizarCelda(hoja.getCell(filaFila, cc), { negrita: true, relleno: suave ? GRIS_CALIDO : DORADO, colorTexto: suave ? CARBON : HUESO, numero: false }));
    const celdaAcum = hoja.getCell(filaFila, colVrParcialTotalAcum);
    // Acumulado = suma de los totales de cada corte (fórmula), no vuelve a
    // sumar los ítems otra vez.
    if (colsCorteTotal.length > 0) {
      const sumaCortes = colsCorteTotal.map((c) => `${columnaLetra(c)}${filaFila}`).join('+');
      celdaAcum.value = { formula: sumaCortes, result: acum };
    } else {
      celdaAcum.value = 0;
    }
    estilizarCelda(celdaAcum, { negrita: true, relleno: suave ? GRIS_CALIDO : DORADO, colorTexto: suave ? CARBON : HUESO });
  });

  // Fila informativa: presupuesto inicial + adicionales aprobados (solo en la columna de presupuesto).
  if (hayAdic) {
    hoja.mergeCells(filaConAdic, 1, filaConAdic, 5);
    const ct = hoja.getCell(filaConAdic, 1);
    ct.value = 'PRESUPUESTO TOTAL CON ADICIONALES (informativo) =';
    estilizarCelda(ct, { negrita: true, relleno: HUESO, colorTexto: CARBON, numero: false, alineacion: 'right' });
    [2, 3, 4, 5].forEach((c) => estilizarCelda(hoja.getCell(filaConAdic, c), { negrita: true, relleno: HUESO, colorTexto: CARBON, numero: false }));
    const cb = hoja.getCell(filaConAdic, 6);
    cb.value = { formula: `F${filaDirectos}+F${filaAdic}`, result: directoInicial + sumaAdic };
    estilizarCelda(cb, { negrita: true, relleno: HUESO, colorTexto: CARBON });
  }

  // VALOR TOTAL = TOTAL COSTOS DIRECTOS + TOTAL COSTOS INDIRECTOS (fórmula
  // que referencia esas dos filas de arriba, no vuelve a sumar los ítems).
  hoja.mergeCells(filaValorTotal, 1, filaValorTotal, 5);
  const celdaTextoVT = hoja.getCell(filaValorTotal, 1);
  celdaTextoVT.value = 'VALOR TOTAL =';
  estilizarCelda(celdaTextoVT, { negrita: true, relleno: DORADO, colorTexto: HUESO, numero: false, alineacion: 'right' });
  [2, 3, 4, 5].forEach((c) => estilizarCelda(hoja.getCell(filaValorTotal, c), { negrita: true, relleno: DORADO, colorTexto: HUESO, numero: false }));

  // Presupuesto: valor fijo, sin fórmula.
  const celdaBaseVT = hoja.getCell(filaValorTotal, 6);
  celdaBaseVT.value = valorTotal;
  estilizarCelda(celdaBaseVT, { negrita: true, relleno: DORADO, colorTexto: HUESO });

  cortesAIncluir.forEach((c, j) => {
    const col = colBloqueCorte(j);
    [col, col + 1].forEach((cc) => estilizarCelda(hoja.getCell(filaValorTotal, cc), { negrita: true, relleno: DORADO, colorTexto: HUESO, numero: false }));
    const letra = columnaLetra(col + 2);
    const celda = hoja.getCell(filaValorTotal, col + 2);
    celda.value = { formula: `${letra}${filaDirectos}+${letra}${filaIndirectos}`, result: sumaDirectoPorCorte[j] + sumaIndirectoPorCorte[j] };
    estilizarCelda(celda, { negrita: true, relleno: DORADO, colorTexto: HUESO });
  });

  [colVrParcialTotalAcum - 2, colVrParcialTotalAcum - 1].forEach((cc) => estilizarCelda(hoja.getCell(filaValorTotal, cc), { negrita: true, relleno: DORADO, colorTexto: HUESO, numero: false }));
  const letraAcum = columnaLetra(colVrParcialTotalAcum);
  const celdaAcumVT = hoja.getCell(filaValorTotal, colVrParcialTotalAcum);
  celdaAcumVT.value = { formula: `${letraAcum}${filaDirectos}+${letraAcum}${filaIndirectos}`, result: sumaDirectoAcum + sumaIndirectoAcum };
  estilizarCelda(celdaAcumVT, { negrita: true, relleno: DORADO, colorTexto: HUESO });

  fila = filaValorTotal + 1;

  // ---------- Anticipos pendientes de amortizar ----------
  // No se vinculan a un ítem del presupuesto, así que no tienen ítems que
  // sumar por corte. Cada corte trae congelado el SALDO de anticipos a su
  // fecha de cierre (Total del anticipo - lo ya amortizado); para poder
  // mostrarlo por corte y que el ACUMULADO se pueda sumar sin duplicar, aquí
  // se muestra la VARIACIÓN de ese saldo en cada corte (saldo de este corte
  // - saldo del corte anterior) — la suma de esas variaciones da el saldo
  // total, igual que con cualquier otra fila de la hoja.
  const anticiposPorCorte = cortesAIncluir.map((c, j) => {
    const actual = Number(c.anticipos_pendientes || 0);
    const anterior = j > 0 ? Number(cortesAIncluir[j - 1].anticipos_pendientes || 0) : 0;
    return actual - anterior;
  });
  const anticiposPendientes = numCortes > 0 ? Number(cortesAIncluir[numCortes - 1].anticipos_pendientes || 0) : 0;

  // ---------- Semáforo (después del acumulado) ----------
  // % ejecutado = acumulado / presupuesto de la misma fila. Mismo criterio del
  // formato financiero: 🟢 OK · 🟡 ALERTA (≥ 90%) · 🔴 SOBREGIRO (> 100%).
  // Aplica a ítems, capítulos, totales de directos/indirectos y valor total.
  {
    const letraPres = columnaLetra(6);
    const letraAcumSem = columnaLetra(colVrParcialTotalAcum);
    const letraPctSem = columnaLetra(colPctSemaforo);
    const primeraFila = filaSub + 1;
    // Valor numérico de una celda (número o resultado precalculado de una fórmula).
    const num = (v) => (typeof v === 'number' ? v : (v && typeof v === 'object' && typeof v.result === 'number' ? v.result : null));
    const COLORES = {
      '🔴 SOBREGIRO': { fondo: 'FFF4CCCC', texto: 'FF9C1C1C' },
      '🟡 ALERTA': { fondo: 'FFFFF0C2', texto: 'FF7A5A00' },
      '🟢 OK': { fondo: 'FFE2F0D9', texto: 'FF2E6B1F' },
    };
    for (let r = primeraFila; r < fila; r += 1) {
      const pres = hoja.getCell(r, 6).value;
      const acum = hoja.getCell(r, colVrParcialTotalAcum).value;
      if (pres === null || pres === undefined || pres === '' || acum === null || acum === undefined) continue;
      // Resultado precalculado: así se ve en cualquier visor (iPhone, vista previa),
      // no solo en Excel de computador.
      const presN = num(pres);
      // Fila de directos con adicionales: el % compara lo ejecutado SIN adicionales contra el presupuesto inicial.
      const restaAdic = hayAdic && (r === filaDirectos || r === filaValorTotal);
      const acumN = restaAdic && num(acum) !== null ? num(acum) - num(hoja.getCell(filaAdic, colVrParcialTotalAcum).value) : num(acum);
      const pctN = presN && presN > 0 && acumN !== null ? acumN / presN : null;
      const estado = pctN === null ? '' : (pctN > 1 ? '🔴 SOBREGIRO' : (pctN >= 0.9 ? '🟡 ALERTA' : '🟢 OK'));
      const celdaPct = hoja.getCell(r, colPctSemaforo);
      const numerador = restaAdic ? `(${letraAcumSem}${r}-${letraAcumSem}${filaAdic})` : `${letraAcumSem}${r}`;
      celdaPct.value = { formula: `IFERROR(IF(${letraPres}${r}>0,${numerador}/${letraPres}${r},""),"")`, result: pctN === null ? '' : pctN };
      estilizarCelda(celdaPct, { alineacion: 'right', numero: false, relleno: estado ? COLORES[estado].fondo : undefined, colorTexto: estado ? COLORES[estado].texto : undefined });
      celdaPct.numFmt = '0.0%';
      const celdaEst = hoja.getCell(r, colEstadoSemaforo);
      celdaEst.value = { formula: `IF(${letraPctSem}${r}="","",IF(${letraPctSem}${r}>1,"🔴 SOBREGIRO",IF(${letraPctSem}${r}>=0.9,"🟡 ALERTA","🟢 OK")))`, result: estado };
      estilizarCelda(celdaEst, { negrita: true, alineacion: 'center', numero: false, relleno: estado ? COLORES[estado].fondo : undefined, colorTexto: estado ? COLORES[estado].texto : undefined });
      const negrita = hoja.getCell(r, 1).font?.bold;
      if (negrita) { celdaPct.font = { ...celdaPct.font, bold: true }; }
    }
    const ref = `${letraPctSem}${primeraFila}:${columnaLetra(colEstadoSemaforo)}${fila - 1}`;
    const pctRel = `$${letraPctSem}${primeraFila}`;
    hoja.addConditionalFormatting({
      ref,
      rules: [
        { type: 'expression', priority: 1, formulae: [`AND(ISNUMBER(${pctRel}),${pctRel}>1)`], style: { fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFF4CCCC' } }, font: { color: { argb: 'FF9C1C1C' } } } },
        { type: 'expression', priority: 2, formulae: [`AND(ISNUMBER(${pctRel}),${pctRel}>=0.9)`], style: { fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFFFF0C2' } }, font: { color: { argb: 'FF7A5A00' } } } },
        { type: 'expression', priority: 3, formulae: [`ISNUMBER(${pctRel})`], style: { fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: 'FFE2F0D9' } }, font: { color: { argb: 'FF2E6B1F' } } } },
      ],
    });
  }

  const filaAnticipos = fila;
  hoja.mergeCells(fila, 1, fila, 5);
  const celdaTextoAnt = hoja.getCell(fila, 1);
  celdaTextoAnt.value = 'ANTICIPOS PENDIENTES DE AMORTIZAR (no ligados a ítem) =';
  estilizarCelda(celdaTextoAnt, { negrita: true, relleno: GRIS_CALIDO, colorTexto: CARBON, numero: false, alineacion: 'right' });
  [2, 3, 4, 5, 6].forEach((c) => estilizarCelda(hoja.getCell(fila, c), { negrita: true, relleno: GRIS_CALIDO, colorTexto: CARBON, numero: false }));
  const colsCorteAnticipos = [];
  cortesAIncluir.forEach((c, j) => {
    const col = colBloqueCorte(j);
    colsCorteAnticipos.push(col + 2);
    [col, col + 1].forEach((cc) => estilizarCelda(hoja.getCell(fila, cc), { negrita: true, relleno: GRIS_CALIDO, colorTexto: CARBON, numero: false }));
    const celda = hoja.getCell(fila, col + 2);
    celda.value = anticiposPorCorte[j] || 0;
    estilizarCelda(celda, { negrita: true, relleno: GRIS_CALIDO, colorTexto: CARBON });
  });
  [colVrParcialTotalAcum - 2, colVrParcialTotalAcum - 1].forEach((cc) => estilizarCelda(hoja.getCell(fila, cc), { negrita: true, relleno: GRIS_CALIDO, colorTexto: CARBON, numero: false }));
  const celdaAntAcum = hoja.getCell(fila, colVrParcialTotalAcum);
  // Acumulado = suma de las variaciones de cada corte (fórmula) = saldo
  // total vigente de anticipos pendientes.
  if (colsCorteAnticipos.length > 0) {
    const sumaAnticipos = colsCorteAnticipos.map((c) => `${columnaLetra(c)}${fila}`).join('+');
    celdaAntAcum.value = { formula: sumaAnticipos, result: anticiposPendientes };
  } else {
    celdaAntAcum.value = anticiposPendientes;
  }
  estilizarCelda(celdaAntAcum, { negrita: true, relleno: GRIS_CALIDO, colorTexto: CARBON });
  fila += 1;

  // ---------- Administración ----------
  // Administración = (TOTAL COSTOS DIRECTOS + ANTICIPOS PENDIENTES DE
  // AMORTIZAR) × % (por corte y acumulado). Los indirectos NO entran en la
  // base. El % lo escribe siempre
  // el usuario a mano en la celda de "Presupuesto" de esta fila (columna F):
  // la celda sale vacía y todas las columnas se recalculan al escribirlo.
  const filaAdmin = fila;
  // Sale con el % del proyecto (Proyectos > Editar) si está configurado; si no,
  // vacío. En ambos casos se puede cambiar a mano en Excel (12 o 12%).
  const pctAdminInicial = Number(proyecto?.porcentaje_administracion || 0) / 100;
  const letraPct = columnaLetra(6);

  hoja.mergeCells(fila, 1, fila, 5);
  const celdaTextoAdmin = hoja.getCell(fila, 1);
  celdaTextoAdmin.value = 'ADMINISTRACIÓN = (TOTAL COSTOS DIRECTOS + ANTICIPOS PENDIENTES DE AMORTIZAR) × % (escriba el % en la celda de la derecha)';
  estilizarCelda(celdaTextoAdmin, { negrita: true, relleno: CARBON, colorTexto: HUESO, numero: false, alineacion: 'right' });
  [2, 3, 4, 5].forEach((c) => estilizarCelda(hoja.getCell(fila, c), { negrita: true, relleno: CARBON, colorTexto: HUESO, numero: false }));

  // Celda editable del %: no es fórmula, la escribe el usuario en Excel.
  const celdaPct = hoja.getCell(fila, 6);
  celdaPct.value = pctAdminInicial > 0 ? pctAdminInicial : null; // 0,12 = 12%
  estilizarCelda(celdaPct, { negrita: true, relleno: HUESO, colorTexto: CARBON, numero: false });
  celdaPct.numFmt = '0.00%';
  // Acepta que se escriba 12 o 12% (Excel guarda 12% como 0,12).
  const pctExpr = `IF(${letraPct}${filaAdmin}>1,${letraPct}${filaAdmin}/100,${letraPct}${filaAdmin})`;

  const colsCorteAdmin = [];
  cortesAIncluir.forEach((c, j) => {
    const col = colBloqueCorte(j);
    colsCorteAdmin.push(col + 2);
    [col, col + 1].forEach((cc) => estilizarCelda(hoja.getCell(fila, cc), { negrita: true, relleno: CARBON, colorTexto: HUESO, numero: false }));
    const letraCorte = columnaLetra(col + 2);
    const valorCorte = (sumaDirectoPorCorte[j] + (anticiposPorCorte[j] || 0)) * pctAdminInicial;
    const celda = hoja.getCell(fila, col + 2);
    // Administración de este corte = (Directos + Anticipos de este corte) × %
    // (celda de la izquierda, la misma para todas las columnas; 12 o 12%).
    celda.value = {
      formula: `(${letraCorte}${filaDirectos}+${letraCorte}${filaAnticipos})*${pctExpr}`,
      result: valorCorte,
    };
    estilizarCelda(celda, { negrita: true, relleno: CARBON, colorTexto: HUESO });
  });

  [colVrParcialTotalAcum - 2, colVrParcialTotalAcum - 1].forEach((cc) => estilizarCelda(hoja.getCell(fila, cc), { negrita: true, relleno: CARBON, colorTexto: HUESO, numero: false }));
  const celdaAdmin = hoja.getCell(fila, colVrParcialTotalAcum);
  const valorAdministracionAcum = cortesAIncluir.reduce((acc, c, j) => acc + (sumaDirectoPorCorte[j] + (anticiposPorCorte[j] || 0)) * pctAdminInicial, 0);
  if (colsCorteAdmin.length > 0) {
    const sumaAdmin = colsCorteAdmin.map((c) => `${columnaLetra(c)}${filaAdmin}`).join('+');
    celdaAdmin.value = { formula: sumaAdmin, result: valorAdministracionAcum };
  } else {
    celdaAdmin.value = {
      formula: `(${letraAcum}${filaDirectos}+${letraAcum}${filaAnticipos})*${pctExpr}`,
      result: valorAdministracionAcum,
    };
  }
  estilizarCelda(celdaAdmin, { negrita: true, relleno: CARBON, colorTexto: HUESO });
  fila += 1;

  hoja.views = [{ state: 'frozen', xSplit: 2, ySplit: filaSub }];

  // ---------- Hoja de detalle (solo la del corte que se exporta) ----------
  cortesAIncluir.filter((c) => c.numero === hastaNumero).forEach((c) => {
    const nombreHoja = esPreview && c.numero === hastaNumero ? 'A hoy - Detalle' : `Corte ${c.numero} - Detalle`;
    const hojaDet = workbook.addWorksheet(nombreHoja.slice(0, 31));
    hojaDet.columns = [
      { header: 'Folio OC', key: 'folio', width: 16 },
      { header: 'Fecha', key: 'fecha', width: 12 },
      { header: 'Proveedor', key: 'proveedor', width: 26 },
      { header: 'Capítulo', key: 'capitulo', width: 10 },
      { header: 'Ítem Presupuesto', key: 'item', width: 12 },
      { header: 'Descripción', key: 'descripcion', width: 36 },
      { header: 'Cantidad', key: 'cantidad', width: 11 },
      { header: 'Vr Unitario', key: 'vr_unitario', width: 14 },
      { header: 'Valor', key: 'valor', width: 15 },
      // Desde la 046: las correcciones a OC de cortes ya cerrados entran como
      // ajuste identificado en el corte siguiente (no cambian el corte cerrado).
      { header: 'Tipo', key: 'tipo', width: 18 },
      { header: 'Motivo', key: 'motivo', width: 40 },
    ];
    hojaDet.getRow(1).eachCell((celda) => {
      celda.font = { bold: true, color: { argb: HUESO } };
      celda.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: CARBON } };
    });
    (c.ocs || []).forEach((oc) => {
      hojaDet.addRow({
        folio: oc.folio, fecha: oc.fecha, proveedor: oc.proveedor,
        capitulo: oc.capitulo_codigo, item: oc.item_codigo, descripcion: oc.descripcion || oc.item_descripcion,
        cantidad: Number(oc.cantidad || 0), vr_unitario: Number(oc.valor_unitario || 0), valor: Number(oc.valor || 0),
        tipo: oc.tipo === 'AJUSTE' ? `Ajuste a Corte ${oc.corte_origen ?? ''}`.trim() : '',
        motivo: oc.tipo === 'AJUSTE' ? (oc.motivo || '') : '',
      });
    });
    hojaDet.getColumn('vr_unitario').numFmt = '#,##0';
    hojaDet.getColumn('valor').numFmt = '#,##0';
    hojaDet.addRow({});
    const filaTotal = hojaDet.addRow({ descripcion: 'TOTAL', valor: (c.ocs || []).reduce((acc, o) => acc + Number(o.valor || 0), 0) });
    filaTotal.font = { bold: true, color: { argb: CARBON } };
    filaTotal.eachCell((celda) => { celda.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: DORADO_CLARO } }; });
  });

  // ---------- Hoja de Órdenes de Compra del corte que se está cerrando/
  // previsualizando ----------
  // A diferencia de las hojas "Detalle" de arriba (una por cada corte
  // incluido en el acumulado), esta es UNA sola hoja con el listado de
  // Órdenes de Compra de "dicho corte" — el que se está cerrando (o el rango
  // "a hoy" en la vista previa) — con exactamente las mismas columnas que ve
  // el usuario en la pantalla de Órdenes de Compra, solo que con la Fecha
  // primero. corte.ordenesResumen viene de obtenerOCsEnRango/
  // construirCorteVirtual en calcularCorte.js (una fila por OC, ya con
  // imputacion_completa calculada).
  // Pedido 29/11/2026 (Casa 101, Corte 3): la pestaña lista las OC que ENTRARON al corte (líneas NORMAL/NUEVO
  // del corte: presupuesto_corte_ocs si está cerrado, corte_control_en_curso si es "a hoy"), no las de un rango
  // de fechas; marca los pagos tardíos (fecha anterior al cierre del corte previo), muestra los AJUSTES a OC de
  // cortes anteriores y cierra con un cuadre contra TOTAL COSTOS DIRECTOS del corte en el CONTROL PPTAL.
  const corteObjetivo = cortesAIncluir[cortesAIncluir.length - 1];
  if (corteObjetivo) {
    const nombreHojaOC = esPreview && corteObjetivo.numero === hastaNumero
      ? 'A hoy - Ordenes de Compra'
      : `Corte ${corteObjetivo.numero} - Ordenes de Compra`;
    const hojaOC = workbook.addWorksheet(nombreHojaOC.slice(0, 31));
    hojaOC.columns = [
      { header: 'Fecha', key: 'fecha', width: 12 },
      { header: 'Folio', key: 'folio', width: 22 },
      { header: 'Contrato', key: 'contrato', width: 16 },
      { header: 'Proveedor', key: 'proveedor', width: 30 },
      { header: 'Total', key: 'total', width: 15 },
      { header: 'A Pagar', key: 'a_pagar', width: 15 },
      { header: 'Estado', key: 'estado', width: 11 },
      { header: 'Valor en el control', key: 'control', width: 18 },
      { header: 'Observación', key: 'obs', width: 46 },
    ];
    hojaOC.getRow(1).eachCell((celda) => {
      celda.font = { bold: true, color: { argb: HUESO } };
      celda.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: CARBON } };
    });

    const categoriaItem = {};
    capitulos.forEach((cap) => (cap.presupuesto_items || []).forEach((it) => { categoriaItem[it.id] = cap.categoria; }));
    const esInd = (itemId) => categoriaItem[itemId] === 'INDIRECTO';
    const lineas = corteObjetivo.ocs || [];
    const normales = lineas.filter((l) => l.tipo !== 'AJUSTE' && l.orden_compra_id);
    const ajustes = lineas.filter((l) => l.tipo === 'AJUSTE');
    const controlPorOC = {};
    normales.forEach((l) => { controlPorOC[l.orden_compra_id] = (controlPorOC[l.orden_compra_id] || 0) + Number(l.valor || 0); });
    const cierrePrevio = corteObjetivo.fecha_desde ? String(corteObjetivo.fecha_desde).slice(0, 10) : null;
    const numPrevio = Number(corteObjetivo.numero) - 1;

    // Filas: el resumen de la OC (total, a pagar, estado) + las OC del control que no vinieran en el resumen.
    const resumen = [...(corteObjetivo.ordenesResumen || [])];
    const enResumen = new Set(resumen.map((o) => o.id));
    Object.keys(controlPorOC).forEach((ocId) => {
      if (enResumen.has(ocId)) return;
      const l = normales.find((x) => x.orden_compra_id === ocId);
      resumen.push({ id: ocId, folio: l.folio, fecha: l.fecha, proveedores: { nombre: l.proveedor }, total: null, neto_a_pagar: null, estado: '' });
    });
    resumen.sort((a, b) => String(a.fecha).localeCompare(String(b.fecha)) || String(a.folio).localeCompare(String(b.folio)));

    let sumaControl = 0;
    resumen.forEach((oc) => {
      // Excel no muestra los "pills" de la pantalla: (ANTICIPO) y ✓ (totalmente imputada) van junto al folio.
      let folio = oc.folio || '';
      if (oc.tipo_pago === 'ANTICIPO') folio += ' (ANTICIPO)';
      if (oc.imputacion_completa) folio += ' ✓';
      const control = Math.round((controlPorOC[oc.id] || 0) * 100) / 100;
      sumaControl += control;
      const obs = [];
      if (control && cierrePrevio && String(oc.fecha).slice(0, 10) <= cierrePrevio) {
        obs.push(`Pago tardío: fecha anterior al cierre del Corte ${numPrevio} (${textoFecha(cierrePrevio)})`);
      }
      if (!control) obs.push(oc.tipo_pago === 'ANTICIPO' ? 'Anticipo: no entra al control (se amortiza en las OC)' : 'Sin imputar al presupuesto: no entra al control');
      const fila = hojaOC.addRow({
        fecha: oc.fecha, folio,
        contrato: oc.contratos?.numero_contrato || '—',
        proveedor: oc.proveedores?.nombre || '—',
        total: oc.total == null ? null : Number(oc.total), a_pagar: oc.neto_a_pagar == null ? null : Number(oc.neto_a_pagar),
        estado: oc.estado || '', control, obs: obs.join(' · '),
      });
      if (obs.length && control) fila.getCell('obs').font = { color: { argb: 'FF9A5B00' } };
    });
    hojaOC.addRow({});
    const filaTotalOC = hojaOC.addRow({
      proveedor: 'TOTAL ÓRDENES DE COMPRA',
      total: resumen.reduce((acc, o) => acc + Number(o.total || 0), 0),
      a_pagar: resumen.reduce((acc, o) => acc + Number(o.neto_a_pagar || 0), 0),
      control: Math.round(sumaControl * 100) / 100,
    });
    filaTotalOC.font = { bold: true, color: { argb: CARBON } };
    filaTotalOC.eachCell((celda) => { celda.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: DORADO_CLARO } }; });

    // Ajustes a OC de cortes anteriores (una fila por OC y corte de origen).
    let sumaAjustes = 0;
    if (ajustes.length) {
      hojaOC.addRow({});
      const t = hojaOC.addRow({ fecha: 'AJUSTES A OC DE CORTES ANTERIORES' });
      t.font = { bold: true, color: { argb: CARBON } };
      const grupos = {};
      ajustes.forEach((l) => {
        const k = `${l.orden_compra_id}|${l.corte_origen || ''}`;
        if (!grupos[k]) grupos[k] = { ...l, valor: 0, motivos: new Set() };
        grupos[k].valor += Number(l.valor || 0);
        if (l.motivo) grupos[k].motivos.add(l.motivo);
      });
      Object.values(grupos).sort((a, b) => String(a.folio).localeCompare(String(b.folio))).forEach((g) => {
        const v = Math.round(g.valor * 100) / 100;
        sumaAjustes += v;
        hojaOC.addRow({
          fecha: g.fecha, folio: g.folio, proveedor: g.proveedor || '—', control: v,
          obs: [`Ajuste a OC del Corte ${g.corte_origen ?? '—'}`, ...g.motivos].join(' · '),
        });
      });
      const ft = hojaOC.addRow({ proveedor: 'TOTAL AJUSTES', control: Math.round(sumaAjustes * 100) / 100 });
      ft.font = { bold: true, color: { argb: CARBON } };
    }

    // Cuadre contra TOTAL COSTOS DIRECTOS del corte (CONTROL PPTAL).
    const r2 = (v) => Math.round(v * 100) / 100;
    const lineasInd = lineas.filter((l) => esInd(l.presupuesto_item_id)).reduce((a, l) => a + Number(l.valor || 0), 0);
    const directosSinOC = (corteObjetivo.items || []).filter((ci) => !esInd(ci.presupuesto_item_id)).reduce((a, ci) => a + Number(ci.valor_directo || 0), 0);
    const totalDirectos = (corteObjetivo.items || []).filter((ci) => categoriaItem[ci.presupuesto_item_id] && !esInd(ci.presupuesto_item_id))
      .reduce((a, ci) => a + Number(ci.valor_ejecutado || 0), 0);
    const calculado = r2(sumaControl + sumaAjustes - lineasInd + directosSinOC);
    const dif = r2(calculado - totalDirectos);
    hojaOC.addRow({});
    const tc = hojaOC.addRow({ fecha: 'CUADRE CON EL CONTROL PRESUPUESTAL' });
    tc.font = { bold: true, color: { argb: CARBON } };
    const filasCuadre = [
      ['Valor en el control de las OC listadas', sumaControl],
      ...(ajustes.length ? [['(+) Ajustes a OC de cortes anteriores', sumaAjustes]] : []),
      ...(Math.abs(lineasInd) > 0.005 ? [['(−) Parte de las OC imputada a costos indirectos', -lineasInd]] : []),
      ...(Math.abs(directosSinOC) > 0.005 ? [['(+) Pagos directos del cliente en costos directos (sin OC)', directosSinOC]] : []),
      ['= Costos directos según Órdenes de Compra', calculado],
      ['TOTAL COSTOS DIRECTOS del corte (CONTROL PPTAL)', totalDirectos],
    ];
    filasCuadre.forEach(([et, v], q) => {
      const f = hojaOC.addRow({ proveedor: et, control: r2(v) });
      if (q >= filasCuadre.length - 2) f.font = { bold: true, color: { argb: CARBON } };
    });
    const fd = hojaOC.addRow({ proveedor: 'Diferencia', control: dif, obs: Math.abs(dif) < 1 ? 'Cuadra ✓' : 'NO CUADRA: revise imputaciones' });
    fd.font = { bold: true, color: { argb: Math.abs(dif) < 1 ? 'FF2E7D32' : 'FFC62828' } };

    ['total', 'a_pagar'].forEach((k) => { hojaOC.getColumn(k).numFmt = '#,##0'; });
    hojaOC.getColumn('control').numFmt = '#,##0.00';
    hojaOC.views = [{ state: 'frozen', ySplit: 1 }];
  }

  if (anticipos) agregarHojaAnticipos(workbook, { proyecto, cortes: cortesAIncluir, anticipos, esPreview, hastaNumero });

  const buffer = await workbook.xlsx.writeBuffer();
  const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `Control Presupuestal - ${proyecto?.nombre || 'Proyecto'} - ${esPreview ? 'Vista previa' : `Corte ${hastaNumero}`}.xlsx`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

// Prepara, para cada corte, mapas rápidos de ejecución por capítulo y por
// ítem (a partir de presupuesto_corte_items), para no recorrer arrays anidados
// repetidamente al construir la hoja principal.
export function prepararCortesParaExportar(cortes, capitulos) {
  const capituloDeItem = {};
  capitulos.forEach((cap) => (cap.presupuesto_items || []).forEach((it) => { capituloDeItem[it.id] = cap.id; }));

  return cortes.map((c) => {
    const capCantidad = {};
    const capValor = {};
    (c.items || []).forEach((ci) => {
      const capId = capituloDeItem[ci.presupuesto_item_id];
      if (!capId) return;
      capCantidad[capId] = (capCantidad[capId] || 0) + Number(ci.cantidad_ejecutada || 0);
      capValor[capId] = (capValor[capId] || 0) + Number(ci.valor_ejecutado || 0);
    });
    return { ...c, _capCantidad: capCantidad, _capValor: capValor };
  });
}


// ---------- Pestaña ANTICIPOS ----------
// Una sola pestaña que se actualiza con cada corte: los anticipos agrupados
// por el corte en que sumaron (se entregaron), lo amortizado en cada corte y
// el saldo pendiente. Su total cuadra con la fila "Anticipos pendientes de
// amortizar" del último corte (salvo centavos de redondeo, que se muestran).
function fechaExcel(iso) {
  if (!iso) return null;
  const [y, m, d] = String(iso).slice(0, 10).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}
function diaSiguiente(iso) {
  const d = fechaExcel(iso);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}
function textoFecha(iso) {
  if (!iso) return '';
  const [y, m, d] = String(iso).slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
}

function agregarHojaAnticipos(workbook, { proyecto, cortes, anticipos, esPreview, hastaNumero }) {
  if (!cortes.length) return;
  const hoja = workbook.addWorksheet('ANTICIPOS');
  const ultimo = cortes[cortes.length - 1];
  const nombreCorte = (c) => (esPreview && c.numero === hastaNumero ? `Corte ${c.numero} (a hoy)` : `Corte ${c.numero}`);
  // Corte al que pertenece una fecha: el primero cuyo fecha_hasta la incluye.
  const corteDe = (fecha) => {
    const f = String(fecha || '').slice(0, 10);
    return cortes.find((c) => c.fecha_hasta && f <= String(c.fecha_hasta).slice(0, 10)) || null;
  };

  const lista = (anticipos.anticipos || []).map((a) => ({ ...a, corte: corteDe(a.fecha) })).filter((a) => a.corte);
  const amortPor = {}; // anticipo_id -> { numeroCorte: valor }
  (anticipos.amortizaciones || []).forEach((am) => {
    const c = corteDe(am.fecha);
    if (!c) return;
    amortPor[am.anticipo_id] = amortPor[am.anticipo_id] || {};
    amortPor[am.anticipo_id][c.numero] = (amortPor[am.anticipo_id][c.numero] || 0) + am.valor;
  });

  const base = [
    { key: 'folio', width: 14 }, { key: 'fecha', width: 11 }, { key: 'contratista', width: 30 },
    { key: 'concepto', width: 36 }, { key: 'contrato', width: 12 }, { key: 'valor', width: 15 },
  ];
  hoja.columns = [...base, ...cortes.map((c) => ({ key: `c${c.numero}`, width: 15 })), { key: 'saldo', width: 15 }];
  const nCols = base.length + cortes.length + 1;
  const colValor = 6;
  const colPrimerCorte = 7;
  const colSaldo = nCols;
  const L = columnaLetra;
  const rellenar = (fila, argb) => { for (let c = 1; c <= nCols; c += 1) hoja.getCell(fila, c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb } }; };

  // Encabezado
  hoja.mergeCells(1, 1, 1, nCols);
  hoja.getCell(1, 1).value = `ANTICIPOS Y AMORTIZACIONES · ${proyecto?.nombre || ''}`;
  hoja.getCell(1, 1).font = { bold: true, size: 13, color: { argb: HUESO } };
  rellenar(1, CARBON);
  hoja.mergeCells(2, 1, 2, nCols);
  hoja.getCell(2, 1).value = `Hasta el ${nombreCorte(ultimo)} · ${textoFecha(ultimo.fecha_hasta)}`;
  hoja.getCell(2, 1).font = { bold: true, color: { argb: DORADO } };
  rellenar(2, CARBON);
  hoja.mergeCells(3, 1, 3, nCols);
  hoja.getCell(3, 1).value = 'Cada anticipo suma en el corte en que se entregó. Después, cuando la obra se ejecuta, se descuenta (amortiza) en los cortes siguientes y ese valor pasa a los ítems de obra.';
  hoja.getCell(3, 1).font = { italic: true, size: 9, color: { argb: 'FF6B655D' } };
  hoja.getCell(3, 1).alignment = { wrapText: true, vertical: 'top' };
  hoja.getRow(3).height = 28;

  const titulos = ['Anticipo', 'Fecha', 'Contratista', 'Concepto', 'Contrato', 'Valor anticipo',
    ...cortes.map((c) => `Amortizado en ${nombreCorte(c)}`), 'Saldo pendiente'];
  const filaEnc = 5;
  titulos.forEach((t, i) => {
    const celda = hoja.getCell(filaEnc, i + 1);
    celda.value = t;
    estilizarCelda(celda, { negrita: true, relleno: CARBON, colorTexto: HUESO, alineacion: i >= colValor - 1 ? 'right' : 'left', numero: false });
    celda.alignment = { ...celda.alignment, wrapText: true };
  });
  hoja.getRow(filaEnc).height = 30;

  let fila = filaEnc + 1;
  const filasSubtotal = [];
  const letras = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  cortes.forEach((c, gi) => {
    const grupo = lista.filter((a) => a.corte.numero === c.numero);
    if (!grupo.length) return;
    const desde = gi === 0 ? null : cortes[gi - 1].fecha_hasta;
    hoja.mergeCells(fila, 1, fila, nCols);
    hoja.getCell(fila, 1).value = `${letras[filasSubtotal.length] || '·'}. Anticipos que sumaron en el ${nombreCorte(c)} `
      + (desde ? `(entregados entre el ${textoFecha(diaSiguiente(desde))} y el ${textoFecha(c.fecha_hasta)})` : `(entregados hasta el ${textoFecha(c.fecha_hasta)})`);
    hoja.getCell(fila, 1).font = { bold: true, color: { argb: 'FF7A5A32' } };
    rellenar(fila, DORADO_CLARO);
    fila += 1;
    const ini = fila;
    grupo.forEach((a) => {
      const valores = [a.folio, fechaExcel(a.fecha), a.contratista, a.concepto, a.contrato, a.valor];
      valores.forEach((v, i) => {
        const celda = hoja.getCell(fila, i + 1);
        celda.value = v;
        estilizarCelda(celda, { negrita: i === 0, alineacion: i >= colValor - 1 ? 'right' : (i === 1 ? 'center' : 'left'), numero: i === colValor - 1 });
        if (i === 1) celda.numFmt = 'dd/mm/yyyy';
      });
      cortes.forEach((ck, k) => {
        const celda = hoja.getCell(fila, colPrimerCorte + k);
        const v = amortPor[a.id]?.[ck.numero] || 0;
        celda.value = v;
        estilizarCelda(celda, { negrita: v > 0, colorTexto: v > 0 ? 'FF7A5A32' : undefined });
      });
      const celdaSaldo = hoja.getCell(fila, colSaldo);
      celdaSaldo.value = { formula: `${L(colValor)}${fila}-SUM(${L(colPrimerCorte)}${fila}:${L(colSaldo - 1)}${fila})` };
      estilizarCelda(celdaSaldo, { negrita: true });
      fila += 1;
    });
    const fin = fila - 1;
    hoja.mergeCells(fila, 1, fila, colValor - 1);
    hoja.getCell(fila, 1).value = `Subtotal ${letras[filasSubtotal.length] || ''}`;
    for (let col = colValor; col <= nCols; col += 1) {
      const celda = hoja.getCell(fila, col);
      celda.value = { formula: `SUM(${L(col)}${ini}:${L(col)}${fin})` };
      estilizarCelda(celda, { negrita: true, relleno: HUESO });
    }
    estilizarCelda(hoja.getCell(fila, 1), { negrita: true, relleno: HUESO, alineacion: 'right', numero: false });
    filasSubtotal.push(fila);
    fila += 2;
  });

  if (!filasSubtotal.length) {
    hoja.getCell(fila, 1).value = 'No hay anticipos registrados hasta este corte.';
    return;
  }
  // Total
  hoja.mergeCells(fila, 1, fila, colValor - 1);
  hoja.getCell(fila, 1).value = 'TOTAL';
  for (let col = colValor; col <= nCols; col += 1) {
    const celda = hoja.getCell(fila, col);
    celda.value = { formula: filasSubtotal.map((f) => `${L(col)}${f}`).join('+') };
    estilizarCelda(celda, { negrita: true, relleno: CARBON, colorTexto: col === colSaldo ? DORADO : HUESO });
  }
  estilizarCelda(hoja.getCell(fila, 1), { negrita: true, relleno: CARBON, colorTexto: HUESO, alineacion: 'right', numero: false });
  const filaTotal = fila;

  // Cuadre con el control presupuestal
  const saldoControl = Number(ultimo.anticipos_pendientes);
  if (Number.isFinite(saldoControl)) {
    fila += 2;
    hoja.mergeCells(fila, 1, fila, colSaldo - 1);
    hoja.getCell(fila, 1).value = `Saldo de anticipos pendientes de amortizar en el control presupuestal (${nombreCorte(ultimo)})`;
    estilizarCelda(hoja.getCell(fila, 1), { alineacion: 'right', numero: false });
    hoja.getCell(fila, colSaldo).value = saldoControl;
    estilizarCelda(hoja.getCell(fila, colSaldo), { negrita: true });
    fila += 1;
    hoja.mergeCells(fila, 1, fila, colSaldo - 1);
    hoja.getCell(fila, 1).value = 'Diferencia por redondeo de centavos (cortes anteriores)';
    estilizarCelda(hoja.getCell(fila, 1), { alineacion: 'right', numero: false });
    hoja.getCell(fila, colSaldo).value = { formula: `${L(colSaldo)}${fila - 1}-${L(colSaldo)}${filaTotal}` };
    estilizarCelda(hoja.getCell(fila, colSaldo), {});
    hoja.getCell(fila, colSaldo).numFmt = '#,##0.00';
  }
  hoja.views = [{ state: 'frozen', ySplit: filaEnc }];
}
