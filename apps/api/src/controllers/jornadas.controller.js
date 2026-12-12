const jornadasService = require('../services/jornadas.service');
const ordenesLavadoService = require('../services/ordenesLavado.service');
const { ESTADOS_JORNADA } = require('../constants/dominio');
const fechaNegocio = require('../utils/fechaNegocio');
const { actorDe } = require('../utils/actor');

/**
 * Con Express 5, un error lanzado en un handler async llega al middleware
 * de errores solo: no hace falta try/catch aquí si no hay lógica extra en
 * el catch (ver errores.middleware.js).
 */

/**
 * Agrega a la jornada sus totales (SCRUM-38): unidades y ventaTotal
 * vienen de sus propias órdenes; diferenciaCaja queda en null hasta que
 * exista el cierre de caja (arqueo), que todavía no está construido.
 * Devuelve un objeto nuevo: la jornada que devuelve el service nunca
 * queda con estos campos derivados pegados permanentemente.
 *
 * @param {object} jornada
 * @param {{ unidades: number, ventaTotal: number }} totales
 * @returns {object}
 */
const conTotales = (jornada, totales) => ({
  ...jornada,
  unidades: totales.unidades,
  ventaTotal: totales.ventaTotal,
  diferenciaCaja: null,
});

/**
 * GET /api/jornadas
 * Pide los totales de TODAS las jornadas listadas en una sola consulta
 * (obtenerTotalesPorJornada), no una por jornada: con las jornadas ya
 * reales y permanentes en Supabase (SCRUM-152), una consulta aparte por
 * cada una de la lista sería un N+1 que crece sin límite con el tiempo.
 */
const listar = async (req, res) => {
  const { desde, hasta } = req.datos.consulta;
  const jornadas = await jornadasService.listarJornadas({ desde, hasta });
  const totalesPorJornada = await ordenesLavadoService.obtenerTotalesPorJornada(
    jornadas.map((jornada) => jornada.id),
  );
  // Solo la jornada abierta (a lo sumo una) consulta su horario.
  const horarios = await Promise.all(
    jornadas.map((jornada) => jornadasService.obtenerHorarioPublico(jornada)),
  );
  return res.status(200).json({
    jornadas: jornadas.map((jornada, indice) => ({
      ...conTotales(jornada, totalesPorJornada.get(jornada.id)),
      horario: horarios[indice],
    })),
  });
};

/**
 * GET /api/jornadas/actual
 * La jornada de hoy en Bogotá (null si no se ha abierto), con el conteo de
 * sus órdenes por fase calculado en SQL (ADR 0011). Para la app móvil, que
 * antes listaba todas las jornadas y buscaba la de hoy. `horario` (ADR 0012)
 * también va sin jornada: dice entre qué horas se puede abrir.
 */
const actual = async (_req, res) => {
  const fecha = fechaNegocio.fechaDeHoyEnBogota();
  const jornada = await jornadasService.obtenerJornadaPorFecha(fecha);
  const horario = await jornadasService.obtenerHorarioPublico(jornada);

  if (!jornada) {
    return res.status(200).json({ fecha, jornada: null, horario });
  }

  const ordenesPorEstado = await ordenesLavadoService.contarOrdenesPorEstado(jornada.id);
  return res.status(200).json({ fecha, jornada: { ...jornada, ordenesPorEstado }, horario });
};

/** GET /api/jornadas/:id: una sola jornada, así que un solo obtenerTotalesDeJornada basta. */
const obtenerPorId = async (req, res) => {
  const { id } = req.datos.parametros;
  const jornada = await jornadasService.obtenerJornadaOFallar(id);
  const totales = await ordenesLavadoService.obtenerTotalesDeJornada(jornada.id);
  const horario = await jornadasService.obtenerHorarioPublico(jornada);
  return res.status(200).json({ jornada: { ...conTotales(jornada, totales), horario } });
};

/** POST /api/jornadas: crea (abre) la jornada del día. */
const abrir = async (req, res) => {
  const jornada = await jornadasService.abrirJornada(actorDe(req));
  return res.status(201).json({ mensaje: 'Jornada abierta correctamente', jornada });
};

/** POST /api/jornadas/:id/extensiones (ADR 0012) */
const crearExtension = async (req, res) => {
  const { id } = req.datos.parametros;
  const { motivo } = req.datos.cuerpo;
  const extension = await jornadasService.crearExtension(id, motivo, actorDe(req));
  return res.status(201).json({ mensaje: 'Extensión registrada correctamente', extension });
};

/** GET /api/jornadas/:id/extensiones */
const listarExtensiones = async (req, res) => {
  const { id } = req.datos.parametros;
  const extensiones = await jornadasService.listarExtensionesDeJornada(id);
  return res.status(200).json({ extensiones });
};

/**
 * PATCH /api/jornadas/:id/estado
 * El verbo va en el método HTTP, no en la URL: este único endpoint
 * reemplaza los antiguos POST /abrir, PATCH /:id/cerrar y PATCH
 * /:id/reabrir. El validator ya garantiza que "estado" es "cerrada" o
 * "abierta" (único otro valor del enum ESTADOS_JORNADA); el controller
 * solo despacha a la función de negocio correspondiente.
 */
const cambiarEstado = async (req, res) => {
  const { id } = req.datos.parametros;
  const { estado } = req.datos.cuerpo;

  if (estado === ESTADOS_JORNADA.CERRADA) {
    const jornada = await jornadasService.cerrarJornada(id, actorDe(req));
    return res.status(200).json({ mensaje: 'Jornada cerrada correctamente', jornada });
  }

  const jornada = await jornadasService.reabrirJornada(id, req.usuario.id);
  return res.status(200).json({ mensaje: 'Jornada reabierta correctamente', jornada });
};

module.exports = {
  listar,
  actual,
  obtenerPorId,
  abrir,
  cambiarEstado,
  crearExtension,
  listarExtensiones,
};
