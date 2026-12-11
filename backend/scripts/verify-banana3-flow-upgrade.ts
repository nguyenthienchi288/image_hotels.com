import * as assert from 'assert';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { chromium, Browser } from 'playwright-core';
import { Server as SocketIOServer } from 'socket.io';
import sharp from 'sharp';
import * as ts from 'typescript';
import { ensureBanana3SettingsConfigured } from '../src/google-flow/flow-popover.utils';
import {
  BEDDING_FLAT_PROMPT,
  PROMPT_PRESET_VERSION,
  ROOM_PROMPT_PRESETS,
  SINGLE_FLOW_DEFAULT_MINIMALIST_PROMPT,
} from '../src/google-flow/nano-banana-prompts';
import { PromptLibraryService } from '../src/google-flow/prompt-library.service';
import { FlowNavigationSubservice } from '../src/google-flow/subservices/flow-navigation.subservice';
import { FlowPromptRunnerSubservice } from '../src/google-flow/subservices/flow-prompt-runner.subservice';
import { FlowUpscaleDownloaderSubservice } from '../src/google-flow/subservices/flow-upscale-downloader.subservice';
import { SceneCategoryKey } from '../src/image-tools/scene-classifier.types';

const WORKSPACE_ROOT = path.resolve(__dirname, '..', '..');

const MODIFIED_AND_NEW_FILES = [
  'backend/src/selectors/google-flow.selectors.ts',
  'backend/src/common/chrome-9222-manager.service.ts',
  'backend/src/google-flow/flow-popover.utils.ts',
  'backend/src/google-flow/safe-wait-evaluator.ts',
  'backend/src/google-flow/google-flow.types.ts',
  'backend/src/google-flow/multi-folder-ultra.types.ts',
  'backend/src/google-flow/nano-banana-api.types.ts',
  'backend/src/google-flow/prompt-library.types.ts',
  'backend/src/google-flow/google-flow.service.ts',
  'backend/src/google-flow/multi-folder-ultra.service.ts',
  'backend/src/google-flow/nano-banana-api.service.ts',
  'backend/src/google-flow/nano-banana-prompts.ts',
  'backend/src/google-flow/prompt-library.service.ts',
  'backend/src/google-flow/subservices/flow-subservice.types.ts',
  'backend/src/google-flow/subservices/flow-navigation.subservice.ts',
  'backend/src/google-flow/subservices/flow-prompt-runner.subservice.ts',
  'backend/src/google-flow/subservices/flow-upscale-downloader.subservice.ts',
  'backend/scripts/verify-banana3-flow-upgrade.ts',
  'frontend/src/config/bentoUiMasterConfig.ts',
  'frontend/src/utils/minimalistPrompts.ts',
  'frontend/src/types.ts',
  'frontend/src/components/GoogleFlowAutomation.tsx',
  'frontend/src/components/MultiFolderUltraStation.tsx',
  'frontend/src/components/NanoBananaApiStudio.tsx',
  'frontend/src/components/PromptLibraryModal.tsx',
  'frontend/src/components/flow/FlowChromeStatusBar.tsx',
  'frontend/src/components/flow/FlowAlternativeExportsList.tsx',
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
  throw new Error('Khong tim thay trinh duyet Chrome/Edge tren may de chay kiem thu.');
}

function logBanner(title: string): void {
  console.log('\n============================================================');
  console.log(title);
  console.log('============================================================');
}

function buildAngularFlowMockHtml(): string {
  return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <title>Google Flow Mock Angular</title>
  <style>
    * { box-sizing: border-box; font-family: Arial, sans-serif; }
    body { margin: 0; background: #121316; color: #f1f5f9; }
    .hidden { display: none !important; }
    flow-navigation-header {
      display: flex; align-items: center; justify-content: space-between;
      height: 60px; padding: 0 16px; border-bottom: 1px solid #2a2d34; background: #181a1f;
    }
    .header-left { display: flex; align-items: center; gap: 12px; }
    .header-right-container { display: flex; align-items: center; gap: 10px; }
    .header-title-heading { font-size: 16px; font-weight: 700; }
    flow-editor-page { display: block; min-height: calc(100vh - 60px); }
    .workspace-grid { display: flex; min-height: calc(100vh - 60px); }
    .canvas-col { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; padding: 24px; gap: 16px; }
    flow-editor-history-panel { width: 220px; border-left: 1px solid #2a2d34; padding: 12px; display: flex; flex-direction: column; gap: 10px; }
    flow-editor-history-step-image { border: 2px solid #334155; border-radius: 8px; padding: 4px; background: #1e293b; }
    flow-editor-history-step-image.selected { border-color: #6366f1; }
    flow-editor-history-step-image img { width: 100%; height: 80px; object-fit: cover; display: block; border-radius: 4px; }
    flow-image-editor img.read-only-image { max-width: 680px; width: 100%; height: auto; border-radius: 12px; display: block; background: #000; }
    flow-edit-image-prompt-box { width: 100%; max-width: 720px; background: #1e2028; border: 1px solid #334155; border-radius: 16px; padding: 14px; }
    .ProseMirror { min-height: 54px; padding: 10px; border-radius: 10px; border: 1px solid #475569; background: #0f172a; color: #fff; outline: none; }
    .prompt-footer { display: flex; align-items: center; justify-content: space-between; margin-top: 10px; gap: 10px; }
    button { cursor: pointer; border-radius: 10px; border: 1px solid #475569; background: #262933; color: #f8fafc; padding: 8px 14px; font-weight: 600; }
    button.primary { background: #4f46e5; border-color: #4f46e5; }
    button[disabled], button.mat-mdc-button-disabled { opacity: 0.4; cursor: not-allowed; }
    .cdk-overlay-container { position: fixed; inset: 0; pointer-events: none; z-index: 9999; }
    .settings-content-overlay, .mat-mdc-menu-panel {
      pointer-events: auto; position: fixed; top: 120px; right: 240px;
      background: #1f2430; border: 1px solid #475569; border-radius: 14px; padding: 14px; min-width: 280px;
      box-shadow: 0 20px 50px rgba(0,0,0,0.5); display: flex; flex-direction: column; gap: 10px;
    }
    .flow-model-picker-panel { top: 180px; right: 260px; z-index: 10010; }
    .aspect-ratio-menu-panel { top: 210px; right: 260px; z-index: 10020; }
    .download-res-menu { top: 68px; right: 24px; z-index: 10030; }
    .mobile-more-menu { top: 68px; right: 16px; z-index: 10025; }
    .mat-mdc-menu-item, flow-menu-item { display: flex; align-items: center; justify-content: space-between; padding: 8px 10px; border-radius: 8px; }
    .flow-toggle-active, [aria-pressed="true"], [aria-checked="true"] { background: #4f46e5 !important; border-color: #818cf8 !important; }
    .project-grid { display: grid; grid-template-columns: repeat(2, minmax(220px, 1fr)); gap: 16px; padding: 24px; }
    flow-tile-container { display: block; border: 1px solid #334155; border-radius: 12px; padding: 10px; background: #1e2028; cursor: pointer; }
    flow-tile-container img { width: 100%; height: 140px; object-fit: cover; border-radius: 8px; display: block; }
  </style>
</head>
<body>
<aisandbox-root>
  <flow-project-shell>
    <flow-navigation-header>
      <div class="header-left">
        <button type="button" class="back-button" aria-label="Quay lại dự án">Quay lại</button>
        <div class="editable-text-sizer header-title-heading">Dining_Food_001.jpg</div>
      </div>
      <div class="header-right-container">
        <button type="button" id="headerDownloadBtn" aria-label="Tải xuống">
          <mat-icon>download</mat-icon> Tải xuống
        </button>
        <button type="button" id="mobileMoreBtn" class="hidden" aria-label="Tuỳ chọn khác">
          <mat-icon>more_vert</mat-icon>
        </button>
      </div>
    </flow-navigation-header>

    <div id="gridView" class="project-grid hidden">
      <flow-tile-container data-media-id="media-001" data-filename="Dining_Food_001.jpg">
        <flow-image-tile>
          <img data-media-id="media-001" alt="Dining_Food_001.jpg" src="/asb/src-portrait=s0" />
          <div>Dining_Food_001.jpg</div>
        </flow-image-tile>
      </flow-tile-container>
      <flow-tile-container data-media-id="media-002" data-filename="Bedroom_002.jpg">
        <flow-image-tile>
          <img data-media-id="media-002" alt="Bedroom_002.jpg" src="/asb/src-portrait=s0" />
          <div>Bedroom_002.jpg</div>
        </flow-image-tile>
      </flow-tile-container>
    </div>

    <flow-editor-page id="editorPage" class="">
      <div class="workspace-grid">
        <div class="canvas-col">
          <flow-image-editor>
            <img id="mainEditorImg" class="read-only-image" src="/asb/src-portrait=s0" alt="Editor canvas" />
          </flow-image-editor>

          <div id="viewModeActions" style="display:flex; gap:10px;">
            <button type="button" id="enterEditModeBtn">Chỉnh sửa</button>
            <button type="button" id="animateBtn">Tạo ảnh động</button>
          </div>

          <flow-edit-image-prompt-box id="promptBox" class="hidden">
            <flow-base-prompt-box>
              <flow-rich-text-editor>
                <div class="prosemirror-editor">
                  <div id="proseMirrorInput" class="ProseMirror" contenteditable="true" role="textbox" aria-label="Bạn muốn thay đổi điều gì?"></div>
                </div>
              </flow-rich-text-editor>
              <div class="prompt-footer">
                <button type="button" class="clear-button hidden" id="clearPromptBtn">Xóa</button>
                <button type="button" class="settings-trigger-button" id="settingsTriggerBtn" aria-label="Điều kiện kích hoạt cài đặt">
                  <span class="settings-summary" id="settingsSummaryLabel"></span>
                </button>
                <flow-generate-icon-button>
                  <button type="button" id="generateBtn" class="generate-icon-button mat-mdc-button-disabled primary" disabled aria-label="Bắt đầu tạo">Bắt đầu tạo</button>
                </flow-generate-icon-button>
              </div>
            </flow-base-prompt-box>
          </flow-edit-image-prompt-box>
        </div>

        <flow-editor-history-panel aria-label="Nhật ký">
          <div style="font-size:12px; color:#94a3b8; font-weight:700;">Nhật ký chỉnh sửa</div>
          <div id="historyStepsContainer" style="display:flex; flex-direction:column; gap:8px;">
            <flow-editor-history-step-image data-step="0" style="aspect-ratio: 3/4;">
              <img src="/asb/src-portrait=s0" alt="Original source" />
            </flow-editor-history-step-image>
          </div>
          <div class="hidden" id="pendingContainer"></div>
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
    editMode: false,
    stepCount: 1,
    hasGenuineInput: false,
  };

  function updateSummary() {
    var summary = document.getElementById('settingsSummaryLabel');
    summary.textContent = BANANA_GLYPH + ' ' + state.model + ' | ' + state.aspect + ' | ' + state.resolution + ' | ' + state.thinking;
  }

  function syncViewportLayout() {
    var editorPage = document.getElementById('editorPage');
    var headerDl = document.getElementById('headerDownloadBtn');
    var mobileMore = document.getElementById('mobileMoreBtn');
    if (window.innerWidth <= 900) {
      editorPage.classList.add('is-mobile');
      headerDl.classList.add('hidden');
      mobileMore.classList.remove('hidden');
    } else {
      editorPage.classList.remove('is-mobile');
      headerDl.classList.remove('hidden');
      mobileMore.classList.add('hidden');
    }
  }

  function syncRoute() {
    var path = window.location.pathname;
    var gridView = document.getElementById('gridView');
    var editorPage = document.getElementById('editorPage');
    var titleEl = document.querySelector('.header-title-heading');
    if (/\\/edit\\//i.test(path)) {
      gridView.classList.add('hidden');
      editorPage.classList.remove('hidden');
      var mediaId = (path.match(/\\/edit\\/([^/?#]+)/i) || [])[1] || 'media-001';
      titleEl.textContent = mediaId === 'media-002' ? 'Bedroom_002.jpg' : 'Dining_Food_001.jpg';
    } else {
      gridView.classList.remove('hidden');
      editorPage.classList.add('hidden');
      titleEl.textContent = 'Hotel Project 01';
    }
  }

  function closeOverlays() {
    document.getElementById('overlayContainer').innerHTML = '';
  }

  function openAspectSubmenu(onDone) {
    var container = document.getElementById('overlayContainer');
    var old = container.querySelector('.aspect-ratio-menu-panel');
    if (old) old.remove();
    var panel = document.createElement('div');
    panel.className = 'aspect-ratio-menu-panel mat-mdc-menu-panel';
    panel.setAttribute('role', 'menu');
    var items = ['Gốc', '16:9 Màn hình rộng', '3:2', '4:3', '21:9', '1:1', '9:16'];
    items.forEach(function (label) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mat-mdc-menu-item';
      btn.setAttribute('role', 'menuitem');
      btn.innerHTML = '<span class="label">' + label + '</span>';
      if (state.aspect === label || (label.startsWith('16:9') && state.aspect === '16:9')) {
        btn.setAttribute('aria-checked', 'true');
      }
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
    var old = container.querySelector('.flow-model-picker-panel');
    if (old) old.remove();
    var panel = document.createElement('div');
    panel.className = 'flow-model-picker-panel mat-mdc-menu-panel';
    panel.setAttribute('role', 'menu');
    ['Nano Banana 3', 'Nano Banana 2.1', 'Nano Banana 2 Lite', 'Nano Banana Pro'].forEach(function (m) {
      var item = document.createElement('flow-menu-item');
      item.className = 'mat-mdc-menu-item';
      item.setAttribute('role', 'menuitem');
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
      modelRow.id = 'popoverModelBtn';
      modelRow.innerHTML = '<span>Model: ' + BANANA_GLYPH + ' ' + state.model + '</span>';
      modelRow.addEventListener('click', function () {
        openModelSubmenu(renderOverlay);
      });
      overlay.appendChild(modelRow);

      var resGroup = document.createElement('div');
      resGroup.className = 'flow-toggles';
      ['1K', '2K'].forEach(function (r) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'mat-button-toggle-button' + (state.resolution === r ? ' flow-toggle-active' : '');
        b.setAttribute('aria-pressed', state.resolution === r ? 'true' : 'false');
        b.textContent = r;
        b.addEventListener('click', function () {
          state.resolution = r;
          updateSummary();
          renderOverlay();
        });
        resGroup.appendChild(b);
      });
      overlay.appendChild(resGroup);

      var ratioRow = document.createElement('button');
      ratioRow.type = 'button';
      ratioRow.id = 'popoverAspectBtn';
      ratioRow.innerHTML = '<mat-icon>crop_original</mat-icon> <span>Tỷ lệ: ' + state.aspect + '</span>';
      ratioRow.addEventListener('click', function () {
        openAspectSubmenu(renderOverlay);
      });
      overlay.appendChild(ratioRow);

      var thinkLabel = document.createElement('div');
      thinkLabel.textContent = 'Cấp độ tư duy';
      overlay.appendChild(thinkLabel);
      var thinkGroup = document.createElement('div');
      thinkGroup.className = 'flow-toggles';
      ['Thấp', 'Trung bình', 'Cao'].forEach(function (t) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'mat-button-toggle-button' + (state.thinking === t ? ' flow-toggle-active' : '');
        b.setAttribute('aria-pressed', state.thinking === t ? 'true' : 'false');
        b.textContent = t;
        b.addEventListener('click', function () {
          state.thinking = t;
          updateSummary();
          renderOverlay();
        });
        thinkGroup.appendChild(b);
      });
      overlay.appendChild(thinkGroup);
    }

    renderOverlay();
    container.appendChild(overlay);
  }

  function triggerDownloadFile(resLabel) {
    var a = document.createElement('a');
    a.href = '/download/mock-gen-001?res=' + encodeURIComponent(resLabel);
    a.download = 'Dining_Food_001.jpg';
    document.body.appendChild(a);
    a.click();
    a.remove();
    closeOverlays();
  }

  function openDownloadResolutionMenu() {
    var container = document.getElementById('overlayContainer');
    container.innerHTML = '';
    var menu = document.createElement('div');
    menu.className = 'mat-mdc-menu-panel flow-menu-panel download-res-menu';
    menu.setAttribute('role', 'menu');
    ['2K (2720x1530)', '4K', '1K'].forEach(function (lbl) {
      var item = document.createElement('button');
      item.type = 'button';
      item.className = 'mat-mdc-menu-item';
      item.setAttribute('role', 'menuitem');
      item.textContent = lbl;
      item.addEventListener('click', function () {
        triggerDownloadFile(lbl);
      });
      menu.appendChild(item);
    });
    container.appendChild(menu);
  }

  document.getElementById('settingsTriggerBtn').addEventListener('click', function () {
    openSettingsPopover();
  });

  document.getElementById('enterEditModeBtn').addEventListener('click', function () {
    state.editMode = true;
    document.getElementById('viewModeActions').classList.add('hidden');
    document.getElementById('promptBox').classList.remove('hidden');
  });

  var pm = document.getElementById('proseMirrorInput');
  var genBtn = document.getElementById('generateBtn');
  pm.addEventListener('input', function () {
    state.hasGenuineInput = true;
    var txt = (pm.innerText || '').trim();
    if (txt.length > 0 && state.hasGenuineInput) {
      genBtn.disabled = false;
      genBtn.classList.remove('mat-mdc-button-disabled');
    } else {
      genBtn.disabled = true;
      genBtn.classList.add('mat-mdc-button-disabled');
    }
  });

  genBtn.addEventListener('click', function () {
    if (genBtn.disabled) return;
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
      var aspectStr = state.aspect === '9:16' ? '9/16' : '16/9';
      step.setAttribute('style', 'aspect-ratio: ' + aspectStr + ';');
      step.innerHTML =
        '<flow-expandable-prompt>Done</flow-expandable-prompt>' +
        '<img src="/asb/mock-gen-001=s0" alt="Generated" />' +
        '<flow-image-edit-history-hotbar><button type="button" aria-label="Tải xuống">Tải xuống</button></flow-image-edit-history-hotbar>';
      historyPanel.appendChild(step);
      var mainImg = document.getElementById('mainEditorImg');
      mainImg.src = '/asb/mock-gen-001=s0?v=' + Date.now();
    }, 300);
  });

  document.getElementById('headerDownloadBtn').addEventListener('click', function () {
    openDownloadResolutionMenu();
  });

  document.getElementById('mobileMoreBtn').addEventListener('click', function () {
    var container = document.getElementById('overlayContainer');
    container.innerHTML = '';
    var menu = document.createElement('div');
    menu.className = 'mat-mdc-menu-panel flow-menu-panel mobile-more-menu';
    menu.setAttribute('role', 'menu');
    var dlItem = document.createElement('button');
    dlItem.type = 'button';
    dlItem.className = 'mat-mdc-menu-item';
    dlItem.setAttribute('role', 'menuitem');
    dlItem.textContent = 'Tải xuống';
    dlItem.addEventListener('click', function () {
      openDownloadResolutionMenu();
    });
    menu.appendChild(dlItem);
    container.appendChild(menu);
  });

  document.querySelectorAll('flow-tile-container').forEach(function (tile) {
    tile.addEventListener('click', function () {
      var id = tile.getAttribute('data-media-id');
      window.history.pushState({}, '', '/project/proj-01/edit/' + id);
      syncRoute();
    });
  });

  document.querySelector('.back-button').addEventListener('click', function () {
    window.history.pushState({}, '', '/project/proj-01');
    syncRoute();
  });

  window.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape') closeOverlays();
  });
  window.addEventListener('resize', syncViewportLayout);

  updateSummary();
  syncViewportLayout();
  syncRoute();
})();
</script>
</body>
</html>`;
}

async function runTier1(): Promise<Record<string, unknown>> {
  logBanner('TIER 1: Compile Artifacts, Zero-Emoji Audit & Bento Config Check');

  const requiredDist = [
    'backend/dist/main.js',
    'frontend/dist/index.html',
  ];
  for (const rel of requiredDist) {
    const full = path.join(WORKSPACE_ROOT, rel);
    assert.ok(fs.existsSync(full), `Thieu artifact build: ${rel}`);
    console.log(`[OK] Build artifact: ${rel}`);
  }

  const emojiRe = /[\p{Extended_Pictographic}\u{2190}-\u{21FF}\u{2600}-\u{27BF}]/gu;
  for (const rel of MODIFIED_AND_NEW_FILES) {
    const full = path.join(WORKSPACE_ROOT, rel);
    assert.ok(fs.existsSync(full), `Khong tim thay file: ${rel}`);
    const content = fs.readFileSync(full, 'utf8');
    const matches = content.match(emojiRe);
    assert.strictEqual(
      matches ? matches.length : 0,
      0,
      `Phat hien ky tu emoji/icon trong ${rel}: ${JSON.stringify(matches)}`,
    );
  }
  console.log(`[OK] Zero-emoji audit passed on ${MODIFIED_AND_NEW_FILES.length} files (0 symbols).`);

  const bentoSrc = fs.readFileSync(
    path.join(WORKSPACE_ROOT, 'frontend/src/config/bentoUiMasterConfig.ts'),
    'utf8',
  );
  for (const requiredText of [
    'Nano Banana 3',
    'Độ phân giải gốc: 2K / 1K',
    'Cấp độ tư duy',
    'Thấp',
    'Trung bình',
    'Cao',
    'Chế độ Gộp 1 Bước: Tạo & Tải thẳng 2K',
    'Khôi phục bộ Prompt chuẩn Nano Banana 3',
  ]) {
    assert.ok(
      bentoSrc.includes(requiredText),
      `Thieu nhan UI bat buoc trong bentoUiMasterConfig.ts: ${requiredText}`,
    );
  }
  console.log('[OK] Bento Master Config labels verified.');
  return { filesAudited: MODIFIED_AND_NEW_FILES.length, emojisFound: 0 };
}

async function runTier2(
  browser: Browser,
  tmpRoot: string,
): Promise<Record<string, unknown>> {
  logBanner('TIER 2: Angular DOM Mock (ProseMirror + Nano Banana 3 + 16:9 + 2K + .is-mobile + =s0)');

  const gen2kJpg = await sharp({
    create: {
      width: 2720,
      height: 1530,
      channels: 3,
      background: { r: 214, g: 198, b: 176 },
    },
  })
    .jpeg({ quality: 92 })
    .toBuffer();

  const srcPortraitJpg = await sharp({
    create: {
      width: 1080,
      height: 1440,
      channels: 3,
      background: { r: 120, g: 130, b: 145 },
    },
  })
    .jpeg({ quality: 82 })
    .toBuffer();

  const mockHtml = buildAngularFlowMockHtml();
  const mockServer = http.createServer((req, res) => {
    const urlPath = (req.url || '/').split('?')[0];
    if (urlPath === '/asb/mock-gen-001=s0') {
      res.writeHead(200, { 'Content-Type': 'image/jpeg' });
      res.end(gen2kJpg);
      return;
    }
    if (urlPath === '/download/mock-gen-001') {
      res.writeHead(200, {
        'Content-Type': 'image/jpeg',
        'Content-Disposition': 'attachment; filename="Dining_Food_001.jpg"',
      });
      res.end(gen2kJpg);
      return;
    }
    if (urlPath === '/asb/src-portrait=s0') {
      res.writeHead(200, { 'Content-Type': 'image/jpeg' });
      res.end(srcPortraitJpg);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(mockHtml);
  });

  await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  const addr = mockServer.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const nav = new FlowNavigationSubservice();
  const runner = new FlowPromptRunnerSubservice(nav);
  const downloader = new FlowUpscaleDownloaderSubservice(nav);
  const fakeCtrl = { paused: false, stopped: false, resumeResolver: null };

  try {
    // 1. Desktop (1280x840)
    const desktopCtx = await browser.newContext({
      viewport: { width: 1280, height: 840 },
      acceptDownloads: true,
    });
    const page = await desktopCtx.newPage();

    await page.goto(`${baseUrl}/project/proj-01`, { waitUntil: 'domcontentloaded' });
    const gridItems = await nav.collectProjectGridItems(page);
    assert.ok(gridItems.length === 2, `Expected 2 grid tiles, got ${gridItems.length}`);
    assert.strictEqual(gridItems[0].mediaId, 'media-001');

    const opened = await nav.openProjectMediaItem(page, gridItems[0]);
    assert.ok(opened && /\/edit\/media-001/i.test(page.url()), 'Failed to navigate to /edit/media-001');

    const fileName = await nav.readEditorOriginalFileName(page);
    assert.strictEqual(fileName, 'Dining_Food_001.jpg', `Unexpected filename: ${fileName}`);

    // Click Edit button from View Mode
    const editActive = await runner.ensureEditModeActive(page, fakeCtrl);
    assert.ok(editActive, 'ProseMirror box did not appear after clicking Chinh sua');

    // Configure Settings Popover: Nano Banana 3 + 16:9 + 2K + Trung binh
    const cfgRes = await ensureBanana3SettingsConfigured(page, {
      targetModel: 'Nano Banana 3',
      targetAspectRatio: '16:9',
      targetResolution: '2K',
      thinkingLevel: 'medium',
      enforceAspectRatio: true,
    });
    assert.ok(cfgRes.ok, `ensureBanana3SettingsConfigured failed: ${JSON.stringify(cfgRes)}`);
    assert.strictEqual(cfgRes.thinkingConfirmed, true, 'Thinking level Trung binh not confirmed');
    assert.strictEqual(cfgRes.resolutionConfirmed, true, 'Resolution 2K not confirmed');
    assert.strictEqual(cfgRes.ratioConfirmed, true, 'Aspect ratio 16:9 not confirmed');

    // Inject prompt into ProseMirror and verify send button unlocks
    const promptTxt = ROOM_PROMPT_PRESETS.dining_area.defaultPrompt;
    const injectRes = await runner.injectPromptIntoProseMirror(page, promptTxt, fakeCtrl);
    assert.ok(injectRes.ok && injectRes.sendUnlocked, `ProseMirror injection/unlock failed: ${JSON.stringify(injectRes)}`);

    const snap = await runner.capturePreSubmitSnapshot(page);
    const sendBtn = await runner.findEditorSendButton(page);
    assert.ok(sendBtn, 'Generate button not found');
    await sendBtn.click();

    const waitRes = await runner.waitForCurrentImageGenerationComplete(
      page,
      snap,
      {
        ctrl: fakeCtrl,
        imageName: fileName,
        currentIndex: 1,
        totalLabel: '1',
        maxWaitTimeoutSec: 20,
        delayAfterCompleteMs: 100,
      },
    );
    assert.strictEqual(waitRes.status, 'completed', `Generation completion not detected: ${waitRes.reason}`);
    assert.strictEqual(waitRes.actualWidth, 2720);
    assert.strictEqual(waitRes.actualHeight, 1530);

    const desktopOutDir = path.join(tmpRoot, 'dl_desktop');
    const dlDesktop = await downloader.downloadCurrentEditorImageMultiLayer(page, {
      originalFileName: fileName,
      saveDirectory: desktopOutDir,
      targetResolution: '2K',
      require16x9: true,
    });
    assert.ok(dlDesktop.ok && dlDesktop.layerUsed === 'desktop_ui', `Desktop download failed: ${JSON.stringify(dlDesktop)}`);
    assert.strictEqual(dlDesktop.savedFileName, 'Dining_Food_001.jpg');
    assert.strictEqual(dlDesktop.width, 2720);
    assert.strictEqual(dlDesktop.height, 1530);
    await desktopCtx.close();

    // 2. Compact .is-mobile (800x840) + more_vert menu + Layer 2 =s0 fetch fallback
    const mobileCtx = await browser.newContext({
      viewport: { width: 800, height: 840 },
      acceptDownloads: true,
    });
    const mPage = await mobileCtx.newPage();
    await mPage.goto(`${baseUrl}/project/proj-01/edit/media-001`, { waitUntil: 'domcontentloaded' });
    const hasMobileClass = await mPage.evaluate(() =>
      Boolean(document.querySelector('flow-editor-page')?.classList.contains('is-mobile')),
    );
    assert.ok(hasMobileClass, '.is-mobile class missing at 800px width');

    await runner.ensureEditModeActive(mPage, fakeCtrl);
    await ensureBanana3SettingsConfigured(mPage, {
      targetModel: 'Nano Banana 3',
      targetAspectRatio: '16:9',
      targetResolution: '2K',
      thinkingLevel: 'medium',
      enforceAspectRatio: true,
    });
    await runner.injectPromptIntoProseMirror(mPage, promptTxt, fakeCtrl);
    const mSnap = await runner.capturePreSubmitSnapshot(mPage);
    const mSend = await runner.findEditorSendButton(mPage);
    await mSend!.click();
    const mWait = await runner.waitForCurrentImageGenerationComplete(mPage, mSnap, {
      ctrl: fakeCtrl,
      imageName: 'Dining_Food_001.jpg',
      currentIndex: 1,
      totalLabel: '1',
      maxWaitTimeoutSec: 20,
      delayAfterCompleteMs: 100,
    });
    assert.strictEqual(mWait.status, 'completed', 'Mobile generation completion failed');

    const mobileOutDir = path.join(tmpRoot, 'dl_mobile');
    const dlMobile = await downloader.downloadCurrentEditorImageMultiLayer(mPage, {
      originalFileName: 'Dining_Food_001.jpg',
      saveDirectory: mobileOutDir,
      targetResolution: '2K',
      require16x9: true,
    });
    assert.ok(dlMobile.ok && dlMobile.layerUsed === 'mobile_more_menu', `Mobile more_vert download failed: ${JSON.stringify(dlMobile)}`);

    const fallbackOutDir = path.join(tmpRoot, 'dl_fallback');
    const dlFallback = await downloader.downloadCurrentEditorImageMultiLayer(mPage, {
      originalFileName: 'Dining_Food_001.jpg',
      saveDirectory: fallbackOutDir,
      targetResolution: '2K',
      require16x9: true,
      skipUiClickForFallbackTest: true,
    });
    assert.ok(dlFallback.ok && dlFallback.layerUsed === 'direct_s0_fetch', `Layer 2 =s0 fetch fallback failed: ${JSON.stringify(dlFallback)}`);
    const fallbackMeta = await sharp(dlFallback.savedPath).metadata();
    assert.strictEqual(fallbackMeta.width, 2720);
    assert.strictEqual(fallbackMeta.height, 1530);

    await mobileCtx.close();

    console.log('[OK] Desktop 1280x840 & .is-mobile 800x840 + Layer 2 =s0 fallback (2720x1530) passed!');
    return {
      desktopResolution: `${dlDesktop.width}x${dlDesktop.height}`,
      mobileLayer: dlMobile.layerUsed,
      fallbackLayer: dlFallback.layerUsed,
      savedFile: dlDesktop.savedFileName,
    };
  } finally {
    await new Promise<void>((resolve) => mockServer.close(() => resolve()));
  }
}

async function runTier3(tmpRoot: string): Promise<Record<string, unknown>> {
  logBanner('TIER 3: Nano Banana 3 Prompt Quality Audit & PromptLibrary Auto-Upgrade');

  assert.strictEqual(PROMPT_PRESET_VERSION, 'v5_nano_banana_3');

  const allEntries: Array<{ name: string; prompt: string }> = (
    Object.entries(ROOM_PROMPT_PRESETS) as Array<[SceneCategoryKey, { defaultPrompt: string }]>
  ).map(([k, v]) => ({ name: k, prompt: v.defaultPrompt }));
  allEntries.push({ name: 'bedding_flat', prompt: BEDDING_FLAT_PROMPT });
  allEntries.push({ name: 'general_default', prompt: SINGLE_FLOW_DEFAULT_MINIMALIST_PROMPT });

  for (const item of allEntries) {
    const wc = item.prompt.split(/\s+/).filter(Boolean).length;
    assert.ok(wc >= 100 && wc <= 135, `Prompt "${item.name}" has ${wc} words (expected 100-135)`);
    assert.ok(/16:9/i.test(item.prompt), `Prompt "${item.name}" missing 16:9`);
    assert.ok(/iPhone 18 Pro Max/i.test(item.prompt), `Prompt "${item.name}" missing iPhone 18 Pro Max`);
  }

  for (const nonRoomKey of ['dining_area', 'dining_food', 'exterior', 'public_areas', 'surrounding_views'] as const) {
    const p = ROOM_PROMPT_PRESETS[nonRoomKey].defaultPrompt;
    assert.ok(!/toilet|bathtub|mattress|stove/i.test(p), `Cross-room leak found in ${nonRoomKey}: ${p}`);
  }
  assert.ok(/zero wrinkles/i.test(ROOM_PROMPT_PRESETS.bedroom.defaultPrompt), 'bedroom missing zero wrinkles');
  assert.ok(/zero wrinkles/i.test(BEDDING_FLAT_PROMPT), 'bedding_flat missing zero wrinkles');
  assert.ok(/3200K/i.test(ROOM_PROMPT_PRESETS.bathroom.defaultPrompt), 'bathroom missing 3200K warm lock');

  // Verify PromptLibraryService auto-upgrades legacy boilerplate overrides while preserving custom templates
  const testLibPath = path.join(tmpRoot, 'test-prompt-library.json');
  fs.writeFileSync(
    testLibPath,
    JSON.stringify({
      version: 1,
      updatedAt: 1000,
      overrides: {
        bedroom: {
          prompt: 'Strictly preserve 100% of the exact room architecture with beds, mattresses, kitchen stove, toilet.',
          updatedAt: 1000,
        },
        kitchen: {
          prompt: 'My manual custom kitchen prompt written by operator for hotel XYZ.',
          updatedAt: 1000,
        },
      },
      customTemplates: [
        {
          id: 'custom_hotel_1',
          labelVi: 'Phong Ngu Dac Biet',
          icon: String.fromCodePoint(0x1F6CF),
          categoryKey: 'bedroom',
          prompt: 'Custom operator prompt preserved cleanly.',
          isQuickPreset: true,
          updatedAt: 1000,
        },
      ],
    }),
    'utf8',
  );

  const libSvc = new PromptLibraryService(testLibPath);
  const res = libSvc.listTemplates();
  assert.strictEqual(res.version, 'v5_nano_banana_3');
  const upgradedBedroom = res.templates.find((t) => t.id === 'bedroom')!;
  const manualKitchen = res.templates.find((t) => t.id === 'kitchen')!;
  const preservedCustom = res.templates.find((t) => t.id === 'custom_hotel_1')!;
  const beddingFlatTpl = res.templates.find((t) => t.id === 'bedding_flat')!;
  assert.strictEqual(upgradedBedroom.isModified, false, 'Legacy boilerplate override should auto-upgrade to v5 default');
  assert.strictEqual(manualKitchen.isModified, true, 'Genuine manual override should be preserved');
  assert.strictEqual(preservedCustom.icon, '', 'Custom emoji icon should be stripped cleanly');
  assert.ok(Boolean(beddingFlatTpl), 'bedding_flat template missing');

  const resetRes = libSvc.resetAllDefaults(true);
  assert.ok(resetRes.templates.some((t) => t.id === 'custom_hotel_1'), 'Custom template lost on resetAllDefaults(true)');
  assert.strictEqual(resetRes.templates.find((t) => t.id === 'kitchen')!.isModified, false);

  // Verify frontend minimalistPrompts.ts matches Nano Banana 3 specs cleanly
  const feSrc = fs.readFileSync(
    path.join(WORKSPACE_ROOT, 'frontend/src/utils/minimalistPrompts.ts'),
    'utf8',
  );
  const feJs = ts.transpileModule(feSrc, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const feMod: { exports: Record<string, any> } = { exports: {} };
  const feFn = new Function('require', 'module', 'exports', feJs);
  feFn(() => ({}), feMod, feMod.exports);
  assert.strictEqual(feMod.exports.PROMPT_PRESET_VERSION, 'v5_nano_banana_3');
  const fePresets = feMod.exports.SINGLE_FLOW_QUICK_PRESETS as Array<{ id: string; prompt: string }>;
  assert.ok(Array.isArray(fePresets) && fePresets.length >= 9, 'Frontend presets < 9');
  for (const fp of fePresets) {
    const wc = fp.prompt.split(/\s+/).filter(Boolean).length;
    assert.ok(wc >= 100 && wc <= 135, `Frontend preset "${fp.id}" has ${wc} words (expected 100-135)`);
    assert.ok(/16:9/i.test(fp.prompt) && /iPhone 18 Pro Max/i.test(fp.prompt), `Frontend preset "${fp.id}" missing 16:9 or iPhone 18 Pro Max`);
    if (['dining_area', 'public_areas', 'exterior', 'surrounding_views'].includes(fp.id)) {
      assert.ok(!/toilet|bathtub|mattress|stove/i.test(fp.prompt), `Frontend preset "${fp.id}" cross-room leak`);
    }
    if (['bedroom', 'bedding_flat'].includes(fp.id)) {
      assert.ok(/zero wrinkles/i.test(fp.prompt), `Frontend preset "${fp.id}" missing zero wrinkles`);
    }
    if (fp.id === 'bathroom') {
      assert.ok(/3200K/i.test(fp.prompt), 'Frontend bathroom missing 3200K');
    }
  }

  console.log(`[OK] Audited ${allEntries.length} backend + ${fePresets.length} frontend Nano Banana 3 prompts (all 100-135w, zero cross-room terms) + PromptLibraryService auto-upgrade.`);
  return { backendPromptsAudited: allEntries.length, frontendPresetsAudited: fePresets.length, crossRoomLeaks: 0 };
}

function getMimeType(filePath: string): string {
  if (filePath.endsWith('.html')) return 'text/html; charset=utf-8';
  if (filePath.endsWith('.js')) return 'application/javascript; charset=utf-8';
  if (filePath.endsWith('.css')) return 'text/css; charset=utf-8';
  if (filePath.endsWith('.svg')) return 'image/svg+xml';
  if (filePath.endsWith('.json')) return 'application/json';
  return 'application/octet-stream';
}

async function runTier4(browser: Browser): Promise<Record<string, unknown>> {
  logBanner('TIER 4: Bento Grid UI Audit at 1440x900 & 375x812 (Zero Errors, Zero Overflow)');

  const distDir = path.join(WORKSPACE_ROOT, 'frontend', 'dist');
  const mockPromptTemplates = [
    {
      id: 'general_indoor',
      labelVi: 'Tổng quát (Tối giản)',
      icon: '',
      categoryKey: 'other',
      group: 'room_preset',
      defaultPrompt: SINGLE_FLOW_DEFAULT_MINIMALIST_PROMPT,
      prompt: SINGLE_FLOW_DEFAULT_MINIMALIST_PROMPT,
      isBuiltIn: true,
      isQuickPreset: true,
      isModified: false,
      updatedAt: Date.now(),
    },
    {
      id: 'bedroom',
      labelVi: 'Phòng ngủ',
      icon: '',
      categoryKey: 'bedroom',
      group: 'room_preset',
      defaultPrompt: ROOM_PROMPT_PRESETS.bedroom.defaultPrompt,
      prompt: ROOM_PROMPT_PRESETS.bedroom.defaultPrompt,
      isBuiltIn: true,
      isQuickPreset: true,
      isModified: false,
      updatedAt: Date.now(),
    },
  ];

  const uiServer = http.createServer((req, res) => {
    const rawUrl = req.url || '/';
    const reqUrl = rawUrl.split('?')[0];
    if (reqUrl.startsWith('/api/')) {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      if (reqUrl === '/api/image-tools/downloads-folders') {
        res.end(JSON.stringify([]));
        return;
      }
      if (reqUrl === '/api/google-flow/cdp-status') {
        res.end(
          JSON.stringify({
            ok: true,
            connected: false,
            cdpUrl: 'http://127.0.0.1:9222',
            flowTabs: [],
            allTabsCount: 0,
            message: 'Mock UI verification mode',
          }),
        );
        return;
      }
      if (reqUrl === '/api/google-flow/status') {
        const idleTask = {
          status: 'idle',
          step: 'Sẵn sàng',
          processed: 0,
          total: 0,
          failed: 0,
          skipped: 0,
          triggeredCount: 0,
          savedCount: 0,
          saved4KCount: 0,
          inFlightCount: 0,
          saved1KCount: 0,
          currentItemName: '',
        };
        res.end(JSON.stringify({ task1: idleTask, task2: idleTask }));
        return;
      }
      if (reqUrl === '/api/google-flow/fallback-records') {
        res.end(JSON.stringify({ records: [] }));
        return;
      }
      if (reqUrl === '/api/google-flow/prompt-templates') {
        res.end(
          JSON.stringify({
            version: 'v5_nano_banana_3',
            updatedAt: Date.now(),
            templates: mockPromptTemplates,
          }),
        );
        return;
      }
      if (reqUrl === '/api/google-flow/api-studio/presets') {
        res.end(
          JSON.stringify({
            version: 'v5_nano_banana_3',
            presets: [],
            defaultAspectRatio: '16:9',
            defaultResolution: '2K',
          }),
        );
        return;
      }
      if (reqUrl === '/api/google-flow/api-studio/state') {
        res.end(
          JSON.stringify({
            jobId: '',
            status: 'idle',
            rootDirPath: '',
            outputRootDir: '',
            saveMode: 'in_place_backup',
            routingMode: 'banana_3_all',
            config: {
              aspectRatio: '16:9',
              syncAspectRatioToPrompt: true,
              minimalistDeclutter: true,
              outputResolution: '2K',
              thinkingLevel: 'medium',
              globalLightingPreset: 'default',
              keepBathroomWarm3200k: true,
              jpegQuality: 95,
              concurrency: 2,
              delayBetweenRequestsMs: 500,
              temperature: 0.2,
            },
            total: 0,
            processed: 0,
            succeeded: 0,
            skipped: 0,
            failed: 0,
            proCount: 0,
            eco21Count: 0,
            usedTokens: 0,
            promptTokens: 0,
            candidatesTokens: 0,
            thoughtsTokens: 0,
            maxTokenBudget: null,
            budgetDowngraded: false,
            budgetStopped: false,
            currentFileName: '',
            currentFolder: '',
            currentModel: '',
            step: 'Sẵn sàng',
            latestPreview: null,
            logs: [],
            startedAt: 0,
          }),
        );
        return;
      }
      if (reqUrl === '/api/google-flow/multi-station/state') {
        res.end(
          JSON.stringify({
            jobId: '',
            status: 'idle',
            runMode: 'full_auto',
            saveMode: 'in_place_backup',
            rootDirPath: '',
            outputRootDir: '',
            config: {
              aspectRatio: '16:9',
              syncAspectRatioToPrompt: true,
              minimalistDeclutter: true,
              outputResolution: '2K',
              nativeResolution: '2K',
              thinkingLevel: 'medium',
              mergedOneStepDownload: true,
              globalLightingPreset: 'default',
              keepBathroomWarm3200k: true,
              routingMode: 'banana_3_all',
              fallbackPolicy: 'auto_4k_then_1k',
              task2DownloadMode: 'wait_complete',
              delayMs: 2000,
              waitAfterTask1Sec: 25,
              jpegQuality: 95,
              safeWaitMode: true,
              maxWaitTimeoutSec: 180,
              retryOnGenError: true,
            },
            totalFolders: 0,
            completedFolders: 0,
            failedFolders: 0,
            skippedFolders: 0,
            totalTask1Processed: 0,
            totalTask2Downloaded: 0,
            currentFolder: '',
            step: 'Sẵn sàng',
            folders: [],
            logs: [],
            startedAt: 0,
          }),
        );
        return;
      }
      if (
        reqUrl === '/api/google-flow/nano-banana/gemini-config' ||
        reqUrl === '/api/image-tools/gemini-config'
      ) {
        res.end(JSON.stringify({ configured: false, maskedKey: '', provider: 'generativelanguage' }));
        return;
      }
      if (reqUrl === '/api/overnight-mode/status') {
        res.end(
          JSON.stringify({
            settings: {
              overnightModeEnabled: false,
              keepAwakeEnabled: false,
              queuePausedOnQuota: false,
            },
            queue: [],
            activeJobs: [],
            keepAwake: false,
          }),
        );
        return;
      }
      if (reqUrl === '/api/ai-hub/status') {
        res.end(
          JSON.stringify({
            settings: {
              masterEnabled: true,
              loadBalancer: { strategy: 'round_robin', enabledModels: [] },
              workflows: {},
            },
            keys: [],
            models: [],
            totalKeys: 0,
            activeKeys: 0,
          }),
        );
        return;
      }
      if (reqUrl === '/api/image-tools/storage-stats') {
        res.end(JSON.stringify({ totalBytes: 0, downloadsBytes: 0, cacheBytes: 0, itemCount: 0 }));
        return;
      }
      if (reqUrl === '/api/scraper/status' || reqUrl === '/api/yanolja/status' || reqUrl === '/api/stay-batch/status') {
        res.end(JSON.stringify({ status: 'idle', logs: [], tabs: [], total: 0, processed: 0 }));
        return;
      }
      if (reqUrl === '/api/agoda-sorter/cdp-status') {
        res.end(
          JSON.stringify({
            ok: true,
            connected: false,
            cdpUrl: 'http://127.0.0.1:9222',
            agodaTabs: [],
            allTabsCount: 0,
            message: '',
          }),
        );
        return;
      }
      if (reqUrl === '/api/naver-map/cdp-status') {
        res.end(
          JSON.stringify({
            ok: true,
            connected: false,
            cdpUrl: 'http://127.0.0.1:9222',
            naverTabs: [],
            allTabsCount: 0,
            message: '',
          }),
        );
        return;
      }
      if (
        reqUrl === '/api/agoda-sorter/status' ||
        reqUrl === '/api/naver-map/status' ||
        reqUrl === '/api/agoda-sorter/bedding-audit/status' ||
        reqUrl === '/api/media-hub/status'
      ) {
        res.end(JSON.stringify({ status: 'idle', logs: [], items: [], sections: [], places: [] }));
        return;
      }
      if (reqUrl === '/api/image-tools/active-folder') {
        res.end(JSON.stringify({ path: '', totalImages: 0, subfolders: [] }));
        return;
      }
      res.end(JSON.stringify({ ok: true, items: [], history: [], runs: [], logs: [], records: [] }));
      return;
    }

    let filePath = path.join(distDir, reqUrl === '/' ? 'index.html' : reqUrl);
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      filePath = path.join(distDir, 'index.html');
    }
    res.writeHead(200, { 'Content-Type': getMimeType(filePath) });
    fs.createReadStream(filePath).pipe(res);
  });

  const ioServer = new SocketIOServer(uiServer, {
    path: '/socket.io',
    cors: { origin: '*' },
  });
  ioServer.of(/.*/);

  await new Promise<void>((resolve) => uiServer.listen(0, '127.0.0.1', resolve));
  const addr = uiServer.address() as { port: number };
  const uiUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const viewports = [
      { name: 'Desktop 1440x900', width: 1440, height: 900 },
      { name: 'Mobile 375x812', width: 375, height: 812 },
    ];

    for (const vp of viewports) {
      const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
      const page = await ctx.newPage();
      const pageErrors: string[] = [];
      const consoleErrors: string[] = [];
      page.on('pageerror', (e) => {
        pageErrors.push(e.message);
        console.error(`[UI PAGEERROR ${vp.name}]:`, e.message);
      });
      page.on('console', (msg) => {
        if (msg.type() === 'error') {
          consoleErrors.push(msg.text());
          console.error(`[UI CONSOLE ERROR ${vp.name}]:`, msg.text());
        }
      });

      await page.goto(uiUrl, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('nav[aria-label="Không gian làm việc chính"] button', { timeout: 10000 });

      // Navigate to Step 03 Google Flow
      const flowNavBtn = page
        .locator('nav[aria-label="Không gian làm việc chính"] button')
        .filter({ hasText: /Google Flow/i })
        .first();
      await flowNavBtn.click();
      await page.waitForTimeout(350);

      // Verify defaults on Chrome 9222 tab
      const bodyText = await page.locator('body').innerText();
      assert.ok(bodyText.includes('Nano Banana 3'), `${vp.name}: Missing Nano Banana 3 label`);
      assert.ok(bodyText.includes('Độ phân giải gốc: 2K / 1K'), `${vp.name}: Missing 2K/1K label`);
      assert.ok(bodyText.includes('Cấp độ tư duy'), `${vp.name}: Missing Cấp độ tư duy label`);
      assert.ok(bodyText.includes('Chế độ Gộp 1 Bước: Tạo & Tải thẳng 2K'), `${vp.name}: Missing Merged 1-step label`);

      // Test deprecated warning when switching to Nano Banana Pro on first viewport
      if (vp.width === 1440) {
        const modelSelect = page.locator('select').filter({ has: page.locator('option[value="Nano Banana 3"]') }).first();
        assert.strictEqual(await modelSelect.inputValue(), 'Nano Banana 3');
        await modelSelect.selectOption('Nano Banana Pro');
        await page.waitForTimeout(150);
        const warned = await page
          .locator('p', { hasText: /Nano Banana Pro sẽ ngừng hoạt động từ ngày 22\/12/i })
          .first()
          .isVisible();
        assert.ok(warned, 'Missing 22/12 deprecation warning when Nano Banana Pro selected');
        await modelSelect.selectOption('Nano Banana 3');

        // Open PromptLibraryModal & check restore button
        await page.locator('button', { hasText: /Thư viện Prompt/i }).first().click();
        await page.waitForTimeout(250);
        const restoreBtn = page.locator('button', { hasText: 'Khôi phục bộ Prompt chuẩn Nano Banana 3' });
        assert.ok(await restoreBtn.isVisible(), 'Missing restore Nano Banana 3 button in PromptLibraryModal');
        await page.locator('button[title="Đóng"]').first().click();
        await page.waitForTimeout(150);

        // Open Nano Banana 2K API tab & check controls
        await page.locator('button', { hasText: 'Nano Banana 2K API' }).first().click();
        await page.waitForTimeout(250);
        const apiText = await page.locator('body').innerText();
        assert.ok(apiText.includes('Cấp độ tư duy'), 'Missing Cấp độ tư duy in Nano Banana 2K API tab');
        await page.locator('button', { hasText: 'Google Flow (Chrome 9222)' }).first().click();
        await page.waitForTimeout(200);

        // Toggle Multi-Folder ULTRA station & expand its config to verify Nano Banana 3 + Pro 22/12 warning
        const ultraCard = page.locator('section', { hasText: 'Trạm Đa Thư Mục ULTRA' }).first();
        await ultraCard.locator('button[role="switch"]').first().click();
        await page.waitForTimeout(250);
        await page.locator('button', { hasText: 'Chỉnh cấu hình' }).locator('visible=true').first().click();
        await page.waitForTimeout(200);
        const ultraText = await page.locator('body').innerText();
        assert.ok(ultraText.includes('Độ phân giải gốc: 2K / 1K'), 'Missing 2K/1K in Multi-Folder ULTRA');
        assert.ok(ultraText.includes('Chế độ Gộp 1 Bước: Tạo & Tải thẳng 2K'), 'Missing Merged 1-step in Multi-Folder ULTRA');
        const routingSelect = page.locator('select').filter({ has: page.locator('option[value="banana_3_all"]') }).first();
        assert.strictEqual(await routingSelect.inputValue(), 'banana_3_all');
        await routingSelect.selectOption('quality_pro');
        await page.waitForTimeout(150);
        assert.ok(
          await page
            .locator('p', { hasText: /Nano Banana Pro sẽ ngừng hoạt động từ ngày 22\/12/i })
            .first()
            .isVisible(),
          'Missing 22/12 warning when Multi-Folder ULTRA switches to quality_pro',
        );
        await routingSelect.selectOption('banana_3_all');
        await ultraCard.locator('button[role="switch"]').first().click();
        await page.waitForTimeout(150);
      }

      const overflow = await page.evaluate(() => ({
        scrollW: document.documentElement.scrollWidth,
        clientW: document.documentElement.clientWidth,
      }));
      assert.ok(
        overflow.scrollW <= overflow.clientW + 1,
        `${vp.name}: Horizontal overflow detected (${overflow.scrollW} > ${overflow.clientW})`,
      );
      assert.strictEqual(pageErrors.length, 0, `${vp.name} pageerror: ${pageErrors.join(' | ')}`);
      assert.strictEqual(consoleErrors.length, 0, `${vp.name} console.error: ${consoleErrors.join(' | ')}`);

      console.log(`[OK] ${vp.name}: 0 pageerror, 0 console.error, overflow=${overflow.scrollW - overflow.clientW}px`);
      await ctx.close();
    }

    return { viewports: '1440x900 & 375x812', overflowPx: 0, errors: 0 };
  } finally {
    await new Promise<void>((resolve) => ioServer.close(() => resolve()));
    await new Promise<void>((resolve) => uiServer.close(() => resolve()));
  }
}

async function main(): Promise<void> {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'banana3_verify_'));
  let browser: Browser | null = null;
  try {
    const t1 = await runTier1();
    const t3 = await runTier3(tmpRoot);

    browser = await chromium.launch({
      executablePath: findChromeExecutable(),
      headless: true,
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });

    const t2 = await runTier2(browser, tmpRoot);
    const t4 = await runTier4(browser);

    logBanner('ALL 4 VERIFICATION TIERS PASSED');
    console.log(JSON.stringify({ tier1: t1, tier2: t2, tier3: t3, tier4: t4 }, null, 2));
  } finally {
    if (browser) await browser.close().catch(() => undefined);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('VERIFICATION FAILED:', err);
  process.exit(1);
});
