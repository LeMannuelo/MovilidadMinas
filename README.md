# Muévete a Tiempo · prototipo de monitoreo intercampus (UNAL Medellín)

Demostración del flujo central del sistema: el celular del conductor envía su posición, el servidor
la recibe y la difunde, y estudiantes y Unidad de Transporte la ven al instante.

| Vista | Para qué | Dónde se abre |
|---|---|---|
| `/conductor/` | Envía el GPS cada 10 s, cuenta subidas/bajadas, reporta novedades y avisa cuando se superan; mapa con los paraderos | Celular del conductor |
| `/estudiante/` | Por ruta: paraderos y buses en el mapa, y debajo una tarjeta por bus con tiempo y sillas libres; novedades y horarios | Cualquier celular |
| `/tablero/` | Buses en vivo, novedades, estado de la flota y QR para conectar celulares | Portátil (proyectado) |

El inicio de sesión de las dos apps es simulado: pide el usuario pero no verifica la cuenta (la
autenticación está fuera del alcance del prototipo).

## Puesta en marcha

Requisitos: Node.js 22.9 o superior (probado con 24) y, para los celulares, `cloudflared`:

```powershell
winget install --id Cloudflare.cloudflared
```

Después de instalarlo, cierre y vuelva a abrir VS Code para que su terminal lo encuentre.

```powershell
npm install        # instala las dependencias en node_modules/ (como pip install -r requirements.txt)
npm run dev        # servidor en http://localhost:3000; se reinicia solo al guardar cambios
```

Para la demo, en otra terminal:

```powershell
npm run tunel      # imprime una URL https://….trycloudflare.com (cambia en cada ejecución)
```

Espere a que aparezca la línea `Registered tunnel connection` antes de abrir la URL; si la abre antes,
Cloudflare muestra el error 1033 (recargue a los pocos segundos). Si responde 429, el servicio gratuito
está limitando solicitudes: espere unos minutos. El túnel usa HTTP/2 por el puerto 443 (`--protocol
http2`) porque QUIC (UDP) suele estar bloqueado en redes institucionales.

1. Abra en el portátil `https://….trycloudflare.com/tablero/` y pulse **Conectar celulares**: los QR
   apuntan a esa misma URL. Así los celulares tienen HTTPS, que el navegador exige para dar el GPS.
2. El conductor escanea su QR, ingresa, elige bus y ruta, y pulsa **Iniciar recorrido**. Debe dejar la
   vista abierta, al frente y con la pantalla encendida (la vista pide que no se apague). Pueden
   circular varios conductores a la vez, cada uno con un bus distinto (incluso en la misma ruta): la
   lista marca los buses que ya están en recorrido y el servidor no deja tomar uno en uso.
3. Los estudiantes escanean el suyo y eligen una ruta: ven todos sus paraderos y los buses que circulan,
   con el próximo bus de cada paradero. Un enlace también puede abrir una ruta: `/estudiante/?ruta=demo-robledo`.
4. Para "agregar a la pantalla de inicio", hágalo después de iniciar el túnel: la URL cambia cada vez.

**Plan B, sin túnel:** portátil y celulares en el punto de acceso de un celular. Elija en el QR la IP
de la red local, abra el puerto 3000 en el Firewall de Windows y, en el Chrome del conductor, active
`chrome://flags/#unsafely-treat-insecure-origin-as-secure` con esa dirección.

El mapa es vectorial (MapLibre GL con teselas libres de OpenFreeMap): necesita internet, igual que el
túnel. No dibuja el trazado de las rutas: muestra los paraderos numerados y los buses. En la vista del
conductor el mapa lo sigue mientras camina, resalta el paradero siguiente y atenúa los que ya pasó; si lo
arrastra, el botón **Centrar** vuelve a seguirlo.

## Estados y novedades

- **En ruta** (verde) o **Detenido** (amarillo): el bus lleva más de `DETENIDO_S` (20 s) quieto fuera
  de un paradero. No hay alertas automáticas.
- **Novedades**: las reporta el conductor (cierre vial, accidente, bus varado u otra, con un retraso
  estimado). Llegan al tablero y a los estudiantes al instante, con la ubicación del bus.
- **Inconveniente superado**: con una novedad activa, el menú *Reportar novedad* del conductor la muestra
  con el botón **Inconveniente superado**. Al pulsarlo, la novedad se marca como resuelta, sale del aviso
  de la ruta y el tablero y los estudiantes reciben la notificación (en verde).
- Técnicos, en gris: **Iniciando** (aún sin GPS) y **Sin señal** (dejaron de llegar posiciones).

## Simulador

Reproduce recorridos a velocidad de bus y se conecta como un conductor más. Sirve de respaldo si el
GPS falla y para mostrar un ETA realista (caminando, la velocidad no es la de un bus).

```powershell
npm run simular -- --ruta demo-robledo                   # un bus en la ruta demo
npm run simular -- --todas --vueltas 0                   # un bus por ruta, hasta Ctrl+C
npm run simular -- --ruta demo-robledo --detencion 45 --novedad cierre-vial --retraso 5-15 --superar 30
npm run simular -- --ruta demo-robledo --bus bus-01 --sin-conteos   # GPS simulado, conteos desde el celular
npm run simular -- --ayuda
```

Los `--` le indican a npm que lo que sigue es para el script.

**Recorrido grabado:** camine la ruta una vez con la vista del conductor y luego
`npm run simular -- --ruta demo-robledo --recorrido logs/registro-AAAA-MM-DD.csv` la reproduce a
velocidad de bus. Con `--guardar-trazado` además la deja como trazado de la ruta para el simulador.

## Datos

- `data/rutas.json`: paraderos (punto con geocerca de 40 m) y las 6 rutas del horario real 2026-2S más
  una ruta demo a pie en el campus Robledo. El primer y el último paradero de cada ruta son terminales.
  Las coordenadas son de OpenStreetMap: verifique en sitio dónde se detiene el bus.
- `data/horarios.json`: las 8 franjas y las salidas de `Rutas Reales.pdf`.
- `data/buses.json`: los 11 buses con sus sillas (valores de ejemplo).
- `data/trazados/<ruta>.json`: recorrido por calles que usa el simulador, como lista de `[lat, lng]`.

Antes de la demo, tome las coordenadas reales en sitio con `/conductor/captura.html`: muestra la
posición y su precisión, guarda puntos con nombre y entrega el JSON para pegar en `rutas.json`. Al
arrancar, el servidor advierte si dos geocercas se traslapan o si un paradero queda lejos del trazado.

## Registro y criterios de éxito

Cada evento queda en `logs/registro-AAAA-MM-DD.csv`: posiciones, conteos, novedades, entradas y
salidas de paraderos, y la sincronización de relojes. La latencia se corrige con el desfase entre el
reloj del celular y el del portátil, estimado con pings de ida y vuelta.

```powershell
npm run resumen                          # archivo más reciente
npm run resumen -- --bus bus-01 --ultima-sesion
```

Calcula los criterios: posición en el tablero en ≤ 15 s (RF-1), ocupación en < 2 s tras pulsar y
novedad (o aviso de inconveniente superado) en < 2 s tras enviarla.

Para abrir el CSV en Excel use **Datos → Desde texto/CSV**: el separador es la coma y los decimales
usan punto.

## Pruebas

```powershell
npm test     # node --test: lógica (geocercas, ETA, detenido, novedades) y una prueba de extremo a extremo
```

La prueba de extremo a extremo levanta el servidor y conecta conductor, estudiante y tablero; usa
`DETENIDO_S=3` y un directorio temporal para el CSV.

## Configuración

Variables de entorno, o un archivo `.env` (vea `.env.example`): `PORT`, `LOG_DIR`, `DETENIDO_S`,
`INTERVALO_POSICION_S`, `GEOCERCA_M` y otros ajustes finos. El `Dockerfile` permite llevar el servidor
a una VM sin cambiar código.

## Estructura

```
server/   index.js (Express + Socket.IO), estado.js (flota en memoria), geo.js, eta.js, detencion.js,
          novedades.js, registro.js (CSV), datos.js (carga y valida data/), config.js
public/   conductor/, estudiante/, tablero/, comun/ (estilos, utilidades y mapa), iconos/
data/     rutas.json, horarios.json, buses.json, trazados/
scripts/  simular-bus.js, resumen-csv.js
test/     pruebas con node --test
```

Librerías del navegador servidas desde `node_modules` (sin CDN): MapLibre GL (mapa), Poppins (fuente
del mockup) y Lucide (íconos).

## Si viene de Python

| Python | Node |
|---|---|
| `requirements.txt` | `package.json` (dependencias y comandos en `scripts`) |
| `pip install -r …` / entorno virtual | `npm install` / carpeta `node_modules/` del proyecto |
| `flask run --debug` | `npm run dev` (`node --watch`) |
| Flask | Express |
| `asyncio` | el bucle de eventos de Node: un hilo, sin locks |
| `pytest` | `node --test` |
| `import x` / `os.environ` | `import x from '…'` / `process.env` |
