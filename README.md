# MiPlata 💜

Control financiero personal. HTML, CSS y JavaScript sin framework, con Supabase para cuentas y datos.

## Local

1. Copia `js/config.example.js` como `js/config.js` y pon la URL y la clave *publishable* de Supabase.
2. Sirve la carpeta en un puerto fijo: `npx http-server -p 3000` y abre `http://localhost:3000`.

## Vercel

1. Importa el repositorio. `vercel.json` ya define el build y la carpeta `dist`.
2. Crea las variables de entorno `SUPABASE_URL` y `SUPABASE_KEY` (la clave *publishable*).
3. Despliega.

## Login con Google (único método de acceso)

La página usa Google Identity Services y pasa el token a Supabase (`signInWithIdToken`).
El ID de cliente (público) está en `js/auth.js`.

- **Google Cloud → Google Auth Platform → Clientes → Orígenes autorizados de JavaScript**
  - `https://app-miplata.vercel.app`, `http://localhost:3000` y `http://localhost`
  - Un dominio nuevo hay que agregarlo aquí. Los previews de Vercel no permiten entrar.
- **Supabase → Authentication → Sign In / Providers → Google**
  - El mismo ID de cliente y su secreto.
