import React, { useCallback, useEffect, useState } from 'react';
import { PLATFORM_EVOLUTION_UI_CONFIG } from '../config/platformEvolutionUiConfig';
import {
  generateOtaManifest,
  getMediaHubStatus,
  optimizeMediaHubDual,
  optimizeMediaHubFolder,
  saveCloudStorageConfig,
  uploadMediaToCloud,
} from '../services/api';
import { useActiveFolder } from '../context/ActiveFolderContext';
import { FolderDualActionBar } from './common/FolderDualActionBar';
import {
  CloudUploadResult,
  DownloadedHotelSummary,
  FolderOutputMode,
  MediaHubStatusResponse,
  MediaOptimizeResult,
  OtaManifestResult,
} from '../types';
import { BentoCard, BentoCardHeader, BentoStatTile, stripEmojis } from './bento/BentoPrimitives';
import { JobExecutionBar } from './common/JobExecutionBar';

interface MediaHubPanelProps {
  downloadedHotels: DownloadedHotelSummary[];
  onNotify: (type: 'info' | 'success' | 'error', msg: string) => void;
  onDiskUpdated?: () => void;
}

export const MediaHubPanel: React.FC<MediaHubPanelProps> = ({
  downloadedHotels,
  onNotify,
  onDiskUpdated,
}) => {
  const copy = PLATFORM_EVOLUTION_UI_CONFIG.mediaHub;

  const [selectedFolder, setSelectedFolder] = useState<string>(
    downloadedHotels[0]?.hotelFolder || '',
  );
  const [customPath, setCustomPath] = useState<string>('');
  const [hotelName, setHotelName] = useState<string>('');
  const [propertyId, setPropertyId] = useState<string>('');

  const [status, setStatus] = useState<MediaHubStatusResponse | null>(null);

  const [generateWebp, setGenerateWebp] = useState(true);
  const [generateAvif, setGenerateAvif] = useState(false);
  const [generateResponsiveWidths, setGenerateResponsiveWidths] =
    useState(true);
  const [optBusy, setOptBusy] = useState(false);
  const [optResult, setOptResult] = useState<MediaOptimizeResult | null>(null);

  const [provider, setProvider] = useState<'r2' | 's3'>('r2');
  const [endpoint, setEndpoint] = useState('');
  const [region, setRegion] = useState('auto');
  const [bucket, setBucket] = useState('');
  const [accessKeyId, setAccessKeyId] = useState('');
  const [secretAccessKey, setSecretAccessKey] = useState('');
  const [publicBaseUrl, setPublicBaseUrl] = useState('');
  const [prefix, setPrefix] = useState('hotels-media');
  const [cloudBusy, setCloudBusy] = useState(false);
  const [uploadResult, setUploadResult] = useState<CloudUploadResult | null>(
    null,
  );

  const [manifestBusy, setManifestBusy] = useState(false);
  const [manifestResult, setManifestResult] =
    useState<OtaManifestResult | null>(null);
  const { activeRootFolderPath, refreshFolderInfo, refreshSnapshots } =
    useActiveFolder();
  const [dualBusy, setDualBusy] = useState<FolderOutputMode | null>(null);
  const [lastSnapshotId, setLastSnapshotId] = useState<string | null>(null);
  const [lastDualStatus, setLastDualStatus] = useState<string | null>(null);

  useEffect(() => {
    if (activeRootFolderPath) {
      setCustomPath(activeRootFolderPath);
    }
  }, [activeRootFolderPath]);

  useEffect(() => {
    if (!selectedFolder && downloadedHotels.length > 0) {
      setSelectedFolder(downloadedHotels[0].hotelFolder);
    }
  }, [downloadedHotels, selectedFolder]);

  const loadStatus = useCallback(async () => {
    try {
      const data = await getMediaHubStatus();
      setStatus(data);
      if (data.cloudConfig) {
        setProvider(data.cloudConfig.provider);
        if (data.cloudConfig.endpoint) setEndpoint(data.cloudConfig.endpoint);
        if (data.cloudConfig.region) setRegion(data.cloudConfig.region);
        if (data.cloudConfig.bucket) setBucket(data.cloudConfig.bucket);
        if (data.cloudConfig.publicBaseUrl) {
          setPublicBaseUrl(data.cloudConfig.publicBaseUrl);
        }
        if (data.cloudConfig.prefix) setPrefix(data.cloudConfig.prefix);
      }
    } catch {
      // silent initial load
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const targetPayload = () =>
    customPath.trim()
      ? { localFolderPath: customPath.trim() }
      : { hotelFolder: selectedFolder };

  const handleOptimize = async () => {
    setOptBusy(true);
    try {
      const res = await optimizeMediaHubFolder({
        ...targetPayload(),
        generateWebp,
        generateAvif,
        generateResponsiveWidths,
      });
      setOptResult(res);
      onNotify(
        'success',
        `Đã xuất kép ${res.processedCount} ảnh (${Math.round(res.totalOtaBytes / 1024)} KB OTA, ${Math.round(res.totalWebpBytes / 1024)} KB WebP).`,
      );
      onDiskUpdated?.();
      await loadStatus();
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? stripEmojis(err.message) : 'Lỗi xuất ảnh kép Kho Media.',
      );
    } finally {
      setOptBusy(false);
    }
  };

  const handleSaveCloudConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setCloudBusy(true);
    try {
      await saveCloudStorageConfig({
        provider,
        endpoint,
        region,
        bucket,
        accessKeyId,
        secretAccessKey: secretAccessKey || undefined,
        publicBaseUrl: publicBaseUrl || undefined,
        prefix: prefix || undefined,
      });
      onNotify('success', 'Đã lưu cấu hình Cloud S3/R2 vào hệ thống.');
      await loadStatus();
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? stripEmojis(err.message) : 'Lỗi lưu cấu hình Cloud.',
      );
    } finally {
      setCloudBusy(false);
    }
  };

  const handleUpload = async (dryRun: boolean) => {
    setCloudBusy(true);
    try {
      const res = await uploadMediaToCloud({
        ...targetPayload(),
        includeWebpSubdir: true,
        dryRun,
      });
      setUploadResult(res);
      onNotify(
        'success',
        dryRun
          ? `Kiểm tra SHA-256: ${res.items.length} tệp (${res.skippedCachedCount} tệp đã có cache).`
          : `Đồng bộ đám mây xong: ${res.uploadedCount} mới, ${res.skippedCachedCount} bỏ qua trùng lặp.`,
      );
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? stripEmojis(err.message) : 'Đồng bộ đám mây thất bại.',
      );
    } finally {
      setCloudBusy(false);
    }
  };

  const handleGenerateManifest = async () => {
    setManifestBusy(true);
    try {
      const res = await generateOtaManifest({
        ...targetPayload(),
        hotelName: hotelName || undefined,
        propertyId: propertyId || undefined,
        publicBaseUrl: publicBaseUrl || undefined,
      });
      setManifestResult(res);
      onNotify(
        'success',
        `Đã xuất ota-manifest.json & ota-manifest.csv (${res.totalImages} ảnh x 5 kênh OTA).`,
      );
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? stripEmojis(err.message) : 'Lỗi tạo hồ sơ 5 kênh OTA.',
      );
    } finally {
      setManifestBusy(false);
    }
  };

  return (
    <div className="min-w-0 max-w-full space-y-6">
      <JobExecutionBar
        jobType="media_optimizer"
        title="Tiến trình Xuất ảnh kép"
        active={optBusy}
        onJobAction={(msg, lvl) => onNotify(lvl || 'info', stripEmojis(msg))}
      />

      {/* Row 1 (12-col Bento): Nguồn ảnh & Worker Metrics */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <BentoCard className="lg:col-span-8 space-y-4">
          <BentoCardHeader
            title={copy.title}
            subtitle={copy.subtitle}
          />

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div>
              <label className="mb-2 block text-[15px] font-bold text-slate-800">
                {copy.folderSelectLabel}
              </label>
              <select
                value={selectedFolder}
                onChange={(e) => setSelectedFolder(e.target.value)}
                className="bento-select"
              >
                {downloadedHotels.length === 0 && (
                  <option value="">(Chưa có thư mục đã tải)</option>
                )}
                {downloadedHotels.map((h) => (
                  <option key={h.hotelFolder} value={h.hotelFolder}>
                    {h.hotelFolder} ({h.imageCount} ảnh)
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-2 block text-[15px] font-bold text-slate-800">
                {copy.customPathLabel}
              </label>
              <input
                type="text"
                value={customPath}
                onChange={(e) => setCustomPath(e.target.value)}
                placeholder={copy.customPathPlaceholder}
                className="bento-input"
              />
            </div>
          </div>
        </BentoCard>

        <BentoCard className="lg:col-span-4 flex flex-col justify-between gap-4">
          <div>
            <div className="text-[13px] font-bold uppercase tracking-wider text-slate-400">
              Trạng thái xử lý
            </div>
            <h3 className="mt-1 text-lg font-bold text-slate-900">
              {copy.folderSectionTitle}
            </h3>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <BentoStatTile
              label="Giới hạn luồng"
              value={status?.workerPool?.activeLimit ?? '--'}
              tone="blue"
            />
            <BentoStatTile
              label="Tác vụ hoàn tất"
              value={status?.workerPool?.completedTasks ?? 0}
              tone="emerald"
            />
          </div>
        </BentoCard>
      </div>

      {/* Row 2 (12-col Bento): Xuất ảnh kép + Đồng bộ Cloud / Hồ sơ 5 kênh OTA */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <BentoCard className="lg:col-span-6 space-y-4">
          <BentoCardHeader
            title={copy.optimizeSectionTitle}
            subtitle="Chuẩn hóa đồng thời ảnh JPG cho OTA và WebP dung lượng nhẹ cho Web."
          />

          <div className="space-y-2.5">
            <label className="flex cursor-pointer items-center gap-3 rounded-2xl border border-slate-200 bg-slate-50/70 px-4 py-3 text-[15px] font-medium text-slate-800">
              <input
                type="checkbox"
                checked={generateWebp}
                onChange={(e) => setGenerateWebp(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
              />
              Xuất WebP chất lượng 84 (web_optimized/)
            </label>
            <label className="flex cursor-pointer items-center gap-3 rounded-2xl border border-slate-200 bg-slate-50/70 px-4 py-3 text-[15px] font-medium text-slate-800">
              <input
                type="checkbox"
                checked={generateResponsiveWidths}
                onChange={(e) => setGenerateResponsiveWidths(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
              />
              Kèm kích thước đáp ứng 1280w &amp; 640w
            </label>
            <label className="flex cursor-pointer items-center gap-3 rounded-2xl border border-slate-200 bg-slate-50/70 px-4 py-3 text-[15px] font-medium text-slate-800">
              <input
                type="checkbox"
                checked={generateAvif}
                onChange={(e) => setGenerateAvif(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
              />
              Xuất thêm định dạng AVIF
            </label>
          </div>

          <button
            type="button"
            disabled={optBusy || (!selectedFolder && !customPath.trim())}
            onClick={() => void handleOptimize()}
            className="bento-btn-primary w-full cursor-pointer"
          >
            {optBusy ? copy.optimizeBusyButton : copy.optimizeButton}
          </button>

          {optResult && (
            <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-[14px] text-emerald-900">
              <div className="font-bold">
                Hoàn tất {optResult.processedCount} ảnh trong{' '}
                {optResult.durationMs}ms | OTA JPG:{' '}
                {Math.round(optResult.totalOtaBytes / 1024)} KB | WebP:{' '}
                {Math.round(optResult.totalWebpBytes / 1024)} KB
              </div>
              <div className="mt-1 truncate text-[13px] text-emerald-800">
                Thư mục đích: {optResult.otaOutDir} &amp; {optResult.webOutDir}
              </div>
            </div>
          )}

          <FolderDualActionBar
            targetRootPath={customPath.trim() || activeRootFolderPath}
            actionSummary="Xuất gói .ZIP chuẩn hóa 5 kênh OTA hoặc tối ưu .JPG nét cao trực tiếp ngay trên các ảnh trong thư mục gốc"
            zipDisabled={!selectedFolder && !customPath.trim() && !activeRootFolderPath}
            inPlaceDisabled={!(customPath.trim() || activeRootFolderPath || selectedFolder)}
            busyMode={dualBusy}
            lastSnapshotId={lastSnapshotId}
            lastStatusText={lastDualStatus}
            zipButtonLabel="Xuất gói .ZIP chuẩn hóa OTA"
            inPlaceButtonLabel="Chuẩn hóa .JPG nét cao vào thư mục gốc"
            onExportZip={async () => {
              setDualBusy('zip');
              try {
                const payload = customPath.trim() || activeRootFolderPath
                  ? { localFolderPath: (customPath.trim() || activeRootFolderPath) }
                  : { hotelFolder: selectedFolder };
                const res = await optimizeMediaHubDual({
                  mode: 'zip',
                  ...payload,
                  generateWebp,
                  generateAvif,
                  generateResponsiveWidths,
                  includeManifest: true,
                  hotelName: hotelName || undefined,
                  propertyId: propertyId || undefined,
                  publicBaseUrl: publicBaseUrl || undefined,
                });
                if (res.mode === 'zip') {
                  const msg = `Đã xuất gói ${res.fileName} (kèm WebP & OTA Manifest).`;
                  setLastDualStatus(msg);
                  onNotify('success', msg);
                }
              } catch (err) {
                onNotify(
                  'error',
                  err instanceof Error
                    ? stripEmojis(err.message)
                    : 'Lỗi xuất gói .ZIP chuẩn hóa OTA.',
                );
              } finally {
                setDualBusy(null);
              }
            }}
            onApplyInPlace={async () => {
              setDualBusy('inplace');
              try {
                const payload = customPath.trim() || activeRootFolderPath
                  ? { localFolderPath: (customPath.trim() || activeRootFolderPath) }
                  : { hotelFolder: selectedFolder };
                const res = await optimizeMediaHubDual({
                  mode: 'inplace',
                  ...payload,
                  includeManifest: false,
                  hotelName: hotelName || undefined,
                  propertyId: propertyId || undefined,
                  publicBaseUrl: publicBaseUrl || undefined,
                });
                if (res.mode === 'inplace') {
                  setLastSnapshotId(res.data.snapshotId);
                  setLastDualStatus(res.data.message);
                  onNotify('success', res.data.message);
                  onDiskUpdated?.();
                  await refreshFolderInfo();
                  await refreshSnapshots();
                  await loadStatus();
                }
              } catch (err) {
                onNotify(
                  'error',
                  err instanceof Error
                    ? stripEmojis(err.message)
                    : 'Lỗi tối ưu .JPG trực tiếp trên thư mục gốc.',
                );
              } finally {
                setDualBusy(null);
              }
            }}
          />
        </BentoCard>

        <BentoCard className="lg:col-span-6 space-y-5">
          <BentoCardHeader
            title={copy.cloudSectionTitle}
            subtitle="Cấu hình S3 / Cloudflare R2 và kiểm tra đồng bộ tránh tải trùng lặp."
          />

          <form
            onSubmit={handleSaveCloudConfig}
            className="grid grid-cols-1 gap-3 sm:grid-cols-2"
          >
            <select
              value={provider}
              onChange={(e) => setProvider(e.target.value as 'r2' | 's3')}
              className="bento-select h-12 text-[14px]"
            >
              <option value="r2">Cloudflare R2 (S3 Compatible)</option>
              <option value="s3">AWS S3</option>
            </select>
            <input
              type="text"
              value={endpoint}
              onChange={(e) => setEndpoint(e.target.value)}
              placeholder="Endpoint URL (https://...)"
              className="bento-input h-12 text-[14px]"
            />
            <input
              type="text"
              value={bucket}
              onChange={(e) => setBucket(e.target.value)}
              placeholder="Tên Bucket"
              className="bento-input h-12 text-[14px]"
            />
            <input
              type="text"
              value={region}
              onChange={(e) => setRegion(e.target.value)}
              placeholder="Vùng (auto hoặc us-east-1)"
              className="bento-input h-12 text-[14px]"
            />
            <input
              type="text"
              value={accessKeyId}
              onChange={(e) => setAccessKeyId(e.target.value)}
              placeholder={
                status?.cloudConfig?.accessKeyIdMasked || 'Access Key ID'
              }
              className="bento-input h-12 text-[14px]"
            />
            <input
              type="password"
              value={secretAccessKey}
              onChange={(e) => setSecretAccessKey(e.target.value)}
              placeholder={
                status?.cloudConfig?.hasSecretKey
                  ? 'Secret Key (đã lưu — bỏ trống nếu giữ nguyên)'
                  : 'Secret Access Key'
              }
              className="bento-input h-12 text-[14px]"
            />
            <input
              type="text"
              value={publicBaseUrl}
              onChange={(e) => setPublicBaseUrl(e.target.value)}
              placeholder="CDN Public Base URL (tùy chọn)"
              className="bento-input h-12 text-[14px]"
            />
            <input
              type="text"
              value={prefix}
              onChange={(e) => setPrefix(e.target.value)}
              placeholder="Tiền tố lưu trữ (hotels-media)"
              className="bento-input h-12 text-[14px]"
            />
            <div className="sm:col-span-2 flex flex-wrap items-center gap-2.5 pt-1">
              <button
                type="submit"
                disabled={cloudBusy}
                className="bento-btn-dark h-11 px-4 text-[14px] cursor-pointer"
              >
                {copy.saveCloudConfigButton}
              </button>
              <button
                type="button"
                disabled={cloudBusy || (!selectedFolder && !customPath.trim())}
                onClick={() => void handleUpload(true)}
                className="bento-btn-secondary h-11 px-4 text-[14px] cursor-pointer"
              >
                {copy.dryRunUploadButton}
              </button>
              <button
                type="button"
                disabled={cloudBusy || (!selectedFolder && !customPath.trim())}
                onClick={() => void handleUpload(false)}
                className="inline-flex h-11 items-center gap-2 rounded-2xl bg-emerald-600 px-4 text-[14px] font-bold text-white shadow-xs transition hover:bg-emerald-700 disabled:opacity-50 cursor-pointer"
              >
                {copy.realUploadButton}
              </button>
            </div>
          </form>

          {uploadResult && (
            <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3.5 text-[14px] text-slate-700">
              Chế độ: {uploadResult.dryRun ? 'Kiểm tra thử' : 'Tải lên thật'} | Đã tải:{' '}
              {uploadResult.uploadedCount} | Bỏ qua trùng:{' '}
              {uploadResult.skippedCachedCount} | Lỗi:{' '}
              {uploadResult.failedCount} | Tổng: {uploadResult.items.length} tệp
            </div>
          )}
        </BentoCard>
      </div>

      {/* Row 3 (12-col): Hồ sơ 5 kênh OTA */}
      <BentoCard className="space-y-4">
        <BentoCardHeader
          title={copy.manifestSectionTitle}
          subtitle="Tạo bảng phân bổ thứ tự và tên tệp chuẩn cho 5 kênh OTA lớn."
        />

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <input
            type="text"
            value={hotelName}
            onChange={(e) => setHotelName(e.target.value)}
            placeholder="Tên khách sạn (mặc định theo tên thư mục)"
            className="bento-input"
          />
          <input
            type="text"
            value={propertyId}
            onChange={(e) => setPropertyId(e.target.value)}
            placeholder="Mã khách sạn OTA (tùy chọn)"
            className="bento-input"
          />
          <button
            type="button"
            disabled={manifestBusy || (!selectedFolder && !customPath.trim())}
            onClick={() => void handleGenerateManifest()}
            className="bento-btn-dark h-14 w-full cursor-pointer"
          >
            {manifestBusy ? 'Đang tạo hồ sơ OTA...' : copy.manifestButton}
          </button>
        </div>

        {manifestResult && (
          <div className="space-y-3">
            <div className="rounded-2xl border border-blue-200 bg-blue-50 p-4 text-[14px] text-blue-900">
              <div className="font-bold">
                Xuất thành công {manifestResult.totalImages} ảnh x{' '}
                {manifestResult.channels.length} kênh OTA (
                {manifestResult.channels.join(', ')})
              </div>
              <div className="mt-1 truncate text-[13px] text-blue-800">
                JSON: {manifestResult.outputJsonPath}
              </div>
              <div className="truncate text-[13px] text-blue-800">
                CSV: {manifestResult.outputCsvPath}
              </div>
            </div>
            {manifestResult.previewEntries.length > 0 && (
              <div className="overflow-x-auto rounded-2xl border border-slate-200">
                <table className="min-w-full divide-y divide-slate-200 text-left text-[13px]">
                  <thead className="bg-slate-50 text-slate-600">
                    <tr>
                      <th className="px-3.5 py-2.5 font-bold">Kênh OTA</th>
                      <th className="px-3.5 py-2.5 font-bold">#</th>
                      <th className="px-3.5 py-2.5 font-bold">Danh mục</th>
                      <th className="px-3.5 py-2.5 font-bold">Tên tệp OTA</th>
                      <th className="px-3.5 py-2.5 font-bold">Kích thước</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 bg-white">
                    {manifestResult.previewEntries.slice(0, 10).map((row, idx) => (
                      <tr key={`${row.channel}_${row.recommendedOrder}_${idx}`}>
                        <td className="px-3.5 py-2 font-semibold text-slate-800">
                          {row.channel}
                        </td>
                        <td className="px-3.5 py-2 text-slate-600 tabular-nums">
                          {row.recommendedOrder}
                        </td>
                        <td className="px-3.5 py-2 text-slate-600">
                          {row.category}
                        </td>
                        <td className="max-w-[240px] truncate px-3.5 py-2 text-slate-700">
                          {row.otaFileName}
                        </td>
                        <td className="px-3.5 py-2 text-slate-600 tabular-nums">
                          {row.width}x{row.height}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </BentoCard>
    </div>
  );
};
