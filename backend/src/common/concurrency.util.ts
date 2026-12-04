/**
 * Creates a bounded promise concurrency limiter (p-limit style).
 */
export function pLimit(concurrency: number) {
  const limit = Math.max(1, Math.floor(concurrency || 1));
  let activeCount = 0;
  const queue: Array<() => void> = [];

  const next = () => {
    activeCount = Math.max(0, activeCount - 1);
    const runNext = queue.shift();
    if (runNext) {
      runNext();
    }
  };

  return <T>(fn: () => Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const execute = () => {
        activeCount += 1;
        Promise.resolve()
          .then(fn)
          .then(resolve, reject)
          .finally(next);
      };

      if (activeCount < limit) {
        execute();
      } else {
        queue.push(execute);
      }
    });
}

/**
 * Executes async work over an array using a fixed worker pool without spawning
 * unbounded promises (prevents EMFILE and memory spikes on 500-2000+ images).
 */
export async function runWithConcurrencyPool<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
  signal?: AbortSignal,
): Promise<R[]> {
  if (!items || items.length === 0) return [];
  const results: R[] = new Array(items.length);
  let cursor = 0;
  const workerCount = Math.max(1, Math.min(Math.floor(concurrency || 1), items.length));

  const runners = Array.from({ length: workerCount }, async () => {
    while (true) {
      if (signal?.aborted) break;
      const idx = cursor++;
      if (idx >= items.length) break;
      results[idx] = await worker(items[idx], idx);
    }
  });

  await Promise.all(runners);
  return results;
}

/**
 * Processes large arrays in sequential chunks (`batchSize`) with a bounded
 * inner concurrency pool (`concurrency`), yielding between batches so Node/V8
 * and native `sharp` buffers can be garbage collected cleanly.
 */
export async function runInBatches<T, R>(
  items: readonly T[],
  batchSize: number,
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
  onBatchDone?: (doneCount: number, totalCount: number) => void,
  signal?: AbortSignal,
): Promise<R[]> {
  if (!items || items.length === 0) return [];
  const safeBatchSize = Math.max(1, Math.floor(batchSize || 50));
  const safeConcurrency = Math.max(1, Math.floor(concurrency || 6));
  const results: R[] = new Array(items.length);

  for (let start = 0; start < items.length; start += safeBatchSize) {
    if (signal?.aborted) break;
    const end = Math.min(items.length, start + safeBatchSize);
    const slice = items.slice(start, end);

    const chunkResults = await runWithConcurrencyPool(
      slice,
      safeConcurrency,
      (item, localIdx) => worker(item, start + localIdx),
      signal,
    );

    for (let k = 0; k < chunkResults.length; k++) {
      results[start + k] = chunkResults[k];
    }

    onBatchDone?.(end, items.length);

    if (end < items.length) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  }

  return results;
}
