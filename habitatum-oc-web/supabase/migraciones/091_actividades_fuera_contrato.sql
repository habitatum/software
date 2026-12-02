-- 091 · Actividades por fuera del contrato (todo costo) · Fase 1 (aprobado por Andrés, 02/12/2026; origen: Hospitalidad,
-- suministro de equipos). Se presupuestan, compran y controlan igual que el contrato (costo + % del proyecto incluido en
-- la venta, con su IVA), pero son una cuenta independiente: no suman al valor del contrato, ni a sus cortes al cliente,
-- ni a su saldo; en la Caja tienen su propia línea de cobro y cada ingreso del cliente se marca Contrato o Por fuera.
--   · presupuesto_capitulos.tipo_capitulo admite FUERA_CONTRATO (lo crea solo el admin con crear_capitulo_adicional_tc).
--   · Ítems: guardar_item_adicional_tc / eliminar_item_adicional_tc / recalcular_venta_presupuesto lo tratan como ADICIONAL
--     (venta = costo × factor del proyecto).
--   · _resumen_fin_tc: costo, venta, IVA y utilidad real de FUERA_CONTRATO aparte (fuera_*); su costo de ejecución por
--     capítulo como el contrato; la tasa de IVA de los cobros incluye lo de por fuera.
--   · movimientos_caja.ambito (CONTRATO | FUERA_CONTRATO, por defecto CONTRATO: los ingresos ya registrados no cambian).
--   · caja_proyecto: contrato, adicionales y plan de pagos con los ingresos de ámbito CONTRATO; bloque cobro.fuera
--     (valor, pagado, pendiente) con los de FUERA_CONTRATO; por cobrar = ambos pendientes.
--   · Cortes al cliente (fase 2 tendrá su serie propia): por ahora excluyen los capítulos FUERA_CONTRATO y solo cuentan
--     los pagos de ámbito CONTRATO.

alter table public.presupuesto_capitulos drop constraint presupuesto_capitulos_tipo_capitulo_check;
alter table public.presupuesto_capitulos add constraint presupuesto_capitulos_tipo_capitulo_check
  check (tipo_capitulo in ('CONTRATO', 'ADICIONAL', 'ADICIONAL_COSTO', 'PAGO_DIRECTO_CLIENTE', 'FUERA_CONTRATO'));

alter table public.movimientos_caja add column if not exists ambito text not null default 'CONTRATO';
alter table public.movimientos_caja drop constraint if exists movimientos_caja_ambito_check;
alter table public.movimientos_caja add constraint movimientos_caja_ambito_check check (ambito in ('CONTRATO', 'FUERA_CONTRATO'));

-- Reemplazo de texto en funciones existentes, exigiendo que cada fragmento exista.
create or replace function pg_temp.parche(p_fn text, p_viejo text, p_nuevo text, p_todas boolean default false) returns void
language plpgsql as $$
declare d text;
begin
  d := pg_get_functiondef(p_fn::regprocedure);
  if position(p_viejo in d) = 0 then raise exception '091: no se encontró en %: %', p_fn, left(p_viejo, 80); end if;
  if not p_todas and (length(d) - length(replace(d, p_viejo, ''))) / length(p_viejo) > 1 then
    raise exception '091: fragmento repetido en %: %', p_fn, left(p_viejo, 80); end if;
  execute replace(d, p_viejo, p_nuevo);
end $$;

-- Capítulo e ítems
select pg_temp.parche('public.crear_capitulo_adicional_tc(uuid, text, text)',
  $x$p_tipo not in ('ADICIONAL', 'ADICIONAL_COSTO', 'PAGO_DIRECTO_CLIENTE')$x$,
  $x$p_tipo not in ('ADICIONAL', 'ADICIONAL_COSTO', 'PAGO_DIRECTO_CLIENTE', 'FUERA_CONTRATO')$x$);
select pg_temp.parche('public.guardar_item_adicional_tc(uuid, uuid, text, text, text, numeric, numeric, numeric)',
  $x$v_cap.tipo_capitulo not in ('ADICIONAL', 'ADICIONAL_COSTO', 'PAGO_DIRECTO_CLIENTE')$x$,
  $x$v_cap.tipo_capitulo not in ('ADICIONAL', 'ADICIONAL_COSTO', 'PAGO_DIRECTO_CLIENTE', 'FUERA_CONTRATO')$x$);
select pg_temp.parche('public.guardar_item_adicional_tc(uuid, uuid, text, text, text, numeric, numeric, numeric)',
  $x$if v_cap.tipo_capitulo = 'ADICIONAL' then v_f$x$,
  $x$if v_cap.tipo_capitulo in ('ADICIONAL', 'FUERA_CONTRATO') then v_f$x$);
select pg_temp.parche('public.eliminar_item_adicional_tc(uuid)',
  $x$v_cap.tipo_capitulo not in ('ADICIONAL', 'ADICIONAL_COSTO', 'PAGO_DIRECTO_CLIENTE')$x$,
  $x$v_cap.tipo_capitulo not in ('ADICIONAL', 'ADICIONAL_COSTO', 'PAGO_DIRECTO_CLIENTE', 'FUERA_CONTRATO')$x$);
select pg_temp.parche('public.recalcular_venta_presupuesto(uuid)',
  $x$cap.tipo_capitulo in ('CONTRATO', 'ADICIONAL') then v_f$x$,
  $x$cap.tipo_capitulo in ('CONTRATO', 'ADICIONAL', 'FUERA_CONTRATO') then v_f$x$, true);

-- Resumen financiero: lo de por fuera aparte.
select pg_temp.parche('public._resumen_fin_tc(uuid)',
  $x$v_iva_c numeric; v_iva_a numeric; v_ur numeric;$x$,
  $x$v_iva_c numeric; v_iva_a numeric; v_ur numeric; f_costo numeric; f_venta numeric; v_iva_f numeric; v_ur_f numeric;$x$);
select pg_temp.parche('public._resumen_fin_tc(uuid)',
  $x$coalesce(sum(costo - round(costo / (1 + v_pct / 100))) filter (where tipo_capitulo = 'CONTRATO'), 0)
    into c_costo, c_venta, a_venta, ad_costo, ad_venta, v_ur, v_ur_c from caps;$x$,
  $x$coalesce(sum(costo - round(costo / (1 + v_pct / 100))) filter (where tipo_capitulo = 'CONTRATO'), 0),
         coalesce(sum(costo) filter (where tipo_capitulo = 'FUERA_CONTRATO'), 0),
         coalesce(sum(venta) filter (where tipo_capitulo = 'FUERA_CONTRATO'), 0),
         coalesce(sum(costo - round(costo / (1 + v_pct / 100))) filter (where tipo_capitulo = 'FUERA_CONTRATO'), 0)
    into c_costo, c_venta, a_venta, ad_costo, ad_venta, v_ur, v_ur_c, f_costo, f_venta, v_ur_f from caps;
  v_iva_f := case f.modalidad_facturacion
               when 'AIU' then round(f_costo * coalesce(f.porcentaje_u, 0) / 100 * coalesce(f.porcentaje_iva, 0) / 100)
               when 'IVA' then round(f_venta * coalesce(f.porcentaje_iva, 0) / 100)
               else 0 end;$x$);
select pg_temp.parche('public._resumen_fin_tc(uuid)',
  $x$'utilidad_real', v_ur,$x$,
  $x$'utilidad_real', v_ur + v_ur_f,
    'costo_fuera', f_costo, 'venta_fuera', f_venta, 'iva_fuera', v_iva_f, 'fuera_con_iva', f_venta + v_iva_f, 'utilidad_real_fuera', v_ur_f,$x$);
select pg_temp.parche('public._resumen_fin_tc(uuid)',
  $x$'tasa_iva_en_cobros', case when (c_venta + v_iva_c + a_venta + v_iva_a) > 0
                               then (v_iva_c + v_iva_a) / (c_venta + v_iva_c + a_venta + v_iva_a) else 0 end,$x$,
  $x$'tasa_iva_en_cobros', case when (c_venta + v_iva_c + a_venta + v_iva_a + f_venta + v_iva_f) > 0
                               then (v_iva_c + v_iva_a + v_iva_f) / (c_venta + v_iva_c + a_venta + v_iva_a + f_venta + v_iva_f) else 0 end,$x$);
select pg_temp.parche('public._resumen_fin_tc(uuid)',
  $x$cp.tipo_capitulo in ('CONTRATO', 'ADICIONAL')$x$,
  $x$cp.tipo_capitulo in ('CONTRATO', 'ADICIONAL', 'FUERA_CONTRATO')$x$, true);

-- Caja: ingresos por ámbito y cobro de lo de por fuera.
select pg_temp.parche('public.caja_proyecto(uuid)',
  $x$v_tasa numeric;$x$,
  $x$v_tasa numeric; v_ing_c numeric; v_ing_f numeric; v_fuera numeric;$x$);
select pg_temp.parche('public.caja_proyecto(uuid)',
  $x$into v_ing, v_ret, v_aju, v_piva from movimientos_caja where proyecto_id = p_proyecto;$x$,
  $x$into v_ing, v_ret, v_aju, v_piva from movimientos_caja where proyecto_id = p_proyecto;
  select coalesce(sum(valor) filter (where tipo = 'INGRESO_CLIENTE' and ambito = 'FUERA_CONTRATO'), 0) into v_ing_f
    from movimientos_caja where proyecto_id = p_proyecto;
  v_ing_c := v_ing - v_ing_f;
  v_fuera := coalesce((v_rf->>'fuera_con_iva')::numeric, 0);$x$);
select pg_temp.parche('public.caja_proyecto(uuid)',
  $x$v_por_cobrar := greatest(v_contrato + v_adic - v_ing, 0);$x$,
  $x$v_por_cobrar := greatest(v_contrato + v_adic - v_ing_c, 0) + greatest(v_fuera - v_ing_f, 0);$x$);
select pg_temp.parche('public.caja_proyecto(uuid)',
  $x$'contrato', jsonb_build_object('valor', v_contrato, 'pagado', least(v_ing, v_contrato),
                                       'pendiente', greatest(v_contrato - v_ing, 0)),
        'adicionales', jsonb_build_object('valor', v_adic, 'pagado', least(greatest(v_ing - v_contrato, 0), v_adic),
                                          'pendiente', greatest(v_adic - greatest(v_ing - v_contrato, 0), 0)),
        'excedente', greatest(v_ing - v_contrato - v_adic, 0)),$x$,
  $x$'contrato', jsonb_build_object('valor', v_contrato, 'pagado', least(v_ing_c, v_contrato),
                                       'pendiente', greatest(v_contrato - v_ing_c, 0)),
        'adicionales', jsonb_build_object('valor', v_adic, 'pagado', least(greatest(v_ing_c - v_contrato, 0), v_adic),
                                          'pendiente', greatest(v_adic - greatest(v_ing_c - v_contrato, 0), 0)),
        'fuera', jsonb_build_object('valor', v_fuera, 'pagado', least(v_ing_f, v_fuera), 'pendiente', greatest(v_fuera - v_ing_f, 0),
                                    'excedente', greatest(v_ing_f - v_fuera, 0)),
        'excedente', greatest(v_ing_c - v_contrato - v_adic, 0)),$x$);
select pg_temp.parche('public.caja_proyecto(uuid)',
  $x$'recibido', least(p.valor, greatest(v_ing - (p.acumulado - p.valor), 0)),
                 'estado', case when v_ing >= p.acumulado then 'PAGADO'
                                when v_ing > p.acumulado - p.valor then 'PARCIAL'$x$,
  $x$'recibido', least(p.valor, greatest(v_ing_c - (p.acumulado - p.valor), 0)),
                 'estado', case when v_ing_c >= p.acumulado then 'PAGADO'
                                when v_ing_c > p.acumulado - p.valor then 'PARCIAL'$x$);
select pg_temp.parche('public.caja_proyecto(uuid)',
  $x$'contrato', jsonb_build_object('valor_base', v_contrato, 'adicionales', v_adic, 'total', v_contrato + v_adic),$x$,
  $x$'contrato', jsonb_build_object('valor_base', v_contrato, 'adicionales', v_adic, 'total', v_contrato + v_adic, 'fuera', v_fuera),$x$);

-- Cortes al cliente: sin los capítulos de por fuera (fase 2) y solo con los pagos del contrato.
select pg_temp.parche('public.corte_cliente_detalle(uuid)',
  $x$    where cap.presupuesto_id = v_pres
  ) x;$x$,
  $x$    where cap.presupuesto_id = v_pres and cap.tipo_capitulo is distinct from 'FUERA_CONTRATO'
  ) x;$x$);
select pg_temp.parche('public.corte_cliente_detalle(uuid)',
  $x$from movimientos_caja where proyecto_id = c.proyecto_id and tipo = 'INGRESO_CLIENTE' and fecha <= c.fecha;$x$,
  $x$from movimientos_caja where proyecto_id = c.proyecto_id and tipo = 'INGRESO_CLIENTE' and ambito = 'CONTRATO' and fecha <= c.fecha;$x$);
select pg_temp.parche('public.cortes_cliente_lista(uuid)',
  $x$tipo = 'INGRESO_CLIENTE' and fecha <= k.fecha$x$,
  $x$tipo = 'INGRESO_CLIENTE' and ambito = 'CONTRATO' and fecha <= k.fecha$x$);
select pg_temp.parche('public.cortes_cliente_lista(uuid)',
  $x$coalesce(cap.tipo_capitulo,'CONTRATO') <> 'PAGO_DIRECTO_CLIENTE'$x$,
  $x$coalesce(cap.tipo_capitulo,'CONTRATO') not in ('PAGO_DIRECTO_CLIENTE', 'FUERA_CONTRATO')$x$);
select pg_temp.parche('public.crear_corte_cliente(uuid, date)',
  $x$  where cap.presupuesto_id = v_pres;
  return v_id;$x$,
  $x$  where cap.presupuesto_id = v_pres and cap.tipo_capitulo is distinct from 'FUERA_CONTRATO';
  return v_id;$x$);
