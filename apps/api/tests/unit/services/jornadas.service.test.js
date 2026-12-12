const { supabase } = require('../../../src/db/supabaseCliente');
const { aCamelCase } = require('../../../src/utils/mapearCampos');
const { fechaDeHoyEnBogota } = require('../../../src/utils/fechaNegocio');
const reloj = require('../../../src/utils/reloj');
const { fijarReloj } = require('../../utils/reloj');
const {
  obtenerJornadaAbierta,
  obtenerJornadaPorId,
  obtenerJornadaOFallar,
  listarJornadas,
  abrirJornada,
  cerrarJornada,
  reabrirJornada,
  jornadaEstaAbierta,
  crearExtension,
  listarExtensionesDeJornada,
} = require('../../../src/services/jornadas.service');
const { NoEncontrado, Conflicto, AccesoDenegado } = require('../../../src/utils/errores');

const USUARIO_ID_PRUEBA = 1;
const actorDe = (rol) => ({ id: USUARIO_ID_PRUEBA, rol });

const hoyDePrueba = () => fechaDeHoyEnBogota(reloj.ahora());

const limpiarFecha = async (fecha) => {
  const { data } = await supabase.from('jornadas').select('id').eq('fecha', fecha).maybeSingle();
  if (data) {
    // Sus hijos bloquean el borrado (on delete restrict).
    await supabase.from('extensiones_jornada').delete().eq('jornada_id', data.id);
    await supabase.from('reaperturas_jornada').delete().eq('jornada_id', data.id);
    await supabase.from('tokens_jornada').update({ jornada_id: null }).eq('jornada_id', data.id);
    await supabase.from('jornadas').delete().eq('id', data.id);
  }
};

const anioAleatorio = (desde, hasta) => desde + Math.floor(Math.random() * (hasta - desde));

/** Jornada abierta de otra fecha, insertada directo: abrirJornada() siempre usa la de hoy. */
const insertarJornadaAbiertaDeOtraFecha = async (fecha) => {
  const { data, error } = await supabase
    .from('jornadas')
    .insert({ fecha, estado: 'abierta' })
    .select('id, fecha, estado')
    .single();

  if (error) {
    throw error;
  }

  return aCamelCase(data);
};

// idx_jornadas_una_abierta es GLOBAL (una sola jornada abierta en todo el
// sistema, sin importar su fecha): una jornada que quedó abierta en OTRO
// archivo de pruebas (con una fecha aleatoria cualquiera) bloquearía
// abrir la de hoy aquí. Por eso cada prueba también cierra cualquier
// jornada abierta que encuentre, además de borrar la de hoy (única para
// siempre por jornadas_fecha_key, sin importar el estado).
const limpiarEstadoDeJornadas = async () => {
  const { data: abierta } = await supabase
    .from('jornadas')
    .select('id')
    .eq('estado', 'abierta')
    .maybeSingle();

  if (abierta) {
    await supabase
      .from('jornadas')
      .update({ estado: 'cerrada', cerrada_en: new Date().toISOString() })
      .eq('id', abierta.id);
  }

  await limpiarFecha(hoyDePrueba());
};

beforeEach(() => limpiarEstadoDeJornadas());

/**
 * Jornada ya cerrada de otra fecha, insertada directo contra la BD (bypass
 * del service: abrirJornada siempre usa la fecha de hoy). La fecha debe
 * ser única para siempre (jornadas_fecha_key): quien llama a esta función
 * es responsable de pasar una que no se repita entre pruebas ni corridas.
 */
const insertarJornadaCerradaDeOtraFecha = async (fecha) => {
  const { data, error } = await supabase
    .from('jornadas')
    .insert({ fecha, estado: 'cerrada', cerrada_en: new Date().toISOString() })
    .select('id, fecha, estado, abierta_en, abierta_por, cerrada_en, cerrada_por')
    .single();

  if (error) {
    throw error;
  }

  return { ...aCamelCase(data), reaperturas: [] };
};

describe('jornadas.service', () => {
  describe('abrirJornada', () => {
    it('abre la primera jornada con la fecha de hoy y estado abierta', async () => {
      const jornada = await abrirJornada();

      expect(jornada).toMatchObject({ fecha: hoyDePrueba(), estado: 'abierta' });
      expect(typeof jornada.id).toBe('number');
      expect(jornada.abiertaPor).toBeNull();
      expect(jornada.cerradaEn).toBeNull();
      expect(jornada.cerradaPor).toBeNull();
      expect(jornada.reaperturas).toEqual([]);
    });

    it('rechaza abrir si ya existe una jornada abierta (409)', async () => {
      await abrirJornada();
      await expect(abrirJornada()).rejects.toThrow(Conflicto);
    });

    it('rechaza abrir si ya existe una jornada registrada para hoy, aunque esté cerrada (409)', async () => {
      const primera = await abrirJornada();
      await cerrarJornada(primera.id, { id: USUARIO_ID_PRUEBA });

      await expect(abrirJornada()).rejects.toThrow(Conflicto);
    });
  });

  describe('abrirJornada: horario laboral (ADR 0012)', () => {
    const FECHA_FALSEADA = '2026-06-15'; // lunes

    beforeEach(() => limpiarFecha(FECHA_FALSEADA));
    afterEach(() => limpiarFecha(FECHA_FALSEADA));

    it('sin actor (o un rol distinto de administrador), abre sin importar la hora', async () => {
      fijarReloj(FECHA_FALSEADA, '03:00'); // 3 a.m.: muy fuera del horario por defecto
      await expect(abrirJornada(actorDe(undefined))).resolves.toMatchObject({ estado: 'abierta' });
    });

    it('administrador: rechaza abrir fuera de la ventana (403)', async () => {
      fijarReloj(FECHA_FALSEADA, '03:00');
      await expect(abrirJornada(actorDe('administrador'))).rejects.toThrow(AccesoDenegado);
    });

    it('administrador: abre dentro de la ventana (07:30-18:00 por defecto)', async () => {
      fijarReloj(FECHA_FALSEADA, '08:00');
      await expect(abrirJornada(actorDe('administrador'))).resolves.toMatchObject({
        estado: 'abierta',
      });
    });

    it('superadmin y soporte abren sin importar la hora', async () => {
      fijarReloj(FECHA_FALSEADA, '03:00');
      await expect(abrirJornada(actorDe('superadmin'))).resolves.toMatchObject({
        estado: 'abierta',
      });
    });
  });

  describe('fecha de la jornada: zona horaria America/Bogota', () => {
    const FECHA_FALSEADA = '2026-03-15';

    beforeEach(() => limpiarFecha(FECHA_FALSEADA));
    afterEach(() => limpiarFecha(FECHA_FALSEADA));

    it('usa la fecha de Bogotá sin importar la zona del servidor: 8 p.m. en Bogotá no adelanta la fecha un día', async () => {
      // Las 8 p.m. del 15 de marzo en Bogotá son la 1 a.m. del 16 en UTC.
      fijarReloj(FECHA_FALSEADA, '20:00');

      const jornada = await abrirJornada();

      expect(jornada.fecha).toBe(FECHA_FALSEADA);
    });
  });

  describe('cerrarJornada', () => {
    it('cierra una jornada abierta y fija cerradaEn', async () => {
      const jornada = await abrirJornada();
      const cerrada = await cerrarJornada(jornada.id, { id: USUARIO_ID_PRUEBA });

      expect(cerrada.estado).toBe('cerrada');
      expect(cerrada.cerradaEn).not.toBeNull();
    });

    it('rechaza cerrar una jornada que ya está cerrada (409)', async () => {
      const jornada = await abrirJornada();
      await cerrarJornada(jornada.id, { id: USUARIO_ID_PRUEBA });

      await expect(cerrarJornada(jornada.id, { id: USUARIO_ID_PRUEBA })).rejects.toThrow(Conflicto);
    });

    it('lanza NoEncontrado si el id no existe', async () => {
      await expect(cerrarJornada(999999999, { id: USUARIO_ID_PRUEBA })).rejects.toThrow(
        NoEncontrado,
      );
    });

    it('ADR 0012: un administrador no cierra una jornada de fecha futura (403)', async () => {
      const fechaFutura = `${anioAleatorio(3000, 8000)}-08-01`;
      const jornada = await insertarJornadaAbiertaDeOtraFecha(fechaFutura);

      await expect(
        cerrarJornada(jornada.id, { id: USUARIO_ID_PRUEBA, rol: 'administrador' }),
      ).rejects.toThrow(AccesoDenegado);
    });

    it('ADR 0012: superadmin y soporte SÍ pueden cerrar una jornada de fecha posterior a hoy', async () => {
      const fechaFutura = `${anioAleatorio(3000, 8000)}-08-02`;
      const jornada = await insertarJornadaAbiertaDeOtraFecha(fechaFutura);

      await expect(
        cerrarJornada(jornada.id, { id: USUARIO_ID_PRUEBA, rol: 'superadmin' }),
      ).resolves.toMatchObject({ estado: 'cerrada' });
    });
  });

  describe('cerrarJornada: cierre_tardio (ADR 0012)', () => {
    const FECHA_FALSEADA = '2026-06-15'; // lunes

    beforeEach(() => limpiarFecha(FECHA_FALSEADA));
    afterEach(() => limpiarFecha(FECHA_FALSEADA));

    it('cierre a tiempo (dentro de "abierto"): cierreTardio queda en false', async () => {
      fijarReloj(FECHA_FALSEADA, '12:00');
      const jornada = await abrirJornada();
      const cerrada = await cerrarJornada(jornada.id, { id: USUARIO_ID_PRUEBA });
      expect(cerrada.cierreTardio).toBe(false);
    });

    it('cierre dentro de tolerancia (sin pasarse del límite): cierreTardio sigue en false', async () => {
      fijarReloj(FECHA_FALSEADA, '18:30'); // hora_fin 18:00 + 30 min, tolerancia 60 min
      const jornada = await abrirJornada();
      const cerrada = await cerrarJornada(jornada.id, { id: USUARIO_ID_PRUEBA });
      expect(cerrada.cierreTardio).toBe(false);
    });

    it('cierre pasado el límite de tolerancia: cierreTardio queda en true', async () => {
      fijarReloj(FECHA_FALSEADA, '07:00');
      const jornada = await abrirJornada();
      fijarReloj(FECHA_FALSEADA, '19:01'); // hora_fin 18:00 + tolerancia 60 min, ya vencida
      const cerrada = await cerrarJornada(jornada.id, { id: USUARIO_ID_PRUEBA });
      expect(cerrada.cierreTardio).toBe(true);
    });

    it('cierre de una jornada de un día anterior: cierreTardio en true', async () => {
      const fechaVieja = `${anioAleatorio(1000, 2025)}-03-10`;
      const jornada = await insertarJornadaAbiertaDeOtraFecha(fechaVieja);
      const cerrada = await cerrarJornada(jornada.id, { id: USUARIO_ID_PRUEBA });
      expect(cerrada.cierreTardio).toBe(true);
    });
  });

  describe('reabrirJornada', () => {
    it('reabre una jornada cerrada y registra la reapertura', async () => {
      // No se usa la jornada de "hoy": reabrirJornada() escribe una fila
      // en reaperturas_jornada, y esa tabla es de solo inserción incluso
      // para service_role (ni el backend puede borrarla). Si esta prueba
      // reabriera la de hoy, la dejaría con una reapertura para siempre,
      // bloqueando jornadas_fecha_key para cualquier otra prueba (de este
      // archivo o de cualquier otro) que necesite abrir la de hoy después.
      const fecha = `${1000 + Math.floor(Math.random() * 9000)}-02-01`;
      const jornada = await insertarJornadaCerradaDeOtraFecha(fecha);

      const reabierta = await reabrirJornada(jornada.id, USUARIO_ID_PRUEBA);

      expect(reabierta.estado).toBe('abierta');
      expect(reabierta.reaperturas).toHaveLength(1);
      expect(reabierta.reaperturas[0].en).toBeDefined();
    });

    it('rechaza reabrir una jornada que no está cerrada (409)', async () => {
      const jornada = await abrirJornada();
      await expect(reabrirJornada(jornada.id, USUARIO_ID_PRUEBA)).rejects.toThrow(Conflicto);
    });

    it('rechaza reabrir si ya hay otra jornada abierta (409)', async () => {
      const primera = await abrirJornada();
      await cerrarJornada(primera.id, { id: USUARIO_ID_PRUEBA });

      // La jornada "otra" se inserta cerrada y luego se reabre para
      // simular que ya quedó abierta, sin pasar por abrirJornada (que
      // siempre usaría la fecha de hoy, ya ocupada por "primera").
      const fechaOtraJornada = `${1000 + Math.floor(Math.random() * 9000)}-01-01`;
      const otra = await insertarJornadaCerradaDeOtraFecha(fechaOtraJornada);
      await reabrirJornada(otra.id, USUARIO_ID_PRUEBA);

      await expect(reabrirJornada(primera.id, USUARIO_ID_PRUEBA)).rejects.toThrow(Conflicto);
    });

    it('lanza NoEncontrado si el id no existe', async () => {
      await expect(reabrirJornada(999999999, USUARIO_ID_PRUEBA)).rejects.toThrow(NoEncontrado);
    });

    it('resetea cierreTardio a false (ADR 0012)', async () => {
      const fechaVieja = `${anioAleatorio(1000, 2025)}-04-20`;
      const abierta = await insertarJornadaAbiertaDeOtraFecha(fechaVieja);
      const cerrada = await cerrarJornada(abierta.id, { id: USUARIO_ID_PRUEBA });
      expect(cerrada.cierreTardio).toBe(true); // confirma el punto de partida

      const reabierta = await reabrirJornada(abierta.id, USUARIO_ID_PRUEBA);
      expect(reabierta.cierreTardio).toBe(false);
    });
  });

  describe('crearExtension / listarExtensionesDeJornada (ADR 0012)', () => {
    const MOTIVO_VALIDO = 'Cliente llegó tarde con el vehículo';

    // Una extensión no se borra nunca: cada prueba usa una fecha que no se repite.
    const fechaAleatoria = () => `${anioAleatorio(1000, 10000)}-06-15`;

    it('crea la extensión mientras la jornada está en fase tolerancia', async () => {
      const fecha = fechaAleatoria();
      fijarReloj(fecha, '07:00');
      const jornada = await abrirJornada();
      fijarReloj(fecha, '18:30'); // hora_fin 18:00, tolerancia 60 min

      const extension = await crearExtension(jornada.id, MOTIVO_VALIDO, actorDe('administrador'));

      // Queda guardada la hora límite: 18:00 + 60 de tolerancia + 60 de extensión.
      expect(extension).toMatchObject({ jornadaId: jornada.id, motivo: MOTIVO_VALIDO });
      expect(new Date(extension.vigenteHasta)).toEqual(new Date(`${fecha}T20:00:00-05:00`));
    });

    it('rechaza una segunda extensión para la misma jornada (409 "Ya se usó la extensión de hoy")', async () => {
      const fecha = fechaAleatoria();
      fijarReloj(fecha, '07:00');
      const jornada = await abrirJornada();
      fijarReloj(fecha, '18:30');
      await crearExtension(jornada.id, MOTIVO_VALIDO, actorDe('administrador'));

      await expect(
        crearExtension(jornada.id, MOTIVO_VALIDO, actorDe('administrador')),
      ).rejects.toThrow(new Conflicto('Ya se usó la extensión de hoy'));
    });

    it('rechaza extender una jornada ya cerrada (409)', async () => {
      const fecha = fechaAleatoria();
      fijarReloj(fecha, '07:00');
      const jornada = await abrirJornada();
      await cerrarJornada(jornada.id, actorDe('superadmin'));
      fijarReloj(fecha, '18:30');

      await expect(
        crearExtension(jornada.id, MOTIVO_VALIDO, actorDe('administrador')),
      ).rejects.toThrow(new Conflicto('Solo se puede extender una jornada abierta'));
    });

    it('rechaza pedirla fuera de fase tolerancia (403)', async () => {
      const fecha = fechaAleatoria();
      fijarReloj(fecha, '12:00'); // abierto, no tolerancia
      const jornada = await abrirJornada();

      await expect(
        crearExtension(jornada.id, MOTIVO_VALIDO, actorDe('administrador')),
      ).rejects.toThrow(AccesoDenegado);
    });

    it('lanza NoEncontrado si la jornada no existe', async () => {
      await expect(
        crearExtension(999999999, MOTIVO_VALIDO, actorDe('administrador')),
      ).rejects.toThrow(NoEncontrado);
    });

    it('listarExtensionesDeJornada devuelve [] sin extensión, y [extensión] con ella', async () => {
      const fecha = fechaAleatoria();
      fijarReloj(fecha, '07:00');
      const jornada = await abrirJornada();

      await expect(listarExtensionesDeJornada(jornada.id)).resolves.toEqual([]);

      fijarReloj(fecha, '18:30');
      await crearExtension(jornada.id, MOTIVO_VALIDO, actorDe('administrador'));

      const extensiones = await listarExtensionesDeJornada(jornada.id);
      expect(extensiones).toHaveLength(1);
      expect(extensiones[0]).toMatchObject({ jornadaId: jornada.id, motivo: MOTIVO_VALIDO });
    });
  });

  describe('listarJornadas', () => {
    let fechaA;
    let fechaB;
    let fechaC;

    // Las 3 fechas deben ser únicas para siempre (jornadas_fecha_key): un
    // año aleatorio distinto en cada prueba de este bloque, para no chocar
    // ni entre las pruebas del propio bloque ni con otras corridas.
    beforeEach(async () => {
      const anioBase = 1000 + Math.floor(Math.random() * 9000);
      fechaA = `${anioBase}-01-05`;
      fechaB = `${anioBase}-01-10`;
      fechaC = `${anioBase}-01-15`;
      await insertarJornadaCerradaDeOtraFecha(fechaA);
      await insertarJornadaCerradaDeOtraFecha(fechaB);
      await insertarJornadaCerradaDeOtraFecha(fechaC);
    });

    it('incluye las jornadas creadas cuando no hay filtros', async () => {
      const resultado = await listarJornadas();
      expect(resultado.map((jornada) => jornada.fecha)).toEqual(
        expect.arrayContaining([fechaA, fechaB, fechaC]),
      );
    });

    it('filtra por desde', async () => {
      // Acotado también por "hasta" (a la propia fechaC): un filtro
      // "desde" sin tope superior barrería con cualquier otra fecha
      // futura que haya quedado de otro archivo de pruebas.
      const resultado = await listarJornadas({ desde: fechaB, hasta: fechaC });
      expect(resultado.map((jornada) => jornada.fecha)).toEqual([fechaB, fechaC]);
    });

    it('filtra por hasta', async () => {
      // Acotado también por "desde" (a la propia fechaA), por la misma
      // razón que el filtro "desde" se acota con "hasta" arriba.
      const resultado = await listarJornadas({ desde: fechaA, hasta: fechaB });
      expect(resultado.map((jornada) => jornada.fecha)).toEqual([fechaA, fechaB]);
    });

    it('filtra por desde y hasta combinados', async () => {
      const anioBase = fechaA.slice(0, 4);
      const resultado = await listarJornadas({
        desde: `${anioBase}-01-06`,
        hasta: `${anioBase}-01-12`,
      });
      expect(resultado.map((jornada) => jornada.fecha)).toEqual([fechaB]);
    });
  });

  describe('obtenerJornadaAbierta', () => {
    it('devuelve null si no hay ninguna jornada abierta', async () => {
      await expect(obtenerJornadaAbierta()).resolves.toBeNull();
    });

    it('devuelve la jornada abierta', async () => {
      const jornada = await abrirJornada();
      await expect(obtenerJornadaAbierta()).resolves.toEqual(jornada);
    });
  });

  describe('obtenerJornadaPorId / obtenerJornadaOFallar', () => {
    it('obtenerJornadaPorId devuelve null si el id no existe', async () => {
      await expect(obtenerJornadaPorId(999999999)).resolves.toBeNull();
    });

    it('obtenerJornadaOFallar lanza NoEncontrado si el id no existe', async () => {
      await expect(obtenerJornadaOFallar(999999999)).rejects.toThrow(NoEncontrado);
    });
  });

  describe('jornadaEstaAbierta', () => {
    it('devuelve true si la jornada está abierta', async () => {
      const jornada = await abrirJornada();
      await expect(jornadaEstaAbierta(jornada.id)).resolves.toBe(true);
    });

    it('devuelve false si la jornada está cerrada', async () => {
      const jornada = await abrirJornada();
      await cerrarJornada(jornada.id, { id: USUARIO_ID_PRUEBA });
      await expect(jornadaEstaAbierta(jornada.id)).resolves.toBe(false);
    });

    it('devuelve false si el id no existe', async () => {
      await expect(jornadaEstaAbierta(999999999)).resolves.toBe(false);
    });
  });
});
