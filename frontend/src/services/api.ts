import { io, Socket } from 'socket.io-client';
import {
  AutoRenameConfig,
  DownloadedHotelSummary,
  JobState,
  WorkspaceImageFile,
} from '../types';

export const DEFAULT_HOTELS_URL =
  'https://vi.hotels.com/ho3424795040/centralviewsuite-residence-myeongdong/?locale=vi_VN&siteid=3213';

export function createScraperSocket(): Socket {
  return io('/', {
    transports: ['websocket', 'polling'],
  });
}

export async function startScrape(params: {
  url: string;
  headless: boolean;
  includeAllPhotos: boolean;
  convertToJpg: boolean;
  autoRename: AutoRenameConfig;
}): Promise<JobState> {
  const res = await fetch('/api/scraper/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.message || 'Không thể khởi chạy tiến trình.');
  }
  return res.json();
}

export async function stopScrape(): Promise<void> {
  await fetch('/api/scraper/stop', { method: 'POST' });
}

export async function continueAfterVerification(): Promise<{
  resumed: boolean;
  message: string;
}> {
  const res = await fetch('/api/scraper/continue', { method: 'POST' });
  if (!res.ok) {
    throw new Error('Không thể gửi tín hiệu tiếp tục.');
  }
  return res.json();
}

export async function getScrapeStatus(): Promise<JobState> {
  const res = await fetch('/api/scraper/status');
  if (!res.ok) {
    throw new Error('Không lấy được trạng thái từ backend.');
  }
  return res.json();
}

export async function openLocalFolder(jobId?: string): Promise<{ path: string }> {
  const res = await fetch('/api/scraper/open-folder', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jobId }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.message || 'Không mở được thư mục trên máy.');
  }
  return res.json();
}

export function getZipUrl(jobId: string, tabFolder?: string): string {
  const base = `/api/scraper/download-zip/${encodeURIComponent(jobId)}`;
  return tabFolder ? `${base}?tab=${encodeURIComponent(tabFolder)}` : base;
}

export async function convertFileViaBackend(
  file: File,
  quality: number,
): Promise<Blob> {
  const formData = new FormData();
  formData.append('file', file);
  formData.append('quality', String(quality));

  const res = await fetch('/api/image-tools/convert-to-jpg', {
    method: 'POST',
    body: formData,
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(
      err.message || `Backend không thể chuyển đổi file ${file.name}`,
    );
  }
  return res.blob();
}

export async function listDownloadedHotels(): Promise<
  DownloadedHotelSummary[]
> {
  const res = await fetch('/api/image-tools/downloads-folders');
  if (!res.ok) {
    throw new Error('Không tải được danh sách thư mục đã tải.');
  }
  return res.json();
}

export async function fetchHotelFilesForRenamer(hotelFolder: string): Promise<{
  hotelFolder: string;
  outputPath: string;
  files: WorkspaceImageFile[];
}> {
  const res = await fetch(
    `/api/image-tools/hotel-files?hotelFolder=${encodeURIComponent(hotelFolder)}`,
  );
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.message || 'Không đọc được danh sách ảnh khách sạn.');
  }

  const data: {
    hotelFolder: string;
    outputPath: string;
    files: Array<{
      relativePath: string;
      subFolder: string;
      fileName: string;
      sizeBytes: number;
      localUrl: string;
    }>;
  } = await res.json();

  return {
    hotelFolder: data.hotelFolder,
    outputPath: data.outputPath,
    files: data.files.map((item, idx) => ({
      id: `${hotelFolder}_${idx}_${item.relativePath}`,
      name: item.fileName,
      relativePath: item.relativePath,
      size: item.sizeBytes,
      type: 'image/jpeg',
      remoteUrl: item.localUrl,
      sourceHotelFolder: hotelFolder,
    })),
  };
}

export async function applyRenameOnDisk(
  hotelFolder: string,
  operations: Array<{ oldRelativePath: string; newRelativePath: string }>,
): Promise<{ renamedCount: number; skippedCount: number; outputPath: string }> {
  const res = await fetch('/api/image-tools/apply-rename-local', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ hotelFolder, operations }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.message || 'Không thể đổi tên trực tiếp trên ổ cứng.');
  }
  return res.json();
}
