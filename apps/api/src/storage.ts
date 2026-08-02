import { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } from "@aws-sdk/client-s3";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { env } from "./env.js";
const client = new S3Client({ endpoint: env.S3_ENDPOINT, region: env.S3_REGION, forcePathStyle: true, credentials: { accessKeyId: env.S3_ACCESS_KEY, secretAccessKey: env.S3_SECRET_KEY } });
const encryptionKey = Buffer.from(env.OBJECT_ENCRYPTION_KEY, "base64");
const magic = Buffer.from("CP01");
function encrypt(body: Buffer) {
  const iv = randomBytes(12); const cipher = createCipheriv("aes-256-gcm", encryptionKey, iv);
  const ciphertext = Buffer.concat([cipher.update(body), cipher.final()]); const tag = cipher.getAuthTag();
  return Buffer.concat([magic, iv, tag, ciphertext]);
}
function decrypt(body: Buffer) {
  if (!body.subarray(0, 4).equals(magic) || body.length < 32) throw new Error("Stored object is not a valid CarePilot encrypted payload");
  const iv = body.subarray(4, 16); const tag = body.subarray(16, 32); const ciphertext = body.subarray(32);
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey, iv); decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}
export async function putPrivateObject(key: string, body: Buffer, contentType: string) {
  await client.send(new PutObjectCommand({ Bucket: env.S3_BUCKET, Key: key, Body: encrypt(body), ContentType: "application/octet-stream", Metadata: { originalContentType: contentType, encrypted: "aes-256-gcm" } }));
}
export async function getPrivateObject(key: string) {
  const response = await client.send(new GetObjectCommand({ Bucket: env.S3_BUCKET, Key: key }));
  return decrypt(Buffer.from(await response.Body!.transformToByteArray()));
}
export async function deletePrivateObject(key: string) {
  await client.send(new DeleteObjectCommand({ Bucket: env.S3_BUCKET, Key: key }));
}
