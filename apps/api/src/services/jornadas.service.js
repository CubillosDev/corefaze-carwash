const { supabase, crearClienteConUsuario } = require('../db/supabaseCliente');
const { aCamelCase } = require('../utils/mapearCampos');
const { ESTADOS_JORNADA, ESTADOS_ORDEN_ABIERTOS } = require('../constants/dominio');
const { Conflicto, NoEncontrado } = require('../utils/errores');
const { crearTraductorErroresPostgres } = require('../utils/traducirErrorPostgres');
const { fechaDeHoyEnBogota } = require('../utils/fechaNegocio');
const reloj = require('../utils/reloj');
const parametrosService = require('./parametros.service');
const {
  ACCIONES_HORARIO,
  FASES_HORARIO,
  MENSAJES_HORARIO,
  calcularEstadoHorario,
  asegurarPermitido,
} = require('./horarioJornada.service');

// El alias de reaperturas es el select anidado documentado en el contrato
// de integración (supabase/README.md): la API sigue devolviendo
// reaperturas: [{ en }], aunque en la BD es una tabla aparte
// (reaperturas_jornada), con la columna creado_en aliaseada a "en".
const COLUMNAS =
  'id, fecha, estado, abierta_en, abierta_por, cerrada_en, cerrada_por, cierre_tardio, ' +
  'reaperturas:reaperturas_jornada(en:creado_en)';

/**
 * Traduce un error de Postgres (vía supabase-js) a una de las clases de
 * utils/errores.js. Los códigos son los que las migraciones de
 * `jornadas`/`reaperturas_jornada` pueden disparar.
 */
const traducirErrorPostgres = crearTraductorErroresPostgres({
  tabla: 'jornadas',
  etiqueta: 'jornada',
  mapeo: {
    // 23505 unique_violation: dos posibles índices únicos.
    23505: (error) =>
      error.message.includes('idx_jornadas_una_abierta')
        ? new Conflicto('Ya existe una jornada abierta')
        : // jornadas_fecha_key
          new Conflicto('Ya existe una jornada registrada para hoy'),
  },
});

const COLUMNAS_EXTENSION = 'id, jornada_id, motivo, vigente_hasta, creado_por, creado_en';

// Respaldo de la regla de una sola extensión si dos solicitudes llegan a la vez.
const traducirErrorExtension = crearTraductorErroresPostgres({
  tabla: 'extensiones_jornada',
  etiqueta: 'extensión de jornada',
  mapeo: { 23505: () => new Conflicto(MENSAJES_HORARIO.EXTENSION_YA_USADA) },
});

/**
 * Devuelve la jornada abierta, si existe. Solo puede haber una a la vez en
 * todo el sistema, sin importar su fecha.
 * @returns {Promise<object | null>}
 */
const obtenerJornadaAbierta = async () => {
  const { data, error } = await supabase
    .from('jornadas')
    .select(COLUMNAS)
    .eq('estado', ESTADOS_JORNADA.ABIERTA)
    .maybeSingle();

  if (error) {
    throw new Error(`No se pudo consultar la jornada abierta: ${error.message}`);
  }

  return data ? aCamelCase(data) : null;
};

/**
 * Obtiene una jornada por id.
 * @param {number|string} id
 * @returns {Promise<object | null>}
 */
const obtenerJornadaPorId = async (id) => {
  const { data, error } = await supabase
    .from('jornadas')
    .select(COLUMNAS)
    .eq('id', id)
    .maybeSingle();

  if (error) {
    throw new Error(`No se pudo obtener la jornada: ${error.message}`);
  }

  return data ? aCamelCase(data) : null;
};

/**
 * Obtiene una jornada por id, o lanza NoEncontrado (404).
 * @param {number|string} id
 * @returns {Promise<object>}
 * @throws {NoEncontrado}
 */
const obtenerJornadaOFallar = async (id) => {
  const jornada = await obtenerJornadaPorId(id);
  if (!jornada) {
    throw new NoEncontrado('Jornada no encontrada');
  }
  return jornada;
};

/**
 * La jornada de una fecha calendario, si existe (solo puede haber una por
 * fecha: jornadas_fecha_key).
 * @param {string} fecha YYYY-MM-DD
 * @returns {Promise<object | null>}
 */
const obtenerJornadaPorFecha = async (fecha) => {
  const { data, error } = await supabase
    .from('jornadas')
    .select(COLUMNAS)
    .eq('fecha', fecha)
    .maybeSingle();

  if (error) {
    throw new Error(`No se pudo obtener la jornada de la fecha: ${error.message}`);
  }

  return data ? aCamelCase(data) : null;
};

const obtenerExtension = async (jornadaId) => {
  const { data, error } = await supabase
    .from('extensiones_jornada')
    .select('motivo, vigente_hasta')
    .eq('jornada_id', jornadaId)
    .maybeSingle();

  if (error) {
    throw new Error(`No se pudo consultar la extensión de la jornada: ${error.message}`);
  }

  return data && aCamelCase(data);
};

/** Estado del horario (ADR 0012) de `jornada`, o del día de hoy si todavía no hay una. */
const calcularHorario = async (jornada = null) => {
  const [parametros, extension] = await Promise.all([
    parametrosService.obtenerParametros(),
    jornada && obtenerExtension(jornada.id),
  ]);
  return calcularEstadoHorario({ parametros, jornada, extension, ahora: reloj.ahora() });
};

/**
 * Aplica la regla del horario a `actor` y devuelve el estado calculado.
 * @throws {AccesoDenegado|Conflicto}
 */
const asegurarHorario = async (actor, jornada, accion) => {
  const estadoHorario = await calcularHorario(jornada);
  asegurarPermitido({ actor, estadoHorario, accion });
  return estadoHorario;
};

/** Bloque `horario` de la respuesta HTTP: null en una jornada cerrada. */
const obtenerHorarioPublico = async (jornada) =>
  jornada?.estado === ESTADOS_JORNADA.CERRADA ? null : (await calcularHorario(jornada)).horario;

/**
 * Registra la única extensión de una jornada abierta (ADR 0012), con la hora hasta
 * la que queda vigente.
 * @throws {NoEncontrado|Conflicto|AccesoDenegado}
 */
const crearExtension = async (jornadaId, motivo, actor) => {
  const jornada = await obtenerJornadaOFallar(jornadaId);
  if (jornada.estado !== ESTADOS_JORNADA.ABIERTA) {
    throw new Conflicto('Solo se puede extender una jornada abierta');
  }

  const { vigenciaDeExtension } = await asegurarHorario(actor, jornada, ACCIONES_HORARIO.EXTENDER);

  const { data, error } = await crearClienteConUsuario(actor.id)
    .from('extensiones_jornada')
    .insert({
      jornada_id: jornada.id,
      motivo,
      vigente_hasta: vigenciaDeExtension,
      creado_por: actor.id,
    })
    .select(COLUMNAS_EXTENSION)
    .single();

  if (error) {
    throw traducirErrorExtension(error);
  }

  return aCamelCase(data);
};

/** La extensión de la jornada, como lista de 0 o 1 elementos. */
const listarExtensionesDeJornada = async (jornadaId) => {
  await obtenerJornadaOFallar(jornadaId);

  const { data, error } = await supabase
    .from('extensiones_jornada')
    .select(COLUMNAS_EXTENSION)
    .eq('jornada_id', jornadaId);

  if (error) {
    throw new Error(`No se pudo listar las extensiones de la jornada: ${error.message}`);
  }

  return aCamelCase(data);
};

/**
 * Una jornada no se cierra con órdenes registradas o en proceso: quedarían sin
 * poder avanzar y bloquearían la liquidación de la quincena.
 */
const asegurarSinOrdenesAbiertas = async (jornadaId) => {
  const { count, error } = await supabase
    .from('ordenes_lavado')
    .select('id', { count: 'exact', head: true })
    .eq('jornada_id', jornadaId)
    .in('estado', ESTADOS_ORDEN_ABIERTOS);

  if (error) {
    throw new Error(`No se pudo contar las órdenes abiertas de la jornada: ${error.message}`);
  }
  if (count > 0) {
    throw new Conflicto(
      `Termina o cancela las órdenes registradas o en proceso antes de cerrar la jornada (quedan ${count})`,
    );
  }
};

/**
 * Lista jornadas, opcionalmente acotadas por rango de fecha.
 * @param {{ desde?: string, hasta?: string }} [filtros]
 * @returns {Promise<object[]>}
 */
const listarJornadas = async (filtros = {}) => {
  let consulta = supabase.from('jornadas').select(COLUMNAS).order('fecha', { ascending: true });

  if (filtros.desde !== undefined) {
    consulta = consulta.gte('fecha', filtros.desde);
  }
  if (filtros.hasta !== undefined) {
    consulta = consulta.lte('fecha', filtros.hasta);
  }

  const { data, error } = await consulta;

  if (error) {
    throw new Error(`No se pudo listar jornadas: ${error.message}`);
  }

  return aCamelCase(data);
};

/**
 * Abre la jornada del día. La fecha es siempre la de hoy en el servidor.
 *
 * Dos restricciones independientes:
 * - Solo puede existir UNA jornada abierta a la vez, sin importar su
 *   fecha — lo protege también el índice único parcial idx_jornadas_una_abierta.
 * - Solo puede existir UNA jornada por fecha calendario — lo protege
 *   también jornadas_fecha_key.
 *
 * @param {{ id: number, rol?: string }} [actor] quién abre la jornada (SCRUM-152: antes era su email)
 * @returns {Promise<object>} la jornada abierta
 * @throws {AccesoDenegado} si un administrador abre fuera del horario (ADR 0012)
 * @throws {Conflicto} si ya hay una jornada abierta, o ya existe una jornada para hoy
 */
const abrirJornada = async (actor = { id: null }) => {
  if (await obtenerJornadaAbierta()) {
    throw new Conflicto('Ya existe una jornada abierta');
  }

  await asegurarHorario(actor, null, ACCIONES_HORARIO.ABRIR);

  const { data, error } = await crearClienteConUsuario(actor.id)
    .from('jornadas')
    .insert({ fecha: fechaDeHoyEnBogota(reloj.ahora()), abierta_por: actor.id })
    .select(COLUMNAS)
    .single();

  if (error) {
    throw traducirErrorPostgres(error);
  }

  return aCamelCase(data);
};

/**
 * Cierra una jornada abierta. Si ya estaba vencida (ADR 0012), queda marcada
 * con cierre_tardio, la cierre quien la cierre.
 * @param {number|string} id
 * @param {{ id: number, rol?: string }} actor quién cierra la jornada
 * @returns {Promise<object>} la jornada cerrada
 * @throws {NoEncontrado} si el id no existe
 * @throws {Conflicto} si no está abierta, le quedan órdenes abiertas o su caja sigue abierta
 * @throws {AccesoDenegado} si un administrador cierra una jornada de fecha futura
 */
const cerrarJornada = async (id, actor) => {
  const jornada = await obtenerJornadaOFallar(id);

  if (jornada.estado !== ESTADOS_JORNADA.ABIERTA) {
    throw new Conflicto('Solo se puede cerrar una jornada abierta');
  }

  const { horario } = await asegurarHorario(actor, jornada, ACCIONES_HORARIO.CERRAR);
  await asegurarSinOrdenesAbiertas(id);

  // Una jornada no se cierra con su caja abierta: la caja quedaría huérfana
  // y, como solo puede haber una abierta, bloquearía la caja del día siguiente.
  const { data: cajaAbierta, error: errorCaja } = await supabase
    .from('cajas')
    .select('id')
    .eq('jornada_id', id)
    .eq('estado', 'abierta')
    .maybeSingle();
  if (errorCaja) {
    throw new Error(`No se pudo revisar la caja de la jornada: ${errorCaja.message}`);
  }
  if (cajaAbierta) {
    throw new Conflicto('Cierra la caja de esta jornada antes de cerrarla');
  }

  const { data, error } = await crearClienteConUsuario(actor.id)
    .from('jornadas')
    .update({
      estado: ESTADOS_JORNADA.CERRADA,
      cerrada_en: reloj.ahora().toISOString(),
      cerrada_por: actor.id,
      cierre_tardio: horario.fase === FASES_HORARIO.VENCIDA,
    })
    .eq('id', id)
    .select(COLUMNAS)
    .single();

  if (error) {
    throw traducirErrorPostgres(error);
  }

  return aCamelCase(data);
};

/**
 * Reabre una jornada cerrada. Restringido a rol superadmin (SCRUM-139); la
 * autorización la exige el middleware de la ruta, no este service. Cada
 * reapertura queda registrada como una fila en reaperturas_jornada (antes
 * un arreglo en memoria), con quién la reabrió.
 *
 * @param {number|string} id
 * @param {number} reabiertaPorId id del usuario autenticado que reabre la jornada
 * @returns {Promise<object>} la jornada reabierta
 * @throws {NoEncontrado} si el id no existe
 * @throws {Conflicto} si la jornada no está cerrada, o ya hay otra jornada abierta
 */
const reabrirJornada = async (id, reabiertaPorId) => {
  const jornada = await obtenerJornadaOFallar(id);

  if (jornada.estado !== ESTADOS_JORNADA.CERRADA) {
    throw new Conflicto('Solo se puede reabrir una jornada cerrada');
  }

  if (await obtenerJornadaAbierta()) {
    throw new Conflicto('No se puede reabrir: ya hay otra jornada abierta');
  }

  const cliente = crearClienteConUsuario(reabiertaPorId);

  const { error: errorJornada } = await cliente
    .from('jornadas')
    // jornadas_cierre_tardio_check: una jornada abierta nunca es tardía.
    .update({ estado: ESTADOS_JORNADA.ABIERTA, cierre_tardio: false })
    .eq('id', id);

  if (errorJornada) {
    throw traducirErrorPostgres(errorJornada);
  }

  const { error: errorReapertura } = await cliente
    .from('reaperturas_jornada')
    .insert({ jornada_id: id, reabierta_por: reabiertaPorId });

  if (errorReapertura) {
    throw traducirErrorPostgres(errorReapertura);
  }

  return obtenerJornadaOFallar(id);
};

/**
 * ¿La jornada está abierta? La consume Órdenes de lavado para rechazar
 * registrar/editar una orden en una jornada que ya no está abierta.
 *
 * @param {number|string} id
 * @returns {Promise<boolean>}
 */
const jornadaEstaAbierta = async (id) => {
  const jornada = await obtenerJornadaPorId(id);
  return jornada !== null && jornada.estado === ESTADOS_JORNADA.ABIERTA;
};

module.exports = {
  obtenerJornadaAbierta,
  obtenerJornadaPorId,
  obtenerJornadaPorFecha,
  obtenerJornadaOFallar,
  listarJornadas,
  abrirJornada,
  cerrarJornada,
  reabrirJornada,
  jornadaEstaAbierta,
  asegurarHorario,
  obtenerHorarioPublico,
  crearExtension,
  listarExtensionesDeJornada,
};
