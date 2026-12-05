import JSZip from 'jszip';
import { NaverMapPhoto, NaverMapPlace } from '../types';

const WINDOWS_RESERVED_NAME_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

export function sanitizeExportFolderName(
  raw?: string,
  fallback = 'final_selected_images',
): string {
  let clean = (raw || '')
    .normalize('NFC')
    .trim()
    .replace(/\.\.+/g, '_')
    .replace(/[<>:"/\\|?*\x00-\x1F]+/g, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[._]+|[._]+$/g, '')
    .slice(0, 80)
    .replace(/^[._]+|[._]+$/g, '');

  if (!clean) {
    clean = fallback;
  }
  if (WINDOWS_RESERVED_NAME_RE.test(clean)) {
    clean = `${clean}_dir`;
  }
  return clean;
}

export function sanitizeExportFileBaseName(
  rawNameEn: string,
  fallbackId: string,
): string {
  let clean = (rawNameEn || '')
    .normalize('NFC')
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1F]+/g, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[._]+|[._]+$/g, '')
    .slice(0, 80)
    .replace(/^[._]+|[._]+$/g, '');

  if (!clean) {
    clean = `Place_${fallbackId}`;
  }
  if (WINDOWS_RESERVED_NAME_RE.test(clean)) {
    clean = `${clean}_place`;
  }
  return clean;
}

export interface PlannedFinalizeItem {
  place: NaverMapPlace;
  photo: NaverMapPhoto;
  finalFileName: string;
  placeNameEn: string;
}

export interface PlannedFinalizeManifestPlace {
  placeId: string;
  mapProvider?: 'google' | 'naver';
  nameKo?: string;
  nameEn: string;
  categoryGroupEn: string;
  categoryGroupVi: string;
  categoryVi: string;
  rating?: string;
  distanceKm?: number;
  naverUrl: string;
  googleMapsUrl?: string;
  exportedFiles: string[];
}

export function buildFinalizedFilePlan(places: NaverMapPlace[]): {
  items: PlannedFinalizeItem[];
  manifestPlaces: PlannedFinalizeManifestPlace[];
} {
  const usedBaseNames = new Map<string, number>();
  const usedFileNames = new Set<string>();
  const items: PlannedFinalizeItem[] = [];
  const manifestPlaces: PlannedFinalizeManifestPlace[] = [];

  for (const place of places) {
    if (!place.photos || place.photos.length === 0) continue;

    const effectiveNameEn = (
      place.nameEn ||
      place.safeNameEn ||
      `Place_${place.placeId}`
    ).trim();
    const baseRaw = sanitizeExportFileBaseName(effectiveNameEn, place.placeId);
    const baseKey = baseRaw.toLowerCase();
    const occurrence = (usedBaseNames.get(baseKey) || 0) + 1;
    usedBaseNames.set(baseKey, occurrence);
    const uniqueBase = occurrence === 1 ? baseRaw : `${baseRaw}_${occurrence}`;

    const exportedFiles: string[] = [];

    for (let i = 0; i < place.photos.length; i++) {
      const photo = place.photos[i];
      const idxStr = String(i + 1).padStart(2, '0');
      let finalFileName = `${uniqueBase}_${idxStr}.jpg`;
      let suffixCounter = 2;
      while (usedFileNames.has(finalFileName.toLowerCase())) {
        finalFileName = `${uniqueBase}_${idxStr}_v${suffixCounter}.jpg`;
        suffixCounter += 1;
      }
      usedFileNames.add(finalFileName.toLowerCase());

      items.push({
        place,
        photo,
        finalFileName,
        placeNameEn: effectiveNameEn,
      });
      exportedFiles.push(finalFileName);
    }

    manifestPlaces.push({
      placeId: place.placeId,
      mapProvider: place.mapProvider,
      nameKo: place.nameKo || undefined,
      nameEn: effectiveNameEn,
      categoryGroupEn: place.categoryGroupEn,
      categoryGroupVi: place.categoryGroupVi,
      categoryVi: place.categoryVi,
      rating: place.rating,
      distanceKm: place.distanceKm,
      naverUrl: place.naverUrl,
      googleMapsUrl: place.googleMapsUrl,
      exportedFiles,
    });
  }

  return { items, manifestPlaces };
}

interface FileSystemWritableFileStreamLike {
  write: (data: Blob | string) => Promise<void>;
  close: () => Promise<void>;
}

interface FileSystemFileHandleLike {
  createWritable: () => Promise<FileSystemWritableFileStreamLike>;
}

interface FileSystemDirectoryHandleLike {
  name: string;
  entries: () => AsyncIterable<[string, unknown]>;
  removeEntry: (name: string, options?: { recursive?: boolean }) => Promise<void>;
  getDirectoryHandle: (
    name: string,
    options?: { create?: boolean },
  ) => Promise<FileSystemDirectoryHandleLike>;
  getFileHandle: (
    name: string,
    options?: { create?: boolean },
  ) => Promise<FileSystemFileHandleLike>;
}

interface WindowWithDirectoryPicker extends Window {
  showDirectoryPicker?: (options?: {
    mode?: 'read' | 'readwrite';
  }) => Promise<FileSystemDirectoryHandleLike>;
}

export async function fetchPhotoBlob(
  photo: NaverMapPhoto,
): Promise<Blob | null> {
  const candidates = [photo.previewUrl, photo.localUrl, photo.originalUrl].filter(
    (u, idx, arr): u is string => Boolean(u) && arr.indexOf(u) === idx,
  );
  for (const url of candidates) {
    try {
      const resp = await fetch(url);
      if (resp.ok) {
        const blob = await resp.blob();
        if (blob.size > 0) return blob;
      }
    } catch {
      // try next candidate URL
    }
  }
  return null;
}

export interface OfflineFinalizeResult {
  cancelled: boolean;
  mode?: 'directory_picker' | 'zip';
  folderName: string;
  displayPath: string;
  totalPlaces: number;
  totalPhotosCopied: number;
  skippedMissingPhotos: number;
}

export async function finalizeImagesOfflineFallback(params: {
  places: NaverMapPlace[];
  folderName: string;
  jobMeta: {
    jobId: string;
    buildingNameEn: string;
    buildingQuery: string;
  };
}): Promise<OfflineFinalizeResult> {
  const safeFolderName = sanitizeExportFolderName(
    params.folderName,
    'final_selected_images',
  );
  const { items, manifestPlaces } = buildFinalizedFilePlan(params.places);

  if (items.length === 0) {
    throw new Error('Không có ảnh .jpg hợp lệ nào để xuất.');
  }

  const fetchedItems: Array<{ item: PlannedFinalizeItem; blob: Blob }> = [];
  let skippedMissingPhotos = 0;

  for (const item of items) {
    const blob = await fetchPhotoBlob(item.photo);
    if (blob) {
      fetchedItems.push({ item, blob });
    } else {
      skippedMissingPhotos += 1;
    }
  }

  if (fetchedItems.length === 0) {
    throw new Error(
      'Không tải được dữ liệu ảnh từ bộ nhớ cục bộ/trình duyệt để tạo thư mục tổng hợp.',
    );
  }

  const copiedFileSet = new Set(
    fetchedItems.map((f) => f.item.finalFileName),
  );
  const filteredManifestPlaces = manifestPlaces
    .map((p) => ({
      ...p,
      exportedFiles: p.exportedFiles.filter((f) => copiedFileSet.has(f)),
    }))
    .filter((p) => p.exportedFiles.length > 0);

  const manifestPayload = {
    jobId: params.jobMeta.jobId,
    buildingQuery: params.jobMeta.buildingQuery,
    buildingNameEn: params.jobMeta.buildingNameEn,
    folderName: safeFolderName,
    finalizedAt: new Date().toISOString(),
    totalPlaces: filteredManifestPlaces.length,
    totalPhotosCopied: fetchedItems.length,
    skippedMissingPhotos,
    places: filteredManifestPlaces,
  };
  const manifestJson = JSON.stringify(manifestPayload, null, 2);

  // Ưu tiên 2A: File System Access API (showDirectoryPicker) nếu trình duyệt hỗ trợ
  const picker = (window as WindowWithDirectoryPicker).showDirectoryPicker;
  if (typeof picker === 'function') {
    try {
      const parentDir = await picker({ mode: 'readwrite' });
      const subDir = await parentDir.getDirectoryHandle(safeFolderName, {
        create: true,
      });

      // Làm sạch thư mục đích trước khi ghi mới
      const existingNames: string[] = [];
      for await (const [entryName] of subDir.entries()) {
        existingNames.push(entryName);
      }
      for (const entryName of existingNames) {
        await subDir.removeEntry(entryName, { recursive: true });
      }

      // Chỉ ghi các file .jpg vào bên trong thư mục tổng hợp
      for (const { item, blob } of fetchedItems) {
        const fileHandle = await subDir.getFileHandle(item.finalFileName, {
          create: true,
        });
        const writable = await fileHandle.createWritable();
        await writable.write(blob);
        await writable.close();
      }

      // Ghi file JSON đối chiếu ở thư mục cha bên ngoài
      const manifestHandle = await parentDir.getFileHandle(
        'finalized_places.json',
        { create: true },
      );
      const manifestWritable = await manifestHandle.createWritable();
      await manifestWritable.write(manifestJson);
      await manifestWritable.close();

      return {
        cancelled: false,
        mode: 'directory_picker',
        folderName: safeFolderName,
        displayPath: `${parentDir.name}/${safeFolderName}`,
        totalPlaces: filteredManifestPlaces.length,
        totalPhotosCopied: fetchedItems.length,
        skippedMissingPhotos,
      };
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        return {
          cancelled: true,
          folderName: safeFolderName,
          displayPath: '',
          totalPlaces: 0,
          totalPhotosCopied: 0,
          skippedMissingPhotos: 0,
        };
      }
      // Các lỗi khác (như SecurityError trong iframe) rơi xuống fallback JSZip
    }
  }

  // Ưu tiên 2B: Đóng gói .ZIP chứa thư mục phẳng chỉ có ảnh .jpg + JSON nằm ngoài
  const zip = new JSZip();
  const imgFolder = zip.folder(safeFolderName);
  if (!imgFolder) {
    throw new Error('Không thể khởi tạo thư mục bên trong file nén .zip.');
  }
  for (const { item, blob } of fetchedItems) {
    imgFolder.file(item.finalFileName, blob);
  }
  zip.file('finalized_places.json', manifestJson);

  const zipBlob = await zip.generateAsync({ type: 'blob' });
  const blobUrl = URL.createObjectURL(zipBlob);
  const anchor = document.createElement('a');
  anchor.href = blobUrl;
  anchor.download = `${safeFolderName}.zip`;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => URL.revokeObjectURL(blobUrl), 5000);

  return {
    cancelled: false,
    mode: 'zip',
    folderName: safeFolderName,
    displayPath: `${safeFolderName}.zip`,
    totalPlaces: filteredManifestPlaces.length,
    totalPhotosCopied: fetchedItems.length,
    skippedMissingPhotos,
  };
}
