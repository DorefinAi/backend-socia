// Uploads one card to the public R2 bucket and returns its public link. The key is fixed per story
// (cards/<external_id>.jpg or .png), so a retry overwrites the same object instead of making a second one.

import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import type { CleanImage } from "./image.js";

export interface R2Config {
  accountId: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** Public address that serves the bucket, e.g. https://images.sociaai.in (no trailing slash) */
  publicBaseUrl: string;
}

export interface CardUploader {
  upload(externalId: string, image: CleanImage): Promise<string>;
}

export const UPLOAD_TIMEOUT_MS = 30_000;

export function cardKey(externalId: string, extension: CleanImage["extension"] = "jpg"): string {
  return `cards/${externalId}.${extension}`;
}

/** Public link for a key: the custom domain plus the key, nothing signed */
export function publicUrl(publicBaseUrl: string, key: string): string {
  return `${publicBaseUrl.replace(/\/+$/, "")}/${key}`;
}

export function makeR2Uploader(config: R2Config, client?: S3Client): CardUploader {
  const s3 =
    client ??
    new S3Client({
      region: "auto",
      endpoint: `https://${config.accountId}.r2.cloudflarestorage.com`,
      credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
    });
  return {
    async upload(externalId, image) {
      const key = cardKey(externalId, image.extension);
      await s3.send(
        new PutObjectCommand({
          Bucket: config.bucket,
          Key: key,
          Body: image.bytes,
          ContentType: image.contentType,
          // Images never change for a story, so browsers and the website can cache them
          CacheControl: "public, max-age=2592000",
        }),
        { abortSignal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS) },
      );
      return publicUrl(config.publicBaseUrl, key);
    },
  };
}
