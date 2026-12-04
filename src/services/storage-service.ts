import { S3Client, PutObjectCommand, DeleteObjectCommand, GetObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import crypto from 'node:crypto';
import {
  STORAGE_ENDPOINT,
  STORAGE_BUCKET,
  STORAGE_ACCESS_KEY,
  STORAGE_SECRET_KEY,
  STORAGE_REGION,
  UPLOAD_URL_EXPIRY
} from '../config/constants.js';

type DirectChatPrefix = 'guest-chats' | 'account-chats';

export interface PresignedUploadResult {
  uploadUrl: string;
  publicUrl: string;
  fileKey: string;
  headers: Record<string, string>;
}

export interface StorageService {
  generateUploadUrl(prefix: DirectChatPrefix, fileName: string, contentType: string): Promise<PresignedUploadResult>;
  getObjectInfo(fileKey: string): Promise<{size: number; contentType: string}>;
  generateDownloadUrl(fileKey: string, fileName: string, ttl?: number, inline?: boolean): Promise<string>;
  deleteFile(fileKey: string): Promise<void>;
  isConfigured(): boolean;
}

export function createStorageService(): StorageService {
  const configured = !!(STORAGE_ACCESS_KEY && STORAGE_SECRET_KEY && STORAGE_BUCKET);

  const client = configured
    ? new S3Client({
        region: STORAGE_REGION,
        endpoint: STORAGE_ENDPOINT || undefined,
        credentials: {
          accessKeyId: STORAGE_ACCESS_KEY,
          secretAccessKey: STORAGE_SECRET_KEY
        },
        forcePathStyle: false
      })
    : null;

  function isConfigured(): boolean {
    return configured;
  }

  function generateFileKey(prefix: DirectChatPrefix, fileName: string): string {
    const date = new Date();
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    const random = crypto.randomBytes(8).toString('hex');
    const safeName = fileName
      .replace(/[^a-zA-Z0-9._-]/g, '_')
      .substring(0, 64);
    return `${prefix}/${y}/${m}/${d}/${random}_${safeName}`;
  }

  async function generateUploadUrl(prefix: DirectChatPrefix, fileName: string, contentType: string): Promise<PresignedUploadResult> {
    if (!client) {
      throw new Error('对象存储未配置，请设置环境变量');
    }

    const fileKey = generateFileKey(prefix, fileName);

    const encodedName = encodeURIComponent(fileName)
      .replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
    const disposition = `attachment; filename*=UTF-8''${encodedName}`;

    const uploadUrl = await getSignedUrl(
      client,
      new PutObjectCommand({
        Bucket: STORAGE_BUCKET,
        Key: fileKey,
        ContentType: contentType,
        ContentDisposition: disposition
      }),
      { expiresIn: UPLOAD_URL_EXPIRY }
    );

    return {
      uploadUrl: uploadUrl.toString(),
      publicUrl: '/api/download?preview=1&key=' + encodeURIComponent(fileKey),
      fileKey,
      headers: { 'Content-Disposition': disposition }
    };
  }

  async function getObjectInfo(fileKey: string) {
    if (!client) throw new Error('对象存储未配置');
    const object = await client.send(new HeadObjectCommand({ Bucket: STORAGE_BUCKET, Key: fileKey }));
    if (object.ContentLength === undefined) throw new Error('无法确认附件大小');
    return { size: object.ContentLength, contentType: object.ContentType || 'application/octet-stream' };
  }

  async function generateDownloadUrl(fileKey: string, fileName: string, ttl = UPLOAD_URL_EXPIRY, inline = false): Promise<string> {
    if (!client) {
      throw new Error('对象存储未配置，请设置环境变量');
    }

    const encodedName = encodeURIComponent(fileName)
      .replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
    const disposition = `attachment; filename*=UTF-8''${encodedName}`;

    const url = await getSignedUrl(
      client,
      new GetObjectCommand({
        Bucket: STORAGE_BUCKET,
        Key: fileKey,
        ResponseContentDisposition: inline ? 'inline' : disposition,
        ResponseCacheControl: 'private, no-store'
      }),
      { expiresIn: ttl }
    );

    return url.toString();
  }

  async function deleteFile(fileKey: string): Promise<void> {
    if (!client) return;

    await client.send(
      new DeleteObjectCommand({
        Bucket: STORAGE_BUCKET,
        Key: fileKey
      })
    );
  }

  return {
    generateUploadUrl,
    getObjectInfo,
    generateDownloadUrl,
    deleteFile,
    isConfigured
  };
}
