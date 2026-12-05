export interface AgodaExtranetSelectorMap {
  warningModalContainers: string[];
  checkboxCandidates: string[];
  continueButtonTexts: string[];
  headingCandidates: string[];
  sectionCardImages: string;
  loginPasswordInput: string;
  saveButtonTexts: string[];
  bottomSelectionBar: string;
}

export const AGODA_EXTRANET_DEFAULT_SELECTORS: AgodaExtranetSelectorMap = {
  warningModalContainers: [
    '[role="dialog"]',
    '.modal-dialog',
    '.agoda-modal',
    '[data-testid*="modal"]',
  ],
  checkboxCandidates: [
    'input[type="checkbox"]',
    '[role="checkbox"]',
    'label',
  ],
  continueButtonTexts: ['Tiếp tục', 'Continue', 'OK', 'Confirm'],
  headingCandidates: ['h1', 'h2', 'h3', 'h4', 'h5', '[role="heading"]'],
  sectionCardImages: 'img',
  loginPasswordInput: 'input[type="password"]',
  saveButtonTexts: ['Lưu', 'Save', 'Save order', 'Lưu thứ tự'],
  bottomSelectionBar: '[data-testid*="selection"], [class*="selection-bar"]',
};
