import {
  Injectable,
  Logger,
  OnModuleDestroy,
  Optional,
} from '@nestjs/common';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Worker } from 'worker_threads';
import { OvernightModeService } from '../overnight-mode/overnight-mode.service';
import {
  DogWrinklePayload,
  DogWrinkleResult,
  DualExportPayload,
  DualExportResult,
  FingerprintDedupPayload,
  FingerprintDedupResult,
  GenerateThumbPayload,
  GenerateThumbResult,
  WorkerRequestMessage,
  WorkerResponseMessage,
  WorkerTaskPriority,
  WorkerTaskType,
} from './worker-pool.types';

interface QueuedTask {
  taskId: string;
  type: WorkerTaskType;
  payload: unknown;
  priority: WorkerTaskPriority;
  timeoutMs: number;
  resolve: (value: unknown) => void;
  reject: (reason?: unknown) => void;
}

interface WorkerSlot {
  id: number;
  worker: Worker;
  busy: boolean;
  currentTask: QueuedTask | null;
  timer: NodeJS.Timeout | null;
}

const PRIORITY_RANK: Record<WorkerTaskPriority, number> = {
  high: 0,
  normal: 1,
  low: 2,
};

@Injectable()
export class ImageWorkerPoolService implements OnModuleDestroy {
  private readonly logger = new Logger(ImageWorkerPoolService.name);
  private readonly maxDayWorkers = Math.max(
    1,
    Math.min(3, os.cpus().length - 1),
  );
  private readonly defaultTaskTimeoutMs = 45_000;
  private readonly workerScriptPath: string;
  private readonly slots: WorkerSlot[] = [];
  private readonly queue: QueuedTask[] = [];
  private nextSlotId = 1;
  private taskSeq = 0;
  private destroyed = false;
  private completedTasks = 0;
  private failedTasks = 0;

  constructor(
    @Optional() private readonly overnightMode?: OvernightModeService,
  ) {
    this.workerScriptPath = this.resolveWorkerScriptPath();
    this.logger.log(
      `WorkerPool initialized (maxDayWorkers=${this.maxDayWorkers}, script=${this.workerScriptPath})`,
    );
  }

  onModuleDestroy(): void {
    this.destroyed = true;
    while (this.queue.length > 0) {
      const q = this.queue.shift();
      q?.reject(new Error('ImageWorkerPoolService shutting down'));
    }
    for (const slot of this.slots) {
      if (slot.timer) clearTimeout(slot.timer);
      if (slot.currentTask) {
        slot.currentTask.reject(
          new Error('ImageWorkerPoolService shutting down'),
        );
      }
      void slot.worker.terminate().catch(() => undefined);
    }
    this.slots.length = 0;
  }

  private resolveWorkerScriptPath(): string {
    const candidates = [
      path.join(__dirname, 'image-compute.worker.js'),
      path.resolve(process.cwd(), 'dist', 'workers', 'image-compute.worker.js'),
      path.resolve(
        process.cwd(),
        'backend',
        'dist',
        'workers',
        'image-compute.worker.js',
      ),
      path.resolve(
        __dirname,
        '..',
        '..',
        'dist',
        'workers',
        'image-compute.worker.js',
      ),
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
    return candidates[0];
  }

  isWorkerScriptAvailable(): boolean {
    return fs.existsSync(this.resolveWorkerScriptPath());
  }

  getActiveMaxWorkers(): number {
    if (this.overnightMode?.isOvernightEnabled()) {
      return 1;
    }
    return this.maxDayWorkers;
  }

  getPoolStats() {
    return {
      maxDayWorkers: this.maxDayWorkers,
      activeLimit: this.getActiveMaxWorkers(),
      spawnedWorkers: this.slots.length,
      busyWorkers: this.slots.filter((s) => s.busy).length,
      queuedTasks: this.queue.length,
      completedTasks: this.completedTasks,
      failedTasks: this.failedTasks,
      scriptAvailable: this.isWorkerScriptAvailable(),
    };
  }

  private createWorkerSlot(): WorkerSlot {
    const scriptPath = this.resolveWorkerScriptPath();
    if (!fs.existsSync(scriptPath)) {
      throw new Error(`Compiled worker script missing at ${scriptPath}`);
    }
    const worker = new Worker(scriptPath);
    const slot: WorkerSlot = {
      id: this.nextSlotId++,
      worker,
      busy: false,
      currentTask: null,
      timer: null,
    };

    worker.on('message', (msg: WorkerResponseMessage) => {
      const active = slot.currentTask;
      if (!active || active.taskId !== msg.taskId) return;
      if (slot.timer) {
        clearTimeout(slot.timer);
        slot.timer = null;
      }
      slot.busy = false;
      slot.currentTask = null;

      if (msg.ok) {
        this.completedTasks += 1;
        active.resolve(msg.result);
      } else {
        this.failedTasks += 1;
        active.reject(new Error(msg.error || 'Worker task execution failed'));
      }
      this.pumpQueue();
    });

    worker.on('error', (err) => {
      this.handleWorkerCrash(slot, err);
    });

    worker.on('exit', (code) => {
      if (!this.destroyed && code !== 0 && slot.currentTask) {
        this.handleWorkerCrash(
          slot,
          new Error(`Worker #${slot.id} exited unexpectedly with code ${code}`),
        );
      } else {
        this.removeSlot(slot);
      }
    });

    this.slots.push(slot);
    return slot;
  }

  private removeSlot(slot: WorkerSlot): void {
    const idx = this.slots.indexOf(slot);
    if (idx >= 0) {
      this.slots.splice(idx, 1);
    }
  }

  private handleWorkerCrash(slot: WorkerSlot, err: unknown): void {
    if (slot.timer) {
      clearTimeout(slot.timer);
      slot.timer = null;
    }
    const pending = slot.currentTask;
    slot.busy = false;
    slot.currentTask = null;
    this.removeSlot(slot);
    void slot.worker.terminate().catch(() => undefined);

    if (pending) {
      this.failedTasks += 1;
      pending.reject(
        err instanceof Error ? err : new Error(String(err || 'Worker error')),
      );
    }
    if (!this.destroyed) {
      this.pumpQueue();
    }
  }

  private dispatchToSlot(slot: WorkerSlot, task: QueuedTask): void {
    slot.busy = true;
    slot.currentTask = task;
    slot.timer = setTimeout(() => {
      this.logger.warn(
        `Worker #${slot.id} task ${task.taskId} (${task.type}) timed out after ${task.timeoutMs}ms; respawning worker`,
      );
      this.handleWorkerCrash(
        slot,
        new Error(`Worker task timeout (${task.timeoutMs}ms)`),
      );
    }, task.timeoutMs);

    const req: WorkerRequestMessage = {
      taskId: task.taskId,
      type: task.type,
      payload: task.payload,
    };
    slot.worker.postMessage(req);
  }

  private pumpQueue(): void {
    if (this.destroyed || this.queue.length === 0) return;
    const limit = this.getActiveMaxWorkers();

    while (this.queue.length > 0) {
      let idleSlot = this.slots.find((s) => !s.busy);
      if (!idleSlot) {
        if (this.slots.length < limit) {
          idleSlot = this.createWorkerSlot();
        } else {
          break;
        }
      }
      const nextTask = this.queue.shift();
      if (!nextTask) break;
      this.dispatchToSlot(idleSlot, nextTask);
    }
  }

  runTask<TResult>(
    type: WorkerTaskType,
    payload: unknown,
    opts?: { priority?: WorkerTaskPriority; timeoutMs?: number },
  ): Promise<TResult> {
    if (this.destroyed) {
      return Promise.reject(
        new Error('ImageWorkerPoolService has been destroyed'),
      );
    }
    if (!this.isWorkerScriptAvailable()) {
      return Promise.reject(
        new Error(
          `Compiled worker file unavailable: ${this.workerScriptPath}`,
        ),
      );
    }

    const priority = opts?.priority ?? 'normal';
    const timeoutMs = opts?.timeoutMs ?? this.defaultTaskTimeoutMs;
    const taskId = `wt_${++this.taskSeq}_${Date.now()}`;

    return new Promise<TResult>((resolve, reject) => {
      const task: QueuedTask = {
        taskId,
        type,
        payload,
        priority,
        timeoutMs,
        resolve: resolve as (value: unknown) => void,
        reject,
      };
      const rank = PRIORITY_RANK[priority];
      let insertIdx = this.queue.length;
      for (let i = 0; i < this.queue.length; i++) {
        if (PRIORITY_RANK[this.queue[i].priority] > rank) {
          insertIdx = i;
          break;
        }
      }
      this.queue.splice(insertIdx, 0, task);
      this.pumpQueue();
    });
  }

  fingerprintDedup(
    payload: FingerprintDedupPayload,
    priority: WorkerTaskPriority = 'normal',
  ): Promise<FingerprintDedupResult> {
    return this.runTask<FingerprintDedupResult>('fingerprint_dedup', payload, {
      priority,
    });
  }

  computeDogWrinkle(
    payload: DogWrinklePayload,
    priority: WorkerTaskPriority = 'normal',
  ): Promise<DogWrinkleResult> {
    return this.runTask<DogWrinkleResult>('dog_wrinkle', payload, { priority });
  }

  generateThumbnail(
    payload: GenerateThumbPayload,
    priority: WorkerTaskPriority = 'high',
  ): Promise<GenerateThumbResult> {
    return this.runTask<GenerateThumbResult>('generate_thumb', payload, {
      priority,
    });
  }

  dualExportImage(
    payload: DualExportPayload,
    priority: WorkerTaskPriority = 'normal',
  ): Promise<DualExportResult> {
    return this.runTask<DualExportResult>('dual_export', payload, { priority });
  }
}
