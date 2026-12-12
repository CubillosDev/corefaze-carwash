const reloj = require('../../src/utils/reloj');
const { instanteEnBogota } = require('../../src/utils/fechaNegocio');

/**
 * Fija `reloj.ahora()` a `fecha` y `hora` de Bogotá. Solo espía esa función: Date y los
 * timers siguen siendo reales, así supertest y Supabase no se cuelgan. Se restaura sola
 * después de cada prueba (tests/utils/jestSetup.js).
 */
const fijarReloj = (fecha, hora = '10:00') => {
  jest.spyOn(reloj, 'ahora').mockReturnValue(instanteEnBogota(fecha, hora));
};

module.exports = { fijarReloj };
