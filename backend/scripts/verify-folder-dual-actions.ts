import { NestFactory } from '@nestjs/core';
import { spawnSync } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import sharp from 'sharp';
import { AppModule } from '../src/app.module';
import { InPlaceBackupService } from '../src/folder-ops/inplace-backup.service';

const TEST_PORT = 3097;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;

function assert(cond: unknown, message: string): void {
  if (!cond) {
    throw new Error(`ASSERTION FAILED: ${message}`);
  }
}

async function createSolidImageBuffer(
  width: number,
  height: number,
  color: { r: number; g: number; b: number },
  format: 'png' | 'webp' | 'jpg',
): Promise<Buffer> {
  // Thêm dải màu để tạo chi tiết thị giác rõ ràng cho pHash & sharpness
  const raw = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 3;
      const stripe = ((x >> 4) + (y >> 4)) % 2 === 0 ? 18 : -18;
      raw[idx] = Math.max(0, Math.min(255, color.r + stripe));
      raw[idx + 1] = Math.max(0, Math.min(255, color.g + ((x * 40) % 60)));
      raw[idx + 2] = Math.max(0, Math.min(255, color.b + ((y * 40) % 60)));
    }
  }

  const pipeline = sharp(raw, { raw: { width, height, channels: 3 } });
  if (format === 'png') return pipeline.png().toBuffer();
  if (format === 'webp') return pipeline.webp({ quality: 90 }).toBuffer();
  return pipeline.jpeg({ quality: 92 }).toBuffer();
}

async function walkUserFiles(rootDir: string): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  const skipNames = new Set(['thumbs.db', 'desktop.ini', '.ds_store']);

  const visit = async (dir: string) => {
    const entries = await fs.promises.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const lower = entry.name.toLowerCase();
      if (
        skipNames.has(lower) ||
        entry.name.startsWith('.__tmp_') ||
        entry.name.startsWith('.hotels_tmp_')
      ) {
        continue;
      }
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await visit(full);
      } else if (entry.isFile()) {
        const rel = path
          .relative(rootDir, full)
          .split(path.sep)
          .join('/');
        const buf = await fs.promises.readFile(full);
        const hash = crypto.createHash('sha256').update(buf).digest('hex');
        result.set(rel, hash);
      }
    }
  };

  await visit(rootDir);
  return result;
}

async function assertNoTempLeftovers(rootDir: string): Promise<void> {
  const visit = async (dir: string) => {
    const entries = await fs.promises.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (
        entry.name.startsWith('.__tmp_') ||
        entry.name.startsWith('.hotels_tmp_') ||
        entry.name === '_Duplicates_Backup'
      ) {
        throw new Error(`Phát hiện tệp/thư mục tạm còn sót: ${path.join(dir, entry.name)}`);
      }
      if (entry.isDirectory()) {
        await visit(path.join(dir, entry.name));
      }
    }
  };
  await visit(rootDir);
}

function extractZipToDir(zipBuffer: Buffer, zipFilePath: string, extractDir: string): string[] {
  fs.mkdirSync(path.dirname(zipFilePath), { recursive: true });
  fs.writeFileSync(zipFilePath, zipBuffer);
  fs.mkdirSync(extractDir, { recursive: true });
  const psCmd = `Expand-Archive -LiteralPath '${zipFilePath.replace(/'/g, "''")}' -DestinationPath '${extractDir.replace(/'/g, "''")}' -Force`;
  const res = spawnSync('powershell.exe', ['-NoProfile', '-Command', psCmd], {
    encoding: 'utf8',
  });
  if (res.status !== 0) {
    throw new Error(`Giải nén ZIP thất bại: ${res.stderr || res.stdout}`);
  }
  const files: string[] = [];
  const walk = (d: string) => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (ent.isFile()) {
        files.push(path.relative(extractDir, full).split(path.sep).join('/'));
      }
    }
  };
  walk(extractDir);
  return files;
}

async function postJson<T = any>(endpoint: string, body: unknown): Promise<T> {
  const res = await fetch(`${BASE_URL}${endpoint}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`POST ${endpoint} thất bại (${res.status}): ${txt}`);
  }
  return res.json() as Promise<T>;
}

async function postZip(endpoint: string, body: unknown): Promise<Buffer> {
  const res = await fetch(`${BASE_URL}${endpoint}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`POST ZIP ${endpoint} thất bại (${res.status}): ${txt}`);
  }
  const ab = await res.arrayBuffer();
  const buf = Buffer.from(ab);
  assert(
    buf.length > 30 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04,
    `Tệp ZIP trả về từ ${endpoint} thiếu chữ ký PK\\x03\\x04`,
  );
  return buf;
}

async function main() {
  const workRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hotels_dual_verify_'));
  const fixtureDir = path.join(workRoot, 'R&F_Princess');
  const extractWorkDir = path.join(workRoot, 'extracted_zips');
  const createdSnapshotIds: string[] = [];

  const app = await NestFactory.create(AppModule, {
    logger: ['error', 'warn'],
  });
  await app.listen(TEST_PORT, '127.0.0.1');
  const backupService = app.get(InPlaceBackupService);

  try {
    // Tạo cây thư mục mẫu giống hệt R&F_Princess
    const subExterior = path.join(fixtureDir, '01_Exterior');
    const subRooms = path.join(fixtureDir, '02_Rooms');
    const subDining = path.join(fixtureDir, '03_Dining_Food');
    const subSurrounding = path.join(fixtureDir, '08_Surrounding_Views');

    for (const d of [subExterior, subRooms, subDining, subSurrounding]) {
      fs.mkdirSync(d, { recursive: true });
    }

    const imgExt1 = await createSolidImageBuffer(800, 600, { r: 30, g: 90, b: 170 }, 'png');
    const imgExt2 = await createSolidImageBuffer(900, 600, { r: 40, g: 130, b: 80 }, 'webp');
    const imgRoomA = await createSolidImageBuffer(1000, 700, { r: 160, g: 90, b: 70 }, 'png');
    const imgRoomB = await createSolidImageBuffer(1200, 800, { r: 120, g: 110, b: 150 }, 'jpg');
    const imgDining = await createSolidImageBuffer(850, 600, { r: 180, g: 120, b: 40 }, 'webp');
    const imgSurr = await createSolidImageBuffer(1100, 700, { r: 20, g: 140, b: 160 }, 'jpg');

    fs.writeFileSync(path.join(subExterior, 'ext_01.png'), imgExt1);
    fs.writeFileSync(path.join(subExterior, 'ext_02.webp'), imgExt2);
    fs.writeFileSync(path.join(subRooms, 'room_a.png'), imgRoomA);
    fs.writeFileSync(path.join(subRooms, 'room_a_copy.png'), imgRoomA); // Ảnh trùng 100%
    fs.writeFileSync(path.join(subRooms, 'room_b.jpg'), imgRoomB);
    fs.writeFileSync(path.join(subDining, 'food_junk.webp'), imgDining);
    fs.writeFileSync(path.join(subSurrounding, 'view_01.jpg'), imgSurr);

    // Tệp hệ thống Windows giả lập
    fs.writeFileSync(path.join(fixtureDir, 'Thumbs.db'), 'dummy');
    fs.writeFileSync(path.join(fixtureDir, 'desktop.ini'), '[.ShellClassInfo]');
    fs.writeFileSync(path.join(subRooms, 'Thumbs.db'), 'dummy_sub');

    const initialInventory = await walkUserFiles(fixtureDir);
    assert(initialInventory.size === 7, `Số ảnh mẫu ban đầu phải là 7 (hiện có ${initialInventory.size})`);

    // --- TEST 1: CHUYỂN .JPG ---
    const zip1Buf = await postZip('/api/image-tools/convert-folder-to-jpg', {
      mode: 'zip',
      localFolderPath: fixtureDir,
      quality: 92,
      keepExistingJpg: true,
    });
    const zip1Files = extractZipToDir(
      zip1Buf,
      path.join(extractWorkDir, 't1.zip'),
      path.join(extractWorkDir, 't1'),
    );
    assert(
      zip1Files.some((f) => f.endsWith('01_Exterior/ext_01.jpg')) &&
        zip1Files.some((f) => f.endsWith('01_Exterior/ext_02.jpg')) &&
        !zip1Files.some((f) => /Thumbs\.db|desktop\.ini/i.test(f)),
      'Test 1 ZIP phải chứa đủ ảnh .jpg và loại bỏ tệp hệ thống',
    );
    assert(
      fs.existsSync(path.join(subExterior, 'ext_01.png')),
      'Test 1 ZIP không được sửa thư mục gốc',
    );

    const res1InPlace = await postJson<{ snapshotId: string; processedCount: number }>(
      '/api/image-tools/convert-folder-to-jpg',
      {
        mode: 'inplace',
        localFolderPath: fixtureDir,
        quality: 92,
      },
    );
    createdSnapshotIds.push(res1InPlace.snapshotId);
    const snap0 = res1InPlace.snapshotId;
    assert(res1InPlace.processedCount === 5, `Test 1 In-Place phải chuyển 5 ảnh non-jpg (thực tế: ${res1InPlace.processedCount})`);
    assert(!fs.existsSync(path.join(subExterior, 'ext_01.png')), 'Test 1 In-Place phải xóa .png cũ');
    assert(fs.existsSync(path.join(subExterior, 'ext_01.jpg')), 'Test 1 In-Place phải tạo .jpg mới');
    const verifiedMeta = await sharp(
      await fs.promises.readFile(path.join(subExterior, 'ext_01.jpg')),
    ).metadata();
    assert(verifiedMeta.format === 'jpeg' && verifiedMeta.width === 800, 'Test 1 In-Place ảnh .jpg mới phải hợp lệ');
    await assertNoTempLeftovers(fixtureDir);
    console.log('[PASS] Test 1: Chuyển .JPG (ZIP + In-Place)');

    // --- TEST 2: LỌC ẢNH TRÙNG ---
    const scanDup = await postJson<{
      duplicateCount: number;
      clusters: Array<{
        items: Array<{ relativePath: string; isRecommendedKeep: boolean }>;
      }>;
    }>('/api/image-tools/scan-duplicates', {
      localFolderPath: fixtureDir,
      scope: 'all',
      similarityThreshold: 82,
    });
    assert(scanDup.duplicateCount >= 1, 'Test 2 phải phát hiện ít nhất 1 ảnh trùng');
    const dupPaths: string[] = [];
    for (const cl of scanDup.clusters) {
      for (const it of cl.items) {
        if (!it.isRecommendedKeep) dupPaths.push(it.relativePath);
      }
    }
    assert(dupPaths.length >= 1, 'Test 2 danh sách đường dẫn trùng phải >= 1');

    const zip2Buf = await postZip('/api/image-tools/dedup-dual', {
      mode: 'zip',
      localFolderPath: fixtureDir,
      duplicateRelativePaths: dupPaths,
    });
    const zip2Files = extractZipToDir(
      zip2Buf,
      path.join(extractWorkDir, 't2.zip'),
      path.join(extractWorkDir, 't2'),
    );
    assert(zip2Files.length === 7 - dupPaths.length, 'Test 2 ZIP phải loại bỏ ảnh trùng');

    const res2InPlace = await postJson<{ snapshotId: string; deletedCount: number }>(
      '/api/image-tools/dedup-dual',
      {
        mode: 'inplace',
        localFolderPath: fixtureDir,
        duplicateRelativePaths: dupPaths,
      },
    );
    createdSnapshotIds.push(res2InPlace.snapshotId);
    assert(res2InPlace.deletedCount === dupPaths.length, 'Test 2 In-Place phải xóa đúng số ảnh trùng');
    const afterDedup = await walkUserFiles(fixtureDir);
    assert(afterDedup.size === 6, `Sau xóa trùng phải còn 6 ảnh (còn ${afterDedup.size})`);
    await assertNoTempLeftovers(fixtureDir);
    console.log('[PASS] Test 2: Lọc ảnh trùng (ZIP + In-Place)');

    // --- TEST 3: DỊCH & ĐỔI TÊN _ai.jpg ---
    const zip3Buf = await postZip('/api/image-tools/translate-rename-dual', {
      mode: 'zip',
      localFolderPath: fixtureDir,
      suffix: '_ai.jpg',
    });
    const zip3Files = extractZipToDir(
      zip3Buf,
      path.join(extractWorkDir, 't3.zip'),
      path.join(extractWorkDir, 't3'),
    );
    assert(
      zip3Files.every((f) => f.endsWith('_ai.jpg')),
      'Test 3 ZIP mọi ảnh phải mang đuôi _ai.jpg',
    );

    const res3InPlace = await postJson<{ snapshotId: string; processedCount: number }>(
      '/api/image-tools/translate-rename-dual',
      {
        mode: 'inplace',
        localFolderPath: fixtureDir,
        suffix: '_ai.jpg',
      },
    );
    createdSnapshotIds.push(res3InPlace.snapshotId);
    const afterRename = await walkUserFiles(fixtureDir);
    assert(afterRename.size === 6, 'Test 3 In-Place không được làm mất ảnh');
    for (const rel of afterRename.keys()) {
      assert(rel.endsWith('_ai.jpg'), `Test 3 In-Place tệp chưa đổi chuẩn _ai.jpg: ${rel}`);
    }
    await assertNoTempLeftovers(fixtureDir);
    console.log('[PASS] Test 3: Dịch & Đổi tên _ai.jpg (ZIP + In-Place)');

    // --- TEST 4: PHÂN LOẠI KHÔNG GIAN & KHO MEDIA CHUẨN HÓA KÉP ---
    const renamedFiles = Array.from(afterRename.keys());
    const exteriorRel = renamedFiles.filter((r) => r.startsWith('01_Exterior/'));
    const roomsRel = renamedFiles.filter((r) => r.startsWith('02_Rooms/'));
    const surroundingRel = renamedFiles.filter((r) => r.startsWith('08_Surrounding_Views/'));
    // Cố tình loại ảnh ở 03_Dining_Food để kiểm chứng xóa ảnh rác & dọn thư mục rỗng

    const classifyItems = [
      ...exteriorRel.map((rel, i) => ({
        id: `ext_${i}`,
        filePath: path.join(fixtureDir, ...rel.split('/')),
        sourceFolder: '01_Exterior',
        category: 'exterior',
      })),
      ...roomsRel.map((rel, i) => ({
        id: `rm_${i}`,
        filePath: path.join(fixtureDir, ...rel.split('/')),
        sourceFolder: '02_Rooms',
        category: 'bedroom',
      })),
      ...surroundingRel.map((rel, i) => ({
        id: `sv_${i}`,
        filePath: path.join(fixtureDir, ...rel.split('/')),
        sourceFolder: '08_Surrounding_Views',
        category: 'surrounding_views',
      })),
    ];

    const zip4aBuf = await postZip('/api/image-tools/classify-dual', {
      mode: 'zip',
      rootDirPath: fixtureDir,
      structureMode: 'ota_tree',
      keepRoomFolderPrefix: false,
      items: classifyItems,
    });
    const zip4aFiles = extractZipToDir(
      zip4aBuf,
      path.join(extractWorkDir, 't4a.zip'),
      path.join(extractWorkDir, 't4a'),
    );
    assert(
      zip4aFiles.length === classifyItems.length &&
        zip4aFiles.some((f) => f.includes('02_Rooms/Bedroom/')),
      'Test 4a ZIP phân loại phải tạo cây OTA đúng',
    );

    const res4aInPlace = await postJson<{
      snapshotId: string;
      totalProcessed: number;
      deletedJunkCount: number;
    }>('/api/image-tools/classify-dual', {
      mode: 'inplace',
      rootDirPath: fixtureDir,
      structureMode: 'ota_tree',
      keepRoomFolderPrefix: false,
      items: classifyItems,
    });
    createdSnapshotIds.push(res4aInPlace.snapshotId);
    assert(res4aInPlace.totalProcessed === classifyItems.length, 'Test 4a In-Place số ảnh sạch chưa khớp');
    assert(res4aInPlace.deletedJunkCount === 1, 'Test 4a In-Place phải xóa đúng 1 ảnh loại bỏ');
    assert(!fs.existsSync(subDining), 'Test 4a In-Place phải dọn sạch thư mục con 03_Dining_Food đã rỗng');
    await assertNoTempLeftovers(fixtureDir);

    const zip4bBuf = await postZip('/api/media-hub/dual-output', {
      mode: 'zip',
      localFolderPath: fixtureDir,
      generateWebp: true,
      includeManifest: true,
    });
    const zip4bFiles = extractZipToDir(
      zip4bBuf,
      path.join(extractWorkDir, 't4b.zip'),
      path.join(extractWorkDir, 't4b'),
    );
    assert(
      zip4bFiles.some((f) => f.endsWith('ota-manifest.json')) &&
        zip4bFiles.some((f) => f.endsWith('ota-manifest.csv')) &&
        zip4bFiles.some((f) => f.includes('ota_ready/')),
      'Test 4b ZIP Kho Media phải chứa ota_ready và ota-manifest JSON/CSV',
    );

    const res4bInPlace = await postJson<{ snapshotId: string; processedCount: number }>(
      '/api/media-hub/dual-output',
      {
        mode: 'inplace',
        localFolderPath: fixtureDir,
        includeManifest: false,
      },
    );
    createdSnapshotIds.push(res4bInPlace.snapshotId);
    assert(
      res4bInPlace.processedCount === classifyItems.length,
      'Test 4b In-Place Kho Media phải chuẩn hóa đủ ảnh',
    );
    await assertNoTempLeftovers(fixtureDir);
    console.log('[PASS] Test 4: Phân loại không gian & Kho Media (ZIP + In-Place)');

    // --- TEST 5: HOÀN TÁC ROLLBACK 1 CHẠM VỀ SNAPSHOT ĐẦU TIÊN ---
    const snapshotsList = await (await fetch(`${BASE_URL}/api/folder-ops/snapshots`)).json();
    assert(
      Array.isArray(snapshotsList) &&
        snapshotsList.some((s: { snapshotId: string }) => s.snapshotId === snap0),
      `Snapshot đầu tiên ${snap0} phải còn trong danh sách khôi phục`,
    );

    const rollbackRes = await postJson<{ ok: boolean; restoredFiles: number }>(
      `/api/folder-ops/rollback/${snap0}`,
      {},
    );
    assert(rollbackRes.ok === true && rollbackRes.restoredFiles === 7, 'Test 5 Rollback phải khôi phục đủ 7 ảnh');

    const restoredInventory = await walkUserFiles(fixtureDir);
    assert(
      restoredInventory.size === initialInventory.size,
      `Số tệp sau hoàn tác (${restoredInventory.size}) phải khớp ban đầu (${initialInventory.size})`,
    );
    for (const [rel, hash] of initialInventory.entries()) {
      assert(
        restoredInventory.get(rel) === hash,
        `Tệp khôi phục sai lệch nội dung hoặc thiếu tại: ${rel}`,
      );
    }
    await assertNoTempLeftovers(fixtureDir);
    console.log('[PASS] Test 5: Hoàn tác Rollback khôi phục nguyên trạng 100%');
    console.log('ALL_TIER2_TESTS_PASSED');
  } finally {
    await app.close();
    // Dọn sạch thư mục test tạm và các snapshot test trong backend/data/inplace-backups
    for (const sid of createdSnapshotIds) {
      const snapDir = path.join(backupService.backupsRootDir, sid);
      await fs.promises.rm(snapDir, { recursive: true, force: true }).catch(() => undefined);
    }
    await fs.promises.rm(workRoot, { recursive: true, force: true }).catch(() => undefined);
  }
}

main().catch((err) => {
  console.error('VERIFY_FAILED:', err);
  process.exit(1);
});
