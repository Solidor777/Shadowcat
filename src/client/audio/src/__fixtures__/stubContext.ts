import { vi } from "vitest";
import type {
  AudioBufferLike,
  AudioContextLike,
  AudioParamLike,
  BiquadFilterNodeLike,
  BufferSourceNodeLike,
  GainNodeLike,
  MediaElementLike,
  MediaElementSourceNodeLike,
  PannerNodeLike,
  WasmOpusDecoderLike,
} from "../context";
import { PlaybackGate } from "../playback-gate";

/** `stubParam`'s return shape: the param with the line its last scheduled ramp follows. */
export interface StubParam extends AudioParamLike {
  /** What the scheduled set and ramp make the value at a time.
   * @param time The context time, seconds.
   * @returns The value. */
  at(time: number): number;
}

/** An `AudioParamLike` whose every write goes through to `value`, so a test can read the last target
 * back, and which answers where a set followed by a linear ramp is at any time.
 * @param value The starting value.
 * @returns The stub param.
 * @example
 * ```ts
 * import { stubParam } from "../__fixtures__/stubContext";
 * stubParam(1).at(5); // 1
 * ```
 */
export function stubParam(value: number): StubParam {
  let line = { from: value, start: 0, to: value, end: 0 };
  return {
    value,
    setTargetAtTime(target: number): void {
      this.value = target;
    },
    setValueAtTime(next: number, time: number): void {
      this.value = next;
      line = { from: next, start: time, to: next, end: time };
    },
    linearRampToValueAtTime(next: number, time: number): void {
      this.value = next;
      line = { from: line.to, start: line.end, to: next, end: time };
    },
    cancelScheduledValues: () => {},
    at: (time) =>
      time >= line.end ? line.to : line.from + ((line.to - line.from) * (time - line.start)) / (line.end - line.start),
  };
}

/** A no-op `GainNodeLike` over `stubParam`.
 * @returns The stub node.
 * @example
 * ```ts
 * import { stubAudioContext } from "../__fixtures__/stubContext";
 * stubAudioContext().createGain().gain.value; // 1
 * ```
 */
export function stubGain(): GainNodeLike {
  return {
    gain: stubParam(1),
    connect: () => {},
    disconnect: () => {},
  };
}

/** A no-op `PannerNodeLike` over `stubParam`.
 * @returns The stub node.
 * @example
 * ```ts
 * import { stubAudioContext } from "../__fixtures__/stubContext";
 * stubAudioContext().createStereoPanner().pan.value; // 0
 * ```
 */
function stubPanner(): PannerNodeLike {
  return {
    pan: stubParam(0),
    connect: () => {},
    disconnect: () => {},
  };
}

/** A `BiquadFilterNodeLike` whose `connect`/`disconnect` are spies.
 * @returns The stub node.
 * @example
 * ```ts
 * import { stubAudioContext } from "../__fixtures__/stubContext";
 * stubAudioContext().createBiquadFilter().type; // "lowpass"
 * ```
 */
function stubBiquad(): BiquadFilterNodeLike {
  return {
    type: "lowpass",
    frequency: stubParam(350),
    connect: vi.fn(),
    disconnect: vi.fn(),
  };
}

/** A minimal `AudioBufferLike` for the stub context: carries the duration/sampleRate the
 * buffered-loop math reads; `copyToChannel` is a no-op (nothing renders in Node).
 * @param durationSecs The buffer's duration, seconds.
 * @param channels The buffer's channel count (drives the LRU byte estimate).
 * @param sampleRate The buffer's sample rate, Hz.
 * @returns The stub buffer.
 * @example
 * ```ts
 * import { stubBuffer } from "../__fixtures__/stubContext";
 * stubBuffer(1).duration; // 1
 * ```
 */
export function stubBuffer(durationSecs: number, sampleRate = 48_000, channels = 1): AudioBufferLike {
  return {
    duration: durationSecs,
    sampleRate,
    numberOfChannels: channels,
    /** No-op channel write (nothing renders in Node).
     * @example
     * ```
     * // stub member; nothing to call
     * ```
     */
    copyToChannel: () => {},
  };
}

/** `stubAudioContext`'s return shape: the stub context plus its captured nodes. */
export interface StubAudioContext extends AudioContextLike {
  /** How the next `resume()` behaves: `"resolve"` runs the context, `"reject"` refuses (a
   * browser demanding a gesture), `"pend"` never settles (WebKit before a gesture). */
  resumeMode: "resolve" | "reject" | "pend";
  /** How many times `resume()` was called. */
  resumeCalls: number;
  /** Change the running state as the browser would, then fire `onstatechange`.
   * @param next The new state. */
  setState(next: "suspended" | "running" | "closed" | "interrupted"): void;
  /** The stub's audio clock, seconds — writable so a test can advance it with the server clock
   * or freeze it to model a suspended context. */
  currentTime: number;
  /** Every buffer source the stub created, in creation order (spy targets). */
  sources: BufferSourceNodeLike[];
  /** Every gain node the stub created, in creation order (spy targets). */
  gains: GainNodeLike[];
  /** Every stereo panner the stub created, in creation order (spy targets). */
  panners: PannerNodeLike[];
  /** Every biquad filter the stub created, in creation order (spy targets). */
  filters: BiquadFilterNodeLike[];
  /** Every media-element source the stub created, in creation order (spy targets). */
  mediaSources: MediaElementSourceNodeLike[];
}

/** A fully in-memory `AudioContextLike` for Node-environment tests — no real Web Audio, no
 * jsdom. `decodeAudioData` returns a 1-second `stubBuffer` (never actually decoded);
 * `createBuffer` likewise. Every created buffer source is captured in `sources` so a test can
 * spy on `start`/`stop`/`loop`/`playbackRate`.
 * @returns The stub context plus its `sources` spy list.
 * @example
 * ```ts
 * import { stubAudioContext } from "../__fixtures__/stubContext";
 * stubAudioContext().state; // "suspended"
 * ```
 */
export function stubAudioContext(): StubAudioContext {
  /** The stub's current running state. */
  let state: "suspended" | "running" | "closed" | "interrupted" = "suspended";
  const sources: BufferSourceNodeLike[] = [];
  const gains: GainNodeLike[] = [];
  const panners: PannerNodeLike[] = [];
  const filters: BiquadFilterNodeLike[] = [];
  const mediaSources: MediaElementSourceNodeLike[] = [];
  const stub: StubAudioContext = {
    sources,
    gains,
    panners,
    filters,
    mediaSources,
    resumeMode: "resolve",
    resumeCalls: 0,
    setState(next): void {
      state = next;
      stub.onstatechange?.(new Event("statechange"));
    },
    onstatechange: null,
    /** The stub's running state (flips to `"running"` on a resolving `resume`).
     * @returns The state.
     * @example
     * ```
     * // stub member; read by engine tests
     * ```
     */
    get state() {
      return state;
    },
    currentTime: 0,
    destination: { __destination: true },
    createGain: () => {
      const node = stubGain();
      gains.push(node);
      return node;
    },
    createStereoPanner: () => {
      const node = stubPanner();
      panners.push(node);
      return node;
    },
    createBiquadFilter: () => {
      const node = stubBiquad();
      filters.push(node);
      return node;
    },
    createBufferSource: (): BufferSourceNodeLike => {
      const source: BufferSourceNodeLike = {
        buffer: null,
        loop: false,
        loopStart: 0,
        loopEnd: 0,
        playbackRate: stubParam(1),
        connect: () => {},
        disconnect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
        onended: null,
      };
      sources.push(source);
      return source;
    },
    createBuffer: (channels: number, frames: number, sampleRate: number) =>
      stubBuffer(frames / sampleRate, sampleRate, channels),
    createMediaElementSource: (): MediaElementSourceNodeLike => {
      const source: MediaElementSourceNodeLike = {
        connect: () => {},
        disconnect: vi.fn(),
      };
      mediaSources.push(source);
      return source;
    },
    decodeAudioData: async () => stubBuffer(1),
    resume: async () => {
      stub.resumeCalls++;
      if (stub.resumeMode === "pend") return new Promise<void>(() => {});
      if (stub.resumeMode === "reject") {
        const error = new Error("resume() requires a user gesture");
        error.name = "NotAllowedError";
        throw error;
      }
      stub.setState("running");
    },
    close: async () => stub.setState("closed"),
  };
  return stub;
}

/** `stubMediaElement`'s return shape: the element with a writable `paused` flag. */
export interface StubMediaElement extends MediaElementLike {
  /** Whether the stub is paused; `play()` clears it and `pause()` sets it. */
  paused: boolean;
  /** Whether the stub is mid-seek; `false` (a `currentTime` write lands at once) until a test sets it. */
  seeking: boolean;
  /** The stub resource's length, seconds; `NaN` (no metadata) until a test sets it. */
  duration: number;
}

/** A minimal `MediaElementLike` stub for `TrackPlayer` tests.
 * @returns The stub element (`canPlayType` answers `"probably"` to everything).
 * @example
 * ```ts
 * import { stubMediaElement } from "../__fixtures__/stubContext";
 * stubMediaElement().canPlayType("audio/ogg"); // "probably"
 * ```
 */
export function stubMediaElement(): StubMediaElement {
  const el: StubMediaElement = {
    src: "",
    currentTime: 0,
    seeking: false,
    duration: Number.NaN,
    playbackRate: 1,
    volume: 1,
    loop: false,
    paused: true,
    play: async () => {
      el.paused = false;
      el.onplaying?.(new Event("playing"));
    },
    pause: () => {
      el.paused = true;
    },
    load: () => {},
    onended: null,
    onerror: null,
    onloadedmetadata: null,
    onplaying: null,
    canPlayType: () => "probably",
  };
  return el;
}

/** A `PlaybackGate` that reports nothing, for tests of a player in isolation.
 * @returns The gate.
 * @example
 * ```ts
 * import { quietGate } from "../__fixtures__/stubContext";
 * quietGate().release();
 * ```
 */
export function quietGate(): PlaybackGate {
  return new PlaybackGate(() => {});
}

/** A minimal `WasmOpusDecoderLike` stub: reports one second of stereo PCM at 48 kHz.
 * @returns The stub decoder.
 * @example
 * ```ts
 * import { stubWasmDecoder } from "../__fixtures__/stubContext";
 * const pcm = await (await stubWasmDecoder()).decodeFile(new Uint8Array(0));
 * pcm.channelData.length; // 2
 * ```
 */
export function stubWasmDecoder(): WasmOpusDecoderLike {
  return {
    decodeFile: async () => ({
      channelData: [new Float32Array(48_000), new Float32Array(48_000)],
      sampleRate: 48_000,
    }),
    free: () => {},
  };
}

/** Bytes starting with the Ogg page magic, for the WASM-fallback path.
 * @returns Four OggS magic bytes plus padding.
 * @example
 * ```ts
 * import { oggBytes } from "../__fixtures__/stubContext";
 * new Uint8Array(oggBytes())[0]; // 0x4f ("O")
 * ```
 */
export function oggBytes(): ArrayBuffer {
  const bytes = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 1, 2, 3, 4]);
  return bytes.buffer;
}

/** Bytes that are NOT Ogg, for the native-decode path.
 * @returns Four RIFF magic bytes plus padding.
 * @example
 * ```ts
 * import { wavBytes } from "../__fixtures__/stubContext";
 * new Uint8Array(wavBytes())[0]; // 0x52 ("R")
 * ```
 */
export function wavBytes(): ArrayBuffer {
  const bytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4]);
  return bytes.buffer;
}
