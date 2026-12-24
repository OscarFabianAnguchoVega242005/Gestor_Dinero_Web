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

- **Supabase → Authentication → URL Configuration**
  - Site URL: `https://TU-DOMINIO.vercel.app`
  - Redirect URLs: `https://TU-DOMINIO.vercel.app/auth.html` y `http://localhost:3000/**`
- **Google Cloud → Credentials → cliente OAuth → Authorized redirect URIs**
  - `https://TU-PROYECTO.supabase.co/auth/v1/callback`
