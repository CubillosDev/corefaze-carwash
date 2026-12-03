/**
 * Mide el rendimiento del panel desplegado tal como lo vive un usuario.
 *
 * Entra con un usuario de pruebas, recorre las pantallas principales por el
 * menú (navegación de la SPA, sin recargar) y repite el recorrido para ver qué
 * pasa al volver a una pantalla ya visitada. Por cada pantalla registra:
 *   - el tiempo desde el clic hasta que no quedan llamadas a la API pendientes;
 *   - cada llamada a la API: tiempo total visto por el navegador, tiempo dentro
 *     del servidor (X-Response-Time) y, si la API lo envía, Server-Timing
 *     (tiempo en base de datos y número de consultas).
 * También mide /api/salud (sin base de datos) y la primera carga del HTML.
 *
 * Solo hace lecturas (GET): no crea ni modifica datos.
 *
 * Variables:
 *   PRUEBAS_WEB_URL      URL del panel (obligatoria)
 *   PRUEBAS_API_URL      URL base de la API, para medir /api/salud (obligatoria)
 *   PRUEBAS_EMAIL        Usuario de pruebas (obligatoria)
 *   PRUEBAS_CLAVE        Su contraseña (obligatoria; nunca se escribe en el reporte)
 *   MEDICION_ETIQUETA    Nombre de la medición, por ejemplo fase0-inicial
 *   MEDICION_RONDAS      Cuántas veces se recorren las pantallas (por defecto 2)
 *   PLAYWRIGHT_MODULO    Ruta al paquete playwright si no está instalado en el repo
 *   PLAYWRIGHT_CANAL     chrome o msedge para usar el navegador instalado
 *
 * Uso: node apps/web/scripts/medir-rendimiento.mjs
 * Salida: docs/rendimiento/mediciones/<fecha>-<etiqueta>.md y .json
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const requerida = (nombre) => {
  if (!process.env[nombre]) throw new Error(`Falta la variable ${nombre}`);
  return process.env[nombre];
};

const WEB = requerida('PRUEBAS_WEB_URL').replace(/\/$/, '');
const API = requerida('PRUEBAS_API_URL').replace(/\/$/, '');
const EMAIL = requerida('PRUEBAS_EMAIL');
const CLAVE = requerida('PRUEBAS_CLAVE');
const ETIQUETA = (process.env.MEDICION_ETIQUETA ?? 'medicion').replace(/[^a-z0-9-]/gi, '-');
const RONDAS = Number(process.env.MEDICION_RONDAS ?? 2);
const PANTALLAS = ['Inicio', 'Órdenes', 'Caja', 'Clientes', 'Vehículos', 'Jornadas', 'Reportes'];

const aqui = dirname(fileURLToPath(import.meta.url));
const SALIDA = join(aqui, '..', '..', '..', 'docs', 'rendimiento', 'mediciones');

const { chromium } = await import(
  process.env.PLAYWRIGHT_MODULO ? pathToFileURL(process.env.PLAYWRIGHT_MODULO).href : 'playwright'
);

const milisegundos = (valor) => (valor ? Number(String(valor).replace('ms', '')) : null);
const leerServerTiming = (valor) => {
  if (!valor) return { bdMs: null, consultas: null };
  const bd = valor.match(/db;dur=([\d.]+)/);
  const consultas = valor.match(/consultas;desc="(\d+)"/);
  return { bdMs: bd ? Number(bd[1]) : null, consultas: consultas ? Number(consultas[1]) : null };
};
const mediana = (valores) => {
  const lista = valores.filter((v) => v !== null).sort((a, b) => a - b);
  if (!lista.length) return null;
  const mitad = Math.floor(lista.length / 2);
  return lista.length % 2 ? lista[mitad] : (lista[mitad - 1] + lista[mitad]) / 2;
};
const redondear = (valor) => (valor === null ? null : Math.round(valor));

/** Tiempo de /api/salud visto desde esta máquina (no toca la base). */
const medirSalud = async (veces = 5) => {
  const tiempos = [];
  for (let i = 0; i < veces; i += 1) {
    const inicio = performance.now();
    const respuesta = await fetch(`${API}/api/salud`);
    await respuesta.text();
    tiempos.push({
      totalMs: Math.round(performance.now() - inicio),
      servidorMs: milisegundos(respuesta.headers.get('x-response-time')),
      estado: respuesta.status,
    });
  }
  return tiempos;
};

const navegador = await chromium.launch(
  process.env.PLAYWRIGHT_CANAL ? { channel: process.env.PLAYWRIGHT_CANAL } : {},
);
const pagina = await navegador.newPage({ viewport: { width: 1366, height: 768 } });

let pantallaActual = 'ingreso';
let pendientes = 0;
let ultimaActividad = performance.now();
const llamadas = [];

// Se cuentan todas las peticiones (API y archivos de la página): las pantallas
// se cargan bajo demanda, así que sus llamadas a la API empiezan solo cuando
// termina de llegar su código.
pagina.on('request', () => {
  pendientes += 1;
  ultimaActividad = performance.now();
});
const cerrarPeticion = async (peticion, fallida) => {
  pendientes = Math.max(0, pendientes - 1);
  ultimaActividad = performance.now();
  if (!peticion.url().startsWith(API)) return;
  const respuesta = fallida ? null : await peticion.response();
  const cabeceras = respuesta ? await respuesta.allHeaders() : {};
  const url = new URL(peticion.url());
  llamadas.push({
    pantalla: pantallaActual,
    metodo: peticion.method(),
    ruta: url.pathname.replace(/\/\d+(?=\/|$)/g, '/:id'),
    estado: respuesta?.status() ?? 0,
    navegadorMs: Math.round(peticion.timing().responseEnd),
    servidorMs: milisegundos(cabeceras['x-response-time']),
    ...leerServerTiming(cabeceras['server-timing']),
  });
};
pagina.on('requestfinished', (peticion) => cerrarPeticion(peticion, false));
pagina.on('requestfailed', (peticion) => cerrarPeticion(peticion, true));

/**
 * Espera a que no quede ninguna petición pendiente durante 1,2 s. Devuelve el
 * momento de la última actividad, que es cuando la pantalla terminó de cargar.
 */
const esperarSilencio = async (limite = 90000) => {
  const inicio = performance.now();
  await pagina.waitForTimeout(300);
  while (performance.now() - inicio < limite) {
    if (pendientes === 0 && performance.now() - ultimaActividad > 1200) break;
    await pagina.waitForTimeout(100);
  }
  return ultimaActividad;
};

const salud = await medirSalud();

let inicio = performance.now();
const respuestaHtml = await pagina.goto(`${WEB}/ingreso`);
const htmlMs = Math.round(performance.now() - inicio);
const htmlCache = respuestaHtml?.headers()['x-vercel-cache'] ?? '-';

await pagina.getByLabel('Correo electrónico').fill(EMAIL);
await pagina.locator('input[name="password"]').fill(CLAVE);
pantallaActual = 'Login';
inicio = performance.now();
await pagina.getByRole('button', { name: /ingresar/i }).click();
await pagina.waitForURL((u) => new URL(u).pathname !== '/ingreso', { timeout: 90000 });
pantallaActual = 'Inicio (tras login)';
let fin = await esperarSilencio();
const visitas = [{ ronda: 1, pantalla: 'Login + Inicio', ms: Math.round(fin - inicio) }];

for (let ronda = 1; ronda <= RONDAS; ronda += 1) {
  for (const nombre of PANTALLAS) {
    if (ronda === 1 && nombre === 'Inicio') continue;
    pantallaActual = `${nombre} (ronda ${ronda})`;
    inicio = performance.now();
    await pagina.getByRole('link', { name: nombre, exact: true }).first().click();
    fin = await esperarSilencio();
    visitas.push({ ronda, pantalla: nombre, ms: Math.max(0, Math.round(fin - inicio)) });
  }
}
await navegador.close();

for (const visita of visitas) {
  const propias = llamadas.filter((l) =>
    visita.pantalla === 'Login + Inicio'
      ? l.pantalla === 'Login' || l.pantalla === 'Inicio (tras login)'
      : l.pantalla === `${visita.pantalla} (ronda ${visita.ronda})`,
  );
  visita.llamadas = propias.length;
  visita.servidorMaxMs = redondear(Math.max(0, ...propias.map((l) => l.servidorMs ?? 0)));
  visita.servidorSumaMs = redondear(propias.reduce((suma, l) => suma + (l.servidorMs ?? 0), 0));
}

const porRuta = new Map();
for (const llamada of llamadas) {
  const clave = `${llamada.metodo} ${llamada.ruta}`;
  porRuta.set(clave, [...(porRuta.get(clave) ?? []), llamada]);
}
const resumenRutas = [...porRuta]
  .map(([ruta, lista]) => ({
    ruta,
    veces: lista.length,
    navegadorMs: redondear(mediana(lista.map((l) => l.navegadorMs))),
    servidorMs: redondear(mediana(lista.map((l) => l.servidorMs))),
    bdMs: redondear(mediana(lista.map((l) => l.bdMs))),
    consultas: mediana(lista.map((l) => l.consultas)),
  }))
  .sort((a, b) => (b.servidorMs ?? 0) - (a.servidorMs ?? 0));

const fecha = new Date().toISOString().slice(0, 16).replace('T', ' ');
const resultado = { etiqueta: ETIQUETA, fecha, web: WEB, api: API, htmlMs, htmlCache, salud, visitas, resumenRutas, llamadas };

const celda = (valor) => (valor === null || valor === undefined ? '—' : valor);
const md = [
  `# Medición de rendimiento: ${ETIQUETA}`,
  '',
  `Fecha (UTC): ${fecha}. Panel: ${WEB}. API: ${API}. Navegador: Chrome con Playwright, desde Tunja.`,
  '',
  '## API sin base de datos (`/api/salud`)',
  '',
  '| Intento | Total visto desde el cliente | Dentro del servidor | Estado |',
  '|---|---|---|---|',
  ...salud.map((s, i) => `| ${i + 1} | ${s.totalMs} ms | ${celda(s.servidorMs)} ms | ${s.estado} |`),
  '',
  `Primera carga del HTML del panel: ${htmlMs} ms (caché de Vercel: ${htmlCache}).`,
  '',
  '## Tiempo por pantalla',
  '',
  'Tiempo: desde el clic en el menú hasta la última petición de la pantalla (código y datos). Depende de la red de quien mide; el tiempo en el servidor no.',
  '',
  '| Ronda | Pantalla | Tiempo | Llamadas a la API | Llamada más lenta en el servidor | Suma en el servidor |',
  '|---|---|---|---|---|---|',
  ...visitas.map(
    (v) =>
      `| ${v.ronda} | ${v.pantalla} | ${v.ms} ms | ${v.llamadas} | ${v.servidorMaxMs} ms | ${v.servidorSumaMs} ms |`,
  ),
  '',
  '## Tiempo por endpoint (mediana)',
  '',
  '| Endpoint | Veces | Navegador | Servidor | Base de datos | Consultas |',
  '|---|---|---|---|---|---|',
  ...resumenRutas.map(
    (r) =>
      `| \`${r.ruta}\` | ${r.veces} | ${celda(r.navegadorMs)} ms | ${celda(r.servidorMs)} ms | ${celda(r.bdMs)}${r.bdMs === null ? '' : ' ms'} | ${celda(r.consultas)} |`,
  ),
  '',
  '"Base de datos" y "Consultas" salen de la cabecera Server-Timing; aparecen con "—" mientras la API desplegada no la envíe.',
  '',
].join('\n');

mkdirSync(SALIDA, { recursive: true });
const base = join(SALIDA, `${new Date().toISOString().slice(0, 10)}-${ETIQUETA}`);
writeFileSync(`${base}.md`, md);
writeFileSync(`${base}.json`, `${JSON.stringify(resultado, null, 2)}\n`);
console.log(md);
