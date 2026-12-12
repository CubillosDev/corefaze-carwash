const {
  crearMedicion,
  ejecutarConMedicion,
  fetchMedido,
  cabeceraServerTiming,
} = require('../../../src/utils/medicionBd');

describe('medicionBd', () => {
  let fetchOriginal;

  beforeEach(() => {
    fetchOriginal = global.fetch;
    global.fetch = jest.fn(async () => new Response('[]', { status: 200 }));
  });

  afterEach(() => {
    global.fetch = fetchOriginal;
  });

  it('cuenta y cronometra las consultas hechas dentro de una petición', async () => {
    const medicion = crearMedicion();
    await new Promise((resolver) => {
      ejecutarConMedicion(medicion, async () => {
        await fetchMedido('http://bd.local/rest/v1/clientes');
        await Promise.all([fetchMedido('http://bd.local/a'), fetchMedido('http://bd.local/b')]);
        resolver();
      });
    });
    expect(medicion.consultas).toBe(3);
    expect(medicion.milisegundosBd).toBeGreaterThanOrEqual(0);
    expect(global.fetch).toHaveBeenCalledTimes(3);
  });

  it('cuenta también una consulta que falla', async () => {
    global.fetch = jest.fn(async () => {
      throw new Error('red caída');
    });
    const medicion = crearMedicion();
    await new Promise((resolver) => {
      ejecutarConMedicion(medicion, async () => {
        await expect(fetchMedido('http://bd.local/x')).rejects.toThrow('red caída');
        resolver();
      });
    });
    expect(medicion.consultas).toBe(1);
  });

  it('fuera de una petición se comporta como fetch normal', async () => {
    const respuesta = await fetchMedido('http://bd.local/x', { method: 'GET' });
    expect(respuesta.status).toBe(200);
    expect(global.fetch).toHaveBeenCalledWith('http://bd.local/x', { method: 'GET' });
  });

  it('las mediciones de peticiones simultáneas no se mezclan', async () => {
    const primera = crearMedicion();
    const segunda = crearMedicion();
    await Promise.all([
      new Promise((resolver) => {
        ejecutarConMedicion(primera, async () => {
          await fetchMedido('http://bd.local/1');
          await fetchMedido('http://bd.local/2');
          resolver();
        });
      }),
      new Promise((resolver) => {
        ejecutarConMedicion(segunda, async () => {
          await fetchMedido('http://bd.local/3');
          resolver();
        });
      }),
    ]);
    expect(primera.consultas).toBe(2);
    expect(segunda.consultas).toBe(1);
  });

  it('la cabecera Server-Timing solo lleva números genéricos', () => {
    const valor = cabeceraServerTiming({ consultas: 4, milisegundosBd: 812.345 }, 850.06);
    expect(valor).toBe('db;dur=812.3, consultas;desc="4", total;dur=850.1');
  });
});
