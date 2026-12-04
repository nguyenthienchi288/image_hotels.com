import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from 'react';
import {
  addAiHubKey,
  getAiHubStatus,
  removeAiHubKey,
  resetAiHubLoadBalancer,
  testAiHubKeys,
  toggleAiHubKey,
  updateAiHubSettings,
  updateAiHubWorkflowSwitch,
} from '../services/api';
import {
  AiHubStatusResponse,
  AiHubTestKeysResponse,
  AiLoadBalancerConfig,
  AiWorkflowKey,
  AiWorkflowLoadPreference,
  ToastMessage,
} from '../types';

interface AiHubContextValue {
  status: AiHubStatusResponse | null;
  loading: boolean;
  mutating: boolean;
  testingKeys: boolean;
  lastTestResult: AiHubTestKeysResponse | null;
  drawerOpen: boolean;
  openDrawer: () => void;
  closeDrawer: () => void;
  refreshStatus: () => Promise<void>;
  toggleMaster: () => Promise<void>;
  toggleWorkflow: (key: AiWorkflowKey) => Promise<void>;
  setWorkflowPreference: (
    key: AiWorkflowKey,
    loadPreference: AiWorkflowLoadPreference,
  ) => Promise<void>;
  patchLoadBalancer: (patch: Partial<AiLoadBalancerConfig>) => Promise<void>;
  toggleModelEnabled: (modelId: string) => Promise<void>;
  resetLoadBalancer: () => Promise<void>;
  addKey: (payload: {
    label?: string;
    apiKey: string;
    projectNumber?: string;
  }) => Promise<void>;
  toggleKey: (id: string, enabled: boolean) => Promise<void>;
  removeKey: (id: string, label: string) => Promise<void>;
  testAllKeys: () => Promise<void>;
}

const AiHubContext = createContext<AiHubContextValue | null>(null);

export const AiHubProvider: React.FC<{
  children: React.ReactNode;
  onNotify?: (type: ToastMessage['type'], text: string) => void;
}> = ({ children, onNotify }) => {
  const [status, setStatus] = useState<AiHubStatusResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [mutating, setMutating] = useState(false);
  const [testingKeys, setTestingKeys] = useState(false);
  const [lastTestResult, setLastTestResult] =
    useState<AiHubTestKeysResponse | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);

  const refreshStatus = useCallback(async () => {
    setLoading(true);
    try {
      const next = await getAiHubStatus();
      setStatus(next);
    } catch {
      // backend may still be starting
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  useEffect(() => {
    if (drawerOpen) {
      void refreshStatus();
    }
  }, [drawerOpen, refreshStatus]);

  const handleError = (err: unknown, fallback: string) => {
    onNotify?.('error', err instanceof Error ? err.message : fallback);
  };

  const toggleMaster = async () => {
    if (!status) return;
    const nextEnabled = !status.masterEnabled;
    setMutating(true);
    try {
      const next = await updateAiHubSettings({ masterEnabled: nextEnabled });
      setStatus(next);
      onNotify?.(
        nextEnabled ? 'success' : 'info',
        nextEnabled
          ? '⚡ Đã BẬT API Pool Toàn Cục (6 Keys × 10 Models).'
          : '📴 Đã TẮT API Toàn Cục — tất cả công việc chạy 100% Offline.',
      );
    } catch (err) {
      handleError(err, 'Không đổi được trạng thái Công tắc Tổng.');
    } finally {
      setMutating(false);
    }
  };

  const toggleWorkflow = async (key: AiWorkflowKey) => {
    if (!status) return;
    const curr = status.workflowSwitches[key];
    const nextEnabled = !(curr?.enabled ?? true);
    setMutating(true);
    try {
      const next = await updateAiHubWorkflowSwitch(key, {
        enabled: nextEnabled,
      });
      setStatus(next);
    } catch (err) {
      handleError(err, 'Không cập nhật được công tắc công việc.');
    } finally {
      setMutating(false);
    }
  };

  const setWorkflowPreference = async (
    key: AiWorkflowKey,
    loadPreference: AiWorkflowLoadPreference,
  ) => {
    setMutating(true);
    try {
      const next = await updateAiHubWorkflowSwitch(key, { loadPreference });
      setStatus(next);
    } catch (err) {
      handleError(err, 'Không đổi được mức ưu tiên tải.');
    } finally {
      setMutating(false);
    }
  };

  const patchLoadBalancer = async (patch: Partial<AiLoadBalancerConfig>) => {
    setMutating(true);
    try {
      const next = await updateAiHubSettings({ loadBalancer: patch });
      setStatus(next);
    } catch (err) {
      handleError(err, 'Không lưu được tinh chỉnh Bộ cân bằng tải.');
    } finally {
      setMutating(false);
    }
  };

  const toggleModelEnabled = async (modelId: string) => {
    if (!status) return;
    const currDisabled = new Set(status.loadBalancer.disabledModels || []);
    if (currDisabled.has(modelId)) {
      currDisabled.delete(modelId);
    } else {
      currDisabled.add(modelId);
    }
    await patchLoadBalancer({ disabledModels: Array.from(currDisabled) });
  };

  const resetLoadBalancer = async () => {
    setMutating(true);
    try {
      const next = await resetAiHubLoadBalancer();
      setStatus(next);
      onNotify?.('info', '↺ Đã khôi phục cấu hình Bộ cân bằng tải mặc định tối ưu.');
    } catch (err) {
      handleError(err, 'Không khôi phục được cấu hình mặc định.');
    } finally {
      setMutating(false);
    }
  };

  const addKey = async (payload: {
    label?: string;
    apiKey: string;
    projectNumber?: string;
  }) => {
    setMutating(true);
    try {
      const next = await addAiHubKey(payload);
      setStatus(next);
      onNotify?.('success', 'Đã thêm API Key mới vào Pool cân bằng tải.');
    } catch (err) {
      handleError(err, 'Không thêm được API Key.');
      throw err;
    } finally {
      setMutating(false);
    }
  };

  const toggleKey = async (id: string, enabled: boolean) => {
    setMutating(true);
    try {
      const next = await toggleAiHubKey(id, { enabled });
      setStatus(next);
    } catch (err) {
      handleError(err, 'Không bật/tắt được API Key.');
    } finally {
      setMutating(false);
    }
  };

  const removeKey = async (id: string, label: string) => {
    setMutating(true);
    try {
      const next = await removeAiHubKey(id);
      setStatus(next);
      onNotify?.('info', `Đã xóa Key "${label}" khỏi Pool.`);
    } catch (err) {
      handleError(err, 'Không xóa được API Key.');
    } finally {
      setMutating(false);
    }
  };

  const testAllKeys = async () => {
    setTestingKeys(true);
    try {
      const res = await testAiHubKeys();
      setLastTestResult(res);
      await refreshStatus();
      onNotify?.(
        res.failedKeys === 0 ? 'success' : 'info',
        `Kiểm tra 6 Keys: ${res.healthyKeys}/${res.totalKeys} Keys hoạt động tốt.`,
      );
    } catch (err) {
      handleError(err, 'Lỗi kiểm tra sức khỏe Pool API Keys.');
    } finally {
      setTestingKeys(false);
    }
  };

  return (
    <AiHubContext.Provider
      value={{
        status,
        loading,
        mutating,
        testingKeys,
        lastTestResult,
        drawerOpen,
        openDrawer: () => setDrawerOpen(true),
        closeDrawer: () => setDrawerOpen(false),
        refreshStatus,
        toggleMaster,
        toggleWorkflow,
        setWorkflowPreference,
        patchLoadBalancer,
        toggleModelEnabled,
        resetLoadBalancer,
        addKey,
        toggleKey,
        removeKey,
        testAllKeys,
      }}
    >
      {children}
    </AiHubContext.Provider>
  );
};

export function useAiHub(): AiHubContextValue {
  const ctx = useContext(AiHubContext);
  if (!ctx) {
    throw new Error('useAiHub must be used within AiHubProvider');
  }
  return ctx;
}
