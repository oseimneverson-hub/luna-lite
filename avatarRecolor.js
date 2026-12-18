// avatarRecolor.js
// Swaps Celestia's textures for recoloured versions when she loads, plus an
// optional colour-tint tool for quick experiments.
//
// 1) TEXTURE SWAPS (the main recolour)
//    Recoloured PNGs live in client/models/celestia_tex/. Any texture on her whose
//    name matches a key below is replaced with that file, in every slot it's used
//    in (main colour, shade colour, glow, ...). To go back to her original look,
//    just empty this list.
// Luna Lite: the skin/eye texture swaps are already baked into Luna_Lite.vrm,
// so nothing is swapped at runtime here. Part tints below still apply.
const TEXTURE_SWAPS = {};

// Old uniform only: its recoloured texture had the necktie made transparent, which
// needs "alpha test" turned on. Does nothing while the Selestia_costume swap is off.
const REMOVE_NECKTIE = true;

// Shape tweaks (these move the mesh instead of cutting it, so trims and cuffs survive).
// Try them live in the console, then copy the numbers you like here:
//   lowerStockings(8)   – slide the stocking tops (with their cuffs) down 8 cm
//   shortenSkirt(4)     – raise the skirt hem 4 cm
//   use 0 to put either back to the original
const STOCKING_LOWER_CM = 6;
const SKIRT_SHORTEN_CM  = 3;
// Evermore outfit: these targeted the old uniform (costume_stocking / costume_main),
// so they're switched off (null) until we know the new part names. Type avatarParts()
// in the console, then set a pattern here, e.g. /skirt/i.
const STOCKING_PART = null;   // was /costume_stocking/i
const SKIRT_PART    = null;   // was /costume_main/i
const STOCKING_ZONE = 0.20;   // metres at the top of the stocking that get squashed down
const SKIRT_ZONE    = 0.22;   // metres at the bottom of the outfit that get squashed up

// 2) TINT RULES (optional, for quick experiments)
//    Multiplies a colour over any material whose name matches. Empty by default
//    now that the textures do the recolouring. Example:
//    { name: 'outfit', match: /costume/i, tint: 0xd0c0ff },
const RULES = [];

// 3) PART TINTS (Evermore outfit accessories)
//    Tints outfit pieces by part name (see avatarParts()). Each piece gets its own copy of its
//    materials, so other pieces sharing a material aren't affected. "only" limits a rule to
//    materials whose name matches (e.g. just the metal); "skip" leaves matching ones alone.
//    A tint multiplies over the texture (and any glow), so it works best on white/light areas.
//    Pieces found so far:  bag = white purse + its chain strap (the black fur nearby is her tail),  poach = chest pendant (hidden),
//                          shoebag = flower charm on the leg garter,  socks, sweater, boots.
//    Two kinds of rule:
//      tint: 0x...  multiplies a colour over the texture – for white / light areas
//      lift: 0x...  turns a black texture into that colour, keeping its highlights
//      paint: 0x... replaces the material's own colour setting – for pieces that are dark because
//                   the material itself is set to black (like the purse fur), not the texture
//    Try colours live in the console, then copy the ones you like here:
//      tintPart('shoebag', '#7b3fc4', 'flower')  – tint a piece (optionally only one material)
//      paintPart('bag', '#2a3a7a', 'fur')        – paint a piece's material colour
//      liftPart('bag', '#1f2a5a', 'fur')         – lift a dark texture to a colour
//      resetPart('bag')                          – put a piece back to its original colours
const PART_TINTS = [
  { label: 'chain → gold',           part: 'bag',     only: /metal/i,  tint: 0xd9a93a },
  { label: 'purse → navy',           part: 'bag',     only: /fur/i,    tint: 0x2a3a7a },   // 'fur black' is actually the white purse
  { label: 'leg flowers → purple',   part: 'shoebag', only: /flower/i, tint: 0x7b3fc4 },
  { label: 'anklet band → brown',    part: 'RETARGETED__shoebagbaked_1',  tint: 0x6b4226 },   // after the flowers rule, so it wins
  { label: 'sweater → light grey',   part: 'sweater',                  tint: 0xc4c4c4 },   // socks stay their original white
  { label: 'boots → soft black',     part: 'boots',   only: /shoes/i,  paint: 0x5a5a5a },
];

import * as THREE from 'three';

const TEXTURE_SLOTS = [
  'map', 'shadeMultiplyTexture', 'emissiveMap', 'matcapTexture',
  'rimMultiplyTexture', 'shadingShiftTexture',
];

function swapKeyFor(texture) {
  const name = (texture?.name || texture?.source?.data?.name || '').toLowerCase();
  // Longest key first, so 'Selestia_face_mask_2' wins over 'Selestia_face'
  const keys = Object.keys(TEXTURE_SWAPS).sort((a, b) => b.length - a.length);
  return keys.find(k => name === k.toLowerCase()) ||
         keys.find(k => name.includes(k.toLowerCase())) || null;
}

export function recolorAvatar(vrm) {
  const materials = new Map();
  vrm.scene.traverse(obj => {
    if (!obj.isMesh) return;
    for (const mat of [].concat(obj.material)) {
      if (!mat || materials.has(mat)) continue;
      materials.set(mat, {
        color: mat.color?.clone(),
        shade: mat.shadeColorFactor?.clone(),
        rule: RULES.find(r => r.match.test(mat.name)) || null,
      });
    }
  });

  // --- Texture swaps ---
  const loader = new THREE.TextureLoader();
  const loaded = new Map();   // file -> Promise<Texture>
  const found = [];
  let swapped = 0;

  for (const mat of materials.keys()) {
    for (const slot of TEXTURE_SLOTS) {
      const oldTex = mat[slot];
      if (!oldTex || !oldTex.isTexture) continue;
      found.push({ material: mat.name, slot, texture: oldTex.name || '(no name)' });
      const key = swapKeyFor(oldTex);
      if (!key) continue;
      const file = TEXTURE_SWAPS[key];
      if (!loaded.has(file)) loaded.set(file, loader.loadAsync(file));
      swapped++;
      loaded.get(file).then(src => {
        const tex = src.clone();          // own copy so each slot keeps its own settings
        tex.flipY = oldTex.flipY;
        tex.colorSpace = oldTex.colorSpace;
        tex.wrapS = oldTex.wrapS; tex.wrapT = oldTex.wrapT;
        tex.magFilter = oldTex.magFilter; tex.minFilter = oldTex.minFilter;
        tex.anisotropy = oldTex.anisotropy;
        tex.channel = oldTex.channel;
        tex.offset.copy(oldTex.offset); tex.repeat.copy(oldTex.repeat);
        tex.needsUpdate = true;
        mat[slot] = tex;
        if (REMOVE_NECKTIE && key === 'Selestia_costume' && slot === 'map') {
          mat.alphaTest = 0.5;       // fully transparent pixels are not drawn
        }
        mat.needsUpdate = true;
      }).catch(err => console.error('🎨 Could not load', file, err));
    }
  }

  if (swapped === 0) {
    console.warn('🎨 No textures matched TEXTURE_SWAPS. Texture names found on her:');
    console.table(found);
  } else {
    console.log(`🎨 Recolour: swapping ${swapped} texture slot(s)`);
  }

  // --- Tint rules ---
  function apply() {
    for (const [mat, info] of materials) {
      if (info.color) mat.color.copy(info.color);
      if (info.shade) mat.shadeColorFactor.copy(info.shade);
      if (!info.rule) continue;
      const tint = new THREE.Color(info.rule.tint);
      if (info.color) mat.color.multiply(tint);
      if (info.shade) mat.shadeColorFactor.multiply(tint);
    }
  }
  apply();

  const api = {
    rules: RULES,
    textures: () => console.table(found),
    list() {
      console.table([...materials].map(([mat, info]) => ({
        material: mat.name, rule: info.rule?.name || '(none)',
      })));
    },
    set(ruleName, tint) {
      const rule = RULES.find(r => r.name === ruleName);
      if (!rule) return console.warn('No rule called', ruleName);
      rule.tint = tint; apply();
    },
    reset() { RULES.length = 0; for (const info of materials.values()) info.rule = null; apply(); },
    apply,
  };
  window.recolor = api;

  // --- Part tints ---
  const tintedParts = new Map();   // mesh -> its original material(s)
  const TINT_FIELDS = ['color', 'shadeColorFactor', 'emissive', 'matcapFactor', 'parametricRimColorFactor'];
  const exactName = name => { const low = String(name).toLowerCase(); return n => String(n).toLowerCase() === low; };
  const partsNamed = name => {
    const is = exactName(name), out = [];
    vrm.scene.traverse(o => { if (o.isMesh && (is(o.name) || is(o.parent?.name ?? ''))) out.push(o); });
    return out;
  };
  // Give a mesh its own copies of its materials (once), remembering their starting colours
  const ownMaterials = mesh => {
    if (tintedParts.has(mesh)) return;
    const orig = mesh.material;
    tintedParts.set(mesh, orig);
    const copyOne = m => {
      if (!m) return m;
      const c = m.clone();
      c.userData.tintBase = {};
      for (const f of TINT_FIELDS) if (c[f]?.isColor) c.userData.tintBase[f] = c[f].clone();
      return c;
    };
    mesh.material = Array.isArray(orig) ? orig.map(copyOne) : copyOne(orig);
  };
  function tintParts(name, colour, { only = null, skip = null } = {}) {
    const tint = new THREE.Color(colour);
    let count = 0;
    for (const mesh of partsNamed(name)) {
      ownMaterials(mesh);
      for (const m of [].concat(mesh.material)) {
        if (!m?.userData.tintBase) continue;
        if (only && !only.test(m.name)) continue;
        if (skip && skip.test(m.name)) continue;
        for (const [f, base] of Object.entries(m.userData.tintBase)) m[f].copy(base).multiply(tint);
        m.needsUpdate = true;
        count++;
      }
    }
    return count;
  }
  // Lift: rebuild a material's texture so black becomes `colour` and lighter pixels fade toward white
  const liftedTextures = new Map();   // "uuid|hex" -> texture
  function liftTexture(oldTex, colour) {
    const hex = new THREE.Color(colour).getHexString();   // sRGB hex
    const key = oldTex.uuid + '|' + hex;
    if (liftedTextures.has(key)) return liftedTextures.get(key);
    const img = oldTex.image;
    const canvas = document.createElement('canvas');
    canvas.width = img.width; canvas.height = img.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height), px = data.data;
    const base = [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16));
    for (let i = 0; i < px.length; i += 4) {
      const L = (0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]) / 255;
      for (let c = 0; c < 3; c++) px[i + c] = base[c] + (255 - base[c]) * L;
    }
    ctx.putImageData(data, 0, 0);
    const tex = new THREE.CanvasTexture(canvas);
    tex.flipY = oldTex.flipY; tex.colorSpace = oldTex.colorSpace;
    tex.wrapS = oldTex.wrapS; tex.wrapT = oldTex.wrapT;
    tex.magFilter = oldTex.magFilter; tex.minFilter = oldTex.minFilter;
    tex.anisotropy = oldTex.anisotropy; tex.channel = oldTex.channel;
    tex.offset.copy(oldTex.offset); tex.repeat.copy(oldTex.repeat);
    tex.needsUpdate = true;
    liftedTextures.set(key, tex);
    return tex;
  }
  function liftParts(name, colour, { only = null, skip = null } = {}) {
    let count = 0;
    for (const mesh of partsNamed(name)) {
      ownMaterials(mesh);
      for (const m of [].concat(mesh.material)) {
        if (!m?.userData.tintBase) continue;
        if (only && !only.test(m.name)) continue;
        if (skip && skip.test(m.name)) continue;
        if (!m.userData.liftBase) m.userData.liftBase = { map: m.map, shade: m.shadeMultiplyTexture };
        const src = m.userData.liftBase.map;
        if (!src?.image) continue;
        try {
          const tex = liftTexture(src, colour);
          m.map = tex;
          if (m.userData.liftBase.shade === src) m.shadeMultiplyTexture = tex;
          m.needsUpdate = true;
          count++;
        } catch (err) { console.warn('🎨 Could not lift texture on', m.name, err); }
      }
    }
    return count;
  }
  const materialFilter = materialName => materialName
    ? { test: n => String(n).toLowerCase().includes(String(materialName).toLowerCase()) } : null;
  window.liftPart = (name, colour, materialName) => {
    const n = liftParts(name, colour, { only: materialFilter(materialName) });
    console.log(n ? `🎨 Lifted '${name}' (${n} material(s))` : `🎨 Nothing lifted for '${name}' — check the names with avatarParts()`);
  };

  // Paint: set the material's lit colour to `colour` and its shade to a darker version
  function paintParts(name, colour, { only = null, skip = null } = {}) {
    const lit = new THREE.Color(colour), shade = lit.clone().multiplyScalar(0.5);
    let count = 0;
    for (const mesh of partsNamed(name)) {
      ownMaterials(mesh);
      for (const m of [].concat(mesh.material)) {
        if (!m?.userData.tintBase) continue;
        if (only && !only.test(m.name)) continue;
        if (skip && skip.test(m.name)) continue;
        m.color?.copy(lit);
        m.shadeColorFactor?.copy(shade);
        m.needsUpdate = true;
        count++;
      }
    }
    return count;
  }
  window.paintPart = (name, colour, materialName) => {
    const n = paintParts(name, colour, { only: materialFilter(materialName) });
    console.log(n ? `🎨 Painted '${name}' (${n} material(s))` : `🎨 Nothing painted for '${name}' — check the names with avatarParts()`);
  };

  window.tintPart = (name, colour, materialName) => {
    const n = tintParts(name, colour, { only: materialFilter(materialName) });
    console.log(n ? `🎨 Tinted '${name}' (${n} material(s))` : `🎨 Nothing tinted for '${name}' — check the name with avatarParts()`);
  };
  window.resetPart = name => {
    let n = 0;
    for (const mesh of partsNamed(name)) {
      if (tintedParts.has(mesh)) { mesh.material = tintedParts.get(mesh); tintedParts.delete(mesh); n++; }
    }
    console.log(`🎨 Reset '${name}' (${n} piece(s))`);
  };

  for (const t of PART_TINTS) {
    const opts = { only: t.only || null, skip: t.skip || null };
    let n = 0;   // a rule can combine paint + lift (e.g. black texture on a black-set material)
    if (t.paint !== undefined) n = Math.max(n, paintParts(t.part, t.paint, opts));
    if (t.lift  !== undefined) n = Math.max(n, liftParts(t.part, t.lift, opts));
    if (t.tint  !== undefined) n = Math.max(n, tintParts(t.part, t.tint, opts));
    console.log(n ? `🎨 ${t.label}: ${n} material(s)` : `🎨 ${t.label}: nothing matched`);
  }

  // --- Shape tweaks ---
  const findParts = re => { const out = []; if (!re) return out; vrm.scene.traverse(o => { if (o.isMesh && re.test(o.name)) out.push(o); }); return out; };
  const prep = meshes => meshes.map(mesh => {
    const pos = mesh.geometry.attributes.position;
    const orig = pos.array.slice();
    let minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < pos.count; i++) { const y = orig[i * 3 + 1]; minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
    return { mesh, pos, orig, minY, maxY };
  });
  const stockings = prep(findParts(STOCKING_PART));
  const skirts = prep(findParts(SKIRT_PART));

  // Squash the top zone of the stockings downward: the cuff moves down, nothing is removed
  window.lowerStockings = (cm) => {
    const drop = Math.min(cm / 100, STOCKING_ZONE * 0.8);
    for (const p of stockings) {
      const k = p.maxY - STOCKING_ZONE, scale = (STOCKING_ZONE - drop) / STOCKING_ZONE;
      for (let i = 0; i < p.pos.count; i++) {
        const y = p.orig[i * 3 + 1];
        p.pos.array[i * 3 + 1] = y > k ? k + (y - k) * scale : y;
      }
      p.pos.needsUpdate = true;
    }
    console.log(`🧦 Stockings lowered ${cm} cm (${stockings.length} part(s))`);
  };

  // Squash the bottom zone of the outfit upward: the hem rises, its trim is kept
  window.shortenSkirt = (cm) => {
    const lift = Math.min(cm / 100, SKIRT_ZONE * 0.8);
    for (const p of skirts) {
      const k = p.minY + SKIRT_ZONE, scale = (SKIRT_ZONE - lift) / SKIRT_ZONE;
      for (let i = 0; i < p.pos.count; i++) {
        const y = p.orig[i * 3 + 1];
        p.pos.array[i * 3 + 1] = y < k ? k - (k - y) * scale : y;
      }
      p.pos.needsUpdate = true;
    }
    console.log(`👗 Skirt shortened ${cm} cm (${skirts.length} part(s))`);
  };

  if (stockings.length) window.lowerStockings(STOCKING_LOWER_CM);
  else if (STOCKING_PART) console.warn('🧦 No stocking part found');
  else console.log('🧦 Stocking tweak off (no part set)');
  if (skirts.length) window.shortenSkirt(SKIRT_SHORTEN_CM);
  else if (SKIRT_PART) console.warn('👗 No skirt part found');
  else console.log('👗 Skirt tweak off (no part set)');

  return api;
}
