import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Download,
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
import {
  createPromptTemplate,
  deleteOrResetPromptTemplate,
  getPromptTemplates,
  importPromptTemplates,
  resetAllPromptTemplates,
  updatePromptTemplate,
} from '../services/api';
import {
  ImportPromptLibraryPayload,
  PromptTemplateItem,
  SceneCategoryKey,
  ToastMessage,
} from '../types';
import {
  OTA_CATEGORY_OPTIONS,
  PROMPT_PRESET_VERSION,
  PROMPT_QUICK_INSERT_SNIPPETS,
  dispatchPromptLibraryUpdated,
} from '../utils/minimalistPrompts';

interface PromptLibraryModalProps {
  open: boolean;
  initialTemplateId?: string;
  onClose: () => void;
  onTemplatesChanged: (templates: PromptTemplateItem[]) => void;
  onApplyTemplate?: (template: PromptTemplateItem) => void;
  onNotify: (type: ToastMessage['type'], text: string) => void;
}

const QUICK_ICON_CHOICES = [
  '✨',
  '🛏️',
  '🛋️',
  '🛁',
  '🍳',
  '🍽️',
  '🏛️',
  '🏢',
  '🌊',
  '☕',
  '🏊',
  '💼',
  '☀️',
  '🌅',
  '🌙',
];

export const PromptLibraryModal: React.FC<PromptLibraryModalProps> = ({
  open,
  initialTemplateId,
  onClose,
  onTemplatesChanged,
  onApplyTemplate,
  onNotify,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const [templates, setTemplates] = useState<PromptTemplateItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  const [selectedId, setSelectedId] = useState<string>('');
  const [isCreating, setIsCreating] = useState(false);

  // Form fields
  const [draftLabel, setDraftLabel] = useState('');
  const [draftIcon, setDraftIcon] = useState('✨');
  const [draftCategory, setDraftCategory] = useState<SceneCategoryKey>('bedroom');
  const [draftQuickPreset, setDraftQuickPreset] = useState(true);
  const [draftPrompt, setDraftPrompt] = useState('');

  const [showOriginalDiff, setShowOriginalDiff] = useState(false);
  const [confirmResetAll, setConfirmResetAll] = useState(false);
  const [keepCustomOnResetAll, setKeepCustomOnResetAll] = useState(true);
  const [confirmDeleteCustom, setConfirmDeleteCustom] = useState(false);

  const loadSelectedIntoForm = (item: PromptTemplateItem | undefined) => {
    if (!item) return;
    setSelectedId(item.id);
    setIsCreating(false);
    setDraftLabel(item.labelVi);
    setDraftIcon(item.icon || '✨');
    setDraftCategory(item.categoryKey);
    setDraftQuickPreset(item.isQuickPreset);
    setDraftPrompt(item.prompt);
    setShowOriginalDiff(false);
    setConfirmDeleteCustom(false);
  };

  useEffect(() => {
    if (!open) return;
    setConfirmResetAll(false);
    setConfirmDeleteCustom(false);
    setLoading(true);
    getPromptTemplates()
      .then((res) => {
        const list = res.templates || [];
        setTemplates(list);
        dispatchPromptLibraryUpdated(list);
        const preferred =
          (initialTemplateId && list.find((t) => t.id === initialTemplateId)) ||
          list.find((t) => t.id === 'bedroom') ||
          list[0];
        loadSelectedIntoForm(preferred);
      })
      .catch((err) => {
        onNotify(
          'error',
          err instanceof Error ? err.message : 'Không tải được Thư viện Prompt.',
        );
      })
      .finally(() => setLoading(false));
  }, [open, initialTemplateId]);

  const selectedTemplate = useMemo(
    () => templates.find((t) => t.id === selectedId),
    [templates, selectedId],
  );

  const filteredTemplates = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return templates;
    return templates.filter(
      (t) =>
        t.labelVi.toLowerCase().includes(q) ||
        t.id.toLowerCase().includes(q) ||
        t.categoryKey.toLowerCase().includes(q) ||
        t.prompt.toLowerCase().includes(q),
    );
  }, [templates, searchQuery]);

  const roomTemplates = useMemo(
    () => filteredTemplates.filter((t) => t.group === 'room_preset'),
    [filteredTemplates],
  );
  const lightingTemplates = useMemo(
    () => filteredTemplates.filter((t) => t.group === 'lighting'),
    [filteredTemplates],
  );
  const customTemplates = useMemo(
    () => filteredTemplates.filter((t) => t.group === 'custom'),
    [filteredTemplates],
  );

  const hasUnsavedChanges = useMemo(() => {
    if (isCreating) {
      return Boolean(draftLabel.trim() || draftPrompt.trim());
    }
    if (!selectedTemplate) return false;
    return (
      draftPrompt.trim() !== selectedTemplate.prompt.trim() ||
      draftLabel.trim() !== selectedTemplate.labelVi.trim() ||
      draftIcon.trim() !== selectedTemplate.icon.trim() ||
      draftCategory !== selectedTemplate.categoryKey ||
      (!selectedTemplate.isBuiltIn &&
        draftQuickPreset !== selectedTemplate.isQuickPreset)
    );
  }, [
    isCreating,
    selectedTemplate,
    draftPrompt,
    draftLabel,
    draftIcon,
    draftCategory,
    draftQuickPreset,
  ]);

  if (!open) return null;

  const handleStartCreateNew = () => {
    setIsCreating(true);
    setSelectedId('');
    setDraftLabel('');
    setDraftIcon('✨');
    setDraftCategory(selectedTemplate?.categoryKey || 'bedroom');
    setDraftQuickPreset(true);
    setDraftPrompt(selectedTemplate?.prompt || '');
    setShowOriginalDiff(false);
    setConfirmDeleteCustom(false);
  };

  const handleInsertSnippet = (snippetText: string) => {
    const el = textareaRef.current;
    if (!el) {
      setDraftPrompt((prev) =>
        prev.trim() ? `${prev.trim()} ${snippetText}` : snippetText,
      );
      return;
    }
    const start = el.selectionStart ?? draftPrompt.length;
    const end = el.selectionEnd ?? draftPrompt.length;
    const before = draftPrompt.slice(0, start);
    const after = draftPrompt.slice(end);
    const needLeadSpace = before.length > 0 && !/\s$/.test(before);
    const needTrailSpace = after.length > 0 && !/^\s/.test(after);
    const inserted = `${needLeadSpace ? ' ' : ''}${snippetText}${needTrailSpace ? ' ' : ''}`;
    const next = before + inserted + after;
    setDraftPrompt(next);
    requestAnimationFrame(() => {
      el.focus();
      const cursor = before.length + inserted.length;
      el.setSelectionRange(cursor, cursor);
    });
  };

  const applyNewList = (
    nextTemplates: PromptTemplateItem[],
    focusId?: string,
  ) => {
    setTemplates(nextTemplates);
    dispatchPromptLibraryUpdated(nextTemplates);
    onTemplatesChanged(nextTemplates);
    const target =
      (focusId && nextTemplates.find((t) => t.id === focusId)) ||
      nextTemplates[0];
    loadSelectedIntoForm(target);
  };

  const handleSave = async () => {
    if (!draftPrompt.trim()) {
      onNotify('warning', 'Nội dung Prompt không được để trống.');
      return;
    }
    setSaving(true);
    try {
      if (isCreating) {
        if (!draftLabel.trim()) {
          onNotify('warning', 'Vui lòng nhập Tên hiển thị cho loại Prompt mới.');
          setSaving(false);
          return;
        }
        const res = await createPromptTemplate({
          labelVi: draftLabel.trim(),
          icon: draftIcon.trim() || '✨',
          categoryKey: draftCategory,
          prompt: draftPrompt.trim(),
          isQuickPreset: draftQuickPreset,
        });
        applyNewList(res.templates, res.template.id);
        onNotify(
          'success',
          `Đã tạo loại Prompt mới "${res.template.icon} ${res.template.labelVi}".`,
        );
      } else if (selectedTemplate) {
        const res = await updatePromptTemplate(selectedTemplate.id, {
          prompt: draftPrompt.trim(),
          labelVi: draftLabel.trim() || selectedTemplate.labelVi,
          icon: draftIcon.trim() || selectedTemplate.icon,
          categoryKey:
            selectedTemplate.group === 'lighting'
              ? selectedTemplate.categoryKey
              : draftCategory,
          isQuickPreset: selectedTemplate.isBuiltIn
            ? undefined
            : draftQuickPreset,
        });
        applyNewList(res.templates, res.template.id);
        onNotify(
          'success',
          `Đã lưu cập nhật mẫu "${res.template.icon} ${res.template.labelVi}" vào backend.`,
        );
      }
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Không lưu được mẫu Prompt.',
      );
    } finally {
      setSaving(false);
    }
  };

  const handleResetSingle = async () => {
    if (!selectedTemplate || !selectedTemplate.isBuiltIn) return;
    if (!selectedTemplate.isModified) {
      loadSelectedIntoForm(selectedTemplate);
      return;
    }
    setSaving(true);
    try {
      const res = await deleteOrResetPromptTemplate(selectedTemplate.id);
      applyNewList(res.templates, selectedTemplate.id);
      onNotify(
        'info',
        `Đã khôi phục "${selectedTemplate.labelVi}" về mặc định gốc.`,
      );
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Không khôi phục được mẫu.',
      );
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteCustom = async () => {
    if (!selectedTemplate || selectedTemplate.isBuiltIn) return;
    setSaving(true);
    try {
      const deletedName = selectedTemplate.labelVi;
      const res = await deleteOrResetPromptTemplate(selectedTemplate.id);
      applyNewList(res.templates, 'bedroom');
      onNotify('info', `Đã xóa mẫu tự tạo "${deletedName}".`);
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Không xóa được mẫu.',
      );
    } finally {
      setSaving(false);
      setConfirmDeleteCustom(false);
    }
  };

  const handleResetAll = async () => {
    setSaving(true);
    try {
      const res = await resetAllPromptTemplates(keepCustomOnResetAll);
      applyNewList(res.templates, selectedId || 'bedroom');
      setConfirmResetAll(false);
      onNotify(
        'success',
        `Đã khôi phục ${res.resetCount} mẫu mặc định về nguyên bản${
          keepCustomOnResetAll ? ' (giữ nguyên mẫu tự tạo)' : ''
        }.`,
      );
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Không khôi phục được tất cả mẫu.',
      );
    } finally {
      setSaving(false);
    }
  };

  const handleExportJson = () => {
    const payload = {
      version: PROMPT_PRESET_VERSION,
      exportedAt: new Date().toISOString(),
      templates: templates.map((t) => ({
        id: t.id,
        labelVi: t.labelVi,
        icon: t.icon,
        categoryKey: t.categoryKey,
        group: t.group,
        prompt: t.prompt,
        isBuiltIn: t.isBuiltIn,
        isQuickPreset: t.isQuickPreset,
        isModified: t.isModified,
      })),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `prompt-library-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    onNotify('success', 'Đã xuất file JSON sao lưu toàn bộ Thư viện Prompt.');
  };

  const handleImportJsonFile = async (
    e: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const raw = await file.text();
      const parsed = JSON.parse(raw) as ImportPromptLibraryPayload;
      setSaving(true);
      const res = await importPromptTemplates(parsed);
      applyNewList(res.templates, selectedId || 'bedroom');
      onNotify(
        'success',
        `Đã nhập JSON thành công (${res.importedOverrides} mẫu sửa đổi, ${res.importedCustom} mẫu tự tạo).`,
      );
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'File JSON nhập vào không hợp lệ.',
      );
    } finally {
      setSaving(false);
    }
  };

  const renderGroupList = (title: string, items: PromptTemplateItem[]) => {
    if (items.length === 0) return null;
    return (
      <div className="space-y-1">
        <div className="px-2 pt-2 text-[10px] font-bold tracking-wide text-slate-500 uppercase">
          {title} ({items.length})
        </div>
        {items.map((item) => {
          const active = !isCreating && item.id === selectedId;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => loadSelectedIntoForm(item)}
              className={`flex w-full items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-left text-xs transition cursor-pointer ${
                active
                  ? 'border-indigo-500 bg-indigo-50 text-indigo-950 shadow-xs'
                  : 'border-transparent bg-white text-slate-700 hover:border-slate-200 hover:bg-slate-50'
              }`}
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 font-semibold">
                  <span className="shrink-0">{item.icon}</span>
                  <span className="truncate">{item.labelVi}</span>
                </div>
                <div className="mt-0.5 truncate font-mono text-[10px] text-slate-400">
                  {item.id}
                </div>
              </div>
              {!item.isBuiltIn ? (
                <span className="shrink-0 rounded-full bg-purple-100 px-1.5 py-0.5 text-[10px] font-bold text-purple-700">
                  Tự tạo
                </span>
              ) : item.isModified ? (
                <span className="shrink-0 rounded-full bg-blue-100 px-1.5 py-0.5 text-[10px] font-bold text-blue-700">
                  Đã tùy chỉnh
                </span>
              ) : (
                <span className="shrink-0 rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-500">
                  Mặc định
                </span>
              )}
            </button>
          );
        })}
      </div>
    );
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-3 backdrop-blur-xs">
      <div className="flex h-[90vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-5 py-3.5">
          <div>
            <h2 className="flex items-center gap-2 text-base font-bold text-slate-900">
              <span>📝 Quản lý &amp; Chỉnh sửa Thư viện Prompt</span>
              <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-[11px] font-semibold text-indigo-700">
                {templates.length} mẫu
              </span>
            </h2>
            <p className="text-xs text-slate-500">
              Mọi chỉnh sửa được lưu bền vững vào{' '}
              <code className="rounded bg-slate-200/70 px-1 font-mono text-[11px]">
                backend/data/custom-prompts.json
              </code>{' '}
              và tự đồng bộ sang Bước 3 (Đơn lẻ, Đa Thư Mục ULTRA &amp; API Studio).
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept="application/json,.json"
              onChange={handleImportJsonFile}
              className="hidden"
            />
            <button
              type="button"
              onClick={handleExportJson}
              disabled={saving || templates.length === 0}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" />
              📤 Xuất JSON
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer disabled:opacity-50"
            >
              <Upload className="h-3.5 w-3.5" />
              📥 Nhập JSON
            </button>
            <button
              type="button"
              onClick={() => setConfirmResetAll((p) => !p)}
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-xs font-semibold text-amber-800 hover:bg-amber-100 cursor-pointer disabled:opacity-50"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              ↺ Khôi phục tất cả mặc định
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-300 bg-white p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800 cursor-pointer"
              title="Đóng"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {confirmResetAll && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-200 bg-amber-50 px-5 py-2.5 text-xs">
            <div className="flex flex-wrap items-center gap-3">
              <span className="font-bold text-amber-900">
                Xác nhận khôi phục toàn bộ mẫu Built-in về mặc định ban đầu?
              </span>
              <label className="inline-flex cursor-pointer items-center gap-1.5 font-medium text-amber-900 select-none">
                <input
                  type="checkbox"
                  checked={keepCustomOnResetAll}
                  onChange={(e) => setKeepCustomOnResetAll(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-amber-400 text-amber-600"
                />
                Giữ lại các mẫu Tự tạo của tôi
              </label>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleResetAll}
                disabled={saving}
                className="rounded-lg bg-amber-600 px-3 py-1 font-bold text-white hover:bg-amber-700 cursor-pointer disabled:opacity-50"
              >
                Xác nhận khôi phục
              </button>
              <button
                type="button"
                onClick={() => setConfirmResetAll(false)}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Hủy
              </button>
            </div>
          </div>
        )}

        {/* Body 2-column layout */}
        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          {/* Left Column */}
          <div className="flex w-full shrink-0 flex-col border-b border-slate-200 bg-slate-50/70 md:w-80 md:border-r md:border-b-0">
            <div className="space-y-2 border-b border-slate-200 p-3">
              <div className="relative">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Tìm kiếm tên phòng, mã hoặc từ khóa..."
                  className="w-full rounded-lg border border-slate-300 bg-white py-1.5 pr-3 pl-8 text-xs text-slate-800 focus:border-indigo-500 focus:outline-none"
                />
              </div>
              <button
                type="button"
                onClick={handleStartCreateNew}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-2 text-xs font-bold text-white hover:bg-indigo-700 cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                + Tạo loại Prompt mới
              </button>
            </div>

            <div className="flex-1 space-y-2 overflow-y-auto p-2.5">
              {loading ? (
                <div className="flex items-center justify-center gap-2 py-8 text-xs text-slate-500">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Đang tải Thư viện Prompt...
                </div>
              ) : (
                <>
                  {renderGroupList(
                    'Preset Nhanh & 13 Danh mục Không gian Phòng',
                    roomTemplates,
                  )}
                  {renderGroupList('Mẫu Tự Tạo Của Tôi', customTemplates)}
                  {renderGroupList(
                    'Biến thể Khung giờ Ánh sáng',
                    lightingTemplates,
                  )}
                  {filteredTemplates.length === 0 && (
                    <div className="py-8 text-center text-xs text-slate-400">
                      Không tìm thấy mẫu Prompt phù hợp.
                    </div>
                  )}
                </>
              )}
            </div>
          </div>

          {/* Right Column */}
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-5">
            {!isCreating && !selectedTemplate ? (
              <div className="flex flex-1 flex-col items-center justify-center text-center text-sm text-slate-400">
                <Sparkles className="mb-2 h-8 w-8 text-slate-300" />
                Chọn một loại Prompt ở cột bên trái hoặc bấm &quot;+ Tạo loại
                Prompt mới&quot;.
              </div>
            ) : (
              <div className="flex flex-1 flex-col space-y-4">
                {/* Editor Top Badge */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-lg">
                      {isCreating ? draftIcon || '✨' : selectedTemplate?.icon}
                    </span>
                    <h3 className="text-sm font-bold text-slate-900">
                      {isCreating
                        ? 'Tạo mẫu Prompt mới của riêng bạn'
                        : `${selectedTemplate?.labelVi}`}
                    </h3>
                    {!isCreating && selectedTemplate && (
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                          !selectedTemplate.isBuiltIn
                            ? 'bg-purple-100 text-purple-700'
                            : selectedTemplate.isModified
                              ? 'bg-blue-100 text-blue-700'
                              : 'bg-slate-100 text-slate-600'
                        }`}
                      >
                        {!selectedTemplate.isBuiltIn
                          ? 'Mẫu tự tạo'
                          : selectedTemplate.isModified
                            ? 'Đã tùy chỉnh'
                            : 'Mặc định hệ thống'}
                      </span>
                    )}
                    {hasUnsavedChanges && (
                      <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-800">
                        Chưa lưu
                      </span>
                    )}
                  </div>
                  {!isCreating && selectedTemplate && (
                    <span className="font-mono text-[11px] text-slate-400">
                      ID: {selectedTemplate.id}
                    </span>
                  )}
                </div>

                {/* Metadata row */}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-12">
                  <div className="sm:col-span-2">
                    <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                      Icon
                    </label>
                    <input
                      type="text"
                      maxLength={8}
                      value={draftIcon}
                      onChange={(e) => setDraftIcon(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-center text-sm focus:border-indigo-500 focus:outline-none"
                    />
                  </div>
                  <div className="sm:col-span-5">
                    <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                      Tên hiển thị Tiếng Việt
                    </label>
                    <input
                      type="text"
                      maxLength={80}
                      value={draftLabel}
                      onChange={(e) => setDraftLabel(e.target.value)}
                      placeholder="VD: Phòng ngủ nắng sớm"
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-900 focus:border-indigo-500 focus:outline-none"
                    />
                  </div>
                  <div className="sm:col-span-5">
                    <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                      Ánh xạ danh mục thư mục (Bước 2 → 3)
                    </label>
                    <select
                      disabled={!isCreating && selectedTemplate?.group === 'lighting'}
                      value={draftCategory}
                      onChange={(e) =>
                        setDraftCategory(e.target.value as SceneCategoryKey)
                      }
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-indigo-500 focus:outline-none disabled:bg-slate-100"
                    >
                      {OTA_CATEGORY_OPTIONS.map((opt) => (
                        <option key={opt.key} value={opt.key}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Quick emoji picker + quick preset visibility */}
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <div className="flex flex-wrap items-center gap-1">
                    <span className="text-slate-500">Chọn nhanh Icon:</span>
                    {QUICK_ICON_CHOICES.map((ic) => (
                      <button
                        key={ic}
                        type="button"
                        onClick={() => setDraftIcon(ic)}
                        className={`rounded border px-1.5 py-0.5 cursor-pointer ${
                          draftIcon === ic
                            ? 'border-indigo-500 bg-indigo-50'
                            : 'border-slate-200 hover:bg-slate-50'
                        }`}
                      >
                        {ic}
                      </button>
                    ))}
                  </div>
                  {(isCreating || !selectedTemplate?.isBuiltIn) && (
                    <label className="inline-flex cursor-pointer items-center gap-1.5 font-semibold text-slate-700 select-none">
                      <input
                        type="checkbox"
                        checked={draftQuickPreset}
                        onChange={(e) => setDraftQuickPreset(e.target.checked)}
                        className="h-3.5 w-3.5 rounded border-slate-300 text-indigo-600"
                      />
                      Hiển thị trên thanh Preset nhanh (Công việc 1)
                    </label>
                  )}
                </div>

                {/* Quick Insert Snippets */}
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-2.5">
                  <div className="mb-1.5 text-[11px] font-bold text-emerald-900">
                    ⚡ Chèn nhanh từ khóa chuẩn tại vị trí con trỏ:
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {PROMPT_QUICK_INSERT_SNIPPETS.map((sn) => (
                      <button
                        key={sn.id}
                        type="button"
                        onClick={() => handleInsertSnippet(sn.text)}
                        className="rounded-lg border border-emerald-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-emerald-800 hover:bg-emerald-100 cursor-pointer"
                      >
                        {sn.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Prompt textarea */}
                <div className="flex flex-1 flex-col">
                  <div className="mb-1 flex items-center justify-between text-[11px]">
                    <span className="font-semibold text-slate-700">
                      Nội dung Prompt chuẩn (Tiếng Anh để tối ưu Nano Banana Pro / 2.1):
                    </span>
                    <span className="font-mono text-slate-400">
                      {draftPrompt.length} ký tự
                    </span>
                  </div>
                  <textarea
                    ref={textareaRef}
                    rows={10}
                    value={draftPrompt}
                    onChange={(e) => setDraftPrompt(e.target.value)}
                    placeholder="Nhập nội dung Prompt đầy đủ..."
                    className="min-h-[210px] w-full flex-1 rounded-xl border border-slate-300 bg-slate-50 p-3.5 text-xs leading-relaxed text-slate-900 focus:border-indigo-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                  />
                </div>

                {/* Built-in original prompt comparison */}
                {!isCreating &&
                  selectedTemplate?.isBuiltIn &&
                  selectedTemplate.isModified && (
                    <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs">
                      <button
                        type="button"
                        onClick={() => setShowOriginalDiff((p) => !p)}
                        className="font-semibold text-indigo-700 hover:underline cursor-pointer"
                      >
                        {showOriginalDiff
                          ? '▼ Ẩn bản gốc mặc định hệ thống'
                          : '▶ Xem bản gốc mặc định hệ thống'}
                      </button>
                      {showOriginalDiff && (
                        <p className="mt-2 rounded-lg border border-slate-200 bg-white p-2.5 text-[11px] leading-relaxed text-slate-600">
                          {selectedTemplate.defaultPrompt}
                        </p>
                      )}
                    </div>
                  )}

                {/* Action Footer */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-3">
                  <div className="flex flex-wrap items-center gap-2">
                    {!isCreating && selectedTemplate?.isBuiltIn && (
                      <button
                        type="button"
                        disabled={
                          saving ||
                          (!selectedTemplate.isModified && !hasUnsavedChanges)
                        }
                        onClick={handleResetSingle}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800 hover:bg-amber-100 cursor-pointer disabled:opacity-40"
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        ↺ Khôi phục mặc định mẫu này
                      </button>
                    )}

                    {!isCreating &&
                      selectedTemplate &&
                      !selectedTemplate.isBuiltIn &&
                      (confirmDeleteCustom ? (
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs font-semibold text-rose-700">
                            Xóa vĩnh viễn?
                          </span>
                          <button
                            type="button"
                            disabled={saving}
                            onClick={handleDeleteCustom}
                            className="rounded-lg bg-rose-600 px-2.5 py-1.5 text-xs font-bold text-white hover:bg-rose-700 cursor-pointer"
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
                          disabled={saving}
                          onClick={() => setConfirmDeleteCustom(true)}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100 cursor-pointer disabled:opacity-50"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          🗑️ Xóa mẫu tự tạo
                        </button>
                      ))}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {!isCreating && selectedTemplate && onApplyTemplate && (
                      <button
                        type="button"
                        onClick={() => {
                          const effectiveItem: PromptTemplateItem = {
                            ...selectedTemplate,
                            labelVi: draftLabel.trim() || selectedTemplate.labelVi,
                            icon: draftIcon.trim() || selectedTemplate.icon,
                            categoryKey: draftCategory,
                            prompt: draftPrompt.trim() || selectedTemplate.prompt,
                          };
                          onApplyTemplate(effectiveItem);
                          onClose();
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-800 hover:bg-emerald-100 cursor-pointer"
                      >
                        <Check className="h-3.5 w-3.5" />
                        Áp vào khung nhập
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={saving || !draftPrompt.trim()}
                      onClick={handleSave}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-bold text-white hover:bg-indigo-700 cursor-pointer disabled:opacity-50"
                    >
                      {saving ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Save className="h-3.5 w-3.5" />
                      )}
                      {isCreating ? '💾 Tạo loại Prompt mới' : '💾 Lưu thay đổi'}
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
