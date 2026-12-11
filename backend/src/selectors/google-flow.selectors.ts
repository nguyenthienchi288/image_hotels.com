export interface GoogleFlowSelectorMap {
  promptInputCandidates: string[];
  excludedPromptRegex: string;
  editorHintRegex: string;
  overlayContainer: string;
  editorHeader: string;
  downloadIconsRegex: string;
  historyToggleRegex: string;
  sendArrowButtonHintRegex: string;
  modelPillRegex: string;
  projectGridTileSelectors: string[];
  editorRootSelector: string;
  editorTitleHeadingSelectors: string[];
  editModeToggleRegex: string;
  editModeExcludeRegex: string;
  editButtonIconLigatures: string[];
  promptBoxSelector: string;
  proseMirrorSelectors: string[];
  clearPromptButtonSelector: string;
  generateButtonSelectors: string[];
  settingsTriggerSelectors: string[];
  settingsSummarySelector: string;
  settingsOverlaySelector: string;
  modelPickerPanelSelector: string;
  aspectRatioMenuPanelSelector: string;
  historyPanelSelector: string;
  historyStepImageSelector: string;
  pendingTileSelector: string;
  errorTileSelector: string;
  readOnlyImageSelector: string;
  doneButtonSelectors: string[];
  headerRightContainerSelector: string;
  historyHotbarDownloadSelector: string;
  mobileMoreOptionsSelectors: string[];
  forbiddenCloseButtonSelector: string;
  aspectRatioOptionSelectors: string[];
  segmentChipSelector: string;
  editModeTriggerSelector: string;
}

export const GOOGLE_FLOW_DEFAULT_SELECTORS: GoogleFlowSelectorMap = {
  promptInputCandidates: [
    'div.base-prompt-box div.ProseMirror[contenteditable="true"][role="textbox"]',
    'div.base-prompt-box .ProseMirror[contenteditable="true"]',
    'flow-edit-image-prompt-box .ProseMirror[contenteditable="true"]',
    'flow-stage-edit-image-prompt-box .ProseMirror[contenteditable="true"]',
    'flow-base-prompt-box .ProseMirror[contenteditable="true"]',
    'flow-rich-text-editor .ProseMirror[contenteditable="true"]',
    'flow-editor-page [contenteditable="true"][role="textbox"]',
    'div.ProseMirror[contenteditable="true"][role="textbox"]',
    'div.ProseMirror[contenteditable="true"]',
    '[role="textbox"][contenteditable="true"]',
    'textarea',
  ],
  excludedPromptRegex: 'Chao\\s+|Mo ta muc tieu|What are we making',
  editorHintRegex:
    'Bạn muốn thay đổi điều gì|What do you want to change|What would you like to change|Describe changes|Describe',
  overlayContainer: '.cdk-overlay-container',
  editorHeader: 'flow-editor-header, flow-navigation-header',
  downloadIconsRegex:
    '\\b(download|file_download|download_2|save_alt|arrow_downward)\\b',
  historyToggleRegex:
    'an nhat ky|hien nhat ky|hide history|show history',
  sendArrowButtonHintRegex: 'arrow_forward|send|tao|generate|bắt đầu tạo',
  modelPillRegex: 'Nano\\s*Banana|Imagen',
  projectGridTileSelectors: [
    'flow-tile-container',
    'flow-image-tile',
    'img[data-media-id]',
    'a[href*="/edit/"]',
  ],
  editorRootSelector: 'flow-editor-page',
  editorTitleHeadingSelectors: [
    'flow-navigation-header .header-title-heading',
    'flow-editable-text .editable-text-sizer',
    'flow-editable-text input.editable-text-input',
  ],
  editModeToggleRegex: '^(Chỉnh sửa|Chỉnh sửa ảnh|Sửa|Edit|Edit image)$',
  editModeExcludeRegex: 'Đã chỉnh sửa xong|Xong|Done|Tạo ảnh động|Animate|Đổi tên|Rename|Tải xuống|Download',
  editButtonIconLigatures: [
    'edit',
    'draw',
    'brush',
    'stylus',
    'auto_fix_high',
    'edit_note',
  ],
  promptBoxSelector:
    'div.base-prompt-box, flow-edit-image-prompt-box, flow-stage-edit-image-prompt-box, flow-base-prompt-box',
  proseMirrorSelectors: [
    'div.base-prompt-box div.ProseMirror[contenteditable="true"][role="textbox"]',
    'div.base-prompt-box .ProseMirror[contenteditable="true"]',
    'flow-edit-image-prompt-box .ProseMirror[contenteditable="true"]',
    'flow-stage-edit-image-prompt-box .ProseMirror[contenteditable="true"]',
    'flow-base-prompt-box .ProseMirror[contenteditable="true"]',
    'flow-rich-text-editor .ProseMirror[contenteditable="true"]',
    'flow-editor-page [contenteditable="true"][role="textbox"]',
  ],
  clearPromptButtonSelector:
    'div.base-prompt-box button.clear-button, flow-edit-image-prompt-box button.clear-button, button.clear-button',
  generateButtonSelectors: [
    'div.base-prompt-box flow-generate-icon-button button.generate-icon-button[type="submit"]',
    'flow-generate-icon-button button.generate-icon-button[type="submit"]',
    'flow-generate-icon-button button.generate-icon-button',
    'flow-edit-image-prompt-box button[aria-label*="Bắt đầu tạo" i]',
    'flow-edit-image-prompt-box button[aria-label*="Start generating" i]',
    'flow-edit-image-prompt-box button[aria-label*="Generate" i]',
  ],
  settingsTriggerSelectors: [
    'div.base-prompt-box button.settings-trigger-button',
    'flow-base-prompt-box button.settings-trigger-button',
    'flow-edit-image-prompt-box button.settings-trigger-button',
    'button[aria-label="Điều kiện kích hoạt cài đặt"]',
    'button[aria-label="Settings trigger"]',
  ],
  settingsSummarySelector: '.settings-summary',
  settingsOverlaySelector:
    '.cdk-overlay-container .settings-content-overlay, .cdk-overlay-container .flow-model-picker-panel',
  modelPickerPanelSelector:
    '.cdk-overlay-container .flow-model-picker-panel.mat-mdc-menu-panel, .cdk-overlay-container .flow-model-picker-panel',
  aspectRatioMenuPanelSelector:
    '.cdk-overlay-container .aspect-ratio-menu-panel.mat-mdc-menu-panel, .cdk-overlay-container .aspect-ratio-menu-panel',
  historyPanelSelector: 'flow-editor-history-panel',
  historyStepImageSelector: 'flow-editor-history-step-image',
  pendingTileSelector: 'flow-pending-tile, .editor-pending-tile',
  errorTileSelector: 'flow-error-tile',
  readOnlyImageSelector: 'flow-image-editor img.read-only-image',
  doneButtonSelectors: [
    'button[aria-label="Đã chỉnh sửa xong"]',
    'flow-navigation-header button.back-button',
  ],
  headerRightContainerSelector: '.header-right-container',
  historyHotbarDownloadSelector:
    '.selected flow-image-edit-history-hotbar button[aria-label*="Tải xuống" i], .selected flow-image-edit-history-hotbar button[aria-label*="Download" i]',
  mobileMoreOptionsSelectors: [
    'button[aria-label="Tuỳ chọn khác"]',
    'button[aria-label="Tùy chọn khác"]',
    'button[aria-label="More options"]',
  ],
  forbiddenCloseButtonSelector:
    '.base-prompt-box .top-right-actions button[aria-label="Đóng"], .base-prompt-box .top-right-actions button[aria-label="Close"], .base-prompt-box .top-right-actions button',
  aspectRatioOptionSelectors: [
    'flow-menu-item button[role="menuitemradio"]',
    '.aspect-ratio-menu-panel button.flow-internal-menu-item',
    '.aspect-ratio-menu-panel button[role="menuitemradio"]',
    '.aspect-ratio-menu-panel button.mat-mdc-menu-item',
  ],
  segmentChipSelector:
    'flow-rich-text-editor .leading-items flow-segment-edit-chip, flow-segment-edit-chip, [class*="segment-chip"]',
  editModeTriggerSelector:
    'flow-editor-page button, flow-editor-page [role="button"], flow-editor-page a[flow-button], flow-editor-page [flow-button]',
};
