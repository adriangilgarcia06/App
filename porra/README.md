# La Porra

Apuestas ficticias entre amigos y familia, con ligas privadas y ranking.

## Ponerla en marcha (una sola vez, gratis)

1. Crea una cuenta y un proyecto en <https://supabase.com>. Si pregunta por la **Data API**, déjala activada.
2. En el proyecto, abre **SQL Editor**, pega entero `supabase.sql` y pulsa **Run**.
3. Copia la **URL del proyecto** y la clave **publishable** (`sb_publishable_...`), que están en los ajustes de API.
   No uses nunca la clave `secret` ni la `service_role`.
4. Ponlas en `config.js` y sube el cambio.
5. Con GitHub Pages activado, la app queda en la dirección de siempre añadiendo `/porra/`.

Los proyectos gratuitos de Supabase se pausan tras unos días sin uso. Abre la app el mismo día de la fiesta
y, si no carga, reactiva el proyecto desde su panel.

## Cómo se juega

- Alguien crea la liga e invita con el enlace o el código. Todos empiezan con el mismo saldo.
- Cualquiera crea apuestas: sí o no, gana una opción, más o menos, o pueden cumplirse varias. Las cuotas van de 1,01 a 50.
- Acertar paga lo apostado por la cuota, redondeando hacia abajo.
- Los árbitros (quien crea la liga y a quien nombre) ponen los resultados. También pueden anular, deshacer un resultado o dar un PIN nuevo.
- «Terminar» anula y devuelve lo que quede sin resultado y muestra al ganador.

## Desarrollo

```
cd dev
npm install
npm run dev   # http://localhost:8080, sin Supabase y con datos temporales
npm test      # reglas de la base de datos
```
