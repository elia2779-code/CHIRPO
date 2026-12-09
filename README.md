# Chat: mensajería con walkie-talkie, notas de voz y videollamadas

App de chat tipo WhatsApp en color naranja: app web, **APK para Android** y servidor completo en Docker.

## Qué incluye

- Registro e inicio de sesión
- Chats 1 a 1 y grupos
- Mensajes en tiempo real, "escribiendo…", en línea / última vez
- Palomitas: ✓ enviado, ✓✓ entregado, ✓✓ azul leído
- Fotos, documentos y **notas de voz**
- **Llamadas de voz y videollamadas** 1 a 1 (WebRTC), con silenciar, apagar cámara y registro en el chat
- **Walkie-talkie** en chats y grupos (ver abajo)
- Notificaciones del navegador cuando la pestaña está en segundo plano
- Diseño adaptado a celular y computadora

## Estructura

```
chatapp/
├── docker-compose.yml   # db + app + coturn (el HTTPS lo pone tu Nginx)
├── .env.example         # configuración
├── .github/workflows/android.yml   # compila la APK en GitHub
├── mobile/              # app Android (Capacitor); el proyecto se genera al compilar
└── server/
    ├── Dockerfile
    ├── sql/schema.sql   # tablas (se crean solas al arrancar)
    ├── src/             # Node.js: API (Express) + tiempo real (Socket.IO)
    └── public/          # cliente web (HTML/CSS/JS)
```

## Ponerlo en línea (servidor / VPS)

Necesitas un VPS Linux con IP pública (DigitalOcean, Hetzner, Contabo, etc.; con 1 GB de RAM alcanza) y un dominio.

1. **Apunta tu dominio** (por ejemplo `chat.midominio.com`) a la IP del servidor con un registro DNS tipo A.
2. **Instala Docker** en el servidor:
   ```bash
   curl -fsSL https://get.docker.com | sh
   ```
3. **Sube esta carpeta** al servidor (con `scp`, `git`, etc.) y entra a ella.
4. **Configura**:
   ```bash
   cp .env.example .env
   nano .env   # pon tu DOMAIN y genera los secretos con: openssl rand -hex 32
   ```
5. **Abre los puertos** en el firewall:
   - `80/tcp`, `443/tcp`, `443/udp` (web)
   - `3478/tcp`, `3478/udp` (TURN)
   - `49160-49200/udp` (audio y video de las llamadas)

   Con ufw:
   ```bash
   ufw allow 80,443/tcp && ufw allow 443/udp && ufw allow 3478 && ufw allow 49160:49200/udp
   ```
6. **Arranca**:
   ```bash
   docker compose up -d --build
   ```
7. Abre `https://tu-dominio` y crea dos cuentas para probar.

Para instalarla en el celular: ábrela en Chrome (Android) o Safari (iPhone) y usa "Agregar a pantalla de inicio".

## Instalar con Portainer

Portainer instala el stack directo desde tu repositorio de GitHub (el mismo que usas para compilar la APK).

1. Sube esta carpeta a un repositorio de GitHub. Si es privado, crea un token en GitHub → Settings → Developer settings → Personal access tokens, con permiso de lectura del repositorio.
2. En Portainer: **Stacks → Add stack**.
3. Nombre: `chat`. Método de construcción: **Repository**.
4. Repository URL: `https://github.com/TU_USUARIO/TU_REPO`. Reference: `refs/heads/main`. Compose path: `docker-compose.yml`. Si es privado, activa **Authentication** y pon tu usuario y el token.
5. En **Environment variables** agrega:

   | Nombre | Valor |
   |---|---|
   | `DOMAIN` | `chat.midominio.com` |
   | `POSTGRES_PASSWORD` | una clave larga |
   | `JWT_SECRET` | una clave larga |
   | `TURN_SECRET` | una clave larga |
   | `MAX_UPLOAD_MB` | `25` |

6. Clic en **Deploy the stack**. La primera vez tarda un par de minutos porque construye la imagen de la app.
7. Revisa en **Containers** que `db`, `app` y `coturn` estén en verde. Abre los logs de `app`: debe decir "Servidor escuchando en el puerto 3000".
8. Abre `https://chat.midominio.com`.

**Para actualizar** después de subir cambios a GitHub: abre el stack → **Pull and redeploy** (activa "Re-pull image and redeploy"). Los datos no se borran.

**Proxy HTTPS:** este stack no incluye proxy. La app escucha en el puerto `3090` del servidor (cámbialo con la variable `APP_PORT`). En tu Nginx / Nginx Proxy Manager crea un host para tu dominio que apunte a `http://IP-DEL-SERVIDOR:3090`, con **WebSockets activados**, certificado SSL y `client_max_body_size 30m;` para que se puedan subir fotos y audios. Los puertos de coturn (`3478` TCP/UDP y `49160-49200` UDP) van directo al servidor, no por Nginx.

## Probar en tu computadora

Pon `DOMAIN=localhost` en `.env`, corre `docker compose up -d --build` y abre `http://localhost:3090` (en localhost el navegador permite micrófono y cámara sin HTTPS). Usa dos navegadores, o una ventana normal y otra de incógnito, para tener dos usuarios.

> La cámara y el micrófono solo funcionan con HTTPS (o en `localhost`). Para probar con el celular necesitas el servidor con dominio real.

## Walkie-talkie

Dentro de cualquier chat o grupo toca el botón del radio (arriba a la derecha) para **encender o apagar** el walkie.

- Todos los miembros ven quién lo tiene encendido: en la lista de chats aparece un radio naranja, en el encabezado dice "walkie encendido" o "walkie: 2 encendidos", y dentro del panel cada persona tiene un punto verde si lo tiene prendido.
- **Mantén presionado** el botón grande para hablar y suelta para terminar (en computadora también sirve la barra espaciadora). Tu voz llega en vivo, con unos 0.2 segundos de retraso, a todos los que lo tienen encendido.
- Como en un radio de verdad, **habla uno a la vez**: mientras alguien habla, el botón de los demás se bloquea. Cada turno dura máximo 60 segundos.
- Se escucha aunque estés viendo otro chat (arriba aparece una barra naranja con "Abrir" y "Apagar"). Puedes tenerlo encendido en un chat a la vez; si lo enciendes en otro, el anterior se apaga.
- Mientras está encendido, la pantalla no se apaga sola.
- Si inicias o contestas una llamada, el walkie se apaga.

El audio se manda en pedacitos de 80 ms, comprimidos a unos 16 KB/s (calidad de llamada telefónica), y pasa por tu servidor. No necesita TURN y funciona igual en grupos grandes.

## APK para Android

La APK abre tu servidor dentro de una app propia, con ícono naranja, pantalla completa y permisos de micrófono y cámara. Como carga la app web desde tu servidor, **cualquier cambio que hagas al servidor se ve en la APK sin reinstalarla**.

Primero ten tu servidor funcionando con HTTPS (sección de arriba).

### Opción A: compilarla gratis en GitHub (sin instalar nada)

1. Crea un repositorio en GitHub y sube esta carpeta completa (incluyendo `.github/`).
2. En el repositorio entra a **Actions** → **Compilar APK** → **Run workflow**.
3. Escribe la dirección de tu servidor (ej. `https://chat.midominio.com`) y dale **Run workflow**.
4. Espera unos 5 minutos. Entra a la ejecución terminada y descarga **chat-apk** (es un .zip con `app-debug.apk`).
5. Pasa la APK al celular, ábrela y acepta "instalar apps de origen desconocido".

### Opción B: con Android Studio en tu computadora

```bash
cd mobile
npm install
npm run configure -- https://chat.midominio.com
npm run android           # crea el proyecto Android con permisos, colores e íconos
npx cap sync android
npx cap open android      # abre Android Studio
```
En Android Studio: **Build → Build App Bundle(s) / APK(s) → Build APK(s)**.

### Notas de la APK
- Es una APK de prueba (firmada con la llave de depuración), que sirve para instalarla directo. Para publicarla en Play Store hay que firmarla con tu propia llave y generar un `.aab`.
- Para cambiar el nombre de la app, edita `appName` (ahora "CHIRPO") en `mobile/scripts/configure.mjs`.
- El ícono y los colores se generan en `mobile/scripts/prepare-android.mjs`.

## Comandos útiles

```bash
docker compose logs -f app        # ver qué pasa en el servidor
docker compose restart app        # reiniciar la app
docker compose down               # apagar (los datos se conservan)
docker compose exec db pg_dump -U chat chat > respaldo.sql   # respaldo de la base
```

Los datos viven en volúmenes de Docker: `pgdata` (base de datos) y `uploads` (fotos y audios).

## Cómo funcionan las llamadas

1. Quien llama crea una "oferta" WebRTC y el servidor se la pasa al otro por Socket.IO.
2. El otro contesta con una "respuesta"; los dos intercambian candidatos de red.
3. El audio y el video viajan **directo entre los dos dispositivos**. Si una red lo impide (datos móviles, wifi corporativo), pasan por **coturn**, tu servidor TURN.

Las credenciales TURN son temporales (12 h): el servidor las genera con `TURN_SECRET`, así nadie más puede usar tu TURN.

## Límites de esta versión

- Las llamadas son 1 a 1. Para videollamadas en grupo se necesita un servidor de medios (LiveKit o mediasoup).
- No tiene cifrado de extremo a extremo: los mensajes se guardan legibles en tu base de datos (el tráfico sí va cifrado por HTTPS).
- Las notificaciones solo llegan si la app está abierta (en primer o segundo plano). En la APK todavía no hay notificaciones: falta Firebase Cloud Messaging.
- El walkie funciona con la app abierta en pantalla. Para que se escuche con el celular bloqueado o la app minimizada haría falta un "servicio en primer plano" nativo de Android.
- Los archivos se sirven con nombres aleatorios imposibles de adivinar, pero quien tenga el enlace puede abrirlos.
- Todavía no hay edición de perfil, foto de perfil, borrar mensajes ni administración de grupos.
