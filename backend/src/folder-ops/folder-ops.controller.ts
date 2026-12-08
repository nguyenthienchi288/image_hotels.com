import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Res,
} from '@nestjs/common';
import { Response } from 'express';
import * as path from 'path';
import {
  ApplyInPlaceRequestDto,
  ExportZipRequestDto,
  ResolveDroppedFolderDto,
} from './folder-ops.types';
import { FolderOpsService } from './folder-ops.service';
import { InPlaceBackupService } from './inplace-backup.service';
import { NativeFolderPickerService } from './native-folder-picker.service';
import { ZipStreamerService } from './zip-streamer.service';

@Controller('api/folder-ops')
export class FolderOpsController {
  constructor(
    private readonly folderOpsService: FolderOpsService,
    private readonly nativePicker: NativeFolderPickerService,
    private readonly backupService: InPlaceBackupService,
    private readonly zipStreamer: ZipStreamerService,
  ) {}

  @Post('pick-native-folder')
  @HttpCode(200)
  pickNativeFolder(@Body() body?: { initialDir?: string }) {
    return this.nativePicker.pickNativeFolder(body?.initialDir);
  }

  @Post('resolve-dropped-folder')
  @HttpCode(200)
  resolveDroppedFolder(@Body() body: ResolveDroppedFolderDto) {
    return this.nativePicker.resolveDroppedFolderPath(body);
  }

  @Post('inspect')
  @HttpCode(200)
  inspectFolder(@Body() body: { folderPath: string }) {
    return this.folderOpsService.inspectFolder(body?.folderPath);
  }

  @Post('export-zip')
  async exportZip(
    @Body() body: ExportZipRequestDto,
    @Res() res: Response,
  ) {
    if (
      Array.isArray(body?.virtualTreeEntries) &&
      body.virtualTreeEntries.length > 0
    ) {
      const zipName =
        body.zipFileName ||
        (body.rootFolderPath
          ? `${path.basename(path.resolve(body.rootFolderPath))}.zip`
          : 'export.zip');
      return this.zipStreamer.streamVirtualEntriesToResponse(
        res,
        body.virtualTreeEntries,
        zipName,
      );
    }

    if (!body?.rootFolderPath) {
      throw new BadRequestException(
        'Vui lòng cung cấp rootFolderPath hoặc virtualTreeEntries để xuất .ZIP.',
      );
    }

    const resolvedRoot = this.folderOpsService.resolveExistingDir(
      body.rootFolderPath,
    );
    const zipName =
      body.zipFileName || `${path.basename(resolvedRoot)}.zip`;

    return this.zipStreamer.streamDirectoryToResponse(res, resolvedRoot, {
      zipFileName: zipName,
      excludeRelativePaths: body.excludeRelativePaths,
    });
  }

  @Post('apply-inplace')
  @HttpCode(200)
  applyInPlace(@Body() body: ApplyInPlaceRequestDto) {
    return this.folderOpsService.applyInPlace(body);
  }

  @Post('rollback/:snapshotId')
  @HttpCode(200)
  rollbackSnapshot(@Param('snapshotId') snapshotId: string) {
    return this.backupService.rollbackSnapshot(snapshotId);
  }

  @Get('snapshots')
  listSnapshots() {
    return this.backupService.listSnapshots();
  }
}
