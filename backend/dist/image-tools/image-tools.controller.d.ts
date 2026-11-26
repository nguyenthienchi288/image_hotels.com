import { Response } from 'express';
import { ImageToolsService, RenameOperationDto } from './image-tools.service';
export declare class ImageToolsController {
    private readonly imageToolsService;
    constructor(imageToolsService: ImageToolsService);
    convertToJpg(file: Express.Multer.File, qualityRaw: string | undefined, res: Response): Promise<void>;
    listDownloadsFolders(): Promise<import("./image-tools.service").DownloadedHotelSummary[]>;
    getHotelFiles(hotelFolder: string): Promise<{
        hotelFolder: string;
        outputPath: string;
        files: import("./image-tools.service").HotelImageFileItem[];
    }>;
    applyRenameLocal(body: {
        hotelFolder: string;
        operations: RenameOperationDto[];
    }): Promise<{
        renamedCount: number;
        skippedCount: number;
        outputPath: string;
    }>;
}
