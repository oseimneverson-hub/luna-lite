// Luna Lite: Luna on the iPad, fully on-device.
// Avatar + your own AnimationManager/AudioManager, a local brain (brain.js),
// and the iPad's built-in voices for speech (proper lip-synced voice comes later).
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm';
import { AnimationManager } from './animationManager.js';
import { AudioManager } from './audioManager.js';
import { recolorAvatar } from './avatarRecolor.js';
// Ears and idle code load on demand, so a missing file can't freeze the whole page.
const loadExtrasCode = () => Promise.all([import('./kemonoAttachment.js'), import('./loadMixamoAnimation.js')]);
import { MODELS, DEFAULT_MODEL, VERSION } from './config.js';
import { splitEmotion } from './persona.js';
import * as brain from './brain.js';
import * as eyes from './eyes.js';
import * as voice from './voice.js';

const $ = (id) => document.getElementById(id);
const store = {
  get(k, d) { try { const v = localStorage.getItem('lunaLite.' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('lunaLite.' + k, JSON.stringify(v)); } catch {} },
};

// ---------- 3D scene ----------
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
$('stage').appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(30, window.innerWidth / window.innerHeight, 0.1, 20);
camera.position.set(0, 1.35, 1.6);
scene.add(new THREE.AmbientLight(0xffffff, 1.6));
const sun = new THREE.DirectionalLight(0xffffff, 1.8);
sun.position.set(1, 2, 2);
scene.add(sun);

let vrm = null, anim = null, audioMgr = null, kemono = null, mixer = null;
let lookTarget = new THREE.Vector3(0, 1.3, 0);

function frameCamera() {
  const portrait = window.innerHeight > window.innerWidth;
  const head = vrm?.humanoid?.getNormalizedBoneNode('head');
  const y = head ? head.getWorldPosition(new THREE.Vector3()).y : 1.4;
  // Portrait: more of her body; landscape: head and shoulders.
  const dist = portrait ? 2.4 : 1.5;
  const lookY = portrait ? y - 0.35 : y - 0.12;
  camera.position.set(0, lookY + 0.05, dist);
  lookTarget.set(0, lookY, 0);
  camera.lookAt(lookTarget);
}

window.addEventListener('resize', () => {
  renderer.setSize(window.innerWidth, window.innerHeight);
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  frameCamera();
});

// ---------- Shared audio (one context + one <audio>, unlocked by a tap) ----------
// iPad Safari only plays sound that a tap has "unlocked", so all of Luna's clips go
// through one audio element that the first tap unlocks.
const SILENT_WAV = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=';
let sharedCtx = null, sharedEl = null, sharedAnalyser = null, plainEl = null;
function unlockAudio() {
  try {
    // Play like a media app: without this, iPad Safari mutes web audio when Silent Mode is on.
    if (navigator.audioSession && navigator.audioSession.type !== 'playback') navigator.audioSession.type = 'playback';
  } catch {}
  try {
    // A second, plain audio element (not routed through Web Audio) as a backup: the camera
    // can interrupt iPad's Web Audio, which would otherwise make her silent.
    if (!plainEl) {
      plainEl = new Audio();
      plainEl.playsInline = true;
      plainEl.style.display = 'none';
      document.body.appendChild(plainEl);
      plainEl.src = SILENT_WAV;
      plainEl.play().catch(() => {});
    }
    if (!sharedCtx) {
      sharedCtx = new (window.AudioContext || window.webkitAudioContext)();
      sharedEl = new Audio();
      sharedEl.playsInline = true;
      sharedEl.style.display = 'none';
      document.body.appendChild(sharedEl);
      const src = sharedCtx.createMediaElementSource(sharedEl);
      sharedAnalyser = sharedCtx.createAnalyser();
      sharedAnalyser.fftSize = 2048;
      src.connect(sharedAnalyser);
      sharedAnalyser.connect(sharedCtx.destination);
    }
    sharedCtx.resume();
    if (sharedEl.paused && !sharedEl.src.startsWith('blob:')) { sharedEl.src = SILENT_WAV; sharedEl.play().catch(() => {}); }
  } catch (err) { console.warn('Audio unlock failed', err); }
}
// Your AudioManager, but reusing the shared (unlocked) audio instead of making a new one per clip.
class LiteAudioManager extends AudioManager {
  async setupAudio(url) {
    unlockAudio();
    this.audioElement = sharedEl;
    this.audioContext = sharedCtx;
    this.analyser = sharedAnalyser;
    this.timeDomainData = new Uint8Array(sharedAnalyser.fftSize);
    this.freqData = new Uint8Array(sharedAnalyser.frequencyBinCount);
    await new Promise((res, rej) => {
      sharedEl.oncanplaythrough = res;
      sharedEl.onerror = () => rej(new Error('Audio clip failed to load'));
      sharedEl.src = url;
      sharedEl.load();
    });
  }
}

// Same parts the PC loader hides (halo, headband, old uniform leftovers, pendant).
const HIDE_PARTS = [
  /halo/i, /head.?band|hair.?band|katyusha|headdress|カチューシャ/i, /hair_acc/i,
  /^costume_(glove|main|shoes|stocking)(_\d+)?$/i, /^poach$/i,
];

// Her ears (Kemono.fbx + Tex.png) and idle animation (Idle.fbx), same files the PC uses.
// Like the avatar, they're picked from the Files app once and kept on the iPad only.
async function attachExtras() {
  let attachKemono, loadMixamoAnimation;
  try {
    [{ attachKemono }, { loadMixamoAnimation }] = await loadExtrasCode();
  } catch (err) { console.warn('Ears/idle code missing', err); setStatus('Ears and idle files are missing on GitHub: upload kemonoAttachment.js, loadMixamoAnimation.js and mixamoVRMRigMap.js.'); return; }
  const [earsFbx, earsTex, idleFbx] = await Promise.all(['ears_fbx', 'ears_tex', 'idle_fbx'].map((k) => idbGet(k).catch(() => null)));
  if (kemono?.object) { scene.remove(kemono.object); kemono = null; }
  if (earsFbx && earsTex) {
    try {
      const tex = URL.createObjectURL(earsTex);
      kemono = await attachKemono(vrm, scene, { fbxPath: URL.createObjectURL(earsFbx), earTexture: tex, tailTexture: tex });
    } catch (err) { console.warn('Ears skipped', err); }
  }
  mixer = null;
  anim.setMixamoPlaying(false);
  if (idleFbx) {
    try {
      const clip = await loadMixamoAnimation(URL.createObjectURL(idleFbx), vrm, { stripRootMotion: true, clipName: 'idle' });
      mixer = new THREE.AnimationMixer(vrm.scene);
      const idle = mixer.clipAction(clip);
      idle.setLoop(THREE.LoopRepeat);
      idle.play();
      anim.setMixamoPlaying(true);   // the idle animation owns her arms and body, like on the PC
    } catch (err) { console.warn('Idle animation skipped', err); }
  }
}

async function loadAvatar(url) {
  const loader = new GLTFLoader();
  loader.register((p) => new VRMLoaderPlugin(p));
  setStatus('Loading Luna\u2019s avatar\u2026');
  const gltf = await loader.loadAsync(url, (e) => {
    if (e.total) setStatus(`Loading Luna\u2019s avatar\u2026 ${Math.round((e.loaded / e.total) * 100)}%`);
  });
  if (vrm) { scene.remove(vrm.scene); VRMUtils.deepDispose(vrm.scene); }
  vrm = gltf.userData.vrm;
  VRMUtils.rotateVRM0(vrm);
  VRMUtils.removeUnnecessaryVertices(gltf.scene);
  VRMUtils.combineSkeletons(gltf.scene);
  VRMUtils.combineMorphs(vrm);
  vrm.scene.traverse((o) => {
    o.frustumCulled = false;
    if (!o.isMesh) return;
    const names = [o.name, o.parent?.name, ...[].concat(o.material).map((m) => m?.name)];
    if (names.some((n) => n && HIDE_PARTS.some((re) => re.test(n)))) o.visible = false;
  });
  scene.add(vrm.scene);
  try { recolorAvatar(vrm); } catch (err) { console.warn('Recolour skipped', err); }   // her outfit tints, same as the PC page
  audioMgr = new LiteAudioManager(vrm);
  anim = new AnimationManager(vrm, audioMgr, renderer, scene, camera, null);
  // VRM 0.x models (Luna) have mirrored arm axes, so the resting-arms angle flips sign.
  // (On the PC a Mixamo idle animation poses her arms, so this never showed up there.)
  if (vrm.meta?.metaVersion === '0') anim.tuning.armRestZ = -Math.abs(anim.tuning.armRestZ);
  await attachExtras();
  frameCamera();
  $('placeholder').hidden = true;
  setStatus('');
}

// ---------- Keep the avatar file on the iPad (IndexedDB) ----------
// The .vrm is a paid model, so it is never uploaded to GitHub: you pick it once
// from the Files app and it stays inside Safari's storage for this site.
function idb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('luna-lite', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('files');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function idbPut(key, val) {
  const db = await idb();
  return new Promise((res, rej) => { const t = db.transaction('files', 'readwrite'); t.objectStore('files').put(val, key); t.oncomplete = res; t.onerror = () => rej(t.error); });
}
async function idbGet(key) {
  const db = await idb();
  return new Promise((res, rej) => { const r = db.transaction('files').objectStore('files').get(key); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
}

// Accepts any mix of: Luna_Lite.vrm, Kemono.fbx, Tex.png, Idle.fbx (pick them all at once or one at a time).
function slotFor(file) {
  const n = file.name.toLowerCase();
  if (n.endsWith('.vrm')) return 'avatar';
  if (n.endsWith('.png')) return 'ears_tex';
  if (n.endsWith('.fbx')) return n.includes('kemono') ? 'ears_fbx' : 'idle_fbx';
  return null;
}
$('vrm-input').addEventListener('change', async (e) => {
  const files = [...(e.target.files || [])];
  if (!files.length) return;
  try {
    let newAvatar = null;
    for (const f of files) {
      const slot = slotFor(f);
      if (!slot) continue;
      await idbPut(slot, f);
      if (slot === 'avatar') newAvatar = f;
    }
    await brain.askToKeepFiles();
    if (newAvatar) await loadAvatar(URL.createObjectURL(newAvatar));
    else if (vrm) await attachExtras();
    setStatus('Saved: ' + files.map((f) => f.name).join(', '));
    setTimeout(() => setStatus(''), 4000);
  } catch (err) { setStatus('Could not load those files: ' + brain.describeError(err)); }
  e.target.value = '';
});

async function loadSavedAvatar() {
  try {
    const blob = await idbGet('avatar');
    if (blob) { await loadAvatar(URL.createObjectURL(blob)); return; }
  } catch (err) { console.warn('No saved avatar', err); }
  $('placeholder').hidden = false;
}

// ---------- Speech (iPad voices for now) ----------
let voices = [];
function refreshVoices() {
  voices = (speechSynthesis.getVoices() || []).filter((v) => v.lang?.startsWith('en'));
  // Best quality first: Premium, then Enhanced, then the rest.
  // Best first: Premium, then Enhanced, then good female voices; Apple's novelty voices last.
  const NOVELTY = /albert|bad news|bahh|bells|boing|bubbles|cellos|good news|jester|organ|superstar|trinoids|whisper|wobble|zarvox|fred|junior|ralph|kathy|grandpa|grandma|rocko|shelley|flo|eddy|reed|sandy/i;
  const NICE = /ava|samantha|zoe|allison|susan|nicky|serena|karen|moira|tessa|evan/i;
  const rank = (v) => (NOVELTY.test(v.name) ? 9 : /premium/i.test(v.name) ? 0 : /enhanced/i.test(v.name) ? 1 : NICE.test(v.name) ? 2 : 3);
  voices.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  const sel = $('voice-select');
  const saved = store.get('voice', 'kokoro:af_heart');
  sel.innerHTML =
    '<optgroup label="Luna voice (natural, ~170 MB once)">' +
    voice.VOICES.map((v) => `<option value="kokoro:${v.id}">${v.label}</option>`).join('') +
    '</optgroup><optgroup label="iPad voices (robotic, no download)">' +
    voices.map((v) => `<option value="${v.voiceURI}">${v.name} (${v.lang})</option>`).join('') +
    '</optgroup>';
  sel.value = [...sel.options].some((o) => o.value === saved) ? saved : 'kokoro:af_heart';
}
refreshVoices();
if ('speechSynthesis' in window) speechSynthesis.onvoiceschanged = refreshVoices;
$('voice-select').addEventListener('change', (e) => {
  store.set('voice', e.target.value);
  if (e.target.value.startsWith('kokoro:')) loadNaturalVoice();
});

// Downloads/loads her natural voice in the background (first time ~330 MB).
function loadNaturalVoice() {
  const files = {};
  return voice.load((p) => {
    files[p.file] = p;
    const all = Object.values(files);
    const loaded = all.reduce((a, f) => a + f.loaded, 0), total = all.reduce((a, f) => a + f.total, 0);
    setStatus(`Downloading her voice\u2026 ${Math.round(loaded / 1e6)} / ${Math.round(total / 1e6)} MB`);
  }).then(() => setStatus('')).catch((err) => setStatus('Her natural voice failed to load: ' + brain.describeError(err) + '. Using the iPad voice for now.' + (brain.isAwake() ? ' Tip: reload the page and tap Wake Luna; her voice now loads before her brain.' : '')));
}

// Plays one clip through your lip-sync (or plainly, if her avatar isn't loaded).
let lastVoicePath = '', lastVoiceError = '';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function playClip(url) {
  unlockAudio();
  // Web Audio must be "running" for the lip-sync path to make sound (the camera can interrupt it).
  if (sharedCtx && sharedCtx.state !== 'running') { try { await Promise.race([sharedCtx.resume(), wait(400)]); } catch {} }
  if (audioMgr && anim && sharedCtx?.state === 'running') {
    lastVoicePath = 'natural voice + real lip-sync';
    await audioMgr.setupAudio(url);
    await audioMgr.analyzeAudio();
    anim.setState('talking');
    await new Promise((res) => { sharedEl.onended = res; sharedEl.onerror = res; anim.play(); });
    anim.stop();
    return;
  }
  // Backup: play the clip directly and move her mouth the simple way.
  lastVoicePath = `natural voice + simple mouth (Web Audio was ${sharedCtx?.state || 'off'})`;
  plainEl.src = url;
  speaking = true;
  anim?.setState('talking');
  try {
    await new Promise((res, rej) => { plainEl.onended = res; plainEl.onerror = () => rej(new Error('clip failed to play')); plainEl.play().catch(rej); });
  } finally { speaking = false; }
}

let speaking = false, mouthPulse = 0;
async function speak(text) {
  if (!store.get('voiceOn', true) || !text) return;
  lastVoiceError = '';
  const choice = $('voice-select').value || '';
  if (choice.startsWith('kokoro:')) {
    try {
      await voice.speak(text, { voice: choice.slice(7) }, playClip);
      anim?.setState('idle');
      return;
    } catch (err) {
      console.warn('Natural voice failed; using the iPad voice', err);
      anim?.setState('idle');
      lastVoiceError = brain.describeError(err);
      setStatus('Her natural voice failed (' + lastVoiceError + '), so she used the iPad voice.');
    }
  }
  lastVoicePath = 'iPad voice';
  return speakSystem(text);
}
function speakSystem(text) {
  if (!('speechSynthesis' in window)) return Promise.resolve();
  return new Promise((resolve) => {
    const u = new SpeechSynthesisUtterance(text);
    const v = voices.find((x) => x.voiceURI === $('voice-select').value) || voices[0];   // voices[0] = best-ranked
    if (v) { u.voice = v; u.lang = v.lang; }
    u.rate = 1.02; u.pitch = 1.15;
    u.onstart = () => { speaking = true; anim?.setState('talking'); };
    u.onboundary = () => { mouthPulse = 1; };
    const done = () => { speaking = false; anim?.setState('idle'); resolve(); };
    u.onend = done; u.onerror = done;
    speechSynthesis.cancel();
    speechSynthesis.speak(u);
  });
}
// Safari only lets a page talk after a tap; this unlocks it on the first send.
let speechUnlocked = false;
function unlockSpeech() {
  if (speechUnlocked || !('speechSynthesis' in window)) return;
  const u = new SpeechSynthesisUtterance(' ');
  u.volume = 0;
  speechSynthesis.speak(u);
  speechUnlocked = true;
}

// Simple mouth movement while the iPad voice talks (it gives no audio to analyse).
function updateSpeechMouth(dt, t) {
  if (!vrm?.expressionManager || !speaking) return;
  mouthPulse = Math.max(0, mouthPulse - dt * 3);
  const open = 0.15 + 0.45 * Math.abs(Math.sin(t * 13)) * (0.5 + 0.5 * mouthPulse);
  const em = vrm.expressionManager;
  if (em.getExpression('aa')) em.setValue('aa', open);
  if (em.getExpression('oh')) em.setValue('oh', open * 0.35 * Math.abs(Math.sin(t * 5)));
}

// ---------- Chat ----------
let history = store.get('history', []);
let busy = false;

function setStatus(s) { $('status').textContent = s; $('status').hidden = !s; }
function showSubtitle(text, who = 'luna') {
  const el = $('subtitle');
  el.textContent = text;
  el.className = who;
  el.hidden = !text;
}

// ---------- Crash guard ----------
// If Safari runs out of memory it kills the page mid-load. We note what was loading;
// if that note is still there on the next start, the last load crashed, so we start safe.
function markLoading(stage) { store.set('loadingStage', stage); }
function doneLoading() { store.set('loadingStage', null); }

async function wakeLuna() {
  const modelId = store.get('model', DEFAULT_MODEL);
  const info = MODELS.find((m) => m.id === modelId);
  $('wake').disabled = true;
  try {
    await brain.askToKeepFiles();
    markLoading('brain (' + (info?.label.split(':')[0] || modelId) + ')');
    await brain.wake(modelId, ({ text, progress }) => {
      // Say which phase she is in, so loading from storage isn't mistaken for a re-download.
      const t = text || '';
      const phase = /Loading model from cache/i.test(t) ? 'Loading her brain from the iPad (no download)'
        : /Fetching param cache/i.test(t) ? 'Downloading her brain'
        : /shader/i.test(t) ? 'Warming up'
        : 'Waking Luna';
      const mb = t.match(/([\d.]+\s*MB)\s*(fetched|loaded)/i);
      setStatus(progress < 1 ? `${phase}\u2026 ${Math.round(progress * 100)}%${mb ? ` (${mb[1]})` : ''}` : 'Almost there\u2026');
      $('progress').style.width = Math.round(progress * 100) + '%';
      console.log(text);
    });
    doneLoading();
    $('wake-area').hidden = true;
    $('progress-wrap').hidden = true;
    $('input').disabled = false;
    $('send').disabled = false;
    setStatus('');
    if (!history.length) showSubtitle('...Oh. Pocket-sized me is awake. Don\u2019t get used to it.');
  } catch (err) {
    doneLoading();
    $('wake').disabled = false;
    setStatus('Luna couldn\u2019t wake up: ' + brain.describeError(err) + '. Tap Wake Luna to retry; finished pieces are kept.');
  }
}
$('wake').addEventListener('click', async () => {
  unlockAudio();
  $('progress-wrap').hidden = false;
  // Order matters on iPad: her voice and eyes use a WebAssembly engine that needs a big block of
  // free address space, which isn't available once the brain has loaded. So they go first.
  if (store.get('voiceOn', true) && ($('voice-select').value || '').startsWith('kokoro:')) {
    markLoading('voice'); await loadNaturalVoice(); doneLoading();
  }
  if (store.get('eyesOn', false)) { markLoading('eyes'); await setEyes(true, true); doneLoading(); }
  await wakeLuna();
});

async function send() {
  const text = $('input').value.trim();
  if (!text || busy || !brain.isAwake()) return;
  unlockSpeech();
  unlockAudio();
  busy = true;
  $('input').value = '';
  showSubtitle(text, 'you');
  history.push({ role: 'user', content: text });
  anim?.setState('thinking');
  try {
    const seeing = await glance();
    const raw = await brain.reply(history, (soFar) => {
      const { text: shown } = splitEmotion(soFar);
      if (shown) showSubtitle(shown);
    }, seeing);
    const { expression, text: said } = splitEmotion(raw);
    history.push({ role: 'assistant', content: raw });
    history = history.slice(-40);
    store.set('history', history);
    if (expression && audioMgr) audioMgr.setExpression(expression);
    showSubtitle(said);
    anim?.setState('idle');
    await speak(said);
  } catch (err) {
    anim?.setState('idle');
    showSubtitle('(Luna glitched: ' + brain.describeError(err) + ')');
  } finally {
    busy = false;
  }
}
$('send').addEventListener('click', send);

// ---------- Eyes (camera + small vision model) ----------
async function glance() {
  if (!eyes.isOn()) return null;
  try { return await eyes.look(); } catch (err) { console.warn('Luna could not see', err); return null; }
}
async function setEyes(on, beforeBrain = false) {
  store.set('eyesOn', on);
  $('eyes-on').checked = on;
  if (!on) { eyes.turnOff(); $('eyes-preview').hidden = true; $('look').hidden = true; return; }
  if (!brain.isAwake() && !beforeBrain) { setStatus('Her eyes will open when you tap Wake Luna.'); setTimeout(() => setStatus(''), 3000); return; }
  eyes.preferCpu(true);   // processor, not GPU: Safari's GPU budget per page is small
  try {
    $('eyes-preview').hidden = false;
    const files = {};
    await eyes.turnOn($('eyes-preview'), (p) => {
      files[p.file] = p;
      const all = Object.values(files);
      const loaded = all.reduce((a, f) => a + f.loaded, 0), total = all.reduce((a, f) => a + f.total, 0);
      setStatus(`Downloading her eyes\u2026 ${Math.round(loaded / 1e6)} / ${Math.round(total / 1e6)} MB`);
    });
    setStatus('');
    $('look').hidden = false;
  } catch (err) {
    eyes.turnOff();
    $('eyes-preview').hidden = true;
    $('eyes-on').checked = false;
    store.set('eyesOn', false);
    setStatus('Luna can\u2019t see: ' + brain.describeError(err) + (brain.isAwake() && !beforeBrain ? ' Tip: leave Let Luna see on, reload, and tap Wake Luna; her eyes then load before her brain.' : '') + (/denied|NotAllowed/i.test(String(err)) ? ' (allow the camera for this site in Settings > Apps > Safari > Camera)' : ''));
  }
}
$('eyes-on').addEventListener('change', async (e) => {
  if (e.target.checked && brain.isAwake()) { markLoading('eyes'); await setEyes(true); doneLoading(); }
  else await setEyes(e.target.checked);
});
// The eye button: she takes a look and says something without you typing.
$('look').addEventListener('click', async () => {
  if (busy || !brain.isAwake()) return;
  $('input').value = '(You glance at me through the camera. Say something about what you see.)';
  await send();
});
$('input').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } });

// ---------- Settings panel ----------
$('model-select').innerHTML = MODELS.map((m) => `<option value="${m.id}">${m.label} (~${m.sizeGB} GB)</option>`).join('');
$('model-select').value = store.get('model', DEFAULT_MODEL);
$('model-select').addEventListener('change', (e) => {
  store.set('model', e.target.value);
  if (brain.isAwake()) { $('wake-area').hidden = false; $('wake').disabled = false; $('wake').textContent = 'Switch brain'; }
});
$('voice-on').checked = store.get('voiceOn', true);
$('voice-on').addEventListener('change', (e) => store.set('voiceOn', e.target.checked));
$('settings-btn').addEventListener('click', () => { $('settings').hidden = !$('settings').hidden; });
$('change-avatar').addEventListener('click', () => $('vrm-input').click());
$('clear-chat').addEventListener('click', () => { history = []; store.set('history', []); showSubtitle(''); });
// Test her voice right from settings (the tap also unlocks sound on the iPad).
$('test-voice').addEventListener('click', async () => {
  unlockAudio(); unlockSpeech();
  setStatus(($('voice-select').value || '').startsWith('kokoro:') && !voice.isReady() ? 'Testing her voice (loading it first, up to a minute)\u2026' : 'Testing her voice\u2026');
  const t0 = performance.now();
  let stage = '';
  voice.setStageListener((t) => { stage = t; });
  const ticker = setInterval(() => {
    const s = Math.round((performance.now() - t0) / 1000);
    setStatus(`Testing her voice\u2026 ${s} s${stage ? ' \u2014 ' + stage : ''}`);
  }, 1000);
  try {
    await speak('Testing, testing. Can you hear me, Emperor?');
    clearInterval(ticker);
    setStatus(`Voice test done in ${((performance.now() - t0) / 1000).toFixed(1)} s using: ${lastVoicePath || 'nothing (speaking is switched off)'}. Last step: ${voice.getLastStage() || 'none'}. ${lastVoiceError ? 'Natural voice error: ' + lastVoiceError + '.' : ''}`);
  } catch (err) { clearInterval(ticker); setStatus('Voice test failed: ' + brain.describeError(err)); }
  voice.setStageListener(null);
});

// ---------- Main loop ----------
const clock = new THREE.Clock();
renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 0.1);
  const t = clock.elapsedTime;
  if (vrm) {
    anim?.update(dt);
    mixer?.update(dt);
    updateSpeechMouth(dt, t);
    vrm.update(dt);
    kemono?.update(dt);   // after vrm.update so the ears match this frame's pose
  }
  renderer.render(scene, camera);
});

// ---------- Start ----------
$('eyes-on').checked = store.get('eyesOn', false);
{
  const crashed = store.get('loadingStage', null);
  if (crashed) {
    doneLoading();
    if (/eyes/.test(crashed)) store.set('eyesOn', false), ($('eyes-on').checked = false);
    setStatus(`Last time the iPad ran out of memory while loading her ${crashed}. ` +
      (/eyes/.test(crashed) ? 'Her eyes are switched off for now. ' : '') +
      'Close other apps and try again, or pick a lighter brain (Hermes 3B) in \u2699\ufe0f.');
  }
}
if ($('version')) $('version').textContent = 'Luna Lite ' + VERSION;
window.lunaLiteStarted = true;
// Handy for testing her voice without waking her brain: lunaSay('Hello there.')
window.lunaSay = (text) => { unlockAudio(); return speak(text); };
if (!navigator.gpu) setStatus('This browser has no WebGPU, so Luna\u2019s brain can\u2019t run here.');
loadSavedAvatar();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
