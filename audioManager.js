import { MOUTH_THRESHOLD } from './config.js';

// AudioManager
// ------------
// Drives mouth-shape (viseme) blending from live audio analysis, plus the
// non-mouth facial "expression" (happy/angry/sad/etc.) that plays alongside
// a line. From-scratch build — different internal math throughout (see
// LIPSYNC MATH below) rather than a port of any earlier implementation.
//
// External contract kept intentionally identical to what the rest of the
// frontend already calls, so nothing outside this file needs to change:
//   new AudioManager(vrm, options?)
//   updateConfig(newConfig)
//   setExpression(name)
//   await setupAudio(url)
//   await analyzeAudio()
//   resetMouth()
//   updateLipSync(time)   <- call once per animation frame while playing
//   .audioElement is read/played directly by AnimationManager's play()/stop()
//
// LIPSYNC MATH: the previous approach classified each frame into exactly one
// of five mouth shapes (aa/ee/ih/oh/ou) using a single spectral-centroid
// number run through an if/else threshold chain, then smoothed each shape
// toward its target with one shared exponential factor. This build instead:
//   1) measures loudness as mean absolute deviation of the waveform, not RMS
//      (cheaper, and reacts a bit differently to short transients);
//   2) splits the frequency spectrum into three energy bands (low/mid/high)
//      and turns their ratio into a single continuous "brightness" value;
//   3) cross-fades between two ADJACENT mouth shapes along an
//      ou -> oh -> ih -> ee axis based on brightness, so two shapes can be
//      blended at once instead of only ever one being fully on — this reads
//      as smoother, less "snappy" mouth movement;
//   4) smooths with separate attack/release rates instead of one shared
//      factor, so the mouth opens quickly on a transient and eases closed
//      more gradually, which tracks speech better than a single symmetric
//      rate.

export class AudioManager {
  /**
   * @param vrm - VRM model with expressionManager
   * @param options - optional config overrides:
   *   ampThreshold, ampRange, ampScale, attack, release,
   *   bands: { lowMidSplit, midHighSplit }  (fractions of the FFT bin range)
   */
  constructor(vrm, options = {}) {
    this.vrm = vrm;
    this.currentExpression = "neutral";
    this.audioElement = null;
    this.audioContext = null;
    this.analyser = null;
    this.timeDomainData = null;
    this.freqData = null;

    // Current smoothed value per mouth shape (was `prevValues`).
    this.mouth = { aa: 0, ee: 0, ih: 0, oh: 0, ou: 0 };

    // Ordered so adjacent entries are the ones we cross-fade between as
    // brightness rises from bass-heavy to treble-heavy content.
    this._visemeAxis = ['ou', 'oh', 'ih', 'ee'];

    const defaults = {
      ampThreshold: 0.015,        // mouth stays closed below this loudness
      ampRange: 1,                // kept 1 so ampScale alone controls slope (see MOUTH_THRESHOLD below)
      ampScale: MOUTH_THRESHOLD,  // IF THE MOUTH IS TOO WIDE, CONFIGURE SETTINGS HERE!!!
      attack: 0.55,               // 0-1, how fast the mouth opens toward a louder target
      release: 0.18,              // 0-1, how fast it eases toward a quieter target (slower than attack)
      bands: { lowMidSplit: 0.12, midHighSplit: 0.4 }, // fractions of the frequency-bin range
    };
    this.config = { ...defaults, ...options };
    if (options.bands) {
      this.config.bands = { ...defaults.bands, ...options.bands };
    }

    this.allExpressions = ["happy", "angry", "sad", "relaxed", "surprised", "neutral"];
  }

  /** Update config at runtime */
  updateConfig(newConfig) {
    // Pull `bands` out first — merging it via the top-level Object.assign
    // below would replace this.config.bands with the incoming object
    // wholesale, silently dropping any band key the caller didn't specify.
    const { bands, ...rest } = newConfig;
    Object.assign(this.config, rest);
    if (bands) {
      this.config.bands = { ...this.config.bands, ...bands };
    }
  }

  setExpression(expr) {
    for (const e of this.allExpressions) {
      if (this.vrm.expressionManager.getExpression(e)) {
        this.vrm.expressionManager.setValue(e, 0);
      }
    }
    if (this.vrm.expressionManager.getExpression(expr)) {
      this.vrm.expressionManager.setValue(expr, 1.0);
      this.currentExpression = expr;
    }
  }

  async setupAudio(url) {
    this.audioElement = new Audio(url);

    this.audioElement.crossOrigin = "anonymous"; // safe for analysis
    this.audioElement.preload = "auto";

    // Keep the audio element in the DOM so mobile browsers will actually
    // play it (kept from the existing mobile fix — not touched here).
    this.audioElement.style.display = "none";
    document.body.appendChild(this.audioElement);

    await new Promise((res, rej) => {
      this.audioElement.oncanplaythrough = res;
      this.audioElement.onerror = rej;
      this.audioElement.load();
    });
    this.audioContext = new (window.AudioContext || window.webkitAudioContext)();
    const source = this.audioContext.createMediaElementSource(this.audioElement);
    this.analyser = this.audioContext.createAnalyser();
    this.analyser.fftSize = 2048;
    source.connect(this.analyser);
    this.analyser.connect(this.audioContext.destination);
    this.timeDomainData = new Uint8Array(this.analyser.fftSize);
    this.freqData = new Uint8Array(this.analyser.frequencyBinCount);
  }

  async analyzeAudio() {
    if (!this.audioContext) {
      throw new Error("Call setupAudio() before analyzeAudio().");
    }
    if (this.audioContext.state === 'suspended') {
      await this.audioContext.resume();
    }
  }

  resetMouth() {
    for (const k of Object.keys(this.mouth)) {
      if (this.vrm.expressionManager.getExpression(k)) {
        this.vrm.expressionManager.setValue(k, 0);
      }
      this.mouth[k] = 0;
    }
  }

  /**
   * Call each frame while audio is playing (time arg ignored — kept for
   * call-site compatibility).
   */
  updateLipSync(time) {
    if (!this.analyser) return;
    this.analyser.getByteTimeDomainData(this.timeDomainData);
    this.analyser.getByteFrequencyData(this.freqData);

    const level = this._computeOpenness();
    const targets = this._computeShapeTargets(level);
    this._applyTargets(targets);
  }

  // ========== INTERNAL ==========

  // Loudness via mean absolute deviation of the waveform around its
  // midline, instead of RMS. Cheaper per-sample and slightly less peaky.
  _computeOpenness() {
    const data = this.timeDomainData;
    let sumAbs = 0;
    for (let i = 0; i < data.length; i++) {
      sumAbs += Math.abs(data[i] - 128) / 128;
    }
    const amp = sumAbs / data.length;

    const { ampThreshold, ampRange, ampScale } = this.config;
    const above = Math.max(0, amp - ampThreshold) / Math.max(ampRange, 1e-6);
    return Math.max(0, Math.min(1, above * ampScale));
  }

  // Three-band energy ratio -> a single "brightness" value, then a
  // continuous cross-fade between the two nearest shapes on the
  // ou -> oh -> ih -> ee axis. Replaces the old single-centroid,
  // pick-exactly-one-bucket approach with a blend of up to two shapes.
  _computeShapeTargets(level) {
    const targets = { aa: 0, ee: 0, ih: 0, oh: 0, ou: 0 };

    // Jaw drop tracks loudness directly, independent of tone.
    targets.aa = level;

    if (level <= 0) return targets;

    const data = this.freqData;
    const n = data.length;
    const lowEnd = Math.max(1, Math.floor(n * this.config.bands.lowMidSplit));
    const midEnd = Math.max(lowEnd + 1, Math.floor(n * this.config.bands.midHighSplit));

    let lowE = 0, midE = 0, highE = 0;
    for (let i = 0; i < n; i++) {
      const v = data[i];
      if (i < lowEnd) lowE += v;
      else if (i < midEnd) midE += v;
      else highE += v;
    }
    const total = lowE + midE + highE || 1;
    const midF = midE / total;
    const highF = highE / total;

    // 0 = bass-heavy (rounded "ou" mouth) .. 1 = treble-heavy (spread "ee" mouth)
    const brightness = Math.max(0, Math.min(1, highF + midF * 0.5));

    const axis = this._visemeAxis;
    const pos = brightness * (axis.length - 1); // 0 .. axis.length-1
    const idx = Math.min(axis.length - 2, Math.floor(pos));
    const frac = pos - idx;

    targets[axis[idx]] += level * (1 - frac);
    targets[axis[idx + 1]] += level * frac;

    return targets;
  }

  // Asymmetric attack/release smoothing: opens quickly, eases closed more
  // slowly, which tracks speech onsets/offsets better than one shared rate.
  _applyTargets(targets) {
    const { attack, release } = this.config;
    for (const k of Object.keys(this.mouth)) {
      const target = targets[k] ?? 0;
      const rate = target > this.mouth[k] ? attack : release;
      this.mouth[k] += (target - this.mouth[k]) * rate;
      // The release curve only ever approaches 0 asymptotically; snap the
      // last sliver to an exact close instead of leaving a technically-
      // nonzero (if visually tiny) gap between words.
      if (target === 0 && this.mouth[k] < 0.002) this.mouth[k] = 0;
      if (this.vrm.expressionManager.getExpression(k)) {
        this.vrm.expressionManager.setValue(k, this.mouth[k]);
      }
    }
  }
}