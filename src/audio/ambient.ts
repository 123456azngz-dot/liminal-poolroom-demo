export interface AmbientAudioEngine {
  /** 必须在用户点击「开始探索」后调用以解锁音频 */
  start: () => Promise<void>;
  playFootstep: (inWater: boolean) => void;
  setMuted: (muted: boolean) => void;
  isMuted: () => boolean;
  dispose: () => void;
}

/**
 * 程序化生成空旷瓷砖泳池厅的立体声脉冲响应（用于 ConvolverNode 混响）
 */
function createPoolHallImpulse(ctx: AudioContext, duration = 2.6, decay = 2.3): AudioBuffer {
  const sampleRate = ctx.sampleRate;
  const length = Math.floor(sampleRate * duration);
  const buffer = ctx.createBuffer(2, length, sampleRate);

  for (let ch = 0; ch < 2; ch++) {
    const data = buffer.getChannelData(ch);
    let lp = 0;
    for (let i = 0; i < length; i++) {
      const t = i / length;
      const env = Math.pow(1 - t, decay);
      const white = Math.random() * 2 - 1;
      // 模拟瓷砖大厅的柔和衰减低通特征
      lp = lp * 0.58 + white * 0.42;
      data[i] = lp * env * 0.55;
    }

    // 注入几组早期墙面反射，增强空旷室内建筑感
    const reflections = [0.018, 0.037, 0.064, 0.095, 0.142];
    for (let r = 0; r < reflections.length; r++) {
      const idx = Math.floor((reflections[r] + ch * 0.004) * sampleRate);
      if (idx < length) {
        data[idx] += (0.28 / (r + 1)) * (r % 2 === 0 ? 1 : -1);
      }
    }
  }

  return buffer;
}

/**
 * 生成可循环的粉红噪声音频缓冲（用于潮湿空气底噪与踩水声）
 */
function createPinkNoiseBuffer(ctx: AudioContext, seconds = 4): AudioBuffer {
  const length = Math.floor(ctx.sampleRate * seconds);
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const out = buffer.getChannelData(0);

  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  let b3 = 0;
  let b4 = 0;
  let b5 = 0;
  let b6 = 0;

  for (let i = 0; i < length; i++) {
    const white = Math.random() * 2 - 1;
    b0 = 0.99886 * b0 + white * 0.0555179;
    b1 = 0.99332 * b1 + white * 0.0750759;
    b2 = 0.96900 * b2 + white * 0.1538520;
    b3 = 0.86650 * b3 + white * 0.3104856;
    b4 = 0.55000 * b4 + white * 0.5329522;
    b5 = -0.7616 * b5 - white * 0.0168980;
    out[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.06;
    b6 = white * 0.115926;
  }

  return buffer;
}

/**
 * WebAudio 纯合成环境音引擎（零外部音频文件）
 */
export function createAmbientAudio(): AmbientAudioEngine {
  let ctx: AudioContext | null = null;
  let masterGain: GainNode | null = null;
  let dryBus: GainNode | null = null;
  let reverbBus: GainNode | null = null;
  let noiseBuffer: AudioBuffer | null = null;
  let started = false;
  let muted = false;
  let dripTimer: number | null = null;

  const scheduleNextDrip = (): void => {
    if (!started || !ctx || !reverbBus) return;
    const delayMs = 3800 + Math.random() * 6200;
    dripTimer = window.setTimeout(() => {
      playDistantDrip();
      scheduleNextDrip();
    }, delayMs);
  };

  const playDistantDrip = (): void => {
    if (!ctx || !reverbBus || muted || ctx.state !== 'running') return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const panner = typeof ctx.createStereoPanner === 'function' ? ctx.createStereoPanner() : null;

    const baseFreq = 860 + Math.random() * 480;
    osc.type = 'sine';
    osc.frequency.setValueAtTime(baseFreq, now);
    osc.frequency.exponentialRampToValueAtTime(baseFreq * 1.62, now + 0.058);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.032 + Math.random() * 0.018, now + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.075);

    osc.connect(gain);
    if (panner) {
      panner.pan.value = (Math.random() - 0.5) * 1.4;
      gain.connect(panner);
      panner.connect(reverbBus);
    } else {
      gain.connect(reverbBus);
    }

    osc.start(now);
    osc.stop(now + 0.09);
  };

  const start = async (): Promise<void> => {
    if (started) {
      if (ctx && ctx.state === 'suspended') {
        await ctx.resume();
      }
      return;
    }

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    ctx = new AudioCtx();
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }

    masterGain = ctx.createGain();
    masterGain.gain.setValueAtTime(0.0001, ctx.currentTime);
    masterGain.gain.exponentialRampToValueAtTime(muted ? 0.0001 : 0.72, ctx.currentTime + 1.2);
    masterGain.connect(ctx.destination);

    dryBus = ctx.createGain();
    dryBus.gain.value = 0.65;
    dryBus.connect(masterGain);

    // 瓷砖大厅混响母线
    const convolver = ctx.createConvolver();
    convolver.buffer = createPoolHallImpulse(ctx);
    reverbBus = ctx.createGain();
    reverbBus.gain.value = 0.58;
    reverbBus.connect(convolver);
    convolver.connect(masterGain);

    noiseBuffer = createPinkNoiseBuffer(ctx, 4);

    // 1. 潮湿空旷室内空气底噪 + 水面微弱共鸣
    const airSrc = ctx.createBufferSource();
    airSrc.buffer = noiseBuffer;
    airSrc.loop = true;

    const airFilter = ctx.createBiquadFilter();
    airFilter.type = 'bandpass';
    airFilter.frequency.value = 340;
    airFilter.Q.value = 0.7;

    const airGain = ctx.createGain();
    airGain.gain.value = 0.14;

    airSrc.connect(airFilter);
    airFilter.connect(airGain);
    airGain.connect(dryBus);
    airGain.connect(reverbBus);
    airSrc.start();

    // 2. 轻微柔和的荧光灯电流嗡鸣（60Hz + 120Hz，克制低音量）
    const humBase = ctx.createOscillator();
    humBase.type = 'sine';
    humBase.frequency.value = 60;

    const humHarmonic = ctx.createOscillator();
    humHarmonic.type = 'triangle';
    humHarmonic.frequency.value = 120;

    const humFilter = ctx.createBiquadFilter();
    humFilter.type = 'lowpass';
    humFilter.frequency.value = 210;

    const humGain = ctx.createGain();
    humGain.gain.value = 0.018;

    humBase.connect(humFilter);
    humHarmonic.connect(humFilter);
    humFilter.connect(humGain);
    humGain.connect(dryBus);

    humBase.start();
    humHarmonic.start();

    // 3. 缓慢起伏的低频大厅空间共振
    const lfo = ctx.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.value = 0.09;
    const lfoGain = ctx.createGain();
    lfoGain.gain.value = 65;
    lfo.connect(lfoGain);
    lfoGain.connect(airFilter.frequency);
    lfo.start();

    started = true;
    scheduleNextDrip();
  };

  const playFootstep = (inWater: boolean): void => {
    if (!started || !ctx || !dryBus || !reverbBus || !noiseBuffer || muted) return;
    if (ctx.state !== 'running') return;

    const now = ctx.currentTime;

    if (!inWater) {
      // 干瓷砖脚步声：清脆短促的瓷砖轻踏 + 大厅回声
      const noise = ctx.createBufferSource();
      noise.buffer = noiseBuffer;
      const startOffset = Math.random() * 2.5;

      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 1450 + Math.random() * 420;
      bp.Q.value = 2.2;

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, now);
      env.gain.linearRampToValueAtTime(0.16, now + 0.005);
      env.gain.exponentialRampToValueAtTime(0.0001, now + 0.055);

      noise.connect(bp);
      bp.connect(env);
      env.connect(dryBus);
      env.connect(reverbBus);
      noise.start(now, startOffset, 0.07);

      // 轻微足跟低频轻响
      const thud = ctx.createOscillator();
      thud.type = 'sine';
      thud.frequency.setValueAtTime(140 + Math.random() * 20, now);
      thud.frequency.exponentialRampToValueAtTime(62, now + 0.048);

      const thudGain = ctx.createGain();
      thudGain.gain.setValueAtTime(0.055, now);
      thudGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.055);

      thud.connect(thudGain);
      thudGain.connect(dryBus);
      thud.start(now);
      thud.stop(now + 0.065);
    } else {
      // 浅水踩水声：柔和拨水白/粉噪 + 气泡水声滑音 + 泳池混响
      const splash = ctx.createBufferSource();
      splash.buffer = noiseBuffer;
      const offset = Math.random() * 2.5;

      const splashFilter = ctx.createBiquadFilter();
      splashFilter.type = 'bandpass';
      splashFilter.frequency.setValueAtTime(620 + Math.random() * 180, now);
      splashFilter.frequency.exponentialRampToValueAtTime(1480 + Math.random() * 260, now + 0.07);
      splashFilter.frequency.exponentialRampToValueAtTime(520, now + 0.24);
      splashFilter.Q.value = 1.3;

      const splashGain = ctx.createGain();
      splashGain.gain.setValueAtTime(0.0001, now);
      splashGain.gain.linearRampToValueAtTime(0.32, now + 0.025);
      splashGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.26);

      splash.connect(splashFilter);
      splashFilter.connect(splashGain);
      splashGain.connect(dryBus);
      splashGain.connect(reverbBus);
      splash.start(now, offset, 0.28);

      // 轻柔的水泡拨动声
      const bubble = ctx.createOscillator();
      bubble.type = 'sine';
      const bf = 280 + Math.random() * 140;
      bubble.frequency.setValueAtTime(bf, now + 0.015);
      bubble.frequency.exponentialRampToValueAtTime(bf * 1.9, now + 0.11);

      const bGain = ctx.createGain();
      bGain.gain.setValueAtTime(0.0001, now + 0.015);
      bGain.gain.linearRampToValueAtTime(0.04, now + 0.032);
      bGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.12);

      bubble.connect(bGain);
      bGain.connect(reverbBus);
      bubble.start(now + 0.015);
      bubble.stop(now + 0.13);
    }
  };

  const setMuted = (nextMuted: boolean): void => {
    muted = nextMuted;
    if (ctx && masterGain) {
      const now = ctx.currentTime;
      masterGain.gain.cancelScheduledValues(now);
      masterGain.gain.setTargetAtTime(muted ? 0.0001 : 0.72, now, 0.06);
    }
  };

  const isMuted = (): boolean => muted;

  const dispose = (): void => {
    if (dripTimer !== null) {
      window.clearTimeout(dripTimer);
      dripTimer = null;
    }
    if (ctx) {
      void ctx.close();
      ctx = null;
    }
    started = false;
  };

  return {
    start,
    playFootstep,
    setMuted,
    isMuted,
    dispose,
  };
}
