-- ============================================================
-- Horario laboral de la jornada (ADR 0012). Aquí solo vive la
-- configuración y el registro de la extensión: la fase de la jornada
-- y la regla por rol las calcula apps/api, nunca se guardan.
-- ============================================================

-- ------------------------------------------------------------
-- Configuración en parametros_negocio
-- ------------------------------------------------------------
alter table public.parametros_negocio
  add column hora_inicio_jornada time not null default '07:30',
  add column hora_fin_jornada time not null default '18:00',
  add column tolerancia_minutos smallint not null default 60,
  add column extension_minutos smallint not null default 60,
  add column aviso_minutos smallint not null default 60,
  add column dias_laborales smallint[] not null default '{1,2,3,4,5,6,7}'::smallint[];

alter table public.parametros_negocio
  add constraint parametros_negocio_horario_check
    check (hora_inicio_jornada < hora_fin_jornada),
  add constraint parametros_negocio_tolerancia_minutos_check
    check (tolerancia_minutos between 0 and 240),
  add constraint parametros_negocio_extension_minutos_check
    check (extension_minutos between 0 and 240),
  add constraint parametros_negocio_aviso_minutos_check
    check (aviso_minutos between 1 and 240),
  add constraint parametros_negocio_dias_laborales_check
    check (
      cardinality(dias_laborales) > 0
      and dias_laborales <@ array[1,2,3,4,5,6,7]::smallint[]
    );

comment on column public.parametros_negocio.hora_inicio_jornada is
  'Hora de Bogotá desde la que un administrador puede abrir la jornada.';
comment on column public.parametros_negocio.hora_fin_jornada is
  'Hora de Bogotá en la que termina la jornada y empieza la tolerancia.';
comment on column public.parametros_negocio.tolerancia_minutos is
  'Minutos después de hora_fin_jornada en los que un administrador aún puede operar y cerrar.';
comment on column public.parametros_negocio.extension_minutos is
  'Minutos que suma la única extensión posible de una jornada.';
comment on column public.parametros_negocio.aviso_minutos is
  'Minutos antes del límite desde los que web y móvil muestran la cuenta regresiva.';
comment on column public.parametros_negocio.dias_laborales is
  'Días ISO (1 = lunes … 7 = domingo) en los que un administrador puede abrir la jornada.';

-- ------------------------------------------------------------
-- jornadas.cierre_tardio
-- ------------------------------------------------------------
alter table public.jornadas
  add column cierre_tardio boolean not null default false,
  add constraint jornadas_cierre_tardio_check check (not cierre_tardio or estado = 'cerrada');

comment on column public.jornadas.cierre_tardio is
  'true si la jornada se cerró ya vencida (después del límite de operación, o en un día posterior al suyo).';

-- ------------------------------------------------------------
-- extensiones_jornada: a lo sumo una por jornada
-- ------------------------------------------------------------
create table public.extensiones_jornada (
  id bigint generated always as identity,
  jornada_id bigint not null,
  motivo varchar(255) not null,
  vigente_hasta timestamptz not null,
  creado_por bigint not null,
  creado_en timestamptz not null default now(),
  constraint extensiones_jornada_pkey primary key (id),
  constraint extensiones_jornada_jornada_id_key unique (jornada_id),
  constraint extensiones_jornada_jornada_id_fkey foreign key (jornada_id)
    references public.jornadas (id) on delete restrict,
  constraint extensiones_jornada_creado_por_fkey foreign key (creado_por)
    references public.usuarios (id) on delete restrict,
  constraint extensiones_jornada_motivo_check check (char_length(btrim(motivo)) >= 10)
);

-- jornada_id ya tiene el índice de su restricción unique.
create index idx_extensiones_jornada_creado_por on public.extensiones_jornada (creado_por);

comment on table public.extensiones_jornada is
  'Extensión del límite de operación de una jornada (ADR 0012): quién la pidió, por qué y hasta qué hora vale.';

create trigger trg_extensiones_jornada_auditoria
  after insert or update or delete on public.extensiones_jornada
  for each row execute function public.registrar_auditoria();

-- Solo la API (service_role) la usa, y una extensión ya creada no se edita ni se borra.
alter table public.extensiones_jornada enable row level security;
revoke all on table public.extensiones_jornada from anon, authenticated;
revoke update, delete, truncate on table public.extensiones_jornada from service_role;
