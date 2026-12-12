// client/js/player/avatarMatrices.js
// Matrices de los soldados en el recorrido de la escena. Cada soldado son ~100 nodos (huesos, armas, fundas) que three
// recorría y multiplicaba en cada fotograma, y cuyo esqueleto volvía a calcular y a subir a la GPU, aunque la pose fuera la
// misma del fotograma anterior (animLod.js: de lejos se anima a saltos) o no se estuviera dibujando.
//   - Con pose nueva: recorrido completo, como siempre.
//   - Con la misma pose: el soldado solo se ha movido entero. A cada malla visible se le aplica ese movimiento y el esqueleto
//     se queda como está (la piel sale igual: los huesos y bindMatrixInverse son del mismo instante y modelMatrix pone el
//     movimiento). El resultado es el mismo, sin tocar los huesos.
//   - Fuera de cámara (root.visible = false): solo la matriz del propio soldado.
// Además, al posar (pose): el mezclador, el IK y las manos preguntan decenas de veces dónde está un hueso, y three volvía a
// componer todos sus padres en cada pregunta y, en cada paso del IK, también las ~15 armas guardadas en la mano (200 de los
// 300 nodos). Aquí cada hueso recuerda con qué giro y con qué versión de su padre se calculó, y solo se recalcula si algo
// cambió; las armas que no se ven no se recorren. Los números que salen son los mismos (avatar_bench.mjs lo compara).
//
// Quien lee huesos o la boca del arma fuera del dibujo usa getWorldPosition o updateMatrixWorld, que siguen calculando la
// cadena completa: solo el recorrido de la escena (runScenePass) toma los atajos.

import * as THREE from 'three';

let _inScenePass = false;
/** Posando: los recorridos hacia abajo se quedan en los huesos del cuerpo (lo demás se calcula al leerlo). */
let _posing = false;
let _version = 0;
const _inv = new THREE.Matrix4();
const _move = new THREE.Matrix4();

/**
 * Marca el recorrido de matrices que hace el renderer: solo en él se toman los atajos. Una vez por escena.
 * @param {THREE.Scene} scene
 */
export function installAvatarMatrixPass(scene) {
  const update = scene.updateMatrixWorld;
  scene.updateMatrixWorld = function (force) {
    const before = _inScenePass;
    _inScenePass = true;
    try {
      update.call(this, force);
    } finally {
      _inScenePass = before;
    }
  };
}

/**
 * Matriz local y mundial de un nodo del soldado, solo si cambió su transformación o la de su padre.
 * @param {any} o nodo con rigNode
 */
function refresh(o) {
  const c = o.rigNode;
  const p = o.position;
  const q = o.quaternion;
  const s = o.scale;
  let changed = false;
  if (!o.matrixAutoUpdate) changed = true;
  else if (c.px !== p.x || c.py !== p.y || c.pz !== p.z || c.qx !== q.x || c.qy !== q.y || c.qz !== q.z || c.qw !== q.w || c.sx !== s.x || c.sy !== s.y || c.sz !== s.z) {
    c.px = p.x; c.py = p.y; c.pz = p.z;
    c.qx = q.x; c.qy = q.y; c.qz = q.z; c.qw = q.w;
    c.sx = s.x; c.sy = s.y; c.sz = s.z;
    o.matrix.compose(p, q, s);
    changed = true;
  }
  const parent = o.parent;
  // Sin padre o en la escena (que no se mueve) no hay nada que seguir; dentro de un avión o un vehículo, siempre de nuevo
  const pv = !parent || parent.isScene ? 0 : parent.rigNode ? parent.rigNode.version : NaN;
  if (changed || c.parentVersion !== pv || o.matrixWorldNeedsUpdate) {
    if (parent) o.matrixWorld.multiplyMatrices(parent.matrixWorld, o.matrix);
    else o.matrixWorld.copy(o.matrix);
    c.parentVersion = pv;
    c.version = ++_version;
    o.matrixWorldNeedsUpdate = false;
  }
}
/**
 * Skeleton.update de three para estos soldados: solo si hubo pose nueva, y sin multiplicar la última fila (0 0 0 1 en todos
 * los huesos) ni copiar cada matriz dos veces. Era la función más cara del dibujo con muchos soldados.
 */
function updateBones() {
  if (!this.userDirty) return;
  this.userDirty = false;
  const { bones, boneInverses, boneMatrices: out } = this;
  for (let i = 0, o = 0; i < bones.length; i++, o += 16) {
    const a = bones[i].matrixWorld.elements;
    const b = boneInverses[i].elements;
    const a0 = a[0], a1 = a[1], a2 = a[2], a4 = a[4], a5 = a[5], a6 = a[6], a8 = a[8], a9 = a[9], a10 = a[10];
    for (let c = 0; c < 16; c += 4) {
      const x = b[c], y = b[c + 1], z = b[c + 2];
      out[o + c] = a0 * x + a4 * y + a8 * z;
      out[o + c + 1] = a1 * x + a5 * y + a9 * z;
      out[o + c + 2] = a2 * x + a6 * y + a10 * z;
    }
    out[o + 12] += a[12];
    out[o + 13] += a[13];
    out[o + 14] += a[14];
    out[o + 15] = 1;
  }
  if (this.boneTexture !== null) this.boneTexture.needsUpdate = true;
}
function refreshUp(o) {
  const parent = o.parent;
  if (parent?.rigNode) refreshUp(parent);
  else if (parent && !parent.isScene) parent.updateWorldMatrix(true, false);
  refresh(o);
}
/** Huesos del cuerpo de aquí abajo, sin entrar en las manos (dedos y lo que sostienen). */
function refreshBody(o) {
  refresh(o);
  if (o.rigNode.hand) return;
  for (let i = 0; i < o.children.length; i++) if (o.children[i].rigNode) refreshBody(o.children[i]);
}
function rigUpdateMatrixWorld() {
  refresh(this);
  for (let i = 0; i < this.children.length; i++) {
    const c = this.children[i];
    if (!_posing) c.updateMatrixWorld(true);
    else if (this.rigNode.hand) c.updateMatrixWorld(true); // pedida la mano en concreto: con lo que sostiene
    else if (c.rigNode) refreshBody(c);
  }
}
function rigUpdateWorldMatrix(updateParents, updateChildren) {
  if (updateParents === true) refreshUp(this);
  else refresh(this);
  if (updateChildren !== true) return;
  if (_posing) refreshBody(this);
  else for (let i = 0; i < this.children.length; i++) this.children[i].updateWorldMatrix(false, true, true);
}
function makeRigNode(o) {
  if (o.rigNode) return;
  o.rigNode = { px: NaN, py: 0, pz: 0, qx: 0, qy: 0, qz: 0, qw: 0, sx: 0, sy: 0, sz: 0, parentVersion: -1, version: 0, hand: o.name === 'LeftHand' || o.name === 'RightHand' };
  o.updateMatrixWorld = rigUpdateMatrixWorld;
  o.updateWorldMatrix = rigUpdateWorldMatrix;
}

/** Los hijos que no se ven (las armas guardadas) no se recorren: al mostrarse se calculan en el siguiente recorrido. */
function skipHiddenChildren(o) {
  o.updateMatrixWorld = function () {
    this.updateMatrix();
    this.matrixWorld.multiplyMatrices(this.parent.matrixWorld, this.matrix);
    this.matrixWorldNeedsUpdate = false;
    for (let i = 0; i < this.children.length; i++) if (this.children[i].visible) this.children[i].updateMatrixWorld(true);
  };
  const up = Object.getPrototypeOf(o).updateWorldMatrix;
  o.updateWorldMatrix = function (updateParents, updateChildren) {
    up.call(this, updateParents, false, true);
    if (updateChildren === true) for (let i = 0; i < this.children.length; i++) if (this.children[i].visible) this.children[i].updateWorldMatrix(false, true, true);
  };
}

/**
 * @param {THREE.Object3D} root raíz del soldado
 * @param {THREE.Object3D} rig hijo de root con el cuerpo, sus huesos y lo que llevan en las manos y la espalda
 * @param {THREE.Object3D | null} [arsenal] grupo de la mano con todas sus armas (una visible)
 * @returns {{ pose: (apply: (dt: number) => void, dt: number, stride: number) => void }} pose: aplica una pose nueva (cada vez
 *   que se anima el esqueleto); stride: cada cuántos fotogramas se anima ahora (con 1 no se guarda nada para los intermedios)
 */
export function attachAvatarMatrices(root, rig, arsenal = null) {
  // El cuerpo entero: de la raíz a los huesos (lo que cuelga de ellos sigue con las funciones de three)
  makeRigNode(root);
  makeRigNode(rig);
  rig.traverse((o) => {
    if (/** @type {any} */ (o).isBone) for (let p = o; p && !(/** @type {any} */ (p).rigNode); p = /** @type {any} */ (p.parent)) makeRigNode(p);
  });
  if (arsenal) skipHiddenChildren(arsenal);
  const proto = root.updateMatrixWorld;
  const rigProto = rig.updateMatrixWorld;
  let stale = true;
  let everyFrame = true;
  /** @type {THREE.SkinnedMesh[] | null} */
  let skins = null;
  const rootAtPose = new THREE.Matrix4();
  /** Mallas visibles en la última pose y su matriz entonces. @type {Map<THREE.Object3D, THREE.Matrix4>} */
  const saved = new Map();
  const spare = [];
  let complete = false; // lo guardado es de la última pose

  function findSkins() {
    skins = [];
    rig.traverse((o) => {
      const mesh = /** @type {any} */ (o);
      if (!mesh.isSkinnedMesh || !mesh.skeleton) return;
      skins.push(mesh);
      const sk = mesh.skeleton;
      if (sk.userDirty !== undefined) return; // compartido con otra malla del mismo cuerpo
      sk.userDirty = true;
      sk.update = updateBones;
    });
  }

  /** Recorre lo visible. @param {THREE.Object3D} o @param {(m: THREE.Object3D) => boolean} fn @returns {boolean} false si fn para */
  function eachVisible(o, fn) {
    if (!o.visible) return true;
    const any = /** @type {any} */ (o);
    if ((any.isMesh || any.isSprite || any.isLine || any.isPoints) && !fn(o)) return false;
    for (let i = 0; i < o.children.length; i++) if (!eachVisible(o.children[i], fn)) return false;
    return true;
  }
  // (los huesos no cambian de visibilidad: de ellos solo interesa lo que llevan colgado)
  let holders = [];
  /** @type {THREE.Object3D[]} */
  const bones = [];
  rig.traverse((o) => { if (/** @type {any} */ (o).isBone) bones.push(o); });
  let hung = NaN;
  /**
   * Lo que cuelga de los huesos; solo se busca si algo se colgó o se quitó. De paso, los huesos sin nada que dibujar debajo
   * (dedos, cabeza, piernas: ~50) quedan con visible = false: three no entra en ellos al buscar qué dibujar, y la piel no lo
   * mira (la deforman igual).
   */
  function findHolders() {
    let n = skins.length;
    for (let i = 0; i < bones.length; i++) n = (Math.imul(n, 31) + bones[i].children.length) | 0;
    if (n === hung) return;
    hung = n;
    holders = [];
    for (const b of bones) for (const c of b.children) if (!(/** @type {any} */ (c).isBone)) holders.push(c);
    const carries = (o) => o.children.some((c) => !(/** @type {any} */ (c).isBone) || carries(c));
    for (const b of bones) b.visible = carries(b);
    for (const s of skins) holders.push(s);
  }

  const keep = (m) => {
    let at = saved.get(m);
    if (!at) saved.set(m, (at = spare.pop() ?? new THREE.Matrix4()));
    at.copy(m.matrixWorld);
    return true;
  };
  const known = (m) => saved.has(m);
  const moveWith = (m) => {
    m.matrixWorld.multiplyMatrices(_move, saved.get(m));
    return true;
  };

  rig.updateMatrixWorld = function (force) {
    // Recorrido completo: huesos, bindMatrixInverse y todo lo colgado, del mismo instante
    rigProto.call(this, force);
    if (!skins) findSkins();
    for (const s of skins) s.skeleton.userDirty = true;
    complete = false;
  };

  root.updateMatrixWorld = function (force) {
    if (!_inScenePass) {
      stale = true;
      proto.call(this, force);
      return;
    }
    refresh(this);
    if (!this.visible) return;
    for (let i = 0; i < this.children.length; i++) {
      const c = this.children[i];
      if (c !== rig && c.visible) c.updateMatrixWorld(true); // placa de nombre, paracaídas, escudo
    }
    if (!stale && complete) {
      // ¿Se ve algo que no estaba en la última pose (otra arma, el botiquín)? Entonces, completo
      let same = true;
      for (let i = 0; i < holders.length && same; i++) same = eachVisible(holders[i], known);
      // Y si el esqueleto de esa pose aún no se subió (no se dibujó), también: sus huesos han podido moverse
      for (let i = 0; i < skins.length && same; i++) same = !skins[i].visible || skins[i].skeleton.userDirty === false;
      if (same) {
        _move.multiplyMatrices(this.matrixWorld, _inv.copy(rootAtPose).invert());
        for (let i = 0; i < holders.length; i++) eachVisible(holders[i], moveWith);
        return;
      }
    }
    rig.updateMatrixWorld(true);
    stale = false;
    rootAtPose.copy(this.matrixWorld);
    findHolders();
    if (everyFrame) return;
    for (const at of saved.values()) spare.push(at);
    saved.clear();
    for (let i = 0; i < holders.length; i++) eachVisible(holders[i], keep);
    complete = true;
  };

  return {
    pose(apply, dt, stride) {
      stale = true;
      everyFrame = stride <= 1;
      _posing = true;
      try {
        apply(dt);
      } finally {
        _posing = false;
      }
    }
  };
}
