import * as assert from 'assert';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { chromium, Browser } from 'playwright-core';
import { Server as SocketIOServer } from 'socket.io';
import sharp from 'sharp';
import { ensureBanana3SettingsConfigured } from '../src/google-flow/flow-popover.utils';
import { ROOM_PROMPT_PRESETS } from '../src/google-flow/nano-banana-prompts';
import { FlowNavigationSubservice } from '../src/google-flow/subservices/flow-navigation.subservice';
import { FlowPromptRunnerSubservice } from '../src/google-flow/subservices/flow-prompt-runner.subservice';
import { FlowUpscaleDownloaderSubservice } from '../src/google-flow/subservices/flow-upscale-downloader.subservice';

const WORKSPACE_ROOT = path.resolve(__dirname, '..', '..');

const AUDITED_FILES = [
  'backend/src/selectors/google-flow.selectors.ts',
  'backend/src/google-flow/flow-popover.utils.ts',
  'backend/src/google-flow/subservices/flow-navigation.subservice.ts',
  'backend/src/google-flow/subservices/flow-prompt-runner.subservice.ts',
  'backend/src/google-flow/subservices/flow-upscale-downloader.subservice.ts',
  'backend/src/google-flow/google-flow.service.ts',
  'backend/src/google-flow/multi-folder-ultra.service.ts',
  'backend/scripts/verify-flow-prompt-and-dedup.ts',
  'frontend/src/config/bentoUiMasterConfig.ts',
  'frontend/src/App.tsx',
  'frontend/src/components/common/FolderDualActionBar.tsx',
  'frontend/src/components/GalleryPreview.tsx',
  'frontend/src/components/SceneClassifier.tsx',
  'frontend/src/components/GoogleFlowAutomation.tsx',
  'frontend/src/components/AgodaPhotoSorter.tsx',
];

function findChromeExecutable(): string {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    path.join(
      process.env.LOCALAPPDATA || '',
      'Google\\Chrome\\Application\\chrome.exe',
    ),
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ].filter(Boolean) as string[];

  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error('Khong tim thay Chrome/Edge tren may.');
}

function logBanner(title: string): void {
  console.log('\n============================================================');
  console.log(title);
  console.log('============================================================');
}

function buildDesktopMockHtml(): string {
  return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <title>Google Flow Desktop 1320x860 Mock</title>
  <style>
    * { box-sizing: border-box; font-family: Arial, sans-serif; }
    body { margin: 0; background: #101216; color: #f8fafc; }
    .hidden { display: none !important; }
    .skip-to-content-link { position: fixed; top: -100px; left: 0; opacity: 0; }
    flow-navigation-header {
      display: flex; align-items: center; justify-content: space-between;
      height: 60px; padding: 0 18px; border-bottom: 1px solid #272a33; background: #16181d;
    }
    .header-left, .header-right-container { display: flex; align-items: center; gap: 12px; }
    .header-title-heading { font-size: 16px; font-weight: 700; }
    flow-editor-page { display: block; min-height: calc(100vh - 60px); }
    .workspace-grid { display: flex; min-height: calc(100vh - 60px); }
    .canvas-col { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; padding: 24px; gap: 16px; }
    .image-container { position: relative; display: flex; flex-direction: column; align-items: center; gap: 12px; }
    flow-image-editor img.read-only-image { max-width: 720px; width: 100%; height: auto; border-radius: 12px; display: block; }
    .crop-actions { display: flex; gap: 10px; align-items: center; }
    .seg-badge { position: absolute; bottom: 56px; left: 12px; background: rgba(15,23,42,0.85); color: #e2e8f0; padding: 4px 10px; border-radius: 999px; font-size: 12px; }
    flow-stage-edit-image-prompt-box { width: 100%; max-width: 740px; background: #1c1f26; border: 1px solid #334155; border-radius: 16px; padding: 14px; }
    .ProseMirror { min-height: 54px; padding: 10px; border-radius: 10px; border: 1px solid #475569; background: #0f172a; color: #fff; outline: none; }
    .ProseMirror p { margin: 0; }
    .prompt-footer { display: flex; align-items: center; justify-content: space-between; margin-top: 10px; gap: 10px; }
    flow-editor-history-panel { width: 220px; border-left: 1px solid #272a33; padding: 12px; display: flex; flex-direction: column; gap: 10px; }
    flow-editor-history-step-image { border: 2px solid #334155; border-radius: 8px; padding: 4px; background: #1e293b; }
    flow-editor-history-step-image.selected { border-color: #6366f1; }
    flow-editor-history-step-image img { width: 100%; height: 80px; object-fit: cover; display: block; }
    button { cursor: pointer; border-radius: 10px; border: 1px solid #475569; background: #262933; color: #f8fafc; padding: 8px 14px; font-weight: 600; display: inline-flex; align-items: center; gap: 6px; }
    button.primary { background: #4f46e5; border-color: #4f46e5; }
    button[disabled], button.mat-mdc-button-disabled { opacity: 0.4; cursor: not-allowed; }
    .cdk-overlay-container { position: fixed; inset: 0; pointer-events: none; z-index: 9999; }
    .settings-content-overlay, .mat-mdc-menu-panel {
      pointer-events: auto; position: fixed; top: 140px; right: 260px;
      background: #1f2430; border: 1px solid #475569; border-radius: 14px; padding: 14px; min-width: 280px;
      display: flex; flex-direction: column; gap: 10px; z-index: 10005;
    }
    .flow-model-picker-panel { top: 190px; right: 270px; z-index: 10015; }
    .aspect-ratio-menu-panel { top: 220px; right: 270px; z-index: 10025; }
    .download-res-menu { top: 68px; right: 24px; z-index: 10030; }
    .flow-toggle-active, [aria-pressed="true"], [aria-checked="true"] { background: #4f46e5 !important; }
    .project-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 16px; padding: 24px; }
    flow-tile-container { display: block; border: 1px solid #334155; border-radius: 12px; padding: 10px; background: #1e2028; cursor: pointer; }
    flow-tile-container img { width: 100%; height: 140px; object-fit: cover; border-radius: 8px; }
  </style>
</head>
<body>
<aisandbox-root>
  <a href="#main-content" class="skip-to-content-link">Skip to main content</a>
  <flow-project-shell>
    <flow-navigation-header>
      <div class="header-left">
        <button type="button" class="back-button" aria-label="Quay lại dự án">
          <mat-icon class="google-symbols">arrow_back</mat-icon>
          <span class="mdc-button__label">Quay lại</span>
        </button>
        <div class="editable-text-sizer header-title-heading">Kitchen_134.jpg</div>
      </div>
      <div class="header-right-container">
        <button type="button" id="headerDoneBtn" aria-label="Đã chỉnh sửa xong">
          <mat-icon class="google-symbols">check</mat-icon>
          <span class="mdc-button__label">Xong</span>
        </button>
        <button type="button" id="headerDownloadBtn" aria-label="Tải xuống">
          <mat-icon class="google-symbols">download</mat-icon>
          <span class="mdc-button__label">Tải xuống</span>
        </button>
      </div>
    </flow-navigation-header>

    <div id="gridView" class="project-grid hidden"></div>

    <flow-editor-page id="editorPage" class="">
      <div class="workspace-grid">
        <div class="canvas-col">
          <div class="image-container">
            <flow-image-editor>
              <img id="mainEditorImg" class="read-only-image" src="/asb/src-portrait=s0" alt="Canvas" />
            </flow-image-editor>
            <div id="segBadge" class="seg-badge">Đang tìm phân đoạn</div>
            <div id="viewModeActions" class="crop-actions">
              <button type="button" id="enterEditModeBtn">
                <mat-icon class="google-symbols">edit</mat-icon>
                <span class="mdc-button__label">Chỉnh sửa</span>
              </button>
              <button type="button" id="animateBtn">
                <mat-icon class="google-symbols">movie</mat-icon>
                <span class="mdc-button__label">Tạo ảnh động</span>
              </button>
            </div>
          </div>

          <!-- NOT mounted initially on desktop /edit/ just like real flow.google.com -->
          <div id="promptBoxMountPoint"></div>
        </div>

        <flow-editor-history-panel aria-label="Nhật ký">
          <div style="font-size:12px; color:#94a3b8; font-weight:700;">Nhật ký chỉnh sửa</div>
          <div id="historyStepsContainer" style="display:flex; flex-direction:column; gap:8px;">
            <flow-editor-history-step-image data-step="0" style="aspect-ratio: 3/4;">
              <img src="/asb/src-portrait=s0" alt="Original" />
            </flow-editor-history-step-image>
          </div>
        </flow-editor-history-panel>
      </div>
    </flow-editor-page>
  </flow-project-shell>
  <div class="cdk-overlay-container" id="overlayContainer"></div>
</aisandbox-root>

<script>
(function () {
  var BANANA_GLYPH = String.fromCodePoint(0x1F34C);
  var state = {
    model: 'Nano Banana Pro',
    aspect: 'Gốc',
    resolution: '1K',
    thinking: 'Thấp',
    segmentationReady: false,
    stepCount: 1,
    hasTrustedInput: false,
    editedIds: {},
    gridOrder: [
      { id: 'media-134', file: 'Kitchen_134.jpg' },
      { id: 'media-135', file: 'Bedroom_135.jpg' }
    ]
  };

  setTimeout(function () {
    state.segmentationReady = true;
    var badge = document.getElementById('segBadge');
    if (badge) badge.classList.add('hidden');
  }, 600);

  function renderGrid() {
    var gv = document.getElementById('gridView');
    gv.innerHTML = '';
    var ordered = state.gridOrder.slice().sort(function (a, b) {
      return (state.editedIds[b.id] ? 1 : 0) - (state.editedIds[a.id] ? 1 : 0);
    });
    ordered.forEach(function (it) {
      var tile = document.createElement('flow-tile-container');
      tile.setAttribute('data-media-id', it.id);
      tile.innerHTML = '<flow-image-tile><img data-media-id="' + it.id + '" src="/asb/src-portrait=s0" alt="' + it.file + '" /><div>' + it.file + '</div></flow-image-tile>';
      tile.addEventListener('click', function () {
        window.history.pushState({}, '', '/project/proj-desk-01/edit/' + it.id);
        syncRoute();
      });
      gv.appendChild(tile);
    });
  }

  function updateSummary() {
    var el = document.getElementById('settingsSummaryLabel');
    if (!el) return;
    el.textContent = BANANA_GLYPH + ' ' + state.model + ' | ' + state.aspect + ' | ' + state.resolution + ' | ' + state.thinking;
  }

  function mountPromptBox() {
    var mount = document.getElementById('promptBoxMountPoint');
    if (!mount || mount.querySelector('flow-stage-edit-image-prompt-box')) return;
    mount.innerHTML =
      '<flow-stage-edit-image-prompt-box>' +
      '<flow-base-prompt-box>' +
      '<flow-rich-text-editor><div class="prosemirror-editor">' +
      '<div id="proseMirrorInput" class="ProseMirror" contenteditable="true" role="textbox" aria-label="Bạn muốn thay đổi điều gì?"><p><br></p></div>' +
      '</div></flow-rich-text-editor>' +
      '<div class="prompt-footer">' +
      '<button type="button" class="settings-trigger-button" id="settingsTriggerBtn" aria-label="Điều kiện kích hoạt cài đặt">' +
      '<mat-icon class="google-symbols">tune</mat-icon><span class="settings-summary" id="settingsSummaryLabel"></span>' +
      '</button>' +
      '<flow-generate-icon-button>' +
      '<button type="button" id="generateBtn" class="generate-icon-button mat-mdc-button-disabled primary" disabled aria-label="Bắt đầu tạo">' +
      '<mat-icon class="google-symbols">arrow_forward</mat-icon>' +
      '</button></flow-generate-icon-button>' +
      '</div></flow-base-prompt-box></flow-stage-edit-image-prompt-box>';

    updateSummary();
    document.getElementById('settingsTriggerBtn').addEventListener('click', openSettingsPopover);

    var pm = document.getElementById('proseMirrorInput');
    var genBtn = document.getElementById('generateBtn');
    pm.addEventListener('beforeinput', function (ev) {
      if (ev.isTrusted) state.hasTrustedInput = true;
    });
    pm.addEventListener('input', function (ev) {
      if (ev.isTrusted) state.hasTrustedInput = true;
      var txt = (pm.innerText || '').trim();
      // Reject synthetic InputEvent & raw textContent assignment unless real trusted input occurred
      if (txt.length > 0 && state.hasTrustedInput) {
        genBtn.disabled = false;
        genBtn.classList.remove('mat-mdc-button-disabled');
      } else {
        genBtn.disabled = true;
        genBtn.classList.add('mat-mdc-button-disabled');
      }
    });

    genBtn.addEventListener('click', function () {
      if (genBtn.disabled) return;
      var mediaId = (window.location.pathname.match(/\\/edit\\/([^/?#]+)/i) || [])[1] || 'media-134';
      state.editedIds[mediaId] = true;
      var historyPanel = document.getElementById('historyStepsContainer');
      var pending = document.createElement('flow-pending-tile');
      pending.className = 'editor-pending-tile';
      pending.textContent = 'Đang tạo...';
      historyPanel.appendChild(pending);
      setTimeout(function () {
        pending.remove();
        state.stepCount += 1;
        var step = document.createElement('flow-editor-history-step-image');
        step.className = 'selected';
        step.setAttribute('data-step', String(state.stepCount - 1));
        step.setAttribute('style', 'aspect-ratio: 16/9;');
        step.innerHTML =
          '<flow-expandable-prompt>Done</flow-expandable-prompt>' +
          '<img src="/asb/mock-gen-134=s0" alt="Generated" />';
        historyPanel.appendChild(step);
        document.getElementById('mainEditorImg').src = '/asb/mock-gen-134=s0?v=' + Date.now();
      }, 280);
    });
  }

  document.getElementById('enterEditModeBtn').addEventListener('click', function () {
    // Absorb first click during first 600ms while segmentation runs to verify retry logic!
    if (!state.segmentationReady) return;
    document.getElementById('viewModeActions').classList.add('hidden');
    mountPromptBox();
  });

  function closeOverlays() {
    document.getElementById('overlayContainer').innerHTML = '';
  }

  function openAspectSubmenu(onDone) {
    var container = document.getElementById('overlayContainer');
    var panel = document.createElement('div');
    panel.className = 'aspect-ratio-menu-panel mat-mdc-menu-panel';
    panel.setAttribute('role', 'menu');
    ['Gốc', '16:9 Màn hình rộng', '3:2', '4:3', '9:16'].forEach(function (label) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mat-mdc-menu-item';
      btn.innerHTML = '<mat-icon class="google-symbols">' + (label === 'Gốc' ? 'crop_original' : 'crop_landscape') + '</mat-icon><span class="label">' + label + '</span>';
      btn.addEventListener('click', function () {
        state.aspect = label.startsWith('16:9') ? '16:9' : label;
        updateSummary();
        panel.remove();
        if (onDone) onDone();
      });
      panel.appendChild(btn);
    });
    container.appendChild(panel);
  }

  function openModelSubmenu(onDone) {
    var container = document.getElementById('overlayContainer');
    var panel = document.createElement('div');
    panel.className = 'flow-model-picker-panel mat-mdc-menu-panel';
    panel.setAttribute('role', 'menu');
    ['Nano Banana 3', 'Nano Banana 2.1', 'Nano Banana Pro'].forEach(function (m) {
      var item = document.createElement('flow-menu-item');
      item.className = 'mat-mdc-menu-item';
      item.innerHTML = '<span class="label">' + BANANA_GLYPH + ' ' + m + '</span>';
      item.addEventListener('click', function () {
        state.model = m;
        updateSummary();
        panel.remove();
        if (onDone) onDone();
      });
      panel.appendChild(item);
    });
    container.appendChild(panel);
  }

  function openSettingsPopover() {
    var container = document.getElementById('overlayContainer');
    container.innerHTML = '';
    var overlay = document.createElement('div');
    overlay.className = 'settings-content-overlay';

    function renderOverlay() {
      overlay.innerHTML = '';
      var modelRow = document.createElement('button');
      modelRow.type = 'button';
      modelRow.innerHTML = '<mat-icon class="google-symbols">arrow_drop_down</mat-icon><span>' + BANANA_GLYPH + ' ' + state.model + '</span>';
      modelRow.addEventListener('click', function () { openModelSubmenu(renderOverlay); });
      overlay.appendChild(modelRow);

      var resGroup = document.createElement('div');
      resGroup.className = 'flow-toggles';
      ['1K', '2K'].forEach(function (r) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'mat-button-toggle-button' + (state.resolution === r ? ' flow-toggle-active' : '');
        b.setAttribute('aria-pressed', state.resolution === r ? 'true' : 'false');
        b.textContent = r;
        b.addEventListener('click', function () { state.resolution = r; updateSummary(); renderOverlay(); });
        resGroup.appendChild(b);
      });
      overlay.appendChild(resGroup);

      var ratioRow = document.createElement('button');
      ratioRow.type = 'button';
      ratioRow.innerHTML = '<mat-icon class="google-symbols">crop_original</mat-icon><span>' + state.aspect + '</span>';
      ratioRow.addEventListener('click', function () { openAspectSubmenu(renderOverlay); });
      overlay.appendChild(ratioRow);

      var thinkGroup = document.createElement('div');
      thinkGroup.className = 'flow-toggles';
      ['Thấp', 'Trung bình', 'Cao'].forEach(function (t) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'mat-button-toggle-button' + (state.thinking === t ? ' flow-toggle-active' : '');
        b.setAttribute('aria-pressed', state.thinking === t ? 'true' : 'false');
        b.textContent = t;
        b.addEventListener('click', function () { state.thinking = t; updateSummary(); renderOverlay(); });
        thinkGroup.appendChild(b);
      });
      overlay.appendChild(thinkGroup);
    }

    renderOverlay();
    container.appendChild(overlay);
  }

  function triggerDownloadFile(resLabel) {
    var q = new URLSearchParams(window.location.search);
    var slowMs = Number(q.get('slow_dl') || 0);
    var lateMs = Number(q.get('late_dl') || 0);
    closeOverlays();

    if (lateMs > 0) {
      // Simulate stalled UI that suddenly downloads AFTER timeout -> must be blocked by CDP deny!
      setTimeout(function () {
        var a = document.createElement('a');
        a.href = '/download/mock-gen-134';
        a.download = 'Kitchen_134_LATE_DUP.jpg';
        document.body.appendChild(a);
        a.click();
        a.remove();
      }, lateMs);
      return;
    }

    var a = document.createElement('a');
    a.href = '/download/mock-gen-134?delay=' + slowMs + '&res=' + encodeURIComponent(resLabel);
    a.download = 'Kitchen_134.jpg';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  document.getElementById('headerDownloadBtn').addEventListener('click', function () {
    var container = document.getElementById('overlayContainer');
    container.innerHTML = '';
    var menu = document.createElement('div');
    menu.className = 'mat-mdc-menu-panel flow-menu-panel download-res-menu';
    ['2K (2720x1530)', '4K', '1K'].forEach(function (lbl) {
      var item = document.createElement('button');
      item.type = 'button';
      item.className = 'mat-mdc-menu-item';
      item.innerHTML = '<mat-icon class="google-symbols">download</mat-icon><span>' + lbl + '</span>';
      item.addEventListener('click', function () { triggerDownloadFile(lbl); });
      menu.appendChild(item);
    });
    container.appendChild(menu);
  });

  function syncRoute() {
    var path = window.location.pathname;
    var gv = document.getElementById('gridView');
    var ep = document.getElementById('editorPage');
    var titleEl = document.querySelector('.header-title-heading');
    if (/\\/edit\\//i.test(path)) {
      gv.classList.add('hidden');
      ep.classList.remove('hidden');
      var mediaId = (path.match(/\\/edit\\/([^/?#]+)/i) || [])[1] || 'media-134';
      var rec = state.gridOrder.find(function (x) { return x.id === mediaId; });
      titleEl.textContent = rec ? rec.file : 'Kitchen_134.jpg';
    } else {
      renderGrid();
      gv.classList.remove('hidden');
      ep.classList.add('hidden');
      titleEl.textContent = 'Project Desk 01';
    }
  }

  document.getElementById('headerDoneBtn').addEventListener('click', function () {
    window.history.pushState({}, '', '/project/proj-desk-01');
    syncRoute();
  });
  document.querySelector('.back-button').addEventListener('click', function () {
    window.history.pushState({}, '', '/project/proj-desk-01');
    syncRoute();
  });
  window.addEventListener('keydown', function (ev) { if (ev.key === 'Escape') closeOverlays(); });

  syncRoute();
})();
</script>
</body>
</html>`;
}

async function runTier1(): Promise<Record<string, unknown>> {
  logBanner('TIER 1: Build Artifacts & Zero-Emoji Scan');
  for (const rel of ['backend/dist/main.js', 'frontend/dist/index.html']) {
    assert.ok(fs.existsSync(path.join(WORKSPACE_ROOT, rel)), `Thieu build artifact: ${rel}`);
  }
  const emojiRe = /[\p{Extended_Pictographic}\u{2190}-\u{21FF}\u{2600}-\u{27BF}]/gu;
  for (const rel of AUDITED_FILES) {
    const content = fs.readFileSync(path.join(WORKSPACE_ROOT, rel), 'utf8');
    const matches = content.match(emojiRe);
    assert.strictEqual(matches ? matches.length : 0, 0, `Emoji found in ${rel}: ${JSON.stringify(matches)}`);
  }
  console.log(`[OK] Build OK + Zero-emoji passed on ${AUDITED_FILES.length} files.`);
  return { filesAudited: AUDITED_FILES.length, emojisFound: 0 };
}

async function runTier2(
  browser: Browser,
  tmpRoot: string,
): Promise<Record<string, unknown>> {
  logBanner('TIER 2: Desktop 1320x860 /edit/ + mat-icon + CDP Input.insertText + Anti-Duplicate');

  const gen2kJpg = await sharp({
    create: { width: 2720, height: 1530, channels: 3, background: { r: 224, g: 205, b: 185 } },
  }).jpeg({ quality: 92 }).toBuffer();
  const srcPortraitJpg = await sharp({
    create: { width: 1080, height: 1440, channels: 3, background: { r: 100, g: 110, b: 130 } },
  }).jpeg({ quality: 80 }).toBuffer();

  const mockHtml = buildDesktopMockHtml();
  const server = http.createServer((req, res) => {
    const rawUrl = req.url || '/';
    const urlPath = rawUrl.split('?')[0];
    const qs = new URLSearchParams(rawUrl.split('?')[1] || '');
    if (urlPath === '/asb/mock-gen-134=s0') {
      res.writeHead(200, { 'Content-Type': 'image/jpeg' });
      res.end(gen2kJpg);
      return;
    }
    if (urlPath === '/asb/src-portrait=s0') {
      res.writeHead(200, { 'Content-Type': 'image/jpeg' });
      res.end(srcPortraitJpg);
      return;
    }
    if (urlPath === '/download/mock-gen-134') {
      const delay = Number(qs.get('delay') || 0);
      setTimeout(() => {
        if (res.writableEnded) return;
        res.writeHead(200, {
          'Content-Type': 'image/jpeg',
          'Content-Disposition': 'attachment; filename="Kitchen_134.jpg"',
        });
        res.end(gen2kJpg);
      }, delay);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(mockHtml);
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${port}`;

  const nav = new FlowNavigationSubservice();
  const runner = new FlowPromptRunnerSubservice(nav);
  const downloader = new FlowUpscaleDownloaderSubservice(nav);
  const ctrl = { paused: false, stopped: false, resumeResolver: null };

  try {
    // 2A: Desktop 1320x860 full edit flow + Slow 10s Download (0 duplicates)
    const ctx = await browser.newContext({ viewport: { width: 1320, height: 860 }, acceptDownloads: true });
    const page = await ctx.newPage();

    await page.goto(`${baseUrl}/project/proj-desk-01`, { waitUntil: 'domcontentloaded' });
    const upfrontGrid = await nav.collectProjectGridItems(page);
    assert.strictEqual(upfrontGrid.length, 2);
    assert.strictEqual(upfrontGrid[0].mediaId, 'media-134');

    await page.goto(`${baseUrl}/project/proj-desk-01/edit/media-134?slow_dl=10000`, {
      waitUntil: 'domcontentloaded',
    });

    // Assert NO .is-mobile and NO initial .ProseMirror
    const initState = await page.evaluate(() => ({
      isMobile: Boolean(document.querySelector('flow-editor-page')?.classList.contains('is-mobile')),
      hasProseMirrorInitially: Boolean(document.querySelector('.ProseMirror')),
      rawInnerTextOfEdit: (document.getElementById('enterEditModeBtn')?.innerText || '').trim(),
    }));
    assert.strictEqual(initState.isMobile, false, 'Desktop 1320x860 must NOT have .is-mobile');
    assert.strictEqual(initState.hasProseMirrorInitially, false, 'ProseMirror must NOT exist before clicking Chinh sua');
    assert.ok(/edit/i.test(initState.rawInnerTextOfEdit), 'Mock edit button must include mat-icon ligature "edit"');

    // Mount ProseMirror via real CDP click + retry surviving 600ms segmentation badge
    const mountRes = await runner.ensureEditPromptBoxMounted(page, ctrl);
    assert.ok(mountRes.ok, `ensureEditPromptBoxMounted failed: ${mountRes.diagnostics}`);

    // Configure Nano Banana 3 + 16:9 + 2K + Trung binh
    const cfgRes = await ensureBanana3SettingsConfigured(page, {
      targetModel: 'Nano Banana 3',
      targetAspectRatio: '16:9',
      targetResolution: '2K',
      thinkingLevel: 'medium',
      enforceAspectRatio: true,
    });
    assert.ok(cfgRes.ok && cfgRes.ratioConfirmed && cfgRes.resolutionConfirmed && cfgRes.thinkingConfirmed);

    // Inject prompt via real CDP Input.insertText -> unlocks Send (even with strict isTrusted check)
    const injectRes = await runner.injectPromptIntoProseMirror(
      page,
      ROOM_PROMPT_PRESETS.kitchen.defaultPrompt,
      ctrl,
    );
    assert.ok(injectRes.ok && injectRes.sendUnlocked, `CDP Input.insertText failed to unlock Send: ${JSON.stringify(injectRes)}`);

    const snap = await runner.capturePreSubmitSnapshot(page);
    const sent = await runner.clickEditorSendButtonRealMouse(page, ctrl);
    assert.ok(sent, 'clickEditorSendButtonRealMouse failed');

    const waitRes = await runner.waitForCurrentImageGenerationComplete(page, snap, {
      ctrl,
      imageName: 'Kitchen_134.jpg',
      currentIndex: 1,
      totalLabel: '2',
      maxWaitTimeoutSec: 20,
      delayAfterCompleteMs: 100,
    });
    assert.strictEqual(waitRes.status, 'completed');

    // Slow 10s UI Download -> waits patiently, saves EXACTLY 1 copy via desktop_ui
    const slowDir = path.join(tmpRoot, 'slow_10s');
    const dlSlow = await downloader.downloadCurrentEditorImageMultiLayer(page, {
      originalFileName: 'Kitchen_134.jpg',
      saveDirectory: slowDir,
      targetResolution: '2K',
      require16x9: true,
    });
    assert.ok(dlSlow.ok && dlSlow.layerUsed === 'desktop_ui', `Slow 10s UI download failed: ${JSON.stringify(dlSlow)}`);
    const slowFiles = fs.readdirSync(slowDir).filter((n) => !n.startsWith('.'));
    assert.strictEqual(slowFiles.length, 1, `Expected 1 file in slow_10s, got ${JSON.stringify(slowFiles)}`);
    assert.strictEqual(slowFiles[0], 'Kitchen_134.jpg');

    // Click Done -> media-134 reorders to index 0, verify upfront dedup skips media-134!
    await nav.exitEditorToProjectGrid(page, `${baseUrl}/project/proj-desk-01`);
    const processedIds = new Set<string>(['media-134']);
    const remaining = upfrontGrid.filter((it) => !processedIds.has(it.mediaId));
    assert.strictEqual(remaining.length, 1);
    assert.strictEqual(remaining[0].mediaId, 'media-135');
    await ctx.close();

    // 2B: Stalled UI Download triggering late at 4.5s -> Layer 2 =s0 fetch + CDP deny blocks duplicate!
    const ctxLate = await browser.newContext({ viewport: { width: 1320, height: 860 }, acceptDownloads: true });
    const pLate = await ctxLate.newPage();
    await pLate.goto(`${baseUrl}/project/proj-desk-01/edit/media-134?late_dl=4500`, {
      waitUntil: 'domcontentloaded',
    });
    await runner.ensureEditPromptBoxMounted(pLate, ctrl);
    await runner.injectPromptIntoProseMirror(pLate, ROOM_PROMPT_PRESETS.kitchen.defaultPrompt, ctrl);
    const snap2 = await runner.capturePreSubmitSnapshot(pLate);
    await runner.clickEditorSendButtonRealMouse(pLate, ctrl);
    await runner.waitForCurrentImageGenerationComplete(pLate, snap2, {
      ctrl,
      imageName: 'Kitchen_134.jpg',
      currentIndex: 1,
      totalLabel: '1',
      maxWaitTimeoutSec: 20,
      delayAfterCompleteMs: 100,
    });

    const lateDir = path.join(tmpRoot, 'late_dl');
    const dlLate = await downloader.downloadCurrentEditorImageMultiLayer(pLate, {
      originalFileName: 'Kitchen_134.jpg',
      saveDirectory: lateDir,
      targetResolution: '2K',
      require16x9: true,
      uiWaitTimeoutMs: 2200,
    });
    assert.ok(dlLate.ok && dlLate.layerUsed === 'direct_s0_fetch', `Expected Layer 2 fallback, got ${JSON.stringify(dlLate)}`);
    // Wait past 4.5s late event to ensure CDP deny blocked any second file
    await pLate.waitForTimeout(3000);
    const lateFiles = fs.readdirSync(lateDir).filter((n) => !n.startsWith('.'));
    assert.strictEqual(lateFiles.length, 1, `Duplicate landed after Layer 2: ${JSON.stringify(lateFiles)}`);
    await ctxLate.close();

    console.log('[OK] Desktop 1320x860 ProseMirror + CDP insertText + 10s slow UI + Layer 2 deny passed (0 duplicates).');
    return { desktopRes: `${dlSlow.width}x${dlSlow.height}`, slowDownloadFiles: slowFiles.length, lateFallbackFiles: lateFiles.length };
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

function getMimeType(filePath: string): string {
  if (filePath.endsWith('.html')) return 'text/html; charset=utf-8';
  if (filePath.endsWith('.js')) return 'application/javascript; charset=utf-8';
  if (filePath.endsWith('.css')) return 'text/css; charset=utf-8';
  if (filePath.endsWith('.svg')) return 'image/svg+xml';
  if (filePath.endsWith('.json')) return 'application/json';
  return 'application/octet-stream';
}

async function runTier3(browser: Browser): Promise<Record<string, unknown>> {
  logBanner('TIER 3: All 6 Modules / All Screens FolderDualActionBar === 1 Audit (1440x900 & 375x812)');

  const distDir = path.join(WORKSPACE_ROOT, 'frontend', 'dist');
  const uiServer = http.createServer((req, res) => {
    const reqUrl = (req.url || '/').split('?')[0];
    if (reqUrl.startsWith('/api/')) {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      if (reqUrl === '/api/image-tools/downloads-folders') {
        res.end(
          JSON.stringify([
            {
              hotelFolder: 'Mock_Resort_DaNang',
              tabCount: 4,
              imageCount: 24,
              outputPath: 'C:\\mock\\Mock_Resort_DaNang',
            },
          ]),
        );
        return;
      }
      if (reqUrl === '/api/google-flow/cdp-status') {
        res.end(JSON.stringify({ ok: true, connected: false, cdpUrl: 'http://127.0.0.1:9222', flowTabs: [], allTabsCount: 0, message: '' }));
        return;
      }
      if (reqUrl === '/api/google-flow/status') {
        const idle = { status: 'idle', step: 'San sang', processed: 0, total: 0, failed: 0, skipped: 0, triggeredCount: 0, savedCount: 0, saved4KCount: 0, inFlightCount: 0, saved1KCount: 0, currentItemName: '' };
        res.end(JSON.stringify({ task1: idle, task2: idle }));
        return;
      }
      if (reqUrl === '/api/google-flow/fallback-records') {
        res.end(JSON.stringify({ records: [] }));
        return;
      }
      if (reqUrl === '/api/google-flow/prompt-templates') {
        res.end(JSON.stringify({ version: 'v5_nano_banana_3', updatedAt: Date.now(), templates: [] }));
        return;
      }
      if (reqUrl === '/api/google-flow/api-studio/state') {
        res.end(JSON.stringify({ jobId: '', status: 'idle', rootDirPath: '', outputRootDir: '', saveMode: 'in_place_backup', routingMode: 'banana_3_all', config: { aspectRatio: '16:9', syncAspectRatioToPrompt: true, minimalistDeclutter: true, outputResolution: '2K', thinkingLevel: 'medium', globalLightingPreset: 'default', keepBathroomWarm3200k: true, jpegQuality: 95, concurrency: 2, delayBetweenRequestsMs: 500, temperature: 0.2 }, total: 0, processed: 0, succeeded: 0, skipped: 0, failed: 0, proCount: 0, eco21Count: 0, usedTokens: 0, promptTokens: 0, candidatesTokens: 0, thoughtsTokens: 0, maxTokenBudget: null, budgetDowngraded: false, budgetStopped: false, currentFileName: '', currentFolder: '', currentModel: '', step: 'San sang', latestPreview: null, logs: [], startedAt: 0 }));
        return;
      }
      if (reqUrl === '/api/google-flow/api-studio/presets') {
        res.end(JSON.stringify({ version: 'v5_nano_banana_3', presets: [] }));
        return;
      }
      if (reqUrl === '/api/google-flow/multi-station/state') {
        res.end(JSON.stringify({ jobId: '', status: 'idle', runMode: 'full_auto', saveMode: 'in_place_backup', rootDirPath: '', outputRootDir: '', config: { aspectRatio: '16:9', syncAspectRatioToPrompt: true, minimalistDeclutter: true, outputResolution: '2K', nativeResolution: '2K', thinkingLevel: 'medium', mergedOneStepDownload: true, globalLightingPreset: 'default', keepBathroomWarm3200k: true, routingMode: 'banana_3_all', fallbackPolicy: 'auto_4k_then_1k', task2DownloadMode: 'wait_complete', delayMs: 2000, waitAfterTask1Sec: 25, jpegQuality: 95, safeWaitMode: true, maxWaitTimeoutSec: 180, retryOnGenError: true }, totalFolders: 0, completedFolders: 0, failedFolders: 0, skippedFolders: 0, totalTask1Processed: 0, totalTask2Downloaded: 0, currentFolder: '', step: 'San sang', folders: [], logs: [], startedAt: 0 }));
        return;
      }
      if (reqUrl === '/api/agoda-sorter/cdp-status') {
        res.end(JSON.stringify({ ok: true, connected: false, cdpUrl: 'http://127.0.0.1:9222', agodaTabs: [], allTabsCount: 0, message: '' }));
        return;
      }
      if (reqUrl === '/api/naver-map/cdp-status') {
        res.end(JSON.stringify({ ok: true, connected: false, cdpUrl: 'http://127.0.0.1:9222', naverTabs: [], allTabsCount: 0, message: '' }));
        return;
      }
      if (reqUrl === '/api/overnight-mode/status') {
        res.end(JSON.stringify({ settings: { overnightModeEnabled: false, keepAwakeEnabled: false, queuePausedOnQuota: false }, queue: [], activeJobs: [], keepAwake: false }));
        return;
      }
      if (reqUrl === '/api/ai-hub/status') {
        res.end(JSON.stringify({ settings: { masterEnabled: true, loadBalancer: { strategy: 'round_robin', enabledModels: [] }, workflows: {} }, keys: [], models: [], totalKeys: 0, activeKeys: 0 }));
        return;
      }
      if (reqUrl === '/api/image-tools/storage-stats') {
        res.end(JSON.stringify({ totalBytes: 0, downloadsBytes: 0, cacheBytes: 0, itemCount: 0 }));
        return;
      }
      if (reqUrl === '/api/google-flow/nano-banana/gemini-config' || reqUrl === '/api/image-tools/gemini-config') {
        res.end(JSON.stringify({ configured: false, maskedKey: '', provider: 'generativelanguage' }));
        return;
      }
      if (reqUrl === '/api/image-tools/active-folder') {
        res.end(JSON.stringify({ path: '', totalImages: 0, subfolders: [] }));
        return;
      }
      res.end(JSON.stringify({ status: 'idle', ok: true, items: [], history: [], runs: [], logs: [], records: [], sections: [], places: [], tabs: [] }));
      return;
    }

    let filePath = path.join(distDir, reqUrl === '/' ? 'index.html' : reqUrl);
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      filePath = path.join(distDir, 'index.html');
    }
    res.writeHead(200, { 'Content-Type': getMimeType(filePath) });
    fs.createReadStream(filePath).pipe(res);
  });

  const ioServer = new SocketIOServer(uiServer, { path: '/socket.io', cors: { origin: '*' } });
  ioServer.of(/.*/);
  await new Promise<void>((resolve) => uiServer.listen(0, '127.0.0.1', resolve));
  const { port } = uiServer.address() as { port: number };
  const uiUrl = `http://127.0.0.1:${port}`;

  try {
    let screensChecked = 0;

    for (const vp of [
      { name: 'Desktop 1440x900', width: 1440, height: 900 },
      { name: 'Mobile 375x812', width: 375, height: 812 },
    ]) {
      const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
      const page = await ctx.newPage();
      const pageErrors: string[] = [];
      const consoleErrors: string[] = [];
      page.on('pageerror', (e) => pageErrors.push(e.message));
      page.on('console', (m) => {
        if (m.type() === 'error') consoleErrors.push(m.text());
      });

      await page.goto(uiUrl, { waitUntil: 'domcontentloaded' });
      const navSelector = 'nav[aria-label="Không gian làm việc chính"] button';
      await page.waitForSelector(navSelector, { timeout: 10000 });

      const assertScreen = async (label: string) => {
        await page.waitForTimeout(150);
        const info = await page.evaluate(() => ({
          dualCount: document.querySelectorAll('[data-folder-dual-action-bar="true"]').length,
          scrollW: document.documentElement.scrollWidth,
          clientW: document.documentElement.clientWidth,
        }));
        assert.strictEqual(
          info.dualCount,
          1,
          `${vp.name} [${label}]: Expected exactly 1 FolderDualActionBar, got ${info.dualCount}`,
        );
        assert.ok(
          info.scrollW <= info.clientW + 1,
          `${vp.name} [${label}]: Horizontal overflow (${info.scrollW} > ${info.clientW})`,
        );
        screensChecked += 1;
      };

      const clickMainNav = async (re: RegExp) => {
        await page.locator(navSelector).filter({ hasText: re }).first().click();
        await page.waitForTimeout(150);
      };

      // Module 01: Batch, Hotels, Yanolja
      await clickMainNav(/Tải ảnh/i);
      for (const tabLbl of ['Gộp đa link', 'Hotels.com', 'NOL Yanolja']) {
        await page.locator('button', { hasText: tabLbl }).locator('visible=true').first().click();
        await assertScreen(`01 / ${tabLbl}`);
      }

      // Module 02: Converter, Deduplicator, Classifier, Renamer
      await clickMainNav(/Làm sạch/i);
      for (const tabLbl of ['1. Chuyển .JPG', '2. Lọc ảnh trùng', '3. Phân loại phòng', '4. Đổi tên chuẩn']) {
        await page.locator('button', { hasText: tabLbl }).locator('visible=true').first().click();
        await assertScreen(`02 / ${tabLbl}`);
      }

      // Module 03: Chrome Flow (Task1, Task2, ULTRA ON), API Studio
      await clickMainNav(/Google Flow/i);
      await page.locator('button', { hasText: 'Google Flow (Chrome 9222)' }).locator('visible=true').first().click();
      await page.locator('button', { hasText: 'Việc 1: Gửi Prompt' }).locator('visible=true').first().click();
      await assertScreen('03 / Chrome Task 1');
      await page.locator('button', { hasText: 'Việc 2: Tải ảnh 2K' }).locator('visible=true').first().click();
      await assertScreen('03 / Chrome Task 2');
      // Toggle ULTRA ON
      const ultraCard = page.locator('section', { hasText: 'Trạm Đa Thư Mục ULTRA' }).first();
      await ultraCard.locator('button[role="switch"]').first().click();
      await assertScreen('03 / Multi-Folder ULTRA ON');
      await ultraCard.locator('button[role="switch"]').first().click();
      // API Studio tab
      await page.locator('button', { hasText: 'Nano Banana 2K API' }).locator('visible=true').first().click();
      await assertScreen('03 / API Studio');

      // Module 04: Naver Map
      await clickMainNav(/Quét bản đồ/i);
      await assertScreen('04 / Naver Map');

      // Module 05: Agoda (2 tabs)
      await clickMainNav(/Agoda/i);
      await page.locator('button', { hasText: 'Sắp xếp thứ tự 7 tầng' }).locator('visible=true').first().click();
      await assertScreen('05 / Agoda 7-tier');
      await page.locator('button', { hasText: 'Kiểm tra ga giường nhăn' }).locator('visible=true').first().click();
      await assertScreen('05 / Agoda Bedding Audit');

      // Module 06: Media Hub (if enabled in nav)
      const mediaHubBtn = page.locator(navSelector).filter({ hasText: /Kho Media/i });
      if ((await mediaHubBtn.count()) > 0 && (await mediaHubBtn.first().isVisible())) {
        await mediaHubBtn.first().click();
        await assertScreen('06 / Media Hub');
      }

      assert.strictEqual(pageErrors.length, 0, `${vp.name} pageerror: ${pageErrors.join(' | ')}`);
      assert.strictEqual(consoleErrors.length, 0, `${vp.name} console.error: ${consoleErrors.join(' | ')}`);
      await ctx.close();
    }

    console.log(`[OK] Verified ${screensChecked} module/tab renders at 1440x900 & 375x812: every screen has 1 FolderDualActionBar, 0 errors, 0px overflow.`);
    return { screensChecked, dualBarPerScreen: 1, overflowPx: 0, errors: 0 };
  } finally {
    await new Promise<void>((resolve) => ioServer.close(() => resolve()));
    await new Promise<void>((resolve) => uiServer.close(() => resolve()));
  }
}

async function main(): Promise<void> {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'flow_dedup_verify_'));
  let browser: Browser | null = null;
  try {
    const t1 = await runTier1();
    browser = await chromium.launch({
      executablePath: findChromeExecutable(),
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });
    const t2 = await runTier2(browser, tmpRoot);
    const t3 = await runTier3(browser);

    logBanner('ALL 3 VERIFICATION TIERS PASSED');
    console.log(JSON.stringify({ tier1: t1, tier2: t2, tier3: t3 }, null, 2));
  } finally {
    if (browser) await browser.close().catch(() => undefined);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('VERIFICATION FAILED:', err);
  process.exit(1);
});
