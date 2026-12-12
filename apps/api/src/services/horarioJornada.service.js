const { Conflicto, AccesoDenegado } = require('../utils/errores');
const { ROLES_ENUM } = require('../constants/dominio');
const { fechaDeHoyEnBogota, instanteEnBogota, diaIsoDe } = require('../utils/fechaNegocio');

/**
 * Regla del horario laboral de la jornada (ADR 0012), sin acceso a datos:
 * quien llama trae los parámetros, la jornada, su extensión y la hora.
 */

const FASES_HORARIO = Object.freeze({
  ANTES: 'antes',
  ABIERTO: 'abierto',
  TOLERANCIA: 'tolerancia',
  VENCIDA: 'vencida',
});

const ACCIONES_HORARIO = Object.freeze({
  ABRIR: 'abrir',
  OPERAR: 'operar',
  NUEVA_ORDEN: 'nueva_orden',
  CERRAR: 'cerrar',
  EXTENDER: 'extender',
});

const MENSAJES_HORARIO = Object.freeze({
  JORNADA_DE_OTRO_DIA: 'Un administrador solo puede manejar la jornada de hoy.',
  DIA_NO_LABORAL: 'Hoy no es un día laboral: la jornada no se puede abrir.',
  FUERA_DE_HORARIO: 'No se puede operar fuera del horario de la jornada.',
  NUEVA_ORDEN_REQUIERE_EXTENSION:
    'Después de la hora de cierre, registrar una orden nueva exige la extensión de la jornada.',
  EXTENSION_YA_USADA: 'Ya se usó la extensión de hoy',
  EXTENSION_FUERA_DE_TOLERANCIA:
    'La extensión solo se puede pedir entre la hora de cierre y el fin de la tolerancia.',
});

const sumarMinutos = (instante, minutos) => new Date(instante.getTime() + minutos * 60000);

/** '18:00' -> '6:00 p. m.' */
const formatearHora12h = (hora) => {
  const [horas, minutos] = hora.split(':').map(Number);
  const periodo = horas < 12 ? 'a. m.' : 'p. m.';
  return `${horas % 12 || 12}:${String(minutos).padStart(2, '0')} ${periodo}`;
};

const faseDe = ({ jornada, hoy, esDiaLaboral, ahora, inicio, fin, limite }) => {
  if (jornada && jornada.fecha < hoy) {
    return FASES_HORARIO.VENCIDA;
  }
  if (!esDiaLaboral || ahora < inicio) {
    return FASES_HORARIO.ANTES;
  }
  if (ahora < fin) {
    return FASES_HORARIO.ABIERTO;
  }
  return ahora < limite ? FASES_HORARIO.TOLERANCIA : FASES_HORARIO.VENCIDA;
};

/**
 * @param {{ parametros: object, jornada?: { fecha: string } | null,
 *   extension?: { motivo: string, vigenteHasta: string } | null, ahora: Date }} args
 * @returns {{ horario: object, esFechaFutura: boolean, esDiaLaboral: boolean,
 *   vigenciaDeExtension: string }} `horario` es el bloque público de la API; el resto
 *   solo lo usan asegurarPermitido y crearExtension.
 */
const calcularEstadoHorario = ({ parametros, jornada = null, extension = null, ahora }) => {
  const hoy = fechaDeHoyEnBogota(ahora);
  const esDiaLaboral = parametros.diasLaborales.includes(diaIsoDe(hoy));
  const inicio = instanteEnBogota(hoy, parametros.horaInicioJornada);
  const fin = instanteEnBogota(hoy, parametros.horaFinJornada);
  const limiteTolerancia = sumarMinutos(fin, parametros.toleranciaMinutos);
  const limite = extension ? new Date(extension.vigenteHasta) : limiteTolerancia;
  const fase = faseDe({ jornada, hoy, esDiaLaboral, ahora, inicio, fin, limite });
  const contando = fase === FASES_HORARIO.ABIERTO || fase === FASES_HORARIO.TOLERANCIA;

  return {
    horario: {
      fase,
      horaInicio: parametros.horaInicioJornada,
      horaFin: parametros.horaFinJornada,
      toleranciaMinutos: parametros.toleranciaMinutos,
      limiteOperacion: limite.toISOString(),
      segundosRestantes: contando ? Math.round((limite - ahora) / 1000) : 0,
      avisarDesdeSegundos: parametros.avisoMinutos * 60,
      puedeExtender: fase === FASES_HORARIO.TOLERANCIA && !extension,
      extension: extension && { motivo: extension.motivo, vigenteHasta: limite.toISOString() },
    },
    esFechaFutura: Boolean(jornada && jornada.fecha > hoy),
    esDiaLaboral,
    vigenciaDeExtension: sumarMinutos(limiteTolerancia, parametros.extensionMinutos).toISOString(),
  };
};

/** Por qué un administrador no puede hacer `accion` en este momento, o null si sí puede. */
const motivoDeRechazo = (accion, { fase, extension, horaInicio, horaFin }, esDiaLaboral) => {
  const { ABIERTO, TOLERANCIA } = FASES_HORARIO;

  if (accion === ACCIONES_HORARIO.ABRIR) {
    if (fase === ABIERTO) {
      return null;
    }
    return esDiaLaboral
      ? `La jornada solo se puede abrir entre ${formatearHora12h(horaInicio)} y ${formatearHora12h(horaFin)}.`
      : MENSAJES_HORARIO.DIA_NO_LABORAL;
  }

  if (accion === ACCIONES_HORARIO.NUEVA_ORDEN && fase === TOLERANCIA && !extension) {
    return MENSAJES_HORARIO.NUEVA_ORDEN_REQUIERE_EXTENSION;
  }

  return fase === ABIERTO || fase === TOLERANCIA ? null : MENSAJES_HORARIO.FUERA_DE_HORARIO;
};

/**
 * Único punto de control del horario. Solo el administrador está sujeto a él; cerrar
 * siempre se le permite, salvo en una jornada de fecha futura. Denegar por horario es
 * 403; la única 409 es pedir una segunda extensión.
 *
 * @param {{ actor: { rol?: string }, estadoHorario: object, accion: string }} args
 * @throws {AccesoDenegado|Conflicto}
 */
const asegurarPermitido = ({ actor, estadoHorario, accion }) => {
  const { horario, esFechaFutura, esDiaLaboral } = estadoHorario;
  const esAdministrador = actor.rol === ROLES_ENUM.ADMINISTRADOR;

  if (esAdministrador && esFechaFutura) {
    throw new AccesoDenegado(MENSAJES_HORARIO.JORNADA_DE_OTRO_DIA);
  }

  if (accion === ACCIONES_HORARIO.EXTENDER) {
    // Regla del recurso, igual para todos los roles.
    if (horario.extension) {
      throw new Conflicto(MENSAJES_HORARIO.EXTENSION_YA_USADA);
    }
    if (horario.fase !== FASES_HORARIO.TOLERANCIA) {
      throw new AccesoDenegado(MENSAJES_HORARIO.EXTENSION_FUERA_DE_TOLERANCIA);
    }
    return;
  }

  if (!esAdministrador || accion === ACCIONES_HORARIO.CERRAR) {
    return;
  }

  const motivo = motivoDeRechazo(accion, horario, esDiaLaboral);
  if (motivo) {
    throw new AccesoDenegado(motivo);
  }
};

module.exports = {
  FASES_HORARIO,
  ACCIONES_HORARIO,
  MENSAJES_HORARIO,
  calcularEstadoHorario,
  asegurarPermitido,
};
