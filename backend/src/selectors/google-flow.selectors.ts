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
}

export const GOOGLE_FLOW_DEFAULT_SELECTORS: GoogleFlowSelectorMap = {
  promptInputCandidates: [
    'flow-edit-image-prompt-box .ProseMirror[contenteditable="true"]',
    'flow-rich-text-editor .prosemirror-editor div.ProseMirror[contenteditable="true"]',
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
  editModeToggleRegex: '^(Chỉnh sửa|Edit)$',
  editModeExcludeRegex: 'Đã chỉnh sửa xong|Tạo ảnh động|Animate',
  promptBoxSelector: 'flow-edit-image-prompt-box',
  proseMirrorSelectors: [
    'flow-edit-image-prompt-box .ProseMirror[contenteditable="true"]',
    'flow-rich-text-editor .prosemirror-editor div.ProseMirror[contenteditable="true"]',
    'div.ProseMirror[contenteditable="true"][role="textbox"]',
  ],
  clearPromptButtonSelector:
    'flow-edit-image-prompt-box button.clear-button, button.clear-button',
  generateButtonSelectors: [
    'flow-generate-icon-button button.generate-icon-button',
    'flow-edit-image-prompt-box button[aria-label*="Bắt đầu tạo" i]',
    'flow-edit-image-prompt-box button[aria-label*="Start generating" i]',
    'flow-edit-image-prompt-box button[aria-label*="Generate" i]',
  ],
  settingsTriggerSelectors: [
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
  pendingTileSelector:
    'flow-pending-tile, .editor-pending-tile, .javascriptMaterialdesignGm3WizCircularProgressCircularProgress',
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
};
