// client/js/core/singlePassTransparent.js
// Materiales transparentes de doble cara en UNA pasada de dibujo.
//
// three r187 dibuja cada malla transparente y de doble cara dos veces (primero las caras de atrás y luego las de
// delante) y en cada pasada marca material.needsUpdate: el renderer vuelve a calcular los parámetros y la clave del
// programa del material dos veces por fotograma. En una partida eran ~20 mallas (medallones y placas del árbol, el haz
// de la estrella, vidrios de las aeronaves, conos y anillos de efectos) y ~40 recálculos por fotograma (perfil: ~10 %
// del tiempo de CPU del juego en getParameters/getProgram/setProgram).
//
// Todo lo transparente de doble cara va en una pasada: es lo que three recomienda para planos y efectos. Solo un
// objeto cerrado, transparente y de colores distintos por dentro y por fuera se vería algo distinto; aquí no hay.
// Se importa en main.js antes que cualquier módulo que cree materiales: el constructor de Material asigna
// forceSinglePass = false, y con el accesor del prototipo esa asignación ya no hace nada.

import * as THREE from 'three';

Object.defineProperty(THREE.Material.prototype, 'forceSinglePass', {
  configurable: true,
  get() {
    return true;
  },
  set() {}
});
