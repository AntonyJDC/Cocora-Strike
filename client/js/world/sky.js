// client/js/world/sky.js
// Cielo y atmósfera: luces hemisférica/solar, nubes instanciadas (1 draw call), pools de partículas,
// cilindro de tormenta y transición de niebla/cielo (andina, tormenta púrpura, incendio del helicóptero).

import * as THREE from 'three';
import { createRNG, damp, PLAYER_STATE } from '/shared/mapData.js';
import {
  _tmpVecA,
  _tmpScale,
  _tmpEuler,
  _tmpQuatA,
  _tmpMat4
} from './common.js';
import { MAX_ACTIVE_POINT_LIGHTS } from './lights.js';

const PARTICLE_POOL_SIZE = 220;
/** Medio lado (m) del área con sombra solar alrededor del jugador. */
const SUN_SHADOW_HALF = 56;
const TRACER_POOL_SIZE = 36;

export const skyMethods = {
  initLightingInstancedCloudsAndPools() {
    this.scene.background = this.clearSkyColor.clone();
    this.scene.fog = new THREE.FogExp2(this.clearFogColor.clone(), 0.00155);

    this.hemiLight = new THREE.HemisphereLight('#eef8ff', '#3a5f41', 0.98);
    this.scene.add(this.hemiLight);

    // Luz solar cálida con sombras dinámicas PCF de 2048x2048 siguiendo al jugador. Como en la beta de Unity
    // (Shadow Distance = 50 m), la sombra cubre solo los ~56 m alrededor del jugador: la mitad de texeles por
    // metro que antes (92 m) se convierte en el doble de nitidez y en mucho menos que dibujar en el mapa de sombras.
    this.sunLight = new THREE.DirectionalLight('#fff2c4', 1.48);
    this.sunLight.position.set(120, 180, 90);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(2048, 2048);
    this.sunLight.shadow.camera.near = 10;
    this.sunLight.shadow.camera.far = 265;
    const shadowHalf = SUN_SHADOW_HALF;
    this.shadowHalf = shadowHalf;
    this.sunLight.shadow.camera.left = -shadowHalf;
    this.sunLight.shadow.camera.right = shadowHalf;
    this.sunLight.shadow.camera.top = shadowHalf;
    this.sunLight.shadow.camera.bottom = -shadowHalf;
    this.sunLight.shadow.bias = -0.00045;
    this.sunLight.shadow.normalBias = 0.032;
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);
    this.shadowTexelSize = (shadowHalf * 2) / this.sunLight.shadow.mapSize.x;

    // Pool fijo de luces puntuales que se reparten entre los "anclajes" de luz del mapa
    this.lightAnchors = [];
    this.lightCandidates = [];
    this.pointLightSlots = [];
    for (let i = 0; i < MAX_ACTIVE_POINT_LIGHTS; i++) {
      const light = new THREE.PointLight('#ffffff', 0, 1, 2);
      this.scene.add(light);
      this.pointLightSlots.push({ light, anchor: null, weight: 0 });
    }
    this.compareLightCandidates = (a, b) => a.userData.lightScore - b.userData.lightScore;

    // Nubes Volumétricas Low-Poly agrupadas en UN SOLO THREE.InstancedMesh
    const cloudRng = createRNG(88421);
    const puffsFlat = [];
    for (let i = 0; i < 44; i++) {
      // Cúmulos: muchas bocanadas, más altas y grandes en el centro y más bajas y chicas en los bordes
      const puffCount = 9 + Math.floor(cloudRng() * 7);
      const overallScale = 0.65 + cloudRng() * 1.25;
      const cluster = {
        x: (cloudRng() - 0.5) * 740,
        y: 104 + cloudRng() * 64,
        z: (cloudRng() - 0.5) * 740,
        speedX: 1.6 + cloudRng() * 2.4,
        speedZ: (cloudRng() - 0.5) * 0.8,
        puffs: []
      };
      for (let p = 0; p < puffCount; p++) {
        const pAng = cloudRng() * Math.PI * 2;
        const k = Math.sqrt(cloudRng());
        const pDist = k * 14 * overallScale;
        const big = 1.15 - k * 0.55; // 1.15 en el centro, 0.6 en el borde
        const r = (5.4 + cloudRng() * 4.2) * overallScale * big;
        const puffDesc = {
          ox: Math.cos(pAng) * pDist,
          oy: (big - 0.6) * 7 * overallScale + cloudRng() * 1.5,
          oz: Math.sin(pAng) * pDist * 0.7,
          sx: r * (1.1 + cloudRng() * 0.3),
          sy: r * (0.8 + cloudRng() * 0.2),
          sz: r * (1.0 + cloudRng() * 0.3),
          rx: cloudRng() * 0.4,
          ry: cloudRng() * Math.PI * 2,
          rz: cloudRng() * 0.4,
          instIdx: puffsFlat.length
        };
        cluster.puffs.push(puffDesc);
        puffsFlat.push(puffDesc);
      }
      this.cloudClusters.push(cluster);
    }

    // Nubes suaves: iluminadas por el sol y el cielo (siguen el día y la noche), base gris azulada y bordes que se
    // desvanecen (cuanto más de canto se ve la superficie, más transparente): sin el contorno facetado de antes
    const cloudMat = new THREE.MeshLambertMaterial({
      color: '#ffffff',
      emissive: '#b8c4d6',
      emissiveIntensity: 0.5,
      transparent: true,
      depthWrite: false
    });
    cloudMat.customProgramCacheKey = () => 'soft-cloud-v1';
    cloudMat.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <opaque_fragment>',
        `{
          vec3 cloudN = normalize(normal);
          float facing = abs(dot(cloudN, normalize(vViewPosition)));
          float up = dot(cloudN, normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz));
          outgoingLight *= mix(vec3(0.8, 0.84, 0.9), vec3(1.0), smoothstep(-0.7, 0.5, up));
          diffuseColor.a *= 0.9 * smoothstep(0.05, 0.55, facing);
        }
        #include <opaque_fragment>`
      );
    };
    this.sharedMaterials.add(cloudMat);
    this.cloudInstancedMesh = new THREE.InstancedMesh(this.prototypes.cloudPuff, cloudMat, puffsFlat.length);
    // Frustum Culling nativo de GPU con esfera envolvente global del cielo: oculta solo el draw call si la cámara
    // mira al suelo, mientras update() avanza posiciones y matrices en cada frame sin pausar jamás el cielo.
    this.cloudInstancedMesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 136, 0), 580);
    this.cloudInstancedMesh.frustumCulled = true;
    this.cloudInstancedMesh.castShadow = false;
    this.cloudInstancedMesh.receiveShadow = false;
    this.scene.add(this.cloudInstancedMesh);
    this.updateCloudInstancedMatrices();

    // Partículas atmosféricas flotantes de tormenta
    const moteCount = 260;
    const motePositions = new Float32Array(moteCount * 3);
    const moteSeeds = new Float32Array(moteCount);
    for (let i = 0; i < moteCount; i++) {
      motePositions[i * 3] = (Math.random() - 0.5) * 46;
      motePositions[i * 3 + 1] = Math.random() * 18;
      motePositions[i * 3 + 2] = (Math.random() - 0.5) * 46;
      moteSeeds[i] = Math.random() * Math.PI * 2;
    }
    const moteGeo = new THREE.BufferGeometry();
    moteGeo.setAttribute('position', new THREE.BufferAttribute(motePositions, 3));
    moteGeo.userData.seeds = moteSeeds;
    const moteMat = new THREE.PointsMaterial({
      color: '#c084fc',
      size: 0.24,
      transparent: true,
      opacity: 0,
      depthWrite: false
    });
    this.sharedGeometries.add(moteGeo);
    this.sharedMaterials.add(moteMat);
    this.stormParticles = new THREE.Points(moteGeo, moteMat);
    this.stormParticles.visible = false;
    this.poolGroup.add(this.stormParticles);

    // Nube reutilizable de cenizas y brasas flotantes alrededor del AH-64D siniestrado (0 allocs en animate)
    const ashCount = 190;
    const ashPositions = new Float32Array(ashCount * 3);
    const ashColors = new Float32Array(ashCount * 3);
    const ashSeeds = new Float32Array(ashCount);
    const emberCol = new THREE.Color('#ff8c38');
    const ashCol = new THREE.Color('#57534e');
    for (let i = 0; i < ashCount; i++) {
      const ang = Math.random() * Math.PI * 2;
      const rad = Math.sqrt(Math.random()) * 36;
      ashPositions[i * 3] = Math.cos(ang) * rad;
      ashPositions[i * 3 + 1] = Math.random() * 17;
      ashPositions[i * 3 + 2] = Math.sin(ang) * rad;
      ashSeeds[i] = Math.random() * Math.PI * 2;
      const c = i % 3 === 0 ? emberCol : ashCol;
      ashColors[i * 3] = c.r;
      ashColors[i * 3 + 1] = c.g;
      ashColors[i * 3 + 2] = c.b;
    }
    const ashGeo = new THREE.BufferGeometry();
    ashGeo.setAttribute('position', new THREE.BufferAttribute(ashPositions, 3));
    ashGeo.setAttribute('color', new THREE.BufferAttribute(ashColors, 3));
    ashGeo.userData.seeds = ashSeeds;
    const ashMat = new THREE.PointsMaterial({
      size: 0.22,
      vertexColors: true,
      transparent: true,
      opacity: 0,
      depthWrite: false
    });
    this.sharedGeometries.add(ashGeo);
    this.sharedMaterials.add(ashMat);
    this.crashAshParticles = new THREE.Points(ashGeo, ashMat);
    this.crashAshParticles.visible = false;
    this.crashAshParticles.frustumCulled = false;
    this.poolGroup.add(this.crashAshParticles);

    // ==================== OBJECT POOL AMPLIADO (220 PARTÍCULAS + 36 TRAZADORES) ====================
    const poolPartGeo = new THREE.OctahedronGeometry(0.095, 0);
    this.sharedGeometries.add(poolPartGeo);
    this.poolMats = {
      dust: new THREE.MeshBasicMaterial({ color: '#b89768', transparent: true, opacity: 0.85 }),
      hitRed: new THREE.MeshBasicMaterial({ color: '#ef4444' }),
      sparkGold: new THREE.MeshBasicMaterial({ color: '#facc15' }),
      healGreen: new THREE.MeshBasicMaterial({ color: '#34d399', transparent: true, opacity: 0.92 }),
      darkSmoke: new THREE.MeshBasicMaterial({ color: '#1f2937', transparent: true, opacity: 0.72 }),
      fireOrange: new THREE.MeshBasicMaterial({ color: '#f97316', transparent: true, opacity: 0.92 }),
      woodSplinter: new THREE.MeshBasicMaterial({ color: '#8f5b34' }),
      glassShard: new THREE.MeshBasicMaterial({ color: '#bae6fd', transparent: true, opacity: 0.88 }),
      waterRipple: new THREE.MeshBasicMaterial({ color: '#bae6fd', transparent: true, opacity: 0.78 }),
      waterFoam: new THREE.MeshBasicMaterial({ color: '#f0f9ff', transparent: true, opacity: 0.88 })
    };
    Object.values(this.poolMats).forEach((m) => this.sharedMaterials.add(m));

    // Las partículas se dibujan con un InstancedMesh por material (antes: 220 mallas, una llamada de dibujo
    // por partícula viva). Cada ranura del pool guarda su estado; syncParticleBatches() vuelca las vivas.
    this.particleGeo = poolPartGeo;
    this.particleBatches = new Map();
    for (const mat of Object.values(this.poolMats)) this._particleBatch(mat);

    for (let i = 0; i < PARTICLE_POOL_SIZE; i++) {
      this.particlePool.push({
        active: false,
        mat: this.poolMats.sparkGold,
        x: 0,
        y: 0,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        gravity: 14,
        growRate: 0,
        scale: 1,
        ttl: 0,
        maxTtl: 0.3
      });
    }

    // Trazadoras: un único LineSegments con color RGBA por vértice (antes: 36 líneas con material propio).
    // Una trazadora apagada tiene alfa 0 y longitud 0.
    const tracerPositions = new Float32Array(TRACER_POOL_SIZE * 2 * 3);
    const tracerColors = new Float32Array(TRACER_POOL_SIZE * 2 * 4);
    const tracerGeo = new THREE.BufferGeometry();
    const tracerPosAttr = new THREE.BufferAttribute(tracerPositions, 3);
    const tracerColAttr = new THREE.BufferAttribute(tracerColors, 4);
    tracerPosAttr.setUsage(THREE.DynamicDrawUsage);
    tracerColAttr.setUsage(THREE.DynamicDrawUsage);
    tracerGeo.setAttribute('position', tracerPosAttr);
    tracerGeo.setAttribute('color', tracerColAttr);
    const tracerMat = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false });
    this.sharedGeometries.add(tracerGeo);
    this.sharedMaterials.add(tracerMat);
    this.tracerLines = new THREE.LineSegments(tracerGeo, tracerMat);
    this.tracerLines.visible = false;
    this.tracerLines.frustumCulled = false;
    this.poolGroup.add(this.tracerLines);
    this.tracerPosAttr = tracerPosAttr;
    this.tracerColAttr = tracerColAttr;
    for (let i = 0; i < TRACER_POOL_SIZE; i++) {
      this.tracerPool.push({ active: false, index: i, r: 1, g: 1, b: 1, ttl: 0, maxTtl: 0.08, pinned: false, lx: 0, ly: 0, lz: 0 });
    }
  },

  /** InstancedMesh de partículas para un material (se crea la primera vez que se usa ese material). */
  _particleBatch(mat) {
    let inst = this.particleBatches.get(mat);
    if (!inst) {
      inst = new THREE.InstancedMesh(this.particleGeo, mat, PARTICLE_POOL_SIZE);
      inst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      inst.count = 0;
      inst.visible = false;
      inst.frustumCulled = false; // las partículas se mueven: su caja envolvente no es fija
      inst.castShadow = false;
      inst.receiveShadow = false;
      this.sharedMaterials.add(mat);
      this.poolGroup.add(inst);
      this.particleBatches.set(mat, inst);
    }
    return inst;
  },

  /** Vuelca las partículas vivas a sus InstancedMesh (una llamada de dibujo por material en uso). */
  syncParticleBatches() {
    for (const inst of this.particleBatches.values()) inst.count = 0;
    for (let i = 0; i < this.particlePool.length; i++) {
      const p = this.particlePool[i];
      if (!p.active) continue;
      const inst = this._particleBatch(p.mat);
      _tmpMat4.makeScale(p.scale, p.scale, p.scale);
      _tmpMat4.elements[12] = p.x;
      _tmpMat4.elements[13] = p.y;
      _tmpMat4.elements[14] = p.z;
      inst.setMatrixAt(inst.count++, _tmpMat4);
    }
    for (const inst of this.particleBatches.values()) {
      const wasVisible = inst.visible;
      inst.visible = inst.count > 0;
      if (inst.visible || wasVisible) inst.instanceMatrix.needsUpdate = true;
    }
  },

  /** Escribe una trazadora en el LineSegments compartido. */
  writeTracer(t, ox, oy, oz, ex, ey, ez, alpha) {
    const pos = this.tracerPosAttr;
    const col = this.tracerColAttr;
    const a = t.index * 2;
    pos.setXYZ(a, ox, oy, oz);
    pos.setXYZ(a + 1, ex, ey, ez);
    col.setXYZW(a, t.r, t.g, t.b, alpha);
    col.setXYZW(a + 1, t.r, t.g, t.b, alpha);
    pos.needsUpdate = true;
    col.needsUpdate = true;
  },

  /** Apaga una trazadora (alfa 0 y longitud 0). */
  clearTracer(t) {
    t.active = false;
    t.pinned = false;
    const a = t.index * 2;
    this.tracerPosAttr.setXYZ(a, 0, -1000, 0);
    this.tracerPosAttr.setXYZ(a + 1, 0, -1000, 0);
    this.tracerColAttr.setW(a, 0);
    this.tracerColAttr.setW(a + 1, 0);
    this.tracerPosAttr.needsUpdate = true;
    this.tracerColAttr.needsUpdate = true;
  },

  updateCloudInstancedMatrices() {
    if (!this.cloudInstancedMesh) return;
    const array = this.cloudInstancedMesh.instanceMatrix.array;
    const placed = this.cloudInstancedMesh.userData.placed === true; // ya giradas y escaladas: solo se desplazan
    for (let i = 0; i < this.cloudClusters.length; i++) {
      const cl = this.cloudClusters[i];
      for (let p = 0; p < cl.puffs.length; p++) {
        const pf = cl.puffs[p];
        if (placed) {
          array[pf.instIdx * 16 + 12] = cl.x + pf.ox;
          array[pf.instIdx * 16 + 14] = cl.z + pf.oz;
          continue;
        }
        _tmpVecA.set(cl.x + pf.ox, cl.y + pf.oy, cl.z + pf.oz);
        _tmpEuler.set(pf.rx, pf.ry, pf.rz);
        _tmpQuatA.setFromEuler(_tmpEuler);
        _tmpScale.set(pf.sx, pf.sy, pf.sz);
        _tmpMat4.compose(_tmpVecA, _tmpQuatA, _tmpScale);
        this.cloudInstancedMesh.setMatrixAt(pf.instIdx, _tmpMat4);
      }
    }
    this.cloudInstancedMesh.userData.placed = true;
    this.cloudInstancedMesh.instanceMatrix.needsUpdate = true;
  },

  createStormCylinder() {
    const geo = new THREE.CylinderGeometry(1, 1, 250, 64, 1, true);
    const mat = new THREE.MeshBasicMaterial({
      color: '#7c3aed',
      transparent: true,
      opacity: 0.25,
      side: THREE.DoubleSide,
      depthWrite: false
    });
    // Transparente de doble cara: three lo dibujaba en dos pases (caras de atrás y de delante) a pantalla casi completa
    // cerca del borde de la zona; con color plano un pase basta (no cambia el programa)
    mat.forceSinglePass = true;
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.y = 110;
    mesh.visible = false;
    return mesh;
  },

  updateStormAtmosphere(dt, timeSec, stormState, viewerPos) {
    let targetFactor = 0;
    let targetCrashFactor = 0;
    const hw = this.mapData?.helicopterWreck;

    if (viewerPos && viewerPos.active && viewerPos.state !== PLAYER_STATE.PLANE) {
      if (stormState) {
        const distCenter = Math.hypot(viewerPos.x - stormState.centerX, viewerPos.z - stormState.centerZ);
        const distToEdge = stormState.radius - distCenter;

        if (distToEdge <= 0) {
          targetFactor = Math.min(1.0, 0.64 + (Math.abs(distToEdge) / 28.0) * 0.36);
        } else if (distToEdge < 44) {
          const nearT = 1 - distToEdge / 44;
          targetFactor = nearT * nearT * 0.60;
        }
      }

      if (hw) {
        const crashCenterX = (hw.x + (hw.tailX ?? hw.x)) * 0.5;
        const crashCenterZ = (hw.z + (hw.tailZ ?? hw.z)) * 0.5;
        const radius = hw.atmosphereRadius || 45.0;
        const distCrash = Math.hypot(viewerPos.x - crashCenterX, viewerPos.z - crashCenterZ);
        if (distCrash < radius) {
          const raw = 1 - distCrash / radius;
          targetCrashFactor = raw * raw * (3 - 2 * raw);
        }
      }
    }

    this.stormAtmosphereFactor = damp(this.stormAtmosphereFactor, targetFactor, 3.6, dt);
    this.crashAtmosphereFactor = damp(this.crashAtmosphereFactor, targetCrashFactor, 3.2, dt);
    const sf = this.stormAtmosphereFactor;
    const cf = this.crashAtmosphereFactor;

    this.scene.fog.color.copy(this.clearFogColor).lerp(this.crashFogColor, cf * 0.78).lerp(this.stormFogColor, sf);
    this.scene.fog.density = 0.00155 + cf * 0.0068 + sf * sf * 0.025;
    this.scene.background.copy(this.clearSkyColor).lerp(this.crashSkyColor, cf * 0.78).lerp(this.stormSkyColor, sf);

    if (this.hemiLight && this.sunLight) {
      this.hemiLight.color.copy(this.baseHemiSky).lerp(this.crashHemiSky, cf * 0.85);
      this.hemiLight.groundColor.copy(this.baseHemiGround).lerp(this.crashHemiGround, cf * 0.85);
      this.sunLight.color.copy(this.baseSunColor).lerp(this.crashSunColor, cf * 0.75);
      this.hemiLight.intensity = 0.98 + cf * 0.14 - sf * 0.38;
      this.sunLight.intensity = 1.48 - cf * 0.18 - sf * 0.78;
    }

    if (this.crashAshParticles && hw) {
      const distForAsh = viewerPos ? Math.hypot(viewerPos.x - hw.x, viewerPos.z - hw.z) : 999;
      if (distForAsh < 95) {
        this.crashAshParticles.visible = true;
        this.crashAshParticles.position.set((hw.x + hw.tailX) * 0.5, hw.y, (hw.z + hw.tailZ) * 0.5);
        this.crashAshParticles.material.opacity = Math.min(0.92, 0.26 + cf * 0.68);
        const posAttr = this.crashAshParticles.geometry.attributes.position;
        const seeds = this.crashAshParticles.geometry.userData.seeds;
        for (let i = 0; i < posAttr.count; i++) {
          let px = posAttr.getX(i) + Math.sin(timeSec * 1.4 + seeds[i]) * dt * 1.6;
          let py = posAttr.getY(i) + dt * (i % 3 === 0 ? 2.2 : 0.95);
          let pz = posAttr.getZ(i) + Math.cos(timeSec * 1.2 + seeds[i]) * dt * 1.5;
          if (py > 18) {
            py = 0.2;
            const a = seeds[i] + timeSec * 0.3;
            const rad = (i % 19) * 1.7;
            px = Math.cos(a) * rad;
            pz = Math.sin(a) * rad;
          }
          posAttr.setXYZ(i, px, py, pz);
        }
        posAttr.needsUpdate = true;
      } else {
        this.crashAshParticles.visible = false;
      }
    }

    if (this.stormParticles) {
      if (sf > 0.05 && viewerPos) {
        this.stormParticles.visible = true;
        this.stormParticles.position.set(viewerPos.x, viewerPos.y, viewerPos.z);
        this.stormParticles.material.opacity = Math.min(0.85, sf * 0.9);

        const posAttr = this.stormParticles.geometry.attributes.position;
        const seeds = this.stormParticles.geometry.userData.seeds;
        for (let i = 0; i < posAttr.count; i++) {
          let px = posAttr.getX(i) + Math.sin(timeSec * 1.8 + seeds[i]) * dt * 2.6;
          let py = posAttr.getY(i) - dt * (1.8 + (i % 3) * 0.6);
          let pz = posAttr.getZ(i) + Math.cos(timeSec * 1.5 + seeds[i]) * dt * 2.4;
          if (py < -2) py = 16;
          if (px > 23) px = -23;
          if (px < -23) px = 23;
          if (pz > 23) pz = -23;
          if (pz < -23) pz = 23;
          posAttr.setXYZ(i, px, py, pz);
        }
        posAttr.needsUpdate = true;
      } else {
        this.stormParticles.visible = false;
      }
    }
  }
};
