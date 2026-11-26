import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import * as fs from 'fs';
import * as path from 'path';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  app.enableCors({ origin: '*' });

  const downloadsDir = path.resolve(process.cwd(), 'downloads');
  fs.mkdirSync(downloadsDir, { recursive: true });

  app.useStaticAssets(downloadsDir, {
    prefix: '/downloads/',
  });

  const port = Number(process.env.PORT) || 3001;
  await app.listen(port, '0.0.0.0');
  console.log(`NestJS Backend is listening on http://localhost:${port}`);
}

bootstrap();
