-- 093 · Rol Contabilidad (contadora): ve lo mismo que el rol Lectura (sin Caja, utilidad ni ingresos del cliente)
-- y puede subir o reemplazar la factura/comprobante de las órdenes de compra (el archivo anterior queda guardado).
-- Aplicada en dos pasos (093a / 093b) porque un valor nuevo de enum no se puede usar en la misma transacción.

-- 093a
alter type rol_usuario add value if not exists 'contabilidad';

-- 093b
create or replace function public.asignar_soporte(p_tipo text, p_id uuid, p_path text)
 returns jsonb language plpgsql security definer set search_path to 'public'
as $function$
declare v_n int := 0; v_bucket text;
begin
  if auth.uid() is not null and not public.es_admin()
     and not (p_tipo = 'OC' and public.rol_actual()::text = 'contabilidad') then
    raise exception 'Solo un administrador (o Contabilidad, en órdenes de compra) puede subir o reemplazar soportes';
  end if;
  if coalesce(btrim(p_path), '') = '' then raise exception 'Falta el archivo del soporte'; end if;
  if lower(p_path) !~ '\.(pdf|jpe?g|png)$' then raise exception 'El soporte debe ser PDF, JPG o PNG'; end if;
  v_bucket := case when p_tipo = 'MOVIMIENTO' then 'soportes-caja' else 'soportes-oc' end;
  if not exists (select 1 from storage.objects where bucket_id = v_bucket and name = p_path) then
    raise exception 'El archivo no está en el almacén de soportes';
  end if;
  if p_tipo = 'OC' then
    update ordenes_compra set soporte_path = p_path where id = p_id;
  elsif p_tipo = 'GASTO' then
    update caja_menor_gastos set soporte_path = p_path where id = p_id;
  elsif p_tipo = 'MOVIMIENTO' then
    update movimientos_caja set soporte_path = p_path where id = p_id;
  else
    raise exception 'Tipo de soporte no válido: %', p_tipo;
  end if;
  get diagnostics v_n = row_count;
  if v_n = 0 then raise exception 'No se encontró el registro'; end if;
  return jsonb_build_object('ok', true, 'soporte_path', p_path);
end $function$;

create policy soportes_oc_contabilidad_subir on storage.objects for insert to authenticated
  with check (bucket_id = 'soportes-oc' and public.rol_actual()::text = 'contabilidad' and name ~ '/oc-[0-9a-f-]+-[0-9]+\.(pdf|jpe?g|png)$');
