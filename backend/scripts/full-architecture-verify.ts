import * as assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { monitorEventLoopDelay } from 'perf_hooks';
import { chromium } from 'playwright';
import sharp from 'sharp';
import { SqliteService } from '../src/database/sqlite.service';
import { AsyncJobService } from '../src/queue/async-job.service';
import { ImageWorkerPoolService } from '../src/workers/image-worker-pool.service';

const BACKEND_BASE = 'http://127.0.0.1:3001';
const FRONTEND_BASE = 'http://127.0.0.1:5173';
const WORKSPACE_ROOT = path.resolve(__dirname, '..', '..');

function logSection(title: string): void {
  console.log(`\n============================================================`);
  console.log(title);
  console.log(`============================================================`);
}

function collectFilesRecursive(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      out.push(...collectFilesRecursive(full));
    } else if (ent.isFile() && /\.(ts|tsx)$/.test(ent.name)) {
      out.push(full);
    }
  }
  return out;
}

async function fetchJson<T>(
  url: string,
  init?: RequestInit,
): Promise<{ status: number; elapsedMs: number; data: T }> {
  const t0 = performance.now();
  const res = await fetch(url, init);
  const elapsedMs = Number((performance.now() - t0).toFixed(2));
  const data = (await res.json()) as T;
  return { status: res.status, elapsedMs, data };
}

async function runTier1(): Promise<void> {
  logSection('TIER 1: Build Artifacts, Zero-Emoji Audit & Decomposed File Sizes');

  const requiredOutputs = [
    path.join(WORKSPACE_ROOT, 'backend', 'dist', 'main.js'),
    path.join(
      WORKSPACE_ROOT,
      'backend',
      'dist',
      'workers',
      'image-compute.worker.js',
    ),
    path.join(WORKSPACE_ROOT, 'frontend', 'dist', 'index.html'),
  ];
  for (const file of requiredOutputs) {
    assert.ok(fs.existsSync(file), `Missing build output: ${file}`);
    console.log(`[OK] Build artifact present: ${path.relative(WORKSPACE_ROOT, file)}`);
  }

  const newTargets = [
    ...collectFilesRecursive(path.join(WORKSPACE_ROOT, 'backend', 'src', 'database')),
    ...collectFilesRecursive(path.join(WORKSPACE_ROOT, 'backend', 'src', 'workers')),
    ...collectFilesRecursive(path.join(WORKSPACE_ROOT, 'backend', 'src', 'queue')),
    ...collectFilesRecursive(path.join(WORKSPACE_ROOT, 'backend', 'src', 'selectors')),
    ...collectFilesRecursive(
      path.join(WORKSPACE_ROOT, 'backend', 'src', 'automation-core'),
    ),
    ...collectFilesRecursive(path.join(WORKSPACE_ROOT, 'backend', 'src', 'media-hub')),
    ...collectFilesRecursive(
      path.join(WORKSPACE_ROOT, 'backend', 'src', 'google-flow', 'subservices'),
    ),
    ...collectFilesRecursive(
      path.join(WORKSPACE_ROOT, 'backend', 'src', 'agoda-sorter', 'subservices'),
    ),
    ...collectFilesRecursive(
      path.join(WORKSPACE_ROOT, 'backend', 'src', 'naver-map', 'subservices'),
    ),
    path.join(WORKSPACE_ROOT, 'backend', 'scripts', 'full-architecture-verify.ts'),
    path.join(
      WORKSPACE_ROOT,
      'frontend',
      'src',
      'config',
      'platformEvolutionUiConfig.ts',
    ),
    path.join(
      WORKSPACE_ROOT,
      'frontend',
      'src',
      'components',
      'common',
      'JobExecutionBar.tsx',
    ),
    path.join(
      WORKSPACE_ROOT,
      'frontend',
      'src',
      'components',
      'RemoteMonitorPanel.tsx',
    ),
    path.join(
      WORKSPACE_ROOT,
      'frontend',
      'src',
      'components',
      'MediaHubPanel.tsx',
    ),
    ...collectFilesRecursive(
      path.join(WORKSPACE_ROOT, 'frontend', 'src', 'components', 'nearby'),
    ),
    ...collectFilesRecursive(
      path.join(WORKSPACE_ROOT, 'frontend', 'src', 'components', 'flow'),
    ),
    ...collectFilesRecursive(
      path.join(WORKSPACE_ROOT, 'frontend', 'src', 'components', 'classifier'),
    ),
  ];

  let emojiViolations = 0;
  for (const f of newTargets) {
    const content = fs.readFileSync(f, 'utf8');
    const hits = [...content.matchAll(/\p{Extended_Pictographic}/gu)].map(
      (m) => m[0],
    );
    if (hits.length > 0) {
      emojiViolations += hits.length;
      console.error(
        `[FAIL] Pictographic found in ${path.relative(WORKSPACE_ROOT, f)}: ${hits.join(' ')}`,
      );
    }
  }
  assert.strictEqual(
    emojiViolations,
    0,
    `Detected ${emojiViolations} pictographics in new code`,
  );
  console.log(`[OK] Zero-emoji audit passed across ${newTargets.length} new files.`);

  const baselines: Array<{ relPath: string; beforeKb: number }> = [
    { relPath: 'backend/src/google-flow/google-flow.service.ts', beforeKb: 277.6 },
    { relPath: 'backend/src/agoda-sorter/agoda-sorter.service.ts', beforeKb: 220.5 },
    { relPath: 'backend/src/naver-map/naver-map.service.ts', beforeKb: 153.7 },
    { relPath: 'backend/src/agoda-sorter/bedding-auditor.service.ts', beforeKb: 96.4 },
    { relPath: 'frontend/src/components/NaverMapScraper.tsx', beforeKb: 117.5 },
    { relPath: 'frontend/src/components/GoogleFlowAutomation.tsx', beforeKb: 108.2 },
    { relPath: 'frontend/src/components/SceneClassifier.tsx', beforeKb: 81.2 },
  ];

  console.log('\nRefactored File Size Comparison (KB):');
  for (const row of baselines) {
    const full = path.join(WORKSPACE_ROOT, row.relPath);
    const afterKb = Number((fs.statSync(full).size / 1024).toFixed(1));
    assert.ok(
      afterKb < row.beforeKb,
      `Expected ${row.relPath} (${afterKb}KB) < before (${row.beforeKb}KB)`,
    );
    console.log(
      `  ${row.relPath}: ${row.beforeKb} KB -> ${afterKb} KB (saved ${(row.beforeKb - afterKb).toFixed(1)} KB)`,
    );
  }
}

async function runTier2(): Promise<void> {
  logSection('TIER 2: SQLite WAL Engine, Migration & <15ms Hotel Catalog Search');

  const statsRes = await fetchJson<{
    ok: boolean;
    dbPath: string;
    dbSizeBytes: number;
    journalMode: string;
    tables: Record<string, number>;
  }>(`${BACKEND_BASE}/api/database/stats`);

  assert.strictEqual(statsRes.status, 200);
  assert.strictEqual(statsRes.data.ok, true);
  assert.strictEqual(
    statsRes.data.journalMode,
    'wal',
    `Expected journalMode 'wal', got ${statsRes.data.journalMode}`,
  );
  assert.ok(
    (statsRes.data.tables.kv_settings || 0) >= 1,
    'Expected kv_settings >= 1 migrated rows',
  );
  assert.ok(
    (statsRes.data.tables.hotel_directory || 0) > 0,
    'Expected hotel_directory > 0 indexed rows from hotels.txt',
  );
  console.log(
    `[OK] SQLite WAL active (${Math.round(statsRes.data.dbSizeBytes / 1024)} KB), kv_settings=${statsRes.data.tables.kv_settings}, hotel_directory=${statsRes.data.tables.hotel_directory}`,
  );

  // Warm query first (index ready), then measure search time
  await fetchJson(`${BACKEND_BASE}/api/database/hotels/search?q=hotel&limit=10`);
  const searchRes = await fetchJson<{
    query: string;
    elapsedMs: number;
    totalIndexed: number;
    items: Array<{ id: number; rawLine: string }>;
  }>(`${BACKEND_BASE}/api/database/hotels/search?q=hotel&limit=15`);

  assert.strictEqual(searchRes.status, 200);
  assert.ok(searchRes.data.items.length > 0, 'Expected hotel search hits > 0');
  assert.ok(
    searchRes.data.elapsedMs < 15,
    `Expected hotel search DB query < 15ms, got ${searchRes.data.elapsedMs}ms`,
  );
  console.log(
    `[OK] Hotel search "hotel": ${searchRes.data.items.length} hits in ${searchRes.data.elapsedMs}ms DB time (HTTP ${searchRes.elapsedMs}ms)`,
  );
}

async function runTier3(): Promise<void> {
  logSection('TIER 3: Worker Threads 12-Image Stress Test & Event Loop Lag');

  const tmpDir = path.join(WORKSPACE_ROOT, 'backend', 'data', 'tmp_verify_tier3');
  fs.mkdirSync(tmpDir, { recursive: true });
  const pool = new ImageWorkerPoolService();
  const loopMon = monitorEventLoopDelay({ resolution: 10 });

  try {
    const imgPaths: string[] = [];
    for (let i = 0; i < 12; i++) {
      const p = path.join(tmpDir, `sample_${i + 1}.jpg`);
      await sharp({
        create: {
          width: 640,
          height: 480,
          channels: 3,
          background: { r: (i * 19) % 255, g: (i * 37) % 255, b: (i * 53) % 255 },
        },
      })
        .jpeg({ quality: 88 })
        .toFile(p);
      imgPaths.push(p);
    }

    loopMon.enable();
    const t0 = performance.now();
    const fpResults = await Promise.all(
      imgPaths.map((p) => pool.fingerprintDedup({ filePath: p })),
    );
    const dual0 = await pool.dualExportImage({
      sourcePath: imgPaths[0],
      otaOutPath: path.join(tmpDir, 'out_ota_1.jpg'),
      webpOutPath: path.join(tmpDir, 'out_web_1.webp'),
      webp1280Path: path.join(tmpDir, 'out_web_1_1280w.webp'),
      webp640Path: path.join(tmpDir, 'out_web_1_640w.webp'),
    });
    const elapsedMs = Number((performance.now() - t0).toFixed(1));
    loopMon.disable();

    const maxLagMs = Number((loopMon.max / 1e6).toFixed(2));
    assert.strictEqual(fpResults.length, 12);
    for (const r of fpResults) {
      assert.strictEqual(r.width, 640);
      assert.strictEqual(r.height, 480);
      assert.ok(/^[0-9a-f]{16}$/.test(r.pHashHex), `Invalid pHashHex: ${r.pHashHex}`);
      assert.strictEqual(r.hsv60.length, 60);
      assert.strictEqual(r.hsvGrid.length, 108);
      assert.strictEqual(r.edge32.length, 32);
    }
    assert.ok(fs.existsSync(dual0.otaPath), 'Missing dual export OTA jpg');
    assert.ok(fs.existsSync(dual0.webpPath), 'Missing dual export WebP');

    console.log(
      `[OK] 12 concurrent worker fingerprints + dual export completed in ${elapsedMs}ms | EventLoop maxLag=${maxLagMs}ms`,
    );
  } finally {
    pool.onModuleDestroy();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function runTier4(): Promise<void> {
  logSection('TIER 4: 20-Item AsyncJob Finish-Early, <50ms Latest & Signature Cache');

  const sqlite = new SqliteService();
  const asyncJob = new AsyncJobService(sqlite);
  const simType = 'verify_tier4_sim';
  const httpType = 'verify_tier4_http';

  try {
    // 1. Live HTTP Finish-Early + <50ms /latest check
    const feRes = await fetchJson<{ ok: boolean; job: { status: string; finishEarly: boolean } }>(
      `${BACKEND_BASE}/api/async-jobs/${httpType}/finish-early`,
      { method: 'POST' },
    );
    assert.strictEqual(feRes.status < 300, true);
    assert.strictEqual(feRes.data.ok, true);
    assert.strictEqual(feRes.data.job.finishEarly, true);

    await fetchJson(`${BACKEND_BASE}/api/async-jobs/${httpType}/latest`);
    const latestRes = await fetchJson<{ ok: boolean; found: boolean; job: { status: string } }>(
      `${BACKEND_BASE}/api/async-jobs/${httpType}/latest`,
    );
    assert.strictEqual(latestRes.status, 200);
    assert.strictEqual(latestRes.data.found, true);
    assert.ok(
      latestRes.elapsedMs < 50,
      `Expected GET /latest < 50ms, got ${latestRes.elapsedMs}ms`,
    );
    console.log(`[OK] Live HTTP /finish-early & /latest in ${latestRes.elapsedMs}ms`);

    // 2. 20-item AsyncJob simulation preserving partial results
    asyncJob.startJob(simType, 20, { test: true });
    const collected: number[] = [];
    for (let i = 1; i <= 20; i++) {
      if (asyncJob.isFinishEarlyRequested(simType)) {
        break;
      }
      collected.push(i);
      asyncJob.updateCheckpoint(simType, i, { partialItems: [...collected] });
      if (i === 7) {
        asyncJob.requestFinishEarly(simType);
      }
    }
    const finalSnap = asyncJob.completeJob(
      simType,
      { partialItems: collected },
      collected.length,
    );
    assert.ok(finalSnap !== null);
    assert.strictEqual(collected.length, 7, 'Expected early stop right after item 7');
    assert.strictEqual(finalSnap!.status, 'finished_early');
    assert.strictEqual(finalSnap!.partialResult?.['partialItems']?.['length'], 7);

    // 3. file_signature_cache check
    const cacheNs = 'verify_tier4_cache';
    const sig = 'dummy_file|1024|1700000000';
    asyncJob.setCachedFileResult(cacheNs, sig, { category: 'bedroom', score: 0.99 });
    const hit = asyncJob.getCachedFileResult<{ category: string; score: number }>(
      cacheNs,
      sig,
    );
    assert.ok(hit && hit.category === 'bedroom' && hit.score === 0.99);
    const miss = asyncJob.getCachedFileResult(cacheNs, 'dummy_file|1024|1700000001');
    assert.strictEqual(miss, null);

    console.log(
      `[OK] 20-item finish-early preserved ${collected.length} partial items (status=${finalSnap!.status}) + signature cache verified`,
    );
  } finally {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const dbAny = (sqlite as any).db;
    if (dbAny) {
      dbAny
        .prepare('DELETE FROM async_jobs WHERE job_type IN (?, ?)')
        .run(simType, httpType);
      dbAny
        .prepare('DELETE FROM file_signature_cache WHERE cache_namespace = ?')
        .run('verify_tier4_cache');
    }
    sqlite.onModuleDestroy();
  }
}

async function runTier5(): Promise<void> {
  logSection('TIER 5: Live HTTP 200 Endpoints, Manifest Generator & Trace JPEG');

  const getEndpoints = [
    '/api/scraper/status',
    '/api/image-tools/downloads-folders',
    '/api/ai-hub/status',
    '/api/overnight-mode/status',
    '/api/google-flow/status',
    '/api/agoda-sorter/status',
    '/api/naver-map/status',
    '/api/naver-map/chrome-status',
    '/api/database/stats',
    '/api/database/hotels/search?q=hotel',
    '/api/async-jobs',
    '/api/automation-core/remote-overview',
    '/api/automation-core/traces',
    '/api/media-hub/status',
  ];

  for (const ep of getEndpoints) {
    const res = await fetch(`${BACKEND_BASE}${ep}`);
    assert.strictEqual(
      res.status,
      200,
      `Endpoint ${ep} returned HTTP ${res.status}`,
    );
    console.log(`[OK] GET ${ep} -> HTTP 200`);
  }

  // Test live /api/media-hub/generate-manifest
  const tmpManifestDir = path.join(
    WORKSPACE_ROOT,
    'backend',
    'data',
    'tmp_verify_manifest',
  );
  fs.mkdirSync(tmpManifestDir, { recursive: true });
  try {
    await sharp({
      create: {
        width: 800,
        height: 600,
        channels: 3,
        background: { r: 220, g: 230, b: 240 },
      },
    })
      .jpeg({ quality: 85 })
      .toFile(path.join(tmpManifestDir, 'room_01.jpg'));

    const mRes = await fetchJson<{
      ok: boolean;
      outputJsonPath: string;
      outputCsvPath: string;
      totalImages: number;
      channels: string[];
    }>(`${BACKEND_BASE}/api/media-hub/generate-manifest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        localFolderPath: tmpManifestDir,
        hotelName: 'Verify Hotel',
      }),
    });
    assert.strictEqual(mRes.status < 300, true);
    assert.strictEqual(mRes.data.ok, true);
    assert.strictEqual(mRes.data.channels.length, 5);
    assert.ok(fs.existsSync(mRes.data.outputJsonPath));
    assert.ok(fs.existsSync(mRes.data.outputCsvPath));
    console.log(
      `[OK] POST /api/media-hub/generate-manifest -> 5 channels, JSON + CSV written`,
    );
  } finally {
    fs.rmSync(tmpManifestDir, { recursive: true, force: true });
  }

  // Test FailureTraceRecorder + JPEG screenshot endpoint
  const tRes = await fetchJson<{
    ok: boolean;
    trace: { traceId: string; screenshotUrl: string | null };
  }>(`${BACKEND_BASE}/api/automation-core/traces/test`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      moduleName: 'tier5_verify',
      errorMessage: 'Synthetic Tier 5 verification snapshot',
    }),
  });
  assert.strictEqual(tRes.status < 300, true);
  assert.ok(tRes.data.trace?.traceId);
  assert.ok(tRes.data.trace?.screenshotUrl);

  const imgResp = await fetch(`${BACKEND_BASE}${tRes.data.trace.screenshotUrl}`);
  assert.strictEqual(imgResp.status, 200);
  const contentType = imgResp.headers.get('content-type') || '';
  assert.ok(
    contentType.includes('image/jpeg'),
    `Expected image/jpeg, got ${contentType}`,
  );
  const jpgBytes = new Uint8Array(await imgResp.arrayBuffer());
  assert.ok(jpgBytes.length > 100 && jpgBytes[0] === 0xff && jpgBytes[1] === 0xd8);
  console.log(
    `[OK] FailureTrace screenshot served cleanly (${jpgBytes.length} bytes, image/jpeg)`,
  );

  // Clean up test trace
  await fetch(
    `${BACKEND_BASE}/api/automation-core/traces/${encodeURIComponent(tRes.data.trace.traceId)}`,
    { method: 'DELETE' },
  );
}

async function runTier6(): Promise<void> {
  logSection('TIER 6: Isolated Headless Playwright UI Check (1440x900 & 375x812)');

  const browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });

  try {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const page = await context.newPage();
    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];

    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });

    await page.goto(FRONTEND_BASE, { waitUntil: 'networkidle', timeout: 30_000 });
    await page.waitForSelector('nav[aria-label="Không gian làm việc chính"]');

    const tabLabels = [
      'Tải ảnh lưu trú',
      'Chuẩn hóa & Làm sạch ảnh',
      'Tự động hóa Google Flow',
      'Quét Xung Quanh',
      'Sắp xếp ảnh Agoda',
      'Media Hub & OTA',
    ];
    for (const label of tabLabels) {
      await page.locator('nav button', { hasText: label }).first().click();
      await page.waitForTimeout(150);
    }

    // Open & verify RemoteMonitorPanel
    await page.locator('header button', { hasText: 'Giam sat tu xa' }).first().click();
    await page.waitForSelector('text=SQLite WAL Engine', { timeout: 5000 });
    await page.getByRole('button', { name: 'Dong', exact: true }).click();
    await page.waitForTimeout(150);

    assert.strictEqual(
      pageErrors.length,
      0,
      `Detected pageerrors: ${pageErrors.join(' | ')}`,
    );
    assert.strictEqual(
      consoleErrors.length,
      0,
      `Detected console.errors: ${consoleErrors.join(' | ')}`,
    );
    console.log(
      '[OK] Desktop 1440x900: All 6 tabs + RemoteMonitorPanel passed (0 pageerror, 0 console.error)',
    );

    // Switch to Mobile 375x812 and check zero horizontal overflow
    await page.setViewportSize({ width: 375, height: 812 });
    await page.locator('nav button', { hasText: 'Tải ảnh lưu trú' }).first().click();
    await page.waitForTimeout(150);
    const homeOverflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    assert.ok(
      homeOverflow.scrollWidth <= homeOverflow.innerWidth,
      `Mobile 375px horizontal overflow on Home: ${homeOverflow.scrollWidth} > ${homeOverflow.innerWidth}`,
    );

    await page.locator('nav button', { hasText: 'Media Hub & OTA' }).first().click();
    await page.waitForTimeout(150);
    const mediaOverflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    assert.ok(
      mediaOverflow.scrollWidth <= mediaOverflow.innerWidth,
      `Mobile 375px horizontal overflow on Media Hub: ${mediaOverflow.scrollWidth} > ${mediaOverflow.innerWidth}`,
    );

    await page.locator('header button', { hasText: 'Giam sat tu xa' }).first().click();
    await page.waitForSelector('text=SQLite WAL Engine', { timeout: 5000 });
    const remoteOverflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    assert.ok(
      remoteOverflow.scrollWidth <= remoteOverflow.innerWidth,
      `Mobile 375px horizontal overflow on Remote Monitor: ${remoteOverflow.scrollWidth} > ${remoteOverflow.innerWidth}`,
    );
    await page.getByRole('button', { name: 'Dong', exact: true }).click();

    console.log(
      `[OK] Mobile 375x812: Zero horizontal overflow across Home (${homeOverflow.scrollWidth}/${homeOverflow.innerWidth}), Media Hub (${mediaOverflow.scrollWidth}/${mediaOverflow.innerWidth}), Remote Monitor (${remoteOverflow.scrollWidth}/${remoteOverflow.innerWidth})`,
    );
  } finally {
    await browser.close().catch(() => undefined);
  }
}

async function main() {
  const startedAt = Date.now();
  await runTier1();
  await runTier2();
  await runTier3();
  await runTier4();
  await runTier5();
  await runTier6();
  const totalSec = ((Date.now() - startedAt) / 1000).toFixed(2);
  console.log(`\nALL 6 VERIFICATION TIERS PASSED CLEANLY IN ${totalSec}s`);
}

main().catch((err) => {
  console.error('VERIFICATION FAILED:', err);
  process.exit(1);
});
