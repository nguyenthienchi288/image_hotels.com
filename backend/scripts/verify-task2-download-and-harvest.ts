import assert from 'assert';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { chromium, Browser } from 'playwright-core';
import sharp from 'sharp';

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const BACKEND_DIR = path.join(REPO_ROOT, 'backend');
const EMOJI_RE = /[\p{Extended_Pictographic}\u{2190}-\u{21FF}\u{2600}-\u{27BF}]/gu;

function findChromeExecutable(): string {
  const candidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error('Không tìm thấy chrome.exe hoặc msedge.exe.');
}

function runCommandChecked(cmd: string, args: string[], cwd: string): void {
  const res = spawnSync(cmd, args, {
    cwd,
    shell: true,
    encoding: 'utf8',
    stdio: 'pipe',
  });
  if (res.status !== 0) {
    throw new Error(
      `Command "${cmd} ${args.join(' ')}" exited ${res.status}:\n${res.stdout}\n${res.stderr}`,
    );
  }
}

async function tier1BuildAndZeroEmoji(): Promise<void> {
  console.log('\n=== TIER 1: BUILD & ZERO-EMOJI ===');
  runCommandChecked('npm', ['--prefix', 'backend', 'run', 'build'], REPO_ROOT);
  console.log('PASS: backend nest build = 0 errors');
  runCommandChecked('npm', ['--prefix', 'frontend', 'run', 'build'], REPO_ROOT);
  console.log('PASS: frontend tsc + vite build = 0 errors');

  const files = [
    'backend/src/google-flow/google-flow.types.ts',
    'backend/src/google-flow/subservices/flow-upscale-downloader.subservice.ts',
    'backend/src/google-flow/subservices/flow-navigation.subservice.ts',
    'backend/src/google-flow/google-flow.service.ts',
    'backend/src/google-flow/google-flow.controller.ts',
    'frontend/src/types.ts',
    'frontend/src/services/api.ts',
    'frontend/src/config/bentoUiMasterConfig.ts',
    'frontend/src/components/GoogleFlowAutomation.tsx',
  ];
  let emojiHits = 0;
  for (const rel of files) {
    const content = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
    const m = content.match(EMOJI_RE) || [];
    if (m.length > 0) {
      emojiHits += m.length;
      console.error(`FAIL emoji in ${rel}: ${m.join(' ')}`);
    }
  }
  assert.strictEqual(emojiHits, 0, 'Expected strictly 0 emojis across modified files');
  console.log(`PASS: 0 emoji matches across ${files.length} files`);
}

function createTask2DesktopCanvasSpaHtml(): string {
  return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <title>Flow Desktop Canvas & Delayed Download Mock</title>
  <style>
    body { margin: 0; font-family: sans-serif; background: #111116; color: #f4f4f6; }
    main.aisandbox-content { height: 820px; overflow-y: auto; padding: 20px; }
    .grid { display: grid; grid-template-columns: repeat(3, 280px); gap: 18px; }
    flow-tile-container { display: block; border: 1px solid #333; padding: 10px; border-radius: 10px; background: #1b1b22; cursor: pointer; }
    flow-tile-container img.image.clickable { width: 256px; height: 144px; object-fit: cover; display: block; }
    flow-editor-page { display: block; padding: 18px; position: relative; }
    flow-navigation-header { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 14px; }
    .header-left { display: flex; align-items: center; gap: 10px; }
    .header-right-container { display: flex; align-items: center; gap: 10px; }
    .editor-layout { display: flex; gap: 16px; }
    flow-image-editor { position: relative; width: 760px; height: 428px; background: #1e1e26; border-radius: 10px; overflow: hidden; display: block; }
    flow-image-editor canvas.canvas { width: 760px; height: 428px; display: block; }
    flow-editor-history-panel { width: 240px; border: 1px solid #2e2e38; border-radius: 10px; padding: 10px; background: #17171d; }
    flow-editor-history-panel.hidden { display: none; }
    flow-editor-history-step-image { display: block; margin-bottom: 10px; border: 1px solid #3a3a44; padding: 6px; border-radius: 8px; }
    flow-editor-history-step-image img.image.clickable { width: 100%; height: 112px; object-fit: cover; display: block; }
    button { position: relative; display: inline-flex; align-items: center; gap: 6px; padding: 8px 14px; background: #2d2d35; color: #fff; border: 1px solid #555; border-radius: 10px; cursor: pointer; min-height: 36px; min-width: 44px; }
    .mat-focus-indicator, .mat-mdc-button-touch-target { position: absolute; inset: 0; pointer-events: none; }
    .cdk-overlay-container { position: fixed; inset: 0; pointer-events: none; z-index: 9999; }
    .cdk-overlay-backdrop.cdk-overlay-backdrop-showing { position: fixed; inset: 0; pointer-events: auto; background: rgba(0,0,0,0.3); }
    .cdk-overlay-pane { position: fixed; left: 960px; top: 68px; pointer-events: auto; background: #23232c; border: 1px solid #555; border-radius: 12px; padding: 10px; min-width: 180px; }
    flow-menu-item button { width: 100%; justify-content: space-between; margin-top: 6px; }
  </style>
</head>
<body>
  <aisandbox-root>
    <flow-project-shell>
      <main class="aisandbox-content"></main>
    </flow-project-shell>
  </aisandbox-root>
  <div class="cdk-overlay-container"></div>

  <script>
    window.__fullPageReloadCount = (window.__fullPageReloadCount || 0) + 1;
    window.__downloadClicks = [];
    window.__historyUnheld = false;

    const ITEMS = [
      { wfId: 'b92bfe17-1111-2222-3333-444455556666', mediaId: 'm-kitchen-22', title: 'Kitchen_022.jpg', aiEdited: true },
      { wfId: 'c1a2b3d4-1111-2222-3333-444455556666', mediaId: 'm-bedroom-04', title: 'Bedroom_004.jpg', aiEdited: true },
      { wfId: 'd2e3f4a5-1111-2222-3333-444455556666', mediaId: 'm-exterior-01', title: 'Exterior_001.jpg', aiEdited: true },
      { wfId: 'e3f4a5b6-1111-2222-3333-444455556666', mediaId: 'm-dining-19', title: 'Dining_Area_019.jpg', aiEdited: true },
      { wfId: '99998888-1111-2222-3333-444455556666', mediaId: 'm-family-05', title: 'Family_005.jpg', aiEdited: false },
      { wfId: 'f4a5b6c7-1111-2222-3333-444455556666', mediaId: 'm-recreation-06', title: 'Recreation_006.jpg', aiEdited: true }
    ];

    const mainEl = document.querySelector('main.aisandbox-content');
    const overlayRoot = document.querySelector('.cdk-overlay-container');

    function closeMenu() {
      overlayRoot.innerHTML = '';
    }

    function openDownloadMenu(item) {
      closeMenu();
      const bd = document.createElement('div');
      bd.className = 'cdk-overlay-backdrop cdk-overlay-backdrop-showing';
      bd.onclick = () => closeMenu();
      const pane = document.createElement('div');
      pane.className = 'cdk-overlay-pane';
      const menu = document.createElement('div');
      menu.className = 'mat-mdc-menu-panel';
      menu.setAttribute('role', 'menu');

      for (const res of ['1K', '2K', '4K']) {
        const mi = document.createElement('flow-menu-item');
        const btn = document.createElement('button');
        btn.setAttribute('mat-menu-item', '');
        btn.setAttribute('role', 'menuitem');
        btn.className = 'mat-mdc-menu-item flow-internal-menu-item';
        btn.innerHTML = '<span class="label">' + res + '</span><span class="caption">' + (res === '2K' ? 'Khuyen dung' : 'Tieu chuan') + '</span>';
        btn.onclick = (e) => {
          e.stopPropagation();
          closeMenu();
          window.__downloadClicks.push({ title: item.title, wfId: item.wfId, resolution: res, ts: Date.now() });
          const wfPrefix = item.wfId.slice(0, 8);
          setTimeout(async () => {
            try {
              const dlUrl = 'https://flow.google.com/flow-dl/' + encodeURIComponent(item.wfId) + '/' + encodeURIComponent(item.title + '_' + wfPrefix + '.jpg');
              const resp = await fetch(dlUrl);
              const blob = await resp.blob();
              const objUrl = URL.createObjectURL(blob);
              const a = document.createElement('a');
              a.href = objUrl;
              a.download = item.title + '_' + wfPrefix + '.jpg';
              document.body.appendChild(a);
              a.click();
              a.remove();
            } catch (err) {
              console.error('Mock download fetch error:', err);
            }
          }, 2500);
        };
        mi.appendChild(btn);
        menu.appendChild(mi);
      }

      pane.appendChild(menu);
      overlayRoot.appendChild(bd);
      overlayRoot.appendChild(pane);
    }

    function renderRoute() {
      closeMenu();
      const url = location.pathname;
      const editMatch = url.match(/\\/project\\/([^/]+)\\/edit\\/([^/?#]+)/);
      if (!editMatch) {
        const grid = document.createElement('div');
        grid.className = 'grid';
        for (const item of ITEMS) {
          const tile = document.createElement('flow-tile-container');
          tile.setAttribute('data-item-wf', item.wfId);
          const img = document.createElement('img');
          img.className = 'image clickable';
          img.setAttribute('data-media-id', item.mediaId);
          img.alt = item.title;
          img.src = 'https://flow.google.com/asb/' + item.mediaId + '=s400-rw';
          const cap = document.createElement('div');
          cap.textContent = item.title;
          tile.appendChild(img);
          tile.appendChild(cap);
          tile.onclick = () => {
            history.pushState({}, '', '/project/p2/edit/' + item.wfId);
            renderRoute();
          };
          grid.appendChild(tile);
        }
        mainEl.innerHTML = '';
        mainEl.appendChild(grid);
        return;
      }

      const wfId = editMatch[2];
      const item = ITEMS.find((x) => x.wfId === wfId) || ITEMS[0];
      const editorPage = document.createElement('flow-editor-page');

      const header = document.createElement('flow-navigation-header');
      const left = document.createElement('div');
      left.className = 'header-left';
      const backBtn = document.createElement('button');
      backBtn.className = 'back-button';
      backBtn.setAttribute('aria-label', 'Quay lai');
      backBtn.innerHTML = '<mat-icon class="google-symbols">arrow_back</mat-icon><span class="mat-focus-indicator"></span>';
      backBtn.onclick = () => {
        history.pushState({}, '', '/project/p2');
        renderRoute();
      };
      const titleEl = document.createElement('span');
      titleEl.className = 'header-title-heading';
      titleEl.textContent = item.title;
      left.appendChild(backBtn);
      left.appendChild(titleEl);

      const right = document.createElement('div');
      right.className = 'header-right-container';

      const histToggle = document.createElement('button');
      histToggle.setAttribute('aria-label', 'Hiện/ẩn nhật ký');
      histToggle.innerHTML = '<mat-icon class="google-symbols">history</mat-icon><span>Nhat ky</span>';
      histToggle.onclick = () => {
        const panel = editorPage.querySelector('flow-editor-history-panel');
        if (panel) {
          panel.classList.toggle('hidden');
          const imgs = panel.querySelectorAll('img[data-pending-src]');
          for (const im of imgs) {
            im.setAttribute('src', im.getAttribute('data-pending-src'));
            im.removeAttribute('data-pending-src');
          }
        }
      };

      const dlBtn = document.createElement('button');
      dlBtn.setAttribute('aria-label', 'Tải xuống');
      dlBtn.innerHTML = '<mat-icon class="google-symbols">download</mat-icon><span>Tải xuống</span><span class="mat-focus-indicator"></span>';
      dlBtn.onclick = (e) => {
        e.stopPropagation();
        openDownloadMenu(item);
      };
      right.appendChild(histToggle);
      right.appendChild(dlBtn);
      header.appendChild(left);
      header.appendChild(right);

      const layout = document.createElement('div');
      layout.className = 'editor-layout';

      // IMPORTANT: ONLY <canvas class="canvas"> inside flow-image-editor (NO img.read-only-image!)
      const stage = document.createElement('flow-image-editor');
      const canvas = document.createElement('canvas');
      canvas.className = 'canvas';
      canvas.width = 760;
      canvas.height = 428;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#3b4a62';
      ctx.fillRect(0, 0, 760, 428);
      ctx.fillStyle = '#f8fafc';
      ctx.font = '22px sans-serif';
      ctx.fillText(item.title, 28, 54);
      stage.appendChild(canvas);

      const histPanel = document.createElement('flow-editor-history-panel');
      if (window.__startHistoryHidden) {
        histPanel.classList.add('hidden');
      }

      const step0 = document.createElement('flow-editor-history-step-image');
      const img0 = document.createElement('img');
      img0.className = 'image clickable';
      img0.setAttribute('data-media-id', item.mediaId);
      img0.src = 'https://flow.google.com/asb/' + item.mediaId + '=s800-rw';
      step0.appendChild(img0);
      histPanel.appendChild(step0);

      if (item.aiEdited) {
        const step1 = document.createElement('flow-editor-history-step-image');
        const promptMeta = document.createElement('flow-expandable-prompt');
        promptMeta.textContent = 'Minimalist architectural lighting upgrade';
        const img1 = document.createElement('img');
        img1.className = 'image clickable';
        img1.setAttribute('data-media-id', item.mediaId + '-ai');
        const fullSrc = 'https://flow.google.com/asb/' + item.mediaId + '_ai=s1600-rw';
        if (window.__startHistoryHidden) {
          // Simulate Angular withholding src while history panel is hidden
          img1.setAttribute('data-pending-src', fullSrc);
        } else {
          img1.src = fullSrc;
        }
        step1.appendChild(promptMeta);
        step1.appendChild(img1);
        histPanel.appendChild(step1);
      }

      layout.appendChild(stage);
      layout.appendChild(histPanel);
      editorPage.appendChild(header);
      editorPage.appendChild(layout);
      mainEl.innerHTML = '';
      mainEl.appendChild(editorPage);
    }

    window.addEventListener('popstate', renderRoute);
    renderRoute();
  </script>
</body>
</html>`;
}

function buildMockGoogleFlowService(tmpRoot: string, page: any, browser: Browser) {
  const { GoogleFlowService } = require(
    path.join(BACKEND_DIR, 'dist/google-flow/google-flow.service.js'),
  );
  const { FlowNavigationSubservice } = require(
    path.join(BACKEND_DIR, 'dist/google-flow/subservices/flow-navigation.subservice.js'),
  );
  const { FlowPromptRunnerSubservice } = require(
    path.join(BACKEND_DIR, 'dist/google-flow/subservices/flow-prompt-runner.subservice.js'),
  );
  const { FlowUpscaleDownloaderSubservice } = require(
    path.join(BACKEND_DIR, 'dist/google-flow/subservices/flow-upscale-downloader.subservice.js'),
  );
  const { PromptLibraryService } = require(
    path.join(BACKEND_DIR, 'dist/google-flow/prompt-library.service.js'),
  );

  const flowNav = new FlowNavigationSubservice();
  const flowPrompt = new FlowPromptRunnerSubservice(flowNav);
  const flowUpscale = new FlowUpscaleDownloaderSubservice(flowNav);
  const promptLibrary = new PromptLibraryService(
    path.join(tmpRoot, `lib-${Date.now()}.json`),
  );

  const capturedLogs: Array<{ level: string; message: string }> = [];
  const gatewayMock = {
    registerStateProvider: () => {},
    registerFallbackReplyHandler: () => {},
    registerSetModeHandler: () => {},
    emitCdp: () => {},
    emitLog: (entry: any) => {
      capturedLogs.push({ level: entry.level, message: entry.message });
    },
    emitTask1: () => {},
    emitTask2: () => {},
    emitFallbackRecords: () => {},
    emitAskResolutionFallback: () => {},
    emitComplete: () => {},
  };
  const fallbackStoreMock = {
    getAll: () => [],
    clearAll: () => [],
    upsertFallbackRecord: () => {},
  };
  const chrome9222Mock = {
    getActiveCdpUrl: () => 'http://127.0.0.1:19222',
    resolvePreferredTarget: async () => null,
  };

  const svc = new GoogleFlowService(
    gatewayMock,
    fallbackStoreMock,
    chrome9222Mock,
    flowNav,
    flowPrompt,
    flowUpscale,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    promptLibrary,
  );
  const safeBrowserHandle = {
    contexts: () => browser.contexts(),
    isConnected: () => browser.isConnected(),
    close: async () => {},
    disconnect: async () => {},
  } as unknown as Browser;
  (svc as any).connectToFlowPage = async () => ({
    browser: safeBrowserHandle,
    page,
  });
  return { svc, flowUpscale, capturedLogs };
}

async function setupRouteMock(
  page: any,
  thumbBuffer: Buffer,
  masterBuffer: Buffer,
): Promise<void> {
  const spaHtml = createTask2DesktopCanvasSpaHtml();
  await page.route('https://flow.google.com/**', async (route: any) => {
    const reqUrl = route.request().url();
    if (reqUrl.includes('/flow-dl/')) {
      const lastSeg = decodeURIComponent(reqUrl.split('/').pop() || 'download.jpg');
      await route.fulfill({
        status: 200,
        contentType: 'image/jpeg',
        headers: {
          'Content-Disposition': `attachment; filename="${lastSeg}"`,
        },
        body: masterBuffer,
      });
      return;
    }
    if (reqUrl.includes('/asb/')) {
      await route.fulfill({
        status: 200,
        contentType: 'image/jpeg',
        body: reqUrl.includes('=s0') ? masterBuffer : thumbBuffer,
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: spaHtml,
    });
  });
}

async function tier2Task2FastContinueAndHiddenFallback(
  tmpRoot: string,
  thumbBuffer: Buffer,
  masterBuffer: Buffer,
): Promise<void> {
  console.log('\n=== TIER 2A: TASK 2 fast_continue (Luồng ngầm: 3) ON DESKTOP <canvas> (1320x860) ===');
  const chromeExe = findChromeExecutable();
  const browser = await chromium.launch({
    executablePath: chromeExe,
    headless: true,
    args: ['--window-size=1320,860'],
  });

  try {
    const context = await browser.newContext({
      viewport: { width: 1320, height: 860 },
      acceptDownloads: true,
    });
    const page = await context.newPage();
    await setupRouteMock(page, thumbBuffer, masterBuffer);

    await page.goto('https://flow.google.com/project/p2', {
      waitUntil: 'domcontentloaded',
    });

    const saveDir = path.join(tmpRoot, 'task2_out');
    fs.mkdirSync(saveDir, { recursive: true });
    const { svc, flowUpscale, capturedLogs } = buildMockGoogleFlowService(
      tmpRoot,
      page,
      browser,
    );

    await svc.startTask2({
      cdpUrl: 'http://127.0.0.1:19222',
      resolution: '2K',
      onlyAiGenerated: true,
      saveDirectory: saveDir,
      delayMs: 250,
      maxConcurrent: 3,
      downloadMode: 'fast_continue',
      smartBoundaryStop: false,
    });

    const deadline = Date.now() + 60000;
    while (svc.getState().task2.status === 'running' && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 150));
    }

    const st = svc.getState();
    assert.strictEqual(st.task2.status, 'completed', `Expected completed, got ${st.task2.status}`);
    assert.strictEqual(st.task2.savedCount, 5, `Expected savedCount=5, got ${st.task2.savedCount}`);
    assert.strictEqual(st.task2.skipped, 1, `Expected skipped=1 (Family_005.jpg), got ${st.task2.skipped}`);
    assert.strictEqual(st.task2.failed, 0, `Expected failed=0, got ${st.task2.failed}`);

    const expectedCleanFiles = [
      'Kitchen_022.jpg',
      'Bedroom_004.jpg',
      'Exterior_001.jpg',
      'Dining_Area_019.jpg',
      'Recreation_006.jpg',
    ];
    for (const f of expectedCleanFiles) {
      const fp = path.join(saveDir, f);
      assert.ok(fs.existsSync(fp), `Missing clean file ${fp}`);
      const meta = await sharp(fp).metadata();
      assert.strictEqual(meta.width, 2720, `Expected 2720px width for ${f}, got ${meta.width}`);
      assert.strictEqual(meta.height, 1530, `Expected 1530px height for ${f}, got ${meta.height}`);
    }
    assert.ok(
      !fs.existsSync(path.join(saveDir, 'Family_005.jpg')),
      'Original unedited Family_005.jpg must be skipped',
    );
    const badErr = capturedLogs.find((l) =>
      l.message.includes('Không tìm thấy URL img.read-only-image'),
    );
    assert.strictEqual(badErr, undefined, `Unexpected legacy read-only-image error: ${badErr?.message}`);
    const dlClicks = await page.evaluate(() => (window as any).__downloadClicks || []);
    assert.strictEqual(dlClicks.length, 5, `Expected 5 UI 2K download clicks, got ${dlClicks.length}`);
    const savedLogs = capturedLogs.filter((l) => l.message.includes('Đã lưu 2K về máy:'));
    assert.strictEqual(savedLogs.length, 5, `Expected 5 saved logs, got ${savedLogs.length}`);
    for (const sl of savedLogs) {
      assert.ok(
        sl.message.includes('cdp_download') || sl.message.includes('chrome_watcher'),
        `Expected async cdp_download/chrome_watcher harvest in Tier 2A, got: ${sl.message}`,
      );
    }
    console.log('PASS Tier 2A: saved=5/5 via async Chrome download (2720x1530 clean filenames), skipped=1 (Family_005.jpg), failed=0, 0 read-only-image errors');

    console.log('\n=== TIER 2B: HIDDEN HISTORY PANEL direct_s0_fetch ON DESKTOP <canvas> ===');
    await page.evaluate(() => {
      (window as any).__startHistoryHidden = true;
    });
    await page.goto(
      'https://flow.google.com/project/p2/edit/b92bfe17-1111-2222-3333-444455556666',
      { waitUntil: 'domcontentloaded' },
    );
    const fallbackOutDir = path.join(tmpRoot, 'task2_hidden_fallback');
    fs.mkdirSync(fallbackOutDir, { recursive: true });
    const fbRes = await flowUpscale.downloadCurrentEditorImageMultiLayer(page, {
      originalFileName: 'Kitchen_022.jpg',
      saveDirectory: fallbackOutDir,
      targetResolution: '2K',
      skipUiClickForFallbackTest: true,
    });
    assert.strictEqual(fbRes.ok, true, `Expected fallback ok, got ${fbRes.reason}`);
    assert.strictEqual(fbRes.layerUsed, 'direct_s0_fetch');
    assert.strictEqual(fbRes.width, 2720);
    assert.strictEqual(fbRes.height, 1530);
    assert.ok(fs.existsSync(path.join(fallbackOutDir, 'Kitchen_022.jpg')));
    console.log('PASS Tier 2B: .hidden flow-editor-history-panel auto-expanded -> =s0 -> saved Kitchen_022.jpg (2720x1530) via direct_s0_fetch');
  } finally {
    await browser.close().catch(() => {});
  }
}

async function tier3HarvestChromeDownloads(
  tmpRoot: string,
  masterBuffer: Buffer,
  small2KBuffer: Buffer,
): Promise<void> {
  console.log('\n=== TIER 3: HARVEST & MATCH R&F_Princess FOLDER TREE + DEDUP ===');
  const mockDownloads = path.join(tmpRoot, 'mock_downloads');
  const mockRoot = path.join(tmpRoot, 'R&F_Princess');
  const mockOut = path.join(tmpRoot, 'harvest_out');
  fs.mkdirSync(mockDownloads, { recursive: true });
  fs.mkdirSync(path.join(mockRoot, '02_Rooms', 'Kitchen'), { recursive: true });
  fs.mkdirSync(path.join(mockRoot, '02_Rooms', 'Dining_Area'), { recursive: true });
  fs.mkdirSync(path.join(mockRoot, '07_Public_Areas'), { recursive: true });

  // Original files inside project folders (placeholders)
  fs.writeFileSync(path.join(mockRoot, '02_Rooms', 'Kitchen', 'Kitchen_022.jpg'), small2KBuffer);
  fs.writeFileSync(path.join(mockRoot, '02_Rooms', 'Dining_Area', 'Dining_Area_019.jpg'), small2KBuffer);
  fs.writeFileSync(path.join(mockRoot, '07_Public_Areas', 'Outdoor_Areas_Public_Areas_036.jpg'), small2KBuffer);

  // Downloaded *_<8Hex>.jpg files (with 1 older/smaller duplicate of Kitchen_022.jpg)
  const dupOldPath = path.join(mockDownloads, 'Kitchen_022.jpg_00001111.jpg');
  const newKitchenPath = path.join(mockDownloads, 'Kitchen_022.jpg_b92bfe17.jpg');
  const diningPath = path.join(mockDownloads, 'Dining_Area_019.jpg_a1b2c3d4.jpg');
  const publicPath = path.join(mockDownloads, 'Outdoor_Areas_Public_Areas_036.jpg_99887766.jpg');

  fs.writeFileSync(dupOldPath, small2KBuffer);
  const oldTime = new Date(Date.now() - 120000);
  fs.utimesSync(dupOldPath, oldTime, oldTime);

  fs.writeFileSync(newKitchenPath, masterBuffer);
  fs.writeFileSync(diningPath, masterBuffer);
  fs.writeFileSync(publicPath, masterBuffer);

  const { GoogleFlowService } = require(
    path.join(BACKEND_DIR, 'dist/google-flow/google-flow.service.js'),
  );
  const { FlowNavigationSubservice } = require(
    path.join(BACKEND_DIR, 'dist/google-flow/subservices/flow-navigation.subservice.js'),
  );
  const { FlowPromptRunnerSubservice } = require(
    path.join(BACKEND_DIR, 'dist/google-flow/subservices/flow-prompt-runner.subservice.js'),
  );
  const { FlowUpscaleDownloaderSubservice } = require(
    path.join(BACKEND_DIR, 'dist/google-flow/subservices/flow-upscale-downloader.subservice.js'),
  );
  const flowNav = new FlowNavigationSubservice();
  const svc = new GoogleFlowService(
    {
      registerStateProvider: () => {},
      registerFallbackReplyHandler: () => {},
      registerSetModeHandler: () => {},
      emitCdp: () => {},
      emitLog: () => {},
      emitTask1: () => {},
      emitTask2: () => {},
      emitFallbackRecords: () => {},
      emitAskResolutionFallback: () => {},
      emitComplete: () => {},
    },
    { getAll: () => [], clearAll: () => [], upsertFallbackRecord: () => {} },
    { getActiveCdpUrl: () => 'http://127.0.0.1:19222', resolvePreferredTarget: async () => null },
    flowNav,
    new FlowPromptRunnerSubservice(flowNav),
    new FlowUpscaleDownloaderSubservice(flowNav),
  );

  const pendingInfo = await svc.getPendingChromeDownloadsCount([mockDownloads]);
  const mockPending = pendingInfo.files.filter(
    (f: any) => path.resolve(f.sourceDir) === path.resolve(mockDownloads),
  );
  assert.strictEqual(
    mockPending.length,
    4,
    `Expected 4 raw files in mockDownloads before dedup, got ${mockPending.length}`,
  );
  const uniqueNormNames = new Set(mockPending.map((f: any) => f.normalizedName));
  assert.strictEqual(
    uniqueNormNames.size,
    3,
    `Expected 3 unique normalized names in mockDownloads, got ${uniqueNormNames.size}`,
  );

  const res = await svc.harvestChromeDownloads({
    targetRootFolderPath: mockRoot,
    sourceDirs: [mockDownloads],
    outputDir: mockOut,
    moveFiles: true,
  });

  assert.strictEqual(res.ok, true, `Expected res.ok=true, got ${res.ok}`);
  assert.strictEqual(res.harvestedCount, 3, `Expected harvestedCount=3, got ${res.harvestedCount}`);
  assert.strictEqual(res.deduplicatedRemovedCount, 1, `Expected deduplicatedRemovedCount=1, got ${res.deduplicatedRemovedCount}`);
  assert.strictEqual(res.matchedByExactName, 3, `Expected matchedByExactName=3, got ${res.matchedByExactName}`);
  assert.strictEqual(res.items.length, 3, `Expected items.length=3, got ${res.items.length}`);

  const out1 = path.join(mockOut, '02_Rooms', 'Kitchen', 'Kitchen_022.jpg');
  const out2 = path.join(mockOut, '02_Rooms', 'Dining_Area', 'Dining_Area_019.jpg');
  const out3 = path.join(mockOut, '07_Public_Areas', 'Outdoor_Areas_Public_Areas_036.jpg');
  for (const outPath of [out1, out2, out3]) {
    assert.ok(fs.existsSync(outPath), `Missing harvested output ${outPath}`);
    const meta = await sharp(outPath).metadata();
    assert.strictEqual(meta.width, 2720);
    assert.strictEqual(meta.height, 1530);
  }
  assert.strictEqual(fs.readdirSync(mockDownloads).length, 0, 'Expected all source *_8Hex.jpg files unlinked after harvest moveFiles=true');
  console.log('PASS Tier 3: harvested=3/3 into exact folder tree (02_Rooms/Kitchen, 02_Rooms/Dining_Area, 07_Public_Areas), dedupRemoved=1, source cleaned');
}

async function main(): Promise<void> {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-verify-task2-harvest-'));
  try {
    await tier1BuildAndZeroEmoji();

    const thumbBuffer = await sharp({
      create: {
        width: 640,
        height: 360,
        channels: 3,
        background: { r: 70, g: 90, b: 120 },
      },
    })
      .jpeg({ quality: 80 })
      .toBuffer();

    const masterBuffer = await sharp({
      create: {
        width: 2720,
        height: 1530,
        channels: 3,
        background: { r: 44, g: 82, b: 118 },
      },
    })
      .jpeg({ quality: 92 })
      .toBuffer();

    const small2KBuffer = await sharp({
      create: {
        width: 2048,
        height: 1152,
        channels: 3,
        background: { r: 90, g: 75, b: 60 },
      },
    })
      .jpeg({ quality: 82 })
      .toBuffer();

    await tier2Task2FastContinueAndHiddenFallback(tmpRoot, thumbBuffer, masterBuffer);
    await tier3HarvestChromeDownloads(tmpRoot, masterBuffer, small2KBuffer);

    console.log('\nALL 3 VERIFICATION TIERS PASSED 100%.');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('\nVERIFICATION FAILED:', err);
  process.exit(1);
});
