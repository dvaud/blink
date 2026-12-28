// The settings window applies each change as it is made. Changes are kept as patches and saved
// one after another, each applied to what is in effect at that moment, so a change the app
// rejects is dropped on its own and never takes the changes made after it down with it.

export type Patch<T> = (value: T) => T;

export interface QueueState<T> {
  /** What is in effect, as the app last confirmed it. */
  saved: T;
  /** What the controls show: `saved` with every change still waiting or being saved. */
  draft: T;
  /** Why a change was rejected; kept until the user makes another change. */
  error: unknown;
}

/** A copy a patch may change. Not `structuredClone`: the WebKit of macOS 12.0 to 12.2 has none. */
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value));

const same = <T>(a: T, b: T) => JSON.stringify(a) === JSON.stringify(b);

export class SettingsQueue<T> {
  private saved: T;
  private patches: { patch: Patch<T>; done: (saved: boolean) => void }[] = [];
  private running: Promise<void> | null = null;
  private error: unknown = null;

  constructor(
    saved: T,
    private readonly save: (value: T) => Promise<T>,
    private readonly onState: (state: QueueState<T>) => void,
  ) {
    this.saved = saved;
  }

  get state(): QueueState<T> {
    const draft = this.patches.reduce((value, { patch }) => patch(copy(value)), this.saved);
    return { saved: this.saved, draft, error: this.error };
  }

  /**
   * Shows the change at once and saves it after the ones before it. Resolves with whether it is
   * in effect: true once saved (or when it changed nothing), false when it was rejected.
   */
  change(patch: Patch<T>): Promise<boolean> {
    const result = new Promise<boolean>((done) => this.patches.push({ patch, done }));
    this.error = null;
    this.onState(this.state);
    this.start();
    return result;
  }

  private start() {
    this.running ??= this.run().finally(() => {
      this.running = null;
      // A change that came in as the last save finished.
      if (this.patches.length > 0) this.start();
    });
  }

  /** Resolves once every change made so far has been saved or rejected. */
  async settled(): Promise<void> {
    while (this.running) await this.running;
  }

  private async run() {
    while (this.patches.length > 0) {
      const { patch, done } = this.patches[0];
      const next = patch(copy(this.saved));
      if (same(next, this.saved)) {
        this.patches.shift();
        if (this.error !== null) {
          this.error = null;
          this.onState(this.state);
        }
        done(true);
        continue;
      }
      let saved = true;
      try {
        this.saved = await this.save(next);
        this.error = null;
      } catch (err) {
        this.error = err;
        saved = false;
      }
      this.patches.shift();
      this.onState(this.state);
      done(saved);
    }
  }
}
