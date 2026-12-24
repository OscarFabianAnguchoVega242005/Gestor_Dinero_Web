# MiPlata 💜

Control financiero personal. HTML, CSS y JavaScript sin framework, con Supabase para cuentas y datos.

## Local

1. Copia `js/config.example.js` como `js/config.js` y pon la URL y la clave *publishable* de Supabase.
2. Sirve la carpeta en un puerto fijo: `npx http-server -p 3000` y abre `http://localhost:3000`.

Pruebas de fechas, períodos y gastos recurrentes: `npm test`.

## Vercel

1. Importa el repositorio. `vercel.json` ya define el build y la carpeta `dist`.
2. Crea las variables de entorno `SUPABASE_URL` y `SUPABASE_KEY` (la clave *publishable*).
3. Despliega.

## Login con Google (único método de acceso)

La página va a Google en la misma pestaña, recibe un `id_token` y lo pasa a Supabase
(`signInWithIdToken`). El ID de cliente (público) está en `js/auth.js`.

- **Google Cloud → Google Auth Platform → Clientes → URIs de redireccionamiento autorizados**
  - `https://app-miplata.vercel.app/auth.html`
  - `http://localhost:3000/auth.html`, `http://localhost:5500/auth.html` y `http://127.0.0.1:5500/auth.html`
  - Un dominio nuevo hay que agregarlo aquí. Los previews de Vercel no permiten entrar.
- **Supabase → Authentication → Sign In / Providers → Google**
  - El mismo ID de cliente y su secreto.

## Seguridad

Las cabeceras están en `vercel.json`. La CSP solo permite conectar con el proyecto de Supabase actual:
si cambias de proyecto o de versión de supabase-js, actualízala ahí y en el `<meta>` de `index.html` y `auth.html`.
