const request = require('supertest');
const { crearApp } = require('../../src/app');
const { supabase } = require('../../src/db/supabaseCliente');
const { generarToken } = require('../../src/utils/jwt.util');
const { fechaDeHoyEnBogota } = require('../../src/utils/fechaNegocio');
const {
  generarSello,
  crearGeneradorDeValorUnico,
  baseAleatoriaDeServicio,
} = require('../utils/valorUnico');
const { fijarReloj } = require('../utils/reloj');

const LLAVE = 'k'.repeat(40);

const app = crearApp({
  apiKeys: { postman: LLAVE, admin: 'a'.repeat(40), movil: 'm'.repeat(40), web: 'w'.repeat(40) },
  origenPermitido: 'http://localhost:5173',
});

// RBAC (SCRUM-139): todo el recurso exige API Key + JWT con rol autorizado.
// autenticarJWT ya no toma el rol del payload del token: vuelve a
// consultar al usuario actual en Supabase (hallazgo de revisión del PR
// #7, SCRUM-152), así que estos ids deben ser los mismos (y en el mismo
// orden) que los 4 usuarios de supabase/seed.sql — uno por rol.
const ROLES_DE_PRUEBA = ['superadmin', 'administrador', 'soporte', 'pendiente'];
const idDeRolDePrueba = (rol) => ROLES_DE_PRUEBA.indexOf(rol) + 1;
const tokenDe = (rol) =>
  generarToken({ id: idDeRolDePrueba(rol), email: `${rol}@lavadero.com`, rol });
const TOKEN_SUPERADMIN = tokenDe('superadmin');
const TOKEN_ADMINISTRADOR = tokenDe('administrador');
const TOKEN_SOPORTE = tokenDe('soporte');
const TOKEN_PENDIENTE = tokenDe('pendiente');

// jornadas.service.js ya escribe en el Supabase local (SCRUM-152): a
// diferencia del array en memoria de antes, jornadas_fecha_key es única
// POR SIEMPRE para la fecha de "hoy" (abrirJornada() siempre usa la fecha
// de reloj.ahora()). Sin limpiarla, solo la PRIMERA prueba de toda la
// sesión podría abrir la jornada de hoy; todas las demás (de este archivo
// y de cualquier otro) chocarían con jornadas_fecha_key. Por eso cada
// prueba empieza borrando la jornada de hoy (y lo que bloquea el borrado
// por FK) si ya existía.
const limpiarJornadaDeHoy = async () => {
  const { data: jornadaDeHoy } = await supabase
    .from('jornadas')
    .select('id')
    .eq('fecha', HOY)
    .maybeSingle();

  if (jornadaDeHoy) {
    await supabase.from('extensiones_jornada').delete().eq('jornada_id', jornadaDeHoy.id);
    await supabase.from('reaperturas_jornada').delete().eq('jornada_id', jornadaDeHoy.id);
    await supabase
      .from('tokens_jornada')
      .update({ jornada_id: null })
      .eq('jornada_id', jornadaDeHoy.id);
    await supabase.from('jornadas').delete().eq('id', jornadaDeHoy.id);
  }
};

// Cada prueba empieza a las 3 p. m. de hoy, dentro del horario por defecto
// (ADR 0012): el administrador de conToken no depende de la hora real.
const HOY = fechaDeHoyEnBogota(new Date());

/** Una fecha que no se repite entre pruebas ni entre corridas. */
const fechaUnica = (mesDia) => `${1000 + Math.floor(Math.random() * 9000)}-${mesDia}`;

// idx_jornadas_una_abierta es GLOBAL (una sola jornada abierta en todo el
// sistema, sin importar su fecha): una jornada que quedó abierta en OTRO
// archivo de pruebas (con una fecha aleatoria cualquiera) bloquearía
// abrir la de hoy aquí.
const cerrarCualquierJornadaAbierta = async () => {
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
};

// reabrirJornada() escribe una fila en reaperturas_jornada, de solo
// inserción incluso para service_role (ni el backend puede borrarla): si
// una prueba reabriera la jornada de HOY, la dejaría con esa reapertura
// para siempre, bloqueando jornadas_fecha_key para cualquier otra prueba
// (de este archivo o de cualquier otro) que necesite abrir la de hoy
// después. Por eso la única prueba que de verdad reabre una jornada usa
// una fecha arbitraria, insertada directo contra la BD (no hay endpoint
// público para abrir una jornada que no sea la de hoy).
const crearJornadaCerradaDeOtraFecha = async () => {
  const fecha = `${1000 + Math.floor(Math.random() * 9000)}-02-01`;
  const { data, error } = await supabase
    .from('jornadas')
    .insert({ fecha, estado: 'cerrada', cerrada_en: new Date().toISOString() })
    .select('id')
    .single();

  if (error) {
    throw error;
  }

  return data;
};

beforeEach(async () => {
  fijarReloj(HOY, '15:00');
  await cerrarCualquierJornadaAbierta();
  await limpiarJornadaDeHoy();
});

const conApiKey = (metodo, ruta) => request(app)[metodo](ruta).set('X-API-Key', LLAVE);

const conToken = (metodo, ruta, token = TOKEN_ADMINISTRADOR) =>
  conApiKey(metodo, ruta).set('Authorization', `Bearer ${token}`);

const abrirJornada = (token = TOKEN_ADMINISTRADOR) => conToken('post', '/api/jornadas', token);
const cerrarJornada = (id, token = TOKEN_ADMINISTRADOR) =>
  conToken('patch', `/api/jornadas/${id}/estado`, token).send({ estado: 'cerrada' });
const reabrirJornada = (id, token = TOKEN_SUPERADMIN) =>
  conToken('patch', `/api/jornadas/${id}/estado`, token).send({ estado: 'abierta' });

// abrirJornada() (vía POST /api/jornadas) siempre abre la de "hoy": la
// única prueba que de verdad crea órdenes de lavado reales (SCRUM-38) no
// puede usarla, porque esas órdenes quedarían amarradas a "hoy" para
// siempre (ordenes_lavado_jornada_fkey on delete restrict +
// impedir_eliminacion: nunca se borran) — el mismo problema que
// crearJornadaCerradaDeOtraFecha evita arriba para las reaperturas. Se
// inserta directo, con una fecha única, igual que esa, y el reloj se fija
// a esa fecha (ADR 0012).
const anioBaseJornadaDePrueba = 1000 + Math.floor(Math.random() * 9000);
// Arranca en un día aleatorio del año (no siempre en el 1): si otro
// archivo sorteara por pura casualidad el mismo año, es mucho menos
// probable que además arranque exactamente en el mismo día.
let contadorDiaJornadaDePrueba = Math.floor(Math.random() * 300);

const abrirJornadaDePruebaConOrdenes = async () => {
  contadorDiaJornadaDePrueba += 1;
  const fecha = new Date(anioBaseJornadaDePrueba, 0, contadorDiaJornadaDePrueba)
    .toISOString()
    .slice(0, 10);

  const { data, error } = await supabase
    .from('jornadas')
    .insert({ fecha, abierta_por: idDeRolDePrueba('administrador') })
    .select('id')
    .single();

  if (error) {
    throw error;
  }

  fijarReloj(fecha);
  return data.id;
};

// --- Helpers mínimos para probar los agregados de SCRUM-38 ---

// clientes.service.js ya escribe en el Supabase local (SCRUM-152, Etapa
// A), no en un array que el beforeEach pudiera vaciar: el documento es
// único (salto aleatorio + contador) para no chocar ni dentro de esta
// corrida ni con filas de corridas anteriores sin un `db reset` de por medio.
const documentoUnicoCliente = crearGeneradorDeValorUnico(
  generarSello(),
  (sello, contador) => `${sello}${String(contador).padStart(3, '0')}`,
);

// vehiculos.service.js ya escribe en el Supabase local (SCRUM-152), no en
// un array que el beforeEach pudiera vaciar: la placa es única (letras
// fijas por archivo + contador) para no chocar ni dentro de esta corrida
// ni con otro archivo que corra después en la misma secuencia (Jest corre
// apps/api con maxWorkers=1, no en paralelo).
const LETRAS_PLACA = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const letraAleatoriaPlaca = () => LETRAS_PLACA[Math.floor(Math.random() * LETRAS_PLACA.length)];
const prefijoPlaca = `${letraAleatoriaPlaca()}${letraAleatoriaPlaca()}${letraAleatoriaPlaca()}`;
let contadorPlaca = 0;
const siguientePlaca = () => {
  contadorPlaca += 1;
  return `${prefijoPlaca}${String(contadorPlaca).padStart(3, '0')}`;
};

const registrarVehiculoDePrueba = async (overrides = {}) => {
  const { placa, ...resto } = overrides;
  const cliente = await conToken('post', '/api/clientes').send({
    nombre: 'Ana María Torres',
    documento: documentoUnicoCliente(),
    tipo: 'particular',
    telefono: '3001234567',
  });
  const vehiculo = await conToken('post', '/api/vehiculos').send({
    placa: placa ?? siguientePlaca(),
    tipoVehiculo: 'automovil',
    clienteId: cliente.body.cliente.id,
    ...resto,
  });
  return vehiculo.body.vehiculo;
};

// colaboradores.service.js ya escribe en el Supabase local (SCRUM-152), no
// en un array que el beforeEach pudiera vaciar: el documento es único
// (salto aleatorio + contador). El código solo tiene 900 valores posibles
// (100-999, ver la migración de `colaboradores`) y un simple sorteo
// aleatorio choca con los que ya quedaron "activos" de corridas
// anteriores (nada los limpia sin un `db reset`), así que aquí se
// consulta qué códigos ya existen antes de sortear uno libre. Un
// `db reset` periódico sigue siendo necesario para que el rango no se
// agote del todo con el tiempo.
const documentoUnicoColaborador = crearGeneradorDeValorUnico(
  generarSello(),
  (sello, contador) => `${sello}${String(contador).padStart(3, '0')}`,
);

const codigosOcupadosColaborador = new Set();
let siguienteIntentoCodigoColaborador = Math.floor(Math.random() * 900);

beforeAll(async () => {
  const { data, error } = await supabase.from('colaboradores').select('codigo');
  if (error) {
    throw error;
  }
  data.forEach((fila) => codigosOcupadosColaborador.add(fila.codigo));
});

const codigoUnicoColaborador = () => {
  for (let intento = 0; intento < 900; intento += 1) {
    const candidato = 100 + ((siguienteIntentoCodigoColaborador + intento) % 900);
    if (!codigosOcupadosColaborador.has(candidato)) {
      codigosOcupadosColaborador.add(candidato);
      siguienteIntentoCodigoColaborador += intento + 1;
      return candidato;
    }
  }
  throw new Error(
    'No quedan códigos de colaborador libres entre 100 y 999 (hace falta un db reset)',
  );
};

const registrarColaboradorDePrueba = async (overrides = {}) => {
  const { codigo, documento, ...resto } = overrides;
  const respuesta = await conToken('post', '/api/colaboradores').send({
    codigo: codigo ?? codigoUnicoColaborador(),
    nombre: 'Juan Pérez',
    documento: documento ?? documentoUnicoColaborador(),
    telefono: '3001234567',
    porcentajeComision: 0.15,
    tipoVinculacion: 'fijo',
    ...resto,
  });
  return respuesta.body.colaborador;
};

// servicios.service.js ya escribe en el Supabase local (SCRUM-152), no en
// un array que el beforeEach pudiera vaciar: el número usa el bloque fijo
// que este archivo tiene reservado (ARCHIVOS_CON_BLOQUE_DE_SERVICIO en
// valorUnico.js), con un desplazamiento aleatorio que no se sale de él
// (baseAleatoriaDeServicio). El bloque disjunto evita chocar con otro
// archivo aunque corran en secuencia sin `db reset` de por medio
// (.github/workflows/api.yml, causa del PR #42); el desplazamiento evita
// que repetir este archivo sin reset choque con lo que dejó la corrida anterior.
const selloNumeroServicio = baseAleatoriaDeServicio(__filename);
const numeroUnicoServicio = crearGeneradorDeValorUnico(
  selloNumeroServicio,
  (sello, contador) => sello + contador,
);

const registrarServicioDePrueba = async (overrides = {}) => {
  const respuesta = await conToken('post', '/api/servicios').send({
    numero: numeroUnicoServicio(),
    nombre: 'Lavado básico',
    descripcion: 'Lavado exterior con shampoo',
    categoria: 'basico',
    tarifas: [{ tipoVehiculo: 'automovil', valor: 15000 }],
    ...overrides,
  });
  return respuesta.body.servicio;
};

const crearOrdenDePrueba = async (overrides = {}) => {
  const vehiculo = await registrarVehiculoDePrueba({ placa: overrides.placa });
  const colaborador = await registrarColaboradorDePrueba(overrides.colaborador);
  const servicio = await registrarServicioDePrueba(overrides.servicio);

  const respuesta = await conToken('post', '/api/ordenes-lavado').send({
    turno: overrides.turno ?? 1,
    vehiculoId: vehiculo.id,
    servicioId: servicio.id,
    colaboradorId: colaborador.id,
    medioPago: 'efectivo',
  });
  return respuesta.body.orden;
};

describe('POST /api/jornadas', () => {
  it('abre la primera jornada (201) y registra el id del usuario autenticado en abiertaPor (SCRUM-152: antes era su email)', async () => {
    const respuesta = await abrirJornada();

    expect(respuesta.status).toBe(201);
    expect(respuesta.body.jornada.estado).toBe('abierta');
    expect(respuesta.body.jornada.abiertaPor).toBe(idDeRolDePrueba('administrador'));
  });

  it('rechaza abrir una segunda jornada mientras la primera sigue abierta (409)', async () => {
    await abrirJornada();

    const respuesta = await abrirJornada();
    expect(respuesta.status).toBe(409);
  });

  it('rechaza abrir si ya existe una jornada para hoy, aunque esté cerrada (409)', async () => {
    const primera = await abrirJornada();
    await cerrarJornada(primera.body.jornada.id);

    const respuesta = await abrirJornada();
    expect(respuesta.status).toBe(409);
  });

  it('requiere API Key', async () => {
    const respuesta = await request(app)
      .post('/api/jornadas')
      .set('Authorization', `Bearer ${TOKEN_ADMINISTRADOR}`);
    expect(respuesta.status).toBe(401);
  });

  it('requiere JWT (401 sin Authorization, aunque la API Key sea válida)', async () => {
    const respuesta = await conApiKey('post', '/api/jornadas');
    expect(respuesta.status).toBe(401);
  });

  it('soporte también puede abrir la jornada (201)', async () => {
    const respuesta = await abrirJornada(TOKEN_SOPORTE);
    expect(respuesta.status).toBe(201);
  });

  it('RBAC: un usuario "pendiente" no puede abrir la jornada (403)', async () => {
    const respuesta = await abrirJornada(TOKEN_PENDIENTE);
    expect(respuesta.status).toBe(403);
  });

  it.each([
    ['administrador', 403],
    ['superadmin', 201],
    ['soporte', 201],
  ])('ADR 0012: %s abriendo a las 3 a. m. recibe %i', async (rol, estado) => {
    fijarReloj(HOY, '03:00');
    expect((await abrirJornada(tokenDe(rol))).status).toBe(estado);
  });
});

describe('GET /api/jornadas', () => {
  it('lista las jornadas creadas', async () => {
    const creada = await abrirJornada();

    const respuesta = await conToken('get', '/api/jornadas');

    expect(respuesta.status).toBe(200);
    expect(respuesta.body.jornadas.map((jornada) => jornada.id)).toContain(creada.body.jornada.id);
  });

  it('rechaza un filtro desde con formato inválido (400)', async () => {
    const respuesta = await conToken('get', '/api/jornadas?desde=no-es-fecha');
    expect(respuesta.status).toBe(400);
  });

  it('RBAC: un usuario "pendiente" no puede listar (403)', async () => {
    const respuesta = await conToken('get', '/api/jornadas', TOKEN_PENDIENTE);
    expect(respuesta.status).toBe(403);
  });

  it('requiere JWT (401 sin Authorization)', async () => {
    const respuesta = await conApiKey('get', '/api/jornadas');
    expect(respuesta.status).toBe(401);
  });

  it('SCRUM-38: incluye unidades, ventaTotal (agregados de sus propias órdenes) y diferenciaCaja en null', async () => {
    const jornadaId = await abrirJornadaDePruebaConOrdenes();

    await crearOrdenDePrueba({ turno: 1 });
    await crearOrdenDePrueba({ turno: 2 });

    const respuesta = await conToken('get', '/api/jornadas');

    expect(respuesta.status).toBe(200);
    const jornadaEnRespuesta = respuesta.body.jornadas.find((j) => j.id === jornadaId);
    expect(jornadaEnRespuesta.unidades).toBe(2);
    expect(jornadaEnRespuesta.ventaTotal).toBe(30000);
    expect(jornadaEnRespuesta.diferenciaCaja).toBeNull();
  });

  it('ADR 0012: la jornada abierta lleva el bloque horario; una cerrada lo lleva en null', async () => {
    const creada = await abrirJornada();
    const abierta = await conToken('get', '/api/jornadas');
    const enListaAbierta = abierta.body.jornadas.find((j) => j.id === creada.body.jornada.id);
    expect(enListaAbierta.horario).toMatchObject({ fase: 'abierto' });

    await cerrarJornada(creada.body.jornada.id);
    const cerrada = await conToken('get', '/api/jornadas');
    const enListaCerrada = cerrada.body.jornadas.find((j) => j.id === creada.body.jornada.id);
    expect(enListaCerrada.horario).toBeNull();
  });
});

describe('GET /api/jornadas/:id', () => {
  it('devuelve la jornada encontrada (200)', async () => {
    const creada = await abrirJornada();

    const respuesta = await conToken('get', `/api/jornadas/${creada.body.jornada.id}`);

    expect(respuesta.status).toBe(200);
    expect(respuesta.body.jornada.id).toBe(creada.body.jornada.id);
  });

  it('id inexistente: 404', async () => {
    const respuesta = await conToken('get', '/api/jornadas/999999999');
    expect(respuesta.status).toBe(404);
  });

  it('id inválido: 400', async () => {
    const respuesta = await conToken('get', '/api/jornadas/abc');
    expect(respuesta.status).toBe(400);
  });

  it('ADR 0012: lleva el bloque horario mientras está abierta, y null una vez cerrada', async () => {
    const { id } = (await abrirJornada()).body.jornada;
    const horario = async () => (await conToken('get', `/api/jornadas/${id}`)).body.jornada.horario;

    expect(await horario()).toMatchObject({ fase: 'abierto' });
    await cerrarJornada(id);
    expect(await horario()).toBeNull();
  });
});

describe('GET /api/jornadas/actual: bloque horario (ADR 0012)', () => {
  const horarioActual = async () => (await conToken('get', '/api/jornadas/actual')).body.horario;

  it('sin jornada hoy también lo trae, para saber entre qué horas se puede abrir', async () => {
    expect(await horarioActual()).toMatchObject({ fase: 'abierto', horaInicio: '07:30' });
  });

  it.each([
    ['15:00', { fase: 'abierto', puedeExtender: false }],
    ['18:30', { fase: 'tolerancia', puedeExtender: true }],
    ['19:01', { fase: 'vencida', segundosRestantes: 0 }],
  ])('con la jornada de hoy abierta, a las %s: %o', async (hora, esperado) => {
    await abrirJornada();
    fijarReloj(HOY, hora);
    expect(await horarioActual()).toMatchObject(esperado);
  });

  it('es null si la jornada de hoy ya se cerró', async () => {
    const creada = await abrirJornada();
    await cerrarJornada(creada.body.jornada.id);
    expect(await horarioActual()).toBeNull();
  });
});

describe('PATCH /api/jornadas/:id/estado', () => {
  it('estado "cerrada": cierra la jornada abierta (200) y registra el id en cerradaPor (SCRUM-152: antes era su email)', async () => {
    const creada = await abrirJornada();

    const respuesta = await cerrarJornada(creada.body.jornada.id);

    expect(respuesta.status).toBe(200);
    expect(respuesta.body.jornada.estado).toBe('cerrada');
    expect(respuesta.body.jornada.cerradaPor).toBe(idDeRolDePrueba('administrador'));
  });

  it('rechaza cerrar una jornada que ya está cerrada (409)', async () => {
    const creada = await abrirJornada();
    await cerrarJornada(creada.body.jornada.id);

    const respuesta = await cerrarJornada(creada.body.jornada.id);
    expect(respuesta.status).toBe(409);
  });

  it('id inexistente al cerrar: 404', async () => {
    const respuesta = await cerrarJornada(999999999);
    expect(respuesta.status).toBe(404);
  });

  it('RBAC: un usuario "pendiente" no puede cerrar la jornada (403)', async () => {
    const creada = await abrirJornada();

    const respuesta = await cerrarJornada(creada.body.jornada.id, TOKEN_PENDIENTE);
    expect(respuesta.status).toBe(403);
  });

  it('requiere JWT (401 sin Authorization)', async () => {
    const creada = await abrirJornada();

    const respuesta = await conApiKey(
      'patch',
      `/api/jornadas/${creada.body.jornada.id}/estado`,
    ).send({ estado: 'cerrada' });
    expect(respuesta.status).toBe(401);
  });

  it('estado "abierta": superadmin reabre la jornada cerrada (200) y registra la reapertura', async () => {
    const creada = await crearJornadaCerradaDeOtraFecha();

    const respuesta = await reabrirJornada(creada.id);

    expect(respuesta.status).toBe(200);
    expect(respuesta.body.jornada.estado).toBe('abierta');
    expect(respuesta.body.jornada.reaperturas).toHaveLength(1);
  });

  it('RBAC: administrador no puede reabrir una jornada (403), solo superadmin', async () => {
    const creada = await abrirJornada();
    await cerrarJornada(creada.body.jornada.id);

    const respuesta = await reabrirJornada(creada.body.jornada.id, TOKEN_ADMINISTRADOR);
    expect(respuesta.status).toBe(403);
  });

  it('RBAC: soporte no puede reabrir una jornada (403), solo superadmin', async () => {
    const creada = await abrirJornada();
    await cerrarJornada(creada.body.jornada.id);

    const respuesta = await reabrirJornada(creada.body.jornada.id, TOKEN_SOPORTE);
    expect(respuesta.status).toBe(403);
  });

  it('rechaza reabrir una jornada que no está cerrada (409)', async () => {
    const creada = await abrirJornada();

    const respuesta = await reabrirJornada(creada.body.jornada.id);
    expect(respuesta.status).toBe(409);
  });

  it('id inexistente al reabrir: 404', async () => {
    const respuesta = await reabrirJornada(999999999);
    expect(respuesta.status).toBe(404);
  });

  it('rechaza un estado que no existe en el dominio (400)', async () => {
    const creada = await abrirJornada();

    const respuesta = await conToken(
      'patch',
      `/api/jornadas/${creada.body.jornada.id}/estado`,
    ).send({ estado: 'pausada' });
    expect(respuesta.status).toBe(400);
  });

  describe('ADR 0012', () => {
    it('cierre a tiempo: cierreTardio en false', async () => {
      const creada = await abrirJornada();
      const respuesta = await cerrarJornada(creada.body.jornada.id);
      expect(respuesta.body.jornada.cierreTardio).toBe(false);
    });

    it('cierre pasado el límite: cierreTardio en true, la cierre quien la cierre', async () => {
      const creada = await abrirJornada();
      fijarReloj(HOY, '19:01');

      const respuesta = await cerrarJornada(creada.body.jornada.id, TOKEN_SUPERADMIN);

      expect(respuesta.status).toBe(200);
      expect(respuesta.body.jornada.cierreTardio).toBe(true);
    });

    it('reabrir vuelve cierreTardio a false', async () => {
      // Fecha propia: una reapertura no se borra y bloquearía la de hoy.
      const fecha = fechaUnica('07-10');
      fijarReloj(fecha, '08:00');
      const creada = await abrirJornada();
      fijarReloj(fecha, '19:01');
      await cerrarJornada(creada.body.jornada.id);

      const reabierta = await reabrirJornada(creada.body.jornada.id);
      expect(reabierta.body.jornada.cierreTardio).toBe(false);
    });

    it('el administrador no cierra una jornada de fecha futura (403); superadmin sí', async () => {
      const { data } = await supabase
        .from('jornadas')
        .insert({ fecha: `${3000 + Math.floor(Math.random() * 5000)}-08-01` })
        .select('id')
        .single();

      expect((await cerrarJornada(data.id)).status).toBe(403);
      expect((await cerrarJornada(data.id, TOKEN_SUPERADMIN)).status).toBe(200);
    });

    it('no se cierra con órdenes registradas o en proceso (409); sí cuando se cancelan', async () => {
      const jornadaId = await abrirJornadaDePruebaConOrdenes();
      const orden = await crearOrdenDePrueba({ turno: 1 });

      const rechazada = await cerrarJornada(jornadaId);
      expect(rechazada.status).toBe(409);
      expect(rechazada.body.mensaje).toMatch(/quedan 1/);

      await conToken('patch', `/api/ordenes-lavado/${orden.id}/estado`).send({
        estado: 'cancelada',
        motivo: 'El cliente no llegó',
      });
      expect((await cerrarJornada(jornadaId)).status).toBe(200);
    });
  });
});

describe('POST|GET /api/jornadas/:id/extensiones (ADR 0012)', () => {
  const MOTIVO_VALIDO = 'Cliente llegó tarde con el vehículo';
  const crearExtension = (id, motivo = MOTIVO_VALIDO, token = TOKEN_ADMINISTRADOR) =>
    conToken('post', `/api/jornadas/${id}/extensiones`, token).send({ motivo });
  const listarExtensiones = (id, token = TOKEN_ADMINISTRADOR) =>
    conToken('get', `/api/jornadas/${id}/extensiones`, token);

  // Una extensión no se borra nunca: las pruebas que la crean usan una fecha propia.
  const abrirJornadaEnFechaUnica = async () => {
    const fecha = fechaUnica('05-20');
    fijarReloj(fecha, '08:00');
    const creada = await abrirJornada();
    fijarReloj(fecha, '18:30');
    return creada.body.jornada.id;
  };

  it('crea la extensión en fase tolerancia (201)', async () => {
    const respuesta = await crearExtension(await abrirJornadaEnFechaUnica());

    expect(respuesta.status).toBe(201);
    expect(respuesta.body.extension).toMatchObject({ motivo: MOTIVO_VALIDO });
  });

  it('rechaza una segunda extensión para la misma jornada (409)', async () => {
    const id = await abrirJornadaEnFechaUnica();
    await crearExtension(id);

    expect((await crearExtension(id)).status).toBe(409);
  });

  it('rechaza un motivo con menos de 10 caracteres (400)', async () => {
    const creada = await abrirJornada();
    fijarReloj(HOY, '18:30');

    expect((await crearExtension(creada.body.jornada.id, 'corto')).status).toBe(400);
  });

  it.each([
    ['administrador', TOKEN_ADMINISTRADOR],
    ['superadmin', TOKEN_SUPERADMIN],
  ])('%s: fuera de fase tolerancia es 403', async (_rol, token) => {
    const creada = await abrirJornada();

    expect((await crearExtension(creada.body.jornada.id, MOTIVO_VALIDO, token)).status).toBe(403);
  });

  it('RBAC: "pendiente" no puede pedir la extensión (403)', async () => {
    const creada = await abrirJornada();
    fijarReloj(HOY, '18:30');

    const respuesta = await crearExtension(creada.body.jornada.id, MOTIVO_VALIDO, TOKEN_PENDIENTE);
    expect(respuesta.status).toBe(403);
  });

  it('id inexistente: 404', async () => {
    expect((await crearExtension(999999999)).status).toBe(404);
  });

  it('GET lista la extensión de la jornada (0 o 1)', async () => {
    const id = await abrirJornadaEnFechaUnica();
    expect((await listarExtensiones(id)).body.extensiones).toEqual([]);

    await crearExtension(id);
    expect((await listarExtensiones(id)).body.extensiones).toHaveLength(1);
  });
});
