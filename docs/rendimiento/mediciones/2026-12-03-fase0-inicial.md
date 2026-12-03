# Medición de rendimiento: fase0-inicial

Fecha (UTC): 2026-12-03 22:02. Panel: https://corefaze-carwash.vercel.app. API: https://corefaze-api-pruebas-cristian.onrender.com. Navegador: Chrome con Playwright, desde Tunja.

## API sin base de datos (`/api/salud`)

| Intento | Total visto desde el cliente | Dentro del servidor | Estado |
|---|---|---|---|
| 1 | 1165 ms | 0.3 ms | 200 |
| 2 | 832 ms | 0.3 ms | 200 |
| 3 | 383 ms | 0.3 ms | 200 |
| 4 | 491 ms | 0.2 ms | 200 |
| 5 | 1157 ms | 0.2 ms | 200 |

Primera carga del HTML del panel: 3704 ms (caché de Vercel: HIT).

## Tiempo por pantalla

Tiempo: desde el clic en el menú hasta la última petición de la pantalla (código y datos). Depende de la red de quien mide; el tiempo en el servidor no.

| Ronda | Pantalla | Tiempo | Llamadas a la API | Llamada más lenta en el servidor | Suma en el servidor |
|---|---|---|---|---|---|
| 1 | Login + Inicio | 11115 ms | 6 | 2469 ms | 8910 ms |
| 1 | Órdenes | 6512 ms | 5 | 1947 ms | 6517 ms |
| 1 | Caja | 3459 ms | 3 | 1774 ms | 3972 ms |
| 1 | Clientes | 1842 ms | 2 | 906 ms | 1777 ms |
| 1 | Vehículos | 2038 ms | 2 | 1212 ms | 2096 ms |
| 1 | Jornadas | 2156 ms | 1 | 652 ms | 652 ms |
| 1 | Reportes | 1928 ms | 1 | 850 ms | 850 ms |
| 2 | Inicio | 5334 ms | 5 | 2601 ms | 6799 ms |
| 2 | Órdenes | 3179 ms | 5 | 1208 ms | 3750 ms |
| 2 | Caja | 2845 ms | 3 | 2104 ms | 4253 ms |
| 2 | Clientes | 1574 ms | 2 | 867 ms | 1301 ms |
| 2 | Vehículos | 2166 ms | 2 | 772 ms | 1267 ms |
| 2 | Jornadas | 1453 ms | 1 | 664 ms | 664 ms |
| 2 | Reportes | 1827 ms | 1 | 884 ms | 884 ms |

## Tiempo por endpoint (mediana)

| Endpoint | Veces | Navegador | Servidor | Base de datos | Consultas |
|---|---|---|---|---|---|
| `GET /api/caja` | 4 | 3100 ms | 2287 ms | — | — |
| `POST /api/auth/login` | 1 | 3887 ms | 2264 ms | — | — |
| `GET /api/credito/clientes` | 2 | 2625 ms | 1534 ms | — | — |
| `GET /api/reportes/ingresos-por-hora` | 2 | 1914 ms | 1232 ms | — | — |
| `GET /api/servicios` | 2 | 1766 ms | 1064 ms | — | — |
| `GET /api/ordenes-lavado` | 4 | 1594 ms | 1059 ms | — | — |
| `GET /api/jornadas` | 6 | 1755 ms | 917 ms | — | — |
| `GET /api/reportes/resumen` | 2 | 1669 ms | 867 ms | — | — |
| `GET /api/vehiculos` | 6 | 1461 ms | 850 ms | — | — |
| `GET /api/parametros` | 2 | 2261 ms | 847 ms | — | — |
| `GET /api/colaboradores` | 2 | 1460 ms | 836 ms | — | — |
| `GET /api/inventario` | 2 | 1706 ms | 826 ms | — | — |
| `GET /api/clientes` | 4 | 1311 ms | 822 ms | — | — |

"Base de datos" y "Consultas" salen de la cabecera Server-Timing; aparecen con "—" mientras la API desplegada no la envíe.
