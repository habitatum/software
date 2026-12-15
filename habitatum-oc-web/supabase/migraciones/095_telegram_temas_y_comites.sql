-- 095 · Grupos de Telegram con Temas (un grupo por obra: Avances de Obra · Finanzas · Comités) y captura de Comités de Obra.
-- Compatibilidad: los grupos actuales (sin temas) siguen funcionando: hilo NULL = el grupo completo.

-- 1) Hilo (tema) de cada función y grupo de Comités
alter table public.proyectos
  add column if not exists telegram_thread_avances bigint,
  add column if not exists telegram_thread_finanzas bigint,
  add column if not exists telegram_chat_id_comites text,
  add column if not exists telegram_thread_comites bigint;
comment on column public.proyectos.telegram_thread_avances is '095: tema (message_thread_id) de Avances de Obra; NULL = grupo completo';
comment on column public.proyectos.telegram_thread_finanzas is '095: tema de Finanzas; NULL = grupo completo';
comment on column public.proyectos.telegram_chat_id_comites is '095: grupo del tema Comités de Obra';
comment on column public.proyectos.telegram_thread_comites is '095: tema de Comités; NULL = grupo completo';

-- 2) Pendientes por tema (un grupo con temas registra cada tema por separado)
alter table public.telegram_grupos_pendientes
  add column if not exists thread_id bigint not null default 0,
  add column if not exists tema text;
alter table public.telegram_grupos_pendientes drop constraint telegram_grupos_pendientes_pkey;
alter table public.telegram_grupos_pendientes add primary key (chat_id, thread_id);

-- 3) Comités de Obra
create or replace function public.es_admin_u_operativo() returns boolean
language sql stable security definer set search_path to 'public' as $$
  select coalesce(public.rol_actual()::text in ('admin', 'operativo'), false)
$$;
revoke all on function public.es_admin_u_operativo() from public, anon;
grant execute on function public.es_admin_u_operativo() to authenticated, service_role;

create table public.comites_obra (
  id uuid primary key default gen_random_uuid(),
  proyecto_id uuid not null references public.proyectos(id),
  numero int not null,
  estado text not null default 'ABIERTO' check (estado in ('ABIERTO', 'CERRADO', 'DEFINITIVA')),
  fase text not null default 'ASISTENTES' check (fase in ('ASISTENTES', 'CAPTURA')),
  fecha date not null,
  hora_inicio time,
  hora_fin time,
  lugar text not null default 'Obra',
  chat_id text,
  thread_id bigint,
  abierto_por text,
  cerrado_por text,
  clasificacion text not null default 'PENDIENTE' check (clasificacion in ('PENDIENTE', 'OK', 'ERROR')),
  clasificacion_error text,
  creado_en timestamptz not null default now(),
  cerrado_en timestamptz,
  aprobado_en timestamptz,
  aprobado_por uuid references auth.users(id),
  pdf_path text,
  unique (proyecto_id, numero)
);
-- Un solo comité abierto por obra
create unique index comites_obra_un_abierto on public.comites_obra(proyecto_id) where estado = 'ABIERTO';

create table public.comite_asistentes (
  id uuid primary key default gen_random_uuid(),
  comite_id uuid not null references public.comites_obra(id) on delete cascade,
  orden int not null default 0,
  nombre text not null,
  cargo text
);
create index comite_asistentes_comite_idx on public.comite_asistentes(comite_id);

create table public.comite_mensajes (
  id uuid primary key default gen_random_uuid(),
  comite_id uuid not null references public.comites_obra(id) on delete cascade,
  telegram_message_id bigint,
  autor text,
  tipo text not null check (tipo in ('TEXTO', 'VOZ', 'FOTO')),
  texto text,
  transcripcion text,
  archivo_path text,
  enviado_en timestamptz not null default now(),
  unique (comite_id, telegram_message_id)
);
create index comite_mensajes_comite_idx on public.comite_mensajes(comite_id, enviado_en);

-- Abre el comité con el número siguiente de la obra (lo llama el bot con la llave de servicio).
create or replace function public.abrir_comite(p_proyecto uuid, p_chat text, p_thread bigint, p_autor text, p_fecha date, p_hora time)
returns public.comites_obra language plpgsql security definer set search_path to 'public' as $$
declare v public.comites_obra; v_num int;
begin
  select * into v from comites_obra where proyecto_id = p_proyecto and estado = 'ABIERTO';
  if found then return v; end if;
  perform pg_advisory_xact_lock(hashtext('comite:' || p_proyecto::text));
  select coalesce(max(numero), 0) + 1 into v_num from comites_obra where proyecto_id = p_proyecto;
  insert into comites_obra (proyecto_id, numero, fecha, hora_inicio, chat_id, thread_id, abierto_por)
  values (p_proyecto, v_num, p_fecha, p_hora, p_chat, p_thread, p_autor) returning * into v;
  return v;
end $$;
revoke all on function public.abrir_comite(uuid, text, bigint, text, date, time) from public, anon, authenticated;
grant execute on function public.abrir_comite(uuid, text, bigint, text, date, time) to service_role;

alter table public.comites_obra enable row level security;
alter table public.comite_asistentes enable row level security;
alter table public.comite_mensajes enable row level security;
create policy comites_leer on public.comites_obra for select to authenticated using (public.es_admin_u_operativo());
create policy comites_editar on public.comites_obra for update to authenticated using (public.es_admin_u_operativo()) with check (public.es_admin_u_operativo());
create policy comite_asistentes_leer on public.comite_asistentes for select to authenticated using (public.es_admin_u_operativo());
create policy comite_asistentes_escribir on public.comite_asistentes for all to authenticated using (public.es_admin_u_operativo()) with check (public.es_admin_u_operativo());
create policy comite_mensajes_leer on public.comite_mensajes for select to authenticated using (public.es_admin_u_operativo());
revoke all on public.comites_obra, public.comite_asistentes, public.comite_mensajes from anon;
grant select, update on public.comites_obra to authenticated;
grant select, insert, update, delete on public.comite_asistentes to authenticated;
grant select on public.comite_mensajes to authenticated;

-- Archivos (fotos y notas de voz de los comités): privado, solo admin y operativo
insert into storage.buckets (id, name, public, file_size_limit)
values ('comites', 'comites', false, 20971520) on conflict (id) do nothing;
create policy comites_archivo_leer on storage.objects for select to authenticated
  using (bucket_id = 'comites' and public.es_admin_u_operativo());
