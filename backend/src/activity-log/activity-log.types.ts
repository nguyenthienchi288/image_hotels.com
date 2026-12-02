export type ActivityStepKey =
  | 'step1'
  | 'step2'
  | 'step3'
  | 'naver-map'
  | 'agoda-sorter';
export type ActivityStatus = 'success' | 'stopped' | 'error';

export interface ActivityLogEntry {
  id: string;
  createdAt: number;
  step: ActivityStepKey;
  toolName: string;
  targetName: string;
  inputSummary: string;
  outputDir: string;
  statsText: string;
  durationSec: number;
  status: ActivityStatus;
}

export interface CreateActivityLogDto {
  step: ActivityStepKey;
  toolName: string;
  targetName?: string;
  inputSummary?: string;
  outputDir?: string;
  statsText?: string;
  durationSec?: number;
  status?: ActivityStatus;
}
