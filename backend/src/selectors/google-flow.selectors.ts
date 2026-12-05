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
}

export const GOOGLE_FLOW_DEFAULT_SELECTORS: GoogleFlowSelectorMap = {
  promptInputCandidates: [
    'div.ProseMirror[contenteditable="true"]',
    '[role="textbox"][contenteditable="true"]',
    'textarea',
  ],
  excludedPromptRegex: 'Chao\\s+|Mo ta muc tieu|What are we making',
  editorHintRegex:
    'Ban muon thay doi dieu gi|What would you like to change|Describe changes|Describe',
  overlayContainer: '.cdk-overlay-container',
  editorHeader: 'flow-editor-header',
  downloadIconsRegex:
    '\\b(download|file_download|download_2|save_alt|arrow_downward)\\b',
  historyToggleRegex:
    'an nhat ky|hien nhat ky|hide history|show history',
  sendArrowButtonHintRegex: 'arrow_forward|send|tao|generate',
  modelPillRegex: 'Nano Banana|Imagen',
};
