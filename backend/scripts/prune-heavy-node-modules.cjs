const fs = require('fs');
const path = require('path');

function measureAndRemove(targetPath) {
  if (!fs.existsSync(targetPath)) {
    return { freedBytes: 0, removedFiles: 0 };
  }
  let freedBytes = 0;
  let removedFiles = 0;
  const stack = [targetPath];

  while (stack.length > 0) {
    const cur = stack.pop();
    let st;
    try {
      st = fs.lstatSync(cur);
    } catch {
      continue;
    }
    if (st.isDirectory()) {
      let entries = [];
      try {
        entries = fs.readdirSync(cur);
      } catch {
        continue;
      }
      for (const name of entries) {
        stack.push(path.join(cur, name));
      }
    } else if (st.isFile() || st.isSymbolicLink()) {
      freedBytes += st.size || 0;
      removedFiles += 1;
    }
  }

  try {
    fs.rmSync(targetPath, { recursive: true, force: true });
  } catch {
    return { freedBytes: 0, removedFiles: 0 };
  }
  return { freedBytes, removedFiles };
}

function main() {
  const backendRoot = path.resolve(__dirname, '..');
  const nodeModules = path.join(backendRoot, 'node_modules');
  if (!fs.existsSync(nodeModules)) {
    console.log('[prune-heavy-node-modules] node_modules khong ton tai, bo qua.');
    return;
  }

  let totalFreed = 0;
  let totalFiles = 0;

  // 1. Giu duy nhat binary onnxruntime-node cho HDH va kien truc dang chay
  const napiRoot = path.join(nodeModules, 'onnxruntime-node', 'bin', 'napi-v6');
  if (fs.existsSync(napiRoot)) {
    const keepPlatform = process.platform;
    const keepArch = process.arch;
    for (const platEntry of fs.readdirSync(napiRoot, { withFileTypes: true })) {
      if (!platEntry.isDirectory()) continue;
      const platPath = path.join(napiRoot, platEntry.name);
      if (platEntry.name !== keepPlatform) {
        const res = measureAndRemove(platPath);
        totalFreed += res.freedBytes;
        totalFiles += res.removedFiles;
      } else {
        for (const archEntry of fs.readdirSync(platPath, { withFileTypes: true })) {
          if (!archEntry.isDirectory()) continue;
          if (archEntry.name !== keepArch) {
            const res = measureAndRemove(path.join(platPath, archEntry.name));
            totalFreed += res.freedBytes;
            totalFiles += res.removedFiles;
          }
        }
      }
    }
  }

  // 2. Xoa cac file trinh duyet (WASM/map/bundle web) trong onnxruntime-web/dist
  const ortWebDist = path.join(nodeModules, 'onnxruntime-web', 'dist');
  if (fs.existsSync(ortWebDist)) {
    for (const entry of fs.readdirSync(ortWebDist, { withFileTypes: true })) {
      const full = path.join(ortWebDist, entry.name);
      if (
        entry.isFile() &&
        (/\.(wasm|map|js|mjs)$/i.test(entry.name) || entry.name.startsWith('ort'))
      ) {
        const res = measureAndRemove(full);
        totalFreed += res.freedBytes;
        totalFiles += res.removedFiles;
      }
    }
  }

  // 3. Xoa cache trinh duyet cuc bo neu co trong node_modules
  const staleBrowserPaths = [
    path.join(nodeModules, 'puppeteer', '.local-chromium'),
    path.join(nodeModules, '.local-chromium'),
    path.join(nodeModules, '.puppeteer-cache'),
    path.join(backendRoot, '.puppeteer-cache'),
  ];
  for (const target of staleBrowserPaths) {
    const res = measureAndRemove(target);
    totalFreed += res.freedBytes;
    totalFiles += res.removedFiles;
  }

  const freedMb = (totalFreed / (1024 * 1024)).toFixed(2);
  console.log(
    `[prune-heavy-node-modules] Da giai phong ${freedMb} MB (${totalFiles} file khong can thiet).`,
  );
}

main();
