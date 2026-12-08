import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from 'react';
import {
  inspectRootFolder,
  listInPlaceSnapshots,
  pickNativeFolder as apiPickNativeFolder,
  resolveDroppedFolderPath,
  rollbackInPlaceSnapshot,
} from '../services/api';
import {
  FolderInspectResult,
  InPlaceSnapshotMeta,
  ToastMessage,
  WorkspaceImageFile,
} from '../types';

const STORAGE_KEY = 'hotels_suite_active_root_folder_v1';

interface ActiveFolderContextValue {
  activeRootFolderPath: string;
  folderInfo: FolderInspectResult | null;
  inspectLoading: boolean;
  pickingNative: boolean;
  snapshots: InPlaceSnapshotMeta[];
  rollingBack: boolean;
  setRootFolderPath: (
    nextPath: string,
    opts?: { silent?: boolean },
  ) => Promise<FolderInspectResult | null>;
  pickNativeFolder: () => Promise<FolderInspectResult | null>;
  tryResolveDroppedFolder: (
    rootFolderName: string,
    files: WorkspaceImageFile[],
  ) => Promise<string | null>;
  refreshFolderInfo: () => Promise<void>;
  refreshSnapshots: () => Promise<void>;
  rollbackSnapshot: (snapshotId?: string) => Promise<boolean>;
  clearActiveFolder: () => void;
}

const ActiveFolderContext = createContext<ActiveFolderContextValue | null>(null);

export const ActiveFolderProvider: React.FC<{
  children: React.ReactNode;
  onNotify?: (type: ToastMessage['type'], msg: string) => void;
  onDiskChanged?: () => void;
}> = ({ children, onNotify, onDiskChanged }) => {
  const [activeRootFolderPath, setActiveRootFolderPath] = useState<string>(
    () => {
      try {
        return localStorage.getItem(STORAGE_KEY) || '';
      } catch {
        return '';
      }
    },
  );
  const [folderInfo, setFolderInfo] = useState<FolderInspectResult | null>(null);
  const [inspectLoading, setInspectLoading] = useState(false);
  const [pickingNative, setPickingNative] = useState(false);
  const [snapshots, setSnapshots] = useState<InPlaceSnapshotMeta[]>([]);
  const [rollingBack, setRollingBack] = useState(false);

  const persistPath = (next: string) => {
    setActiveRootFolderPath(next);
    try {
      if (next) {
        localStorage.setItem(STORAGE_KEY, next);
      } else {
        localStorage.removeItem(STORAGE_KEY);
      }
    } catch {
      // Bỏ qua lỗi bộ nhớ trình duyệt
    }
  };

  const refreshSnapshots = useCallback(async () => {
    try {
      const list = await listInPlaceSnapshots();
      setSnapshots(Array.isArray(list) ? list : []);
    } catch {
      // Bỏ qua khi máy chủ chưa sẵn sàng
    }
  }, []);

  const refreshFolderInfo = useCallback(async () => {
    const target = activeRootFolderPath.trim();
    if (!target) {
      setFolderInfo(null);
      return;
    }
    setInspectLoading(true);
    try {
      const info = await inspectRootFolder(target);
      setFolderInfo(info);
    } catch {
      setFolderInfo(null);
    } finally {
      setInspectLoading(false);
    }
  }, [activeRootFolderPath]);

  useEffect(() => {
    void refreshSnapshots();
  }, [refreshSnapshots]);

  useEffect(() => {
    if (activeRootFolderPath) {
      void refreshFolderInfo();
    } else {
      setFolderInfo(null);
    }
  }, [activeRootFolderPath, refreshFolderInfo]);

  const setRootFolderPath = useCallback(
    async (
      nextPath: string,
      opts?: { silent?: boolean },
    ): Promise<FolderInspectResult | null> => {
      const clean = (nextPath || '').trim().replace(/^["']|["']$/g, '');
      if (!clean) {
        persistPath('');
        setFolderInfo(null);
        return null;
      }

      setInspectLoading(true);
      try {
        const info = await inspectRootFolder(clean);
        persistPath(info.path);
        setFolderInfo(info);
        if (!opts?.silent) {
          onNotify?.(
            'success',
            `Đã gắn thư mục gốc "${info.name}" (${info.subfolderCount} thư mục con, ${info.imageCount} ảnh).`,
          );
        }
        return info;
      } catch (err) {
        if (!opts?.silent) {
          onNotify?.(
            'error',
            err instanceof Error
              ? err.message
              : 'Không thể đọc đường dẫn thư mục gốc.',
          );
        }
        return null;
      } finally {
        setInspectLoading(false);
      }
    },
    [onNotify],
  );

  const pickNativeFolder = useCallback(async (): Promise<FolderInspectResult | null> => {
    setPickingNative(true);
    try {
      const res = await apiPickNativeFolder(activeRootFolderPath || undefined);
      if (res.cancelled || !res.path) {
        return null;
      }
      persistPath(res.path);
      if (res.inspect) {
        setFolderInfo(res.inspect);
        onNotify?.(
          'success',
          `Đã chọn thư mục gốc "${res.inspect.name}" (${res.inspect.subfolderCount} thư mục con, ${res.inspect.imageCount} ảnh).`,
        );
        return res.inspect;
      }
      const info = await inspectRootFolder(res.path);
      setFolderInfo(info);
      return info;
    } catch (err) {
      onNotify?.(
        'error',
        err instanceof Error
          ? err.message
          : 'Không mở được cửa sổ chọn thư mục Windows.',
      );
      return null;
    } finally {
      setPickingNative(false);
    }
  }, [activeRootFolderPath, onNotify]);

  const tryResolveDroppedFolder = useCallback(
    async (
      rootFolderName: string,
      files: WorkspaceImageFile[],
    ): Promise<string | null> => {
      if (!rootFolderName || !files || files.length === 0) return null;
      try {
        const sampleFiles = files.slice(0, 5).map((f) => ({
          relativePath: f.relativePath,
          sizeBytes: f.size,
        }));
        const res = await resolveDroppedFolderPath({
          rootFolderName,
          sampleFiles,
        });
        if (res.resolved && res.path) {
          persistPath(res.path);
          if (res.inspect) {
            setFolderInfo(res.inspect);
          }
          onNotify?.('success', res.message);
          return res.path;
        }
        return null;
      } catch {
        return null;
      }
    },
    [onNotify],
  );

  const rollbackSnapshot = useCallback(
    async (snapshotId?: string): Promise<boolean> => {
      const targetId = snapshotId || snapshots[0]?.snapshotId;
      if (!targetId) {
        onNotify?.('warning', 'Chưa có điểm khôi phục nào để hoàn tác.');
        return false;
      }
      setRollingBack(true);
      try {
        const res = await rollbackInPlaceSnapshot(targetId);
        onNotify?.('success', res.message);
        if (res.rootFolderPath) {
          persistPath(res.rootFolderPath);
          const info = await inspectRootFolder(res.rootFolderPath).catch(() => null);
          if (info) setFolderInfo(info);
        }
        await refreshSnapshots();
        onDiskChanged?.();
        return true;
      } catch (err) {
        onNotify?.(
          'error',
          err instanceof Error
            ? err.message
            : 'Không thể hoàn tác thư mục gốc.',
        );
        return false;
      } finally {
        setRollingBack(false);
      }
    },
    [snapshots, onNotify, refreshSnapshots, onDiskChanged],
  );

  const clearActiveFolder = useCallback(() => {
    persistPath('');
    setFolderInfo(null);
  }, []);

  return (
    <ActiveFolderContext.Provider
      value={{
        activeRootFolderPath,
        folderInfo,
        inspectLoading,
        pickingNative,
        snapshots,
        rollingBack,
        setRootFolderPath,
        pickNativeFolder,
        tryResolveDroppedFolder,
        refreshFolderInfo,
        refreshSnapshots,
        rollbackSnapshot,
        clearActiveFolder,
      }}
    >
      {children}
    </ActiveFolderContext.Provider>
  );
};

export function useActiveFolder(): ActiveFolderContextValue {
  const ctx = useContext(ActiveFolderContext);
  if (!ctx) {
    throw new Error('useActiveFolder phải được dùng bên trong ActiveFolderProvider.');
  }
  return ctx;
}
