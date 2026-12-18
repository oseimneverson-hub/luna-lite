import * as THREE from 'three';

// AnimationManager
// -----------------
// Drives idle/listening/thinking/talking head-and-eye behavior, blinking,
// lip-sync handoff, and expression capping for the VRM avatar. This is a
// from-scratch build (different internal approach and tuning throughout —
// see MOTION MATH below) rather than a port of any earlier implementation.
//
// External contract kept intentionally identical to what the rest of the
// frontend already calls, so nothing outside this file needs to change:
//   new AnimationManager(vrm, audioMgr, renderer, scene, camera, controls)
//   setState('idle' | 'listening' | 'thinking' | 'talking')
//   setMovementLockDuration(seconds)
//   getState()
//   setVRMAPlaying(bool) / setMixamoPlaying(bool)
//   play() / stop()
//   update(deltaTime)   <- call once per animation frame
//
// MOTION MATH: instead of a velocity + acceleration + damping physics model,
// the head and eyes here just ease toward a target with simple exponential
// smoothing (current += (target - current) * easeSpeed). It looks just as
// natural for this purpose, is one number per state instead of two, and is
// much easier to reason about when tuning — bump `easeToTarget.<state>` up
// for snappier movement, down for slower/dreamier movement.

export class AnimationManager {
  constructor(vrm, audioMgr, renderer, scene, camera, controls) {
    this.vrm = vrm;
    this.audioMgr = audioMgr;
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.controls = controls;

    this.state = 'idle';
    this.previousState = 'idle';
    this.stateElapsed = 0;

    this.isPlaying = false;
    this.isVRMAPlaying = false;
    this.isMixamoPlaying = false;

    // Head current/target (radians-ish small floats, same convention the
    // neck bone expects).
    this.head = { x: 0, y: 0, z: 0 };
    this.headTarget = { x: 0, y: 0, z: 0 };

    // Eye aim uses three-vrm's lookAt system: you hand it a target Object3D
    // in world space and it computes the eye rotation for you. That part of
    // the approach is dictated by the library, not a design choice — what's
    // ours is how we move this target around per state.
    this.eyeLookAtTarget = new THREE.Object3D();
    this.eyeLookAtTarget.position.set(0, 0, 5);
    this.vrm.scene.add(this.eyeLookAtTarget);
    if (this.vrm.lookAt) this.vrm.lookAt.target = this.eyeLookAtTarget;
    this.eyeTarget = new THREE.Vector3(0, 0, 5);

    // Transition handling: when the state changes, ease the head/eyes back
    // to a neutral centered pose first, hold briefly, then let the new
    // state's behavior take over. Prevents a jarring snap between two very
    // different poses (e.g. mid-side-glance -> talking).
    this.transitioning = false;
    this.transitionElapsed = 0;
    this.holding = false;
    this.holdElapsed = 0;
    this.movementLockDuration = 1.0; // overridable via setMovementLockDuration()

    // Blink (gap depends on this.tuning, assigned below — timer/value can be
    // set now, but the first gap is computed right after tuning exists).
    this.blinkTimer = 0;
    this.nextBlinkAt = 3.0; // placeholder, replaced once tuning is set below
    this.blinkValue = 0;

    // Gentle full-time body sway (independent of state)
    this.swayTimer = 0;
    this.swayTarget = 0;
    this.swayCurrent = 0;

    // Per-state scratch memory, reset whenever we change state.
    this._idle = { holdTimer: 0, lookingAtUser: false, userGazeTimer: 0 };
    this._listening = { holdTimer: 0, sideGlance: false, glanceTimer: 0, glanceDir: 1 };
    this._thinking = {
      holdTimer: 0, lookingAtUser: false, userGazeTimer: 0,
      pendingHeadTarget: null, eyeLeadTimer: 0,
    };
    this._talking = {
      nodClock: 0, nextVariationAt: 0, nodFreq: 1.6, nodStrength: 0.4,
      tiltValue: 0, eyeShiftTimer: 0,
    };

    // ===== TUNING =====
    // Starting point, not a final answer. Watch how she actually moves once
    // this is running and adjust to taste — every value has a comment on
    // which direction does what.
    this.tuning = {
      easeToTarget: {           // 0-1, higher = head reaches its target faster
        idle: 0.018,
        listening: 0.05,
        thinking: 0.022,
        talking: 0.06,
      },
      transitionEase: 0.09,      // speed of the reset-to-center step on a state change
      transitionHoldTime: 0.5,   // minimum seconds spent centered before transitioning fully ends

      blink: { minGap: 1.2, maxGap: 5.0, closeSpeed: 9.0 },
      sway: { amount: 0.06, interval: 3.0, ease: 0.015 },

      idle: {
        holdTime: 2.6,               // how long she holds a look before reconsidering
        newLookChance: 0.35,         // chance, when reconsidering, to pick a new direction
        userGazeChance: 0.3,         // chance, when reconsidering, to look back at camera instead
        userGazeDuration: [1.5, 3.0],
        headRange: { x: 0.22, y: 0.7, z: 0.15 },
        eyeRange: 6.5,
      },
      listening: {
        nodEvery: 2.8,                // seconds between a small acknowledgement nod
        nodStrength: 0.3,
        glanceChancePerSecond: 0.12,
        glanceDuration: [1.0, 2.5],
        glanceHeadTurn: 0.13,
        glanceEyeRange: 3.5,
      },
      thinking: {
        holdTime: 1.8,
        newLookChance: 0.4,
        userGazeChance: 0.28,
        userGazeDuration: [1.0, 2.0],
        headRange: { x: 0.1, y: 0.22, z: 0.1 },
        eyeRange: 5.5,
        lookUpBias: 0.5,
        eyeLeadTime: 0.12,           // eyes commit to a new target this much before the head follows
        eyeLeadReach: 1.15,          // eyes travel slightly further than the head's eventual target
      },
      talking: {
        baseNodFreq: 1.7,
        baseNodStrength: 0.45,
        variationEvery: 1.4,
        freqJitter: 0.5,             // +/- fraction applied at each variation tick
        strengthJitter: 0.4,
        pauseChancePerFrame: 0.15,
        tiltChancePerSecond: 0.22,
        tiltStrength: 0.07,
        eyeShiftEvery: 2.3,
      },

      // Keeps certain expressions from fully closing Celestia's eyes (this
      // part is already yours from the earlier fix — carried over as-is).
      emotionCaps: { happy: 0.35, relaxed: 0.35, sad: 0.6, angry: 0.6, surprised: 0.7 },

      // Arms rest slightly down rather than the model's raw T-pose. Retune
      // if this looks wrong on this specific avatar/outfit.
      armRestZ: 1.2,
    };

    // Now that tuning exists, compute the real first blink gap.
    this.nextBlinkAt = this._randomBlinkGap();

    // Start with a definitively closed mouth — we begin in 'idle' and never
    // pass through setState() for that first frame, so the hard-close there
    // wouldn't otherwise run yet.
    if (this.audioMgr && typeof this.audioMgr.resetMouth === 'function') {
      this.audioMgr.resetMouth();
    }
  }

  // ========== PUBLIC API ==========

  setState(newState) {
    const valid = ['idle', 'listening', 'thinking', 'talking'];
    if (!valid.includes(newState)) {
      console.warn(`AnimationManager: ignoring invalid state "${newState}"`);
      return;
    }
    if (newState === this.state) return;

    this.previousState = this.state;
    this.state = newState;
    this.stateElapsed = 0;

    // Only the talking state should ever have an open mouth. Force a hard
    // close whenever we leave it (or land in any other state), rather than
    // relying solely on stop() having already run — covers any path that
    // changes state without going through play()/stop() first.
    if (newState !== 'talking' && this.audioMgr && typeof this.audioMgr.resetMouth === 'function') {
      this.audioMgr.resetMouth();
    }

    // Reset per-state scratch memory so a stale timer from the last time we
    // were in this state doesn't fire immediately.
    this._idle = { holdTimer: 0, lookingAtUser: false, userGazeTimer: 0 };
    this._listening = { holdTimer: 0, sideGlance: false, glanceTimer: 0, glanceDir: 1 };
    this._thinking = {
      holdTimer: 0, lookingAtUser: false, userGazeTimer: 0,
      pendingHeadTarget: null, eyeLeadTimer: 0,
    };
    this._talking = {
      nodClock: 0, nextVariationAt: 0,
      nodFreq: this.tuning.talking.baseNodFreq,
      nodStrength: this.tuning.talking.baseNodStrength,
      tiltValue: 0, eyeShiftTimer: 0,
    };

    // Begin the reset-to-center transition.
    this.transitioning = true;
    this.transitionElapsed = 0;
    this.holding = false;
    this.holdElapsed = 0;
    this.headTarget = { x: 0, y: 0, z: 0 };
    this.eyeTarget.set(0, 0, 5);

    console.log(`[AnimationManager] ${this.previousState} -> ${this.state}`);
  }

  setMovementLockDuration(seconds) {
    this.movementLockDuration = Math.max(0, seconds);
  }

  getState() {
    return this.state;
  }

  setVRMAPlaying(isPlaying) { this.isVRMAPlaying = isPlaying; }
  setMixamoPlaying(isPlaying) { this.isMixamoPlaying = isPlaying; }

  play() {
    this.audioMgr.resetMouth();
    this.audioMgr.audioElement.currentTime = 0;
    this.audioMgr.audioElement.play().catch(() => {});
    this.isPlaying = true;
  }

  stop() {
    this.audioMgr.audioElement.pause();
    this.isPlaying = false;
    this.audioMgr.resetMouth();
  }

  update(deltaTime) {
    if (!this.vrm) return;

    this._updateBlink(deltaTime);

    if (this.isPlaying && this.audioMgr.audioElement) {
      this.audioMgr.updateLipSync(this.audioMgr.audioElement.currentTime);
      if (this.audioMgr.audioElement.ended) this.stop();
    }

    this._applyEmotionCaps();

    if (this.transitioning) {
      this._updateTransition(deltaTime);
    } else {
      this.stateElapsed += deltaTime;
      switch (this.state) {
        case 'idle': this._updateIdle(deltaTime); break;
        case 'listening': this._updateListening(deltaTime); break;
        case 'thinking': this._updateThinking(deltaTime); break;
        case 'talking': this._updateTalking(deltaTime); break;
      }
      this._easeHeadToTarget(deltaTime, this.tuning.easeToTarget[this.state] ?? 0.03);
    }

    this._applyHeadRotation();

    if (this.isVRMAPlaying || this.isMixamoPlaying) return; // a full-body clip owns the pose

    this._applyRestArms();
    this._updateSway(deltaTime);
  }

  // ========== INTERNAL: shared motion helpers ==========

  _randomBlinkGap() {
    const { minGap, maxGap } = this.tuning.blink;
    return minGap + Math.random() * (maxGap - minGap);
  }

  _rand(min, max) {
    return min + Math.random() * (max - min);
  }

  _easeHeadToTarget(deltaTime, easeSpeed) {
    // Frame-rate-independent exponential smoothing toward headTarget.
    const k = 1 - Math.pow(1 - easeSpeed, deltaTime * 60);
    this.head.x += (this.headTarget.x - this.head.x) * k;
    this.head.y += (this.headTarget.y - this.head.y) * k;
    this.head.z += (this.headTarget.z - this.head.z) * k;
    this.eyeLookAtTarget.position.lerp(this.eyeTarget, Math.min(1, k * 1.4));
  }

  _updateBlink(deltaTime) {
    this.blinkTimer += deltaTime;
    if (this.blinkTimer > this.nextBlinkAt) {
      this.blinkTimer = 0;
      this.nextBlinkAt = this._randomBlinkGap();
    }
    const closing = this.blinkTimer < 0.09;
    this.blinkValue += (closing ? deltaTime : -deltaTime) * this.tuning.blink.closeSpeed;
    this.blinkValue = Math.max(0, Math.min(1, this.blinkValue));
    this.vrm.expressionManager.setValue('blink', this.blinkValue);
  }

  _applyEmotionCaps() {
    const em = this.vrm.expressionManager;
    if (!em) return;
    let anyActive = false;
    for (const [name, cap] of Object.entries(this.tuning.emotionCaps)) {
      const value = em.getValue(name);
      if (value == null) continue;
      if (value > 0.01) anyActive = true;
      if (value > cap) em.setValue(name, cap);
    }
    em.setValue('neutral', anyActive ? 0 : 1.0);
  }

  _updateTransition(deltaTime) {
    this.transitionElapsed += deltaTime;
    const k = 1 - Math.pow(1 - this.tuning.transitionEase, deltaTime * 60);
    this.head.x += (0 - this.head.x) * k;
    this.head.y += (0 - this.head.y) * k;
    this.head.z += (0 - this.head.z) * k;
    this.eyeLookAtTarget.position.lerp(new THREE.Vector3(0, 0, 5), k * 1.4);
    this._applyHeadRotation();

    const centered = Math.abs(this.head.x) < 0.02 && Math.abs(this.head.y) < 0.02 && Math.abs(this.head.z) < 0.02;
    if (!centered) return;

    if (!this.holding) {
      this.holding = true;
      this.holdElapsed = 0;
    }
    this.holdElapsed += deltaTime;
    const holdTarget = Math.max(this.tuning.transitionHoldTime, this.movementLockDuration);
    if (this.holdElapsed >= holdTarget) {
      this.transitioning = false;
      this.holding = false;
    }
  }

  _applyHeadRotation() {
    const neck = this.vrm.humanoid.getNormalizedBoneNode('neck');
    if (neck) neck.rotation.set(this.head.x, this.head.y, this.head.z);
  }

  _applyRestArms() {
    const leftArm = this.vrm.humanoid.getNormalizedBoneNode('leftUpperArm');
    const rightArm = this.vrm.humanoid.getNormalizedBoneNode('rightUpperArm');
    if (leftArm) leftArm.rotation.z = -this.tuning.armRestZ;
    if (rightArm) rightArm.rotation.z = this.tuning.armRestZ;
  }

  _updateSway(deltaTime) {
    this.swayTimer += deltaTime;
    if (this.swayTimer > this.tuning.sway.interval) {
      this.swayTimer = 0;
      this.swayTarget = this._rand(-this.tuning.sway.amount, this.tuning.sway.amount);
    }
    this.swayCurrent += (this.swayTarget - this.swayCurrent) * this.tuning.sway.ease;
    const spine = this.vrm.humanoid.getNormalizedBoneNode('spine');
    if (spine) spine.rotation.x = this.swayCurrent;
  }

  // ========== INTERNAL: per-state behavior ==========

  _updateIdle(deltaTime) {
    const cfg = this.tuning.idle;
    const s = this._idle;
    s.holdTimer += deltaTime;

    if (s.lookingAtUser) {
      s.userGazeTimer -= deltaTime;
      if (s.userGazeTimer <= 0) {
        s.lookingAtUser = false;
        s.holdTimer = 0;
      }
      return;
    }

    if (s.holdTimer < cfg.holdTime) return;
    s.holdTimer = 0;

    if (Math.random() < cfg.userGazeChance) {
      s.lookingAtUser = true;
      s.userGazeTimer = this._rand(...cfg.userGazeDuration);
      this.headTarget = { x: 0, y: 0, z: 0 };
      this.eyeTarget.set(0, 0, 5);
      return;
    }
    if (Math.random() < cfg.newLookChance) {
      const angle = Math.random() * Math.PI * 2;
      const spread = 0.6 + Math.random() * 0.4;
      this.headTarget = {
        x: Math.sin(angle) * cfg.headRange.x * spread,
        y: Math.cos(angle) * cfg.headRange.y * spread,
        z: this._rand(-cfg.headRange.z, cfg.headRange.z) * spread,
      };
      this.eyeTarget.set(
        Math.sin(angle) * cfg.eyeRange,
        Math.cos(angle) * cfg.eyeRange * 0.4,
        5 + Math.cos(angle) * 1.5,
      );
    }
  }

  _updateListening(deltaTime) {
    const cfg = this.tuning.listening;
    const s = this._listening;

    if (s.sideGlance) {
      s.glanceTimer -= deltaTime;
      if (s.glanceTimer <= 0) {
        s.sideGlance = false;
        this.headTarget.y = 0;
        this.eyeTarget.set(0, 0, 5);
      }
    } else if (Math.random() < cfg.glanceChancePerSecond * deltaTime) {
      s.sideGlance = true;
      s.glanceTimer = this._rand(...cfg.glanceDuration);
      s.glanceDir = Math.random() < 0.5 ? -1 : 1;
      this.headTarget.y = cfg.glanceHeadTurn * s.glanceDir;
      this.eyeTarget.set(cfg.glanceEyeRange * s.glanceDir, 0, 5);
    }

    if (!s.sideGlance) {
      s.holdTimer += deltaTime;
      if (s.holdTimer >= cfg.nodEvery) {
        s.holdTimer = 0;
        // One quick nod, expressed as a short-lived head-pitch target the
        // ease-toward-target smoothing will pull us into and back out of.
        this.headTarget.x = cfg.nodStrength * 0.2;
        setTimeout(() => { this.headTarget.x = 0; }, 220);
      }
      // Tiny idle focus jitter so a fixed stare doesn't look robotic.
      this.eyeTarget.x += this._rand(-0.02, 0.02);
      this.eyeTarget.y += this._rand(-0.01, 0.01);
    }
  }

  _updateThinking(deltaTime) {
    const cfg = this.tuning.thinking;
    const s = this._thinking;
    s.eyeLeadTimer += deltaTime;

    if (s.lookingAtUser) {
      s.userGazeTimer -= deltaTime;
      if (s.userGazeTimer <= 0) {
        s.lookingAtUser = false;
        s.holdTimer = 0;
      }
    } else {
      s.holdTimer += deltaTime;
      if (s.holdTimer >= cfg.holdTime) {
        s.holdTimer = 0;
        if (Math.random() < cfg.userGazeChance) {
          s.lookingAtUser = true;
          s.userGazeTimer = this._rand(...cfg.userGazeDuration);
          this.eyeTarget.set(0, 0, 5);
          s.pendingHeadTarget = { x: 0, y: 0, z: 0 };
          s.eyeLeadTimer = 0;
        } else if (Math.random() < cfg.newLookChance) {
          const angle = this._rand(-Math.PI * 0.3, Math.PI * 1.3);
          const upBias = cfg.lookUpBias * 0.25;
          const headX = Math.sin(angle) * cfg.headRange.x + upBias;
          const headY = Math.cos(angle) * cfg.headRange.y;
          const headZ = this._rand(-cfg.headRange.z, cfg.headRange.z);

          // Eyes commit immediately; the head target is held back and only
          // applied once eyeLeadTime has passed, so the eyes visibly lead.
          this.eyeTarget.set(
            Math.sin(angle) * cfg.eyeRange * cfg.eyeLeadReach,
            cfg.eyeRange * 0.5 * cfg.eyeLeadReach + upBias * 8,
            4.5,
          );
          s.pendingHeadTarget = { x: headX, y: headY, z: headZ };
          s.eyeLeadTimer = 0;
        }
      }
    }

    if (s.pendingHeadTarget && s.eyeLeadTimer >= cfg.eyeLeadTime) {
      this.headTarget = s.pendingHeadTarget;
      s.pendingHeadTarget = null;
    }
  }

  _updateTalking(deltaTime) {
    const cfg = this.tuning.talking;
    const s = this._talking;
    s.nodClock += deltaTime;
    s.eyeShiftTimer += deltaTime;

    if (this.stateElapsed > s.nextVariationAt) {
      s.nodFreq = cfg.baseNodFreq * (1 + this._rand(-cfg.freqJitter, cfg.freqJitter));
      s.nodStrength = cfg.baseNodStrength * (1 + this._rand(-cfg.strengthJitter, cfg.strengthJitter));
      s.nextVariationAt = this.stateElapsed + cfg.variationEvery * this._rand(0.7, 1.3);
    }

    if (Math.random() > cfg.pauseChancePerFrame) {
      const phase = (s.nodClock * s.nodFreq * Math.PI * 2) % (Math.PI * 2);
      const wobble = 0.75 + Math.random() * 0.25;
      this.headTarget.x = Math.sin(phase) * s.nodStrength * wobble * 0.4;
    } else {
      this.headTarget.x *= 0.9;
    }

    if (Math.random() < cfg.tiltChancePerSecond * deltaTime) {
      s.tiltValue = cfg.tiltStrength * (Math.random() < 0.5 ? -1 : 1) * this._rand(0.6, 1.0);
    }
    this.headTarget.z = s.tiltValue;
    s.tiltValue *= 0.94;

    if (Math.random() < 0.4 * deltaTime) {
      this.headTarget.y = this._rand(-0.02, 0.02);
    }
    this.headTarget.y *= 0.95;

    if (s.eyeShiftTimer > cfg.eyeShiftEvery) {
      s.eyeShiftTimer = 0;
      this.eyeTarget.set(this._rand(-1.2, 1.2), this._rand(-1, 1), 5);
    }
  }
}