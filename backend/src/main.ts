import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import express, { json, urlencoded } from 'express';
import * as fs from 'fs';
import * as path from 'path';
import sharp from 'sharp';
import { AppModule } from './app.module';
import { createRemoteAccessMiddleware } from './automation-core/remote-access.middleware';
import { resolveWorkspaceOutputDir } from './common/workspace-paths.util';

function loadEnvFiles(): void {
  const candidates = Array.from(
    new Set([
      path.resolve(process.cwd(), '.env'),
      path.resolve(process.cwd(), 'backend', '.env'),
      path.resolve(__dirname, '..', '.env'),
      path.resolve(__dirname, '..', '..', '.env'),
    ]),
  );
  const loadedFrom: string[] = [];

  for (const envPath of candidates) {
    if (!fs.existsSync(envPath)) continue;
    try {
      const raw = fs.readFileSync(envPath, 'utf-8').replace(/^\uFEFF/, '');
      let count = 0;
      for (const line of raw.split(/\r?\n/)) {
        let trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        if (trimmed.startsWith('export ')) {
          trimmed = trimmed.slice('export '.length).trim();
        }
        const eqIdx = trimmed.indexOf('=');
        if (eqIdx <= 0) continue;
        const key = trimmed.slice(0, eqIdx).trim();
        let val = trimmed.slice(eqIdx + 1).trim();
        if (
          (val.startsWith('"') && val.endsWith('"')) ||
          (val.startsWith("'") && val.endsWith("'"))
        ) {
          val = val.slice(1, -1).trim();
        }
        if (key && !(process.env[key] || '').trim()) {
          process.env[key] = val;
          count += 1;
        }
      }
      if (count > 0) {
        loadedFrom.push(`${envPath} (${count} keys)`);
      }
    } catch {
      // Bỏ qua nếu không đọc được file .env
    }
  }

  if (loadedFrom.length > 0) {
    const rawKey = (process.env.GEMINI_API_KEY || '').trim();
    const masked =
      rawKey.length > 12
        ? `${rawKey.slice(0, 8)}...${rawKey.slice(-5)}`
        : rawKey
          ? '***'
          : 'none';
    console.log(
      `[ENV] Loaded: ${loadedFrom.join(', ')} | GEMINI_API_KEY=${masked}`,
    );
  }
}

async function bootstrap() {
  loadEnvFiles();
  sharp.cache({ memory: 64, files: 0, items: 100 });
  sharp.concurrency(2);

  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  app.enableCors({ origin: '*' });
  app.use(json({ limit: '50mb' }));
  app.use(urlencoded({ limit: '50mb', extended: true }));
  app.use(createRemoteAccessMiddleware());

  const initialDownloadsDir = resolveWorkspaceOutputDir(true);
  let cachedStaticDir = initialDownloadsDir;
  let cachedStaticHandler = express.static(initialDownloadsDir);

  app.use('/downloads', (req, res, next) => {
    const activeDir = resolveWorkspaceOutputDir(true);
    if (activeDir !== cachedStaticDir) {
      cachedStaticDir = activeDir;
      cachedStaticHandler = express.static(activeDir);
    }
    return cachedStaticHandler(req, res, next);
  });

  const port = Number(process.env.PORT) || 3001;
  await app.listen(port, '0.0.0.0');
  const httpServer = app.getHttpServer();
  httpServer.setTimeout(0);
  httpServer.keepAliveTimeout = 650000;
  httpServer.headersTimeout = 660000;
  console.log(`NestJS Backend is listening on http://localhost:${port}`);
}

bootstrap();
