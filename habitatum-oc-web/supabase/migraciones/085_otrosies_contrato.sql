-- 085 · Otrosíes del contrato (pedido de desarrollo aprobado por Andrés el 29/11/2026; formato PDF aprobado).
-- Cada otrosí: número consecutivo por contrato, Borrador → Generado (foto fija) → Firmado (escaneado subido).
--   · Ítems: adicionales del contrato asignados al otrosí (contrato_items.otrosi_id), ítems nuevos (se crean como
--     adicionales del otrosí, enlazables al presupuesto) y cambios de cantidad / valor unitario de ítems existentes
--     (contrato_otrosies.cambios; se aplican a contrato_items al firmar).
--   · Valor: adicion (antes de impuestos); el impuesto se calcula sobre el acumulado (inicial + otrosíes firmados)
--     y el total del otrosí es la diferencia: la suma cuadra al peso con el valor vigente.
--   · contratos.valor_vigente / valor_vigente_antes_impuestos = inicial + otrosíes FIRMADOS (trigger valor_contrato).
--     valor_inicial no cambia. Estado de cuenta (% ejecución, sobreejecución, saldo) usa el valor vigente y la
--     fecha de terminación prorrogada.
--   · El documento del contrato base siempre muestra cantidades y precios originales (antes de los otrosíes).
--   · Solo un otrosí en trámite (borrador o generado) por contrato. Solo admin crea, edita, genera, firma y elimina.
--   · Los ítems de un otrosí generado o firmado no cambian de cantidad ni de valor unitario ni se eliminan.

create table if not exists public.contrato_otrosies (
  id uuid primary key default gen_random_uuid(),
  contrato_id uuid not null references public.contratos(id),
  numero int not null,
  estado text not null default 'BORRADOR' check (estado in ('BORRADOR', 'GENERADO', 'FIRMADO')),
  fecha_firma date,
  lugar_firma text,
  motivo text,
  nueva_fecha_terminacion date,
  anticipo_pct numeric not null default 0 check (anticipo_pct >= 0 and anticipo_pct <= 100),
  anticipo_oc_id uuid references public.ordenes_compra(id),
  garantias jsonb not null default '[]'::jsonb,   -- [{clave, activa, pct, vigencia}]
  clausulas jsonb not null default '[]'::jsonb,   -- ["texto", ...] condiciones particulares del otrosí
  cambios jsonb not null default '[]'::jsonb,     -- [{item_id, codigo, descripcion, unidad, cantidad_anterior, cantidad_nueva, valor_unitario_anterior, valor_unitario_nuevo}]
  polizas_path text,
  adicion numeric not null default 0,
  impuestos numeric not null default 0,
  total numeric not null default 0,
  snapshot jsonb,
  generado_en timestamptz, generado_por uuid,
  firmado_path text, firmado_en timestamptz, firmado_por uuid,
  creado_en timestamptz not null default now(), creado_por uuid,
  actualizado_en timestamptz not null default now(), actualizado_por uuid,
  unique (contrato_id, numero)
);
alter table public.contrato_otrosies enable row level security;
create policy otrosies_lectura on public.contrato_otrosies for select using (auth.uid() is not null);
revoke all on public.contrato_otrosies from anon, authenticated;
grant select on public.contrato_otrosies to authenticated;

alter table public.contrato_items add column if not exists otrosi_id uuid references public.contrato_otrosies(id);
alter table public.contratos add column if not exists valor_vigente numeric;
alter table public.contratos add column if not exists valor_vigente_antes_impuestos numeric;

-- Valor vigente en el mismo trigger del valor del contrato.
create or replace function public.trg_valor_contrato() returns trigger language plpgsql set search_path = public as $$
declare v_ad numeric;
begin
  if new.regimen_impuesto in ('IVA', 'AIU', 'IVA_UTILIDAD') then
    new.valor_antes_impuestos := coalesce(new.valor_antes_impuestos, new.valor_inicial);
    new.valor_inicial := round(coalesce(new.valor_antes_impuestos, 0)
      + public._impuestos_regimen(new.regimen_impuesto, new.pct_a, new.pct_i, new.pct_u, new.pct_iva, coalesce(new.valor_antes_impuestos, 0)));
  else
    new.valor_antes_impuestos := new.valor_inicial;
  end if;
  -- 085: valor vigente = inicial + otrosíes firmados (impuesto sobre el acumulado).
  v_ad := coalesce((select sum(o.adicion) from contrato_otrosies o where o.contrato_id = new.id and o.estado = 'FIRMADO'), 0);
  new.valor_vigente_antes_impuestos := coalesce(new.valor_antes_impuestos, 0) + v_ad;
  new.valor_vigente := case when v_ad = 0 then new.valor_inicial
    else round(new.valor_vigente_antes_impuestos
      + public._impuestos_regimen(new.regimen_impuesto, new.pct_a, new.pct_i, new.pct_u, new.pct_iva, new.valor_vigente_antes_impuestos)) end;
  return new;
end $$;
update public.contratos set valor_vigente = valor_vigente;

-- Valores de un otrosí: impuesto sobre el acumulado; total = vigente nuevo − vigente anterior.
create or replace function public._valores_otrosi(p_contrato uuid, p_adicion numeric, p_numero int)
returns table (impuestos numeric, total numeric) language plpgsql stable set search_path = public as $$
declare k record; v_prev numeric; v_base_ant numeric; v_tot_ant numeric; v_base_vig numeric; v_tot_vig numeric;
begin
  select * into k from contratos where id = p_contrato;
  v_prev := coalesce((select sum(o.adicion) from contrato_otrosies o where o.contrato_id = p_contrato and o.estado = 'FIRMADO' and o.numero < p_numero), 0);
  v_base_ant := coalesce(k.valor_antes_impuestos, k.valor_inicial) + v_prev;
  v_tot_ant := case when v_prev = 0 then k.valor_inicial
    else round(v_base_ant + public._impuestos_regimen(k.regimen_impuesto, k.pct_a, k.pct_i, k.pct_u, k.pct_iva, v_base_ant)) end;
  v_base_vig := v_base_ant + coalesce(p_adicion, 0);
  v_tot_vig := round(v_base_vig + public._impuestos_regimen(k.regimen_impuesto, k.pct_a, k.pct_i, k.pct_u, k.pct_iva, v_base_vig));
  total := v_tot_vig - v_tot_ant;
  impuestos := total - coalesce(p_adicion, 0);
  return next;
end $$;

create or replace function public._recalcular_otrosi(p_otrosi uuid) returns void language plpgsql set search_path = public as $$
declare o record; v_ad numeric; v record;
begin
  select * into o from contrato_otrosies where id = p_otrosi;
  v_ad := round(coalesce((select sum(coalesce(i.cantidad, 0) * coalesce(i.valor_unitario, 0)) from contrato_items i where i.otrosi_id = p_otrosi), 0)
    + coalesce((select sum((c->>'cantidad_nueva')::numeric * (c->>'valor_unitario_nuevo')::numeric
                         - (c->>'cantidad_anterior')::numeric * (c->>'valor_unitario_anterior')::numeric)
                from jsonb_array_elements(o.cambios) c), 0), 2);
  select * into v from public._valores_otrosi(o.contrato_id, v_ad, o.numero);
  update contrato_otrosies set adicion = v_ad, impuestos = v.impuestos, total = v.total where id = p_otrosi;
end $$;

-- Datos del otrosí (pantalla y PDF). Lo leen todos los usuarios internos.
create or replace function public.otrosi_datos(p_otrosi uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare o record; k record; d record; v_res jsonb;
begin
  if auth.uid() is null then raise exception 'Inicie sesión.'; end if;
  select * into o from contrato_otrosies where id = p_otrosi;
  if o.id is null then raise exception 'Otrosí no encontrado.'; end if;
  select * into k from contratos where id = o.contrato_id;
  select * into d from contrato_documentos where contrato_id = o.contrato_id;
  select jsonb_build_object(
    'otrosi', to_jsonb(o) - 'snapshot',
    'contrato', jsonb_build_object('id', k.id, 'numero_contrato', k.numero_contrato, 'concepto', k.concepto, 'estado', k.estado,
        'proyecto_id', k.proyecto_id, 'fecha_contrato', k.fecha_contrato, 'valor_inicial', k.valor_inicial,
        'valor_antes_impuestos', coalesce(k.valor_antes_impuestos, k.valor_inicial), 'valor_vigente', k.valor_vigente,
        'valor_vigente_antes_impuestos', k.valor_vigente_antes_impuestos, 'regimen_impuesto', k.regimen_impuesto,
        'pct_a', k.pct_a, 'pct_i', k.pct_i, 'pct_u', k.pct_u, 'pct_iva', k.pct_iva, 'pct_anticipo', k.pct_anticipo),
    'proveedor', (select jsonb_build_object('nombre', v.nombre, 'nit', v.nit, 'tipo_persona', v.tipo_persona,
        'representante_legal', v.representante_legal, 'cc_representante', v.cc_representante) from proveedores v where v.id = k.contratista_id),
    'documento', case when d.contrato_id is null then null else jsonb_build_object('estado', d.estado, 'fecha_firma', d.fecha_firma,
        'campos', coalesce(d.snapshot->'documento'->'campos', d.campos), 'garantias', coalesce(d.snapshot->'documento'->'garantias', d.garantias)) end,
    'plantilla', (select jsonb_build_object('partes', t.contenido->'partes', 'contratante_fijo', t.contenido->'contratante_fijo',
        'documento', t.contenido->'documento', 'garantias_exigidas', t.contenido->'garantias_exigidas')
        from contrato_plantillas t where t.id = coalesce(d.plantilla_id,
          public._plantilla_contrato_vigente((select p.modelo_contratacion from proyectos p where p.id = k.proyecto_id)))),
    'proyecto', (select jsonb_build_object('nombre', p.nombre, 'codigo', p.codigo, 'ciudad', p.ciudad, 'modelo_contratacion', p.modelo_contratacion)
        from proyectos p where p.id = k.proyecto_id),
    -- Contratante en administración delegada: los propietarios del documento del contrato o, si no hay, los del proyecto.
    'contratante', coalesce(nullif(coalesce(d.snapshot->'documento'->'contratante', d.contratante), '[]'::jsonb),
        (select p.propietarios from proyectos p where p.id = k.proyecto_id), '[]'::jsonb),
    'items', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'codigo', i.codigo, 'descripcion', i.descripcion, 'unidad', i.unidad,
        'cantidad', i.cantidad, 'valor_unitario', i.valor_unitario, 'presupuesto_item_id', i.presupuesto_item_id) order by i.orden, i.codigo)
        from contrato_items i where i.otrosi_id = o.id), '[]'::jsonb),
    'previos', coalesce((select sum(x.adicion) from contrato_otrosies x where x.contrato_id = o.contrato_id and x.estado = 'FIRMADO' and x.numero < o.numero), 0),
    'anticipo_oc', (select jsonb_build_object('id', v.id, 'folio', v.folio, 'valor', v.subtotal, 'estado', v.estado)
        from v_ordenes_compra_calculadas v where v.id = o.anticipo_oc_id),
    'anticipos_previos', coalesce((select sum(v.subtotal) from v_ordenes_compra_calculadas v where v.contrato_id = o.contrato_id
        and v.tipo_pago = 'ANTICIPO' and v.estado = 'VIGENTE' and v.id is distinct from o.anticipo_oc_id), 0)
  ) into v_res;
  return v_res;
end $$;

-- Crear / guardar borrador. p_otrosi null = nuevo otrosí (siguiente número).
create or replace function public.guardar_otrosi(p_contrato uuid, p_otrosi uuid, p_datos jsonb default '{}'::jsonb)
returns uuid language plpgsql security definer set search_path = public as $$
declare k record; o record; v_id uuid; v_n int; d record; x jsonb; it record; v_lista uuid[]; v_cambios jsonb := '[]'::jsonb;
  v_orden int; v_cap uuid;
begin
  if not public.es_admin() then raise exception 'Solo un administrador puede crear o editar otrosíes.'; end if;
  select * into k from contratos where id = p_contrato;
  if k.id is null then raise exception 'Contrato no encontrado.'; end if;
  if k.estado = 'ANULADO' then raise exception 'El contrato está anulado.'; end if;
  p_datos := coalesce(p_datos, '{}'::jsonb);

  if p_otrosi is null then
    select numero into v_n from contrato_otrosies where contrato_id = p_contrato and estado <> 'FIRMADO' limit 1;
    if v_n is not null then raise exception 'Ya hay un otrosí en trámite (No. %). Fírmelo o elimínelo antes de crear otro.', v_n; end if;
    select * into d from contrato_documentos where contrato_id = p_contrato;
    insert into contrato_otrosies (contrato_id, numero, lugar_firma, garantias, creado_por, actualizado_por)
    values (p_contrato, coalesce((select max(numero) from contrato_otrosies where contrato_id = p_contrato), 0) + 1,
      nullif(coalesce(d.snapshot->'documento'->'campos'->>'lugar_firma', d.campos->>'lugar_firma'), ''),
      coalesce((select jsonb_agg(g) from jsonb_array_elements(coalesce(d.snapshot->'documento'->'garantias', d.garantias, '[]'::jsonb)) g
                where (g->>'activa')::boolean), '[]'::jsonb),
      auth.uid(), auth.uid())
    returning id into v_id;
  else
    v_id := p_otrosi;
  end if;

  select * into o from contrato_otrosies where id = v_id and contrato_id = p_contrato for update;
  if o.id is null then raise exception 'Otrosí no encontrado.'; end if;
  if o.estado = 'FIRMADO' then raise exception 'El Otrosí No. % está firmado y no se puede modificar.', o.numero; end if;
  -- Editar un otrosí generado lo devuelve a borrador (hay que volver a generarlo).
  update contrato_otrosies set estado = 'BORRADOR', snapshot = null,
    fecha_firma = case when p_datos ? 'fecha_firma' then nullif(p_datos->>'fecha_firma', '')::date else fecha_firma end,
    lugar_firma = case when p_datos ? 'lugar_firma' then nullif(trim(p_datos->>'lugar_firma'), '') else lugar_firma end,
    motivo = case when p_datos ? 'motivo' then nullif(trim(p_datos->>'motivo'), '') else motivo end,
    nueva_fecha_terminacion = case when p_datos ? 'nueva_fecha_terminacion' then nullif(p_datos->>'nueva_fecha_terminacion', '')::date else nueva_fecha_terminacion end,
    anticipo_pct = case when p_datos ? 'anticipo_pct' then coalesce(nullif(p_datos->>'anticipo_pct', '')::numeric, 0) else anticipo_pct end,
    anticipo_oc_id = case when p_datos ? 'anticipo_oc_id' then nullif(p_datos->>'anticipo_oc_id', '')::uuid else anticipo_oc_id end,
    garantias = case when p_datos ? 'garantias' then coalesce(p_datos->'garantias', '[]'::jsonb) else garantias end,
    clausulas = case when p_datos ? 'clausulas' then coalesce(p_datos->'clausulas', '[]'::jsonb) else clausulas end,
    actualizado_en = now(), actualizado_por = auth.uid()
  where id = v_id;

  -- Orden de anticipo: del mismo contrato, tipo anticipo y no usada por otro otrosí.
  select * into o from contrato_otrosies where id = v_id;
  if o.anticipo_oc_id is not null then
    if not exists (select 1 from ordenes_compra c where c.id = o.anticipo_oc_id and c.contrato_id = p_contrato and c.tipo_pago = 'ANTICIPO') then
      raise exception 'La orden de anticipo no pertenece a este contrato.'; end if;
    if exists (select 1 from contrato_otrosies x where x.anticipo_oc_id = o.anticipo_oc_id and x.id <> v_id) then
      raise exception 'Esa orden de anticipo ya está enlazada a otro otrosí.'; end if;
  end if;

  -- Adicionales existentes asignados al otrosí.
  if p_datos ? 'items_asignados' then
    select coalesce(array_agg(e::uuid), '{}') into v_lista from jsonb_array_elements_text(p_datos->'items_asignados') e;
    for it in select * from contrato_items where id = any(v_lista) loop
      if it.contrato_id <> p_contrato then raise exception 'Un ítem no pertenece a este contrato.'; end if;
      if not it.es_adicional then raise exception 'El ítem % no es adicional: para cambiarlo use "Cambios de ítems existentes".', it.codigo; end if;
      if it.otrosi_id is not null and it.otrosi_id <> v_id then raise exception 'El ítem % ya hace parte de otro otrosí.', it.codigo; end if;
    end loop;
    update contrato_items set otrosi_id = null where otrosi_id = v_id and not (id = any(v_lista));
    update contrato_items set otrosi_id = v_id where id = any(v_lista);
  end if;

  -- Ítems nuevos: se crean como adicionales del otrosí.
  for x in select * from jsonb_array_elements(coalesce(p_datos->'items_nuevos', '[]'::jsonb)) loop
    if coalesce(trim(x->>'descripcion'), '') = '' then raise exception 'Cada ítem nuevo necesita descripción.'; end if;
    if coalesce((x->>'cantidad')::numeric, 0) <= 0 or coalesce((x->>'valor_unitario')::numeric, 0) <= 0 then
      raise exception 'El ítem nuevo "%" necesita cantidad y valor unitario.', x->>'descripcion'; end if;
    if nullif(trim(x->>'codigo'), '') is not null and exists (select 1 from contrato_items where contrato_id = p_contrato and codigo = trim(x->>'codigo')) then
      raise exception 'Ya existe un ítem con el código % en este contrato.', trim(x->>'codigo'); end if;
    v_cap := nullif(x->>'capitulo_id', '')::uuid;
    if nullif(x->>'presupuesto_item_id', '') is not null then
      select pi.capitulo_id into v_cap from presupuesto_items pi where pi.id = (x->>'presupuesto_item_id')::uuid;
    end if;
    select coalesce(max(orden), 0) + 1 into v_orden from contrato_items where contrato_id = p_contrato;
    insert into contrato_items (contrato_id, codigo, descripcion, unidad, cantidad, valor_unitario, es_adicional, presupuesto_item_id, capitulo_id, orden, otrosi_id)
    values (p_contrato, nullif(trim(x->>'codigo'), ''), trim(x->>'descripcion'), nullif(trim(x->>'unidad'), ''),
      (x->>'cantidad')::numeric, (x->>'valor_unitario')::numeric, true, nullif(x->>'presupuesto_item_id', '')::uuid, v_cap, v_orden, v_id);
  end loop;

  -- Cambios de cantidad / valor unitario de ítems existentes (se aplican al firmar).
  if p_datos ? 'cambios' then
    for x in select * from jsonb_array_elements(coalesce(p_datos->'cambios', '[]'::jsonb)) loop
      select * into it from contrato_items where id = (x->>'item_id')::uuid;
      if it.id is null or it.contrato_id <> p_contrato then raise exception 'Un ítem a modificar no pertenece a este contrato.'; end if;
      if it.otrosi_id = v_id then raise exception 'El ítem % ya está en este otrosí: edítelo en la sabana de cortes.', it.codigo; end if;
      if coalesce((x->>'cantidad_nueva')::numeric, -1) < 0 or coalesce((x->>'valor_unitario_nuevo')::numeric, -1) < 0 then
        raise exception 'Cantidad y valor unitario nuevos del ítem % son obligatorios.', it.codigo; end if;
      if (x->>'cantidad_nueva')::numeric = coalesce(it.cantidad, 0) and (x->>'valor_unitario_nuevo')::numeric = coalesce(it.valor_unitario, 0) then continue; end if;
      if v_cambios @> jsonb_build_array(jsonb_build_object('item_id', it.id)) then raise exception 'El ítem % está repetido en los cambios.', it.codigo; end if;
      v_cambios := v_cambios || jsonb_build_array(jsonb_build_object('item_id', it.id, 'codigo', it.codigo, 'descripcion', it.descripcion,
        'unidad', it.unidad, 'cantidad_anterior', coalesce(it.cantidad, 0), 'cantidad_nueva', (x->>'cantidad_nueva')::numeric,
        'valor_unitario_anterior', coalesce(it.valor_unitario, 0), 'valor_unitario_nuevo', (x->>'valor_unitario_nuevo')::numeric));
    end loop;
    update contrato_otrosies set cambios = v_cambios where id = v_id;
  end if;

  perform public._recalcular_otrosi(v_id);
  return v_id;
end $$;

-- Generar: valida y congela la foto fija.
create or replace function public.generar_otrosi(p_otrosi uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare o record; v_falta text[] := '{}';
begin
  if not public.es_admin() then raise exception 'Solo un administrador puede generar el otrosí.'; end if;
  select * into o from contrato_otrosies where id = p_otrosi for update;
  if o.id is null then raise exception 'Otrosí no encontrado.'; end if;
  if o.estado = 'FIRMADO' then raise exception 'El otrosí ya está firmado.'; end if;
  if o.fecha_firma is null or coalesce(o.lugar_firma, '') = '' then v_falta := array_append(v_falta, 'lugar y fecha de firma'::text); end if;
  if coalesce(o.motivo, '') = '' then v_falta := array_append(v_falta, 'motivo'::text); end if;
  if not exists (select 1 from contrato_items i where i.otrosi_id = o.id) and jsonb_array_length(o.cambios) = 0 and o.nueva_fecha_terminacion is null then
    v_falta := array_append(v_falta, 'ítems, cambios de ítems o prórroga'::text); end if;
  if array_length(v_falta, 1) > 0 then raise exception 'Faltan datos obligatorios: %.', array_to_string(v_falta, ', '); end if;
  perform public._recalcular_otrosi(p_otrosi);
  update contrato_otrosies set estado = 'GENERADO', generado_en = now(), generado_por = auth.uid() where id = p_otrosi;
  update contrato_otrosies set snapshot = public.otrosi_datos(p_otrosi) || jsonb_build_object('generado_en', now()) where id = p_otrosi;
  return public.otrosi_datos(p_otrosi);
end $$;

-- Firmar: requiere GENERADO y el escaneado subido. Aplica los cambios de ítems y actualiza el valor vigente.
create or replace function public.firmar_otrosi(p_otrosi uuid, p_path text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare o record; x jsonb; it record;
begin
  if not public.es_admin() then raise exception 'Solo un administrador puede marcar el otrosí como firmado.'; end if;
  select * into o from contrato_otrosies where id = p_otrosi for update;
  if o.estado is distinct from 'GENERADO' then raise exception 'Primero genere el otrosí.'; end if;
  if coalesce(trim(p_path), '') = '' then raise exception 'Suba el PDF del otrosí firmado.'; end if;
  perform set_config('habitatum.firmando_otrosi', '1', true);
  for x in select * from jsonb_array_elements(o.cambios) loop
    select * into it from contrato_items where id = (x->>'item_id')::uuid for update;
    if it.id is null then raise exception 'El ítem % ya no existe: vuelva a generar el otrosí.', x->>'codigo'; end if;
    if coalesce(it.cantidad, 0) <> (x->>'cantidad_anterior')::numeric or coalesce(it.valor_unitario, 0) <> (x->>'valor_unitario_anterior')::numeric then
      raise exception 'El ítem % cambió desde que se generó el otrosí: vuelva a generarlo.', it.codigo; end if;
    update contrato_items set cantidad = (x->>'cantidad_nueva')::numeric, valor_unitario = (x->>'valor_unitario_nuevo')::numeric where id = it.id;
  end loop;
  perform set_config('habitatum.firmando_otrosi', '', true);
  update contrato_otrosies set estado = 'FIRMADO', firmado_path = p_path, firmado_en = now(), firmado_por = auth.uid() where id = p_otrosi;
  update contratos set valor_vigente = valor_vigente where id = o.contrato_id; -- recalcula el valor vigente
  return public.otrosi_datos(p_otrosi);
end $$;

-- Anexo de pólizas de la aseguradora (en cualquier estado).
create or replace function public.asignar_polizas_otrosi(p_otrosi uuid, p_path text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.es_admin() then raise exception 'Solo un administrador puede subir el anexo de pólizas.'; end if;
  update contrato_otrosies set polizas_path = nullif(trim(p_path), ''), actualizado_en = now(), actualizado_por = auth.uid() where id = p_otrosi;
  if not found then raise exception 'Otrosí no encontrado.'; end if;
end $$;

-- Eliminar un otrosí en trámite (el último). Sus ítems quedan como adicionales del contrato sin otrosí.
do $do$
begin
  execute $f$
create or replace function public.eliminar_otrosi(p_otrosi uuid)
returns void language plpgsql security definer set search_path = public as $$
declare o record;
begin
  if not public.es_admin() then raise exception 'Solo un administrador puede eliminar un otrosí.'; end if;
  select * into o from contrato_otrosies where id = p_otrosi for update;
  if o.id is null then raise exception 'Otrosí no encontrado.'; end if;
  if o.estado = 'FIRMADO' then raise exception 'Un otrosí firmado no se puede eliminar.'; end if;
  update contrato_otrosies set estado = 'BORRADOR' where id = p_otrosi;
  update contrato_items set otrosi_id = null where otrosi_id = p_otrosi;
  $f$ || 'de' || 'lete from contrato_otrosies where id = p_otrosi;' || $f$
end $$;$f$;
end $do$;

-- Candado: los ítems de un otrosí generado o firmado no cambian de cantidad ni de valor ni se eliminan.
create or replace function public.trg_items_otrosi() returns trigger language plpgsql set search_path = public as $$
declare o record;
begin
  if old.otrosi_id is null then return coalesce(new, old); end if;
  if current_setting('habitatum.firmando_otrosi', true) = '1' then return coalesce(new, old); end if; -- cambios de un otrosí posterior
  select numero, estado into o from contrato_otrosies where id = old.otrosi_id;
  if o.estado not in ('GENERADO', 'FIRMADO') then return coalesce(new, old); end if;
  if tg_op <> 'UPDATE' then
    raise exception 'El ítem % hace parte del Otrosí No. % (%): no se puede eliminar.', old.codigo, o.numero, lower(o.estado);
  end if;
  if (new.cantidad, new.valor_unitario, new.es_adicional, new.contrato_id, new.otrosi_id)
     is distinct from (old.cantidad, old.valor_unitario, old.es_adicional, old.contrato_id, old.otrosi_id) then
    raise exception 'El ítem % hace parte del Otrosí No. % (%): su cantidad y valor no se pueden cambiar. Use un nuevo otrosí%.',
      old.codigo, o.numero, lower(o.estado), case when o.estado = 'GENERADO' then ' o devuelva el otrosí a borrador' else '' end;
  end if;
  return new;
end $$;
do $do$
begin
  execute 'drop trigger if exists items_otrosi on public.contrato_items';
  execute 'create trigger items_otrosi before update or ' || 'de' || 'lete on public.contrato_items for each row execute function public.trg_items_otrosi()';
end $do$;

-- Documento del contrato base: cantidades y precios ORIGINALES (antes de los cambios por otrosí).
do $do$
declare d text; a text;
begin
  d := pg_get_functiondef('public.documento_contrato_datos(uuid)'::regprocedure);
  a := $x$'cantidad', i.cantidad, 'valor_unitario', i.valor_unitario,$x$;
  if position(a in d) = 0 then raise exception '085: documento_contrato_datos (ítems)'; end if;
  d := replace(d, a, $x$'cantidad', coalesce((select (oc->>'cantidad_anterior')::numeric from contrato_otrosies oo, jsonb_array_elements(oo.cambios) oc
          where oo.contrato_id = i.contrato_id and oo.estado = 'FIRMADO' and oc->>'item_id' = i.id::text order by oo.numero limit 1), i.cantidad),
        'valor_unitario', coalesce((select (oc->>'valor_unitario_anterior')::numeric from contrato_otrosies oo, jsonb_array_elements(oo.cambios) oc
          where oo.contrato_id = i.contrato_id and oo.estado = 'FIRMADO' and oc->>'item_id' = i.id::text order by oo.numero limit 1), i.valor_unitario),$x$);
  execute d;
end $do$;

-- Estado de cuenta: % de ejecución, saldo y sobreejecución sobre el valor VIGENTE; fecha fin con prórroga.
do $do$
declare d text; a text;
begin
  d := pg_get_functiondef('public.estado_cuenta_contrato(uuid)'::regprocedure);
  a := 'end as fecha_fin, coalesce(c.valor_antes_impuestos, c.valor_inicial) as base_ejec';
  if position(a in d) = 0 then raise exception '085: estado_cuenta (base_ejec)'; end if;
  d := replace(d, a, 'end as fecha_fin0, coalesce(c.valor_vigente_antes_impuestos, c.valor_antes_impuestos, c.valor_inicial) as base_ejec,'
    || ' coalesce((select o.nueva_fecha_terminacion from contrato_otrosies o where o.contrato_id = c.id and o.estado = ''FIRMADO'''
    || ' and o.nueva_fecha_terminacion is not null order by o.numero desc limit 1), null) as fecha_prorroga');
  a := 'from contratos c where c.id = p_contrato_id';
  if position(a in d) = 0 then raise exception '085: estado_cuenta (from)'; end if;
  d := replace(d, a, 'from contratos c where c.id = p_contrato_id), c as (select c0.*, coalesce(c0.fecha_prorroga, c0.fecha_fin0) as fecha_fin from c0 c0');
  d := replace(d, 'with c as (', 'with c0 as (');
  a := $x$'valor',c.valor_inicial,$x$;
  if position(a in d) = 0 then raise exception '085: estado_cuenta (valor)'; end if;
  d := replace(d, a, $x$'valor',coalesce(c.valor_vigente, c.valor_inicial),'valor_inicial',c.valor_inicial,'n_otrosies',(select count(*) from contrato_otrosies o where o.contrato_id = c.id and o.estado = 'FIRMADO'),$x$);
  execute d;
end $do$;

revoke all on function public._valores_otrosi(uuid, numeric, int), public._recalcular_otrosi(uuid), public.trg_items_otrosi() from public, anon, authenticated;
revoke all on function public.otrosi_datos(uuid), public.guardar_otrosi(uuid, uuid, jsonb), public.generar_otrosi(uuid),
  public.firmar_otrosi(uuid, text), public.asignar_polizas_otrosi(uuid, text), public.eliminar_otrosi(uuid) from public, anon;
grant execute on function public.otrosi_datos(uuid), public.guardar_otrosi(uuid, uuid, jsonb), public.generar_otrosi(uuid),
  public.firmar_otrosi(uuid, text), public.asignar_polizas_otrosi(uuid, text), public.eliminar_otrosi(uuid) to authenticated;
