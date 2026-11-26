import { AutoRenameConfig } from '../scraper.types';
export declare function sanitizeFolderName(name: string): string;
export declare function slugifyDescription(desc: string): string;
export declare function buildImageFileName(index: number, description: string, ext?: string): string;
export declare function sanitizeRenameSuffix(rawSuffix?: string): string;
export declare function buildAutoRenamedFileName(folderName: string, indexZeroBased: number, config: AutoRenameConfig, overrideExt?: string): string;
export declare function isAllPhotosCategory(categoryName: string): boolean;
