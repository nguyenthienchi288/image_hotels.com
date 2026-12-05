export interface MapsAndOtaSelectorMap {
  naverSearchIframe: string;
  naverEntryIframe: string;
  naverAllSearchEndpoint: string;
  naverPlaceUrlHint: string;
  googleMapsFeedSelector: string;
  googleMapsResultItem: string;
  googleMapsSearchInput: string;
}

export const MAPS_AND_OTA_DEFAULT_SELECTORS: MapsAndOtaSelectorMap = {
  naverSearchIframe: 'iframe#searchIframe',
  naverEntryIframe: 'iframe#entryIframe',
  naverAllSearchEndpoint: '/p/api/search/allSearch',
  naverPlaceUrlHint: 'pcmap.place.naver.com',
  googleMapsFeedSelector: 'div[role="feed"]',
  googleMapsResultItem: 'a.hfpxzc',
  googleMapsSearchInput: 'input#searchboxinput',
};
