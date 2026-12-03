const { AsyncLocalStorage } = require('node:async_hooks');

/**
 * Mide cuánto tiempo pasa cada petición HTTP esperando a la base de datos.
 *
 * supabase-js hace cada consulta con `fetch`. `fetchMedido` envuelve ese
 * `fetch` y suma la duración y la cantidad de consultas en la medición de la
 * petición que las originó (AsyncLocalStorage la sigue a través de los
 * `await`). Solo se guardan números: ni tablas, ni URLs, ni parámetros, para
 * que la cabecera Server-Timing no revele detalles internos.
 */
const almacen = new AsyncLocalStorage();

const crearMedicion = () => ({ consultas: 0, milisegundosBd: 0 });

/**
 * Ejecuta `funcion` con una medición nueva asociada a la petición actual.
 *
 * @param {{ consultas: number, milisegundosBd: number }} medicion
 * @param {() => void} funcion
 */
const ejecutarConMedicion = (medicion, funcion) => almacen.run(medicion, funcion);

/**
 * `fetch` que anota la duración de cada consulta en la medición activa.
 * Fuera de una petición (scripts, arranque) se comporta como `fetch` normal.
 * La duración va hasta que llegan las cabeceras de la respuesta: incluye la
 * red y el tiempo de la consulta en la base, que es lo que se quiere medir.
 *
 * @type {typeof fetch}
 */
const fetchMedido = async (...argumentos) => {
  const medicion = almacen.getStore();
  if (!medicion) return fetch(...argumentos);
  const inicio = process.hrtime.bigint();
  try {
    return await fetch(...argumentos);
  } finally {
    medicion.consultas += 1;
    medicion.milisegundosBd += Number(process.hrtime.bigint() - inicio) / 1e6;
  }
};

/**
 * Valor de la cabecera Server-Timing: tiempo total en base de datos, número de
 * consultas y tiempo total de la petición. Con consultas en paralelo, `db` es
 * la suma de sus duraciones y puede superar a `total`.
 *
 * @param {{ consultas: number, milisegundosBd: number }} medicion
 * @param {number} milisegundosTotal
 * @returns {string}
 */
const cabeceraServerTiming = (medicion, milisegundosTotal) =>
  [
    `db;dur=${medicion.milisegundosBd.toFixed(1)}`,
    `consultas;desc="${medicion.consultas}"`,
    `total;dur=${milisegundosTotal.toFixed(1)}`,
  ].join(', ');

module.exports = { crearMedicion, ejecutarConMedicion, fetchMedido, cabeceraServerTiming };
