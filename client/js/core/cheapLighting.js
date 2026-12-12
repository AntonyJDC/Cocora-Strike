// client/js/core/cheapLighting.js
// Iluminación barata para teléfonos: los MeshStandardMaterial del mundo (edificaciones, rocas, río, botín, vehículos) se
// calculan como Lambert. El reflejo de microfacetas (GGX por cada luz, su compensación y la tabla de reflejos) es lo más caro
// por píxel en una GPU de teléfono y, sin mapas de relieve a esa resolución, casi no se ve. Se cambia el trozo de shader que
// comparten todos, así no hay que tocar cada material; los del arma en mano (FP_PBR) siguen completos: ocupan poca pantalla y
// son los que se miran de cerca.
// Solo al arrancar, antes de compilar nada.

import * as THREE from 'three';

const CHUNK = 'lights_physical_pars_fragment';
const MARK = '#define RE_Direct				RE_Direct_Physical';

const CHEAP = /* glsl */ `
#ifndef FP_PBR
  #undef RE_Direct
  #undef RE_IndirectDiffuse
  #undef RE_IndirectSpecular
  // Un metal no tiene color difuso propio: sin su reflejo saldría negro, así que conserva parte del suyo
  vec3 cheapAlbedo( const in PhysicalMaterial material ) { return material.diffuseColor * ( 1.0 - 0.45 * material.metalness ); }
  void RE_Direct_Cheap( const in IncidentLight directLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in PhysicalMaterial material, inout ReflectedLight reflectedLight ) {
    reflectedLight.directDiffuse += saturate( dot( geometryNormal, directLight.direction ) ) * directLight.color * BRDF_Lambert( cheapAlbedo( material ) );
  }
  void RE_IndirectDiffuse_Cheap( const in vec3 irradiance, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in PhysicalMaterial material, inout ReflectedLight reflectedLight ) {
    reflectedLight.indirectDiffuse += irradiance * BRDF_Lambert( cheapAlbedo( material ) );
  }
  #define RE_Direct RE_Direct_Cheap
  #define RE_IndirectDiffuse RE_IndirectDiffuse_Cheap
#endif
`;

/** @returns {boolean} false si three cambió ese trozo (se queda la iluminación completa) */
export function installCheapLighting() {
  const src = THREE.ShaderChunk[CHUNK];
  if (src.includes('RE_Direct_Cheap')) return true;
  if (!src.includes(MARK)) {
    console.warn('[luz] three cambió su shader de MeshStandardMaterial: se queda la iluminación completa');
    return false;
  }
  THREE.ShaderChunk[CHUNK] = src + CHEAP;
  return true;
}
