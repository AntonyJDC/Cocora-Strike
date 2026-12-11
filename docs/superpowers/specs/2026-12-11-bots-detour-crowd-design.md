# Bots: movimiento con Detour Crowd — diseño corto

Aprobado por Dairo el 2026-12-11 («si») tras la investigación de IA de código abierto para los NPC.

## Problema
Los bots ya calculan rutas con Recast (`@recast-navigation/core`, `server/nav`), pero entre esquina y esquina los mueve
`steerWithWhiskers`: tres sondas y, si la de enfrente choca, un giro de golpe de ±0,7 rad (o ±1,45) decidido de nuevo en
cada tick, sin suavizado ni memoria. Contra esquinas y paredes el bot salta de un lado a otro (zigzag) y se sale del
corredor que la ruta ya había rodeado. Medido en una partida simulada (8 bots en Salento, 60 s): **~74 zigzags por bot
y minuto** (6,2 por cada 100 pasos en movimiento).

## Decisión
Usar **Detour Crowd** de la misma librería (ya instalada; funciona en Node): cada bot en tierra es un agente de una
multitud sobre la malla de la partida. Detour mantiene su corredor de ruta, esquiva a los otros bots y nunca sale de la
zona caminable. La física del servidor (`stepCharacterPhysics`) sigue mandando sobre la posición:
- Cada tick el bot camina hacia un «cebo»: la posición del agente más su velocidad × 0,3 s, a la velocidad del agente
  (más lo que haga falta para alcanzarlo). Así el bot sigue al agente y corrige solo las pequeñas diferencias.
- Si el bot se separa del agente más de 1 m en horizontal (o 1,5 m en vertical: empujón, atropello, caída), el agente
  se teletransporta al bot.
- El objetivo del agente se actualiza si el del bot se movió más de 4 m o cada 3 s (con 1,5 m / 1,6 s el agente se
  quedaba quieto esperando ruta nueva demasiado a menudo).
- `crowd.update(dt)` una vez por tick, después de mover a todos los bots (un tick de retraso, 50 ms).
- Agentes que no se usaron en el tick (muerto, en vehículo, nadando, en el aire, cayendo) se quitan.
- Sin malla (aún construyéndose o fallida) o en el agua: la esquiva de siempre (bigotes).
- El salto ante un escalón alto se sigue decidiendo con la sonda de enfrente (Detour no salta).

## Decisiones durante la implementación (medidas en la simulación)
- **Bloqueo:** si el bot avanza menos del 25 % de lo pedido durante 8 ticks (algo que no está en la malla lo frena:
  valla, puerta, otro jugador), esquiva 0,9 s con su sonda local hacia donde va la multitud y el agente vuelve al bot.
  Tras 3 bloqueos seguidos (< 3 s entre ellos) deja la multitud 3 s y usa su ruta de siempre.
- **Fuera de la malla:** si al colocar el agente queda a > 1 m (o > 1,5 m en vertical) del bot, o inválido (bot sobre
  una roca o un tejado), ese tick usa su ruta de siempre.
- **Objetivo inalcanzable:** agente parado a > 2 m del objetivo durante 10 ticks con la ruta ya resuelta (otra isla de
  la malla, fuera de ella): deja la multitud 3 s y usa su ruta de siempre (recto con la esquiva local).
- **Esquiva local con memoria:** la sonda de siempre mantiene el lado elegido 600 ms mientras siga libre (antes
  cambiaba de lado en cada tick contra una esquina). La usan los bots; los animales y la conducción, sin cambios.
- Medición con reloj simulado (50 ms por tick), dos semillas de IA, 8 bots × 60 s en Salento:
  zigzag por bot y minuto 49 → 7 y 39 → 22; en la segunda, 97 de los 173 giros son de un solo bot varado sobre una
  roca (colocado así por la prueba), que usa la ruta de siempre. Sin él, ≈ −85 % en las dos.

## Enfoques
- Elegido: Detour Crowd (misma librería, sin dependencias nuevas).
- Descartados: navcat (cambiar de librería de navegación, más trabajo), Yuka (decisiones, no movimiento), suavizar los
  bigotes (alivia el zigzag pero el bot sigue saliéndose del corredor y chocando con los demás bots).

## Éxito
Zigzag por bot y minuto en la misma simulación claramente menor (objetivo: menos de la mitad) sin bajar la velocidad
media ni aumentar el tiempo quieto; los bots siguen llegando a su objetivo rodeando paredes.

## No objetivos
Cambiar la toma de decisiones (combate, botín, curarse), humanos como agentes (la separación de siempre los aparta),
saltos por la malla.
