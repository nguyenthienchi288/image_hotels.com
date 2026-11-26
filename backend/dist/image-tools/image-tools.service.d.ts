export interface DownloadedHotelSummary {
    hotelFolder: string;
    outputPath: string;
    tabCount: number;
    imageCount: number;
    updatedAt: number;
}
export interface HotelImageFileItem {
    relativePath: string;
    subFolder: string;
    fileName: string;
    sizeBytes: number;
    localUrl: string;
}
export interface RenameOperationDto {
    oldRelativePath: string;
    newRelativePath: string;
}
export declare class ImageToolsService {
    readonly downloadsRoot: string;
    private readonly imageExtensions;
    constructor();
    convertBufferToJpg(buffer: Buffer, quality?: number): Promise<Buffer>;
    listDownloadedHotels(): Promise<DownloadedHotelSummary[]>;
    listHotelFiles(hotelFolder: string): Promise<{
        hotelFolder: string;
        outputPath: string;
        files: HotelImageFileItem[];
    }>;
    applyRenameLocal(hotelFolder: string, operations: RenameOperationDto[]): Promise<{
        renamedCount: number;
        skippedCount: number;
        outputPath: string;
    }>;
    private resolveHotelDir;
    private stripHotelPrefix;
    private resolveInside;
    private walkFiles;
}
