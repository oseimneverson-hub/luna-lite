// kemonoAttachment.js
// Loads the "Kemono Ears + Tail" FBX and makes it follow the VRM's head and hips.
//
// How it works: the FBX comes with its own little skeleton (Hips -> Tail bones,
// Head -> Ear bones). Every frame we move that skeleton's Head and Hips bones to
// match the avatar's head and hips, so the ears and tail ride along with her.
// Because the ear and tail bones are real bones, we can also animate them in
// code (the tail gets a gentle sway below; ear twitches can be added later).
//
// Live tuning: open the browser console and change values on window.kemono.config,
// e.g.  kemono.config.earOffset.y = 0.03   — changes show up immediately.
// When you like the result, copy the numbers into DEFAULT_CONFIG below.
// Tips and sheen too, e.g.  kemono.config.tailTipStart = 0.4   or   kemono.config.sheenStrength = 0.7

import * as THREE from 'three';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';

const DEFAULT_CONFIG = {
  fbxPath:     './models/ears/Kemono.fbx',
  earTexture:  './models/ears/Tex.png',
  tailTexture: './models/ears/Tex.png',    // ears and tail share one texture (Tail.png isn't the tail's texture)

  showEars: true,
  showTail: false,   // hidden: it clashed with the dragon ponytail (set true to bring it back)

  // Position offsets in metres, relative to her head / hips (x = side, y = up, z = forward)
  earOffset:  { x: 0, y: -0.04, z: 0 },   // lowered to sit on the dragon ponytail hair
  tailOffset: { x: 0, y: 0, z: 0 },

  // Size multipliers (1 = original size made for the Maiya avatar)
  earScale:  0.95,
  tailScale: 1.0,

  // Colour tint multiplied over the texture (0xffffff = no tint)
  earTint:  0xffffff,
  tailTint: 0xffffff,

  // Tail sway: amount in radians (0 = off) and speed
  tailSwayAmount: 0.12,
  tailSwaySpeed:  1.6,

  // Coloured tips: the fur fades into this colour toward the tail end / ear tips.
  // tipStart = how far along the fade begins (0 = at the root, 1 = only the very tip).
  // tipStrength = how strongly the tip colour covers the fur (0 = off, 1 = full).
  tailTipColor:    0x5c0f16,   // dark red, echoing her eyes
  tailTipStart:    0.55,
  tailTipStrength: 1.0,
  earTipColor:     0x5c0f16,
  earTipStart:     0.6,
  earTipStrength:  1.0,

  // Sheen: a soft glow along the edges as the fur turns, like light catching glossy fur.
  // sheenPower: higher = thinner edge line, lower = wider glow. sheenStrength 0 = off.
  sheenColor:    0x9c9cac,
  sheenStrength: 0.45,
  sheenPower:    3.0,
};

// Adds the coloured-tip fade and edge sheen to a toon material, driven by `u` (shader uniforms)
function addFurShader(material, u) {
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, u);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float tipFactor;\nvarying float vTip;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvTip = tipFactor;');
    const outInc = shader.fragmentShader.includes('#include <opaque_fragment>')
      ? '#include <opaque_fragment>' : '#include <output_fragment>';
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
varying float vTip;
uniform vec3 tipColor; uniform float tipStart; uniform float tipStrength;
uniform vec3 sheenColor; uniform float sheenStrength; uniform float sheenPower;`)
      .replace('#include <map_fragment>', `#include <map_fragment>
diffuseColor.rgb = mix(diffuseColor.rgb, tipColor, smoothstep(tipStart, 1.0, vTip) * tipStrength);`)
      .replace(outInc, `{
  float facing = clamp(dot(normalize(normal), normalize(vViewPosition)), 0.0, 1.0);
  outgoingLight += sheenColor * pow(1.0 - facing, sheenPower) * sheenStrength;
}
${outInc}`);
  };
  material.customProgramCacheKey = () => 'kemono-fur';
  material.needsUpdate = true;
}

// Gives each vertex a 0..1 value: 0 near `rootBoneName`, 1 at the part of the mesh farthest from it
function addTipFactor(mesh, rootBoneName) {
  const geo = mesh.geometry, pos = geo.attributes.position;
  const bones = mesh.skeleton.bones;
  let idx = bones.findIndex(b => b.name === rootBoneName);
  const root = new THREE.Vector3();
  if (idx >= 0) root.setFromMatrixPosition(mesh.skeleton.boneInverses[idx].clone().invert());
  const v = new THREE.Vector3(), dist = new Float32Array(pos.count);
  let minD = Infinity, maxD = 0;
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i).applyMatrix4(mesh.bindMatrix);
    // Without the root bone, fall back to height (ears point up)
    const d = idx >= 0 ? v.distanceTo(root) : v.y;
    dist[i] = d; minD = Math.min(minD, d); maxD = Math.max(maxD, d);
  }
  const range = Math.max(maxD - minD, 1e-6);
  for (let i = 0; i < pos.count; i++) dist[i] = (dist[i] - minD) / range;
  geo.setAttribute('tipFactor', new THREE.BufferAttribute(dist, 1));
  if (idx < 0) console.warn(`🐺 Kemono: no '${rootBoneName}' bone on ${mesh.name}, using height for the tip fade`);
}

export async function attachKemono(vrm, scene, userConfig = {}) {
  const config = { ...DEFAULT_CONFIG, ...userConfig };

  // --- Load the FBX ---
  const loader = new FBXLoader();
  // The FBX points at a texture file that isn't included; we apply our own below.
  loader.manager.setURLModifier(url =>
    url.includes('Maya_Material') ? config.earTexture : url
  );
  const fbx = await loader.loadAsync(config.fbxPath);
  scene.add(fbx);

  // --- Find the pieces ---
  // (a bone is also called "Tail", so look specifically for the meshes)
  const findMesh = name => {
    let found = null;
    fbx.traverse(o => { if (!found && o.isSkinnedMesh && o.name === name) found = o; });
    return found;
  };
  const earsMesh = findMesh('Ears');
  const tailMesh = findMesh('Tail');
  const armature = fbx.getObjectByName('Armature');
  const kHips = armature?.children.find(o => o.isBone && o.name === 'Hips');
  const kHead = kHips?.children.find(o => o.isBone && o.name === 'Head');

  const vHead = vrm.humanoid.getRawBoneNode('head');
  const vHips = vrm.humanoid.getRawBoneNode('hips');

  if (!earsMesh || !tailMesh || !kHips || !kHead || !vHead || !vHips) {
    console.warn('🐺 Kemono: could not find expected parts, skipping.', {
      earsMesh: !!earsMesh, tailMesh: !!tailMesh, kHips: !!kHips, kHead: !!kHead,
      vHead: !!vHead, vHips: !!vHips,
    });
    return null;
  }

  // --- Materials: cel-shaded look to sit alongside her toon shading ---
  const texLoader = new THREE.TextureLoader();
  const makeMaterial = (url, tint) => {
    const map = texLoader.load(url);
    map.colorSpace = THREE.SRGBColorSpace;
    return new THREE.MeshToonMaterial({ map, color: tint });
  };
  earsMesh.material = makeMaterial(config.earTexture, config.earTint);
  tailMesh.material = makeMaterial(config.tailTexture, config.tailTint);

  for (const mesh of [earsMesh, tailMesh]) {
    mesh.frustumCulled = false;   // skinned meshes can vanish at screen edges otherwise
    mesh.castShadow = true;
  }

  // --- Coloured tips + glossy edge sheen ---
  const furUniforms = () => ({
    tipColor: { value: new THREE.Color() }, tipStart: { value: 0 }, tipStrength: { value: 0 },
    sheenColor: { value: new THREE.Color() }, sheenStrength: { value: 0 }, sheenPower: { value: 3 },
  });
  const tailFur = furUniforms(), earFur = furUniforms();
  const tailRoot = tailMesh.skeleton.bones.find(b => b.name === 'Tail')?.name
                ?? tailMesh.skeleton.bones.find(b => /^Tail\d*$/.test(b.name))?.name ?? 'Tail';
  addTipFactor(tailMesh, tailRoot);
  addTipFactor(earsMesh, 'Head');
  addFurShader(tailMesh.material, tailFur);
  addFurShader(earsMesh.material, earFur);
  const syncFur = () => {
    tailFur.tipColor.value.set(config.tailTipColor);
    tailFur.tipStart.value = config.tailTipStart;
    tailFur.tipStrength.value = config.tailTipStrength;
    earFur.tipColor.value.set(config.earTipColor);
    earFur.tipStart.value = config.earTipStart;
    earFur.tipStrength.value = config.earTipStrength;
    for (const u of [tailFur, earFur]) {
      u.sheenColor.value.set(config.sheenColor);
      u.sheenStrength.value = config.sheenStrength;
      u.sheenPower.value = config.sheenPower;
    }
  };
  syncFur();

  // --- Let Head and Hips move independently, directly in world space ---
  fbx.updateMatrixWorld(true);
  fbx.attach(kHead);              // keeps its world position while re-parenting
  fbx.attach(kHips);              // move Hips to the top level too, so its position is in world space

  // --- Work out how each bone is rotated relative to hers, in the rest pose ---
  vrm.scene.updateMatrixWorld(true);
  const restOffset = (vBone, kBone) => {
    const vq = vBone.getWorldQuaternion(new THREE.Quaternion());
    const kq = kBone.getWorldQuaternion(new THREE.Quaternion());
    return vq.invert().multiply(kq);
  };
  const headRel = restOffset(vHead, kHead);
  const hipsRel = restOffset(vHips, kHips);

  // --- Tail bones (for sway) ---
  const tailBones = tailMesh.skeleton.bones
    .filter(b => /^Tail\d*$/.test(b.name))
    .map(b => ({ bone: b, rest: b.quaternion.clone() }));

  // --- Per-frame follow ---
  const tmpPos = new THREE.Vector3();
  const tmpQuat = new THREE.Quaternion();
  const tmpOffset = new THREE.Vector3();
  const swayQuat = new THREE.Quaternion();
  const upAxis = new THREE.Vector3(0, 1, 0);
  let time = 0;

  const follow = (vBone, kBone, rel, offset, scale) => {
    vBone.getWorldPosition(tmpPos);
    vBone.getWorldQuaternion(tmpQuat);
    tmpOffset.set(offset.x, offset.y, offset.z).applyQuaternion(tmpQuat);
    kBone.position.copy(tmpPos).add(tmpOffset);
    kBone.quaternion.copy(tmpQuat).multiply(rel);
    kBone.scale.setScalar(scale);
  };

  function update(deltaTime = 0) {
    time += deltaTime;
    syncFur();   // picks up live changes to the tip / sheen settings
    earsMesh.visible = config.showEars;
    tailMesh.visible = config.showTail;

    follow(vHead, kHead, headRel, config.earOffset, config.earScale);
    follow(vHips, kHips, hipsRel, config.tailOffset, config.tailScale);

    // Gentle side-to-side tail sway, rippling down the tail
    tailBones.forEach(({ bone, rest }, i) => {
      const angle = config.tailSwayAmount *
        Math.sin(time * config.tailSwaySpeed - i * 0.45) * (i === 0 ? 1 : 0.5);
      swayQuat.setFromAxisAngle(upAxis, angle);
      bone.quaternion.copy(swayQuat).multiply(rest);
    });

    fbx.updateMatrixWorld(true);
  }

  // Apply the colour tints live if they're changed in the console
  const setTint = () => {
    earsMesh.material.color.set(config.earTint);
    tailMesh.material.color.set(config.tailTint);
  };

  update(0);
  console.log('🐺 Kemono ears + tail attached');
  const api = { config, update, setTint, object: fbx };
  window.kemono = api;
  return api;
}
