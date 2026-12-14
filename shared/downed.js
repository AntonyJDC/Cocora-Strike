// shared/downed.js
// Modo Equipos: abatido. Con la opción «Revivir», quedarse sin vida no mata: el jugador cae, se arrastra sin poder hacer
// nada más y un compañero puede levantarlo antes de que se desangre. Lo rematan a tiros o muere al acabarse el tiempo.
// @ts-check

/** Tiempo para revivirlo (s); se detiene mientras un compañero lo está reviviendo. */
export const DOWNED_BLEEDOUT_SEC = 60;
/** Vida del abatido: lo que hay que quitarle para rematarlo. */
export const DOWNED_HP = 100;
/** Recién caído no recibe daño (ms): la misma ráfaga que lo tumbó no lo remata. */
export const DOWNED_GRACE_MS = 1000;
/** Arrastre del abatido (m/s). */
export const DOWNED_CRAWL_SPEED = 0.85;
