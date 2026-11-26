import { WorkspaceImageFile } from '../types';

export const NON_JPG_IMAGE_EXTENSIONS = new Set([
  '.avif',
  '.webp',
  '.png',
  '.jpeg',
  '.jfif',
  '.bmp',
  '.gif',
  '.svg',
  '.ico',
  '.tif',
  '.tiff',
  '.heic',
  '.heif',
]);

export function getExtension(filename: string): string {
  const idx = filename.lastIndexOf('.');
  if (idx <= 0) return '';
  return filename.slice(idx).toLowerCase();
}

export function replaceExtensionWithJpg(filename: string): string {
  const idx = filename.lastIndexOf('.');
  if (idx <= 0) return `${filename}.jpg`;
  return `${filename.slice(0, idx)}.jpg`;
}

export function replaceRelativePathExtWithJpg(relPath: string): string {
  const parts = relPath.split('/');
  const last = parts[parts.length - 1];
  parts[parts.length - 1] = replaceExtensionWithJpg(last);
  return parts.join('/');
}

export function naturalCompareVi(a: string, b: string): number {
  return a.localeCompare(b, 'vi', { numeric: true, sensitivity: 'base' });
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(2)} MB`;
  return `${(mb / 1024).toFixed(2)} GB`;
}

export function isHiddenPath(relativePath: string): boolean {
  return relativePath
    .split('/')
    .some((segment) => segment.trim().startsWith('.'));
}

export function scanInputFileList(fileList: FileList): {
  rootFolderName: string;
  files: WorkspaceImageFile[];
} {
  const results: WorkspaceImageFile[] = [];
  let rootFolderName = 'ThuMucAnh';

  for (let i = 0; i < fileList.length; i++) {
    const file = fileList[i];
    const rawRel =
      (file as File & { webkitRelativePath?: string }).webkitRelativePath ||
      file.name;
    const normalized = rawRel.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!normalized || isHiddenPath(normalized)) continue;

    if (i === 0 || rootFolderName === 'ThuMucAnh') {
      const firstSeg = normalized.split('/')[0];
      if (firstSeg && normalized.includes('/')) {
        rootFolderName = firstSeg;
      }
    }

    results.push({
      id: `local_${i}_${normalized}_${file.size}`,
      name: file.name,
      relativePath: normalized,
      size: file.size,
      type: file.type,
      file,
    });
  }

  return { rootFolderName, files: results };
}

interface FileSystemEntryLike {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  fullPath?: string;
}

interface FileSystemFileEntryLike extends FileSystemEntryLike {
  file: (
    successCallback: (file: File) => void,
    errorCallback?: (err: DOMException) => void,
  ) => void;
}

interface FileSystemDirectoryReaderLike {
  readEntries: (
    successCallback: (entries: FileSystemEntryLike[]) => void,
    errorCallback?: (err: DOMException) => void,
  ) => void;
}

interface FileSystemDirectoryEntryLike extends FileSystemEntryLike {
  createReader: () => FileSystemDirectoryReaderLike;
}

async function readAllDirectoryEntries(
  dirEntry: FileSystemDirectoryEntryLike,
): Promise<FileSystemEntryLike[]> {
  const reader = dirEntry.createReader();
  const allEntries: FileSystemEntryLike[] = [];

  // Bắt buộc gọi lặp readEntries() cho tới khi batch trả về mảng rỗng (vượt giới hạn 100 mục/batch của trình duyệt)
  while (true) {
    const batch = await new Promise<FileSystemEntryLike[]>(
      (resolve, reject) => {
        reader.readEntries(resolve, reject);
      },
    );
    if (!batch || batch.length === 0) {
      break;
    }
    allEntries.push(...batch);
  }

  return allEntries;
}

async function traverseEntry(
  entry: FileSystemEntryLike,
  parentPath: string,
  out: WorkspaceImageFile[],
): Promise<void> {
  if (!entry || entry.name.startsWith('.')) return;

  const currentPath = parentPath ? `${parentPath}/${entry.name}` : entry.name;

  if (entry.isFile) {
    const fileEntry = entry as FileSystemFileEntryLike;
    const file = await new Promise<File>((resolve, reject) => {
      fileEntry.file(resolve, reject);
    });
    out.push({
      id: `drop_${out.length}_${currentPath}_${file.size}`,
      name: file.name,
      relativePath: currentPath,
      size: file.size,
      type: file.type,
      file,
    });
    return;
  }

  if (entry.isDirectory) {
    const dirEntry = entry as FileSystemDirectoryEntryLike;
    const children = await readAllDirectoryEntries(dirEntry);
    for (const child of children) {
      await traverseEntry(child, currentPath, out);
    }
  }
}

export async function scanDataTransferItems(
  items: DataTransferItemList,
): Promise<{
  rootFolderName: string;
  files: WorkspaceImageFile[];
}> {
  const entries: FileSystemEntryLike[] = [];
  const fallbackFiles: File[] = [];

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (item.kind !== 'file') continue;
    const withEntry = item as DataTransferItem & {
      webkitGetAsEntry?: () => FileSystemEntryLike | null;
    };
    const entry = withEntry.webkitGetAsEntry ? withEntry.webkitGetAsEntry() : null;
    if (entry) {
      entries.push(entry);
    } else {
      const f = item.getAsFile();
      if (f && !f.name.startsWith('.')) fallbackFiles.push(f);
    }
  }

  const out: WorkspaceImageFile[] = [];
  let rootFolderName = 'ThuMucAnh';

  if (entries.length > 0) {
    if (entries.length === 1 && entries[0].isDirectory) {
      rootFolderName = entries[0].name;
    }
    for (const entry of entries) {
      await traverseEntry(entry, '', out);
    }
  } else if (fallbackFiles.length > 0) {
    for (let i = 0; i < fallbackFiles.length; i++) {
      const f = fallbackFiles[i];
      out.push({
        id: `drop_fb_${i}_${f.name}_${f.size}`,
        name: f.name,
        relativePath: f.name,
        size: f.size,
        type: f.type,
        file: f,
      });
    }
  }

  return { rootFolderName, files: out };
}
