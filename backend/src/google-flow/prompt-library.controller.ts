import { Body, Controller, Delete, Get, Param, Post, Put } from '@nestjs/common';
import { PromptLibraryService } from './prompt-library.service';
import {
  CreatePromptTemplateDto,
  ImportPromptLibraryDto,
  ResetFolderMatrixDto,
  UpdateFolderDefaultTimeDto,
  UpdateMatrixPromptDto,
  UpdatePromptTemplateDto,
} from './prompt-library.types';

@Controller('api/google-flow/prompt-templates')
export class PromptLibraryController {
  constructor(private readonly promptLibraryService: PromptLibraryService) {}

  @Get()
  listTemplates() {
    return this.promptLibraryService.listTemplates();
  }

  @Get('matrix')
  listMatrix() {
    return this.promptLibraryService.listMatrix();
  }

  @Put('matrix')
  updateMatrixPrompt(@Body() body: UpdateMatrixPromptDto) {
    return this.promptLibraryService.updateMatrixPrompt(body);
  }

  @Put('matrix/default-time')
  updateFolderDefaultTime(@Body() body: UpdateFolderDefaultTimeDto) {
    return this.promptLibraryService.updateFolderDefaultTime(body);
  }

  @Post('matrix/reset-folder')
  resetFolderMatrix(@Body() body?: ResetFolderMatrixDto) {
    return this.promptLibraryService.resetFolderMatrix(body?.folderCode);
  }

  @Post()
  createTemplate(@Body() body: CreatePromptTemplateDto) {
    return this.promptLibraryService.createTemplate(body);
  }

  @Post('reset-all')
  resetAllDefaults(@Body() body?: { keepCustomTemplates?: boolean }) {
    return this.promptLibraryService.resetAllDefaults(
      body?.keepCustomTemplates ?? true,
    );
  }

  @Post('import')
  importLibrary(@Body() body: ImportPromptLibraryDto) {
    return this.promptLibraryService.importLibrary(body || {});
  }

  @Put(':id')
  updateTemplate(
    @Param('id') id: string,
    @Body() body: UpdatePromptTemplateDto,
  ) {
    return this.promptLibraryService.updateTemplate(id, body);
  }

  @Delete(':id')
  deleteOrResetTemplate(@Param('id') id: string) {
    return this.promptLibraryService.deleteOrResetTemplate(id);
  }
}
