"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.normalizeToEnglishHotelsUrl = normalizeToEnglishHotelsUrl;
exports.mapCategoryToEnglish = mapCategoryToEnglish;
exports.translateDescriptionToEnglishSlug = translateDescriptionToEnglishSlug;
const CATEGORY_SUFFIX_MAP = {
    all: 'All Photos',
    exterior: 'Exterior',
    rooms: 'Bedroom',
    guestrooms: 'Bedroom',
    bedroom: 'Bedroom',
    bathroom: 'Bathroom',
    kitchen: 'Kitchen',
    'living-area': 'Living Area',
    'common-areas': 'Common Areas',
    dining: 'Dining',
    amenities: 'Amenities',
    pool: 'Pool',
    view: 'View',
    lobby: 'Lobby',
    fitness: 'Fitness',
    spa: 'Spa',
    other: 'Other',
};
const VIETNAMESE_CATEGORY_MAP = {
    'tất cả ảnh': 'All Photos',
    'all photos': 'All Photos',
    'all images': 'All Photos',
    'mặt tiền/ngoại thất': 'Exterior',
    'mặt tiền - ngoại thất': 'Exterior',
    exterior: 'Exterior',
    'phòng ngủ': 'Bedroom',
    phòng: 'Bedroom',
    bedroom: 'Bedroom',
    'phòng tắm': 'Bathroom',
    bathroom: 'Bathroom',
    bếp: 'Kitchen',
    kitchen: 'Kitchen',
    'khu phòng khách': 'Living Area',
    'living area': 'Living Area',
    'khu vực chung': 'Common Areas',
    'common areas': 'Common Areas',
    'ẩm thực': 'Dining',
    'ăn uống': 'Dining',
    dining: 'Dining',
    'tiện nghi, dịch vụ': 'Amenities',
    'tiện nghi': 'Amenities',
    amenities: 'Amenities',
    'hồ bơi': 'Pool',
    pool: 'Pool',
    'quang cảnh': 'View',
    'tầm nhìn': 'View',
    view: 'View',
    sảnh: 'Lobby',
    'khu sảnh': 'Lobby',
    lobby: 'Lobby',
    'thể dục': 'Fitness',
    'khu thể thao': 'Fitness',
    fitness: 'Fitness',
    spa: 'Spa',
    khác: 'Other',
    other: 'Other',
};
const DESCRIPTION_VI_TO_EN_EXACT = [
    ['mặt tiền nơi lưu trú', 'Property_exterior'],
    ['lối vào nơi lưu trú', 'Property_entrance'],
    ['khu vực ăn uống tại phòng', 'In_room_dining'],
    ['khu tiếp khách ở sảnh', 'Lobby_sitting_area'],
    ['lounge tại sảnh', 'Lobby_lounge'],
    ['phòng giặt ủi', 'Laundry_room'],
    ['quầy tiếp tân', 'Front_desk'],
    ['khu thể thao', 'Fitness_area'],
    ['phòng tắm', 'Bathroom'],
    ['bếp riêng', 'Private_kitchen'],
    ['nhà hàng', 'Restaurant'],
    ['khu sảnh', 'Lobby'],
    ['nội thất', 'Interior'],
    ['phòng', 'Room'],
    ['bếp', 'Private_kitchen'],
];
function toTitleCase(input) {
    return input
        .split(/\s+/)
        .filter(Boolean)
        .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
        .join(' ');
}
function normalizeToEnglishHotelsUrl(rawUrl) {
    const url = new URL((rawUrl || '').trim());
    const host = url.hostname.toLowerCase();
    if (host === 'vi.hotels.com') {
        if (!url.pathname.toLowerCase().startsWith('/en/')) {
            const hoMatch = url.pathname.match(/\/ho\d+.*$/i);
            if (hoMatch) {
                url.pathname = `/en${hoMatch[0]}`;
            }
            else {
                url.pathname = `/en${url.pathname.startsWith('/') ? '' : '/'}${url.pathname}`;
            }
        }
        url.searchParams.delete('locale');
        url.searchParams.set('locale', 'en_GB');
        return url.toString();
    }
    const englishSubdomains = new Set([
        'www.hotels.com',
        'uk.hotels.com',
        'us.hotels.com',
        'au.hotels.com',
        'ca.hotels.com',
    ]);
    if (!englishSubdomains.has(host) && host.endsWith('hotels.com')) {
        const match = url.pathname.match(/\/ho(\d+)(?:\/([^/?#]+))?/i);
        if (match) {
            const hotelId = match[1];
            const slug = match[2] ? `${match[2]}/` : '';
            return `https://www.hotels.com/ho${hotelId}/${slug}?locale=en_US`;
        }
        url.hostname = 'www.hotels.com';
        url.searchParams.set('locale', 'en_US');
        return url.toString();
    }
    const currentLocale = (url.searchParams.get('locale') || '').toLowerCase();
    if (currentLocale && !currentLocale.startsWith('en')) {
        url.searchParams.set('locale', 'en_US');
    }
    return url.toString();
}
function mapCategoryToEnglish(categoryId, categoryName) {
    const rawId = (categoryId || '').trim().toLowerCase();
    if (rawId) {
        if (rawId === 'all' || rawId.endsWith(':all')) {
            return 'All Photos';
        }
        const lastPart = rawId.includes(':')
            ? rawId.slice(rawId.lastIndexOf(':') + 1)
            : rawId;
        if (CATEGORY_SUFFIX_MAP[lastPart]) {
            return CATEGORY_SUFFIX_MAP[lastPart];
        }
        const cleanSuffix = lastPart.replace(/[-_]+/g, ' ').trim();
        if (cleanSuffix) {
            return toTitleCase(cleanSuffix);
        }
    }
    const normalizedName = (categoryName || '')
        .normalize('NFC')
        .trim()
        .toLowerCase()
        .replace(/\s+/g, ' ');
    if (VIETNAMESE_CATEGORY_MAP[normalizedName]) {
        return VIETNAMESE_CATEGORY_MAP[normalizedName];
    }
    for (const [viKey, enVal] of Object.entries(VIETNAMESE_CATEGORY_MAP)) {
        if (normalizedName === viKey || normalizedName.includes(viKey)) {
            return enVal;
        }
    }
    const fallbackAscii = (categoryName || 'Other')
        .normalize('NFC')
        .replace(/đ/g, 'd')
        .replace(/Đ/g, 'D')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[/\\:*?"<>|]+/g, ' - ')
        .replace(/\s+/g, ' ')
        .trim();
    return fallbackAscii || 'Other';
}
function translateDescriptionToEnglishSlug(description) {
    const trimmed = (description || '').normalize('NFC').trim();
    if (!trimmed)
        return '';
    const lower = trimmed.toLowerCase().replace(/\s+/g, ' ');
    for (const [viPhrase, enSlug] of DESCRIPTION_VI_TO_EN_EXACT) {
        if (lower === viPhrase) {
            return enSlug;
        }
    }
    let working = trimmed;
    for (const [viPhrase, enSlug] of DESCRIPTION_VI_TO_EN_EXACT) {
        const escaped = viPhrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const regex = new RegExp(escaped, 'gi');
        if (regex.test(working)) {
            working = working.replace(regex, ` ${enSlug} `);
        }
    }
    const ascii = working
        .normalize('NFC')
        .replace(/đ/g, 'd')
        .replace(/Đ/g, 'D')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-zA-Z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .replace(/_+/g, '_')
        .slice(0, 45)
        .replace(/_+$/g, '');
    return ascii;
}
//# sourceMappingURL=english.util.js.map