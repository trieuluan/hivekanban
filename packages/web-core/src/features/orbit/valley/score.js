export function createScore() {
  const controller = new AbortController();
  var AudioCtx = window.AudioContext || window.webkitAudioContext;
  var ctx = null;
  var enabled = false;
  var sessionId = 0;
  var schedTimer = null;
  var suspendTimer = null;
  var visBound = false;

  // Persistent buses & shared cached buffers
  var masterGain = null;
  var musicGain = null;
  var rhodesBus = null;
  var rhodesTremGain = null;
  var sfxGain = null;
  var reverbSend = null;
  var whiteBuf = null;
  var pinkBuf = null;
  var reverbBuf = null;

  // Active ambience / LFO nodes stopped on disable
  var ambienceNodes = [];

  // Voice & throttle guards
  var activeVoices = 0;
  var MAX_VOICES = 48;
  var lastCueAt = Object.create(null);

  // --- Lo-Fi Musical Parameters (76 BPM, 8-bar Fmaj9 jazz progression) ---
  var BPM = 76;
  var STEP_SEC = 60 / BPM / 4; // 16th note (~0.1974s)
  var SWING_SEC = 0.021;
  var LOOKAHEAD_SEC = 0.2;
  var SCHED_MS = 75;
  var TOTAL_STEPS = 128; // 8 bars * 16 steps

  var stepIndex = 0;
  var nextStepTime = 0;

  // 8-bar progression: Fmaj9 - Dm9 - Gm9 - C13 - Fmaj9 - Am9 - Bbmaj9 - C9sus4
  var BARS = [
    {
      bass: 41,
      altBass: 48,
      chord: [53, 57, 60, 64, 67],
      melody: [72, 74, 77],
    },
    {
      bass: 38,
      altBass: 45,
      chord: [50, 53, 57, 60, 64],
      melody: [76, 74, 72],
    },
    {
      bass: 43,
      altBass: 50,
      chord: [53, 57, 58, 62, 65],
      melody: [74, 72, 69],
    },
    {
      bass: 36,
      altBass: 43,
      chord: [52, 57, 58, 62, 67],
      melody: [72, 74, 76],
    },
    {
      bass: 41,
      altBass: 48,
      chord: [53, 57, 60, 64, 67],
      melody: [77, 76, 74],
    },
    {
      bass: 45,
      altBass: 40,
      chord: [52, 55, 59, 60, 64],
      melody: [76, 72, 71],
    },
    {
      bass: 34,
      altBass: 41,
      chord: [50, 53, 57, 60, 65],
      melody: [74, 77, 79],
    },
    {
      bass: 36,
      altBass: 43,
      chord: [53, 55, 58, 62, 65],
      melody: [76, 74, 72],
    },
  ];

  function midiHz(m) {
    return 440 * Math.pow(2, (m - 69) / 12);
  }

  function safeDisconnect(node) {
    if (!node) return;
    try {
      node.disconnect();
    } catch {
      /* Audio node already stopped or disconnected. */
    }
  }

  function safeStop(src, when) {
    if (!src) return;
    try {
      if (when !== undefined) src.stop(when);
      else src.stop();
    } catch {
      /* Audio node already stopped or disconnected. */
    }
  }

  function trackVoice(src, nodes) {
    activeVoices += 1;
    var cleaned = false;
    var cleanup = function () {
      if (cleaned) return;
      cleaned = true;
      activeVoices = Math.max(0, activeVoices - 1);
      for (var i = 0; i < nodes.length; i++) safeDisconnect(nodes[i]);
    };
    src.onended = cleanup;
    return cleanup;
  }

  function makeNoiseBuffer(ac, seconds, pink) {
    var len = Math.max(1, Math.floor(ac.sampleRate * seconds));
    var buf = ac.createBuffer(1, len, ac.sampleRate);
    var data = buf.getChannelData(0);
    if (!pink) {
      for (var i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
      return buf;
    }
    var b0 = 0,
      b1 = 0,
      b2 = 0,
      b3 = 0,
      b4 = 0,
      b5 = 0,
      b6 = 0;
    for (var j = 0; j < len; j++) {
      var w = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + w * 0.0555179;
      b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.969 * b2 + w * 0.153852;
      b3 = 0.8665 * b3 + w * 0.3104856;
      b4 = 0.55 * b4 + w * 0.5329522;
      b5 = -0.7616 * b5 - w * 0.016898;
      data[j] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11;
      b6 = w * 0.115926;
    }
    return buf;
  }

  function makeReverbImpulse(ac, seconds) {
    var len = Math.max(1, Math.floor(ac.sampleRate * seconds));
    var buf = ac.createBuffer(2, len, ac.sampleRate);
    for (var ch = 0; ch < 2; ch++) {
      var data = buf.getChannelData(ch);
      var lp = 0;
      for (var i = 0; i < len; i++) {
        var decay = Math.pow(1 - i / len, 2.6);
        var n = (Math.random() * 2 - 1) * decay;
        lp = lp * 0.72 + n * 0.28; // warm dark room tail
        data[i] = lp * 0.55;
      }
    }
    return buf;
  }

  function makeWarmCurve() {
    var n = 256;
    var curve = new Float32Array(n);
    for (var i = 0; i < n; i++) {
      var x = (i * 2) / (n - 1) - 1;
      curve[i] = Math.tanh(x * 1.45);
    }
    return curve;
  }

  function ensureContext() {
    if (ctx) return true;
    if (!AudioCtx) return false;
    try {
      ctx = new AudioCtx();
    } catch (_) {
      return false;
    }

    whiteBuf = makeNoiseBuffer(ctx, 2.0, false);
    pinkBuf = makeNoiseBuffer(ctx, 3.5, true);
    reverbBuf = makeReverbImpulse(ctx, 1.35);

    // Master chain: masterGain -> compressor -> destination
    masterGain = ctx.createGain();
    masterGain.gain.value = 0.0001;

    var comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -16;
    comp.knee.value = 18;
    comp.ratio.value = 3.2;
    comp.attack.value = 0.015;
    comp.release.value = 0.22;

    masterGain.connect(comp);
    comp.connect(ctx.destination);

    // Warm lo-fi music bus with gentle tape saturation & air rolloff
    musicGain = ctx.createGain();
    musicGain.gain.value = 0.85;

    var tapeDrive = ctx.createWaveShaper();
    tapeDrive.curve = makeWarmCurve();
    tapeDrive.oversample = 'none';

    var musicLP = ctx.createBiquadFilter();
    musicLP.type = 'lowpass';
    musicLP.frequency.value = 6200;
    musicLP.Q.value = 0.5;

    musicGain.connect(tapeDrive);
    tapeDrive.connect(musicLP);
    musicLP.connect(masterGain);

    // Dedicated Rhodes bus (tremolo modulated while active)
    rhodesBus = ctx.createBiquadFilter();
    rhodesBus.type = 'lowpass';
    rhodesBus.frequency.value = 2600;
    rhodesBus.Q.value = 0.6;

    rhodesTremGain = ctx.createGain();
    rhodesTremGain.gain.value = 0.88;

    rhodesBus.connect(rhodesTremGain);
    rhodesTremGain.connect(musicGain);

    // Shared cozy room reverb send
    var convolver = ctx.createConvolver();
    convolver.buffer = reverbBuf;

    reverbSend = ctx.createGain();
    reverbSend.gain.value = 0.24;
    reverbSend.connect(convolver);
    convolver.connect(masterGain);

    rhodesTremGain.connect(reverbSend);

    // SFX bus
    sfxGain = ctx.createGain();
    sfxGain.gain.value = 0.9;
    sfxGain.connect(masterGain);

    if (!visBound && typeof document !== 'undefined') {
      visBound = true;
      document.addEventListener(
        'visibilitychange',
        function () {
          if (!ctx || !enabled) return;
          if (!document.hidden) {
            nextStepTime = ctx.currentTime + 0.06;
          }
        },
        { signal: controller.signal }
      );
    }

    return true;
  }

  // --- Office Ambience & Rhodes Tremolo LFO (created on enable, torn down on disable) ---
  function stopAmbience() {
    if (!ambienceNodes.length) return;
    var now = ctx ? ctx.currentTime : 0;
    var nodes = ambienceNodes;
    ambienceNodes = [];
    for (var i = 0; i < nodes.length; i++) {
      var item = nodes[i];
      if (item.gain) {
        try {
          item.gain.gain.cancelScheduledValues(now);
          item.gain.gain.setValueAtTime(
            Math.max(0.0001, item.gain.gain.value),
            now
          );
          item.gain.gain.linearRampToValueAtTime(0.0001, now + 0.05);
        } catch {
          /* Audio node already stopped or disconnected. */
        }
      }
      if (item.src) safeStop(item.src, now + 0.06);
      (function (entry) {
        setTimeout(function () {
          safeDisconnect(entry.src);
          safeDisconnect(entry.filter);
          safeDisconnect(entry.gain);
        }, 90);
      })(item);
    }
    if (rhodesTremGain && ctx) {
      try {
        rhodesTremGain.gain.cancelScheduledValues(now);
        rhodesTremGain.gain.setValueAtTime(0.88, now);
      } catch {
        /* Audio node already stopped or disconnected. */
      }
    }
  }

  function startAmbience() {
    stopAmbience();
    if (!ctx || !musicGain || !pinkBuf) return;
    var now = ctx.currentTime;

    // Subtle late-night office HVAC / warm room tone
    var roomSrc = ctx.createBufferSource();
    roomSrc.buffer = pinkBuf;
    roomSrc.loop = true;

    var roomLP = ctx.createBiquadFilter();
    roomLP.type = 'bandpass';
    roomLP.frequency.value = 420;
    roomLP.Q.value = 0.55;

    var roomGain = ctx.createGain();
    roomGain.gain.setValueAtTime(0.0001, now);
    roomGain.gain.linearRampToValueAtTime(0.022, now + 0.6);

    roomSrc.connect(roomLP);
    roomLP.connect(roomGain);
    roomGain.connect(musicGain);
    roomSrc.start(now);

    // Gentle drift LFO on room tone filter
    var driftOsc = ctx.createOscillator();
    driftOsc.type = 'sine';
    driftOsc.frequency.value = 0.11;
    var driftDepth = ctx.createGain();
    driftDepth.gain.value = 110;
    driftOsc.connect(driftDepth);
    driftDepth.connect(roomLP.frequency);
    driftOsc.start(now);

    // Classic Rhodes soft stereo/amplitude tremolo LFO
    var tremOsc = ctx.createOscillator();
    tremOsc.type = 'sine';
    tremOsc.frequency.value = 3.1;
    var tremDepth = ctx.createGain();
    tremDepth.gain.value = 0.09;
    tremOsc.connect(tremDepth);
    tremDepth.connect(rhodesTremGain.gain);
    tremOsc.start(now);

    ambienceNodes.push(
      { src: roomSrc, filter: roomLP, gain: roomGain },
      { src: driftOsc, filter: null, gain: driftDepth },
      { src: tremOsc, filter: null, gain: tremDepth }
    );
  }

  // --- Lo-Fi Instrument Voices ---
  function playRhodesNote(midi, time, dur, vel) {
    if (activeVoices >= MAX_VOICES) return;
    var freq = midiHz(midi);
    var detune = (Math.random() - 0.5) * 7; // subtle analog warmth

    var body = ctx.createOscillator();
    body.type = 'sine';
    body.frequency.setValueAtTime(freq, time);
    body.detune.setValueAtTime(detune, time);

    var tine = ctx.createOscillator();
    tine.type = 'triangle';
    tine.frequency.setValueAtTime(freq * 2, time);
    tine.detune.setValueAtTime(detune + 2, time);

    var tineGain = ctx.createGain();
    tineGain.gain.setValueAtTime(0.0001, time);
    tineGain.gain.linearRampToValueAtTime(vel * 0.16, time + 0.008);
    tineGain.gain.exponentialRampToValueAtTime(
      0.0001,
      time + Math.min(0.28, dur * 0.45)
    );

    var env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, time);
    env.gain.linearRampToValueAtTime(vel, time + 0.014);
    env.gain.exponentialRampToValueAtTime(
      Math.max(0.0001, vel * 0.34),
      time + dur * 0.6
    );
    env.gain.exponentialRampToValueAtTime(0.0001, time + dur + 0.14);

    body.connect(env);
    tine.connect(tineGain);
    tineGain.connect(env);
    env.connect(rhodesBus);

    var stopAt = time + dur + 0.18;
    trackVoice(body, [body, tine, tineGain, env]);
    body.start(time);
    tine.start(time);
    body.stop(stopAt);
    tine.stop(stopAt);
  }

  function playRhodesChord(notes, time, dur, vel) {
    for (var i = 0; i < notes.length; i++) {
      var strum = i * 0.016 + Math.random() * 0.006;
      var noteVel = vel * (i === 0 ? 0.92 : 0.78 + Math.random() * 0.14);
      playRhodesNote(notes[i], time + strum, dur, noteVel);
    }
  }

  function playBass(midi, time, dur, vel) {
    if (activeVoices >= MAX_VOICES) return;
    var freq = midiHz(midi);

    var osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq, time);

    var lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(340, time);
    lp.frequency.exponentialRampToValueAtTime(190, time + dur);
    lp.Q.value = 1.1;

    var env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, time);
    env.gain.linearRampToValueAtTime(vel, time + 0.018);
    env.gain.exponentialRampToValueAtTime(
      Math.max(0.0001, vel * 0.55),
      time + dur * 0.7
    );
    env.gain.exponentialRampToValueAtTime(0.0001, time + dur + 0.06);

    osc.connect(lp);
    lp.connect(env);
    env.connect(musicGain);

    var stopAt = time + dur + 0.09;
    trackVoice(osc, [osc, lp, env]);
    osc.start(time);
    osc.stop(stopAt);
  }

  function playKick(time, vel) {
    if (activeVoices >= MAX_VOICES) return;
    var osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(112, time);
    osc.frequency.exponentialRampToValueAtTime(43, time + 0.085);

    var lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 260;

    var env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, time);
    env.gain.linearRampToValueAtTime(vel, time + 0.006);
    env.gain.exponentialRampToValueAtTime(0.0001, time + 0.24);

    osc.connect(lp);
    lp.connect(env);
    env.connect(musicGain);

    trackVoice(osc, [osc, lp, env]);
    osc.start(time);
    osc.stop(time + 0.26);
  }

  function playBrushSnare(time, vel) {
    if (activeVoices >= MAX_VOICES) return;
    // Soft wire brush sweep
    var src = ctx.createBufferSource();
    src.buffer = whiteBuf;

    var bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.setValueAtTime(2100 + Math.random() * 350, time);
    bp.Q.value = 0.85;

    var env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, time);
    env.gain.linearRampToValueAtTime(vel, time + 0.012);
    env.gain.exponentialRampToValueAtTime(0.0001, time + 0.145);

    src.connect(bp);
    bp.connect(env);
    env.connect(musicGain);
    env.connect(reverbSend);

    trackVoice(src, [src, bp, env]);
    src.start(time, Math.random() * 1.4, 0.17);

    // Subtle woody snare body on main backbeats
    if (vel > 0.06 && activeVoices < MAX_VOICES) {
      var body = ctx.createOscillator();
      body.type = 'triangle';
      body.frequency.setValueAtTime(192, time);
      body.frequency.exponentialRampToValueAtTime(132, time + 0.045);

      var bEnv = ctx.createGain();
      bEnv.gain.setValueAtTime(0.0001, time);
      bEnv.gain.linearRampToValueAtTime(vel * 0.45, time + 0.004);
      bEnv.gain.exponentialRampToValueAtTime(0.0001, time + 0.06);

      body.connect(bEnv);
      bEnv.connect(musicGain);

      trackVoice(body, [body, bEnv]);
      body.start(time);
      body.stop(time + 0.07);
    }
  }

  function playBrushHat(time, vel, open) {
    if (activeVoices >= MAX_VOICES) return;
    var src = ctx.createBufferSource();
    src.buffer = whiteBuf;

    var hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 5400;

    var lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 9600;

    var dur = open ? 0.15 : 0.055;
    var env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, time);
    env.gain.linearRampToValueAtTime(vel, time + 0.007);
    env.gain.exponentialRampToValueAtTime(0.0001, time + dur);

    src.connect(hp);
    hp.connect(lp);
    lp.connect(env);
    env.connect(musicGain);

    trackVoice(src, [src, hp, lp, env]);
    src.start(time, Math.random() * 1.6, dur + 0.02);
  }

  function playVinylCrackle(time) {
    if (activeVoices >= MAX_VOICES) return;
    var src = ctx.createBufferSource();
    src.buffer = whiteBuf;

    var bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 3400 + Math.random() * 2400;
    bp.Q.value = 2.2;

    var env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, time);
    env.gain.linearRampToValueAtTime(
      0.011 + Math.random() * 0.008,
      time + 0.0015
    );
    env.gain.exponentialRampToValueAtTime(0.0001, time + 0.012);

    src.connect(bp);
    bp.connect(env);
    env.connect(musicGain);

    trackVoice(src, [src, bp, env]);
    src.start(time, Math.random() * 1.8, 0.018);
  }

  // --- Lookahead Pattern Scheduler ---
  function scheduleStep(step, baseTime) {
    var barIdx = Math.floor(step / 16) % BARS.length;
    var beatStep = step % 16;
    var bar = BARS[barIdx];

    // Gentle lo-fi swing on odd 16ths + slight micro-humanization
    var swing = beatStep % 2 === 1 ? SWING_SEC : 0;
    var t = baseTime + swing;

    // Rhodes chord hits: lush whole-bar chord + gentle syncopated re-voicing
    if (beatStep === 0) {
      playRhodesChord(bar.chord, t, STEP_SEC * 9.5, 0.072);
    } else if (beatStep === 10) {
      playRhodesChord(bar.chord.slice(1), t, STEP_SEC * 5.2, 0.044);
    }

    // Sparse dreamy top melody sparkle
    if (beatStep === 6 && Math.random() < 0.55) {
      var n1 = bar.melody[Math.floor(Math.random() * bar.melody.length)];
      playRhodesNote(n1, t + 0.01, STEP_SEC * 3.8, 0.036);
    } else if (beatStep === 14 && Math.random() < 0.4) {
      var n2 = bar.melody[(barIdx + 1) % bar.melody.length];
      playRhodesNote(n2, t, STEP_SEC * 2.6, 0.03);
    }

    // Soft bass groove
    if (beatStep === 0) {
      playBass(bar.bass, t, STEP_SEC * 5.5, 0.2);
    } else if (beatStep === 7 && barIdx % 2 === 1) {
      playBass(bar.altBass, t, STEP_SEC * 2.2, 0.13);
    } else if (beatStep === 10) {
      playBass(bar.bass, t, STEP_SEC * 3.4, 0.15);
    } else if (beatStep === 14 && Math.random() < 0.55) {
      playBass(bar.altBass, t, STEP_SEC * 1.8, 0.12);
    }

    // Brushed lo-fi drum kit
    if (beatStep === 0) {
      playKick(t, 0.22);
    } else if (beatStep === 7 && Math.random() < 0.55) {
      playKick(t + 0.008, 0.11);
    } else if (beatStep === 10) {
      playKick(t, 0.19);
    }

    if (beatStep === 4 || beatStep === 12) {
      playBrushSnare(t + 0.006, 0.095);
    } else if (beatStep === 15 && Math.random() < 0.45) {
      playBrushSnare(t, 0.036);
    }

    if (beatStep % 2 === 0) {
      var accent = beatStep % 4 === 0 ? 0.034 : 0.022;
      playBrushHat(
        t + Math.random() * 0.005,
        accent,
        beatStep === 14 && barIdx % 2 === 1
      );
    } else if (beatStep === 9 && Math.random() < 0.35) {
      playBrushHat(t, 0.016, false);
    }

    // Subtle organic vinyl/studio crackle texture
    if (Math.random() < 0.14) {
      playVinylCrackle(t + Math.random() * STEP_SEC * 0.8);
    }
  }

  function schedulerTick() {
    if (!enabled || !ctx || ctx.state !== 'running') return;
    if (typeof document !== 'undefined' && document.hidden) return;

    var now = ctx.currentTime;
    if (nextStepTime < now - 0.45) {
      nextStepTime = now + 0.04;
    }

    var steps = 0;
    while (nextStepTime < now + LOOKAHEAD_SEC && steps < 4) {
      scheduleStep(stepIndex, nextStepTime);
      stepIndex = (stepIndex + 1) % TOTAL_STEPS;
      nextStepTime += STEP_SEC;
      steps += 1;
    }
  }

  function stopScheduler() {
    if (schedTimer !== null) {
      clearInterval(schedTimer);
      schedTimer = null;
    }
  }

  // --- Public Music Toggle: window.score(on) ---
  const score = function (on) {
    var next = on === undefined ? !enabled : Boolean(on);
    if (next === enabled) return enabled;

    if (next) {
      if (!ensureContext()) return false;
      enabled = true;
      sessionId += 1;
      var mySession = sessionId;

      if (suspendTimer !== null) {
        clearTimeout(suspendTimer);
        suspendTimer = null;
      }

      var startPlayback = function () {
        if (!enabled || mySession !== sessionId || !ctx) return;
        var now = ctx.currentTime;
        masterGain.gain.cancelScheduledValues(now);
        masterGain.gain.setValueAtTime(
          Math.max(0.0001, masterGain.gain.value),
          now
        );
        masterGain.gain.linearRampToValueAtTime(0.88, now + 0.25);

        startAmbience();
        nextStepTime = now + 0.05;
        stopScheduler();
        schedTimer = setInterval(schedulerTick, SCHED_MS);
        schedulerTick();
      };

      if (ctx.state !== 'running') {
        try {
          var p = ctx.resume();
          if (p && typeof p.then === 'function') {
            p.then(startPlayback, function () {});
          } else {
            startPlayback();
          }
        } catch (_) {
          startPlayback();
        }
      } else {
        startPlayback();
      }
    } else {
      enabled = false;
      sessionId += 1;
      stopScheduler();
      stopAmbience();

      if (ctx && masterGain) {
        var now = ctx.currentTime;
        try {
          masterGain.gain.cancelScheduledValues(now);
          masterGain.gain.setValueAtTime(
            Math.max(0.0001, masterGain.gain.value),
            now
          );
          masterGain.gain.linearRampToValueAtTime(0.0001, now + 0.08);
        } catch {
          /* Audio node already stopped or disconnected. */
        }

        var offSession = sessionId;
        suspendTimer = setTimeout(function () {
          suspendTimer = null;
          if (
            !enabled &&
            offSession === sessionId &&
            ctx &&
            ctx.state === 'running'
          ) {
            try {
              var sp = ctx.suspend();
              if (sp && typeof sp.catch === 'function')
                sp.catch(function () {});
            } catch {
              /* Audio node already stopped or disconnected. */
            }
          }
        }, 120);
      }
    }

    return enabled;
  };

  // --- SFX Helpers ---
  function sfxTone(freq, time, dur, type, vol, toFreq, useReverb) {
    if (activeVoices >= MAX_VOICES) return;
    var osc = ctx.createOscillator();
    osc.type = type || 'sine';
    osc.frequency.setValueAtTime(freq, time);
    if (toFreq) osc.frequency.exponentialRampToValueAtTime(toFreq, time + dur);

    var env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, time);
    env.gain.linearRampToValueAtTime(vol, time + 0.008);
    env.gain.exponentialRampToValueAtTime(0.0001, time + dur);

    osc.connect(env);
    env.connect(sfxGain);
    if (useReverb) env.connect(reverbSend);

    trackVoice(osc, [osc, env]);
    osc.start(time);
    osc.stop(time + dur + 0.03);
  }

  function canTriggerCue(kind, minGapMs) {
    var nowMs = Date.now();
    if (lastCueAt[kind] && nowMs - lastCueAt[kind] < minGapMs) return false;
    lastCueAt[kind] = nowMs;
    return true;
  }

  // --- Public Sound Effects: window.cue(kind) ---
  const cue = function (kind) {
    if (!enabled || !ctx || ctx.state !== 'running') return;
    if (typeof document !== 'undefined' && document.hidden) return;
    if (activeVoices >= MAX_VOICES) return;

    var k = String(kind || '').toLowerCase();
    var now = ctx.currentTime;

    if (k === 'dispatch') {
      if (!canTriggerCue(k, 70)) return;
      // Bright robotic task-launch two-step chime + tiny click
      sfxTone(523.25, now, 0.14, 'triangle', 0.11, 528, true);
      sfxTone(783.99, now + 0.065, 0.24, 'sine', 0.12, null, true);
      sfxTone(1567.98, now + 0.065, 0.12, 'sine', 0.035, null, false);
    } else if (k === 'complete') {
      if (!canTriggerCue(k, 100)) return;
      // Cozy Fmaj9 upward arpeggio resolution
      var notes = [65, 69, 72, 76, 79];
      for (var i = 0; i < notes.length; i++) {
        sfxTone(
          midiHz(notes[i]),
          now + i * 0.055,
          0.36 - i * 0.02,
          'sine',
          0.085,
          null,
          true
        );
      }
    } else if (k === 'error') {
      if (!canTriggerCue(k, 110)) return;
      // Soft muted descending double-tone (friendly lo-fi alert)
      var lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 680;
      lp.connect(sfxGain);

      var osc1 = ctx.createOscillator();
      osc1.type = 'sawtooth';
      osc1.frequency.setValueAtTime(293.66, now);
      osc1.frequency.setValueAtTime(233.08, now + 0.11);

      var env1 = ctx.createGain();
      env1.gain.setValueAtTime(0.0001, now);
      env1.gain.linearRampToValueAtTime(0.09, now + 0.01);
      env1.gain.exponentialRampToValueAtTime(0.025, now + 0.105);
      env1.gain.linearRampToValueAtTime(0.085, now + 0.12);
      env1.gain.exponentialRampToValueAtTime(0.0001, now + 0.32);

      osc1.connect(env1);
      env1.connect(lp);
      trackVoice(osc1, [osc1, env1, lp]);
      osc1.start(now);
      osc1.stop(now + 0.35);
    } else if (k === 'type') {
      if (!canTriggerCue(k, 45)) return;
      // Crisp mechanical keycap tick
      var nSrc = ctx.createBufferSource();
      nSrc.buffer = whiteBuf;

      var bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 2300 + Math.random() * 1200;
      bp.Q.value = 2.4;

      var nEnv = ctx.createGain();
      nEnv.gain.setValueAtTime(0.0001, now);
      nEnv.gain.linearRampToValueAtTime(0.065, now + 0.002);
      nEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.018);

      nSrc.connect(bp);
      bp.connect(nEnv);
      nEnv.connect(sfxGain);
      trackVoice(nSrc, [nSrc, bp, nEnv]);
      nSrc.start(now, Math.random() * 1.5, 0.024);

      sfxTone(
        540 + Math.random() * 220,
        now,
        0.022,
        'triangle',
        0.032,
        240,
        false
      );
    } else if (k === 'car') {
      if (!canTriggerCue(k, 450)) return;
      // Distant passing street car with soft Doppler sweep & stereo pan
      var dur = 0.85;
      var cSrc = ctx.createBufferSource();
      cSrc.buffer = pinkBuf;

      var cFilter = ctx.createBiquadFilter();
      cFilter.type = 'bandpass';
      cFilter.frequency.setValueAtTime(520, now);
      cFilter.frequency.exponentialRampToValueAtTime(240, now + dur);
      cFilter.Q.value = 0.9;

      var cEnv = ctx.createGain();
      cEnv.gain.setValueAtTime(0.0001, now);
      cEnv.gain.linearRampToValueAtTime(0.11, now + dur * 0.42);
      cEnv.gain.exponentialRampToValueAtTime(0.0001, now + dur);

      var panner = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
      var nodes = [cSrc, cFilter, cEnv];
      cSrc.connect(cFilter);
      cFilter.connect(cEnv);
      if (panner) {
        var dir = Math.random() < 0.5 ? -1 : 1;
        panner.pan.setValueAtTime(-0.65 * dir, now);
        panner.pan.linearRampToValueAtTime(0.65 * dir, now + dur);
        cEnv.connect(panner);
        panner.connect(sfxGain);
        nodes.push(panner);
      } else {
        cEnv.connect(sfxGain);
      }
      trackVoice(cSrc, nodes);
      cSrc.start(now, Math.random() * 1.5, dur + 0.05);

      // Soft engine hum Doppler drop
      sfxTone(98, now, dur * 0.92, 'sine', 0.045, 70, false);
    } else if (k === 'rain') {
      if (!canTriggerCue(k, 380)) return;
      // Short cozy rain-on-window burst + delicate droplet pings
      var rDur = 0.82;
      var rSrc = ctx.createBufferSource();
      rSrc.buffer = pinkBuf;

      var rBp = ctx.createBiquadFilter();
      rBp.type = 'bandpass';
      rBp.frequency.value = 2400;
      rBp.Q.value = 0.65;

      var rEnv = ctx.createGain();
      rEnv.gain.setValueAtTime(0.0001, now);
      rEnv.gain.linearRampToValueAtTime(0.085, now + 0.18);
      rEnv.gain.setValueAtTime(0.08, now + 0.48);
      rEnv.gain.exponentialRampToValueAtTime(0.0001, now + rDur);

      rSrc.connect(rBp);
      rBp.connect(rEnv);
      rEnv.connect(sfxGain);
      rEnv.connect(reverbSend);
      trackVoice(rSrc, [rSrc, rBp, rEnv]);
      rSrc.start(now, Math.random() * 1.6, rDur + 0.05);

      for (var d = 0; d < 5; d++) {
        var dt = now + 0.08 + d * 0.11 + Math.random() * 0.07;
        var df = 1900 + Math.random() * 1700;
        sfxTone(df, dt, 0.032, 'sine', 0.022, df * 1.18, true);
      }
    } else if (k === 'approve') {
      if (!canTriggerCue(k, 90)) return;
      // Warm trade/PR approval double harmonic chime
      sfxTone(midiHz(67), now, 0.22, 'sine', 0.085, null, true);
      sfxTone(midiHz(74), now + 0.015, 0.22, 'triangle', 0.045, null, true);
      sfxTone(midiHz(72), now + 0.075, 0.34, 'sine', 0.095, null, true);
      sfxTone(midiHz(79), now + 0.085, 0.36, 'sine', 0.075, null, true);
      sfxTone(midiHz(83), now + 0.1, 0.28, 'sine', 0.04, null, true);
    }
  };
  return {
    score,
    cue,
    destroy() {
      controller.abort();
      score(false);
      clearTimeout(suspendTimer);
      clearInterval(schedTimer);
      void ctx?.close();
    },
  };
}
