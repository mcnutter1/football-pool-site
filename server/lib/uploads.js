import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import { config } from '../config.js';
import { badRequest, randomToken } from './util.js';

export const uploadDir = () => path.join(config.dataDir, 'uploads');

export const imageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 3 * 1024 * 1024, files: 1 },
}).single('file');

/** Validate raster image by magic bytes (never trust the client content-type). SVG is rejected. */
export function sniffImage(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.slice(0, 4).toString('ascii') === 'GIF8') return 'gif';
  if (buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP') return 'webp';
  return null;
}

export function saveImage(tenantId, file) {
  if (!file) throw badRequest('Choose an image to upload');
  const ext = sniffImage(file.buffer);
  if (!ext) throw badRequest('Upload a PNG, JPG, GIF or WebP image');
  const dir = path.join(uploadDir(), `t${tenantId}`);
  fs.mkdirSync(dir, { recursive: true });
  const name = `${randomToken(12)}.${ext}`;
  fs.writeFileSync(path.join(dir, name), file.buffer, { mode: 0o640 });
  return `/media/t${tenantId}/${name}`;
}

export function saveImageBuffer(tenantId, buffer) {
  return saveImage(tenantId, { buffer });
}

const TYPES = { png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };

export function serveMedia(req, res, next) {
  const m = /^t(\d+)$/.exec(req.params.t || '');
  const f = /^([A-Za-z0-9_-]{8,40})\.(png|jpg|gif|webp)$/.exec(req.params.file || '');
  if (!m || !f) return next();
  const file = path.join(uploadDir(), `t${m[1]}`, `${f[1]}.${f[2]}`);
  if (!fs.existsSync(file)) return next();
  res.set({ 'Content-Type': TYPES[f[2]], 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'" });
  res.sendFile(file);
}
