// client/js/world/lights.js
// Luces y presupuesto de render: sol con sombra ajustada a la rejilla de texels y centrada en el jugador,
// número FIJO de luces puntuales (sin recompilar shaders) y culling por distancia/frustum del botín y anclas de luz.

import * as THREE from 'three';
import { _yAxis, isVisibleInScene } from './common.js';
import { createCloudPuffGeometry } from './cloudPuff.js';

/** Radio (m) del pasto cercano en calidad baja: menos bloques y llamadas de dibujo, pero el suelo no queda pelado. */
const LOW_DETAIL_GRASS_RADIUS = 30;
/** Segmentos (ancho, alto) de cada bocanada de nube en calidades bajas: 90 triángulos en vez de 224. */
const LOW_DETAIL_CLOUD_SEGMENTS = [9, 6];
/** Distancia (m) hasta la que se dibujan los militares caídos junto al helicóptero (en el suelo, ~1.8 m de largo). */
const FALLEN_SOLDIER_DRAW_M = 90;

// Luces puntuales: número FIJO en la escena (evita recompilar shaders cuando una luz
// aparece/desaparece) y solo se encienden las que pueden iluminar algo visible.
export const MAX_ACTIVE_POINT_LIGHTS = 6;

const POINT_LIGHT_FADE_RATE = 6.0; // fundido de ~0.17 s al cambiar de luz

// Sol: desplazamiento fijo respecto al jugador y ajuste a la rejilla de texels del mapa de sombras
const SUN_OFFSET = new THREE.Vector3(68, 118, 52);
const _sunDir = SUN_OFFSET.clone().normalize();
const _sunRight = new THREE.Vector3().crossVectors(_yAxis, _sunDir).normalize();
const _sunUp = new THREE.Vector3().crossVectors(_sunDir, _sunRight);
const _sunSnapped = new THREE.Vector3();
const _viewerVec = new THREE.Vector3();
const _frustum = new THREE.Frustum();
const _projView = new THREE.Matrix4();
const _lightSphere = new THREE.Sphere();

export const lightMethods = {
  // Registra una fuente de luz puntual del mapa. En lugar de crear un THREE.PointLight
  // (cada uno encarece todos los píxeles iluminados), se guarda un anclaje que sigue a su
  // objeto padre; updateRenderBudget() asigna las luces reales del pool a los anclajes visibles.
  addLightAnchor(parent, color, intensity, distance, decay, x, y, z, persistent = false) {
    const anchor = new THREE.Object3D();
    anchor.position.set(x, y, z);
    anchor.userData.light = { color: new THREE.Color(color), intensity, distance, decay, persistent };
    anchor.userData.worldPos = new THREE.Vector3();
    anchor.userData.lightScore = 0;
    parent.add(anchor);
    this.lightAnchors.push(anchor);
    return anchor;
  },

  /**
   * Cuántas luces puntuales hay según el preset de calidad (core/quality.js). Cada una entra en el shader de todo
   * lo iluminado aunque esté apagada (~0,75 ms de GPU por luz en el pueblo con una gráfica integrada). Llamar
   * antes de compilar los shaders: cambiar el número después obliga a recompilarlos.
   * @param {number} count
   */
  applyPointLightBudget(count) {
    const n = Math.max(0, Math.min(MAX_ACTIVE_POINT_LIGHTS, Math.round(count)));
    while (this.pointLightSlots.length > n) {
      const slot = this.pointLightSlots.pop();
      slot.light.removeFromParent();
      slot.light.dispose?.();
    }
  },

  /** Resolución del mapa de sombras solar según el preset de calidad (core/quality.js). */
  applyShadowQuality(mapSize) {
    if (!this.sunLight) return;
    // 0 = sin sombras (preset mínima o degradado en partida por FPS bajos)
    this.sunLight.castShadow = mapSize > 0;
    if (mapSize <= 0 || this.sunLight.shadow.mapSize.x === mapSize) return;
    this.sunLight.shadow.mapSize.set(mapSize, mapSize);
    if (this.sunLight.shadow.map) {
      this.sunLight.shadow.map.dispose();
      this.sunLight.shadow.map = null;
    }
    this.shadowTexelSize = (this.shadowHalf * 2) / mapSize;
  },

  /** Ajusta sombras, cobertura de pasto cercano y radio de streaming según el preset de calidad (<300 draw calls en Baja). */
  applyQualityPreset(preset) {
    if (!preset) return;
    this.qualityPreset = preset;
    this.applyShadowQuality(preset.shadowMapSize);
    const isLow = Boolean(preset.lowDetail);
    // Nubes con menos caras en calidades bajas (misma forma y material: no recompila; también en vivo)
    if (this.cloudInstancedMesh && this.prototypes?.cloudPuff) {
      this.lowCloudPuffGeo ??= createCloudPuffGeometry(LOW_DETAIL_CLOUD_SEGMENTS[0], LOW_DETAIL_CLOUD_SEGMENTS[1]);
      this.cloudInstancedMesh.geometry = isLow ? this.lowCloudPuffGeo : this.prototypes.cloudPuff;
    }
    // El pasto cercano no se apaga en calidad baja (el suelo quedaba pelado al empezar la partida si el equipo iba
    // justo): solo se acorta su radio
    if (this.groundCover?.group) {
      this.groundCover.group.visible = true;
      this.groundCover.radiusCap = isLow ? LOW_DETAIL_GRASS_RADIUS : Infinity;
      this.groundCover.setVisibleRadius?.(72 * (0.4 + 0.6 * (this.detailScale ?? 1)));
    }
    if (this.structuresGroup) {
      this.structuresGroup.traverse((o) => {
        if (!o.isMesh || !o.userData.keepSeparate) return;
        // Se recuerda el valor original para poder volver a subir la calidad en vivo
        if (o.userData.baseCastShadow === undefined) o.userData.baseCastShadow = o.castShadow;
        o.castShadow = !isLow && o.userData.baseCastShadow;
      });
    }
    this.foliageStreamTimer = 0;
  },

  /**
   * Detalle dinámico (core/detailScaler.js): 1 = completo; menos acorta el pasto, la vegetación pequeña y la
   * distancia a la que los soldados proyectan sombra (network.js), sin tocar la cobertura táctica ni los árboles.
   * @param {number} scale 0.25..1
   */
  setDetailScale(scale) {
    this.detailScale = Math.max(0.25, Math.min(1, scale));
    this.groundCover?.setVisibleRadius?.(72 * (0.4 + 0.6 * this.detailScale));
    this.foliageStreamTimer = 0; // reevaluar el streaming ya
  },

  /**
   * Alivio de rendimiento en partida (core/perfRelief.js: reliefSettings). Nada de esto recompila shaders: la
   * resolución del mapa de sombras (el sol sigue proyectando sombra), el radio del pasto, la distancia del botín, el
   * nivel de detalle de la animación y la sombra de soldados y piezas sueltas (castShadow no entra en la clave de
   * programa; receiveShadow sí, por eso no se toca).
   * @param {ReturnType<typeof import('../core/perfRelief.js').reliefSettings>} s
   */
  applyPerfRelief(s) {
    if (!s) return;
    this.perfReliefLevel = s.level;
    if (this.sunLight?.castShadow && s.shadowMapSize > 0) this.applyShadowQuality(s.shadowMapSize);
    this.lootVisibleDistance = s.lootDistance;
    this.animLodScale = s.animLodScale;
    this.avatarShadowScale = s.avatarShadowScale;
    const isLow = Boolean(this.qualityPreset?.lowDetail);
    if (this.groundCover?.group) {
      this.groundCover.radiusCap = s.grassRadiusCap ?? (isLow ? LOW_DETAIL_GRASS_RADIUS : Infinity);
      this.groundCover.setVisibleRadius?.(72 * (0.4 + 0.6 * (this.detailScale ?? 1)));
    }
    if (this.structuresGroup) {
      const relieved = s.level > 0;
      this.structuresGroup.traverse((o) => {
        if (!o.isMesh || !o.userData.keepSeparate) return;
        if (o.userData.baseCastShadow === undefined) o.userData.baseCastShadow = o.castShadow;
        o.castShadow = !isLow && !relieved && o.userData.baseCastShadow;
      });
    }
    this.foliageStreamTimer = 0;
  },

  resetMapLightAnchors() {
    this.lightAnchors = this.lightAnchors.filter((a) => a.userData.light.persistent);
    for (const slot of this.pointLightSlots) {
      slot.anchor = null;
      slot.weight = 0;
      slot.light.intensity = 0;
    }
  },

  // Llamar una vez por fotograma, justo antes de renderizar, con la cámara ya actualizada.
  updateRenderBudget(viewerPos, camera, dt) {
    // Sombra solar centrada en el jugador, ajustada a la rejilla de texels para que los
    // bordes de sombra no "tiemblen" al moverse.
    if (viewerPos && this.sunLight) {
      _viewerVec.set(viewerPos.x, viewerPos.y, viewerPos.z);
      const t = this.shadowTexelSize;
      const r = Math.round(_viewerVec.dot(_sunRight) / t) * t;
      const u = Math.round(_viewerVec.dot(_sunUp) / t) * t;
      const f = _viewerVec.dot(_sunDir);
      _sunSnapped.copy(_sunRight).multiplyScalar(r)
        .addScaledVector(_sunUp, u)
        .addScaledVector(_sunDir, f);
      this.sunLight.target.position.copy(_sunSnapped);
      this.sunLight.position.copy(_sunSnapped).add(SUN_OFFSET);
    }

    // Pasto y flores: generar/mostrar los bloques cercanos al jugador (en calidad baja, con menos radio)
    if (viewerPos && this.groundCover) this.groundCover.update(viewerPos);
    // Vegetación y props instanciados: streaming por distancia y LOD de árboles (foliageStreaming.js)
    if (viewerPos) this.updateFoliageStreaming(viewerPos, dt);
    // Oclusión por relieve desde la cámara (visibility.js): lo que tapan las colinas no se dibuja
    if (camera) this.updateHorizonCulling(camera);
    // Recorte por instancia: dentro de cada bloque visible solo se dibujan las plantas en cámara
    if (camera) this.updateInstanceCulling(camera);

    if (!camera) return;

    // Militares caídos del helicóptero: cuerpo completo de soldado (~21 000 triángulos cada uno) que lejos son pocos
    // píxeles; antes se dibujaban a cualquier distancia (17 % de los triángulos de la escena en calidad mínima)
    if (this.fallenSoldiers?.length) {
      const maxD2 = FALLEN_SOLDIER_DRAW_M * FALLEN_SOLDIER_DRAW_M;
      for (const s of this.fallenSoldiers) s.visible = s.position.distanceToSquared(camera.position) < maxD2;
    }

    // Candidatas: luces visibles cuya esfera de alcance toca el campo de visión.
    // Una luz fuera de esa esfera no aporta nada a ningún píxel en pantalla.
    camera.updateMatrixWorld();
    _projView.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    _frustum.setFromProjectionMatrix(_projView);
    const candidates = this.lightCandidates;
    candidates.length = 0;
    for (let i = 0; i < this.lightAnchors.length; i++) {
      const a = this.lightAnchors[i];
      if (!isVisibleInScene(a)) continue;
      const wp = a.getWorldPosition(a.userData.worldPos);
      _lightSphere.set(wp, a.userData.light.distance);
      if (!_frustum.intersectsSphere(_lightSphere)) continue;
      // Las luces de efectos (estallidos, fuego) ganan a las lámparas del mapa: duran poco y se notan más
      a.userData.lightScore = wp.distanceToSquared(camera.position) * (a.userData.light.priority ? 0.05 : 1);
      candidates.push(a);
    }
    // Solo si hay más candidatas que luces se elige por cercanía y se funde el cambio;
    // si caben todas, entran a plena intensidad (idéntico a tenerlas siempre encendidas).
    const budget = this.pointLightSlots.length;
    const contested = candidates.length > budget;
    if (contested) {
      candidates.sort(this.compareLightCandidates);
      candidates.length = budget;
    }

    const slots = this.pointLightSlots;
    const step = Math.min(1, dt * POINT_LIGHT_FADE_RATE);
    // 1) Atenuar las luces que ya no están entre las elegidas
    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i];
      if (slot.anchor && !candidates.includes(slot.anchor)) {
        // Sin competencia, la luz salió del campo de visión: liberarla al instante no cambia nada en pantalla
        slot.weight -= contested ? step : 1;
        if (slot.weight <= 0) {
          slot.weight = 0;
          slot.anchor = null;
        }
      }
    }
    // 2) Asignar las elegidas nuevas a ranuras libres
    for (let i = 0; i < candidates.length; i++) {
      const a = candidates[i];
      let assigned = false;
      for (let j = 0; j < slots.length; j++) {
        if (slots[j].anchor === a) { assigned = true; break; }
      }
      if (assigned) continue;
      let free = -1;
      for (let j = 0; j < slots.length; j++) {
        if (!slots[j].anchor) {
          free = j;
          break;
        }
      }
      // Un destello (prioridad) no espera el fundido de otra luz: toma al instante la ranura de la lámpara más
      // lejana y entra a plena intensidad (dura ~0,3 s; con el fundido casi no se vería)
      if (a.userData.light.priority) {
        if (free < 0) {
          let worst = -1;
          for (let j = 0; j < slots.length; j++) {
            const other = slots[j].anchor;
            if (other.userData.light.priority) continue;
            if (worst < 0 || other.userData.lightScore > slots[worst].anchor.userData.lightScore) worst = j;
          }
          free = worst;
        }
        if (free >= 0) {
          slots[free].anchor = a;
          slots[free].weight = 1;
        }
        continue;
      }
      if (free >= 0) {
        slots[free].anchor = a;
        slots[free].weight = contested ? 0 : 1;
      }
    }
    // 3) Aplicar posición, color e intensidad
    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i];
      const light = slot.light;
      if (!slot.anchor) {
        light.intensity = 0;
        continue;
      }
      if (candidates.includes(slot.anchor)) slot.weight = Math.min(1, slot.weight + step);
      const cfg = slot.anchor.userData.light;
      if (!isVisibleInScene(slot.anchor)) {
        slot.anchor = null;
        slot.weight = 0;
        light.intensity = 0;
        continue;
      }
      slot.anchor.getWorldPosition(light.position);
      light.color.copy(cfg.color);
      light.distance = cfg.distance;
      light.decay = cfg.decay;
      light.intensity = cfg.intensity * slot.weight;
    }
  }
};
