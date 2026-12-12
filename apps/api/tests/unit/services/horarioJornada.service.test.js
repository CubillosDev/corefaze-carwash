const {
  FASES_HORARIO: { ANTES, ABIERTO, TOLERANCIA, VENCIDA },
  ACCIONES_HORARIO: { ABRIR, OPERAR, NUEVA_ORDEN, CERRAR, EXTENDER },
  MENSAJES_HORARIO,
  calcularEstadoHorario,
  asegurarPermitido,
} = require('../../../src/services/horarioJornada.service');
const { Conflicto, AccesoDenegado } = require('../../../src/utils/errores');

// 2026-11-30 es lunes. Con 07:30–18:00 y 60 + 60 minutos, el límite es 19:00 (20:00 con extensión).
const HOY = '2026-11-30';
const AYER = '2026-11-29';
const MANANA = '2026-12-01';
const PARAMETROS = {
  horaInicioJornada: '07:30',
  horaFinJornada: '18:00',
  toleranciaMinutos: 60,
  extensionMinutos: 60,
  avisoMinutos: 60,
  diasLaborales: [1, 2, 3, 4, 5, 6, 7],
};
const EXTENSION = { motivo: 'Cliente llegó tarde', vigenteHasta: '2026-12-01T01:00:00.000Z' };

const a = (hora, fecha = HOY) => new Date(`${fecha}T${hora}-05:00`);
const estado = (hora, { parametros = PARAMETROS, fecha, jornada = null, extension = null } = {}) =>
  calcularEstadoHorario({ parametros, jornada, extension, ahora: a(hora, fecha) });

describe('calcularEstadoHorario', () => {
  it.each([
    ['07:29:59', null, ANTES],
    ['07:30:00', null, ABIERTO],
    ['17:59:59', null, ABIERTO],
    ['18:00:00', null, TOLERANCIA],
    ['18:59:59', null, TOLERANCIA],
    ['19:00:00', null, VENCIDA],
    ['19:59:59', EXTENSION, TOLERANCIA],
    ['20:00:00', EXTENSION, VENCIDA],
  ])('a las %s (extensión: %o) la fase es %s', (hora, extension, fase) => {
    expect(estado(hora, { extension }).horario.fase).toBe(fase);
  });

  it('en un día no laboral la fase es "antes" todo el día', () => {
    const resultado = estado('12:00:00', { parametros: { ...PARAMETROS, diasLaborales: [2] } });
    expect(resultado.horario.fase).toBe(ANTES);
    expect(resultado.esDiaLaboral).toBe(false);
  });

  it('el día laboral se toma en Bogotá: 23:30 del domingo sigue siendo domingo', () => {
    const sinDomingo = { ...PARAMETROS, diasLaborales: [1, 2, 3, 4, 5, 6] };
    expect(estado('23:30:00', { parametros: sinDomingo, fecha: AYER }).esDiaLaboral).toBe(false);
  });

  it('una jornada de un día anterior siempre está vencida', () => {
    expect(estado('10:00:00', { jornada: { fecha: AYER } }).horario.fase).toBe(VENCIDA);
  });

  it.each([
    [null, false],
    [{ fecha: AYER }, false],
    [{ fecha: HOY }, false],
    [{ fecha: MANANA }, true],
  ])('esFechaFutura con la jornada %o es %s', (jornada, esperado) => {
    expect(estado('10:00:00', { jornada }).esFechaFutura).toBe(esperado);
  });

  it.each([
    ['06:00:00', null, 0],
    ['18:30:00', null, 1800],
    ['18:30:00', EXTENSION, 5400],
    ['21:00:00', null, 0],
  ])('a las %s (extensión: %o) quedan %i segundos', (hora, extension, segundos) => {
    expect(estado(hora, { extension }).horario.segundosRestantes).toBe(segundos);
  });

  it.each([
    ['12:00:00', null, false],
    ['18:30:00', null, true],
    ['18:30:00', EXTENSION, false],
    ['19:30:00', null, false],
  ])('a las %s (extensión: %o) puedeExtender es %s', (hora, extension, puede) => {
    expect(estado(hora, { extension }).horario.puedeExtender).toBe(puede);
  });

  it('expone el límite, el aviso y la extensión vigente', () => {
    const { horario, vigenciaDeExtension } = estado('18:30:00');
    expect(horario).toMatchObject({
      limiteOperacion: '2026-12-01T00:00:00.000Z',
      avisarDesdeSegundos: 3600,
      extension: null,
    });
    expect(vigenciaDeExtension).toBe('2026-12-01T01:00:00.000Z');
    expect(estado('18:30:00', { extension: EXTENSION }).horario.extension).toEqual(EXTENSION);
  });
});

describe('asegurarPermitido', () => {
  const intentar = (rol, accion, hora, opciones) => () =>
    asegurarPermitido({ actor: { id: 1, rol }, estadoHorario: estado(hora, opciones), accion });

  it.each([
    [ABRIR, '07:00:00', false],
    [ABRIR, '08:00:00', true],
    [ABRIR, '18:30:00', false],
    [OPERAR, '07:00:00', false],
    [OPERAR, '12:00:00', true],
    [OPERAR, '18:30:00', true],
    [OPERAR, '19:30:00', false],
    [NUEVA_ORDEN, '12:00:00', true],
    [NUEVA_ORDEN, '18:30:00', false],
    [NUEVA_ORDEN, '19:30:00', false],
    [CERRAR, '07:00:00', true],
    [CERRAR, '23:00:00', true],
  ])('administrador: %s a las %s permitido=%s', (accion, hora, permitido) => {
    const intento = intentar('administrador', accion, hora);
    if (permitido) {
      expect(intento).not.toThrow();
    } else {
      expect(intento).toThrow(AccesoDenegado);
    }
  });

  it('administrador: una orden nueva en tolerancia exige la extensión', () => {
    expect(intentar('administrador', NUEVA_ORDEN, '18:30:00')).toThrow(
      MENSAJES_HORARIO.NUEVA_ORDEN_REQUIERE_EXTENSION,
    );
    expect(
      intentar('administrador', NUEVA_ORDEN, '19:30:00', { extension: EXTENSION }),
    ).not.toThrow();
  });

  it('administrador: el mensaje de abrir dice el horario, o que no es día laboral', () => {
    expect(intentar('administrador', ABRIR, '06:00:00')).toThrow(
      'La jornada solo se puede abrir entre 7:30 a. m. y 6:00 p. m.',
    );
    const soloMartes = { parametros: { ...PARAMETROS, diasLaborales: [2] } };
    expect(intentar('administrador', ABRIR, '10:00:00', soloMartes)).toThrow(
      MENSAJES_HORARIO.DIA_NO_LABORAL,
    );
  });

  it.each([ABRIR, OPERAR, NUEVA_ORDEN, CERRAR])(
    'administrador: %s sobre una jornada de fecha futura es 403',
    (accion) => {
      expect(intentar('administrador', accion, '10:00:00', { jornada: { fecha: MANANA } })).toThrow(
        MENSAJES_HORARIO.JORNADA_DE_OTRO_DIA,
      );
    },
  );

  it.each(['superadmin', 'soporte'])('%s no está sujeto al horario', (rol) => {
    [ABRIR, OPERAR, NUEVA_ORDEN, CERRAR].forEach((accion) => {
      expect(intentar(rol, accion, '23:00:00', { jornada: { fecha: MANANA } })).not.toThrow();
    });
  });

  it.each(['administrador', 'superadmin', 'soporte'])(
    '%s: la extensión solo se pide en tolerancia y una sola vez',
    (rol) => {
      expect(intentar(rol, EXTENDER, '18:30:00')).not.toThrow();
      expect(intentar(rol, EXTENDER, '12:00:00')).toThrow(AccesoDenegado);
      expect(intentar(rol, EXTENDER, '18:30:00', { extension: EXTENSION })).toThrow(Conflicto);
    },
  );
});
