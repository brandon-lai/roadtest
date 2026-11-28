export interface QueueJobOptions {
  /** The job never shares its key: it waits for the key to go idle and holds it alone while it runs. */
  exclusive?: boolean;
}

export interface ProviderQueueOptions {
  /** Max concurrent non-exclusive jobs per key; keys not listed use `defaultConcurrency`. */
  concurrency?: Partial<Record<string, number>>;
  defaultConcurrency?: number;
}

interface Pending {
  exclusive: boolean;
  start: () => void;
}

interface Lane {
  running: number;
  exclusiveRunning: boolean;
  waiting: Pending[];
}

/**
 * Runs jobs keyed by provider. Order is strict FIFO per key: a job never
 * overtakes an earlier one, so a waiting exclusive job also holds back the
 * jobs queued behind it until it has run.
 */
export class ProviderQueue {
  private readonly lanes = new Map<string, Lane>();
  private readonly limits: Partial<Record<string, number>>;
  private readonly defaultLimit: number;

  constructor(options: ProviderQueueOptions = {}) {
    this.limits = options.concurrency ?? {};
    this.defaultLimit = options.defaultConcurrency ?? 1;
  }

  limit(key: string): number {
    return Math.max(1, Math.floor(this.limits[key] ?? this.defaultLimit));
  }

  run<T>(key: string, job: () => Promise<T>, options: QueueJobOptions = {}): Promise<T> {
    const lane = this.lane(key);
    return new Promise<T>((resolve, reject) => {
      const exclusive = options.exclusive === true;
      lane.waiting.push({
        exclusive,
        start: () => {
          lane.running++;
          if (exclusive) lane.exclusiveRunning = true;
          const release = () => {
            lane.running--;
            if (exclusive) lane.exclusiveRunning = false;
            this.pump(key, lane);
          };
          let settled: Promise<T>;
          try {
            settled = job();
          } catch (err) {
            settled = Promise.reject(err);
          }
          settled.then(
            (value) => {
              release();
              resolve(value);
            },
            (err: unknown) => {
              release();
              reject(err);
            },
          );
        },
      });
      this.pump(key, lane);
    });
  }

  /** Jobs running and waiting for `key`. */
  stats(key: string): { running: number; waiting: number; exclusiveRunning: boolean } {
    const lane = this.lanes.get(key);
    return { running: lane?.running ?? 0, waiting: lane?.waiting.length ?? 0, exclusiveRunning: lane?.exclusiveRunning ?? false };
  }

  private lane(key: string): Lane {
    let lane = this.lanes.get(key);
    if (!lane) {
      lane = { running: 0, exclusiveRunning: false, waiting: [] };
      this.lanes.set(key, lane);
    }
    return lane;
  }

  private pump(key: string, lane: Lane): void {
    while (lane.waiting.length > 0 && !lane.exclusiveRunning) {
      const head = lane.waiting[0]!;
      const canStart = head.exclusive ? lane.running === 0 : lane.running < this.limit(key);
      if (!canStart) return;
      lane.waiting.shift();
      head.start();
    }
  }
}
