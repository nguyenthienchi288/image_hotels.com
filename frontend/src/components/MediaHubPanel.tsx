import React, { useCallback, useEffect, useState } from 'react';
import { PLATFORM_EVOLUTION_UI_CONFIG } from '../config/platformEvolutionUiConfig';
import {
  generateOtaManifest,
  getMediaHubStatus,
  optimizeMediaHubFolder,
  saveCloudStorageConfig,
  uploadMediaToCloud,
} from '../services/api';
import {
  CloudUploadResult,
  DownloadedHotelSummary,
  MediaHubStatusResponse,
  MediaOptimizeResult,
  OtaManifestResult,
} from '../types';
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
        `Da xuat kep ${res.processedCount} anh (${Math.round(res.totalOtaBytes / 1024)} KB OTA, ${Math.round(res.totalWebpBytes / 1024)} KB WebP).`,
      );
      onDiskUpdated?.();
      await loadStatus();
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Loi chuan hoa kep Media Hub.',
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
      onNotify('success', 'Da luu cau hinh Cloud S3/R2 vao SQLite.');
      await loadStatus();
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Loi luu cau hinh Cloud.',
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
          ? `Dry-Run SHA-256: ${res.items.length} file (${res.skippedCachedCount} file da co cache).`
          : `Dong bo Cloud xong: ${res.uploadedCount} moi, ${res.skippedCachedCount} bo qua trung lap.`,
      );
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Dong bo Cloud that bai.',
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
        `Da xuat ota-manifest.json & ota-manifest.csv (${res.totalImages} anh x 5 kenh OTA).`,
      );
    } catch (err) {
      onNotify(
        'error',
        err instanceof Error ? err.message : 'Loi tao OTA Manifest.',
      );
    } finally {
      setManifestBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 shadow-xs">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-base font-bold text-slate-900 sm:text-lg">
              {copy.title}
            </h2>
            <p className="mt-1 text-xs text-slate-500">{copy.subtitle}</p>
          </div>
          {status?.workerPool && (
            <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-700">
              Workers: {status.workerPool.activeLimit} | Hoan tat:{' '}
              {status.workerPool.completedTasks}
            </div>
          )}
        </div>
      </div>

      <JobExecutionBar
        jobType="media_optimizer"
        title="Tien trinh Dual-Format Optimizer"
        active={optBusy}
        onJobAction={(msg, lvl) => onNotify(lvl || 'info', msg)}
      />

      <div className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 shadow-xs space-y-3">
        <h3 className="text-sm font-bold text-slate-900">
          {copy.folderSectionTitle}
        </h3>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">
              {copy.folderSelectLabel}
            </label>
            <select
              value={selectedFolder}
              onChange={(e) => setSelectedFolder(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
            >
              {downloadedHotels.length === 0 && (
                <option value="">(Chua co thu muc trong downloads/)</option>
              )}
              {downloadedHotels.map((h) => (
                <option key={h.hotelFolder} value={h.hotelFolder}>
                  {h.hotelFolder} ({h.imageCount} anh)
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">
              {copy.customPathLabel}
            </label>
            <input
              type="text"
              value={customPath}
              onChange={(e) => setCustomPath(e.target.value)}
              placeholder={copy.customPathPlaceholder}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
            />
          </div>
        </div>
      </div>

      <div className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 shadow-xs space-y-3">
        <h3 className="text-sm font-bold text-slate-900">
          {copy.optimizeSectionTitle}
        </h3>
        <div className="flex flex-wrap gap-4 text-xs text-slate-700">
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={generateWebp}
              onChange={(e) => setGenerateWebp(e.target.checked)}
            />
            Xuat WebP q84 (web_optimized/)
          </label>
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={generateResponsiveWidths}
              onChange={(e) => setGenerateResponsiveWidths(e.target.checked)}
            />
            Kem kich thuoc 1280w &amp; 640w
          </label>
          <label className="inline-flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={generateAvif}
              onChange={(e) => setGenerateAvif(e.target.checked)}
            />
            Xuat them AVIF
          </label>
        </div>

        <button
          type="button"
          disabled={optBusy || (!selectedFolder && !customPath.trim())}
          onClick={() => void handleOptimize()}
          className="rounded-xl bg-blue-600 px-4 py-2 text-xs font-bold text-white shadow-xs transition hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
        >
          {optBusy ? copy.optimizeBusyButton : copy.optimizeButton}
        </button>

        {optResult && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900">
            <div>
              Hoan tat {optResult.processedCount} anh trong{' '}
              {optResult.durationMs}ms | OTA JPG:{' '}
              {Math.round(optResult.totalOtaBytes / 1024)} KB | WebP:{' '}
              {Math.round(optResult.totalWebpBytes / 1024)} KB
            </div>
            <div className="mt-1 truncate text-[11px] text-emerald-800">
              Thu muc dich: {optResult.otaOutDir} &amp; {optResult.webOutDir}
            </div>
          </div>
        )}
      </div>

      <div className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 shadow-xs space-y-3">
        <h3 className="text-sm font-bold text-slate-900">
          {copy.cloudSectionTitle}
        </h3>
        <form
          onSubmit={handleSaveCloudConfig}
          className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3"
        >
          <select
            value={provider}
            onChange={(e) => setProvider(e.target.value as 'r2' | 's3')}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
          >
            <option value="r2">Cloudflare R2 (S3 Compatible)</option>
            <option value="s3">AWS S3</option>
          </select>
          <input
            type="text"
            value={endpoint}
            onChange={(e) => setEndpoint(e.target.value)}
            placeholder="Endpoint URL (https://...)"
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
          />
          <input
            type="text"
            value={bucket}
            onChange={(e) => setBucket(e.target.value)}
            placeholder="Bucket name"
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
          />
          <input
            type="text"
            value={region}
            onChange={(e) => setRegion(e.target.value)}
            placeholder="Region (auto hoac us-east-1)"
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
          />
          <input
            type="text"
            value={accessKeyId}
            onChange={(e) => setAccessKeyId(e.target.value)}
            placeholder={
              status?.cloudConfig?.accessKeyIdMasked || 'Access Key ID'
            }
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
          />
          <input
            type="password"
            value={secretAccessKey}
            onChange={(e) => setSecretAccessKey(e.target.value)}
            placeholder={
              status?.cloudConfig?.hasSecretKey
                ? 'Secret Key (da luu - de trong neu giu nguyen)'
                : 'Secret Access Key'
            }
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
          />
          <input
            type="text"
            value={publicBaseUrl}
            onChange={(e) => setPublicBaseUrl(e.target.value)}
            placeholder="CDN Public Base URL (tuy chon)"
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
          />
          <input
            type="text"
            value={prefix}
            onChange={(e) => setPrefix(e.target.value)}
            placeholder="Object Prefix (hotels-media)"
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
          />
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="submit"
              disabled={cloudBusy}
              className="rounded-lg border border-slate-300 bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
            >
              {copy.saveCloudConfigButton}
            </button>
          </div>
        </form>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={cloudBusy || (!selectedFolder && !customPath.trim())}
            onClick={() => void handleUpload(true)}
            className="rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50 cursor-pointer"
          >
            {copy.dryRunUploadButton}
          </button>
          <button
            type="button"
            disabled={cloudBusy || (!selectedFolder && !customPath.trim())}
            onClick={() => void handleUpload(false)}
            className="rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 cursor-pointer"
          >
            {copy.realUploadButton}
          </button>
        </div>

        {uploadResult && (
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-700">
            Mode: {uploadResult.dryRun ? 'Dry-Run' : 'Live Upload'} | Uploaded:{' '}
            {uploadResult.uploadedCount} | Cached skip:{' '}
            {uploadResult.skippedCachedCount} | Failed:{' '}
            {uploadResult.failedCount} | Total: {uploadResult.items.length} files
          </div>
        )}
      </div>

      <div className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 shadow-xs space-y-3">
        <h3 className="text-sm font-bold text-slate-900">
          {copy.manifestSectionTitle}
        </h3>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <input
            type="text"
            value={hotelName}
            onChange={(e) => setHotelName(e.target.value)}
            placeholder="Ten khach san (mac dinh theo ten thu muc)"
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
          />
          <input
            type="text"
            value={propertyId}
            onChange={(e) => setPropertyId(e.target.value)}
            placeholder="Property ID OTA (tuy chon)"
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
          />
        </div>
        <button
          type="button"
          disabled={manifestBusy || (!selectedFolder && !customPath.trim())}
          onClick={() => void handleGenerateManifest()}
          className="rounded-xl bg-slate-900 px-4 py-2 text-xs font-bold text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
        >
          {manifestBusy ? 'Dang tao Manifest...' : copy.manifestButton}
        </button>

        {manifestResult && (
          <div className="space-y-2">
            <div className="rounded-xl border border-blue-200 bg-blue-50 p-3 text-xs text-blue-900">
              <div>
                Xuat thanh cong {manifestResult.totalImages} anh x{' '}
                {manifestResult.channels.length} kenh OTA (
                {manifestResult.channels.join(', ')})
              </div>
              <div className="mt-1 truncate text-[11px] text-blue-800">
                JSON: {manifestResult.outputJsonPath}
              </div>
              <div className="truncate text-[11px] text-blue-800">
                CSV: {manifestResult.outputCsvPath}
              </div>
            </div>
            {manifestResult.previewEntries.length > 0 && (
              <div className="overflow-x-auto rounded-xl border border-slate-200">
                <table className="min-w-full divide-y divide-slate-200 text-left text-[11px]">
                  <thead className="bg-slate-50 text-slate-600">
                    <tr>
                      <th className="px-2.5 py-1.5">Channel</th>
                      <th className="px-2.5 py-1.5">#</th>
                      <th className="px-2.5 py-1.5">Category</th>
                      <th className="px-2.5 py-1.5">File</th>
                      <th className="px-2.5 py-1.5">Dimensions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 bg-white">
                    {manifestResult.previewEntries.slice(0, 10).map((row, idx) => (
                      <tr key={`${row.channel}_${row.recommendedOrder}_${idx}`}>
                        <td className="px-2.5 py-1 font-semibold text-slate-800">
                          {row.channel}
                        </td>
                        <td className="px-2.5 py-1 text-slate-600">
                          {row.recommendedOrder}
                        </td>
                        <td className="px-2.5 py-1 text-slate-600">
                          {row.category}
                        </td>
                        <td className="max-w-[200px] truncate px-2.5 py-1 text-slate-700">
                          {row.otaFileName}
                        </td>
                        <td className="px-2.5 py-1 text-slate-600">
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
      </div>
    </div>
  );
};
