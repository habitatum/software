-- 086 · Otrosíes: los operativos también los crean y editan (pedido de Andrés, 29/11/2026).
-- El operativo prepara el borrador y lo envía a aprobación (solicitar_aprobacion_otrosi); el admin lo aprueba
-- generándolo (generar_otrosi sigue siendo solo admin), y firma, elimina y sube pólizas solo el admin.
-- Editar un otrosí enviado borra la solicitud (hay que volver a enviarlo). Aplicada como 086 + 086b (cast del rol).

alter table public.contrato_otrosies add column if not exists solicitado_en timestamptz;
alter table public.contrato_otrosies add column if not exists solicitado_por uuid;

do $do$
declare d text; a text;
begin
  d := pg_get_functiondef('public.guardar_otrosi(uuid, uuid, jsonb)'::regprocedure);
  a := $x$if not public.es_admin() then raise exception 'Solo un administrador puede crear o editar otrosíes.'; end if;$x$;
  if position(a in d) = 0 then raise exception '086: guardar_otrosi (rol)'; end if;
  d := replace(d, a, $x$if coalesce(public.rol_actual()::text, '') not in ('admin', 'operativo') then raise exception 'Solo administradores y operativos pueden crear o editar otrosíes.'; end if;$x$);
  a := $x$update contrato_otrosies set estado = 'BORRADOR', snapshot = null,$x$;
  if position(a in d) = 0 then raise exception '086: guardar_otrosi (solicitud)'; end if;
  d := replace(d, a, $x$update contrato_otrosies set estado = 'BORRADOR', snapshot = null, solicitado_en = null, solicitado_por = null,$x$);
  execute d;
end $do$;

create or replace function public.solicitar_aprobacion_otrosi(p_otrosi uuid)
returns void language plpgsql security definer set search_path = public as $$
declare o record; v_falta text[] := '{}';
begin
  if coalesce(public.rol_actual()::text, '') not in ('admin', 'operativo') then raise exception 'Sin permiso.'; end if;
  select * into o from contrato_otrosies where id = p_otrosi for update;
  if o.id is null then raise exception 'Otrosí no encontrado.'; end if;
  if o.estado <> 'BORRADOR' then raise exception 'El otrosí ya no está en borrador.'; end if;
  if o.fecha_firma is null or coalesce(o.lugar_firma, '') = '' then v_falta := array_append(v_falta, 'lugar y fecha de firma'::text); end if;
  if coalesce(o.motivo, '') = '' then v_falta := array_append(v_falta, 'motivo'::text); end if;
  if not exists (select 1 from contrato_items i where i.otrosi_id = o.id) and jsonb_array_length(o.cambios) = 0 and o.nueva_fecha_terminacion is null then
    v_falta := array_append(v_falta, 'ítems, cambios de ítems o prórroga'::text); end if;
  if array_length(v_falta, 1) > 0 then raise exception 'Faltan datos obligatorios: %.', array_to_string(v_falta, ', '); end if;
  update contrato_otrosies set solicitado_en = now(), solicitado_por = auth.uid() where id = p_otrosi;
end $$;
revoke all on function public.solicitar_aprobacion_otrosi(uuid) from public, anon;
grant execute on function public.solicitar_aprobacion_otrosi(uuid) to authenticated;
