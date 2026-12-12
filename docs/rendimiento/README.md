# Rendimiento del despliegue de pruebas

Plan para que el panel y la API respondan rápido y para aprovechar al máximo los planes gratuitos de Render, Vercel y Supabase. Cada fase se mide antes y después con la misma herramienta, y los resultados quedan en [`mediciones/`](mediciones/).

## Entorno medido

Todos los despliegues actuales son **solo de pruebas**, construidos desde `develop`. Producción todavía no existe.

| Pieza | Despliegue que se conserva | Plataforma |
|---|---|---|
| Panel web | Proyecto de Vercel `corefaze-carwash` | Vercel (Hobby) |
| API | Servicio de Render `corefaze-api-pruebas-cristian` | Render (Free) |
| Base de datos | Proyecto de Supabase que usa esa API | Supabase (Free) |

Despliegues duplicados que se apagan (los apaga el titular de cada cuenta):

| Despliegue | Estado al 3 de diciembre de 2026 |
|---|---|
| Proyecto de Vercel `corefaze-carwashs` | Panel duplicado; ya no conecta con la API que se conserva (CORS) |
| Servicio de Render `corefaze-api-pruebas` | API duplicada; responde, pero ningún panel la usa |

## Límites de los planes gratuitos

- **Render Free** apaga el servicio tras 15 minutos sin tráfico, y el siguiente arranque tarda de 30 a 60 s. Cada cuenta tiene **750 horas de instancia al mes**: alcanza para **un solo servicio despierto todo el mes** (31 × 24 = 744 horas). Dos APIs despiertas en la misma cuenta agotan las horas a mitad de mes.
- **Supabase Free** pausa el proyecto tras 7 días sin actividad en la base de datos.
- Para pruebas basta el plan gratuito, con un monitor de UptimeRobot que mantiene la API despierta (fase 5).
- **Para producción se necesitan planes pagos** (Render con una instancia que no se apague y Supabase Pro): sin ellos no hay garantía de disponibilidad, respaldos diarios ni recursos dedicados.

## Cómo medir

`apps/web/scripts/medir-rendimiento.mjs` entra al panel con un usuario de pruebas, recorre las pantallas por el menú dos veces y registra el tiempo de cada pantalla y de cada llamada a la API. Solo hace lecturas.

```bash
PRUEBAS_WEB_URL=<url-del-panel> \
PRUEBAS_API_URL=<url-de-la-api> \
PRUEBAS_EMAIL=superadmin@corefaze.demo PRUEBAS_CLAVE=... \
MEDICION_ETIQUETA=fase0-inicial PLAYWRIGHT_CANAL=chrome \
node apps/web/scripts/medir-rendimiento.mjs
```

Qué mirar en cada reporte:

- **Tiempo en el servidor** (`X-Response-Time`): no depende de la red de quien mide. Es la métrica principal para comparar fases.
- **Base de datos y consultas** (`Server-Timing`): cuánto de ese tiempo se fue esperando a Supabase y cuántas consultas hizo cada endpoint. Aparece cuando la API desplegada incluye la rama de Server-Timing.
- **Tiempo por pantalla**: lo que siente el usuario. Depende también de su conexión, así que solo se comparan mediciones hechas en condiciones parecidas.

## Resultados por fase

| Fase | Medición | Resultado principal |
|---|---|---|
| 0. Línea base | [2026-12-03 fase0-inicial](mediciones/2026-12-03-fase0-inicial.md) | Cada llamada pasa de 650 a 2.300 ms dentro del servidor; volver a una pantalla repite todas sus llamadas |

### Fase 0: línea base (3 de diciembre de 2026)

- `/api/salud`, que no toca la base, responde en **0,3 ms** dentro del servidor. Los endpoints con datos tardan de **650 a 2.300 ms** dentro del servidor. El tiempo se va esperando a la base de datos, no en Express.
- Los endpoints más lentos: `GET /api/caja` (≈2,3 s), `GET /api/credito/clientes` (≈1,5 s), `GET /api/reportes/ingresos-por-hora` (≈1,2 s).
- El login tarda ≈2,3 s en el servidor, sobre todo por bcrypt con 12 rondas en la CPU reducida de Render Free. Se mantiene así por seguridad.
- Al volver a una pantalla ya visitada se repiten todas sus llamadas: Inicio hace 5 llamadas en cada visita, con ≈6,8 s de tiempo sumado en el servidor.
- La conexión desde la que se midió estaba lenta (≈190 KB/s), por eso los tiempos por pantalla son altos. Por eso la comparación entre fases se hace con el tiempo en el servidor.

### Fase 0: regiones y avisos de Supabase

- **Supabase:** `sa-east-1` (São Paulo). **Render** no tiene región en Sudamérica, así que la API queda lejos de
  la base sea cual sea su región, y cada consulta paga esa distancia. Los pasos para poner las dos en Virginia
  están en [migracion-region.md](migracion-region.md). La región actual del servicio de Render está por
  confirmar.
- **Avisos de rendimiento:** 30 `unused_index` (INFO). Son normales con poco tráfico de pruebas; no se borran,
  porque son los índices que usarán los filtros cuando haya datos.
- **Avisos de seguridad:** 1 `rls_enabled_no_policy` en `tokens_jornada` (INFO). Es intencional: a esa tabla
  solo entra la API con `service_role`, así que no lleva políticas para `anon` ni `authenticated`.
