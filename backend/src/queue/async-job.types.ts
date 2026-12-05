export type AsyncJobStatus =
  | 'running'
  | 'completed'
  | 'finished_early'
  | 'cancelled'
  | 'error';

export interface AsyncJobSnapshot<TResult = unknown> {
  jobId: string;
  jobType: string;
  status: AsyncJobStatus;
  progress: number;
  processedCount: number;
  totalCount: number;
  finishEarly: boolean;
  cancelRequested: boolean;
  params?: Record<string, unknown> | null;
  partialResult?: TResult | null;
  errorText?: string | null;
  createdAt: number;
  updatedAt: number;
}
