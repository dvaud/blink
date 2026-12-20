import { afterEach, describe, expect, it, vi } from "vitest";
import { CHIME_OPTIONS, chime, preloadChime, resetChimeForTests } from "./chime";

function makeFakeAudio() {
  const started: string[] = [];
  const stopped: string[] = [];
  let decodeCount = 0;
  const fakeBuffer = { duration: 2.4 } as AudioBuffer;

  const makeParam = () => ({
    value: 1,
    setValueAtTime: vi.fn(),
    exponentialRampToValueAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn(),
    cancelScheduledValues: vi.fn(),
  });

  const makeGain = () => ({
    gain: makeParam(),
    connect: vi.fn().mockReturnThis(),
  });

  class FakeAudioContext {
    state = "running";
    currentTime = 0;
    destination = {};
    resume = vi.fn().mockResolvedValue(undefined);
    createGain = vi.fn(makeGain);
    createOscillator = vi.fn(() => {
      const id = `osc-${started.length}`;
      return {
        type: "sine",
        frequency: { value: 0 },
        connect: vi.fn().mockReturnThis(),
        start: vi.fn(() => started.push(id)),
        stop: vi.fn(() => stopped.push(id)),
      };
    });
    createBufferSource = vi.fn(() => {
      const id = `buf-${started.length}`;
      return {
        buffer: null as AudioBuffer | null,
        onended: null as (() => void) | null,
        connect: vi.fn().mockReturnThis(),
        start: vi.fn(() => started.push(id)),
        stop: vi.fn(() => stopped.push(id)),
      };
    });
    decodeAudioData = vi.fn(async () => {
      decodeCount += 1;
      return fakeBuffer;
    });
  }

  return { FakeAudioContext, started, stopped, decodeCount: () => decodeCount };
}

afterEach(() => {
  resetChimeForTests();
  vi.unstubAllGlobals();
});

describe("chime", () => {
  it("lists kalimba first as the default option alongside marimba, felt piano and modern", () => {
    expect(CHIME_OPTIONS.map((o) => o.value)).toEqual(["kalimba", "marimba", "feltPiano", "modern"]);
  });

  it("synthesises the modern two-note chime without fetching any audio file", async () => {
    const fake = makeFakeAudio();
    const fetchSpy = vi.fn();
    vi.stubGlobal("AudioContext", fake.FakeAudioContext);
    vi.stubGlobal("fetch", fetchSpy);

    await chime("modern");

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(fake.started).toHaveLength(2);
  });

  it("caches decoded sample buffers across preload and playback", async () => {
    const fake = makeFakeAudio();
    const fetchSpy = vi.fn(async () => ({ ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(8) }));
    vi.stubGlobal("AudioContext", fake.FakeAudioContext);
    vi.stubGlobal("fetch", fetchSpy);

    preloadChime("kalimba");
    await chime("kalimba");
    await chime("kalimba");

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fake.decodeCount()).toBe(1);
    expect(fake.started).toHaveLength(2);
    // The second chime fades out and stops the first before starting.
    expect(fake.stopped).toHaveLength(1);
  });

  it("drops a stale sample decode when another chime is chosen before it finishes", async () => {
    const fake = makeFakeAudio();
    let resolveFetch!: (value: unknown) => void;
    const fetchSpy = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve;
        }),
    );
    vi.stubGlobal("AudioContext", fake.FakeAudioContext);
    vi.stubGlobal("fetch", fetchSpy);

    const first = chime("marimba");
    await chime("modern");
    resolveFetch({ ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(8) });
    await first;

    // Only the two modern oscillators started; the late marimba decode was ignored.
    expect(fake.started.filter((id) => id.startsWith("buf-"))).toHaveLength(0);
    expect(fake.started.filter((id) => id.startsWith("osc-"))).toHaveLength(2);
  });

  it("resumes an interrupted AudioContext before playing", async () => {
    const fake = makeFakeAudio();
    const created: InstanceType<typeof fake.FakeAudioContext>[] = [];
    class InterruptedAudioContext extends fake.FakeAudioContext {
      constructor() {
        super();
        this.state = "interrupted";
        created.push(this);
      }
    }
    vi.stubGlobal("AudioContext", InterruptedAudioContext);

    await chime("modern");

    expect(created).toHaveLength(1);
    expect(created[0].resume).toHaveBeenCalledTimes(1);
    expect(fake.started).toHaveLength(2);
  });
});
