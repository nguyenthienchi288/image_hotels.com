import { Global, Module } from '@nestjs/common';
import { FolderOpsController } from './folder-ops.controller';
import { FolderOpsService } from './folder-ops.service';
import { InPlaceBackupService } from './inplace-backup.service';
import { NativeFolderPickerService } from './native-folder-picker.service';
import { ZipStreamerService } from './zip-streamer.service';

@Global()
@Module({
  controllers: [FolderOpsController],
  providers: [
    NativeFolderPickerService,
    InPlaceBackupService,
    ZipStreamerService,
    FolderOpsService,
  ],
  exports: [
    NativeFolderPickerService,
    InPlaceBackupService,
    ZipStreamerService,
    FolderOpsService,
  ],
})
export class FolderOpsModule {}
