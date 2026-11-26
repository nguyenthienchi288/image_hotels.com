export declare function runWithConcurrency<T, R>(items: T[], limit: number, worker: (item: T, index: number) => Promise<R>): Promise<R[]>;
export declare function normalizeImageUrl(rawUrl: string): string;
export declare function resolveImageExt(contentType?: string, url?: string): string;
export interface DownloadImageOptions {
    convertToJpg?: boolean;
    jpegQuality?: number;
}
export declare function downloadImageFile(rawUrl: string, destPath: string, signal?: AbortSignal, maxRetries?: number, options?: DownloadImageOptions): Promise<{
    sizeBytes: number;
    ext: string;
}>;
