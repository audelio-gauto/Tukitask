
# Next.js 14 + Supabase + Vercel

Aplicación Next.js 14 con App Router, arquitectura serverless, preparada para Vercel. Usa Supabase como backend (autenticación y base de datos), estructura limpia y buenas prácticas.

## Configuración de Supabase

1. Crea un proyecto en [Supabase](https://supabase.com/).
2. Copia la URL y la clave anónima (anon key) de tu proyecto.
3. Crea un archivo `.env.local` en la raíz del proyecto y agrega:

	```env
	NEXT_PUBLIC_SUPABASE_URL=tu-url-supabase
	NEXT_PUBLIC_SUPABASE_ANON_KEY=tu-anon-key
	```

## Autenticación

La ruta `/auth` permite iniciar sesión con email y contraseña usando Supabase Auth.

Puedes personalizar el flujo de autenticación en `src/app/auth.tsx`.

## Navegación de administración

El panel usa dos niveles: Operaciones, Personas, Marketplace, Finanzas y
Configuración, con Inicio como centro de acción. El menú es de sección → enlace;
las vistas relacionadas se agrupan con pestañas dentro de cada workspace
(vendedores, productos, catálogo, pedidos, negociaciones, reportes, billeteras,
IA). El buscador del menú y los indicadores de colas críticas siguen disponibles;
en pantallas pequeñas el menú se abre desde la cabecera. Las rutas anteriores
siguen accesibles y las páginas sin datos reales ya no figuran en el menú.

Las vistas de stock, productos reportados y detección de fraude no están
conectadas: no deben interpretarse como ausencia de alertas. Los reembolsos y
retiros de vendedores aún no están habilitados. La pantalla de registros y
estados de vendedores clasifica por antigüedad y bloqueo; no representa una
verificación de identidad. La configuración de proveedores/modelos de IA está
en Control AI; las claves se cargan en Claves API.

Las alertas de administración llegan a la campana del encabezado: cuando un
vendedor envía un producto para revisión o cuando se solicita una recarga de
billetera, el panel recibe una notificación prioritaria que abre la cola
correspondiente. Se agrupan por cola para no repetir avisos sin leer.

El dashboard de calificaciones de usuarios muestra el historial disponible de
viajes y servicios técnicos, tanto las calificaciones recibidas por trabajadores
como las recibidas por clientes. El ranking requiere al menos tres
calificaciones; el detalle también muestra las que no alcanzan ese mínimo, con
páginas de 20 y filtros por estrellas, rol, tipo y correo o comentario. Las
reseñas de productos pertenecen a una vista separada.

Aplicar `sql/migrations/127_admin_ratings_dashboard.sql` en Supabase para
registrar la fecha de las calificaciones nuevas y consultar el detalle en la
base de datos. Las fechas anteriores no se inventan: cuando no existe la fecha
de calificación se muestra la de finalización. Sin la migración, la pantalla
usa un modo compatible que carga todo el historial para filtrar y paginar y no
registra fechas nuevas; el dashboard muestra un aviso en ese caso.

En «Métricas técnicas» se muestran contadores acumulados de la caché de mapas
para geocodificación directa, búsqueda de lugares, geocodificación inversa y
rutas. El porcentaje se calcula como aciertos entre aciertos y consultas sin
coincidencia; «Sin registros» indica que no hay consultas contabilizadas. La
pantalla consulta cada 15 segundos sin generar alertas; los procesos que llaman
la API sin `passive=1` conservan la evaluación de alertas existente. Limpiar
métricas o alertas elimina únicamente los contadores seleccionados, no la
caché ni las notificaciones ya enviadas. El servicio requiere Redis configurado.

## Radio de recogida de drivers

El filtro de solicitudes permite elegir entre 1 y 50 km en línea recta desde la
ubicación del conductor hasta la recogida. El valor predeterminado para perfiles
sin rango guardado es 50 km; los valores existentes, incluso los de 10 km,
se conservan y cada conductor puede cambiarlos en «Filtrar solicitudes».
Para que el servidor coincida con la interfaz, aplicar la migración
`sql/migrations/122_driver_pickup_default_50km.sql` antes de desplegar el código.
Siguen aplicándose los filtros de vehículo, documentos, ubicación, disponibilidad
y saldo existentes.

Al solicitar un servicio, el cliente busca conductores con ubicación reciente
hasta 50 km de la recogida, muestra primero los más cercanos y respeta el radio
y el filtro de servicio guardados por cada conductor. La búsqueda es inmediata,
no una asignación ni una garantía de que el conductor acepte. Los tiempos
mostrados son estimaciones, y una ubicación reciente no confirma por sí sola el
estado de disponibilidad. El mapa de inicio conserva su radio de 8 km.

En un viaje asignado, el conductor y el cliente pueden ver la ruta y usar los
controles de seguimiento existentes. La ubicación GPS lleva la hora real de
captura, separada del contacto periódico con el servidor: si es antigua,
imprecisa o no tiene hora confirmada, el seguimiento lo indica y no presenta
un tiempo de llegada como actualizado. Los avisos de proximidad requieren una
lectura reciente con precisión suficiente; una línea recta no garantiza una
ruta vial. Google Maps y Waze siguen disponibles para navegación guiada.

Para conservar la hora GPS en el respaldo de base de datos, aplicar
`sql/migrations/128_driver_location_capture.sql` en Supabase. Sin ella los
viajes continúan, pero la ubicación almacenada no puede confirmarse como reciente
y el tiempo de llegada solo se muestra con una señal en vivo confiable. La
mejora del heartbeat nativo requiere una nueva versión instalada del APK;
los APK anteriores siguen funcionando, pero su hora GPS puede ser desconocida.

Al cambiar a desconectado, el driver deja de recibir sonidos de nuevas
solicitudes y el servidor lo excluye de la búsqueda y la bandeja. Los avisos de
viajes activos no se desactivan. El formulario del cliente intenta actualizarse
por tiempo real y también consulta cada cuatro segundos como respaldo. Si falla
la sincronización se informa al driver y puede reintentar; sin conexión al
servidor no se puede actualizar inmediatamente el estado para otros usuarios.
Aplicar `sql/migrations/123_driver_availability.sql` después de la migración 122
y antes de desplegar esta versión. Los estados existentes se inicializan como
disponibles por compatibilidad y se sincronizan al abrir el inicio del driver.

## Privacidad de comprobantes y fotos

Las fotos de servicio, los comprobantes de pago y las fotos de entrega se
sirven mediante enlaces temporales de una hora. Los clientes y trabajadores
asignados pueden acceder a los archivos de sus servicios; los técnicos también
ven las fotos de las solicitudes pendientes que pueden recibir en su bandeja.
Los comprobantes del marketplace se entregan al comprador y al vendedor del
pedido y las fotos de entrega pueden consultarse desde administración.

Para desplegar sin interrumpir estos flujos, desplegar primero este código y
después aplicar `sql/migrations/129_private_service_and_delivery_photos.sql`
en Supabase. Hasta aplicar la migración los depósitos anteriores pueden seguir
expuestos. Verificar en Supabase que ambos depósitos sean privados y que no
existan otras políticas que permitan lectura pública o global; comprobar además
la migración 125 de permisos. Las URL antiguas quedan como referencias internas
para conservar el historial: los enlaces públicos anteriores dejan de funcionar.
Los enlaces temporales ya entregados pueden funcionar hasta que venzan. Probar
la subida y visualización como cliente, driver, técnico, vendedor y admin,
incluyendo pedidos antiguos, antes de habilitar el lanzamiento. Si una página
permanece abierta más de una hora, actualizarla para renovar sus enlaces.

La revisión de privacidad del GPS sigue pendiente antes del lanzamiento.

## Filtros de TukiMarket

El catálogo y la búsqueda permiten combinar categoría, rango de precio en
guaraníes y disponibilidad, y ordenar por fecha o precio. Los filtros y el
orden se aplican antes de paginar; la búsqueda se conserva al volver desde un
producto. Los filtros de precio usan el precio publicado, no la oferta
negociada ni el costo de envío. En móvil y tablet se abren desde «Filtrar»;
en escritorio aparecen en una columna lateral. Los resultados y el contador
se consultan de nuevo al cambiar los filtros.

## Mi tienda del vendedor

El editor conserva la plantilla existente y permite personalizar su identidad,
portada, colores y orden de secciones. El enlace público usa el identificador
del vendedor. La vista previa utiliza el contenido de la tienda real con anchos
de 375 y 1200 píxeles, incluidos los cambios pendientes y los productos
publicados; omite el encabezado del catálogo y desactiva los enlaces. El enlace
público muestra la última versión guardada y, por la separación existente de
roles, el vendedor puede necesitar abrirlo en una ventana anónima.

Las opciones están agrupadas en Identidad, Portada, Diseño, Contenido y
Publicación. Los cambios sin guardar se conservan temporalmente en la pestaña cuando el
almacenamiento del navegador está disponible; no se publican hasta guardar y
pueden perderse al cerrar la pestaña. El editor avisa antes de salir mediante
enlaces o cerrar la página, y permite recuperar el borrador al volver en la
misma pestaña. El botón Atrás del navegador no siempre permite mostrar aviso.
El botón «Descartar cambios» pide confirmación y recupera la última versión guardada.
Las nuevas opciones tipográficas usan fuentes del dispositivo con alternativas
locales; las fuentes externas de configuraciones anteriores se conservan,
aunque pueden no cargarse por la política de seguridad del navegador.

Las categorías se obtienen de los productos publicados, no de filtros escritos
manualmente. La sección de productos puede mostrar los más recientes o hasta
cuatro destacados elegidos y ordenados por el vendedor; no representa ventas.
Los productos elegidos que dejan de estar publicados se ocultan, pero conservan
su posición si vuelven a publicarse. La verificación solo se muestra cuando el
servicio la confirma. La ciudad de recogida y el horario configurados se muestran
únicamente si el vendedor los activa y habilita la barra de información; la
dirección y la referencia de recogida no se muestran. WhatsApp mantiene su
control de visibilidad existente.

El logo y la portada permiten recortar imágenes JPG, PNG o WebP de hasta 5 MB.
Se recomienda un logo de al menos 512 × 512 px y una portada de 1600 × 600 px;
la portada procesada no puede superar 1 MB. El logo procesado se sube con un
nombre nuevo y ninguno de los cambios se publica hasta guardar. Los avisos de
contraste son orientativos: no pueden medir la legibilidad sobre fotografías.
El título y la descripción SEO guardados se aplican a las etiquetas de la tienda
verificada y a Open Graph y Twitter; los servicios externos pueden conservar
versiones anteriores en caché.

## Aplicación Android y retirada de la PWA

La APK usa la aplicación web en vivo configurada en `capacitor.config.ts`.
La instalación como PWA, su caché sin conexión y las notificaciones push web
fueron retiradas; las notificaciones nativas de Android conservan su
configuración existente. La aplicación sigue disponible en el navegador.

Mientras el conductor o el técnico está disponible y pasa a otra aplicación
(Google Maps, Waze, WhatsApp, etc.), la APK mantiene un servicio en primer plano
que consulta `/api/driver/background-requests` o
`/api/tecnico/background-requests` cada pocos segundos, renueva la última
ubicación conocida y muestra un aviso local con la solicitud. El del conductor
consulta los pedidos directamente para no depender de que el feed esté
poblado; así basta con estar online para ver el aviso bajando la barra. El aviso del
conductor dice «Nuevo viaje solicitado», «Nuevo envío solicitado» o «Nuevo
flete solicitado» según el pedido; el del técnico conserva «Nuevo servicio».
La solicitud del conductor se avisa con la notificación nativa de Android,
igual que al técnico, y permanece hasta que el conductor la abre; no se
acumula en la campanita ni genera un popup dentro del panel. La tarjeta
accionable sigue en la bandeja. La burbuja flotante lleva una insignia con la
cantidad de pedidos o servicios esperando.
Todo se detiene al desconectarse o cerrar sesión. En Android 13+ hace falta
aceptar el permiso de notificaciones; sin permiso la burbuja y la búsqueda
siguen funcionando, pero el aviso no se muestra. En Android 15 el servicio de
datos tiene un límite diario y se reinicia al volver a abrir la app. Este
comportamiento requiere recompilar e instalar la APK con los cambios nativos.

Durante la transición, las instalaciones web existentes reciben un aviso:
Android puede descargar `/app-update/TukiTask.apk`; en iPhone se indica que el
APK no es compatible y que se puede utilizar el navegador. Los workers antiguos
se desregistran y solo se eliminan cachés con prefijo `tuki-cache-` cuando el
dispositivo vuelve a conectarse. Las rutas `/sw.js`,
`/firebase-messaging-sw.js` y `/manifest.json`, así como los endpoints antiguos
de iconos (que devuelven 410), se conservan temporalmente para retirar
instalaciones anteriores; no debe eliminarse esta compatibilidad sin considerar
a los usuarios que aún no hayan regresado.

---

This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.
