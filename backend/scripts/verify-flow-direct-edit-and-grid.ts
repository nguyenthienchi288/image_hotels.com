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
    'backend/src/selectors/google-flow.selectors.ts',
    'backend/src/google-flow/flow-popover.utils.ts',
    'backend/src/google-flow/subservices/flow-navigation.subservice.ts',
    'backend/src/google-flow/subservices/flow-prompt-runner.subservice.ts',
    'backend/src/google-flow/subservices/flow-upscale-downloader.subservice.ts',
    'backend/src/google-flow/google-flow.service.ts',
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

function createSpaMockHtml(): string {
  return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <title>Flow Direct Edit Mock</title>
  <style>
    body { margin: 0; font-family: sans-serif; background: #121215; color: #f5f5f5; }
    main.aisandbox-content { height: 820px; overflow-y: auto; padding: 20px; }
    .grid { display: grid; grid-template-columns: repeat(3, 280px); gap: 18px; }
    flow-tile-container { display: block; border: 1px solid #333; padding: 10px; border-radius: 10px; background: #1d1d22; cursor: pointer; }
    flow-tile-container img.image.clickable { width: 256px; height: 150px; object-fit: cover; display: block; }
    flow-editor-page { display: block; padding: 18px; position: relative; }
    flow-navigation-header { display: flex; align-items: center; gap: 12px; margin-bottom: 14px; }
    flow-image-editor { position: relative; width: 740px; height: 416px; background: #1f1f25; border-radius: 10px; overflow: hidden; }
    flow-image-editor img.read-only-image, flow-image-editor canvas.canvas { width: 740px; height: 416px; display: block; }
    .hover-seg-overlay { position: absolute; left: 260px; top: 140px; padding: 6px 10px; background: rgba(16,185,129,0.88); color: #fff; border-radius: 6px; font-size: 13px; display: none; pointer-events: none; }
    .hover-seg-overlay.active { display: block; }
    button { position: relative; display: inline-flex; align-items: center; gap: 6px; padding: 8px 16px; background: #2d2d35; color: #fff; border: 1px solid #555; border-radius: 10px; cursor: pointer; min-height: 36px; min-width: 72px; }
    .mat-focus-indicator, .mat-mdc-button-touch-target { position: absolute; inset: 0; pointer-events: auto; }
    .base-prompt-box { margin-top: 14px; border: 1px solid #4f46e5; border-radius: 12px; padding: 12px; background: #1b1b23; width: 740px; }
    flow-rich-text-editor { display: block; }
    .leading-items { display: flex; gap: 6px; margin-bottom: 6px; }
    flow-segment-edit-chip { display: inline-block; padding: 2px 8px; border-radius: 6px; background: #4f46e5; color: #fff; font-size: 12px; }
    .ProseMirror { min-height: 68px; padding: 8px; border: 1px solid #444; background: #101014; color: #fff; outline: none; }
    .cdk-overlay-container { position: fixed; inset: 0; pointer-events: none; z-index: 1000; }
    .cdk-overlay-backdrop { position: fixed; inset: 0; background: rgba(0,0,0,0.3); pointer-events: auto; }
    .settings-content-overlay, .flow-model-picker-panel, .aspect-ratio-menu-panel {
      position: fixed; right: 48px; bottom: 80px; width: 320px; background: #26262e; border: 1px solid #666; border-radius: 12px; padding: 12px; pointer-events: auto; z-index: 1001;
    }
    .mat-mdc-button-disabled { opacity: 0.4; }
    flow-pending-tile { display: block; width: 150px; height: 70px; background: #2563eb; padding: 8px; margin-top: 8px; }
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
window.__submissions = [];

const ITEMS = [
  {
    workflowId: '71c6ccb2-bc3c-4eff-a0d1-3c2f778131e6',
    assetMediaId: 'ab962f49-different-uuid-0001',
    fileName: 'Business_001.jpg',
    history: [{ mediaId: 'ab962f49-different-uuid-0001', token: 'orig_biz_1', hasPrompt: false }],
  },
  {
    workflowId: '88a11220-3d44-4555-b666-000000000002',
    assetMediaId: 'cd119988-unrelated-asset-0002',
    fileName: 'Kitchen_002.jpg',
    history: [{ mediaId: 'cd119988-unrelated-asset-0002', token: 'orig_kit_2', hasPrompt: false }],
  },
  {
    workflowId: '99b22330-4e55-4666-c777-000000000003',
    assetMediaId: 'ef554433-unrelated-asset-0003',
    fileName: 'Bedroom_003.jpg',
    history: [{ mediaId: 'ef554433-unrelated-asset-0003', token: 'orig_bed_3', hasPrompt: false }],
  },
];

const state = {
  items: ITEMS.map(x => ({ ...x, history: [...x.history] })),
  editMode: false,
  hoverSegActive: false,
  hasSegChip: false,
  model: 'Nano Banana Pro',
  aspectRatio: 'Gốc',
  nativeResolution: '1K',
  thinkingLevel: 'Thấp',
  settingsOpen: false,
  modelPickerOpen: false,
  ratioPickerOpen: false,
  isPending: false,
};

function currentRoute() {
  const m = location.pathname.match(/\\/project\\/([^/]+)\\/edit\\/([^/?#]+)/);
  if (m) return { view: 'edit', projectId: m[1], workflowId: decodeURIComponent(m[2]) };
  return { view: 'grid', projectId: 'p1', workflowId: null };
}

function navigateSpa(nextPath) {
  history.pushState({}, '', nextPath);
  state.editMode = false;
  state.hoverSegActive = false;
  state.hasSegChip = false;
  state.settingsOpen = false;
  state.modelPickerOpen = false;
  state.ratioPickerOpen = false;
  state.isPending = false;
  render();
}
window.addEventListener('popstate', () => render());

function modelSupportsResAndThinking(modelName) {
  return !/Lite/i.test(modelName);
}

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
    const showExtra = modelSupportsResAndThinking(state.model);
    const panel = document.createElement('div');
    panel.className = 'settings-content-overlay cdk-overlay-pane';
    panel.innerHTML = \`
      <div style="display:flex;flex-direction:column;gap:8px">
        <button type="button" id="model-picker-btn" aria-haspopup="menu">
          <span>\${state.model}</span>
          <span class="mat-focus-indicator"></span>
        </button>
        \${showExtra ? \`
          <div class="flow-toggles" style="display:flex;gap:6px">
            <button type="button" class="mat-button-toggle-button res-btn \${state.nativeResolution === '1K' ? 'mat-button-toggle-checked' : ''}" data-res="1K" aria-pressed="\${state.nativeResolution === '1K'}">1K</button>
            <button type="button" class="mat-button-toggle-button res-btn \${state.nativeResolution === '2K' ? 'mat-button-toggle-checked' : ''}" data-res="2K" aria-pressed="\${state.nativeResolution === '2K'}">2K</button>
          </div>
        \` : ''}
        <button type="button" id="ratio-picker-btn" aria-haspopup="menu">
          \${state.aspectRatio === 'Gốc' ? '<mat-icon class="google-symbols">crop_original</mat-icon><span>Gốc</span>' : '<flow-aspect-ratio-icon></flow-aspect-ratio-icon><span>' + state.aspectRatio + '</span>'}
          <span class="mat-focus-indicator"></span>
        </button>
        \${showExtra ? \`
          <div>
            <span class="thinking-label">Cấp độ tư duy</span>
            <div style="display:flex;gap:6px;margin-top:4px">
              \${['Thấp','Trung bình','Cao'].map(lvl => \`<button type="button" class="mat-button-toggle-button think-btn \${state.thinkingLevel === lvl ? 'mat-button-toggle-checked' : ''}" data-think="\${lvl}" aria-pressed="\${state.thinkingLevel === lvl}">\${lvl}</button>\`).join('')}
            </div>
          </div>
        \` : ''}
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
    ['Nano Banana 3', 'Nano Banana 2 Lite', 'Nano Banana 2.1', 'Nano Banana Pro'].forEach(m => {
      const wrap = document.createElement('flow-menu-item');
      const b = document.createElement('button');
      b.className = 'mat-mdc-menu-item flow-internal-menu-item';
      b.setAttribute('role', 'menuitemradio');
      b.innerHTML = '<span class="mat-mdc-menu-item-text"><span class="label">' + m + '</span></span>';
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        state.model = m;
        state.modelPickerOpen = false;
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
      : '<flow-aspect-ratio-icon></flow-aspect-ratio-icon><span>' + state.aspectRatio + '</span>');
}

function render() {
  const root = document.querySelector('main.aisandbox-content');
  const route = currentRoute();
  if (route.view === 'grid') {
    root.innerHTML = \`
      <h2>Project p1</h2>
      <div class="grid">
        \${state.items.map(it => \`
          <flow-tile-container data-media-id="\${it.assetMediaId}">
            <flow-image-tile>
              <img class="image clickable" src="/asb/\${it.history[it.history.length - 1].token}=s400-rw" data-media-id="\${it.assetMediaId}" alt="\${it.fileName}" />
              <div>\${it.fileName}</div>
            </flow-image-tile>
          </flow-tile-container>
        \`).join('')}
      </div>\`;
    root.querySelectorAll('flow-tile-container').forEach((el, idx) => {
      el.addEventListener('click', () => {
        const assetId = el.dataset.mediaId;
        const found = state.items.find(x => x.assetMediaId === assetId) || state.items[idx];
        navigateSpa('/project/p1/edit/' + found.workflowId);
      });
    });
    return;
  }

  const item = state.items.find(x => x.workflowId === route.workflowId) || state.items[0];
  const latest = item.history[item.history.length - 1];
  root.innerHTML = \`
    <flow-editor-page>
      <flow-navigation-header>
        <button type="button" class="back-button" aria-label="Quay lại dự án">
          <mat-icon class="google-symbols">arrow_back</mat-icon>
          <span class="mat-focus-indicator"></span>
        </button>
        <div class="header-title-heading">\${item.fileName}</div>
      </flow-navigation-header>

      <div style="display:flex;gap:16px">
        <div>
          <flow-image-editor id="main-editor">
            \${state.editMode
              ? '<canvas class="canvas" width="740" height="416"></canvas>'
              : '<img class="read-only-image" src="/asb/' + latest.token + '=s1600-rw" width="740" height="416" />'}
            <div class="hover-seg-overlay \${state.hoverSegActive ? 'active' : ''}" id="hover-seg">Wall art</div>
            \${state.isPending ? '<flow-pending-tile>Đang tạo AI...</flow-pending-tile>' : ''}
          </flow-image-editor>

          \${!state.editMode ? \`
            <div class="crop-actions" style="display:flex;gap:10px;margin-top:14px">
              <button type="button" id="enter-edit-btn">
                <span class="google-symbols">stylus</span>
                <span>Chỉnh sửa</span>
                <span class="mat-focus-indicator"></span>
                <span class="mat-mdc-button-touch-target"></span>
              </button>
              <button type="button" id="animate-btn">
                <span class="google-symbols">movie</span>
                <span>Tạo ảnh động</span>
                <span class="mat-focus-indicator"></span>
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
                    <div class="leading-items">\${state.hasSegChip ? '<flow-segment-edit-chip>Wall art</flow-segment-edit-chip>' : ''}</div>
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

        <flow-editor-history-panel aria-label="Nhật ký">
          \${item.history.map((h, idx) => \`
            <flow-editor-history-step-image class="\${idx === item.history.length - 1 ? 'selected' : ''}">
              \${h.hasPrompt ? '<flow-expandable-prompt>AI 16:9</flow-expandable-prompt>' : ''}
              <img class="image clickable" src="/asb/\${h.token}=s1600-rw" data-media-id="\${h.mediaId}" />
            </flow-editor-history-step-image>
          \`).join('')}
        </flow-editor-history-panel>
      </div>
    </flow-editor-page>\`;

  const editorImg = root.querySelector('#main-editor');
  if (editorImg && !state.editMode) {
    editorImg.addEventListener('mouseenter', () => {
      state.hoverSegActive = true;
      const seg = document.getElementById('hover-seg');
      if (seg) seg.classList.add('active');
    });
    editorImg.addEventListener('mouseleave', () => {
      state.hoverSegActive = false;
      const seg = document.getElementById('hover-seg');
      if (seg) seg.classList.remove('active');
    });
  }

  root.querySelector('button.back-button').addEventListener('click', () => {
    navigateSpa('/project/p1');
  });

  if (!state.editMode) {
    const enterEditBtn = root.querySelector('#enter-edit-btn');
    if (enterEditBtn) {
      enterEditBtn.addEventListener('click', () => {
        state.editMode = true;
        if (state.hoverSegActive) {
          state.hasSegChip = true;
        }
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
    editor.addEventListener('keydown', (ev) => {
      if (ev.key === 'Backspace' && state.hasSegChip) {
        state.hasSegChip = false;
        const chip = root.querySelector('flow-segment-edit-chip');
        if (chip) chip.remove();
      }
    });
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
      const promptText = editor.innerText.trim();
      window.__submissions.push({
        fileName: item.fileName,
        workflowId: item.workflowId,
        model: state.model,
        aspectRatio: state.aspectRatio,
        hasSegChip: Boolean(document.querySelector('flow-segment-edit-chip')),
        promptText,
      });
      state.isPending = true;
      render();
      setTimeout(() => {
        state.isPending = false;
        const newMediaId = 'ai_' + item.assetMediaId + '_' + Date.now();
        item.history.push({ mediaId: newMediaId, token: 'ai_tok_' + item.workflowId, hasPrompt: true });
        item.assetMediaId = newMediaId;
        state.items = [item, ...state.items.filter(x => x.workflowId !== item.workflowId)];
        render();
      }, 280);
    });
  }
}

render();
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

  const gatewayMock = {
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
  return svc;
}

async function setupFlowRouteMock(
  page: any,
  thumbBuffer: Buffer,
  masterBuffer: Buffer,
): Promise<{ getHtmlLoads: () => number }> {
  let htmlLoads = 0;
  const spaHtml = createSpaMockHtml();
  await page.route('https://flow.google.com/**', async (route: any) => {
    const reqUrl = route.request().url();
    if (reqUrl.includes('/asb/')) {
      await route.fulfill({
        status: 200,
        contentType: 'image/jpeg',
        body: reqUrl.includes('=s0') ? masterBuffer : thumbBuffer,
      });
      return;
    }
    htmlLoads += 1;
    await route.fulfill({
      status: 200,
      contentType: 'text/html; charset=utf-8',
      body: spaHtml,
    });
  });
  return { getHtmlLoads: () => htmlLoads };
}

async function tier2ScenarioA(
  tmpRoot: string,
  thumbBuffer: Buffer,
  masterBuffer: Buffer,
): Promise<void> {
  console.log('\n=== TIER 2: SCENARIO A (START INSIDE /edit/<workflowId> Business_001.jpg, 2 Lite, 16:9) ===');
  const chromeExe = findChromeExecutable();
  const browser = await chromium.launch({
    executablePath: chromeExe,
    headless: true,
    args: ['--window-size=1320,860'],
  });

  try {
    const context = await browser.newContext({
      viewport: { width: 1320, height: 860 },
    });
    const page = await context.newPage();
    const { getHtmlLoads } = await setupFlowRouteMock(
      page,
      thumbBuffer,
      masterBuffer,
    );

    await page.goto(
      'https://flow.google.com/project/p1/edit/71c6ccb2-bc3c-4eff-a0d1-3c2f778131e6',
      { waitUntil: 'domcontentloaded' },
    );

    // Explicitly move mouse onto image center first so hover overlay `Wall art` activates before Task 1 runs
    await page.mouse.move(400, 260);
    await page.waitForTimeout(100);

    const svc = buildMockGoogleFlowService(tmpRoot, page, browser);
    await svc.startTask1({
      cdpUrl: 'http://127.0.0.1:19222',
      prompt: 'Fallback manual prompt',
      model: 'Nano Banana 2 Lite',
      aspectRatio: '16:9',
      delayMs: 500,
      skipAiAndExisting: true,
      skipAlreadyEdited: true,
      safeWaitMode: true,
      maxWaitTimeoutSec: 30,
      delayAfterCompleteMs: 120,
      nativeResolution: '2K',
      thinkingLevel: 'medium',
      autoMatchPromptByFileName: true,
      timeOfDayMode: 'morning_sun',
    });

    // Wait for async runTask1AutoPrompt to finish
    const deadline = Date.now() + 30000;
    while (svc.getState().task1.status === 'running' && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 100));
    }

    const st = svc.getState();
    const submissions = await page.evaluate(() => (window as any).__submissions);
    const windowReloads = await page.evaluate(() => (window as any).__fullPageReloadCount);

    assert.strictEqual(st.task1.status, 'completed', `Expected completed, got ${st.task1.status}`);
    assert.strictEqual(st.task1.processed, 3, `Expected 3 processed, got ${st.task1.processed}`);
    assert.strictEqual(st.task1.skipped, 0, `Expected 0 skipped, got ${st.task1.skipped}`);
    assert.strictEqual(st.task1.failed, 0, `Expected 0 failed, got ${st.task1.failed}`);
    assert.strictEqual(submissions.length, 3, `Expected 3 submissions, got ${submissions.length}`);
    assert.strictEqual(submissions[0].fileName, 'Business_001.jpg');
    assert.strictEqual(submissions[0].model, 'Nano Banana 2 Lite');
    assert.strictEqual(submissions[0].aspectRatio, '16:9');
    assert.strictEqual(submissions[0].hasSegChip, false, 'Wall art chip was not cleared');
    assert.ok(/conference room|boardroom/i.test(submissions[0].promptText), 'Business_001.jpg did not receive 05_Business prompt');
    assert.deepStrictEqual(
      submissions.map((s: any) => s.fileName),
      ['Business_001.jpg', 'Kitchen_002.jpg', 'Bedroom_003.jpg'],
    );
    assert.strictEqual(getHtmlLoads(), 1, `Expected 1 HTML load, got ${getHtmlLoads()}`);
    assert.strictEqual(windowReloads, 1);

    console.log(
      `PASS Scenario A: processed=3/3 (${submissions.map((s: any) => s.fileName).join(' -> ')}), model=Nano Banana 2 Lite, ratio=16:9, reloads=0`,
    );
  } finally {
    await browser.close().catch(() => {});
  }
}

async function tier3ScenarioB(
  tmpRoot: string,
  thumbBuffer: Buffer,
  masterBuffer: Buffer,
): Promise<void> {
  console.log('\n=== TIER 3: SCENARIO B (START FROM GRID /project/p1, Nano Banana 3 + 2K + 16:9, workflowId !== mediaId) ===');
  const chromeExe = findChromeExecutable();
  const browser = await chromium.launch({
    executablePath: chromeExe,
    headless: true,
    args: ['--window-size=1320,860'],
  });

  try {
    const context = await browser.newContext({
      viewport: { width: 1320, height: 860 },
    });
    const page = await context.newPage();
    const { getHtmlLoads } = await setupFlowRouteMock(
      page,
      thumbBuffer,
      masterBuffer,
    );

    await page.goto('https://flow.google.com/project/p1', {
      waitUntil: 'domcontentloaded',
    });

    const svc = buildMockGoogleFlowService(tmpRoot, page, browser);
    await svc.startTask1({
      cdpUrl: 'http://127.0.0.1:19222',
      prompt: 'Fallback manual prompt',
      model: 'Nano Banana 3',
      aspectRatio: '16:9',
      delayMs: 500,
      skipAiAndExisting: true,
      skipAlreadyEdited: true,
      safeWaitMode: true,
      maxWaitTimeoutSec: 30,
      delayAfterCompleteMs: 120,
      nativeResolution: '2K',
      thinkingLevel: 'medium',
      autoMatchPromptByFileName: true,
      timeOfDayMode: 'morning_sun',
    });

    const deadline = Date.now() + 30000;
    while (svc.getState().task1.status === 'running' && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 100));
    }

    const st = svc.getState();
    const submissions = await page.evaluate(() => (window as any).__submissions);
    const windowReloads = await page.evaluate(() => (window as any).__fullPageReloadCount);

    assert.strictEqual(st.task1.status, 'completed', `Expected completed, got ${st.task1.status}`);
    assert.strictEqual(st.task1.processed, 3, `Expected 3 processed, got ${st.task1.processed}`);
    assert.strictEqual(st.task1.failed, 0, `Expected 0 failed, got ${st.task1.failed}`);
    assert.strictEqual(submissions.length, 3);
    for (const s of submissions) {
      assert.strictEqual(s.model, 'Nano Banana 3');
      assert.strictEqual(s.aspectRatio, '16:9');
    }
    assert.strictEqual(getHtmlLoads(), 1, `Expected 1 HTML load, got ${getHtmlLoads()}`);
    assert.strictEqual(windowReloads, 1);

    console.log(
      `PASS Scenario B: processed=3/3 (${submissions.map((s: any) => s.fileName).join(' -> ')}), model=Nano Banana 3, ratio=16:9, reloads=0`,
    );
  } finally {
    await browser.close().catch(() => {});
  }
}

async function main() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-direct-edit-'));
  try {
    await tier1BuildAndZeroEmoji();
    const thumbBuffer = await sharp({
      create: { width: 480, height: 270, channels: 3, background: { r: 200, g: 190, b: 175 } },
    })
      .jpeg({ quality: 80 })
      .toBuffer();
    const masterBuffer = await sharp({
      create: { width: 2720, height: 1530, channels: 3, background: { r: 215, g: 200, b: 185 } },
    })
      .jpeg({ quality: 90 })
      .toBuffer();

    await tier2ScenarioA(tmpRoot, thumbBuffer, masterBuffer);
    await tier3ScenarioB(tmpRoot, thumbBuffer, masterBuffer);
    console.log('\nALL 3 VERIFICATION TIERS PASSED 100%!');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('\nVERIFICATION FAILED:', err);
  process.exit(1);
});
