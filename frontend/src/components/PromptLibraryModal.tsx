import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Clock,
  Download,
  FolderOpen,
  FolderTree,
  Loader2,
  Plus,
  RotateCcw,
  Save,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { BENTO_UI_MASTER_CONFIG } from '../config/bentoUiMasterConfig';
import {
  createPromptTemplate,
  deleteOrResetPromptTemplate,
  getPromptMatrix,
  getPromptTemplates,
  importPromptTemplates,
  resetAllPromptTemplates,
  resetFolderMatrixPrompts,
  updateFolderDefaultTime,
  updateMatrixPrompt,
  updatePromptTemplate,
} from '../services/api';
import {
  FolderPromptMatrixEntry,
  ImportPromptLibraryPayload,
  PromptFolderCode,
  PromptTemplateItem,
  PromptTimeOfDay,
  SceneCategoryKey,
  ToastMessage,
} from '../types';
import {
  DEFAULT_FOLDER_PROMPT_MATRIX,
  OTA_CATEGORY_OPTIONS,
  PROMPT_PRESET_VERSION,
  PROMPT_QUICK_INSERT_SNIPPETS,
  PROMPT_TIME_OF_DAY_META,
  categoryToFolderCode,
  detectFolderCodeFromPath,
  dispatchPromptLibraryUpdated,
  dispatchPromptMatrixUpdated,
  readCachedPromptMatrix,
} from '../utils/minimalistPrompts';
import { stripEmojis } from './bento/BentoPrimitives';

interface PromptLibraryModalProps {
  open: boolean;
  initialTemplateId?: string;
  initialTimeOfDay?: PromptTimeOfDay;
  onClose: () => void;
  onTemplatesChanged: (templates: PromptTemplateItem[]) => void;
  onApplyTemplate?: (template: PromptTemplateItem) => void;
  onMatrixUpdated?: (entries: FolderPromptMatrixEntry[]) => void;
  onNotify: (type: ToastMessage['type'], text: string) => void;
}

const TIME_LABEL_MAP: Record<PromptTimeOfDay, string> = {
  morning_sun: 'Nắng sớm',
  twilight_dusk: 'Chạng vạng',
  blue_hour_night: 'Đêm xanh',
};

type EditorViewMode = 'matrix' | 'custom_edit' | 'custom_create';

export const PromptLibraryModal: React.FC<PromptLibraryModalProps> = ({
  open,
  initialTemplateId,
  initialTimeOfDay = 'morning_sun',
  onClose,
  onTemplatesChanged,
  onApplyTemplate,
  onMatrixUpdated,
  onNotify,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const matrixTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const customTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  const uiModal = BENTO_UI_MASTER_CONFIG.modules.flow.promptStudio.modal;
  const showPathTester =
    BENTO_UI_MASTER_CONFIG.visibilityFlags.showPromptPathMatcherTester;

  const [matrixEntries, setMatrixEntries] = useState<FolderPromptMatrixEntry[]>(
    () => readCachedPromptMatrix() || DEFAULT_FOLDER_PROMPT_MATRIX,
  );
  const [templates, setTemplates] = useState<PromptTemplateItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  const [viewMode, setViewMode] = useState<EditorViewMode>('matrix');
  const [selectedFolderCode, setSelectedFolderCode] =
    useState<PromptFolderCode>('02_Rooms/Bedroom');
  const [selectedTimeOfDay, setSelectedTimeOfDay] =
    useState<PromptTimeOfDay>(initialTimeOfDay);
  const [draftMatrixPrompt, setDraftMatrixPrompt] = useState('');

  // Custom templates state
  const [selectedCustomId, setSelectedCustomId] = useState<string>('');
  const [draftCustomLabel, setDraftCustomLabel] = useState('');
  const [draftCustomCategory, setDraftCustomCategory] =
    useState<SceneCategoryKey>('bedroom');
  const [draftCustomPrompt, setDraftCustomPrompt] = useState('');
  const [confirmDeleteCustom, setConfirmDeleteCustom] = useState(false);
  const [confirmResetAll, setConfirmResetAll] = useState(false);

  // Live path / filename matcher tester
  const [pathTesterInput, setPathTesterInput] = useState(
    'Outdoor_Areas_Bedroom_285.jpg',
  );

  const loadData = async () => {
    setLoading(true);
    try {
      const [matrixRes, tplRes] = await Promise.allSettled([
        getPromptMatrix(),
        getPromptTemplates(),
      ]);

      let resolvedEntries =
        readCachedPromptMatrix() || DEFAULT_FOLDER_PROMPT_MATRIX;
      if (matrixRes.status === 'fulfilled' && Array.isArray(matrixRes.value.entries)) {
        resolvedEntries = matrixRes.value.entries;
        dispatchPromptMatrixUpdated(resolvedEntries);
        onMatrixUpdated?.(resolvedEntries);
      }
      setMatrixEntries(resolvedEntries);

      if (tplRes.status === 'fulfilled') {
        setTemplates(tplRes.value.templates || []);
        dispatchPromptLibraryUpdated(tplRes.value.templates || []);
      }

      const initCustom = (
        tplRes.status === 'fulfilled' ? tplRes.value.templates : []
      ).find((t) => !t.isBuiltIn && t.id === initialTemplateId);

      if (initCustom) {
        setViewMode('custom_edit');
        setSelectedCustomId(initCustom.id);
        setDraftCustomLabel(stripEmojis(initCustom.labelVi));
        setDraftCustomCategory(initCustom.categoryKey);
        setDraftCustomPrompt(initCustom.prompt);
      } else {
        setViewMode('matrix');
        const matchedTpl = (
          tplRes.status === 'fulfilled' ? tplRes.value.templates : []
        ).find((t) => t.id === initialTemplateId);
        const targetFolder: PromptFolderCode = matchedTpl
          ? categoryToFolderCode(matchedTpl.categoryKey)
          : initialTemplateId &&
              DEFAULT_FOLDER_PROMPT_MATRIX.some(
                (e) => e.categoryKey === initialTemplateId,
              )
            ? categoryToFolderCode(initialTemplateId)
            : '02_Rooms/Bedroom';
        setSelectedFolderCode(targetFolder);
        const t = initialTimeOfDay || 'morning_sun';
        setSelectedTimeOfDay(t);
        const entry =
          resolvedEntries.find((e) => e.folderCode === targetFolder) ||
          resolvedEntries[0];
        if (entry) {
          setDraftMatrixPrompt(entry.prompts[t] || entry.prompts.morning_sun);
        }
      }
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error
          ? err.message
          : 'Không tải được dữ liệu Thư viện Prompt.',
      );
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (open) {
      setConfirmResetAll(false);
      setConfirmDeleteCustom(false);
      void loadData();
    }
  }, [open, initialTemplateId, initialTimeOfDay]);

  const activeEntry = useMemo(
    () =>
      matrixEntries.find((e) => e.folderCode === selectedFolderCode) ||
      matrixEntries[0],
    [matrixEntries, selectedFolderCode],
  );

  const customTemplates = useMemo(
    () => templates.filter((t) => !t.isBuiltIn),
    [templates],
  );

  const roomChildren = useMemo(
    () => matrixEntries.filter((e) => e.parentGroup === '02_Rooms'),
    [matrixEntries],
  );

  const topGroupEntries = useMemo(
    () => matrixEntries.filter((e) => e.parentGroup !== '02_Rooms'),
    [matrixEntries],
  );

  const testedMatch = useMemo(() => {
    const clean = pathTesterInput.trim();
    if (!clean) return null;
    const code = detectFolderCodeFromPath(clean);
    const entry =
      matrixEntries.find((e) => e.folderCode === code) ||
      DEFAULT_FOLDER_PROMPT_MATRIX.find((e) => e.folderCode === code)!;
    return {
      folderCode: code,
      entry,
      timeOfDay: entry.defaultTimeOfDay,
    };
  }, [pathTesterInput, matrixEntries]);

  const selectFolderAndTime = (
    folderCode: PromptFolderCode,
    timeOfDay: PromptTimeOfDay = selectedTimeOfDay,
  ) => {
    setViewMode('matrix');
    setSelectedFolderCode(folderCode);
    setSelectedTimeOfDay(timeOfDay);
    const entry = matrixEntries.find((e) => e.folderCode === folderCode);
    if (entry) {
      setDraftMatrixPrompt(
        entry.prompts[timeOfDay] || entry.prompts.morning_sun,
      );
    }
  };

  const handleSelectTimeTab = (timeOfDay: PromptTimeOfDay) => {
    setSelectedTimeOfDay(timeOfDay);
    if (activeEntry) {
      setDraftMatrixPrompt(
        activeEntry.prompts[timeOfDay] || activeEntry.prompts.morning_sun,
      );
    }
  };

  const handleSaveMatrix = async () => {
    if (!activeEntry || !draftMatrixPrompt.trim()) return;
    setSaving(true);
    try {
      const res = await updateMatrixPrompt({
        folderCode: activeEntry.folderCode,
        timeOfDay: selectedTimeOfDay,
        prompt: draftMatrixPrompt.trim(),
      });
      setMatrixEntries(res.entries);
      dispatchPromptMatrixUpdated(res.entries);
      onMatrixUpdated?.(res.entries);
      const tplRes = await getPromptTemplates().catch(() => null);
      if (tplRes?.templates) {
        setTemplates(tplRes.templates);
        dispatchPromptLibraryUpdated(tplRes.templates);
        onTemplatesChanged(tplRes.templates);
      }
      onNotify(
        'success',
        `Đã lưu Prompt "${activeEntry.folderCode}" (${TIME_LABEL_MAP[selectedTimeOfDay]}).`,
      );
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Không lưu được Prompt.',
      );
    } finally {
      setSaving(false);
    }
  };

  const handleSetFolderDefaultTime = async () => {
    if (!activeEntry) return;
    setSaving(true);
    try {
      const res = await updateFolderDefaultTime({
        folderCode: activeEntry.folderCode,
        defaultTimeOfDay: selectedTimeOfDay,
      });
      setMatrixEntries(res.entries);
      dispatchPromptMatrixUpdated(res.entries);
      onMatrixUpdated?.(res.entries);
      onNotify(
        'success',
        `Đã đặt "${TIME_LABEL_MAP[selectedTimeOfDay]}" làm mặc định cho thư mục ${activeEntry.folderCode}.`,
      );
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error
          ? err.message
          : 'Không cập nhật được khung giờ mặc định.',
      );
    } finally {
      setSaving(false);
    }
  };

  const handleResetCurrentFolder = async () => {
    if (!activeEntry) return;
    setSaving(true);
    try {
      const res = await resetFolderMatrixPrompts(activeEntry.folderCode);
      setMatrixEntries(res.entries);
      dispatchPromptMatrixUpdated(res.entries);
      onMatrixUpdated?.(res.entries);
      const refreshed = res.entries.find(
        (e) => e.folderCode === activeEntry.folderCode,
      );
      if (refreshed) {
        setDraftMatrixPrompt(refreshed.prompts[selectedTimeOfDay]);
      }
      onNotify(
        'info',
        `Đã khôi phục toàn bộ 3 khung giờ của ${activeEntry.folderCode} về chuẩn gốc Nano Banana 3.`,
      );
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Không khôi phục được mục này.',
      );
    } finally {
      setSaving(false);
    }
  };

  const handleResetAll36 = async () => {
    setSaving(true);
    try {
      const res = await resetAllPromptTemplates(true);
      const matrixRes = await resetFolderMatrixPrompts();
      setMatrixEntries(matrixRes.entries);
      dispatchPromptMatrixUpdated(matrixRes.entries);
      onMatrixUpdated?.(matrixRes.entries);
      setTemplates(res.templates);
      dispatchPromptLibraryUpdated(res.templates);
      onTemplatesChanged(res.templates);
      const refreshed = matrixRes.entries.find(
        (e) => e.folderCode === selectedFolderCode,
      );
      if (refreshed) {
        setDraftMatrixPrompt(refreshed.prompts[selectedTimeOfDay]);
      }
      setConfirmResetAll(false);
      onNotify('success', 'Đã khôi phục toàn bộ 36 Prompt chuẩn Nano Banana 3!');
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Không khôi phục được bộ 36 Prompt.',
      );
    } finally {
      setSaving(false);
    }
  };

  const insertSnippetAtCursor = (snippetText: string) => {
    const targetRef =
      viewMode === 'matrix' ? matrixTextareaRef.current : customTextareaRef.current;
    const setter =
      viewMode === 'matrix' ? setDraftMatrixPrompt : setDraftCustomPrompt;
    const current =
      viewMode === 'matrix' ? draftMatrixPrompt : draftCustomPrompt;

    if (!targetRef) {
      setter(`${current.trim()} ${snippetText}`.trim());
      return;
    }
    const start = targetRef.selectionStart ?? current.length;
    const end = targetRef.selectionEnd ?? current.length;
    const before = current.slice(0, start);
    const after = current.slice(end);
    const needsSpaceBefore =
      before.length > 0 && !before.endsWith(' ') && !before.endsWith('\n');
    const needsSpaceAfter =
      after.length > 0 && !after.startsWith(' ') && !after.startsWith('\n');
    const insertion = `${needsSpaceBefore ? ' ' : ''}${snippetText}${needsSpaceAfter ? ' ' : ''}`;
    const nextText = `${before}${insertion}${after}`;
    setter(nextText);
    setTimeout(() => {
      targetRef.focus();
      const pos = start + insertion.length;
      targetRef.setSelectionRange(pos, pos);
    }, 0);
  };

  const handleSelectCustom = (tpl: PromptTemplateItem) => {
    setViewMode('custom_edit');
    setConfirmDeleteCustom(false);
    setSelectedCustomId(tpl.id);
    setDraftCustomLabel(stripEmojis(tpl.labelVi));
    setDraftCustomCategory(tpl.categoryKey);
    setDraftCustomPrompt(tpl.prompt);
  };

  const handleStartCreateCustom = () => {
    setViewMode('custom_create');
    setConfirmDeleteCustom(false);
    setDraftCustomLabel('');
    setDraftCustomCategory('bedroom');
    setDraftCustomPrompt(
      activeEntry?.prompts[selectedTimeOfDay] ||
        DEFAULT_FOLDER_PROMPT_MATRIX[2].prompts.morning_sun,
    );
  };

  const handleSaveCustom = async () => {
    if (!draftCustomLabel.trim() || !draftCustomPrompt.trim()) {
      onNotify('warning', 'Vui lòng nhập tên và nội dung Prompt tự tạo.');
      return;
    }
    setSaving(true);
    try {
      if (viewMode === 'custom_create') {
        const res = await createPromptTemplate({
          labelVi: draftCustomLabel.trim(),
          icon: '',
          categoryKey: draftCustomCategory,
          prompt: draftCustomPrompt.trim(),
          isQuickPreset: true,
        });
        setTemplates(res.templates);
        dispatchPromptLibraryUpdated(res.templates);
        onTemplatesChanged(res.templates);
        setSelectedCustomId(res.template.id);
        setViewMode('custom_edit');
        onNotify('success', `Đã tạo mẫu "${stripEmojis(res.template.labelVi)}".`);
      } else if (selectedCustomId) {
        const res = await updatePromptTemplate(selectedCustomId, {
          labelVi: draftCustomLabel.trim(),
          icon: '',
          categoryKey: draftCustomCategory,
          prompt: draftCustomPrompt.trim(),
        });
        setTemplates(res.templates);
        dispatchPromptLibraryUpdated(res.templates);
        onTemplatesChanged(res.templates);
        onNotify('success', `Đã cập nhật mẫu "${stripEmojis(res.template.labelVi)}".`);
      }
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Không lưu được mẫu tự tạo.',
      );
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteCustom = async () => {
    if (!selectedCustomId) return;
    setSaving(true);
    try {
      const res = await deleteOrResetPromptTemplate(selectedCustomId);
      setTemplates(res.templates);
      dispatchPromptLibraryUpdated(res.templates);
      onTemplatesChanged(res.templates);
      setConfirmDeleteCustom(false);
      setViewMode('matrix');
      onNotify('info', 'Đã xóa mẫu Prompt tự tạo.');
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Không xóa được mẫu Prompt.',
      );
    } finally {
      setSaving(false);
    }
  };

  const handleExportJson = () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      version: PROMPT_PRESET_VERSION,
      matrix: matrixEntries,
      templates,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `nano-banana-3-matrix-prompts-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    onNotify('success', 'Đã xuất file JSON Ma trận 36 Prompt.');
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setSaving(true);
    try {
      const raw = await file.text();
      const parsed = JSON.parse(raw) as ImportPromptLibraryPayload;
      const res = await importPromptTemplates(parsed);
      setTemplates(res.templates);
      dispatchPromptLibraryUpdated(res.templates);
      onTemplatesChanged(res.templates);
      await loadData();
      onNotify('success', 'Đã nhập dữ liệu Thư viện Prompt thành công.');
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'File JSON không hợp lệ.',
      );
    } finally {
      setSaving(false);
    }
  };

  if (!open) return null;

  const isCurrentMatrixModified =
    activeEntry &&
    draftMatrixPrompt.trim() !==
      (activeEntry.prompts[selectedTimeOfDay] || '').trim();

  const matrixWordCount = draftMatrixPrompt.trim()
    ? draftMatrixPrompt.trim().split(/\s+/).length
    : 0;

  return (
    <div
      data-testid="prompt-library-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-2 sm:p-4 backdrop-blur-sm"
    >
      <div className="flex max-h-[94vh] w-full max-w-6xl flex-col overflow-hidden rounded-3xl border border-slate-200 bg-white shadow-2xl">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-50 px-4 py-3.5 sm:px-6">
          <div className="min-w-0">
            <h2 className="text-lg sm:text-xl font-extrabold text-slate-900">
              {uiModal.title}
            </h2>
            <p className="text-xs sm:text-sm text-slate-600">
              {uiModal.subtitle}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept="application/json,.json"
              className="hidden"
              onChange={handleImportFile}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
            >
              <Upload className="h-3.5 w-3.5" />
              Nhập JSON
            </button>
            <button
              type="button"
              onClick={handleExportJson}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
            >
              <Download className="h-3.5 w-3.5" />
              Xuất JSON
            </button>
            {confirmResetAll ? (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={saving}
                  onClick={handleResetAll36}
                  className="rounded-xl bg-rose-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-rose-700 cursor-pointer"
                >
                  Xác nhận khôi phục 36 Prompt
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmResetAll(false)}
                  className="rounded-xl border border-slate-300 px-2.5 py-1.5 text-xs text-slate-600 cursor-pointer"
                >
                  Hủy
                </button>
              </div>
            ) : (
              <button
                type="button"
                data-testid="reset-all-36-btn"
                onClick={() => setConfirmResetAll(true)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-bold text-amber-900 hover:bg-amber-100 cursor-pointer"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                {uiModal.resetAll36Button}
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Đóng cửa sổ"
              className="rounded-xl p-1.5 text-slate-500 hover:bg-slate-200 hover:text-slate-900 cursor-pointer"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Body: 2-Column Bento Folder Tree & Editor */}
        <div className="grid flex-1 grid-cols-1 overflow-y-auto lg:grid-cols-12">
          {/* Left column: 2-level Folder Tree (01 .. 08) */}
          <aside className="border-b border-slate-200 bg-slate-50/70 p-4 lg:col-span-4 lg:border-b-0 lg:border-r space-y-4 overflow-y-auto">
            <div className="flex items-center gap-2 text-sm font-extrabold text-slate-800">
              <FolderTree className="h-4 w-4 text-indigo-600" />
              <span>{uiModal.leftTreeTitle}</span>
            </div>

            <div className="space-y-1.5">
              {/* 01_Exterior */}
              {topGroupEntries
                .filter((e) => e.folderCode === '01_Exterior')
                .map((entry) => {
                  const selected =
                    viewMode === 'matrix' &&
                    selectedFolderCode === entry.folderCode;
                  const modifiedAny = Object.values(entry.isModifiedByTime).some(
                    Boolean,
                  );
                  return (
                    <button
                      key={entry.folderCode}
                      type="button"
                      data-testid={`folder-tree-item-${entry.folderCode}`}
                      onClick={() => selectFolderAndTime(entry.folderCode)}
                      className={`flex w-full items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-sm transition cursor-pointer ${
                        selected
                          ? 'border-indigo-600 bg-indigo-600 text-white shadow-sm'
                          : 'border-slate-200 bg-white text-slate-800 hover:border-indigo-300 hover:bg-indigo-50/50'
                      }`}
                    >
                      <span className="font-bold truncate">
                        {entry.folderCode}
                      </span>
                      <span className="flex items-center gap-1 shrink-0">
                        {modifiedAny && (
                          <span
                            className={`rounded-md px-1.5 py-0.5 text-[10px] font-bold ${
                              selected
                                ? 'bg-amber-300 text-slate-900'
                                : 'bg-amber-100 text-amber-800'
                            }`}
                          >
                            Đã sửa
                          </span>
                        )}
                        <span
                          className={`rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                            selected
                              ? 'bg-indigo-500 text-white'
                              : 'bg-slate-100 text-slate-700'
                          }`}
                        >
                          {TIME_LABEL_MAP[entry.defaultTimeOfDay]}
                        </span>
                      </span>
                    </button>
                  );
                })}

              {/* 02_Rooms parent group + 5 indented sub-folders */}
              <div className="rounded-2xl border border-slate-200 bg-white p-2 space-y-1">
                <div className="flex items-center gap-1.5 px-2 py-1 text-xs font-extrabold uppercase tracking-wide text-indigo-800">
                  <FolderOpen className="h-3.5 w-3.5 text-indigo-600" />
                  <span>{uiModal.roomGroupLabel}</span>
                </div>
                <div className="space-y-1 pl-3 border-l-2 border-indigo-100 ml-2">
                  {roomChildren.map((entry) => {
                    const selected =
                      viewMode === 'matrix' &&
                      selectedFolderCode === entry.folderCode;
                    const modifiedAny = Object.values(
                      entry.isModifiedByTime,
                    ).some(Boolean);
                    return (
                      <button
                        key={entry.folderCode}
                        type="button"
                        data-testid={`folder-tree-item-${entry.folderCode}`}
                        onClick={() => selectFolderAndTime(entry.folderCode)}
                        className={`flex w-full items-center justify-between gap-2 rounded-xl border px-2.5 py-2 text-left text-sm transition cursor-pointer ${
                          selected
                            ? 'border-indigo-600 bg-indigo-600 text-white shadow-sm'
                            : 'border-slate-100 bg-slate-50/70 text-slate-800 hover:border-indigo-300 hover:bg-indigo-50'
                        }`}
                      >
                        <span className="font-semibold truncate">
                          {entry.displayName}
                        </span>
                        <span className="flex items-center gap-1 shrink-0">
                          {modifiedAny && (
                            <span
                              className={`rounded-md px-1.5 py-0.5 text-[10px] font-bold ${
                                selected
                                  ? 'bg-amber-300 text-slate-900'
                                  : 'bg-amber-100 text-amber-800'
                              }`}
                            >
                              Đã sửa
                            </span>
                          )}
                          <span
                            className={`rounded-md px-1.5 py-0.5 text-[11px] font-semibold ${
                              selected
                                ? 'bg-indigo-500 text-white'
                                : 'bg-white text-slate-700 border border-slate-200'
                            }`}
                          >
                            {TIME_LABEL_MAP[entry.defaultTimeOfDay]}
                          </span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 03_Dining_Food .. 08_Surrounding_Views */}
              {topGroupEntries
                .filter((e) => e.folderCode !== '01_Exterior')
                .map((entry) => {
                  const selected =
                    viewMode === 'matrix' &&
                    selectedFolderCode === entry.folderCode;
                  const modifiedAny = Object.values(entry.isModifiedByTime).some(
                    Boolean,
                  );
                  return (
                    <button
                      key={entry.folderCode}
                      type="button"
                      data-testid={`folder-tree-item-${entry.folderCode}`}
                      onClick={() => selectFolderAndTime(entry.folderCode)}
                      className={`flex w-full items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-sm transition cursor-pointer ${
                        selected
                          ? 'border-indigo-600 bg-indigo-600 text-white shadow-sm'
                          : 'border-slate-200 bg-white text-slate-800 hover:border-indigo-300 hover:bg-indigo-50/50'
                      }`}
                    >
                      <span className="font-bold truncate">
                        {entry.folderCode}
                      </span>
                      <span className="flex items-center gap-1 shrink-0">
                        {modifiedAny && (
                          <span
                            className={`rounded-md px-1.5 py-0.5 text-[10px] font-bold ${
                              selected
                                ? 'bg-amber-300 text-slate-900'
                                : 'bg-amber-100 text-amber-800'
                            }`}
                          >
                            Đã sửa
                          </span>
                        )}
                        <span
                          className={`rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                            selected
                              ? 'bg-indigo-500 text-white'
                              : 'bg-slate-100 text-slate-700'
                          }`}
                        >
                          {TIME_LABEL_MAP[entry.defaultTimeOfDay]}
                        </span>
                      </span>
                    </button>
                  );
                })}
            </div>

            {/* Custom Templates section */}
            <div className="border-t border-slate-200 pt-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-extrabold uppercase tracking-wide text-slate-600">
                  {uiModal.customGroupTitle}
                </span>
                <button
                  type="button"
                  onClick={handleStartCreateCustom}
                  className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-xs font-bold text-indigo-700 hover:bg-indigo-100 cursor-pointer"
                >
                  <Plus className="h-3.5 w-3.5" />
                  {uiModal.addCustomButton}
                </button>
              </div>
              {customTemplates.length === 0 ? (
                <p className="text-xs text-slate-500">
                  Chưa có mẫu tự tạo riêng.
                </p>
              ) : (
                <div className="space-y-1">
                  {customTemplates.map((tpl) => {
                    const selected =
                      viewMode === 'custom_edit' && selectedCustomId === tpl.id;
                    return (
                      <button
                        key={tpl.id}
                        type="button"
                        onClick={() => handleSelectCustom(tpl)}
                        className={`flex w-full items-center justify-between rounded-xl border px-3 py-2 text-left text-xs font-semibold cursor-pointer ${
                          selected
                            ? 'border-indigo-600 bg-indigo-600 text-white'
                            : 'border-slate-200 bg-white text-slate-700 hover:bg-indigo-50'
                        }`}
                      >
                        <span className="truncate">
                          {stripEmojis(tpl.labelVi)}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </aside>

          {/* Right column: 3-Tab Time Editor & Live Path Tester */}
          <div className="p-4 sm:p-6 lg:col-span-8 space-y-5 overflow-y-auto">
            {loading ? (
              <div className="flex items-center justify-center py-16 text-slate-500">
                <Loader2 className="mr-2 h-5 w-5 animate-spin" />
                Đang tải Ma trận 36 Prompt...
              </div>
            ) : viewMode === 'matrix' && activeEntry ? (
              <div className="space-y-4">
                <div className="rounded-2xl border border-slate-200 bg-slate-50/80 p-4 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-lg font-extrabold text-slate-900">
                      {activeEntry.labelVi}
                    </h3>
                    <span className="rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-xs font-bold text-indigo-800">
                      {activeEntry.folderCode}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-600">
                    <span className="font-semibold text-slate-700">
                      {uiModal.keywordsLabel}
                    </span>
                    {activeEntry.keywords.map((kw) => (
                      <span
                        key={kw}
                        className="rounded-md border border-slate-200 bg-white px-2 py-0.5 font-mono text-[11px] text-slate-700"
                      >
                        {kw}
                      </span>
                    ))}
                  </div>
                </div>

                {/* 3 Time-of-Day Tabs */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="grid grid-cols-3 gap-2 w-full sm:w-auto">
                    {PROMPT_TIME_OF_DAY_META.map((meta) => {
                      const active = selectedTimeOfDay === meta.id;
                      const modified = activeEntry.isModifiedByTime[meta.id];
                      return (
                        <button
                          key={meta.id}
                          type="button"
                          data-testid={`modal-time-tab-${meta.id}`}
                          onClick={() => handleSelectTimeTab(meta.id)}
                          className={`rounded-xl border px-3.5 py-2 text-sm font-bold transition cursor-pointer ${
                            active
                              ? 'border-indigo-600 bg-indigo-600 text-white shadow-sm'
                              : 'border-slate-200 bg-white text-slate-800 hover:border-indigo-300 hover:bg-indigo-50/50'
                          }`}
                        >
                          <span>{meta.label}</span>
                          {modified && (
                            <span
                              className={`ml-1.5 text-[10px] ${
                                active ? 'text-amber-200' : 'text-amber-600'
                              }`}
                            >
                              *
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>

                  {activeEntry.defaultTimeOfDay === selectedTimeOfDay ? (
                    <span className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs font-bold text-emerald-800">
                      <Check className="h-3.5 w-3.5" />
                      {uiModal.isDefaultTimeBadge}
                    </span>
                  ) : (
                    <button
                      type="button"
                      data-testid="set-default-time-btn"
                      disabled={saving}
                      onClick={handleSetFolderDefaultTime}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-300 bg-indigo-50 px-3 py-1.5 text-xs font-bold text-indigo-800 hover:bg-indigo-100 cursor-pointer disabled:opacity-50"
                    >
                      <Clock className="h-3.5 w-3.5" />
                      {uiModal.setDefaultTimeButton}
                    </button>
                  )}
                </div>

                {/* Large Prompt Editor Textarea */}
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                    <span className="font-semibold">
                      Prompt tiếng Anh cho {activeEntry.folderCode} ({TIME_LABEL_MAP[selectedTimeOfDay]})
                    </span>
                    <span className="font-mono font-semibold">
                      {matrixWordCount} từ
                      {isCurrentMatrixModified ? ' (chưa lưu)' : ''}
                    </span>
                  </div>
                  <textarea
                    ref={matrixTextareaRef}
                    data-testid="matrix-prompt-textarea"
                    value={draftMatrixPrompt}
                    onChange={(e) => setDraftMatrixPrompt(e.target.value)}
                    rows={8}
                    className="min-h-[240px] w-full rounded-2xl border border-slate-300 bg-slate-50 p-4 text-[15px] leading-relaxed text-slate-900 focus:border-indigo-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                  />
                  <div className="flex flex-wrap gap-1.5">
                    {PROMPT_QUICK_INSERT_SNIPPETS.map((snip) => (
                      <button
                        key={snip.id}
                        type="button"
                        onClick={() => insertSnippetAtCursor(snip.text)}
                        className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-indigo-50 hover:text-indigo-700 cursor-pointer"
                      >
                        {snip.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Action Row */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <button
                    type="button"
                    disabled={saving}
                    onClick={handleResetCurrentFolder}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100 cursor-pointer disabled:opacity-50"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    {uiModal.resetSingleFolderButton}
                  </button>

                  <div className="flex flex-wrap items-center gap-2">
                    {onApplyTemplate && (
                      <button
                        type="button"
                        onClick={() => {
                          onApplyTemplate({
                            id: activeEntry.categoryKey,
                            labelVi: activeEntry.labelVi,
                            icon: '',
                            categoryKey: activeEntry.categoryKey,
                            group: 'room_preset',
                            defaultPrompt:
                              activeEntry.defaultPrompts[selectedTimeOfDay] ||
                              activeEntry.prompts[selectedTimeOfDay],
                            prompt:
                              draftMatrixPrompt.trim() ||
                              activeEntry.prompts[selectedTimeOfDay],
                            isBuiltIn: true,
                            isQuickPreset: true,
                            isModified: false,
                            updatedAt: Date.now(),
                          });
                          onClose();
                        }}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-300 bg-emerald-50 px-3.5 py-2 text-sm font-bold text-emerald-800 hover:bg-emerald-100 cursor-pointer"
                      >
                        <Check className="h-4 w-4" />
                        {uiModal.applyToInputButton}
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={saving || !draftMatrixPrompt.trim()}
                      onClick={handleSaveMatrix}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-sm font-bold text-white hover:bg-indigo-700 cursor-pointer disabled:opacity-50"
                    >
                      {saving ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Save className="h-4 w-4" />
                      )}
                      {uiModal.saveMatrixButton}
                    </button>
                  </div>
                </div>

                {/* Live Path / Filename Matcher Tester */}
                {showPathTester && (
                  <div className="rounded-2xl border border-indigo-200 bg-indigo-50/40 p-4 space-y-2.5">
                    <div className="flex items-center gap-2 text-sm font-extrabold text-indigo-950">
                      <Search className="h-4 w-4 text-indigo-600" />
                      <span>{uiModal.pathTesterTitle}</span>
                    </div>
                    <input
                      type="text"
                      data-testid="prompt-path-tester-input"
                      value={pathTesterInput}
                      onChange={(e) => setPathTesterInput(e.target.value)}
                      placeholder={uiModal.pathTesterPlaceholder}
                      className="h-10 w-full rounded-xl border border-indigo-200 bg-white px-3 text-sm text-slate-900 focus:border-indigo-500 focus:outline-none"
                    />
                    {testedMatch && (
                      <div
                        data-testid="prompt-path-tester-result"
                        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-indigo-100 bg-white px-3.5 py-2 text-xs text-slate-700"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <Sparkles className="h-3.5 w-3.5 text-indigo-600 shrink-0" />
                          <span>Khớp mục:</span>
                          <span className="font-bold text-indigo-700">
                            {testedMatch.folderCode}
                          </span>
                          <span>({testedMatch.entry.labelVi})</span>
                          <span>|</span>
                          <span className="font-semibold text-emerald-700">
                            Khung giờ mặc định: {TIME_LABEL_MAP[testedMatch.timeOfDay]}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            selectFolderAndTime(
                              testedMatch.folderCode,
                              testedMatch.timeOfDay,
                            )
                          }
                          className="rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 font-bold text-indigo-700 hover:bg-indigo-100 cursor-pointer"
                        >
                          Đi tới mục này
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            ) : (
              /* Custom Template Create / Edit */
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-lg font-extrabold text-slate-900">
                    {viewMode === 'custom_create'
                      ? 'Tạo mẫu Prompt mới'
                      : 'Chỉnh sửa mẫu Prompt tự tạo'}
                  </h3>
                  <button
                    type="button"
                    onClick={() => selectFolderAndTime(selectedFolderCode)}
                    className="rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
                  >
                    Quay lại Cây Thư Mục
                  </button>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <label className="block space-y-1">
                    <span className="text-xs font-bold text-slate-700">
                      Tên mẫu Prompt
                    </span>
                    <input
                      type="text"
                      value={draftCustomLabel}
                      onChange={(e) => setDraftCustomLabel(e.target.value)}
                      placeholder="Ví dụ: Villa mặt biển hoàng hôn"
                      className="h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-xs font-bold text-slate-700">
                      Nhóm không gian
                    </span>
                    <select
                      value={draftCustomCategory}
                      onChange={(e) =>
                        setDraftCustomCategory(e.target.value as SceneCategoryKey)
                      }
                      className="h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm text-slate-900"
                    >
                      {OTA_CATEGORY_OPTIONS.map((opt) => (
                        <option key={opt.key} value={opt.key}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <textarea
                  ref={customTextareaRef}
                  value={draftCustomPrompt}
                  onChange={(e) => setDraftCustomPrompt(e.target.value)}
                  rows={8}
                  className="min-h-[240px] w-full rounded-2xl border border-slate-300 bg-slate-50 p-4 text-[15px] leading-relaxed text-slate-900"
                />

                <div className="flex flex-wrap gap-1.5">
                  {PROMPT_QUICK_INSERT_SNIPPETS.map((snip) => (
                    <button
                      key={snip.id}
                      type="button"
                      onClick={() => insertSnippetAtCursor(snip.text)}
                      className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-indigo-50 cursor-pointer"
                    >
                      {snip.label}
                    </button>
                  ))}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <div>
                    {viewMode === 'custom_edit' &&
                      (confirmDeleteCustom ? (
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={saving}
                            onClick={handleDeleteCustom}
                            className="rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-rose-700 cursor-pointer"
                          >
                            Xác nhận xóa
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteCustom(false)}
                            className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-600 cursor-pointer"
                          >
                            Hủy
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteCustom(true)}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100 cursor-pointer"
                        >
                          <Trash2 className="h-4 w-4" />
                          Xóa mẫu tự tạo
                        </button>
                      ))}
                  </div>

                  <div className="flex items-center gap-2">
                    {viewMode === 'custom_edit' && onApplyTemplate && (
                      <button
                        type="button"
                        onClick={() => {
                          onApplyTemplate({
                            id: selectedCustomId,
                            labelVi: draftCustomLabel.trim(),
                            icon: '',
                            categoryKey: draftCustomCategory,
                            group: 'custom',
                            defaultPrompt: draftCustomPrompt.trim(),
                            prompt: draftCustomPrompt.trim(),
                            isBuiltIn: false,
                            isQuickPreset: true,
                            isModified: true,
                            updatedAt: Date.now(),
                          });
                          onClose();
                        }}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-300 bg-emerald-50 px-3.5 py-2 text-sm font-bold text-emerald-800 cursor-pointer"
                      >
                        <Check className="h-4 w-4" />
                        {uiModal.applyToInputButton}
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={saving || !draftCustomPrompt.trim()}
                      onClick={handleSaveCustom}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-4 py-2 text-sm font-bold text-white hover:bg-indigo-700 cursor-pointer disabled:opacity-50"
                    >
                      {saving ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Save className="h-4 w-4" />
                      )}
                      {viewMode === 'custom_create'
                        ? 'Tạo mẫu mới'
                        : 'Lưu thay đổi'}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
