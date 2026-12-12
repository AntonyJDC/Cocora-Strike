// client/js/world/cloudPuff.js
// Geometría de la bocanada de nube (InstancedMesh del cielo, sky.js). Aparte de foliage.js para que lights.js la use sin
// traer los modelos del navegador (las pruebas de Node importan lights.js).

import * as THREE from 'three';

/**
 * Bocanada de nube: esfera suave (normales continuas) con la base aplanada, como un cúmulo. 14 × 9 son 224 triángulos;
 * con ~530 bocanadas el cielo era el 40 % de los triángulos de la escena en calidad mínima. En calidades bajas
 * (lights.js applyQualityPreset) va 9 × 6 (90): lejos y con el borde que se desvanece, casi no se distingue.
 * @param {number} widthSegments
 * @param {number} heightSegments
 */
export function createCloudPuffGeometry(widthSegments, heightSegments) {
  const geo = new THREE.SphereGeometry(1.0, widthSegments, heightSegments);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    if (y < -0.35) pos.setY(i, -0.35 + (y + 0.35) * 0.3);
  }
  geo.computeVertexNormals();
  return geo;
}
