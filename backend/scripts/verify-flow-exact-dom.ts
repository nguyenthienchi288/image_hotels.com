import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { chromium, Browser, Page } from 'playwright-core';
import sharp from 'sharp';
import { GoogleFlowService } from '../src/google-flow/google-flow.service';
import { FlowNavigationSubservice } from '../src/google-flow/subservices/flow-navigation.subservice';
import { FlowPromptRunnerSubservice } from '../src/google-flow/subservices/flow-prompt-runner.subservice';
import { FlowUpscaleDownloaderSubservice } from '../src/google-flow/subservices/flow-upscale-downloader.subservice';
import { SelectorRegistryService } from '../src/selectors/selector-registry.service';

interface HistoryStepSpec {
  id: string;
  isAi: boolean;
  aspectRatioCss: string;
  prompt?: string;
  imgUrl: string;
}

interface MockMediaItem {
  mediaId: string;
  fileName: string;
  initialModel: string;
  initialRatio: string;
  initialResolution: string;
  initialThinking: string;
  forceOriginalIconOnOpen?: boolean;
  delaySegmentationMs?: number;
  swallowFirstEditClick?: boolean;
  history: HistoryStepSpec[];
}

interface GeneratedSubmission {
  projectId: string;
  mediaId: string;
  fileName: string;
  model: string;
  aspectRatio: string;
  resolution: string;
  thinkingLevel: string;
  prompt: string;
}

function resolveChromeExecutable(): string {
  const candidates = [
    process.env.CHROME_PATH || '',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error('Khong tim thay trinh duyet Chrome/Edge tren may.');
}

function escapeHtml(raw: string): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function createNoopGateway(): any {
  return {
    registerStateProvider: () => undefined,
    registerFallbackReplyHandler: () => undefined,
    registerSetModeHandler: () => undefined,
    emitCdp: () => undefined,
    emitTask1: () => undefined,
    emitTask2: () => undefined,
    emitLog: () => undefined,
    emitFallbackRecords: () => undefined,
    emitAskResolutionFallback: () => undefined,
    emitComplete: () => undefined,
  };
}

function createNoopFallbackStore(): any {
  return {
    getAll: () => [],
    getRecords: () => [],
    addRecord: () => [],
    markResolved: () => [],
    clearAll: () => [],
  };
}

function createNoopChrome9222(): any {
  return {
    getStatus: async () => ({
      alive: true,
      connected: true,
      visible: true,
      isHeadless: false,
      hwnd: 12345,
      pid: 99999,
      port: 0,
      cdpUrl: 'http://127.0.0.1:0',
      message: 'mock',
    }),
  };
}

async function run(): Promise<void> {
  const origJpegBuf = await sharp({
    create: {
      width: 1200,
      height: 1600,
      channels: 3,
      background: { r: 210, g: 205, b: 198 },
    },
  })
    .jpeg({ quality: 90 })
    .toBuffer();

  const ai16x9JpegBuf = await sharp({
    create: {
      width: 2720,
      height: 1530,
      channels: 3,
      background: { r: 240, g: 235, b: 228 },
    },
  })
    .jpeg({ quality: 92 })
    .toBuffer();

  const portraitAiJpegBuf = await sharp({
    create: {
      width: 1080,
      height: 1920,
      channels: 3,
      background: { r: 190, g: 200, b: 220 },
    },
  })
    .jpeg({ quality: 90 })
    .toBuffer();

  const bananaPrefix = String.fromCodePoint(0x1F34C);

  const projectItems = new Map<string, MockMediaItem[]>();
  const projectOrders = new Map<string, string[]>();

  // Project 1: 10 items — first 3 ALREADY have 16:9 AI result, items 4..10 are originals
  const proj1List: MockMediaItem[] = [];
  for (let i = 1; i <= 10; i++) {
    const num = String(i).padStart(3, '0');
    const mediaId = `media_${num}`;
    const fileName = `Room_${num}.jpg`;
    const isAlreadyAi = i <= 3;
    const history: HistoryStepSpec[] = [
      {
        id: `${mediaId}_orig`,
        isAi: false,
        aspectRatioCss: '3 / 4',
        imgUrl: `/asb/${mediaId}_orig=s0`,
      },
    ];
    if (isAlreadyAi) {
      history.push({
        id: `${mediaId}_ai`,
        isAi: true,
        aspectRatioCss: '16 / 9',
        prompt: 'Existing 16:9 architectural render prompt',
        imgUrl: `/asb/${mediaId}_ai=s0`,
      });
    }
    proj1List.push({
      mediaId,
      fileName,
      initialModel: i === 5 ? 'Nano Banana 3' : 'Nano Banana Pro',
      initialRatio: isAlreadyAi ? '16:9' : 'Gốc',
      initialResolution: i === 5 ? '2K' : '1K',
      initialThinking: i === 5 ? 'medium' : 'low',
      forceOriginalIconOnOpen: !isAlreadyAi && i === 5,
      delaySegmentationMs: i === 4 ? 260 : 0,
      swallowFirstEditClick: i === 4,
      history,
    });
  }
  projectItems.set('proj_exact_dom_01', proj1List);
  projectOrders.set(
    'proj_exact_dom_01',
    proj1List.map((m) => m.mediaId),
  );

  // Project 2: 1 item that has a portrait (9:16) AI history step; must NOT be skipped when 16:9 is requested
  const proj2List: MockMediaItem[] = [
    {
      mediaId: 'media_p01',
      fileName: 'Room_Portrait_01.jpg',
      initialModel: 'Nano Banana 3',
      initialRatio: 'Gốc',
      initialResolution: '2K',
      initialThinking: 'medium',
      history: [
        {
          id: 'media_p01_orig',
          isAi: false,
          aspectRatioCss: '9 / 16',
          imgUrl: '/asb/media_p01_orig=s0',
        },
        {
          id: 'media_p01_ai_bad',
          isAi: true,
          aspectRatioCss: '9 / 16',
          prompt: 'Previous portrait AI result',
          imgUrl: '/asb/media_p01_portrait=s0',
        },
      ],
    },
  ];
  projectItems.set('proj_portrait_fix_02', proj2List);
  projectOrders.set('proj_portrait_fix_02', ['media_p01']);

  const submissions: GeneratedSubmission[] = [];
  let closeViolations = 0;

  const renderProjectHtml = (projectId: string): string => {
    const order = projectOrders.get(projectId) || [];
    const list = projectItems.get(projectId) || [];
    const byId = new Map(list.map((m) => [m.mediaId, m]));
    const cards = order
      .map((id) => byId.get(id))
      .filter((m): m is MockMediaItem => Boolean(m))
      .map((item) => {
        const latest = item.history[item.history.length - 1];
        return `
          <flow-tile-container data-media-id="${escapeHtml(item.mediaId)}" style="display:inline-flex;flex-direction:column;width:240px;height:180px;margin:8px;border:1px solid #d0d7de;border-radius:12px;overflow:hidden;cursor:pointer;">
            <flow-image-tile style="display:block;width:100%;height:140px;">
              <a href="/project/${escapeHtml(projectId)}/edit/${escapeHtml(item.mediaId)}" style="display:block;width:100%;height:100%;">
                <img data-media-id="${escapeHtml(item.mediaId)}" src="${escapeHtml(latest.imgUrl)}" alt="${escapeHtml(item.fileName)}" style="width:100%;height:140px;object-fit:cover;" />
              </a>
            </flow-image-tile>
            <div style="padding:4px 8px;font-size:12px;background:#fff;">${escapeHtml(item.fileName)}</div>
          </flow-tile-container>
        `;
      })
      .join('\n');

    return `<!DOCTYPE html>
<html lang="vi">
<head><meta charset="utf-8"><title>Google Flow Mock Project</title></head>
<body style="margin:0;padding:24px;font-family:sans-serif;background:#f8fafc;">
  <flow-project-shell>
    <h2>Project ${escapeHtml(projectId)}</h2>
    <div class="cdk-virtual-scrollable page-container" style="display:flex;flex-wrap:wrap;">
      ${cards}
    </div>
  </flow-project-shell>
</body>
</html>`;
  };

  const renderEditorHtml = (projectId: string, mediaId: string): string => {
    const list = projectItems.get(projectId) || [];
    const item = list.find((m) => m.mediaId === mediaId);
    if (!item) return '<h1>Not Found</h1>';
    const latest = item.history[item.history.length - 1];
    const ratioInit = item.forceOriginalIconOnOpen ? 'Gốc' : item.initialRatio;

    const historyHtml = item.history
      .map((st, idx) => {
        const selClass = idx === item.history.length - 1 ? ' selected' : '';
        return `
          <flow-editor-history-step-image class="${selClass.trim()}" style="display:block;margin-bottom:10px;border:1px solid #e2e8f0;padding:6px;width:180px;aspect-ratio:${escapeHtml(st.aspectRatioCss)};">
            ${st.isAi ? `<flow-expandable-prompt style="display:block;font-size:11px;color:#334155;">${escapeHtml(st.prompt || 'AI generated')}</flow-expandable-prompt>` : ''}
            <img src="${escapeHtml(st.imgUrl)}" style="width:100%;height:90px;object-fit:cover;" />
          </flow-editor-history-step-image>
        `;
      })
      .join('\n');

    return `<!DOCTYPE html>
<html lang="vi">
<head>
<meta charset="utf-8">
<title>${escapeHtml(item.fileName)} - Google Flow</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; font-family: sans-serif; background: #f1f5f9; }
  .mdc-button, .mat-mdc-menu-item, .mat-mdc-icon-button {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
  }
  span.mat-focus-indicator, span.mat-mdc-button-touch-target {
    position: absolute;
    inset: 0;
    pointer-events: auto;
  }
  .mat-mdc-button-disabled, button[disabled] {
    opacity: 0.4;
    cursor: not-allowed;
  }
  .cdk-overlay-container {
    position: fixed;
    inset: 0;
    pointer-events: none;
    z-index: 1000;
  }
  .cdk-overlay-backdrop {
    position: fixed;
    inset: 0;
    pointer-events: auto;
    background: rgba(0, 0, 0, 0.15);
  }
  .cdk-overlay-pane {
    position: fixed;
    pointer-events: auto;
    background: #fff;
    border: 1px solid #cbd5e1;
    border-radius: 12px;
    padding: 12px;
    box-shadow: 0 10px 30px rgba(0, 0, 0, 0.2);
  }
  .toggle-active {
    background: #2563eb !important;
    color: #fff !important;
  }
</style>
</head>
<body>
<aisandbox-root>
  <flow-project-shell>
    <flow-editor-page style="display:flex;flex-direction:column;min-height:100vh;">
      <a class="skip-to-content-link" href="#main-content" style="position:absolute;left:-9999px;top:0;">Skip to main content</a>
      <flow-navigation-header style="display:flex;align-items:center;justify-content:space-between;height:60px;padding:0 16px;background:#fff;border-bottom:1px solid #e2e8f0;">
        <div style="display:flex;align-items:center;gap:12px;">
          <button type="button" aria-label="Đã chỉnh sửa xong" class="mdc-button back-button" style="height:36px;padding:0 12px;border:1px solid #cbd5e1;border-radius:8px;background:#fff;">
            <mat-icon class="google-symbols">check</mat-icon>
            <span class="mdc-button__label">Xong</span>
            <span class="mat-focus-indicator"></span>
            <span class="mat-mdc-button-touch-target"></span>
          </button>
          <span class="header-title-heading">
            <flow-editable-text>
              <span class="editable-text-sizer">${escapeHtml(item.fileName)}</span>
            </flow-editable-text>
          </span>
        </div>
        <div class="header-right-container" style="display:flex;align-items:center;gap:8px;">
          <button type="button" aria-label="Chia sẻ" class="mdc-button" style="height:36px;padding:0 10px;">
            <mat-icon class="google-symbols">share</mat-icon>
            <span class="mdc-button__label">Chia sẻ</span>
          </button>
          <button type="button" id="header-download-btn" aria-label="Tải xuống" class="mdc-button" style="height:36px;padding:0 12px;border:1px solid #cbd5e1;border-radius:8px;background:#fff;">
            <mat-icon class="google-symbols">download</mat-icon>
            <span class="mdc-button__label">Tải xuống</span>
            <span class="mat-focus-indicator"></span>
            <span class="mat-mdc-button-touch-target"></span>
          </button>
        </div>
      </flow-navigation-header>

      <div id="main-content" style="display:flex;flex:1;padding:16px;gap:16px;">
        <div class="editor-container" style="flex:1;display:flex;flex-direction:column;align-items:center;gap:16px;">
          <flow-image-editor style="position:relative;display:flex;flex-direction:column;align-items:center;">
            <img class="read-only-image" src="${escapeHtml(latest.imgUrl)}" style="max-width:760px;max-height:460px;width:auto;height:auto;border-radius:12px;" />
            <div id="seg-badge" style="display:${item.delaySegmentationMs ? 'block' : 'none'};margin-top:6px;padding:4px 10px;background:#e2e8f0;border-radius:999px;font-size:12px;">Đang tìm phân đoạn</div>
            <div id="pending-slot"></div>
          </flow-image-editor>

          <div id="view-actions" style="display:flex;gap:12px;">
            <button type="button" id="open-edit-btn" class="mdc-button" style="height:40px;padding:0 18px;border:1px solid #cbd5e1;border-radius:999px;background:#fff;">
              <mat-icon class="google-symbols">edit</mat-icon>
              <span class="mdc-button__label">Chỉnh sửa</span>
              <span class="mat-focus-indicator"></span>
              <span class="mat-mdc-button-touch-target"></span>
            </button>
            <button type="button" id="animate-btn" class="mdc-button" style="height:40px;padding:0 18px;border:1px solid #cbd5e1;border-radius:999px;background:#fff;">
              <mat-icon class="google-symbols">movie</mat-icon>
              <span class="mdc-button__label">Tạo ảnh động</span>
              <span class="mat-focus-indicator"></span>
              <span class="mat-mdc-button-touch-target"></span>
            </button>
          </div>

          <div id="prompt-host" style="width:100%;max-width:720px;"></div>
        </div>

        <flow-editor-history-panel aria-label="Nhật ký" style="width:220px;background:#fff;border-radius:12px;padding:12px;border:1px solid #e2e8f0;">
          <div style="font-weight:700;margin-bottom:8px;">Nhật ký</div>
          <div id="history-list">${historyHtml}</div>
        </flow-editor-history-panel>
      </div>
    </flow-editor-page>
  </flow-project-shell>
</aisandbox-root>

<div class="cdk-overlay-container" id="cdk-overlay-container"></div>

<script>
(function() {
  var BANANA = ${JSON.stringify(bananaPrefix)};
  var PROJECT_ID = ${JSON.stringify(projectId)};
  var MEDIA_ID = ${JSON.stringify(mediaId)};
  var FILE_NAME = ${JSON.stringify(item.fileName)};
  var state = {
    model: ${JSON.stringify(item.initialModel)},
    aspectRatio: ${JSON.stringify(ratioInit)},
    resolution: ${JSON.stringify(item.initialResolution)},
    thinkingLevel: ${JSON.stringify(item.initialThinking)},
    swallowFirstClick: ${JSON.stringify(Boolean(item.swallowFirstEditClick))},
    segmentationBusy: ${JSON.stringify(Boolean(item.delaySegmentationMs))},
    settingsOpen: false,
    modelMenuOpen: false,
    ratioMenuOpen: false,
    dlMenuOpen: false,
    promptMounted: false
  };
  window.__closeViolations = 0;

  if (${JSON.stringify(item.delaySegmentationMs || 0)} > 0) {
    setTimeout(function() {
      state.segmentationBusy = false;
      var badge = document.getElementById('seg-badge');
      if (badge) badge.style.display = 'none';
    }, ${JSON.stringify(item.delaySegmentationMs || 0)});
  }

  function recordViolation(reason) {
    window.__closeViolations += 1;
    fetch('/api/close-violation', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mediaId: MEDIA_ID, reason: reason })
    }).catch(function() {});
    var host = document.getElementById('prompt-host');
    if (host) host.innerHTML = '';
    state.promptMounted = false;
  }

  document.addEventListener('keydown', function(e) {
    if (e.key === 'Escape' && state.promptMounted) {
      var overlayPane = document.querySelector('#cdk-overlay-container .cdk-overlay-pane');
      if (!overlayPane) {
        recordViolation('Unguarded Escape pressed while no .cdk-overlay-pane open');
      } else {
        closeAllOverlays();
      }
    }
  });

  function renderSettingsSummary() {
    var sum = document.querySelector('.base-prompt-box button.settings-trigger-button .settings-summary');
    if (!sum) return;
    var ratioHtml = state.aspectRatio === 'Gốc'
      ? '<mat-icon class="google-symbols">crop_original</mat-icon>'
      : '<span>' + state.aspectRatio + '</span>';
    sum.innerHTML = '<span>' + BANANA + ' ' + state.model + '</span> ' + ratioHtml + ' <span>' + state.resolution + '</span>';
  }

  function syncGenerateButton() {
    var ed = document.querySelector('.base-prompt-box div.ProseMirror[contenteditable="true"]');
    var btn = document.querySelector('flow-generate-icon-button button.generate-icon-button');
    if (!ed || !btn) return;
    var hasInput = ed.getAttribute('data-input-received') === 'true' && (ed.innerText || '').trim().length > 0;
    if (hasInput) {
      btn.disabled = false;
      btn.removeAttribute('disabled');
      btn.setAttribute('aria-disabled', 'false');
      btn.classList.remove('mat-mdc-button-disabled');
    } else {
      btn.disabled = true;
      btn.setAttribute('disabled', 'true');
      btn.setAttribute('aria-disabled', 'true');
      btn.classList.add('mat-mdc-button-disabled');
    }
  }

  function mountPromptBox() {
    if (state.promptMounted) return;
    var host = document.getElementById('prompt-host');
    if (!host) return;
    state.promptMounted = true;
    host.innerHTML = ''
      + '<div cdkoverlayorigin="" class="base-prompt-box" style="background:#fff;border:1px solid #cbd5e1;border-radius:16px;padding:12px;">'
      + '  <div class="top-right-actions" style="display:flex;justify-content:flex-end;">'
      + '    <button type="button" aria-label="Đóng" id="close-prompt-box-btn" class="mdc-icon-button"><mat-icon class="google-symbols">close</mat-icon></button>'
      + '  </div>'
      + '  <flow-rich-text-editor class="prompt-input">'
      + '    <div class="prosemirror-editor" style="min-height:64px;border:1px solid #e2e8f0;border-radius:10px;padding:8px;">'
      + '      <div role="textbox" aria-multiline="true" aria-label="Bạn muốn thay đổi điều gì?" contenteditable="true" translate="no" class="ProseMirror" style="min-height:48px;outline:none;"><p><br class="ProseMirror-trailingBreak"></p></div>'
      + '    </div>'
      + '  </flow-rich-text-editor>'
      + '  <div class="submit-controls" style="display:flex;justify-content:space-between;align-items:center;margin-top:10px;">'
      + '    <button type="button" matbutton="" flow-button="" aria-label="Điều kiện kích hoạt cài đặt" class="mdc-button mat-mdc-button settings-trigger-button" style="height:36px;padding:0 12px;border:1px solid #cbd5e1;border-radius:999px;background:#f8fafc;">'
      + '      <span class="mdc-button__label"><span settingstriggercontent="" class="settings-summary"></span></span>'
      + '      <span class="mat-focus-indicator"></span>'
      + '      <span class="mat-mdc-button-touch-target"></span>'
      + '    </button>'
      + '    <flow-generate-icon-button>'
      + '      <button flow-icon-button="" maticonbutton="" type="submit" aria-label="Bắt đầu tạo" class="mdc-icon-button mat-mdc-icon-button mat-mdc-button-base generate-icon-button mat-mdc-button-disabled" disabled="true" style="width:40px;height:40px;border-radius:999px;border:none;background:#2563eb;color:#fff;">'
      + '        <mat-icon class="google-symbols">arrow_forward</mat-icon>'
      + '        <span class="mat-focus-indicator"></span>'
      + '        <span class="mat-mdc-button-touch-target"></span>'
      + '      </button>'
      + '    </flow-generate-icon-button>'
      + '  </div>'
      + '</div>';

    renderSettingsSummary();

    var closeBtn = document.getElementById('close-prompt-box-btn');
    closeBtn.addEventListener('click', function() {
      recordViolation('Clicked .top-right-actions button[aria-label="Đóng"]');
    });

    var ed = document.querySelector('.base-prompt-box div.ProseMirror');
    ed.addEventListener('input', function() {
      ed.setAttribute('data-input-received', 'true');
      syncGenerateButton();
    });

    var trigBtn = document.querySelector('.base-prompt-box button.settings-trigger-button');
    trigBtn.addEventListener('click', function() {
      state.settingsOpen = !state.settingsOpen;
      state.modelMenuOpen = false;
      state.ratioMenuOpen = false;
      renderOverlays();
    });

    var genBtn = document.querySelector('flow-generate-icon-button button.generate-icon-button');
    genBtn.addEventListener('click', function(ev) {
      if (genBtn.disabled || genBtn.classList.contains('mat-mdc-button-disabled')) return;
      // Reject synthetic click directly on child mat-focus-indicator if button wasn't target chain, already covered by button listener
      var promptVal = (ed.innerText || '').trim();
      if (!promptVal) return;

      genBtn.disabled = true;
      genBtn.classList.add('mat-mdc-button-disabled');
      var pend = document.getElementById('pending-slot');
      if (pend) {
        pend.innerHTML = '<flow-pending-tile class="editor-pending-tile" style="display:block;padding:8px;background:#dbeafe;border-radius:8px;margin-top:8px;">Đang tạo ảnh 50%...</flow-pending-tile>';
      }

      fetch('/api/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          projectId: PROJECT_ID,
          mediaId: MEDIA_ID,
          fileName: FILE_NAME,
          model: state.model,
          aspectRatio: state.aspectRatio,
          resolution: state.resolution,
          thinkingLevel: state.thinkingLevel,
          prompt: promptVal
        })
      })
      .then(function(r) { return r.json(); })
      .then(function(res) {
        setTimeout(function() {
          if (pend) pend.innerHTML = '';
          var histList = document.getElementById('history-list');
          if (histList) {
            histList.querySelectorAll('.selected').forEach(function(s) { s.classList.remove('selected'); });
            var step = document.createElement('flow-editor-history-step-image');
            step.className = 'selected';
            step.style.cssText = 'display:block;margin-bottom:10px;border:1px solid #2563eb;padding:6px;width:180px;aspect-ratio:' + (res.aspectRatioCss || '16 / 9') + ';';
            step.innerHTML = '<flow-expandable-prompt style="display:block;font-size:11px;">' + promptVal.slice(0, 60) + '</flow-expandable-prompt><img src="' + res.imgUrl + '" style="width:100%;height:90px;object-fit:cover;" />';
            histList.appendChild(step);
          }
          var mainImg = document.querySelector('flow-image-editor img.read-only-image');
          if (mainImg) mainImg.src = res.imgUrl;
          ed.innerHTML = '<p><br></p>';
          ed.removeAttribute('data-input-received');
          syncGenerateButton();
        }, 240);
      });
    });
  }

  function closeAllOverlays() {
    state.settingsOpen = false;
    state.modelMenuOpen = false;
    state.ratioMenuOpen = false;
    state.dlMenuOpen = false;
    renderOverlays();
  }

  function renderOverlays() {
    var cont = document.getElementById('cdk-overlay-container');
    if (!cont) return;
    cont.innerHTML = '';
    if (!state.settingsOpen && !state.dlMenuOpen) return;

    var bd = document.createElement('div');
    bd.className = 'cdk-overlay-backdrop cdk-overlay-backdrop-showing';
    bd.addEventListener('click', function() {
      closeAllOverlays();
    });
    cont.appendChild(bd);

    if (state.dlMenuOpen) {
      var dlPane = document.createElement('div');
      dlPane.className = 'cdk-overlay-pane';
      dlPane.style.cssText = 'top:60px;right:20px;width:210px;';
      dlPane.innerHTML = '<div class="flow-menu-panel mat-mdc-menu-panel" role="menu">'
        + '<flow-menu-item><button type="button" role="menuitem" class="mat-mdc-menu-item flow-internal-menu-item" id="dl-2k-opt"><span class="mat-mdc-menu-item-text"><span class="label">Tải xuống 2K</span></span></button></flow-menu-item>'
        + '</div>';
      cont.appendChild(dlPane);
      document.getElementById('dl-2k-opt').addEventListener('click', function() {
        var img = document.querySelector('flow-image-editor img.read-only-image');
        var a = document.createElement('a');
        a.href = img ? img.src : '/asb/' + MEDIA_ID + '_ai=s0';
        a.download = FILE_NAME.replace(/\.[^.]+$/, '') + '_2K.jpg';
        document.body.appendChild(a);
        a.click();
        a.remove();
        closeAllOverlays();
      });
      return;
    }

    var pane = document.createElement('div');
    pane.className = 'cdk-overlay-pane';
    pane.style.cssText = 'bottom:110px;left:280px;width:320px;';
    var ratioText = state.aspectRatio === 'Gốc' ? 'Gốc' : (state.aspectRatio === '16:9' ? '16:9 Màn hình rộng' : state.aspectRatio);
    var ratioIcon = state.aspectRatio === 'Gốc' ? 'crop_original' : 'crop_landscape';
    pane.innerHTML = ''
      + '<div class="settings-content-overlay" style="display:flex;flex-direction:column;gap:10px;">'
      + '  <button type="button" id="model-dropdown-btn" class="mdc-button" style="height:36px;padding:0 10px;border:1px solid #cbd5e1;border-radius:8px;justify-content:flex-start;">'
      + '    <span class="mdc-button__label">' + BANANA + ' ' + state.model + '</span>'
      + '    <span class="mat-focus-indicator"></span><span class="mat-mdc-button-touch-target"></span>'
      + '  </button>'
      + '  <button type="button" id="ratio-dropdown-btn" class="mdc-button" style="height:36px;padding:0 10px;border:1px solid #cbd5e1;border-radius:8px;justify-content:flex-start;">'
      + '    <mat-icon class="google-symbols">' + ratioIcon + '</mat-icon>'
      + '    <span class="mdc-button__label">' + ratioText + '</span>'
      + '    <span class="mat-focus-indicator"></span><span class="mat-mdc-button-touch-target"></span>'
      + '  </button>'
      + '  <div>'
      + '    <div style="font-size:12px;margin-bottom:4px;">Độ phân giải gốc</div>'
      + '    <flow-toggles style="display:flex;gap:6px;">'
      + '      <button type="button" data-res="1K" class="mat-button-toggle-button mdc-button ' + (state.resolution === '1K' ? 'mat-button-toggle-checked selected toggle-active' : '') + '" aria-pressed="' + (state.resolution === '1K') + '" style="padding:4px 12px;border:1px solid #cbd5e1;border-radius:6px;">1K</button>'
      + '      <button type="button" data-res="2K" class="mat-button-toggle-button mdc-button ' + (state.resolution === '2K' ? 'mat-button-toggle-checked selected toggle-active' : '') + '" aria-pressed="' + (state.resolution === '2K') + '" style="padding:4px 12px;border:1px solid #cbd5e1;border-radius:6px;">2K</button>'
      + '    </flow-toggles>'
      + '  </div>'
      + '  <div>'
      + '    <div style="font-size:12px;margin-bottom:4px;">Cấp độ tư duy</div>'
      + '    <flow-toggles style="display:flex;gap:6px;">'
      + '      <button type="button" data-think="low" class="mat-button-toggle-button mdc-button ' + (state.thinkingLevel === 'low' ? 'mat-button-toggle-checked selected toggle-active' : '') + '" aria-pressed="' + (state.thinkingLevel === 'low') + '" style="padding:4px 10px;border:1px solid #cbd5e1;border-radius:6px;">Thấp</button>'
      + '      <button type="button" data-think="medium" class="mat-button-toggle-button mdc-button ' + (state.thinkingLevel === 'medium' ? 'mat-button-toggle-checked selected toggle-active' : '') + '" aria-pressed="' + (state.thinkingLevel === 'medium') + '" style="padding:4px 10px;border:1px solid #cbd5e1;border-radius:6px;">Trung bình</button>'
      + '      <button type="button" data-think="high" class="mat-button-toggle-button mdc-button ' + (state.thinkingLevel === 'high' ? 'mat-button-toggle-checked selected toggle-active' : '') + '" aria-pressed="' + (state.thinkingLevel === 'high') + '" style="padding:4px 10px;border:1px solid #cbd5e1;border-radius:6px;">Cao</button>'
      + '    </flow-toggles>'
      + '  </div>'
      + '</div>';
    cont.appendChild(pane);

    document.getElementById('model-dropdown-btn').addEventListener('click', function() {
      state.modelMenuOpen = !state.modelMenuOpen;
      state.ratioMenuOpen = false;
      renderOverlays();
    });
    document.getElementById('ratio-dropdown-btn').addEventListener('click', function() {
      state.ratioMenuOpen = !state.ratioMenuOpen;
      state.modelMenuOpen = false;
      renderOverlays();
    });

    pane.querySelectorAll('button[data-res]').forEach(function(b) {
      b.addEventListener('click', function() {
        state.resolution = b.getAttribute('data-res');
        renderSettingsSummary();
        renderOverlays();
      });
    });
    pane.querySelectorAll('button[data-think]').forEach(function(b) {
      b.addEventListener('click', function() {
        state.thinkingLevel = b.getAttribute('data-think');
        renderOverlays();
      });
    });

    if (state.modelMenuOpen) {
      var mPane = document.createElement('div');
      mPane.className = 'cdk-overlay-pane';
      mPane.style.cssText = 'bottom:260px;left:320px;width:240px;';
      var models = ['Nano Banana 3', 'Nano Banana 2.1', 'Nano Banana Pro'];
      mPane.innerHTML = '<div class="flow-model-picker-panel mat-mdc-menu-panel" role="menu">'
        + models.map(function(m) {
            return '<flow-menu-item><button mat-menu-item="" type="button" role="menuitemradio" aria-checked="' + (state.model === m) + '" data-model="' + m + '" class="mat-mdc-menu-item mat-focus-indicator flow-internal-menu-item" style="width:100%;justify-content:flex-start;padding:6px 10px;"><span class="mat-mdc-menu-item-text"><span class="item-text"><span class="label">' + BANANA + ' ' + m + '</span></span></span><span class="mat-focus-indicator"></span></button></flow-menu-item>';
          }).join('')
        + '</div>';
      cont.appendChild(mPane);
      mPane.querySelectorAll('button[data-model]').forEach(function(b) {
        b.addEventListener('click', function() {
          state.model = b.getAttribute('data-model');
          state.modelMenuOpen = false;
          renderSettingsSummary();
          renderOverlays();
        });
      });
    }

    if (state.ratioMenuOpen) {
      var rPane = document.createElement('div');
      rPane.className = 'cdk-overlay-pane';
      rPane.style.cssText = 'bottom:210px;left:320px;width:260px;';
      var ratios = [
        { k: 'Gốc', c: 'Theo ảnh gốc' },
        { k: '16:9', c: 'Màn hình rộng' },
        { k: '3:2', c: 'Ảnh' },
        { k: '4:3', c: 'TV' },
        { k: '1:1', c: 'Ảnh đại diện' },
        { k: '9:16', c: 'Tin bài' }
      ];
      rPane.innerHTML = '<div class="aspect-ratio-menu-panel mat-mdc-menu-panel" role="menu">'
        + ratios.map(function(rt) {
            return '<flow-menu-item><button mat-menu-item="" type="button" class="mat-mdc-menu-item mat-focus-indicator flow-internal-menu-item" aria-checked="' + (state.aspectRatio === rt.k) + '" role="menuitemradio" tabindex="0" data-ratio="' + rt.k + '" style="width:100%;justify-content:flex-start;padding:6px 10px;"><span class="mat-mdc-menu-item-text"><span class="content"><span class="projected-icon"><flow-aspect-ratio-icon class="aspect-ratio-menu-icon"></flow-aspect-ratio-icon></span><span class="item-text"><span class="label">' + rt.k + '</span><span class="caption"> ' + rt.c + ' </span></span></span></span><span class="mat-focus-indicator"></span></button></flow-menu-item>';
          }).join('')
        + '</div>';
      cont.appendChild(rPane);
      rPane.querySelectorAll('button[data-ratio]').forEach(function(b) {
        b.addEventListener('click', function() {
          state.aspectRatio = b.getAttribute('data-ratio');
          state.ratioMenuOpen = false;
          renderSettingsSummary();
          renderOverlays();
        });
      });
    }
  }

  var openEditBtn = document.getElementById('open-edit-btn');
  openEditBtn.addEventListener('click', function() {
    if (state.swallowFirstClick) {
      state.swallowFirstClick = false;
      return;
    }
    mountPromptBox();
  });

  document.getElementById('header-download-btn').addEventListener('click', function() {
    state.dlMenuOpen = !state.dlMenuOpen;
    state.settingsOpen = false;
    renderOverlays();
  });

  document.querySelector('button[aria-label="Đã chỉnh sửa xong"]').addEventListener('click', function() {
    window.location.href = '/project/' + PROJECT_ID;
  });
})();
</script>
</body>
</html>`;
  };

  const server = http.createServer((req, res) => {
    const rawUrl = req.url || '/';
    const cleanPath = rawUrl.split('?')[0];

    if (req.method === 'POST' && cleanPath === '/api/close-violation') {
      closeViolations += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (req.method === 'POST' && cleanPath === '/api/generate') {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        try {
          const parsed = JSON.parse(body || '{}');
          const list = projectItems.get(parsed.projectId) || [];
          const item = list.find((m) => m.mediaId === parsed.mediaId);
          const ratioCss =
            parsed.aspectRatio === '9:16'
              ? '9 / 16'
              : parsed.aspectRatio === '3:4'
                ? '3 / 4'
                : '16 / 9';
          const newImgUrl = `/asb/${parsed.mediaId}_ai_${Date.now()}=s0`;
          if (item) {
            item.history.push({
              id: `${parsed.mediaId}_ai_${item.history.length}`,
              isAi: true,
              aspectRatioCss: ratioCss,
              prompt: parsed.prompt,
              imgUrl: newImgUrl,
            });
            const ord = projectOrders.get(parsed.projectId) || [];
            projectOrders.set(parsed.projectId, [
              item.mediaId,
              ...ord.filter((id) => id !== item.mediaId),
            ]);
          }
          submissions.push({
            projectId: parsed.projectId,
            mediaId: parsed.mediaId,
            fileName: parsed.fileName,
            model: parsed.model,
            aspectRatio: parsed.aspectRatio,
            resolution: parsed.resolution,
            thinkingLevel: parsed.thinkingLevel,
            prompt: parsed.prompt,
          });
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, imgUrl: newImgUrl, aspectRatioCss: ratioCss }));
        } catch (err) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: String(err) }));
        }
      });
      return;
    }

    if (cleanPath.startsWith('/asb/')) {
      res.writeHead(200, {
        'Content-Type': 'image/jpeg',
        'Cache-Control': 'no-store',
      });
      if (cleanPath.includes('_orig')) {
        res.end(origJpegBuf);
      } else if (cleanPath.includes('_portrait')) {
        res.end(portraitAiJpegBuf);
      } else {
        res.end(ai16x9JpegBuf);
      }
      return;
    }

    const editMatch = cleanPath.match(/^\/project\/([^/]+)\/edit\/([^/]+)$/);
    if (editMatch) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(renderEditorHtml(editMatch[1], editMatch[2]));
      return;
    }

    const projMatch = cleanPath.match(/^\/project\/([^/]+)$/);
    if (projMatch) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(renderProjectHtml(projMatch[1]));
      return;
    }

    res.writeHead(404);
    res.end('Not found');
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });

  const addr = server.address() as any;
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const tmpOutDir1 = fs.mkdtempSync(path.join(os.tmpdir(), 'agy_flow_exact_p1_'));
  const tmpOutDir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'agy_flow_exact_p2_'));

  let browser: Browser | null = null;
  try {
    const exePath = resolveChromeExecutable();
    browser = await chromium.launch({
      executablePath: exePath,
      headless: true,
      args: ['--no-sandbox', '--disable-gpu', '--window-size=1320,860'],
    });
    const context = await browser.newContext({
      viewport: { width: 1320, height: 860 },
      acceptDownloads: true,
    });
    const page: Page = await context.newPage();

    const selectors = new SelectorRegistryService();
    const flowNav = new FlowNavigationSubservice(selectors);
    const flowPrompt = new FlowPromptRunnerSubservice(flowNav, undefined, undefined, selectors);
    const flowUpscale = new FlowUpscaleDownloaderSubservice(flowNav, selectors);
    const service = new GoogleFlowService(
      createNoopGateway(),
      createNoopFallbackStore(),
      createNoopChrome9222(),
      flowNav,
      flowPrompt,
      flowUpscale,
    );

    const nonClosingBrowserProxy = new Proxy(browser, {
      get(target, prop) {
        if (prop === 'close') return async () => undefined;
        const v = (target as any)[prop];
        return typeof v === 'function' ? v.bind(target) : v;
      },
    });
    (service as any).connectToFlowPage = async () => ({
      browser: nonClosingBrowserProxy,
      page,
    });

    // Scenario A: 10 images (first 3 already AI 16:9, remaining 7 unedited originals)
    await page.goto(`${baseUrl}/project/proj_exact_dom_01`, {
      waitUntil: 'domcontentloaded',
    });
    const testPrompt =
      'Preserve the existing room layout accurately while extending naturally into 16:9 widescreen, flatten all bed sheets cleanly, remove clutter, iPhone 18 Pro Max realistic photography.';

    await (service as any).runTask1AutoPrompt({
      cdpUrl: 'http://127.0.0.1:0',
      prompt: testPrompt,
      model: 'Nano Banana 3',
      aspectRatio: '16:9',
      nativeResolution: '2K',
      thinkingLevel: 'medium',
      delayMs: 120,
      skipAiAndExisting: true,
      skipAlreadyEdited: true,
      enforceAspectRatioPerImage: true,
      safeWaitMode: true,
      maxWaitTimeoutSec: 25,
      retryOnGenError: false,
      delayAfterCompleteMs: 150,
      mergedOneStepDownload: true,
      saveDirectory: tmpOutDir1,
    });

    const state1 = service.getState().task1;
    const p1Subs = submissions.filter((s) => s.projectId === 'proj_exact_dom_01');
    if (state1.status !== 'completed') {
      throw new Error(`Project 1 status expected completed, got ${state1.status} (${state1.error || ''})`);
    }
    if (state1.skipped !== 3) {
      throw new Error(`Project 1 expected skipped === 3, got ${state1.skipped}`);
    }
    if (state1.processed !== 7) {
      throw new Error(`Project 1 expected processed === 7 (no 3-image early stop!), got ${state1.processed}`);
    }
    if (state1.failed !== 0) {
      throw new Error(`Project 1 expected failed === 0, got ${state1.failed}`);
    }
    if (p1Subs.length !== 7) {
      throw new Error(`Project 1 expected 7 server generations, got ${p1Subs.length}`);
    }
    for (const sub of p1Subs) {
      if (
        sub.model !== 'Nano Banana 3' ||
        sub.aspectRatio !== '16:9' ||
        sub.resolution !== '2K' ||
        sub.thinkingLevel !== 'medium' ||
        sub.prompt.length < 20
      ) {
        throw new Error(`Invalid submission config on ${sub.mediaId}: ${JSON.stringify(sub)}`);
      }
    }
    if (closeViolations !== 0) {
      throw new Error(`Expected 0 close violations, got ${closeViolations}`);
    }

    const outFiles1 = fs
      .readdirSync(tmpOutDir1)
      .filter((f) => /\.jpg$/i.test(f))
      .sort();
    if (outFiles1.length !== 7) {
      throw new Error(`Expected 7 downloaded JPEG files in tmpOutDir1, got ${outFiles1.length}: ${outFiles1.join(', ')}`);
    }
    for (const f of outFiles1) {
      const meta = await sharp(path.join(tmpOutDir1, f)).metadata();
      if (meta.width !== 2720 || meta.height !== 1530) {
        throw new Error(`Unexpected dimensions for ${f}: ${meta.width}x${meta.height}`);
      }
    }

    // Scenario B: Portrait AI result (9:16) MUST NOT be skipped when target is 16:9
    (service as any).task1State = {
      status: 'running',
      step: '',
      processed: 0,
      total: 0,
      failed: 0,
      skipped: 0,
      currentItemName: '',
    };
    await page.goto(`${baseUrl}/project/proj_portrait_fix_02`, {
      waitUntil: 'domcontentloaded',
    });
    await (service as any).runTask1AutoPrompt({
      cdpUrl: 'http://127.0.0.1:0',
      prompt: testPrompt,
      model: 'Nano Banana 3',
      aspectRatio: '16:9',
      nativeResolution: '2K',
      thinkingLevel: 'medium',
      delayMs: 120,
      skipAiAndExisting: true,
      skipAlreadyEdited: true,
      enforceAspectRatioPerImage: true,
      safeWaitMode: true,
      maxWaitTimeoutSec: 25,
      retryOnGenError: false,
      delayAfterCompleteMs: 150,
      mergedOneStepDownload: true,
      saveDirectory: tmpOutDir2,
    });
    const state2 = service.getState().task1;
    const p2Subs = submissions.filter((s) => s.projectId === 'proj_portrait_fix_02');
    if (state2.skipped !== 0 || state2.processed !== 1 || p2Subs.length !== 1 || p2Subs[0].aspectRatio !== '16:9') {
      throw new Error(`Portrait AI fix failed: state=${JSON.stringify(state2)} subs=${JSON.stringify(p2Subs)}`);
    }
    if (closeViolations !== 0) {
      throw new Error(`Expected 0 close violations after Scenario B, got ${closeViolations}`);
    }

    console.log(
      JSON.stringify(
        {
          ok: true,
          scenarioA: {
            status: state1.status,
            skipped: state1.skipped,
            processed: state1.processed,
            failed: state1.failed,
            submissionsCount: p1Subs.length,
            downloadedFiles: outFiles1,
            sampleDimensions: '2720x1530',
          },
          scenarioB: {
            status: state2.status,
            skipped: state2.skipped,
            processed: state2.processed,
            aspectRatioFixedTo: p2Subs[0].aspectRatio,
          },
          closeViolations,
        },
        null,
        2,
      ),
    );
  } finally {
    if (browser) await browser.close().catch(() => undefined);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpOutDir1, { recursive: true, force: true });
    fs.rmSync(tmpOutDir2, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('VERIFY_FLOW_EXACT_DOM_FAILED:', err);
  process.exit(1);
});
