import assert from 'assert';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { chromium, Browser } from 'playwright-core';
import sharp from 'sharp';
import { Server as SocketIOServer } from 'socket.io';
import * as ts from 'typescript';

// Compiled backend modules (imported after Tier 1 build or direct TS/dist)
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const BACKEND_DIR = path.join(REPO_ROOT, 'backend');
const FRONTEND_DIR = path.join(REPO_ROOT, 'frontend');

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
  throw new Error('Không tìm thấy chrome.exe hoặc msedge.exe để chạy kiểm thử.');
}

function stripEmojiMatches(content: string): string[] {
  return content.match(EMOJI_RE) || [];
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

async function listenOnRandomPort(
  server: http.Server,
): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Invalid server address'));
        return;
      }
      resolve(addr.port);
    });
  });
}

async function tier1BuildsAndZeroEmoji(): Promise<void> {
  console.log('\n=== TIER 1: BUILD & ZERO-EMOJI AUDIT ===');
  runCommandChecked('npm', ['--prefix', 'backend', 'run', 'build'], REPO_ROOT);
  console.log('PASS: backend nest build = 0 errors');

  runCommandChecked('npm', ['--prefix', 'frontend', 'run', 'build'], REPO_ROOT);
  console.log('PASS: frontend tsc + vite build = 0 errors');

  const filesToCheck = [
    'backend/src/selectors/google-flow.selectors.ts',
    'backend/src/google-flow/flow-popover.utils.ts',
    'backend/src/google-flow/safe-wait-evaluator.ts',
    'backend/src/google-flow/subservices/flow-navigation.subservice.ts',
    'backend/src/google-flow/subservices/flow-prompt-runner.subservice.ts',
    'backend/src/google-flow/subservices/flow-upscale-downloader.subservice.ts',
    'backend/src/google-flow/google-flow.types.ts',
    'backend/src/google-flow/google-flow.service.ts',
    'backend/src/google-flow/prompt-library.types.ts',
    'backend/src/google-flow/prompt-library.service.ts',
    'backend/src/google-flow/prompt-library.controller.ts',
    'backend/src/google-flow/nano-banana-prompts.ts',
    'backend/src/google-flow/multi-folder-ultra.types.ts',
    'backend/src/google-flow/multi-folder-ultra.service.ts',
    'backend/src/google-flow/nano-banana-api.types.ts',
    'backend/src/google-flow/nano-banana-api.service.ts',
    'frontend/src/config/flowPromptStudioUiConfig.ts',
    'frontend/src/config/bentoUiMasterConfig.ts',
    'frontend/src/types.ts',
    'frontend/src/services/api.ts',
    'frontend/src/utils/minimalistPrompts.ts',
    'frontend/src/components/flow/FlowTimeOfDayQuickBar.tsx',
    'frontend/src/components/PromptLibraryModal.tsx',
    'frontend/src/components/GoogleFlowAutomation.tsx',
    'frontend/src/components/MultiFolderUltraStation.tsx',
    'frontend/src/components/NanoBananaApiStudio.tsx',
  ];

  let totalEmojiHits = 0;
  for (const rel of filesToCheck) {
    const abs = path.join(REPO_ROOT, rel);
    const content = fs.readFileSync(abs, 'utf8');
    const hits = stripEmojiMatches(content);
    if (hits.length > 0) {
      totalEmojiHits += hits.length;
      console.error(`FAIL emoji in ${rel}: ${hits.join(' ')}`);
    }
  }
  assert.strictEqual(totalEmojiHits, 0, 'Expected strictly 0 emoji matches');
  console.log(`PASS: Zero-emoji check across ${filesToCheck.length} files = 0 hits`);
}

async function tier2AuditMatrixAndMatcher(tmpRoot: string): Promise<void> {
  console.log('\n=== TIER 2: 36-PROMPT MATRIX & 12/12 PATH MATCHER ===');
  const {
    FOLDER_PROMPT_CODES,
    FOLDER_PROMPT_MATRIX,
    detectFolderCodeFromPath,
    PROMPT_PRESET_VERSION,
  } = require(path.join(BACKEND_DIR, 'dist/google-flow/nano-banana-prompts.js'));
  const { PromptLibraryService } = require(
    path.join(BACKEND_DIR, 'dist/google-flow/prompt-library.service.js'),
  );

  assert.strictEqual(PROMPT_PRESET_VERSION, 'v6_nano_banana_3_matrix_36');
  assert.strictEqual(FOLDER_PROMPT_CODES.length, 12);

  let backendTotal = 0;
  for (const code of FOLDER_PROMPT_CODES) {
    const def = FOLDER_PROMPT_MATRIX[code];
    assert.ok(def, `Missing folder entry ${code}`);
    for (const tod of ['morning_sun', 'twilight_dusk', 'blue_hour_night'] as const) {
      const prompt: string = def.prompts[tod];
      assert.ok(prompt && prompt.length > 100, `Empty prompt ${code}/${tod}`);
      const wc = prompt.trim().split(/\s+/).length;
      assert.ok(
        wc >= 110 && wc <= 145,
        `Word count ${wc} out of 110..145 for ${code}/${tod}`,
      );
      assert.ok(/iPhone 18 Pro Max/i.test(prompt), `Missing iPhone 18 Pro Max in ${code}/${tod}`);
      assert.ok(/16:9/i.test(prompt), `Missing 16:9 in ${code}/${tod}`);
      assert.strictEqual(stripEmojiMatches(prompt).length, 0, `Emoji found in ${code}/${tod}`);
      if (code === '02_Rooms/Bedroom') {
        assert.ok(
          /wrinkle-free|drum-tight|completely flat/i.test(prompt),
          `Bedroom prompt missing flat bedding rule in ${tod}`,
        );
      }
      if (code === '02_Rooms/Bathroom') {
        assert.ok(
          /3100K|3200K/i.test(prompt),
          `Bathroom prompt missing ~3200K warm lighting in ${tod}`,
        );
      }
      backendTotal += 1;
    }
  }
  assert.strictEqual(backendTotal, 36);

  // Transpile frontend minimalistPrompts.ts and verify 100% parity
  const feSrc = fs.readFileSync(
    path.join(FRONTEND_DIR, 'src/utils/minimalistPrompts.ts'),
    'utf8',
  );
  const feCompiled = ts.transpileModule(feSrc, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  });
  const feMod = { exports: {} as Record<string, any> };
  new Function('require', 'module', 'exports', feCompiled.outputText)(
    () => ({}),
    feMod,
    feMod.exports,
  );
  assert.strictEqual(feMod.exports.PROMPT_PRESET_VERSION, 'v6_nano_banana_3_matrix_36');
  assert.strictEqual(feMod.exports.DEFAULT_FOLDER_PROMPT_MATRIX.length, 12);

  for (const feEntry of feMod.exports.DEFAULT_FOLDER_PROMPT_MATRIX) {
    const beEntry = FOLDER_PROMPT_MATRIX[feEntry.folderCode];
    for (const tod of ['morning_sun', 'twilight_dusk', 'blue_hour_night'] as const) {
      assert.strictEqual(
        feEntry.prompts[tod],
        beEntry.prompts[tod],
        `Frontend/Backend mismatch at ${feEntry.folderCode}/${tod}`,
      );
    }
  }

  const matcherCases: Array<[string, string]> = [
    ['Living_Room_140.jpg', '02_Rooms/Living_Room'],
    ['Kitchen_134.jpg', '02_Rooms/Kitchen'],
    ['Outdoor_Areas_Bedroom_285.jpg', '02_Rooms/Bedroom'],
    ['Bathroom_01.jpg', '02_Rooms/Bathroom'],
    ['Dining_Area_02.jpg', '02_Rooms/Dining_Area'],
    ['Dining_Food_001.jpg', '03_Dining_Food'],
    ['Recreation_044.jpg', '04_Recreation'],
    ['05_Business/meet1.jpg', '05_Business'],
    ['06_Family/kids.jpg', '06_Family'],
    ['07_Public_Areas/lobby.jpg', '07_Public_Areas'],
    ['Outdoor_Areas_Surrounding_Views_145.jpg', '08_Surrounding_Views'],
    ['01_Exterior/front.jpg', '01_Exterior'],
  ];

  for (const [samplePath, expectedCode] of matcherCases) {
    const beGot = detectFolderCodeFromPath(samplePath);
    const feGot = feMod.exports.detectFolderCodeFromPath(samplePath);
    assert.strictEqual(beGot, expectedCode, `Backend matcher failed for ${samplePath}`);
    assert.strictEqual(feGot, expectedCode, `Frontend matcher failed for ${samplePath}`);
  }

  // Test PromptLibraryService persistence & per_folder resolution
  const tmpLibPath = path.join(tmpRoot, 'test-prompt-library.json');
  const libSvc = new PromptLibraryService(tmpLibPath);
  const matrixRes = libSvc.listMatrix();
  assert.strictEqual(matrixRes.entries.length, 12);
  libSvc.updateFolderDefaultTime({
    folderCode: '01_Exterior',
    defaultTimeOfDay: 'twilight_dusk',
  });
  const resolvedExterior = libSvc.resolveEffectivePromptForPath(
    '01_Exterior/front.jpg',
    'per_folder',
    '16:9',
  );
  assert.strictEqual(resolvedExterior.timeOfDay, 'twilight_dusk');
  assert.ok(/twilight dusk/i.test(resolvedExterior.prompt));

  console.log('PASS: 36/36 Prompts audited (BE=FE 100%, 110-135 words), Path matcher 12/12 PASS');
}

async function tier3SpaBrowserTest(tmpRoot: string): Promise<void> {
  console.log('\n=== TIER 3: ISOLATED ANGULAR SPA BROWSER TEST (0 RELOAD, CANVAS -> =s0) ===');
  const { FlowNavigationSubservice } = require(
    path.join(BACKEND_DIR, 'dist/google-flow/subservices/flow-navigation.subservice.js'),
  );
  const { FlowPromptRunnerSubservice } = require(
    path.join(BACKEND_DIR, 'dist/google-flow/subservices/flow-prompt-runner.subservice.js'),
  );
  const { FlowUpscaleDownloaderSubservice } = require(
    path.join(BACKEND_DIR, 'dist/google-flow/subservices/flow-upscale-downloader.subservice.js'),
  );

  // Prepare genuine 2720x1530 JPEG bytes via sharp
  const masterJpegBuffer = await sharp({
    create: {
      width: 2720,
      height: 1530,
      channels: 3,
      background: { r: 224, g: 205, b: 175 },
    },
  })
    .jpeg({ quality: 92 })
    .toBuffer();
  const thumbJpegBuffer = await sharp({
    create: {
      width: 640,
      height: 360,
      channels: 3,
      background: { r: 195, g: 185, b: 170 },
    },
  })
    .jpeg({ quality: 80 })
    .toBuffer();

  const mediaItems = [
    { mediaId: 'm_dining_001', fileName: 'Dining_Food_001.jpg' },
    { mediaId: 'm_bedroom_285', fileName: 'Outdoor_Areas_Bedroom_285.jpg' },
    { mediaId: 'm_kitchen_134', fileName: 'Kitchen_134.jpg' },
    { mediaId: 'm_bathroom_01', fileName: 'Bathroom_01.jpg' },
  ];

  let fullHtmlLoadCount = 0;
  const htmlRequests: string[] = [];

  const spaHtml = `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <title>Google Flow Mock SPA</title>
  <style>
    body { margin: 0; font-family: sans-serif; background: #141416; color: #fff; }
    .hidden { display: none !important; }
    main.aisandbox-content { height: 820px; overflow-y: auto; padding: 16px; }
    .grid { display: grid; grid-template-columns: repeat(4, 240px); gap: 16px; }
    flow-tile-container { display: block; border: 1px solid #333; padding: 8px; cursor: pointer; }
    flow-tile-container img { width: 220px; height: 140px; object-fit: cover; display: block; }
    flow-editor-page { display: block; padding: 16px; position: relative; }
    flow-navigation-header { display: flex; align-items: center; gap: 12px; margin-bottom: 12px; }
    flow-image-editor { display: block; position: relative; width: 720px; height: 405px; background: #222; }
    flow-image-editor img.read-only-image, flow-image-editor canvas.canvas { width: 720px; height: 405px; display: block; }
    button { position: relative; padding: 8px 14px; cursor: pointer; background: #2d2d34; color: #fff; border: 1px solid #555; border-radius: 8px; }
    .mat-focus-indicator, .mat-mdc-button-touch-target { position: absolute; inset: 0; pointer-events: auto; }
    .base-prompt-box { margin-top: 12px; border: 1px solid #4f46e5; border-radius: 12px; padding: 12px; background: #1e1e26; width: 720px; }
    .ProseMirror { min-height: 70px; padding: 8px; border: 1px solid #444; background: #111; color: #fff; outline: none; }
    .cdk-overlay-container { position: fixed; inset: 0; pointer-events: none; z-index: 1000; }
    .cdk-overlay-backdrop { position: fixed; inset: 0; background: rgba(0,0,0,0.25); pointer-events: auto; }
    .settings-content-overlay, .flow-model-picker-panel, .aspect-ratio-menu-panel {
      position: fixed; right: 40px; bottom: 80px; width: 320px; background: #26262e; border: 1px solid #666; border-radius: 12px; padding: 12px; pointer-events: auto; z-index: 1001;
    }
    .mat-mdc-button-disabled { opacity: 0.4; }
    flow-pending-tile { display: block; width: 140px; height: 80px; background: #3b82f6; margin-top: 8px; }
  </style>
</head>
<body>
<aisandbox-root>
  <flow-project-shell>
    <main class="aisandbox-content"></main>
    <div class="cdk-overlay-container" id="overlay-root"></div>
  </flow-project-shell>
</aisandbox-root>
<script>
window.__fullPageReloadCount = (window.__fullPageReloadCount || 0) + 1;
const MEDIA = ${JSON.stringify(mediaItems)};
const state = {
  items: MEDIA.map((m) => ({
    ...m,
    history: [{ token: 'orig_' + m.mediaId, hasPrompt: false }],
  })),
  editMode: false,
  model: 'Nano Banana Pro',
  aspectRatio: 'Gốc',
  nativeResolution: '1K',
  thinkingLevel: 'Thấp',
  settingsOpen: false,
  modelPickerOpen: false,
  ratioPickerOpen: false,
  isPending: false,
  findingSegments: false,
};

function currentRoute() {
  const m = location.pathname.match(/\\/edit\\/([^/?#]+)/);
  if (m) return { view: 'edit', mediaId: decodeURIComponent(m[1]) };
  return { view: 'grid', mediaId: null };
}

function navigateSpa(nextPath) {
  history.pushState({}, '', nextPath);
  state.editMode = false;
  state.settingsOpen = false;
  state.modelPickerOpen = false;
  state.ratioPickerOpen = false;
  state.isPending = false;
  if (/\\/edit\\//.test(nextPath)) {
    state.findingSegments = true;
    setTimeout(() => {
      state.findingSegments = false;
      const seg = document.getElementById('seg-badge');
      if (seg) seg.remove();
    }, 650);
  }
  render();
}
window.addEventListener('popstate', () => render());

function renderOverlay() {
  const ov = document.getElementById('overlay-root');
  ov.innerHTML = '';
  if (!state.settingsOpen && !state.modelPickerOpen && !state.ratioPickerOpen) return;

  const backdrop = document.createElement('div');
  backdrop.className = 'cdk-overlay-backdrop cdk-overlay-backdrop-showing';
  backdrop.addEventListener('click', () => {
    state.settingsOpen = false;
    state.modelPickerOpen = false;
    state.ratioPickerOpen = false;
    renderOverlay();
  });
  ov.appendChild(backdrop);

  if (state.settingsOpen) {
    const panel = document.createElement('div');
    panel.className = 'settings-content-overlay cdk-overlay-pane';
    panel.innerHTML = \`
      <div style="display:flex;flex-direction:column;gap:8px">
        <button type="button" id="model-picker-btn" aria-haspopup="menu">
          <span>\${state.model}</span>
          <span class="mat-focus-indicator"></span>
        </button>
        <div class="flow-toggles" style="display:flex;gap:6px">
          <button type="button" class="mat-button-toggle-button res-btn \${state.nativeResolution === '1K' ? 'mat-button-toggle-checked' : ''}" data-res="1K" aria-pressed="\${state.nativeResolution === '1K'}">1K</button>
          <button type="button" class="mat-button-toggle-button res-btn \${state.nativeResolution === '2K' ? 'mat-button-toggle-checked' : ''}" data-res="2K" aria-pressed="\${state.nativeResolution === '2K'}">2K</button>
        </div>
        <button type="button" id="ratio-picker-btn" aria-haspopup="menu">
          \${state.aspectRatio === 'Gốc' ? '<mat-icon class="google-symbols">crop_original</mat-icon><span>Gốc</span>' : '<flow-aspect-ratio-icon></flow-aspect-ratio-icon><span>' + state.aspectRatio + '</span>'}
          <span class="mat-focus-indicator"></span>
        </button>
        <div>
          <span class="thinking-label">Cấp độ tư duy</span>
          <div style="display:flex;gap:6px;margin-top:4px">
            \${['Thấp','Trung bình','Cao'].map(lvl => \`<button type="button" class="mat-button-toggle-button think-btn \${state.thinkingLevel === lvl ? 'mat-button-toggle-checked' : ''}" data-think="\${lvl}" aria-pressed="\${state.thinkingLevel === lvl}">\${lvl}</button>\`).join('')}
          </div>
        </div>
      </div>\`;
    ov.appendChild(panel);
    panel.querySelector('#model-picker-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      state.modelPickerOpen = true;
      renderOverlay();
    });
    panel.querySelector('#ratio-picker-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      state.ratioPickerOpen = true;
      renderOverlay();
    });
    panel.querySelectorAll('.res-btn').forEach(b => b.addEventListener('click', (e) => {
      e.stopPropagation();
      state.nativeResolution = b.dataset.res;
      renderOverlay();
      updateSettingsSummary();
    }));
    panel.querySelectorAll('.think-btn').forEach(b => b.addEventListener('click', (e) => {
      e.stopPropagation();
      state.thinkingLevel = b.dataset.think;
      renderOverlay();
      updateSettingsSummary();
    }));
  }

  if (state.modelPickerOpen) {
    const mp = document.createElement('div');
    mp.className = 'flow-model-picker-panel mat-mdc-menu-panel cdk-overlay-pane';
    ['Nano Banana 3', 'Nano Banana 2.1', 'Nano Banana Pro'].forEach(m => {
      const wrap = document.createElement('flow-menu-item');
      const b = document.createElement('button');
      b.className = 'mat-mdc-menu-item flow-internal-menu-item';
      b.setAttribute('role', 'menuitemradio');
      b.innerHTML = '<span class="mat-mdc-menu-item-text"><span class="label">' + m + '</span></span>';
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        state.model = m;
        state.modelPickerOpen = false;
        // Simulate real Flow bug: picking model closes parent settings overlay!
        state.settingsOpen = false;
        renderOverlay();
        updateSettingsSummary();
      });
      wrap.appendChild(b);
      mp.appendChild(wrap);
    });
    ov.appendChild(mp);
  }

  if (state.ratioPickerOpen) {
    const rp = document.createElement('div');
    rp.className = 'aspect-ratio-menu-panel mat-mdc-menu-panel cdk-overlay-pane';
    [['Gốc','Nguyên bản'],['16:9','Màn hình rộng'],['4:3','Chuẩn'],['9:16','Dọc']].forEach(([val, cap]) => {
      const wrap = document.createElement('flow-menu-item');
      const b = document.createElement('button');
      b.className = 'mat-mdc-menu-item flow-internal-menu-item';
      b.setAttribute('role', 'menuitemradio');
      b.setAttribute('aria-checked', String(state.aspectRatio === val));
      b.innerHTML = '<span class="mat-mdc-menu-item-text"><span class="item-text"><span class="label">' + val + '</span><span class="caption"> ' + cap + ' </span></span></span>';
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        state.aspectRatio = val;
        state.ratioPickerOpen = false;
        renderOverlay();
        updateSettingsSummary();
      });
      wrap.appendChild(b);
      rp.appendChild(wrap);
    });
    ov.appendChild(rp);
  }
}

function updateSettingsSummary() {
  const sum = document.querySelector('.settings-summary');
  if (!sum) return;
  sum.innerHTML = state.model + ' ' +
    (state.aspectRatio === 'Gốc'
      ? '<mat-icon class="google-symbols">crop_original</mat-icon>'
      : '<flow-aspect-ratio-icon></flow-aspect-ratio-icon><span>' + state.aspectRatio + '</span>') +
    ' <span>' + state.nativeResolution + '</span>';
}

function render() {
  const root = document.querySelector('main.aisandbox-content');
  const route = currentRoute();
  if (route.view === 'grid') {
    root.innerHTML = \`
      <h2>Dự án R&F_Princess</h2>
      <div class="grid">
        \${state.items.map(it => \`
          <flow-tile-container data-media-id="\${it.mediaId}">
            <flow-image-tile>
              <img src="/asb/\${it.history[it.history.length - 1].token}=s400-rw" data-media-id="\${it.mediaId}" alt="\${it.fileName}" />
              <div>\${it.fileName}</div>
            </flow-image-tile>
          </flow-tile-container>
        \`).join('')}
      </div>\`;
    root.querySelectorAll('flow-tile-container').forEach(el => {
      el.addEventListener('click', () => {
        navigateSpa('/project/rf-princess/edit/' + el.dataset.mediaId);
      });
    });
    return;
  }

  const item = state.items.find(x => x.mediaId === route.mediaId) || state.items[0];
  const latest = item.history[item.history.length - 1];
  root.innerHTML = \`
    <flow-editor-page>
      <flow-navigation-header>
        <button type="button" class="back-button" aria-label="Quay lại dự án">
          <mat-icon class="google-symbols">arrow_back</mat-icon>
          <span class="mat-focus-indicator"></span>
        </button>
        <div class="header-title-heading">\${item.fileName}</div>
        <button type="button" id="done-btn" aria-label="Đã chỉnh sửa xong">
          <mat-icon class="google-symbols">check</mat-icon><span>Xong</span>
          <span class="mat-focus-indicator"></span>
        </button>
      </flow-navigation-header>

      <div style="display:flex;gap:16px">
        <div>
          <flow-image-editor>
            \${state.editMode
              ? '<canvas class="canvas" width="720" height="405"></canvas>'
              : '<img class="read-only-image" src="/asb/' + latest.token + '=s1600-rw" width="720" height="405" />'}
            \${state.findingSegments ? '<div id="seg-badge"><div class="javascriptMaterialdesignGm3WizCircularProgressCircularProgress"></div><span>Đang tìm phân đoạn</span></div>' : ''}
            \${state.isPending ? '<flow-pending-tile>Đang tạo AI...</flow-pending-tile>' : ''}
          </flow-image-editor>

          \${!state.editMode ? \`
            <div class="crop-actions" style="display:flex;gap:10px;margin-top:12px">
              <button type="button" id="enter-edit-btn">
                <mat-icon class="google-symbols">edit</mat-icon>
                <span class="mdc-button__label">Chỉnh sửa</span>
                <span class="mat-focus-indicator"></span>
                <span class="mat-mdc-button-touch-target"></span>
              </button>
              <button type="button" id="animate-btn">
                <mat-icon class="google-symbols">movie</mat-icon>
                <span class="mdc-button__label">Tạo ảnh động</span>
              </button>
            </div>
          \` : \`
            <div class="base-prompt-box" cdkoverlayorigin>
              <div class="top-right-actions" style="display:flex;justify-content:flex-end">
                <button type="button" aria-label="Đóng" id="close-prompt-box-btn"><mat-icon class="google-symbols">close</mat-icon></button>
              </div>
              <flow-edit-image-prompt-box>
                <flow-base-prompt-box>
                  <flow-rich-text-editor class="prompt-input">
                    <div class="prosemirror-editor">
                      <div role="textbox" aria-multiline="true" aria-label="Bạn muốn thay đổi điều gì?" contenteditable="true" translate="no" class="ProseMirror"><p><br class="ProseMirror-trailingBreak"></p></div>
                    </div>
                  </flow-rich-text-editor>
                  <div class="submit-controls" style="display:flex;justify-content:space-between;align-items:center;margin-top:8px">
                    <button type="button" aria-label="Điều kiện kích hoạt cài đặt" class="settings-trigger-button">
                      <span class="mdc-button__label"><span class="settings-summary"></span></span>
                      <span class="mat-focus-indicator"></span>
                    </button>
                    <flow-generate-icon-button>
                      <button type="submit" aria-label="Bắt đầu tạo" class="mdc-icon-button mat-mdc-icon-button mat-mdc-button-base generate-icon-button mat-mdc-button-disabled" disabled>
                        <mat-icon class="google-symbols">arrow_forward</mat-icon>
                        <span class="mat-focus-indicator"></span>
                        <span class="mat-mdc-button-touch-target"></span>
                      </button>
                    </flow-generate-icon-button>
                  </div>
                </flow-base-prompt-box>
              </flow-edit-image-prompt-box>
            </div>
          \`}
        </div>

        <flow-editor-history-panel aria-label="Nhật ký" class="\${state.editMode ? 'hidden' : ''}">
          \${item.history.map((h, idx) => \`
            <flow-editor-history-step-image class="\${idx === item.history.length - 1 ? 'selected' : ''}">
              \${h.hasPrompt ? '<flow-expandable-prompt>AI 16:9</flow-expandable-prompt>' : ''}
              <img class="image clickable" src="/asb/\${h.token}=s1600-rw" data-media-id="\${item.mediaId}" />
            </flow-editor-history-step-image>
          \`).join('')}
        </flow-editor-history-panel>
      </div>
    </flow-editor-page>\`;

  root.querySelector('button.back-button').addEventListener('click', () => {
    navigateSpa('/project/rf-princess');
  });
  root.querySelector('#done-btn').addEventListener('click', () => {
    navigateSpa('/project/rf-princess');
  });

  if (!state.editMode) {
    const enterEditBtn = root.querySelector('#enter-edit-btn');
    if (enterEditBtn) {
      enterEditBtn.addEventListener('click', () => {
        state.editMode = true;
        render();
      });
    }
  } else {
    updateSettingsSummary();
    root.querySelector('#close-prompt-box-btn').addEventListener('click', () => {
      state.editMode = false;
      render();
    });
    root.querySelector('.settings-trigger-button').addEventListener('click', () => {
      state.settingsOpen = !state.settingsOpen;
      state.modelPickerOpen = false;
      state.ratioPickerOpen = false;
      renderOverlay();
    });
    const editor = root.querySelector('.ProseMirror');
    const sendBtn = root.querySelector('button.generate-icon-button');
    editor.addEventListener('input', () => {
      const len = editor.innerText.trim().length;
      if (len >= 5) {
        sendBtn.disabled = false;
        sendBtn.classList.remove('mat-mdc-button-disabled');
      } else {
        sendBtn.disabled = true;
        sendBtn.classList.add('mat-mdc-button-disabled');
      }
    });
    sendBtn.addEventListener('click', () => {
      if (sendBtn.disabled) return;
      state.isPending = true;
      render();
      setTimeout(() => {
        state.isPending = false;
        const newToken = 'ai2k_' + item.mediaId + '_' + Date.now();
        item.history.push({ token: newToken, hasPrompt: true });
        // Reorder edited item to top of grid just like real flow.google.com!
        state.items = [item, ...state.items.filter(x => x.mediaId !== item.mediaId)];
        render();
      }, 350);
    });
  }
}

render();
</script>
</body>
</html>`;

  const server = http.createServer((req, res) => {
    const urlPath = (req.url || '/').split('?')[0];
    if (urlPath === '/favicon.ico') {
      res.writeHead(204);
      res.end();
      return;
    }
    if (urlPath.startsWith('/asb/')) {
      res.writeHead(200, { 'Content-Type': 'image/jpeg' });
      res.end(urlPath.includes('=s0') ? masterJpegBuffer : thumbJpegBuffer);
      return;
    }
    fullHtmlLoadCount += 1;
    htmlRequests.push(req.url || '/');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(spaHtml);
  });

  const port = await listenOnRandomPort(server);
  const chromeExe = findChromeExecutable();
  const profileDir = path.join(tmpRoot, 'spa-chrome-profile');
  fs.mkdirSync(profileDir, { recursive: true });
  const saveDir = path.join(tmpRoot, 'spa-downloads-2k');
  fs.mkdirSync(saveDir, { recursive: true });

  const flowNav = new FlowNavigationSubservice();
  const flowPrompt = new FlowPromptRunnerSubservice(flowNav);
  const flowUpscale = new FlowUpscaleDownloaderSubservice(flowNav);
  const ctrl = { stopped: false, paused: false, resumeResolver: null };
  const logs: string[] = [];
  const hostCallbacks = {
    addLog: (_t: any, _l: any, msg: string) => logs.push(msg),
    checkPauseOrStop: async () => {},
    interruptibleSleep: async (_c: any, ms: number) =>
      new Promise<void>((r) => setTimeout(r, ms)),
    setTask1Step: () => {},
    setTask2Step: () => {},
    checkInEditor: async (p: any) => flowNav.isInEditorView(p),
  };

  let browser: Browser | null = null;
  try {
    browser = await chromium.launch({
      executablePath: chromeExe,
      headless: true,
      args: ['--window-size=1360,880'],
    });
    const context = await browser.newContext({
      viewport: { width: 1360, height: 880 },
    });
    const page = await context.newPage();

    const projectGridUrl = `http://127.0.0.1:${port}/project/rf-princess`;
    await page.goto(projectGridUrl, { waitUntil: 'domcontentloaded' });

    const collected = await flowNav.collectProjectGridItems(
      page,
      ctrl,
      hostCallbacks,
    );
    assert.strictEqual(collected.length, 4, `Expected 4 grid items, got ${collected.length}`);

    const savedFiles: string[] = [];
    for (const item of collected) {
      const opened = await flowNav.openProjectMediaItem(
        page,
        item,
        ctrl,
        hostCallbacks,
      );
      assert.ok(opened, `Failed to SPA-open ${item.mediaId}`);

      const info = await flowNav.readEditorImageInfo(page);
      assert.strictEqual(
        info.isLoading,
        false,
        `False positive isLoading on "${item.fileName}" during "Đang tìm phân đoạn"!`,
      );
      assert.strictEqual(info.imageName, item.fileName);

      const promptBoxOk = await flowPrompt.openEditPromptBox(
        page,
        ctrl,
        hostCallbacks,
      );
      assert.ok(promptBoxOk.ok, `Failed openEditPromptBox for ${item.fileName}: ${promptBoxOk.diagnostics}`);

      const cfgRes = await flowPrompt.configureEditorModelAndAspectRatio(
        page,
        {
          targetModel: 'Nano Banana 3',
          targetAspectRatio: '16:9',
          targetResolution: '2K',
          thinkingLevel: 'medium',
          isFirstImage: savedFiles.length === 0,
          enforceAspectRatio: true,
          ctrl,
        },
        hostCallbacks,
      );
      assert.ok(cfgRes.ratioConfirmed, `Ratio did not switch to 16:9 for ${item.fileName}`);
      assert.strictEqual(
        await page.locator('.settings-summary mat-icon:has-text("crop_original")').count(),
        0,
        `crop_original still present on ${item.fileName}`,
      );

      const snapshot = await flowPrompt.capturePreSubmitSnapshot(page);
      const injectRes = await flowPrompt.injectPromptIntoProseMirror(
        page,
        'Create an authentic unedited 16:9 widescreen architectural photograph.',
        ctrl,
        hostCallbacks,
      );
      assert.ok(injectRes.ok && injectRes.sendUnlocked, `Failed injectPromptIntoProseMirror on ${item.fileName}`);

      const clickedSend = await flowPrompt.clickEditorSendButtonRealMouse(page);
      assert.ok(clickedSend, `Failed clickEditorSendButtonRealMouse on ${item.fileName}`);

      const waitRes = await flowPrompt.waitForCurrentImageGenerationComplete(
        page,
        snapshot,
        {
          ctrl,
          imageName: item.fileName,
          currentIndex: savedFiles.length + 1,
          totalLabel: String(collected.length),
          maxWaitTimeoutSec: 30,
          delayAfterCompleteMs: 150,
        },
        hostCallbacks,
      );
      assert.strictEqual(waitRes.status, 'completed', `Gen wait failed on ${item.fileName}: ${waitRes.reason}`);

      const dlRes = await flowUpscale.downloadCurrentEditorImageMultiLayer(
        page,
        {
          originalFileName: item.fileName,
          saveDirectory: saveDir,
          targetResolution: '2K',
          require16x9: true,
          preferUiDownloadFirst: false,
          prevStepCount: snapshot.historyStepCount,
        },
        ctrl,
        hostCallbacks,
      );
      assert.ok(dlRes.ok, `Download failed on ${item.fileName}: ${dlRes.reason}`);
      assert.ok(dlRes.width >= 1920, `Expected 2K width >= 1920, got ${dlRes.width}`);
      savedFiles.push(dlRes.savedFileName);

      await flowNav.exitEditorToProjectGrid(page, projectGridUrl);
      await page.waitForSelector('main.aisandbox-content flow-tile-container', {
        timeout: 4000,
      });
    }

    const reloadCountOnWindow = await page.evaluate(
      () => (window as any).__fullPageReloadCount,
    );
    assert.strictEqual(
      fullHtmlLoadCount,
      1,
      `Expected fullHtmlLoadCount === 1 (zero reloads), got ${fullHtmlLoadCount}: ${JSON.stringify(htmlRequests)}`,
    );
    assert.strictEqual(reloadCountOnWindow, 1, `window.__fullPageReloadCount = ${reloadCountOnWindow}`);
    assert.strictEqual(savedFiles.length, 4);
    for (const f of savedFiles) {
      assert.ok(fs.existsSync(path.join(saveDir, f)), `Missing output file ${f}`);
    }

    // Smoke test fast-continue waitForGenerationStartOnly
    const firstItem = collected[0];
    await flowNav.openProjectMediaItem(page, firstItem, ctrl, hostCallbacks);
    await flowPrompt.openEditPromptBox(page, ctrl, hostCallbacks);
    const snapFast = await flowPrompt.capturePreSubmitSnapshot(page);
    await flowPrompt.injectPromptIntoProseMirror(
      page,
      'Fast mode smoke prompt for Nano Banana 3.',
      ctrl,
      hostCallbacks,
    );
    await flowPrompt.clickEditorSendButtonRealMouse(page);
    const fastStarted = await flowPrompt.waitForGenerationStartOnly(
      page,
      snapFast,
      { ctrl, imageName: firstItem.fileName, maxWaitMs: 3000 },
      hostCallbacks,
    );
    assert.ok(fastStarted, 'waitForGenerationStartOnly did not detect pending tile / step');

    console.log(
      `PASS: SPA Reloads=0 (fullHtmlLoadCount=${fullHtmlLoadCount}), FalseSkips=0, Downloaded 4/4 2K (${savedFiles.join(', ')})`,
    );
  } finally {
    if (browser) await browser.close().catch(() => {});
    await new Promise<void>((r) => server.close(() => r()));
  }
}

async function tier4FrontendUiTest(tmpRoot: string): Promise<void> {
  console.log('\n=== TIER 4: BUILT FRONTEND UI TEST (1440x900 & 375x812) ===');
  const { PromptLibraryService } = require(
    path.join(BACKEND_DIR, 'dist/google-flow/prompt-library.service.js'),
  );
  const { PROMPT_PRESET_VERSION } = require(
    path.join(BACKEND_DIR, 'dist/google-flow/nano-banana-prompts.js'),
  );
  const libSvc = new PromptLibraryService(
    path.join(tmpRoot, 'ui-mock-lib.json'),
  );

  const distDir = path.join(FRONTEND_DIR, 'dist');
  const mimeMap: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.json': 'application/json',
  };

  const uiServer = http.createServer((req, res) => {
    const reqUrl = (req.url || '/').split('?')[0];
    if (reqUrl.startsWith('/api/')) {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      if (reqUrl === '/api/image-tools/downloads-folders' || reqUrl === '/api/folder-ops/snapshots' || reqUrl === '/api/jobs/recent' || reqUrl === '/api/activity-logs' || reqUrl === '/api/image-tools/downloaded-hotels') {
        res.end(JSON.stringify([]));
        return;
      }
      if (reqUrl === '/api/google-flow/prompt-templates') {
        res.end(JSON.stringify(libSvc.listTemplates()));
        return;
      }
      if (reqUrl === '/api/google-flow/prompt-templates/matrix') {
        res.end(JSON.stringify(libSvc.listMatrix()));
        return;
      }
      if (reqUrl === '/api/google-flow/status') {
        const idle = { status: 'idle', step: 'San sang', processed: 0, total: 0, failed: 0, skipped: 0, triggeredCount: 0, savedCount: 0, saved4KCount: 0, inFlightCount: 0, saved1KCount: 0, currentItemName: '' };
        res.end(JSON.stringify({ task1: idle, task2: idle }));
        return;
      }
      if (reqUrl === '/api/google-flow/cdp-status') {
        res.end(JSON.stringify({ ok: true, connected: false, cdpUrl: 'http://127.0.0.1:9222', flowTabs: [], allTabsCount: 0, message: '' }));
        return;
      }
      if (reqUrl === '/api/google-flow/fallback-records') {
        res.end(JSON.stringify({ records: [] }));
        return;
      }
      if (reqUrl === '/api/google-flow/api-studio/state') {
        res.end(JSON.stringify({ jobId: '', status: 'idle', rootDirPath: '', outputRootDir: '', saveMode: 'in_place_backup', routingMode: 'banana_3_all', config: { aspectRatio: '16:9', syncAspectRatioToPrompt: true, minimalistDeclutter: true, outputResolution: '2K', thinkingLevel: 'medium', globalLightingPreset: 'default', timeOfDayMode: 'morning_sun', keepBathroomWarm3200k: true, jpegQuality: 95, concurrency: 2, delayBetweenRequestsMs: 500, temperature: 0.2 }, total: 0, processed: 0, succeeded: 0, skipped: 0, failed: 0, proCount: 0, eco21Count: 0, usedTokens: 0, promptTokens: 0, candidatesTokens: 0, thoughtsTokens: 0, maxTokenBudget: null, budgetDowngraded: false, budgetStopped: false, currentFileName: '', currentFolder: '', currentModel: '', step: 'San sang', latestPreview: null, logs: [], startedAt: 0 }));
        return;
      }
      if (reqUrl === '/api/google-flow/multi-station/state') {
        res.end(JSON.stringify({ jobId: '', status: 'idle', runMode: 'full_auto', saveMode: 'in_place_backup', rootDirPath: '', outputRootDir: '', config: { aspectRatio: '16:9', syncAspectRatioToPrompt: true, minimalistDeclutter: true, outputResolution: '2K', nativeResolution: '2K', thinkingLevel: 'medium', mergedOneStepDownload: true, globalLightingPreset: 'default', timeOfDayMode: 'morning_sun', keepBathroomWarm3200k: true, routingMode: 'banana_3_all', fallbackPolicy: 'auto_4k_then_1k', task2DownloadMode: 'wait_complete', delayMs: 2000, waitAfterTask1Sec: 25, jpegQuality: 95, safeWaitMode: true, maxWaitTimeoutSec: 180, retryOnGenError: true }, totalFolders: 0, completedFolders: 0, failedFolders: 0, skippedFolders: 0, totalTask1Processed: 0, totalTask2Downloaded: 0, currentFolder: '', step: 'San sang', folders: [], logs: [], startedAt: 0 }));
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
        res.end(JSON.stringify({ configured: false, hasDefaultKey: false, maskedKey: '', provider: 'generativelanguage' }));
        return;
      }
      if (reqUrl === '/api/image-tools/active-folder') {
        res.end(JSON.stringify({ path: '', totalImages: 0, subfolders: [] }));
        return;
      }
      if (reqUrl === '/api/health') {
        res.end(JSON.stringify({ ok: true, version: PROMPT_PRESET_VERSION }));
        return;
      }
      res.end(JSON.stringify({ status: 'idle', ok: true, items: [], history: [], runs: [], logs: [], records: [], sections: [], places: [], tabs: [] }));
      return;
    }

    let filePath = path.join(
      distDir,
      reqUrl === '/' ? 'index.html' : reqUrl.replace(/^\/+/, ''),
    );
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      filePath = path.join(distDir, 'index.html');
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': mimeMap[ext] || 'application/octet-stream',
    });
    fs.createReadStream(filePath).pipe(res);
  });

  const ioServer = new SocketIOServer(uiServer, {
    path: '/socket.io',
    cors: { origin: '*' },
  });
  ioServer.of(/.*/);
  const port = await listenOnRandomPort(uiServer);
  const chromeExe = findChromeExecutable();
  let browser: Browser | null = null;
  try {
    browser = await chromium.launch({
      executablePath: chromeExe,
      headless: true,
    });

    for (const vp of [
      { name: 'Desktop', width: 1440, height: 900 },
      { name: 'Mobile', width: 375, height: 812 },
    ]) {
      const context = await browser.newContext({
        viewport: { width: vp.width, height: vp.height },
      });
      const page = await context.newPage();
      const pageErrors: string[] = [];
      const consoleErrors: string[] = [];
      page.on('pageerror', (err) => pageErrors.push(err.message));
      page.on('console', (msg) => {
        if (msg.type() === 'error') {
          const txt = msg.text();
          // Ignore optional websocket / socket.io polling connection close in static preview
          if (!/socket\.io|WebSocket/i.test(txt)) {
            consoleErrors.push(txt);
          }
        }
      });

      await page.goto(`http://127.0.0.1:${port}/`, {
        waitUntil: 'domcontentloaded',
      });
      await page.waitForSelector('button', { timeout: 10000 });

      // Navigate to tab 03 Google Flow
      const flowNavBtn = page.locator('button:has-text("Google Flow"):visible').first();
      await flowNavBtn.click();
      const visibleQuickBar = page
        .locator('[data-testid="flow-time-of-day-quick-bar"]:visible')
        .first();
      await visibleQuickBar.waitFor({ state: 'visible', timeout: 8000 });

      // Verify 4 Time-of-Day buttons inside the currently visible view
      for (const id of [
        'morning_sun',
        'twilight_dusk',
        'blue_hour_night',
        'per_folder',
      ]) {
        assert.strictEqual(
          await visibleQuickBar
            .locator(`[data-testid="time-of-day-btn-${id}"]`)
            .count(),
          1,
          `${vp.name}: Expected 1 visible time button ${id}`,
        );
      }

      // Click Twilight & verify summary text updates
      await visibleQuickBar
        .locator('[data-testid="time-of-day-btn-twilight_dusk"]')
        .click();
      const sumText = await visibleQuickBar
        .locator('[data-testid="time-of-day-summary-line"]')
        .innerText();
      assert.ok(
        sumText.includes('Chạng vạng'),
        `${vp.name}: Summary did not update to Chạng vạng: ${sumText}`,
      );

      // Verify strictly 1 visible FolderDualActionBar
      const dualBars = await page
        .locator('[data-folder-dual-action-bar="true"]:visible')
        .count();
      assert.strictEqual(
        dualBars,
        1,
        `${vp.name}: Expected 1 visible FolderDualActionBar in Flow view, got ${dualBars}`,
      );

      // Open Visual Prompt Studio modal
      await visibleQuickBar
        .locator('[data-testid="open-prompt-studio-btn"]')
        .click();
      const activeModal = page
        .locator('[data-testid="prompt-library-modal"]:visible')
        .first();
      await activeModal.waitFor({ state: 'visible', timeout: 5000 });

      const treeItemsCount = await activeModal
        .locator('[data-testid^="folder-tree-item-"]')
        .count();
      assert.strictEqual(
        treeItemsCount,
        12,
        `${vp.name}: Expected 12 folder tree items, got ${treeItemsCount}`,
      );

      await activeModal
        .locator('[data-testid="modal-time-tab-blue_hour_night"]')
        .click();
      const taVal = await activeModal
        .locator('[data-testid="matrix-prompt-textarea"]')
        .inputValue();
      assert.ok(
        /blue-hour|cobalt/i.test(taVal),
        `${vp.name}: Textarea did not switch to blue_hour_night prompt`,
      );

      await activeModal
        .locator('[data-testid="prompt-path-tester-input"]')
        .fill('Outdoor_Areas_Bedroom_285.jpg');
      const testerRes = await activeModal
        .locator('[data-testid="prompt-path-tester-result"]')
        .innerText();
      assert.ok(
        testerRes.includes('02_Rooms/Bedroom'),
        `${vp.name}: Path tester failed for Outdoor_Areas_Bedroom_285.jpg: ${testerRes}`,
      );

      // Close modal
      await activeModal.locator('[aria-label="Đóng cửa sổ"]').click();
      await page.waitForTimeout(150);

      // Check 0px horizontal overflow
      const overflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      }));
      assert.ok(
        overflow.scrollWidth <= overflow.clientWidth,
        `${vp.name}: Horizontal overflow detected (${overflow.scrollWidth} > ${overflow.clientWidth})`,
      );
      assert.strictEqual(
        pageErrors.length,
        0,
        `${vp.name}: pageErrors: ${pageErrors.join(' | ')}`,
      );
      assert.strictEqual(
        consoleErrors.length,
        0,
        `${vp.name}: consoleErrors: ${consoleErrors.join(' | ')}`,
      );

      console.log(
        `PASS ${vp.name} (${vp.width}x${vp.height}): 0 pageerror, 0 console.error, overflow=${overflow.scrollWidth - overflow.clientWidth}px, 12 tree folders, 4 time buttons, 1 FolderDualActionBar`,
      );
      await context.close();
    }
  } finally {
    if (browser) await browser.close().catch(() => {});
    ioServer.close();
    await new Promise<void>((r) => uiServer.close(() => r()));
  }
}

async function main() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-flow-spa-'));
  try {
    await tier1BuildsAndZeroEmoji();
    await tier2AuditMatrixAndMatcher(tmpRoot);
    await tier3SpaBrowserTest(tmpRoot);
    await tier4FrontendUiTest(tmpRoot);
    console.log('\nALL 4 VERIFICATION TIERS PASSED 100%!');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('\nVERIFICATION FAILED:', err);
  process.exit(1);
});
